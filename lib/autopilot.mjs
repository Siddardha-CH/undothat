import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APP, cleanEnv, fail, HOME, title, treeOf } from "./core.mjs";
import { tryIn } from "./time.mjs";

export const BUDGET = 45; // seconds for all checks together; the hook itself gets 60
export const TESTS = /(^|\/)(tests?|specs?|__tests__|__snapshots__)\/|[._-](test|spec)s?\.|(^|\/)test_|\.snap$/i;

// These commands run by themselves, so they are kept outside the project, where an agent can't quietly change them.
export const pilotFile = (store) => path.join(HOME, "autopilot", createHash("sha256").update(store.root).digest("hex").slice(0, 16) + ".json");
export const pilot = (store) => { const f = pilotFile(store); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null; };
export function savePilot(store, p) {
  fs.mkdirSync(path.dirname(pilotFile(store)), { recursive: true });
  fs.writeFileSync(pilotFile(store), JSON.stringify(p, null, 1));
}

export function autopilot(store, [mode, ...words]) {
  const p = pilot(store), command = words.join(" ").trim();
  if (mode === "heal") {
    if (!p) fail("turn Autopilot on first.");
    if (!/^(on|off)$/.test(command)) fail("use: autopilot heal on, or autopilot heal off");
    savePilot(store, { ...p, heal: command === "on" });
    return command === "on" ? "Self-healing is on. When a request breaks a check, an agent starts fixing it in a separate copy, on your plan. You decide whether to take the fix." : "Self-healing is off.";
  }
  if (mode === "off") { fs.rmSync(pilotFile(store), { force: true }); return "Autopilot is off."; }
  if (mode === "on") {
    if (!command) fail('which check? Example: undothat autopilot on "npm test"');
    const now = store.locked(() => store.snapshot("now")), start = Date.now(), t = tryIn(store, now, command, BUDGET), took = (Date.now() - start) / 1000;
    if (t.slow) fail(`that check takes longer than ${BUDGET} seconds, and it would run after every request. Pick a faster one.`);
    if (!t.ok) fail(`that check has to pass before Autopilot can guard it. It ran in a clean copy, without most files git ignores, and said:\n${t.output}`);
    const checks = [...(p?.checks ?? []).filter((c) => c.command !== command), { command, tree: treeOf(store, now), ok: true, took }];
    if (checks.reduce((n, c) => n + (c.took ?? 0), 0) > BUDGET) fail(`your checks would take more than ${BUDGET} seconds together. Pick a faster one.`);
    savePilot(store, { ...p, root: store.root, checks });
    return `Autopilot is on. After every request that changes files it runs:\n${checks.map((c) => `  ${c.command}`).join("\n")}\nThis one took ${took.toFixed(1)} seconds.`;
  }
  if (mode) fail('use: autopilot, autopilot on "<command>", autopilot heal on, or autopilot off');
  if (!p) return 'Autopilot is off. Turn it on with: undothat autopilot on "npm test"';
  return `Autopilot is on${p.heal ? ", with self-healing" : ""}:\n${p.checks.map((c) => `  ${c.ok ? "working" : "BROKEN "}  ${c.command}`).join("\n")}${p.news ? `\n\n${p.news}` : ""}`;
}

// Called when a request has finished. Returns what the user should hear, or nothing.
export function patrol(store, session) {
  const p = pilot(store), deadline = Date.now() + BUDGET * 1000;
  if (!p) return;
  const run = (commit, command) => tryIn(store, commit, command, (deadline - Date.now()) / 1000);
  const r = store.load().requests.findLast((x) => x.session === session && x.after);
  if (!r || r.undoneBy) return;
  const tree = treeOf(store, r.after), news = [];
  let broke = false;
  for (const c of p.checks) {
    if (c.tree === tree) continue; // nothing changed since it last ran
    const t = run(r.after, c.command);
    if (t.slow) { news.push(`Not checked, it took too long: ${c.command}`); continue; }
    const was = c.ok;
    if (t.ok && !was) news.push(`WORKING AGAIN: ${c.command}\nFixed by ${title(r)}`);
    if (t.ok) {
      // Did it pass only because the tests were changed too? Put the old tests back in a copy and see.
      const edited = store.changes(r.before, r.after).filter((f) => f.status !== "A" && TESTS.test(f.file)).map((f) => f.file);
      if (edited.length && was && !r.undoes) {
        const strict = store.locked(() => store.commit(withFiles(store, r.after, r.before, edited), "old tests")), old = run(strict, c.command);
        if (!old.ok && !old.slow) news.push(`LOOK AT THIS: ${c.command} passes, but only because ${title(r)} also changed these tests:\n  ${edited.join("\n  ")}\nWith the tests as they were, it fails. That is fine if you wanted the behaviour to change.`);
      }
    } else if (was) {
      broke = true;
      const start = !r.shared && (treeOf(store, r.before) === c.tree || run(r.before, c.command).ok);
      if (r.shared) news.push(`BROKEN while several agents were working: ${c.command}\n${indent(t.output)}\nAsk "what broke it?" when they are all done.`);
      else news.push(start
        ? `BROKEN by ${title(r)}\n  ${c.command}\n${indent(t.output)}\nTested: it passed right before this request. Say "undo it" to take only this request back, or "fix it" to keep it.`
        : `BROKEN: ${c.command}\n${indent(t.output)}\nIt was already failing before ${title(r)} started, so a change made outside a request did it.`);
    }
    Object.assign(c, { tree, ok: t.ok, by: t.ok ? undefined : was ? r.id : c.by });
  }
  p.news = news.join("\n\n") || (p.checks.every((c) => c.ok) ? undefined : p.news);
  p.tell = news.length > 0; // the agent hears about it with the next request
  savePilot(store, p);
  if (broke && p.heal) {
    spawn(process.execPath, [path.join(APP, "undothat.mjs"), "heal"], { cwd: store.root, detached: true, stdio: "ignore", env: cleanEnv() }).unref();
    p.news += "\n\nSelf-healing has started on a separate copy. You'll hear when there is a fix to look at.";
  }
  return p.tell && `UndoThat Autopilot\n\n${p.news}`;
}

// A tree, but with some files taken from another state.
export function withFiles(store, tree, other, files) {
  if (!files.length) return treeOf(store, tree); // to git, no names would mean every file
  const index = path.join(store.gitDir, "copy-index");
  store.git(["read-tree", tree], { index });
  store.git(["update-index", "--force-remove", "-z", "--stdin"], { index, input: files.map((f) => f + "\0").join("") });
  const want = new Set(files), old = store.git(["ls-tree", "-r", "-z", "--full-tree", other]).stdout.split("\0").filter((l) => want.has(l.slice(l.indexOf("\t") + 1)));
  if (old.length) store.git(["update-index", "--replace", "-z", "--index-info"], { index, input: `${old.join("\0")}\0` });
  return store.git(["write-tree"], { index }).stdout.trim();
}

// The few lines of a check's output that say what went wrong.
export function indent(text) {
  const lines = (text || "(it said nothing)").split("\n"), telling = lines.filter((l) => /error|expected|assert|not ok|fail(?!\w* 0)|[✖✗×]/i.test(l) && !/^\s*at /.test(l));
  return (telling.length ? telling.slice(0, 6) : lines.slice(-6)).map((l) => `    ${l.trim().slice(0, 200)}`).join("\n");
}
