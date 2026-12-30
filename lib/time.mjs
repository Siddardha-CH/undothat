import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { outfit, tempFolder } from "./copies.mjs";
import { indent, pilot, withFiles } from "./autopilot.mjs";
import { APP, cleanEnv, fail, pick, title } from "./core.mjs";

// Every distinct state of the project, oldest first, with what led to it.
export function states(store, db, now) {
  const all = db.requests.filter((x) => x.after).flatMap((r) => [{ commit: r.before, by: null }, { commit: r.after, by: r }]).concat({ commit: now, by: null });
  store.trees(all.map((s) => s.commit)).forEach((tree, i) => { all[i].tree = tree; });
  return all.filter((s, i) => !i || s.tree !== all[i - 1].tree);
}

// The same states as one line of history, so git can search and blame it.
export function history(store) {
  return store.locked(() => {
    const line = states(store, store.load(), store.snapshot("now")), who = new Map(), ref = "refs/undothat/history";
    const steps = line.map((s, i) => `commit ${ref}\nmark :${i + 1}\ncommitter undothat <undothat@localhost> ${i + 1} +0000\ndata 0\n${i ? `from :${i}\n` : ""}M 040000 ${s.tree} \n\n`);
    store.git(["fast-import", "--quiet", "--force", "--done"], { input: `reset ${ref}\n\n${steps.join("")}done\n` });
    const commits = store.git(["rev-list", "--reverse", ref]).stdout.trim().split("\n");
    commits.forEach((c, i) => who.set(c, !i ? "It was there before UndoThat started." : line[i].by ? title(line[i].by) : "Changed outside a request, probably by you."));
    return { tip: commits.at(-1), who, commits, line, by: new Map(commits.map((c, i) => [c, line[i].by?.id ?? 0])) };
  });
}

const look = (files) => files.length ? `LOOK HERE: some lines were merged word by word in:\n  ${[...new Set(files)].join("\n  ")}\n` : "";

// The project now, as if some requests never happened. Later ones are taken out first.
export function without(store, db, now, ids) {
  let at = now;
  const mixed = [];
  for (const r of ids.map((i) => pick(db, i)).sort((a, b) => b.id - a.id)) {
    if (r.undoneBy) fail(`#${r.id} is already undone.`);
    const { tree, stuck, mixed: m } = store.merge(r.after, at, r.before);
    if (stuck.length) return { overlap: r, files: stuck };
    mixed.push(...m);
    at = store.commit(tree, "without");
  }
  return { commit: at, mixed };
}

// Write one state into a folder.
export function writeOut(store, commit, dir) {
  const index = path.join(store.gitDir, "copy-index"); // its own index, so the next snapshot stays fast
  store.git(["read-tree", commit], { index });
  store.git(["checkout-index", "-a", "-f", `--prefix=${dir}/`], { index });
}

// The same in a temporary folder, ready to run.
export function copyTo(store, commit, label, options) {
  const dir = tempFolder(label, options?.base);
  writeOut(store, commit, dir);
  outfit(store.root, dir, options);
  return dir;
}

// Run a command in a clean copy of one state. Exit code 0 means it works.
export function tryIn(store, commit, command, seconds) {
  const dir = store.locked(() => copyTo(store, commit, "check")), log = path.join(store.home, `check-${process.pid}.log`);
  const fd = fs.openSync(log, "w"); // a file, not a pipe, so left-over child processes can't keep us waiting
  try {
    const t = spawnSync(command, { cwd: dir, shell: true, detached: process.platform !== "win32", stdio: ["ignore", fd, fd], timeout: Math.max(1, seconds * 1000), killSignal: "SIGKILL", env: { ...cleanEnv(), CI: "1" } });
    try { if (process.platform !== "win32") process.kill(-t.pid, "SIGKILL"); } catch { /* nothing left running */ }
    const slow = t.error?.code === "ETIMEDOUT";
    const output = fs.readFileSync(log, "utf8").trim().split("\n").slice(-40).join("\n") + (slow ? `\n(stopped after ${Math.round(seconds)} seconds)` : "");
    return { ok: t.status === 0, slow, output };
  } finally {
    fs.closeSync(fd);
    fs.rmSync(log, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Find the change after which a command stopped working.
export function findBreak(store, command) {
  const { db, line, now } = store.locked(() => { const db = store.load(), now = store.snapshot("now"); return { db, now, line: states(store, db, now) }; });
  const at = { db, line, now, runs: 0, output: "" };
  at.works = (commit) => { at.runs++; const t = tryIn(store, commit, command, 120); at.output = t.output; return t.ok; };
  if (at.works(now)) return { ...at, fine: true };
  at.why = at.output;
  // Walk back from now in growing steps until it works, then close in. This finds the latest break, even if an older one was repaired.
  let good = -1, bad = line.length - 1;
  for (let far = 1; good < 0 && bad > 0; far *= 2) {
    const i = Math.max(line.length - 1 - far, 0);
    if (at.works(line[i].commit)) good = i; else bad = i;
  }
  while (good >= 0 && bad - good > 1) { const mid = (good + bad) >> 1; if (at.works(line[mid].commit)) good = mid; else bad = mid; }
  return Object.assign(at, { good, bad });
}

export function culprit(store, command) {
  const found = findBreak(store, command), { db, line, now, works, why, good, bad } = found;
  if (found.fine) return `That check passes right now, so there is nothing to blame:\n  ${command}\nMake a check that fails because of the problem, then try again.`;
  if (good < 0) return `It failed in the oldest snapshot too, so no recorded request caused it. Or the check itself can't run in a clean copy (files git ignores are not in it, except .env files and installed packages).\nOldest snapshot said:\n${found.output}`;
  const r = line[bad].by, files = store.changes(line[good].commit, line[bad].commit).map((c) => c.file);
  const head = `Searched ${line.length} versions in ${found.runs} runs. It broke here:\n  ${r ? title(r) : "a change made outside any request, probably by hand"}\n  ${files.slice(0, 15).join("\n  ")}${files.length > 15 ? `\n  and ${files.length - 15} more` : ""}\n\nThe check now says:\n${why}\n\n`;
  if (!r) return head + "There is no request to undo. Compare those files with what you expect.";
  if (r.undoneBy) return head + `That request is already undone, yet the check still fails, so something else is broken as well.`;
  // Which part of the request? Take back half of its files, right after it broke, and keep halving.
  const heals = (some) => works(store.locked(() => store.commit(withFiles(store, line[bad].commit, line[good].commit, some), "part")));
  let part = files;
  while (part.length > 1) {
    const half = part.length >> 1, a = part.slice(0, half), b = part.slice(half);
    if (heals(a)) part = a; else if (heals(b)) part = b; else break;
  }
  const whole = part.length === files.length, quoted = part.map((f) => (/[\s"']/.test(f) ? JSON.stringify(f) : f));
  const only = whole ? "" : `Only its change to ${part.join(", ")} matters. Its other ${files.length - part.length} file${files.length - part.length > 1 ? "s are" : " is"} fine.\n`;
  const say = `undo ${r.id}${whole ? "" : ` --only ${quoted.join(" ")}`}`;
  const cure = store.locked(() => {
    if (whole) return without(store, db, now, [r.id]);
    const { tree, stuck } = store.merge(r.after, now, store.commit(withFiles(store, r.after, r.before, part), "part"));
    return stuck.length ? { overlap: r, files: stuck } : { commit: store.commit(tree, "cure") };
  });
  if (cure.overlap) return `${head}${only}Newer work is built on top of it in ${cure.files.join(", ")}, so undoing it needs your agent's help: ${say} --agent`;
  return head + only + (works(cure.commit)
    ? `PROVEN: in a copy without ${whole ? `#${r.id}` : "that change"}, with everything newer kept, the check passes.\nNothing in your project was changed. To do it for real: ${say}`
    : `Undoing ${whole ? `#${r.id}` : "that"} alone does NOT fix it: something newer fails too. Nothing was changed.`);
}

export function whatif(store, ids) {
  return store.locked(() => {
    const db = store.load(), now = store.snapshot("now"), w = without(store, db, now, ids);
    if (w.overlap) fail(`newer work is built on ${title(w.overlap)} in ${w.files.join(", ")}, so it can't simply be left out.`);
    const files = store.changes(now, w.commit).map((c) => c.file);
    return `A copy of your project where ${ids.map((i) => `#${i}`).join(" and ")} never happened:\n  ${copyTo(store, w.commit, "whatif")}\nDifferent from your project in:\n  ${files.join("\n  ") || "nothing"}\n${look(w.mixed)}Your project was not changed. Delete the copy when you're done.`;
  });
}

// A new version of the project: where it all started, plus only the chosen requests.
export function remix(store, ids, { mine, byAgent }) {
  const made = store.locked(() => {
    const db = store.load(), chosen = new Set(ids.map((i) => pick(db, i)));
    const line = states(store, db, store.snapshot("now")), todo = [];
    const mixed = [];
    let at = line[0].commit, hand = 0;
    line.slice(1).forEach((s, i) => {
      if (!s.by) hand++;
      if (s.by ? chosen.has(s.by) : mine) todo.push({ by: s.by, from: line[i].commit, to: s.commit });
    });
    for (const step of todo) {
      const { tree, stuck, mixed: m } = store.merge(step.from, at, step.to); mixed.push(...m);
      const name = step.by ? title(step.by) : "your own edits";
      if (stuck.length && !byAgent) fail(`${name} builds on something you left out, in:\n  ${stuck.join("\n  ")}\nNothing was made. Add the request it builds on, or ask your agent to remix: it can fit the pieces together.`);
      if (stuck.length) step.patch = `### ${name}\n${store.git(["diff", "--no-ext-diff", "--no-color", step.from, step.to, "--", ...stuck]).stdout}`;
      at = store.commit(stuck.length ? withFiles(store, tree, at, stuck) : tree, "remix");
    }
    store.git(["update-ref", "refs/undothat/remix", at]);
    const base = path.join(path.dirname(store.root), `${path.basename(store.root)}-remix-${[...chosen].map((r) => r.id).sort((a, b) => a - b).slice(0, 8).join("-")}`);
    let dir = base;
    for (let n = 2; fs.existsSync(dir); n++) dir = `${base}-v${n}`;
    fs.mkdirSync(dir);
    writeOut(store, at, dir);
    return { at, dir, hand, chosen, mixed, patches: todo.filter((s) => s.patch).map((s) => s.patch) };
  });
  const out = [`Made a new version of your project from ${made.chosen.size} request${made.chosen.size > 1 ? "s" : ""}:\n  ${made.dir}`];
  for (const r of [...made.chosen].sort((a, b) => a.id - b.id)) out.push(`  ${title(r)}`);
  if (made.mixed.length) out.push(look(made.mixed).trim());
  if (made.hand && !mine) out.push("Left out: changes you made by hand. Add --mine to include them.");
  out.push("Your project was not changed. Files git ignores (such as .env) and installed packages are not in the new folder.");
  if (made.patches.length) out.push(`\nNOT FINISHED. These requests build on something that was left out, so the files below don't have their changes yet. Edit them in the new folder: add what each diff adds, without bringing back the requests that were left out.\n\n${made.patches.join("\n")}`);
  else for (const c of pilot(store)?.checks ?? []) {
    const t = tryIn(store, made.at, c.command, 120);
    out.push(`Your check ${t.ok ? "passes" : "FAILS"} on this version: ${c.command}${t.ok ? "" : `\n${indent(t.output)}`}`);
  }
  return out.join("\n");
}

export function lost(store, text) {
  const { tip, who } = history(store), found = [];
  for (const c of store.git(["log", "--format=%H", `-S${text}`, tip, "--"]).stdout.split("\n").filter(Boolean)) {
    if (!store.git(["rev-parse", "-q", "--verify", `${c}^`], { ok: [0, 1] }).stdout) continue;
    let file = "";
    for (const l of store.git(["diff", "--no-ext-diff", "--no-color", "--no-renames", "-U0", `-S${text}`, `${c}^`, c]).stdout.split("\n")) {
      if (/^(---|\+\+\+) [ab]\//.test(l)) file = l.slice(6).trimEnd();
      else if (l[0] === "-" && l.includes(text)) found.push(`Removed from ${file} by ${who.get(c)}\n  ${l.slice(1).trim().slice(0, 300)}`);
      else if (l[0] === "+" && l.includes(text)) found.push(`Added to ${file} by ${who.get(c)}`);
    }
  }
  return found.length ? `Newest first:\n\n${[...new Set(found)].slice(0, 20).join("\n\n")}` : `"${text}" was never added or removed in the recorded history.`;
}

export function why(store, file, line) {
  const rel = path.relative(store.root, path.resolve(file)).split(path.sep).join("/");
  const { tip, who } = history(store);
  const b = store.git(["blame", "--porcelain", "-L", `${line},${line}`, tip, "--", rel], { ok: [0, 128] });
  if (b.status) fail(`there is no line ${line} in ${rel}.`);
  const out = b.stdout.split("\n");
  return `${rel}:${line}\n  ${out.find((l) => l[0] === "\t").trim()}\n\n${who.get(out[0].split(" ")[0])}`;
}

const seen = new Map(); // a request's changes don't change, so the live page needn't work them out twice
export function storyData(store) {
  const steps = [];
  for (const r of store.load().requests.filter((x) => x.after)) {
    const key = r.before + r.after;
    if (!seen.has(key)) {
      const files = store.changes(r.before, r.after).map((f) => f.file);
      const nums = files.length ? store.git(["diff", "--no-renames", "--numstat", r.before, r.after]).stdout.split("\n").filter(Boolean).map((l) => l.split("\t")) : [];
      const sum = (i) => nums.reduce((n, l) => n + (Number(l[i]) || 0), 0);
      const diff = files.length ? store.git(["diff", "--no-ext-diff", "--no-color", "--no-renames", r.before, r.after]).stdout.split("\n") : [];
      seen.set(key, { files, add: sum(0), del: sum(1), diff: diff.slice(0, 300).map((l) => l.slice(0, 400)), more: Math.max(0, diff.length - 300) });
    }
    if (seen.get(key).files.length) steps.push({ id: r.id, ask: r.ask, at: r.at, undoneBy: r.undoneBy, ...(r.session === "git" && { git: true }), ...seen.get(key) });
  }
  return { name: path.basename(store.root), steps };
}

export function story(store) {
  const all = storyData(store);
  if (!all.steps.length) fail("nothing recorded yet.");
  const data = JSON.stringify(all).replace(/</g, "\\u003c");
  const file = path.join(store.home, "story.html");
  fs.writeFileSync(file, fs.readFileSync(path.join(APP, "story.html"), "utf8").replace("/*DATA*/null", () => data));
  return `Your project's story, ${all.steps.length} requests long:\n  ${file}\nOpen it in a browser. It contains your requests and code, so look through it before sharing.`;
}
