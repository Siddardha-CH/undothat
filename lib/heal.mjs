import { spawnSync } from "./start.mjs";
import fs from "node:fs";
import path from "node:path";
import { indent, pilot, TESTS, withFiles } from "./autopilot.mjs";
import { cleanEnv, fail, pick, title } from "./core.mjs";
import { copyTo, findBreak, tryIn } from "./time.mjs";
import { step } from "./undo.mjs";

// A fix may not win by changing the tests or how they are run.
const RULES = /(^|\/)(package\.json|makefile|justfile|pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|conftest\.py|cargo\.toml|[^/]+\.config\.\w+|\.[^/]*rc(\.\w+)?)$/i;
const MINUTES = 10, TRIES = 2;
const onPath = (name) => spawnSync(process.platform === "win32" ? "where" : "which", [name]).status === 0;

// Ask the user's own agent, without letting it out of the copy.
function askAgent(dir, prompt) {
  const [cmd, args] = onPath("claude") ? ["claude", ["-p", "--permission-mode", "acceptEdits"]]
    : onPath("codex") ? ["codex", ["exec", "--skip-git-repo-check", "--sandbox", "workspace-write", "-"]]
    : fail("no agent found. Install Claude Code or Codex to use heal.");
  // The prompt goes in through standard input: it can be long, and on Windows these programs are scripts that need a shell, which must never see it.
  const t = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", input: prompt, shell: process.platform === "win32", timeout: MINUTES * 60e3, killSignal: "SIGKILL", maxBuffer: 1 << 28, env: { ...cleanEnv(), UNDOTHAT_OFF: "1" } });
  if (t.error) fail(t.error.code === "ETIMEDOUT" ? `the agent took longer than ${MINUTES} minutes.` : t.error.message);
  if (t.status) fail(`the agent stopped: ${(t.stderr || t.stdout).trim().slice(-400)}`);
  return t.stdout.trim();
}

export function heal(store, command) {
  const checks = pilot(store)?.checks ?? [], broken = checks.find((c) => !c.ok);
  command ||= broken?.command;
  if (!command) fail('nothing is broken. To heal something else, name a failing check: undothat heal "npm test"');
  // Which request broke it? The agent has to know what must survive the fix.
  const found = findBreak(store, command), now = found.now, r = found.good >= 0 ? found.line[found.bad].by : undefined;
  let t = { output: found.why };
  if (found.fine) return `That check passes right now, so there is nothing to heal:\n  ${command}`;

  const files = store.git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", now]).stdout.split("\0").filter(Boolean);
  const locked = files.filter((f) => TESTS.test(f) || RULES.test(f) || command.split(/["'\s]+/).includes(f));
  const dir = store.locked(() => copyTo(store, now, "heal", { secrets: false }));
  try {
    for (let i = 1; i <= TRIES; i++) {
      const said = askAgent(dir, `This project has a failing check. Fix the code so it passes.\n\nThe check, run from this folder: ${command}\nIt says:\n${t.output}\n\n` +
        (r ? `It passed until this request by the user, which must keep working as they asked: "${r.ask}"\nWhat that request changed:\n${store.git(["diff", "--no-ext-diff", "--no-color", r.before, r.after]).stdout.slice(0, 20000)}\n\n` : "") +
        "Make the smallest change that works. Never make the check pass by taking back what the user asked for. Don't edit tests, checks or how they are run: those edits are thrown away. If the check and the request truly contradict each other, change nothing and answer with one line starting with CONTRADICTION: that says why. You can't run commands here; the check is run for you afterwards.");
      const clash = said.match(/^\W*CONTRADICTION:\W*(.+)$/m);
      for (const d of [".venv", "venv"]) if (fs.lstatSync(path.join(dir, d), { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(path.join(dir, d));
      const fixed = store.locked(() => store.commit(withFiles(store, store.readFolder(dir), now, locked), "fix"));
      const changed = store.changes(now, fixed).map((c) => c.file);
      if (!changed.length) return clash ? `No fix is possible without your decision: the check and the request contradict each other.\n  ${clash[1]}\nUndo the request, or change the check.` : `The agent changed nothing, and your project was not touched. It said:\n${said.slice(0, 1200)}`;
      t = tryIn(store, fixed, command, 120);
      if (!t.ok) continue;
      const also = checks.filter((c) => c.ok && c.command !== command && !tryIn(store, fixed, c.command, 120).ok);
      if (also.length) return `The fix would break another check, so it was thrown away:\n  ${also.map((c) => c.command).join("\n  ")}`;
      const lost = r ? takenBack(store, r, now, fixed) : null;
      store.locked(() => {
        store.git(["update-ref", "refs/undothat/fix", fixed]);
        store.save({ ...store.load(), fix: { commit: fixed, base: now, command, by: r?.id, files: changed, ...(lost?.of && lost.gone * 2 >= lost.of && { against: true }) } });
      });
      const how = !lost?.of ? "" : lost.gone * 2 >= lost.of
        ? `LOOK FIRST: this fix takes back most of ${title(r)} (${lost.gone} of the ${lost.of} lines it added). The check and the request may not fit together. If you want that request, change the check instead.\n`
        : `Kept: ${title(r)}${lost.gone ? ` (${lost.gone} of the ${lost.of} lines it added were taken out)` : ""}\n`;
      return `${how.startsWith("LOOK") ? "THE CHECK PASSES in a copy, with your tests exactly as they were:" : `HEALED in a copy. The check passes, with your tests exactly as they were:`}\n  ${command}\n${how}Your project was not changed yet. To take the fix: heal take\n\n${store.git(["diff", "--no-ext-diff", "--no-color", now, fixed]).stdout}`;
    }
    return `Not healed: after ${TRIES} tries the check still fails. Your project was not touched.\n${indent(t.output)}`;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// How many of the lines a request added does a fix take back? A line that is only adjusted doesn't count, unless it goes back to what it was.
function takenBack(store, r, now, fixed) {
  const lines = (a, b, sign) => store.git(["diff", "--no-ext-diff", "--no-color", "--no-renames", "-U0", a, b]).stdout.split("\n").filter((l) => l[0] === sign && !/^(\+\+\+|---) /.test(l)).map((l) => l.slice(1).trim()).filter((l) => /\w/.test(l));
  const words = (l) => new Set(l.match(/\w+/g)), alike = (a, b) => { const x = words(a), y = words(b), both = [...x].filter((w) => y.has(w)).length; return both / Math.max(x.size, y.size) >= 0.6; };
  const added = lines(r.before, r.after, "+"), old = new Set(lines(r.before, r.after, "-")), removed = lines(now, fixed, "-");
  const fresh = lines(now, fixed, "+").filter((l) => !old.has(l));
  const gone = added.filter((l) => {
    const i = removed.indexOf(l);
    if (i < 0) return false;
    removed.splice(i, 1);
    return !fresh.some((f) => alike(f, l));
  });
  return { of: added.length, gone: gone.length };
}

// Undo a request that newer work was built on, by having an agent take it apart in a copy.
export function untangle(store, id) {
  const { r, now, tree, stuck, dir } = store.locked(() => {
    const db = store.load(), r = pick(db, id), now = store.snapshot("now");
    if (r.undoneBy) fail(`#${r.id} is already undone. To bring it back: redo ${r.id}`);
    const { tree, stuck } = store.merge(r.after, now, r.before);
    if (!stuck.length) fail(`nothing is tangled. Just undo it: undo ${r.id}`);
    const start = store.commit(withFiles(store, tree, now, stuck), "untangle"); // the easy part is done already
    return { r, now, tree, stuck, dir: copyTo(store, start, "untangle", { secrets: false }) };
  });
  try {
    askAgent(dir, `The user wants one earlier request taken out of this project, and everything done after it kept. The request was: "${r.ask}"\n\nThis is exactly what it changed in these files at the time:\n${store.git(["diff", "--no-ext-diff", "--no-color", r.before, r.after, "--", ...stuck]).stdout.slice(0, 40000)}\n\n` +
      `Newer work was built on top. Edit only these files: ${stuck.join(", ")}. Remove what the request added, put back what it removed, also where newer work uses it, and leave all other newer work exactly as it is. You can't run commands here.`);
    for (const d of [".venv", "venv"]) if (fs.lstatSync(path.join(dir, d), { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(path.join(dir, d));
    // Only the tangled files are taken from the agent.
    const done = store.locked(() => { const read = store.readFolder(dir); return store.commit(withFiles(store, withFiles(store, tree, now, stuck), read, stuck), "untangled"); });
    if (!store.changes(now, done, stuck).length) return "The agent could not take it out. Your project was not touched.";
    const broken = (pilot(store)?.checks ?? []).filter((c) => c.ok && !tryIn(store, done, c.command, 120).ok);
    store.locked(() => {
      store.git(["update-ref", "refs/undothat/fix", done]);
      store.save({ ...store.load(), fix: { commit: done, base: now, undo: r.id, files: store.changes(now, done).map((c) => c.file), told: true } });
    });
    return `UNTANGLED in a copy: ${title(r)} is taken out, and newer work is kept.\n${broken.length ? `LOOK FIRST: without it, this check fails:\n  ${broken.map((c) => c.command).join("\n  ")}\n` : ""}Your project was not changed yet. Look at the changes, then use them: heal take\n\n${store.git(["diff", "--no-ext-diff", "--no-color", now, done]).stdout}`;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export function takeFix(store, byAgent) {
  return step(store, (db) => (db.fix?.undo ? `undo #${db.fix.undo}: ${pick(db, db.fix.undo).ask}` : `take the fix for: ${db.fix?.command ?? fail("there is no fix waiting.")}`), byAgent, (db, mine, now) => {
    if (!db.fix) fail("there is no fix waiting.");
    const { tree, stuck } = store.merge(db.fix.base, now, db.fix.commit);
    if (stuck.length) fail(`the project has changed in the same place since:\n  ${stuck.join("\n  ")}\nNothing was changed. Do it again from where you are now.`);
    const done = store.changes(now, tree);
    store.write(tree, done);
    const gone = db.fix.undo && db.requests.find((x) => x.id === db.fix.undo);
    delete db.fix;
    if (gone) {
      (mine.undoes ??= []).push(gone.id); gone.undoneBy = mine.id;
      gone.undo = { from: now, to: store.commit(tree, "undone") };
      for (const k in gone.undo) store.git(["update-ref", `refs/undothat/${gone.id}-${k}`, gone.undo[k]]);
      return `Undid ${title(gone)}. Everything after it is kept.\nFiles changed:\n  ${done.map((c) => c.file).join("\n  ")}\nChanged your mind? redo ${gone.id}`;
    }
    return `Took the fix.\nFiles changed:\n  ${done.map((c) => c.file).join("\n  ")}\nChanged your mind? Undo #${mine.id}.`;
  });
}

// Said once, with the user's next request.
export function fixNote(store) {
  if (!fs.existsSync(store.file)) return "";
  return store.locked(() => {
    const db = store.load();
    if (!db.fix || db.fix.told) return "";
    db.fix.told = true;
    store.save(db);
    return `${db.fix.against ? "A FIX TO LOOK AT" : "HEALED"}: there is a tested fix waiting for ${db.fix.command}\nIt changes ${db.fix.files.join(", ")} and leaves your tests alone.${db.fix.against ? ` But it takes back most of request #${db.fix.by}, so look before you take it.` : ""} Say "take the fix" to use it.`;
  });
}
