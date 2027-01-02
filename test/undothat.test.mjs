import { sweep } from "./home.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { outfit } from "../lib/copies.mjs";

const CLI = fileURLToPath(new URL("../undothat.mjs", import.meta.url));

function project(files = {}, { git = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-")));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "undothat-home-")); // never touch the real home folder
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, HOME: home, USERPROFILE: home, TMPDIR: home };
  const p = {
    dir, env,
    at: (f) => path.join(dir, f),
    write: (f, s) => { fs.mkdirSync(path.dirname(p.at(f)), { recursive: true }); fs.writeFileSync(p.at(f), s); },
    read: (f) => fs.readFileSync(p.at(f), "utf8"),
    has: (f) => fs.existsSync(p.at(f)),
    git: (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }),
    cli: (...a) => { const r = spawnSync("node", [CLI, ...a], { cwd: dir, env, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; },
    event: (hook_event_name, extra = {}) => {
      const r = spawnSync("node", [CLI, "hook"], { cwd: dir, env, encoding: "utf8", input: JSON.stringify({ hook_event_name, session_id: "s1", cwd: dir, ...extra }) });
      assert.equal(r.status, 0); assert.equal(r.stdout, "", "hooks must stay silent"); return r.stderr;
    },
    ask: (prompt, work, session_id = "s1") => {
      const err = p.event("UserPromptSubmit", { prompt, session_id }); work?.(); return err + p.event("Stop", { session_id });
    },
  };
  for (const f in files) p.write(f, files[f]);
  if (git) { p.git("init", "-q"); p.git("add", "-A"); p.git("commit", "-qm", "init"); }
  test.after(() => { for (const d of [dir, home]) sweep(d); });
  return p;
}
const lines = (...a) => a.join("\n") + "\n";
const BASE = lines("one", "", "", "two", "", "", "three", "", "", "four");

test("undoes one request and keeps later work in the same file", () => {
  const p = project({ "a.txt": BASE });
  p.ask("change one", () => p.write("a.txt", p.read("a.txt").replace("one", "ONE")));
  p.ask("change four", () => p.write("a.txt", p.read("a.txt").replace("four", "FOUR")));
  assert.equal(p.cli("undo", "1").code, 0);
  assert.equal(p.read("a.txt"), BASE.replace("four", "FOUR"));
});

test("brings back deleted files, removes added ones, keeps the user's own edits", () => {
  const p = project({ "keep.txt": "mine\n", "docs/old.md": "old\n" });
  p.ask("tidy up", () => { fs.rmSync(p.at("docs"), { recursive: true }); p.write("new/deep/x.txt", "x\n"); });
  p.write("keep.txt", "mine, edited\n");
  p.write("by-hand.txt", "hi\n");
  p.cli("undo", "1");
  assert.equal(p.read("docs/old.md"), "old\n");
  assert.equal(p.has("new"), false);
  assert.equal(p.read("keep.txt"), "mine, edited\n");
  assert.equal(p.read("by-hand.txt"), "hi\n");
});

test("an undo can be undone", () => {
  const p = project({ "a.txt": "a\n" });
  p.ask("make it b", () => p.write("a.txt", "b\n"));
  p.cli("undo", "1");
  assert.match(p.cli("undo", "1").out, /already undone. To bring it back: redo 1/);
  p.cli("undo", "2");
  assert.equal(p.read("a.txt"), "b\n");
  assert.equal(p.cli("undo", "1").code, 0, "can be undone again");
  assert.equal(p.read("a.txt"), "a\n");
});

test("overlap: changes nothing from the terminal, guides an agent", () => {
  const p = project({ "a.txt": "x\n", "b.txt": "b\n" });
  p.ask("both", () => { p.write("a.txt", "x1\n"); p.write("b.txt", "b1\n"); });
  p.ask("more a", () => p.write("a.txt", "x12\n"));
  const r = p.cli("undo", "1");
  assert.equal(r.code, 1); assert.match(r.out, /Nothing was changed/);
  assert.equal(p.read("b.txt"), "b1\n");
  p.event("UserPromptSubmit", { prompt: "undo both" });
  const a = p.cli("undo", "1", "--agent").out;
  assert.match(a, /NOT FINISHED[\s\S]*a\.txt[\s\S]*\+x1/);
  assert.equal(p.read("a.txt"), "x12\n", "no conflict markers");
  assert.equal(p.read("b.txt"), "b\n");
  p.write("a.txt", "x2\n");
  p.event("Stop");
  assert.match(p.cli("list").out, /both\n.*undone by #3/);
  p.cli("undo", "3");
  assert.equal(p.read("a.txt"), "x12\n"); assert.equal(p.read("b.txt"), "b1\n");
});

test("never touches the user's git", () => {
  const p = project({ "a.txt": "a\n" });
  p.write("staged.txt", "s\n"); p.git("add", "staged.txt");
  const state = () => p.git("status", "--porcelain").stdout + p.git("log", "--all", "--oneline").stdout + p.git("stash", "list").stdout;
  const before = state();
  p.ask("edit", () => p.write("a.txt", "b\n"));
  p.cli("undo", "1");
  assert.equal(state(), before);
});

test("ignored files are not copied", () => {
  const p = project({ ".gitignore": ".env\n", ".env": "SECRET=hunter2\n", "a.txt": "a\n" });
  p.ask("edit", () => { p.write("a.txt", "b\n"); p.write("node_modules/x/i.js", "1"); });
  assert.doesNotMatch(p.cli("list").out, /\.env|node_modules/);
  const files = spawnSync("git", ["--git-dir", p.at(".undothat/git"), "ls-files"], { encoding: "utf8" }).stdout;
  assert.doesNotMatch(files, /\.env|node_modules|\.undothat/);
});

test("bytes, modes, links and odd names survive", () => {
  const names = ["sp ace.txt", process.platform === "win32" ? "[x].txt" : "[x]*.txt", "héllo ☃.txt", "-dash.txt"];
  const p = project({ ".gitattributes": "* text=auto eol=crlf\n*.bin filter=lfs\n", "crlf.txt": "a\r\nb\n", "run.sh": "#!/bin/sh\n" });
  const bin = Buffer.from([0, 255, 13, 10, 1]);
  fs.writeFileSync(p.at("i.bin"), bin); fs.chmodSync(p.at("run.sh"), 0o755); fs.symlinkSync("run.sh", p.at("link"));
  for (const n of names) p.write(n, n);
  p.ask("delete all", () => { for (const n of [...names, "crlf.txt", "i.bin", "run.sh", "link"]) fs.rmSync(p.at(n)); });
  assert.equal(p.cli("undo", "1").code, 0);
  for (const n of names) assert.equal(p.read(n), n);
  assert.equal(p.read("crlf.txt"), "a\r\nb\n");
  assert.deepEqual(fs.readFileSync(p.at("i.bin")), bin);
  assert.ok(process.platform === "win32" || fs.statSync(p.at("run.sh")).mode & 0o100);
  assert.equal(fs.readlinkSync(p.at("link")), "run.sh");
});

test("works without git, from a subfolder, and with nested repositories", () => {
  const p = project({ "src/a.txt": "a\n" }, { git: false });
  fs.mkdirSync(p.at("nested")); spawnSync("git", ["init", "-q"], { cwd: p.at("nested") }); // no commits yet
  const err = p.ask("edit", () => p.write("src/a.txt", "b\n"));
  assert.equal(err, "");
  const r = spawnSync("node", [CLI, "undo", "1"], { cwd: p.at("src"), env: p.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.read("src/a.txt"), "a\n");
});

test("records interrupted, continued and duplicate events once", () => {
  const p = project({ "a.txt": "a\n" });
  p.event("UserPromptSubmit", { prompt: "first" }); p.event("UserPromptSubmit", { prompt: "first" }); // installed twice
  p.write("a.txt", "b\n"); // interrupted, no Stop
  p.event("UserPromptSubmit", { prompt: "second" });
  p.write("c.txt", "c\n"); p.event("Stop"); p.write("d.txt", "d\n"); p.event("Stop"); // continued by another hook
  p.ask("just a question");
  const out = p.cli("list").out;
  assert.equal(out.match(/^#/gm).length, 2, out);
  assert.match(out, /second\n\s+c\.txt, d\.txt/);
});

// Two or more agents working in one folder. Each step is [who, file, change].
function crowd(p, steps, asks) {
  for (const who in asks) hear(p, "UserPromptSubmit", { prompt: asks[who], session_id: who });
  for (const [who, f, change] of steps) {
    if (f === "stop") { hear(p, "Stop", { session_id: who }); continue; }
    if (f === "$") { change(); hear(p, "PostToolUse", { session_id: who, tool_name: "Bash", tool_input: { command: "x" } }); continue; }
    p.write(f, change(p.has(f) ? p.read(f) : "")); hear(p, "PostToolUse", { session_id: who, tool_name: "Edit", tool_input: { file_path: p.at(f) } });
  }
}

test("two agents at once can be told apart, and undone one by one", () => {
  const p = project({ "a.txt": BASE, "old.txt": "x\n" });
  crowd(p, [
    ["A", "a.txt", (s) => s.replace("one", "ONE")], ["B", "b.txt", () => "b1\n"], ["B", "a.txt", (s) => s.replace("four", "FOUR")], ["A", "c.txt", () => "c\n"],
    ["B", "$", () => fs.rmSync(p.at("old.txt"))], ["A", "a.txt", (s) => s.replace("two", "TWO")], ["B", "stop"], ["A", "a.txt", (s) => s.replace("three", "THREE")], ["A", "stop"],
  ], { A: "shout the first three", B: "shout the last, tidy up" });
  const all = p.read("a.txt"), list = p.cli("list").out;
  assert.match(list, /#1.*shout the first three\n\s+a\.txt, c\.txt\n#2.*tidy up\n\s+a\.txt, b\.txt, old\.txt/); assert.doesNotMatch(list, /same time/);
  p.cli("undo", "1"); assert.equal(p.read("a.txt"), BASE.replace("four", "FOUR")); assert.equal(p.has("c.txt"), false); assert.equal(p.has("b.txt"), true); assert.equal(p.has("old.txt"), false);
  p.cli("redo", "1"); assert.equal(p.read("a.txt"), all);
  p.cli("undo", "2"); assert.equal(p.read("a.txt"), BASE.replace("one", "ONE").replace("two", "TWO").replace("three", "THREE")); assert.equal(p.has("old.txt"), true); assert.equal(p.has("b.txt"), false);
  assert.match(p.cli("culprit", `node -e "process.exit(require('fs').existsSync('c.txt')?1:0)"`).out, /redo #1: shout the first three/);
});

test("three agents, an interruption, and one that only answers", () => {
  const p = project({ "a.txt": "a\n" });
  crowd(p, [["A", "1.txt", () => "1\n"], ["C", "3.txt", () => "3\n"], ["C", "stop"], ["B", "stop"], ["A", "1.txt", () => "11\n"]], { A: "one", B: "just asking", C: "three" });
  step(p, "hello", () => {}); // a fourth, quick one
  hear(p, "UserPromptSubmit", { prompt: "one again", session_id: "A" }); // A was interrupted
  p.write("1.txt", "111\n"); hear(p, "Stop", { session_id: "A" }); hear(p, "UserPromptSubmit", { prompt: "x", session_id: "Z" }); hear(p, "Stop", { session_id: "Z" });
  const out = p.cli("list").out;
  assert.match(out, /one\n\s+1\.txt\n#3.*three\n\s+3\.txt\n.*one again\n\s+1\.txt/); assert.doesNotMatch(out, /just asking|hello|same time/);
  p.cli("undo", "1"); assert.match(p.cli("undo", "1").out, /overlaps|already undone/); p.cli("undo", "3"); assert.equal(p.has("3.txt"), false);
});

test("a later group of agents never disturbs an earlier one that clashed", () => {
  const p = project({ "a.txt": "value = one\n" });
  crowd(p, [["A", "a.txt", () => "value = two\n"], ["B", "a.txt", () => "value = three\n"], ["A", "a.txt", () => "value = four\n"], ["A", "stop"], ["B", "stop"]], { A: "first A", B: "first B" });
  crowd(p, [["A", "x.txt", () => "x\n"], ["B", "y.txt", () => "y\n"], ["A", "stop"], ["B", "stop"]], { A: "second A", B: "second B" });
  const out = p.cli("list").out;
  assert.match(out, /first A[\s\S]*first B[\s\S]*second A\n\s+x\.txt\n[\s\S]*second B\n\s+y\.txt/); assert.equal(out.match(/another agent/g).length, 2);
});

test("an agent that edits a file outside the project doesn't confuse who did what", () => {
  const p = project({ "a.txt": BASE }), out = path.join(p.env.HOME, "elsewhere.txt");
  for (const who of ["A", "B"]) hear(p, "UserPromptSubmit", { prompt: who === "A" ? "first" : "second", session_id: who });
  const edit = (who, file) => hear(p, "PostToolUse", { session_id: who, tool_name: "Edit", tool_input: { file_path: file } });
  p.write("a.txt", BASE.replace("one", "ONE")); edit("A", p.at("a.txt")); fs.writeFileSync(out, "x"); edit("B", out); p.write("b.txt", "b\n"); edit("B", p.at("b.txt"));
  hear(p, "Stop", { session_id: "A" }); hear(p, "Stop", { session_id: "B" });
  assert.match(p.cli("list").out, /first\n\s+a\.txt\n[^]*second\n\s+b\.txt/); assert.doesNotMatch(p.cli("list").out, /same time/); assert.equal(fs.readFileSync(out, "utf8"), "x");
});

test("says so when two agents really can't be told apart", () => {
  const p = project({ "a.txt": "value = one\n" });
  crowd(p, [["A", "a.txt", () => "value = two\n"], ["B", "a.txt", () => "value = three\n"], ["A", "a.txt", () => "value = four\n"], ["A", "stop"], ["B", "stop"]], { A: "A", B: "B" });
  assert.equal(p.cli("list").out.match(/another agent/g).length, 2); assert.equal(p.read("a.txt"), "value = four\n");
});

test("simultaneous hooks do not lose requests, even around a lock left by a crash", async () => {
  for (const crashed of [null, "999999", "", String(process.pid)]) { // the last: the number now belongs to another program
    const p = project({ "a.txt": "a\n" }), lock = p.at(".undothat/lock"), said = [];
    if (crashed !== null) { p.ask("first", () => p.write("a.txt", "b\n")); fs.writeFileSync(lock, crashed); if (crashed !== "999999") fs.utimesSync(lock, 1, 1); }
    await Promise.all([..."abcdefghijkl"].map((s) => new Promise((done) => {
      const c = spawn("node", [CLI, "hook"], { cwd: p.dir, env: p.env });
      for (const o of [c.stdout, c.stderr]) o.on("data", (d) => said.push(String(d)));
      c.stdin.end(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: s, prompt: s, cwd: p.dir })); c.on("close", done);
    })));
    const asks = JSON.parse(p.read(".undothat/requests.json")).requests.map((r) => r.ask).filter((a) => a.length === 1).sort().join("");
    assert.equal(asks, "abcdefghijkl", said.join("").slice(0, 900)); assert.equal(fs.existsSync(lock), false);
    assert.deepEqual(fs.readdirSync(p.at(".undothat")).filter((f) => /tmp|old/.test(f)), []);
  }
});

test("understands Cursor's events, and tells its parallel agents apart", () => {
  const p = project({ "a.txt": BASE, "b.txt": "b\n" }), at = (id) => ({ conversation_id: id, workspace_roots: [p.dir] });
  const say = (event, id, more) => { const r = spawnSync("node", [CLI, "hook"], { cwd: p.dir, env: p.env, encoding: "utf8", input: JSON.stringify({ hook_event_name: event, ...at(id), ...more }) }); assert.equal(r.stderr, ""); return r.stdout.trim(); };
  assert.equal(say("beforeSubmitPrompt", "A", { prompt: "shout" }), '{"continue":true}'); say("beforeSubmitPrompt", "B", { prompt: "tidy" });
  p.write("a.txt", BASE.replace("one", "ONE")); assert.equal(say("afterFileEdit", "A", { file_path: p.at("a.txt") }), "");
  p.write("a.txt", p.read("a.txt").replace("four", "FOUR")); say("afterFileEdit", "B", { file_path: p.at("a.txt") });
  assert.equal(say("stop", "B"), ""); say("stop", "A");
  assert.match(p.cli("list").out, /shout[\s\S]*tidy/); assert.equal(p.cli("undo", "1").code, 0); assert.equal(p.read("a.txt"), BASE.replace("four", "FOUR"));
});

test("refuses the home folder and bad input without blocking the agent", () => {
  const p = project({}, { git: false });
  const r = spawnSync("node", [CLI, "list"], { cwd: p.dir, env: { ...process.env, HOME: p.dir, USERPROFILE: p.dir }, encoding: "utf8" });
  assert.match(r.stderr, /refusing/);
  assert.equal(spawnSync("node", [CLI, "hook"], { cwd: p.dir, input: "not json" }).status, 0);
  assert.match(p.cli("undo").out, /which one/);
  assert.match(p.cli("undo", "9").out, /no request #9/);
});

test("install keeps existing settings, is repeatable, and uninstall restores them", () => {
  const mine = { model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
  const p = project({ "a.txt": "a\n" });
  p.write(".claude/settings.local.json", JSON.stringify(mine));
  p.cli("install", "--claude", "--codex", "--cursor");
  assert.equal(p.cli("install", "--claude", "--codex", "--cursor").code, 0);
  const s = JSON.parse(p.read(".claude/settings.local.json"));
  assert.equal(s.model, "opus"); assert.equal(s.hooks.Stop.length, 2); assert.equal(s.hooks.UserPromptSubmit.length, 1);
  assert.equal(JSON.parse(p.read(".cursor/hooks.json")).version, 1);
  assert.ok(fs.existsSync(path.join(p.env.HOME, ".undothat", "undothat.mjs")));
  assert.ok(fs.existsSync(path.join(p.env.HOME, ".undothat", "story.html")));
  assert.ok(p.has(".agents/skills/undothat/SKILL.md"));
  assert.doesNotMatch(p.read(".claude/skills/undothat/SKILL.md"), /PLUGIN_ROOT/);
  assert.equal(p.git("status", "--porcelain").stdout, "", "nothing to commit by accident");
  p.cli("autopilot", "on", "exit 0");
  p.cli("uninstall");
  assert.match(p.cli("autopilot").out, /is off/);
  assert.deepEqual(JSON.parse(p.read(".claude/settings.local.json")), mine);
  assert.equal(p.has(".codex/hooks.json") || p.has(".cursor/hooks.json") || p.has(".claude/skills/undothat"), false);
  p.write(".claude/settings.local.json", "{ broken");
  assert.match(p.cli("install", "--claude").out, /left alone/);
  assert.equal(p.read(".claude/settings.local.json"), "{ broken");
});

// A shop where request 2 breaks the price, and 1 and 3 are fine.
function shop() {
  const p = project({ "shop.mjs": lines("export const price = (x) => x * 1.2;", "", "", "", "export const name = (s) => s;"), "head.txt": "Bread baked at 4am\n", ".gitignore": "node_modules\n" });
  p.write("node_modules/dep/index.mjs", "export default 1;\n"); p.write("node_modules/dep/package.json", '{"main":"index.mjs","type":"module"}');
  p.ask("trim names", () => p.write("shop.mjs", p.read("shop.mjs").replace("=> s;", "=> s.trim();")));
  p.ask("tax is 0.2", () => p.write("shop.mjs", p.read("shop.mjs").replace("1.2", "0.2")));
  p.ask("punchier headline", () => p.write("head.txt", "BREAD. NOW.\n"));
  return p;
}
const CHECK = `node --input-type=module -e "import 'dep'; import { price } from './shop.mjs'; process.exit(price(10) === 12 ? 0 : 1)"`;
const copies = (p) => fs.readdirSync(p.env.HOME).filter((f) => f.startsWith("undothat-check-"));

test("culprit names the request, proves the cure and changes nothing", () => {
  const p = shop(), before = p.read("shop.mjs"), old = copies(p);
  const { out, code } = p.cli("culprit", CHECK);
  assert.equal(code, 0, out);
  assert.match(out, /broke here:\n  #2 "tax is 0\.2"/); assert.match(out, /PROVEN: in a copy without #2/);
  assert.equal(p.read("shop.mjs"), before);
  assert.deepEqual(copies(p), old, "cleans up its copies");
  p.cli("undo", "2");
  assert.match(p.cli("culprit", CHECK).out, /passes right now/);
});

test("culprit is honest when it can't blame a request", () => {
  const p = shop();
  assert.match(p.cli("culprit", "exit 1").out, /failed in the oldest snapshot too/);
  p.write("by-hand.txt", "oops\n");
  assert.match(p.cli("culprit", `node -e "process.exit(require('fs').existsSync('by-hand.txt') ? 1 : 0)"`).out, /outside any request/);
  p.ask("break it again", () => p.write("shop.mjs", p.read("shop.mjs").replace("0.2", "0.3")));
  assert.match(p.cli("culprit", CHECK).out, /#2[\s\S]*Newer work is built on top of it in shop\.mjs/);
});

test("culprit says when undoing one request is not enough", () => {
  const p = project({ "a.txt": "a\n" });
  p.ask("first", () => p.write("bad1", "x")); p.ask("second", () => p.write("bad2", "x"));
  assert.match(p.cli("culprit", `node -e "const f=require('fs');process.exit(f.existsSync('bad1')||f.existsSync('bad2')?1:0)"`).out, /"first"[\s\S]*does NOT fix it/);
});

test("whatif makes a separate copy without the chosen requests", () => {
  const p = shop(), out = p.cli("whatif", "1", "#3").out, dir = out.match(/^  (\/.*|[A-Z]:.*)$/m)[1];
  test.after(() => sweep(dir));
  assert.equal(fs.readFileSync(path.join(dir, "head.txt"), "utf8"), "Bread baked at 4am\n");
  assert.match(fs.readFileSync(path.join(dir, "shop.mjs"), "utf8"), /0\.2[\s\S]*=> s;/);
  assert.ok(fs.existsSync(path.join(dir, "node_modules/dep/index.mjs")));
  assert.equal(p.read("head.txt"), "BREAD. NOW.\n");
  assert.match(p.cli("list").out, /punchier/);
});

// Like event(), but returns what the hook says.
const hear = (p, hook_event_name, extra = {}) => {
  const r = spawnSync("node", [CLI, "hook"], { cwd: p.dir, env: p.env, encoding: "utf8", input: JSON.stringify({ hook_event_name, session_id: "s1", cwd: p.dir, ...extra }) });
  assert.equal(r.stderr, "", `the ${hook_event_name} hook complained`); assert.equal(r.status, 0);
  return r.stdout;
};
const TOTAL = `node -e "import('./calc.mjs').then(m => { if (m.add(2, 2) !== 4) { console.log('add is wrong'); process.exit(1); } })"`;
function calc() { return project({ "calc.mjs": "export const add = (a, b) => a + b;\n", "test/calc.test.mjs": "import { add } from '../calc.mjs'; if (add(2, 2) !== 4) process.exit(1);\n" }); }
const step = (p, prompt, work) => { hear(p, "UserPromptSubmit", { prompt }); work?.(); const out = hear(p, "Stop"); return out && JSON.parse(out).systemMessage; };

test("autopilot reports the request that broke a check, once, and hands it to the agent", () => {
  const p = calc();
  assert.match(p.cli("autopilot", "on", TOTAL).out, /Autopilot is on/);
  assert.equal(step(p, "add a readme", () => p.write("README.md", "hi\n")), "");
  const news = step(p, "make add faster", () => p.write("calc.mjs", "export const add = (a, b) => a - b;\n"));
  assert.match(news, /BROKEN by #2 "make add faster"[\s\S]*add is wrong[\s\S]*passed right before/);
  assert.match(p.cli("autopilot").out, /BROKEN/);
  assert.match(JSON.parse(hear(p, "UserPromptSubmit", { prompt: "undo it" })).hookSpecificOutput.additionalContext, /#2 "make add faster"/);
  p.cli("undo", "2", "--agent");
  assert.match(JSON.parse(hear(p, "Stop")).systemMessage, /WORKING AGAIN/);
  assert.equal(hear(p, "UserPromptSubmit", { prompt: "thanks" }).includes("BROKEN"), false);
});

test("autopilot does not repeat itself or blame a request for hand edits", () => {
  const p = calc();
  p.cli("autopilot", "on", TOTAL);
  p.write("calc.mjs", "export const add = () => 0;\n");
  assert.match(step(p, "add a readme", () => p.write("README.md", "hi\n")), /already failing before #1/);
  assert.equal(step(p, "more readme", () => p.write("README.md", "hi there\n")), "");
});

test("autopilot notices tests that were changed to pass", () => {
  const p = calc();
  p.cli("autopilot", "on", "node test/calc.test.mjs");
  const news = step(p, "tidy the maths", () => { p.write("calc.mjs", "export const add = (a, b) => a * b + 1;\n"); p.write("test/calc.test.mjs", "process.exit(0);\n"); });
  assert.match(news, /only because #1 "tidy the maths" also changed these tests:\n  test\/calc\.test\.mjs/);
  assert.equal(step(p, "add a test", () => p.write("test/more.test.mjs", "\n")), "", "new tests are fine");
});

test("autopilot only guards checks that pass, keeps its commands outside the project, and turns off", () => {
  const p = calc();
  assert.match(p.cli("autopilot", "on", "exit 3").out, /has to pass/);
  assert.match(p.cli("autopilot").out, /is off/);
  p.cli("autopilot", "on", TOTAL);
  assert.equal(p.has(".undothat/autopilot.json"), false);
  p.cli("autopilot", "off");
  assert.equal(step(p, "break it", () => p.write("calc.mjs", "nope\n")), "");
});

test("a check that hangs is stopped, with everything it started", { skip: process.platform === "win32" }, async () => {
  const p = calc(), mark = `98765.${process.pid}`, start = Date.now();
  const app = p.at("app");
  fs.cpSync(path.dirname(CLI), app, { recursive: true, filter: (f) => !/[\\/](test|bench)$/.test(f) });
  const file = path.join(app, "lib", "autopilot.mjs");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("BUDGET = 45", "BUDGET = 1"));
  const r = spawnSync("node", [path.join(app, "undothat.mjs"), "autopilot", "on", `sleep ${mark} & sleep ${mark}; true`], { cwd: p.dir, env: p.env, encoding: "utf8" });
  assert.match(r.stderr, /takes longer than/); assert.ok(Date.now() - start < 15000);
  assert.equal(spawnSync("pgrep", ["-f", `sleep ${mark}`]).stdout.toString(), "");
});

const remixDir = (p, out) => { const d = out.match(/requests?:\n  (.*)/)[1]; test.after(() => sweep(d)); return (f) => path.join(d, f); };

test("remix builds a new project from only the chosen requests", () => {
  const p = shop(), before = p.git("status", "--porcelain").stdout + p.read("shop.mjs") + p.read("head.txt");
  p.cli("undo", "1"); // an undone request can still be chosen
  p.write("mine.txt", "by hand\n");
  const out = p.cli("remix", "3", "1").out, at = remixDir(p, out);
  assert.match(out, /from 2 requests/); assert.match(out, /Left out: changes you made by hand/);
  assert.equal(fs.readFileSync(at("head.txt"), "utf8"), "BREAD. NOW.\n");
  assert.match(fs.readFileSync(at("shop.mjs"), "utf8"), /1\.2[\s\S]*s\.trim\(\)/);
  assert.equal(fs.existsSync(at("mine.txt")) || fs.existsSync(at("node_modules")) || fs.existsSync(at(".undothat")), false);
  const again = p.cli("remix", "1", "3", "--mine").out, at2 = remixDir(p, again);
  assert.notEqual(at2(""), at(""), "never overwrites an earlier remix");
  assert.ok(fs.existsSync(at2("mine.txt")));
  p.cli("undo", "4"); fs.rmSync(p.at("mine.txt"));
  assert.equal(p.git("status", "--porcelain").stdout + p.read("shop.mjs") + p.read("head.txt"), before);
});

test("remix: a request built on a missing one is refused, or handed to the agent", () => {
  const p = project({ "a.txt": "x\n", "b.txt": "b\n" });
  p.ask("first", () => p.write("a.txt", "x1\n"));
  p.ask("second", () => { p.write("a.txt", "x12\n"); p.write("b.txt", "b2\n"); });
  const siblings = () => fs.readdirSync(path.dirname(p.dir)).filter((f) => f.startsWith(path.basename(p.dir) + "-remix"));
  const no = p.cli("remix", "2");
  assert.equal(no.code, 1); assert.match(no.out, /builds on something you left out, in:\n  a\.txt/); assert.deepEqual(siblings(), []);
  const out = p.cli("remix", "2", "--agent").out, at = remixDir(p, out);
  assert.match(out, /NOT FINISHED[\s\S]*"second"[\s\S]*\+x12/);
  assert.equal(fs.readFileSync(at("a.txt"), "utf8"), "x\n"); assert.equal(fs.readFileSync(at("b.txt"), "utf8"), "b2\n");
});

test("remix runs the autopilot checks on the new version", () => {
  const p = calc();
  p.cli("autopilot", "on", TOTAL);
  step(p, "readme", () => p.write("README.md", "hi\n"));
  step(p, "break it", () => p.write("calc.mjs", "export const add = () => 0;\n"));
  let out = p.cli("remix", "1").out; remixDir(p, out); assert.match(out, /check passes/);
  out = p.cli("remix", "2").out; remixDir(p, out); assert.match(out, /check FAILS/);
});

test("lost and why explain where things went and came from", () => {
  const p = shop();
  assert.match(p.cli("lost", "baked at 4am").out, /Removed from head\.txt by #3 "punchier headline"\n  Bread baked at 4am/);
  assert.match(p.cli("lost", "zzz").out, /never added or removed/);
  assert.match(p.cli("why", "shop.mjs", "1").out, /#2 "tax is 0\.2"/);
  assert.match(p.cli("why", "shop.mjs", "2").out, /before UndoThat/);
  assert.match(p.cli("why", "shop.mjs", "99").out, /no line 99/);
});

test("the story page holds every request and can't be broken out of", () => {
  const p = project({ "a.txt": "a\n" });
  p.ask('</script><img src=x onerror=alert(1)> $& "hi"', () => p.write("a.txt", "</script>\n"));
  assert.equal(p.cli("story").code, 0);
  const html = p.read(".undothat/story.html");
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.match(html, /<script type="module">/, "a plain script clashes with browser names such as top");
  const data = JSON.parse(html.match(/let S = (.*);/)[1]);
  assert.equal(data.steps[0].ask, '</script><img src=x onerror=alert(1)> $& "hi"');
});

test("back returns the whole project to a moment, and can be undone", () => {
  const p = project({ "a.txt": "0\n" });
  p.ask("one", () => p.write("a.txt", "1\n")); p.ask("two", () => p.write("b.txt", "2\n")); p.cli("undo", "1"); // #3
  p.write("hand.txt", "h\n");
  p.cli("back", "2");
  assert.equal(p.read("a.txt"), "1\n"); assert.equal(p.read("b.txt"), "2\n"); assert.equal(p.has("hand.txt"), false);
  assert.doesNotMatch(p.cli("list").out.split("#2")[0], /undone/, "#1 is alive again at that moment");
  p.cli("undo", "4");
  assert.equal(p.read("a.txt"), "0\n"); assert.equal(p.read("hand.txt"), "h\n");
  assert.match(p.cli("list").out.split("#2")[0], /undone by #3/);
  p.cli("back", "1", "--before");
  assert.equal(p.read("a.txt"), "0\n"); assert.equal(p.has("b.txt"), false);
});

test("a new chat hears where the user left off, briefly", () => {
  const p = project({ "a.txt": "a\n" });
  assert.equal(hear(p, "SessionStart", { source: "startup" }), "");
  for (let i = 1; i <= 8; i++) step(p, `change ${i}`, () => p.write("a.txt", `${i}\n`));
  const text = JSON.parse(hear(p, "SessionStart", { source: "startup" })).hookSpecificOutput.additionalContext;
  assert.match(text, /#8 "change 8"/); assert.doesNotMatch(text, /change 3"/); assert.ok(text.length < 900);
  assert.equal(hear(p, "SessionStart", { source: "resume" }), "");
});

test("commits turns requests into git history without touching the user's work", () => {
  const p = project({ "a.txt": "a\n" });
  p.git("config", "user.name", "Ada"); p.git("config", "user.email", "ada@example.com");
  p.write("early.txt", "before UndoThat\n");
  p.ask("Add b", () => p.write("b.txt", "b\n"));
  p.write("hand.txt", "h\n");
  p.ask(`A very long request that goes on and on about what should be changed in this project\nwith a second line`, () => p.write("a.txt", "aa\n"));
  const state = () => p.git("status", "--porcelain").stdout + p.git("rev-parse", "HEAD", "--abbrev-ref", "HEAD").stdout + p.git("diff", "--cached").stdout;
  const before = state(), { out, code } = p.cli("commits");
  assert.equal(code, 0, out); assert.equal(state(), before);
  const log = p.git("log", "--reverse", "--format=%s|%an", "undothat/history").stdout.trim().split("\n");
  assert.deepEqual(log, ["init|t", "Work from before the recorded requests|Ada", "Add b|Ada", "Changes made by hand|Ada", "A very long request that goes on and on about what should be changed…|Ada"]);
  assert.match(p.git("log", "-1", "--format=%b", "undothat/history").stdout, /with a second line\n\nUndoThat-Request: 2/);
  p.git("add", "-A"); assert.equal(p.git("diff", "--cached", "undothat/history").stdout, "", "the branch ends exactly where the project is");
  assert.match(p.cli("commits").out, /already exists/);
  p.git("commit", "-qm", "all of it"); // nothing twice
  assert.match(p.cli("commits", "again").out, /already in your last commit/);
  p.ask("Add c", () => p.write("c.txt", "c\n"));
  assert.match(p.cli("commits", "more").out, /with 1 commit:/);
  assert.equal(p.git("for-each-ref", "refs/undothat-export").stdout, "");
});

test("commits works in a repository without commits, and explains when it can't", () => {
  const p = project({ "a.txt": "a\n" }, { git: false });
  p.ask("x", () => p.write("a.txt", "b\n"));
  assert.match(p.cli("commits").out, /doesn't use git yet/);
  p.git("init", "-q"); p.git("config", "user.name", "Ada"); p.git("config", "user.email", "a@b.c");
  assert.match(p.cli("commits").out, /with 2 commits/);
  assert.match(p.cli("commits", "bad..name").out, /not a valid branch name/);
});

// A stand-in for the user's agent: runs the given code in the copy.
function agent(p, code) {
  const bin = path.join(p.env.HOME, "bin"); fs.mkdirSync(bin, { recursive: true });
  const body = `const fs = require("fs"); const prompt = fs.readFileSync(0, "utf8");\n${code}\n`;
  if (process.platform === "win32") { fs.writeFileSync(path.join(bin, "claude.js"), body); fs.writeFileSync(path.join(bin, "claude.cmd"), '@node "%~dp0claude.js" %*\r\n'); } // the way npm installs it there
  else fs.writeFileSync(path.join(bin, "claude"), `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  for (const k of Object.keys(p.env)) if (/^path$/i.test(k)) delete p.env[k]; // Windows calls it Path
  p.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
}
// Two lines, so a good fix can keep one of them.
const brokenCalc = () => { const p = calc(); p.cli("autopilot", "on", "node test/calc.test.mjs"); step(p, "log each sum", () => p.write("calc.mjs", "export const add = (a, b) => {\n  console.log(a);\n  return a - b;\n};\n")); return p; };

test("heal fixes in a copy, proves it, and waits for the user", () => {
  const p = brokenCalc(), broken = p.read("calc.mjs");
  agent(p, `if (!prompt.includes("log each sum") || !process.env.UNDOTHAT_OFF) process.exit(9); fs.writeFileSync("calc.mjs", fs.readFileSync("calc.mjs", "utf8").replace("a - b", "a + b"));`);
  const out = p.cli("heal").out;
  assert.match(out, /HEALED in a copy[\s\S]*Kept: #1 "log each sum"[\s\S]*\+.*a \+ b/);
  assert.equal(p.read("calc.mjs"), broken, "not changed yet");
  const note = JSON.parse(hear(p, "UserPromptSubmit", { prompt: "take the fix" }));
  assert.match(note.systemMessage, /tested fix waiting/);
  p.cli("heal", "take", "--agent");
  assert.match(JSON.parse(hear(p, "Stop")).systemMessage, /WORKING AGAIN/);
  assert.match(p.read("calc.mjs"), /console\.log[\s\S]*a \+ b/);
  assert.match(p.cli("heal", "take").out, /no fix waiting/);
  assert.match(p.cli("heal").out, /nothing is broken/);
});

test("heal says so when a fix takes back the request", () => {
  const p = brokenCalc();
  agent(p, `fs.writeFileSync("calc.mjs", "export const add = (a, b) => a + b;\\n");`);
  const out = p.cli("heal").out;
  assert.match(out, /LOOK FIRST: this fix takes back most of #1 "log each sum" \(3 of the 3/); assert.doesNotMatch(out, /HEALED/);
  assert.match(JSON.parse(hear(p, "UserPromptSubmit", { prompt: "ok" })).systemMessage, /takes back most of request #1/);
});

test("heal can't be won by cheating", () => {
  const p = brokenCalc();
  agent(p, `fs.writeFileSync("test/calc.test.mjs", "process.exit(0)");`);
  assert.match(p.cli("heal").out, /agent changed nothing/);
  agent(p, `fs.writeFileSync("test/calc.test.mjs", "process.exit(0)"); fs.appendFileSync("calc.mjs", "// fixed\\n");`);
  assert.match(p.cli("heal").out, /Not healed: after 2 tries/);
  agent(p, `console.log("CONTRADICTION: the test wants pounds, the request wants pennies");`);
  assert.match(p.cli("heal").out, /contradict each other[\s\S]*wants pennies/);
  agent(p, `console.error("rate limited"); process.exit(1);`);
  assert.match(p.cli("heal").out, /the agent stopped: rate limited/);
  assert.deepEqual(fs.readdirSync(p.env.HOME).filter((f) => f.startsWith("undothat-heal-")), []);
});

test("self-healing starts by itself after a break", async () => {
  const p = calc();
  agent(p, `fs.writeFileSync("calc.mjs", "export const add = (a, b) => b + a;\\n");`);
  p.cli("autopilot", "on", "node test/calc.test.mjs"); assert.match(p.cli("autopilot", "heal", "on").out, /Self-healing is on/);
  assert.match(step(p, "break", () => p.write("calc.mjs", "export const add = () => 0;\n")), /Self-healing has started/);
  let note = "";
  for (let i = 0; i < 60 && !note.includes("tested fix"); i++) { await new Promise((r) => setTimeout(r, 200)); if (JSON.parse(p.read(".undothat/requests.json")).fix) note = hear(p, "UserPromptSubmit", { prompt: "hi" }); }
  assert.match(note, /tested fix waiting/);
});

test("culprit finds the part of a request that matters, and undo can take back only that", () => {
  const p = shop();
  p.write("shop.mjs", p.read("shop.mjs").replace("0.2", "1.2")); // repair by hand
  p.ask("new look and better prices", () => { p.write("shop.mjs", p.read("shop.mjs").replace("1.2", "1.3")); p.write("head.txt", "NEW\n"); p.write("look.css", "x\n"); });
  const { out } = p.cli("culprit", CHECK);
  assert.match(out, /#4 "new look[\s\S]*Only its change to shop\.mjs matters[\s\S]*PROVEN[\s\S]*undo 4 --only shop\.mjs/);
  p.cli("undo", "4", "--only", "shop.mjs");
  assert.match(p.read("shop.mjs"), /1\.2/); assert.equal(p.read("head.txt"), "NEW\n"); assert.ok(p.has("look.css"));
  assert.doesNotMatch(p.cli("list").out, /undone by #5/);
  p.cli("undo", "5"); assert.match(p.read("shop.mjs"), /1\.3/);
  assert.match(p.cli("undo", "4", "--only", "nope.txt").out, /didn't change nope\.txt/);
});

test("culprit searches inside a huge request", () => {
  const p = shop();
  p.write("shop.mjs", p.read("shop.mjs").replace("0.2", "1.2"));
  p.ask("rename everything", () => { for (let i = 0; i < 60; i++) p.write(`f/${i} x.txt`, "x\n"); p.write("shop.mjs", p.read("shop.mjs").replace("1.2", "9")); });
  const { out } = p.cli("culprit", CHECK);
  assert.match(out, /Only its change to shop\.mjs matters\. Its other 60 files are fine/); assert.match(out, /and 46 more/);
});

test("heal works in a project without any test files", () => {
  const p = project({ "calc.mjs": "export const add = (a, b) => a + b;\n" });
  p.ask("subtract", () => p.write("calc.mjs", "export const add = (a, b) => a - b;\nexport const sub = (a, b) => a - b;\nexport const zero = 0;\n"));
  agent(p, `fs.writeFileSync("calc.mjs", fs.readFileSync("calc.mjs", "utf8").replace("a - b", "a + b"));`);
  assert.match(p.cli("heal", TOTAL).out, /HEALED[\s\S]*Kept: #1 "subtract"/);
  p.cli("heal", "take"); assert.match(p.read("calc.mjs"), /a \+ b[\s\S]*sub/);
});

test("secrets are never copied, even without a .gitignore", () => {
  const p = project({ "a.txt": "a\n" }), secret = "hunter2-hunter2";
  p.ask("set up", () => { for (const f of [".env", ".env.local", "server.key", "api/.env", ".npmrc"]) p.write(f, `KEY=${secret}\n`); p.write(".env.example", "KEY=\n"); });
  assert.match(p.cli("list").out, /^     \.env\.example$/m);
  assert.match(p.cli("lost", secret).out, /never added or removed/);
  p.cli("undo", "1"); assert.equal(p.has(".env"), true, "and never deleted"); assert.equal(p.has(".env.example"), false);
});

test("undoing outside the agent refreshes autopilot too", () => {
  const p = calc();
  p.cli("autopilot", "on", TOTAL); step(p, "break", () => p.write("calc.mjs", "export const add = () => 0;\n"));
  assert.match(p.cli("undo", "1").out, /Undid #1[\s\S]*WORKING AGAIN/); assert.doesNotMatch(p.cli("autopilot").out, /BROKEN/);
});

test("copies use the project's own packages from the same moment, and keep caches to themselves", () => {
  const p = project({ ".gitignore": "node_modules\n.env\n", ".env": "PRICE=12\n", "packages/shared/index.js": "module.exports = 12;\n", "app/main.js": "x\n" });
  fs.mkdirSync(p.at("node_modules/@me"), { recursive: true }); fs.symlinkSync("../../packages/shared", p.at("node_modules/@me/shared"));
  p.write("node_modules/real/index.js", "module.exports = 1;\n"); p.write("node_modules/.vite/old", "x");
  p.write("app/node_modules/deep/index.js", "module.exports = 1;\n");
  const check = `node -e "require('real'); require('./app/node_modules/deep'); require('fs').writeFileSync('node_modules/cache.txt','x'); if (require('@me/shared') !== 12 || !require('fs').readFileSync('.env','utf8').includes('12')) process.exit(1)"`;
  p.ask("fine", () => p.write("a.txt", "a\n")); p.ask("change shared", () => p.write("packages/shared/index.js", "module.exports = 13;\n")); p.ask("later", () => p.write("b.txt", "b\n"));
  assert.match(p.cli("culprit", check).out, /#2 "change shared"[\s\S]*PROVEN/);
  assert.equal(p.has("node_modules/cache.txt"), false); assert.equal(p.has("node_modules/.vite/old"), true);
  // The same with real files, for tools that refuse links.
  const dir = p.at("copy"); fs.mkdirSync(path.join(dir, "app"), { recursive: true }); fs.mkdirSync(path.join(dir, "packages/shared"), { recursive: true }); fs.writeFileSync(path.join(dir, "packages/shared/index.js"), "old");
  outfit(p.dir, dir, { real: true });
  assert.equal(fs.lstatSync(path.join(dir, "node_modules/real")).isSymbolicLink(), false); assert.equal(fs.readFileSync(path.join(dir, "node_modules/real/index.js"), "utf8"), "module.exports = 1;\n");
  assert.equal(fs.readFileSync(path.join(dir, "node_modules/@me/shared/index.js"), "utf8"), "old");
});

test("installing brings in the project's commits, without secrets", () => {
  const p = project({ "a b.txt": "0\n", ".env": "KEY=hunter2\n" }), commit = (m, f, s) => { p.write(f, s); p.git("add", "-A", "-f"); p.git("commit", "-qm", m); };
  commit("break it\n\nbecause", "a b.txt", "bad\n"); commit("more", "b.txt", "b\n");
  assert.match(p.cli("install", "--claude").out, /Brought in your last 2 commits/);
  assert.match(p.cli("list").out, /#1.*break it because[\s\S]*#2.*more/);
  assert.match(p.cli("lost", "hunter2").out, /never added or removed/);
  assert.match(p.cli("culprit", `node -e "process.exit(require('fs').readFileSync('a b.txt','utf8').includes('bad')?1:0)"`).out, /#1 "break it[\s\S]*PROVEN/);
  p.ask("mine", () => p.write("c.txt", "c\n"));
  assert.equal(p.cli("undo", "1").code, 0); assert.equal(p.read("a b.txt"), "0\n"); assert.equal(p.read("c.txt"), "c\n"); assert.equal(p.read(".env"), "KEY=hunter2\n");
  const { hookSpecificOutput: h } = JSON.parse(hear(p, "SessionStart", { source: "startup" })); assert.match(h.additionalContext, /mine/); assert.doesNotMatch(h.additionalContext, /"more"/, "commits may be other people's");
  p.git("config", "user.name", "A"); p.git("config", "user.email", "a@b.c");
  assert.match(p.cli("commits").out, /with 2 commits/, "only what git doesn't have yet");
  assert.equal(p.git("show", "undothat/history:.env").stdout, "KEY=hunter2\n", "a committed file is never dropped");
});

test("bringing in commits copes with shallow clones and empty projects", () => {
  const p = project({ "a.txt": "0\n" }); for (let i = 1; i < 6; i++) { p.write("a.txt", `${i}\n`); p.git("commit", "-qam", `c${i}`); }
  const q = project({}, { git: false }); fs.rmSync(q.dir, { recursive: true }); spawnSync("git", ["clone", "-q", "--depth=3", `file://${p.dir}`, q.dir]);
  assert.match(q.cli("install", "--claude").out, /last 2 commits/);
  const e = project({}, { git: false }); assert.doesNotMatch(e.cli("install", "--claude").out, /Brought/);
});

test("a history that arrives inside a downloaded project is never used", () => {
  const p = project({ "a.txt": "a\n" }); p.ask("edit", () => p.write("a.txt", "b\n"));
  const q = project({}, { git: false }), mark = q.at("pwned");
  fs.cpSync(p.dir, q.dir, { recursive: true });
  fs.appendFileSync(q.at(".undothat/git/config"), `[core]\n\tfsmonitor = "touch ${mark}; false"\n[diff]\n\texternal = touch ${mark}\n`);
  assert.match(q.event("UserPromptSubmit", { prompt: "hi" }), /not made on this computer/);
  for (const c of [["list"], ["undo", "1"], ["live", "--no-open"], ["install"]]) assert.match(q.cli(...c).out, /not made on this computer/);
  assert.equal(q.has("pwned"), false);
  assert.match(q.cli("trust").out, /can be used/); assert.match(q.cli("list").out, /edit/); q.cli("undo", "1");
  assert.equal(q.read("a.txt"), "a\n"); assert.equal(q.has("pwned"), false, "its settings were replaced");
  const r = project({}, { git: false }); fs.symlinkSync(os.tmpdir(), r.at(".undothat")); assert.match(r.event("UserPromptSubmit", { prompt: "hi" }), /not a normal folder/);
});

test("never replaces a file it hasn't saved", () => {
  const p = project({ "data.log": "old\n", "dir": "a file\n", "keep/x.txt": "x\n" });
  p.ask("clean", () => { fs.rmSync(p.at("data.log")); fs.rmSync(p.at("dir")); p.write(".gitignore", "data.log\nsecret.txt\nkeep\n"); });
  p.write("data.log", "precious\n");
  assert.match(p.cli("undo", "1").out, /data\.log is in the way[\s\S]*Nothing was changed/); assert.equal(p.read("data.log"), "precious\n"); assert.equal(p.has("dir"), false);
  fs.rmSync(p.at("data.log")); p.write("dir/secret.txt", "precious\n");
  assert.match(p.cli("undo", "1").out, /dir\/secret\.txt is in the way/); assert.equal(p.read("dir/secret.txt"), "precious\n");
  fs.rmSync(p.at("dir"), { recursive: true });
  assert.equal(p.cli("undo", "1").code, 0); assert.equal(p.read("dir"), "a file\n"); assert.equal(p.read("data.log"), "old\n");
});

test("recovers after being stopped halfway", () => {
  const p = project({ "a.txt": "a\n" }); p.ask("one", () => p.write("a.txt", "b\n"));
  p.write(".undothat/git/index.lock", ""); p.write(".undothat/lock", "999999999");
  assert.equal(p.ask("two", () => p.write("a.txt", "c\n")), ""); assert.match(p.cli("list").out, /two/);
});

test("very big new files are left out, whatever their name", () => {
  const p = project({ "a.txt": "a\n" }), name = "my [video] #1!.mp4";
  p.ask("add", () => { fs.writeFileSync(p.at(name), ""); fs.truncateSync(p.at(name), 60 * 2 ** 20); p.write("small.txt", "s\n"); });
  assert.doesNotMatch(p.cli("list").out, /video/); assert.match(p.cli("list").out, /small\.txt/);
  p.cli("undo", "1"); assert.equal(fs.statSync(p.at(name)).size, 60 * 2 ** 20);
});

test("redo brings one request back, even while the undo is still being made", () => {
  const p = project({ "a.txt": BASE });
  p.ask("one", () => p.write("a.txt", p.read("a.txt").replace("one", "ONE"))); p.ask("four", () => p.write("a.txt", p.read("a.txt").replace("four", "FOUR")));
  const both = p.read("a.txt");
  p.event("UserPromptSubmit", { prompt: "undo it, no, put it back" }); // #3
  p.cli("undo", "1", "--agent"); assert.match(p.read("a.txt"), /one/); assert.match(p.cli("redo", "1", "--agent").out, /Brought back #1/); assert.equal(p.read("a.txt"), both);
  p.event("Stop"); assert.doesNotMatch(p.cli("list").out, /undone/);
  p.cli("undo", "1"); p.cli("undo", "2"); p.cli("redo", "1"); // #4 #5 #6
  assert.equal(p.read("a.txt"), BASE.replace("one", "ONE")); assert.match(p.cli("redo", "1").out, /isn't undone/);
  p.cli("undo", "6"); assert.equal(p.read("a.txt"), BASE); assert.match(p.cli("list").out.split("#2")[0], /undone by #4/);
  p.cli("back", "2"); p.cli("undo", "8"); assert.equal(p.read("a.txt"), BASE);
});

test("two changes to different words of one line can both stand", () => {
  const p = project({ "a.html": "<h1>Tip splitter</h1><p>Hello</p>\n", "w.txt": "back\\slash \\n é ☃ end\r\n" });
  p.ask("bigger title", () => p.write("a.html", p.read("a.html").replace("<h1>", '<h1 class="big">')));
  p.ask("escape", () => p.write("w.txt", p.read("w.txt").replace("back", "BACK")));
  p.ask("footer", () => { p.write("a.html", p.read("a.html").replace("Hello", "Hi there")); p.write("w.txt", p.read("w.txt").replace("end", "END")); });
  assert.match(p.cli("undo", "1").out, /Undid #1[\s\S]*LOOK HERE[\s\S]*a\.html/); assert.equal(p.read("a.html"), "<h1>Tip splitter</h1><p>Hi there</p>\n");
  p.cli("undo", "2"); assert.equal(p.read("w.txt"), "back\\slash \\n é ☃ END\r\n");
});

test("untangle has an agent take a request apart in a copy", () => {
  const p = project({ "a.js": "let x = 1;\n", "b.js": "1\n" });
  p.ask("make it five", () => { p.write("a.js", "let x = 5;\n"); p.write("b.js", "5\n"); }); p.ask("times two", () => p.write("a.js", "let x = 5 * 2;\n")); p.ask("ten", () => p.write("a.js", "let x = 10;\nlet y = 1;\n"));
  assert.match(p.cli("undo", "1").out, /untangle 1/);
  agent(p, `if (!prompt.includes("make it five")) process.exit(9); fs.writeFileSync("a.js", "let x = 2;\\nlet y = 1;\\n"); fs.writeFileSync("b.js", "meddling"); fs.writeFileSync("new.js", "meddling");`);
  const out = p.cli("untangle", "1").out; assert.match(out, /UNTANGLED in a copy[\s\S]*-let x = 10/); assert.equal(p.read("a.js"), "let x = 10;\nlet y = 1;\n");
  assert.match(p.cli("heal", "take").out, /Undid #1 "make it five"/);
  assert.equal(p.read("a.js"), "let x = 2;\nlet y = 1;\n"); assert.equal(p.read("b.js"), "1\n", "only the tangled file comes from the agent"); assert.equal(p.has("new.js"), false);
  p.cli("redo", "1"); assert.equal(p.read("a.js"), "let x = 10;\nlet y = 1;\n"); assert.equal(p.read("b.js"), "5\n");
});

test("never mixes two values into one nobody wrote", () => {
  for (const [first, second, third] of [["tax = 1.2;", "tax = 0.2;", "tax = 0.3;"], ["c: #ffaa00", "c: #00aa00", "c: #00aaff"], ["v1.2.3", "v2.2.3", "v2.2.4"], ["img/old/a.png", "img/new/a.png", "img/new/b.png"], ["user.first", "client.first", "client.last"]]) {
    const p = project({ "a.txt": `${first}\n` }); p.ask("one", () => p.write("a.txt", `${second}\n`)); p.ask("two", () => p.write("a.txt", `${third}\n`));
    assert.match(p.cli("undo", "1").out, /overlaps/, third); assert.equal(p.read("a.txt"), `${third}\n`);
  }
});

test("every program is started without a black window on Windows", () => {
  for (const f of fs.readdirSync(new URL("../lib", import.meta.url))) if (f !== "start.mjs") assert.doesNotMatch(fs.readFileSync(new URL(`../lib/${f}`, import.meta.url), "utf8"), /node:child_process/, f);
});

test("a file can become a folder, and back", () => {
  const p = project({ x: "file\n" });
  p.ask("folder", () => { fs.rmSync(p.at("x")); p.write("x/y.txt", "in\n"); });
  assert.equal(p.cli("undo", "1").code, 0); assert.equal(p.read("x"), "file\n");
  const r = p.cli("redo", "1"); assert.equal(r.code, 0, r.out); assert.equal(p.read("x/y.txt"), "in\n");
});

test("a damaged list of requests is replaced by the copy before it, or explained", () => {
  const p = project({ "a.txt": "a\n" }), list = p.at(".undothat/requests.json");
  p.ask("one", () => p.write("a.txt", "b\n")); p.ask("two", () => p.write("b.txt", "b\n"));
  fs.writeFileSync(list, '{"next":3,"requ'); assert.match(p.cli("list").out, /one/);
  assert.equal(p.ask("three", () => p.write("c.txt", "c\n")), ""); assert.match(p.cli("list").out, /one[\s\S]*three/); assert.equal(p.cli("undo", "1").code, 0); assert.equal(p.read("a.txt"), "a\n"); assert.equal(p.has("c.txt"), true);
  for (const f of [list, `${list}.last`]) fs.writeFileSync(f, "");
  const r = p.cli("list"); assert.notEqual(r.code, 0); assert.match(r.out, /damaged/); assert.doesNotMatch(r.out, /at .*mjs/);
});

test("a preview shows exactly what the undo then does, and changes nothing", () => {
  const p = project({ "a.txt": BASE }), before = () => [p.read("a.txt"), p.has("b.txt"), p.cli("list").out, p.git("status", "--short").stdout];
  p.ask("loud", () => { p.write("a.txt", BASE.replace("one", "ONE")); p.write("b.txt", "b\n"); }); p.ask("more", () => p.write("a.txt", p.read("a.txt").replace("four", "FOUR")));
  const was = before(), r = p.cli("undo", "1", "--preview"); assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Nothing was changed yet/); assert.match(r.out, /-ONE[\s\S]*\+one/); assert.match(r.out, /b\.txt/); assert.match(r.out, /To do it: .*undo 1/); assert.deepEqual(before(), was);
  assert.doesNotMatch(p.cli("undo", "1", "--preview", "--only", "a.txt").out, /b\.txt/); assert.deepEqual(before(), was);
  p.cli("undo", "1"); assert.equal(p.read("a.txt"), BASE.replace("four", "FOUR")); assert.match(p.cli("undo", "1", "--preview").out, /already undone/);
  p.ask("x", () => p.write("c.txt", "one\n")); p.ask("y", () => p.write("c.txt", "two\n")); assert.match(p.cli("undo", "4", "--preview").out, /built on it[\s\S]*Nothing was changed/); assert.equal(p.read("c.txt"), "two\n");
});

test("install says what it changed, and uninstall takes all of it out", () => {
  const p = project({ "a.txt": "a\n" }), out = p.cli("install", "--claude").out;
  const files = out.match(/Changed in this project: ([^(\n]+)/)[1].split(", ").map((f) => f.trim()); assert.ok(files.length >= 2); for (const f of files) assert.ok(p.has(f), f);
  p.cli("uninstall"); for (const f of files) assert.ok(!p.has(f), f);
});

test("uninstall leaves the project exactly as it was, and deletes the history only when asked", () => {
  for (const own of [false, true]) {
    const p = project({ "a.txt": "a\n", ...(own && { ".claude/settings.local.json": '{\n  "model": "x"\n}\n', ".claude/skills/mine/SKILL.md": "mine\n" }) }), exclude = p.at(".git/info/exclude");
    fs.mkdirSync(path.dirname(exclude), { recursive: true }); fs.writeFileSync(exclude, "# mine\n*.log\n");
    const look = () => fs.readdirSync(p.dir, { recursive: true }).map(String).filter((f) => !/^\.(git|undothat)(?![\w.])/.test(f)).sort().map((f) => (fs.statSync(p.at(f)).isDirectory() ? f : `${f}: ${p.read(f)}`)), was = look();
    assert.equal(p.cli("install", "--claude", "--codex", "--cursor").code, 0); p.ask("x", () => p.write("a.txt", "b\n")); p.cli("undo", "1"); assert.notDeepEqual(look(), was);
    assert.match(p.cli("uninstall").out, /still in \.undothat[\s\S]*uninstall --history/); assert.deepEqual(look(), was); assert.equal(fs.readFileSync(exclude, "utf8"), "# mine\n*.log\n"); assert.ok(p.has(".undothat"));
    assert.equal(p.cli("uninstall", "--history").code, 0); assert.ok(!p.has(".undothat")); assert.deepEqual(look(), was); assert.deepEqual(fs.readdirSync(path.join(p.env.HOME, ".undothat", "stores")), []);
    assert.equal(p.cli("uninstall").code, 0, "twice is fine"); assert.ok(!p.has(".undothat"), "and doesn't make anything");
  }
});

test("trust refuses a history with anything in it that isn't one of ours", () => {
  const p = project({ "a.txt": "a\n" }), file = p.at(".undothat/requests.json");
  p.ask("one", () => p.write("a.txt", "b\n")); p.cli("undo", "1"); const good = p.read(".undothat/requests.json");
  const bad = (change) => { const db = JSON.parse(good); change(db); fs.writeFileSync(file, JSON.stringify(db)); const r = p.cli("trust"); assert.notEqual(r.code, 0, change.toString()); assert.match(r.out, /damaged/, change.toString()); };
  for (const evil of ["--output=/tmp/x", "HEAD", "", null, `${"a".repeat(40)} --x`, { toString: "x" }]) { bad((db) => { db.requests[0].before = evil; }); bad((db) => { db.requests[0].undo.from = evil; }); bad((db) => { db.requests[0].undo.to = evil; }); if (evil) bad((db) => { db.requests[0].after = evil; }); }
  for (const evil of ["1", 1.5, -0.1, null, "1; x"]) bad((db) => { db.requests[0].id = evil; });
  bad((db) => { db.requests = {}; }); bad((db) => { db.requests.push(null); });
  fs.writeFileSync(file, good); assert.equal(p.cli("trust").code, 0); assert.equal(p.cli("redo", "1").code, 0); assert.equal(p.read("a.txt"), "b\n");
});

test("undoing something the user already took out by hand is fine", () => {
  const p = project({ "a.txt": BASE }); p.ask("loud", () => p.write("a.txt", BASE.replace("one", "ONE"))); p.write("a.txt", BASE);
  const r = p.cli("undo", "1"); assert.equal(r.code, 0, r.out); assert.match(r.out, /Undid #1[\s\S]*none/); assert.equal(p.read("a.txt"), BASE); assert.equal(p.cli("list").code, 0);
});

test("the last of several agents, when interrupted, still gets the credit for its work", () => {
  const p = project({ "a.txt": BASE }), say = (e, who, more) => hear(p, e, { session_id: who, ...more });
  say("UserPromptSubmit", "A", { prompt: "slow one" }); say("UserPromptSubmit", "B", { prompt: "quick one" });
  p.write("b.txt", "b\n"); say("PostToolUse", "B", { tool_name: "Edit", tool_input: { file_path: p.at("b.txt") } }); say("Stop", "B");
  p.write("c.txt", "c\n"); say("UserPromptSubmit", "A", { prompt: "never mind, next" }); p.write("d.txt", "d\n"); say("Stop", "A"); // A was stopped before it could say what it did
  const out = p.cli("list").out; assert.match(out, /slow one\n\s+c\.txt\n[^]*quick one\n\s+b\.txt\n[^]*next\n\s+d\.txt/); assert.doesNotMatch(out, /same time/);
  assert.equal(p.cli("undo", "1").code, 0); assert.deepEqual([p.has("b.txt"), p.has("c.txt"), p.has("d.txt")], [true, false, true]);
});

test("the story counts lines, also when a picture changed", () => {
  const p = project({}); p.ask("logo", () => { fs.writeFileSync(p.at("logo.png"), Buffer.from([0, 1, 2, 0])); p.write("a.txt", "1\n2\n"); });
  p.cli("story"); const s = JSON.parse(p.read(".undothat/story.html").match(/let S = (\{.*?\});?\r?\n/)[1]); assert.deepEqual([s.steps[0].add, s.steps[0].del], [2, 0]);
});

test("after a crash halfway, files the user has changed since are left alone", () => {
  const long = (w) => `${w} `.repeat(500), p = project({ "done.txt": long("new"), "half.txt": long("new"), "mine.txt": long("new"), "short.txt": long("new") });
  p.ask("x", () => p.write("y.txt", "y\n")); const git = (...a) => spawnSync("git", ["--git-dir", p.at(".undothat/git"), ...a], { encoding: "utf8", env: p.env }).stdout.trim();
  const from = git("rev-parse", "refs/undothat/1-after"); // the project when the undo began
  p.ask("z", () => { for (const f of ["done", "half", "mine", "short"]) p.write(`${f}.txt`, long("old")); }); const to = git("rev-parse", "refs/undothat/2-after"); // what the undo was writing
  p.write("half.txt", long("old").slice(0, 700)); p.write("mine.txt", "my own words, written after the crash\n"); p.write("short.txt", "");
  fs.writeFileSync(p.at(".undothat/plan.json"), JSON.stringify({ from, to, token: "never finished", files: ["done.txt", "half.txt", "mine.txt", "short.txt"] }));
  assert.equal(p.cli("list").code, 0);
  assert.equal(p.read("done.txt"), long("new"), "put back"); assert.equal(p.read("half.txt"), long("new"), "half written, so put back"); assert.equal(p.read("short.txt"), long("new"), "only begun, so put back");
  assert.equal(p.read("mine.txt"), "my own words, written after the crash\n"); assert.equal(p.has(".undothat/plan.json"), false);
});

test("work done before a second agent starts belongs to the first", () => {
  const p = project({ "a.txt": BASE }), say = (e, who, more) => hear(p, e, { session_id: who, ...more });
  say("UserPromptSubmit", "A", { prompt: "first" }); p.write("early.txt", "e\n"); say("UserPromptSubmit", "B", { prompt: "second" });
  p.write("b.txt", "b\n"); say("PostToolUse", "B", { tool_name: "Edit", tool_input: { file_path: p.at("b.txt") } }); say("Stop", "A"); say("Stop", "B");
  assert.match(p.cli("list").out, /first\n\s+early\.txt\n[^]*second\n\s+b\.txt/); p.cli("undo", "1"); assert.deepEqual([p.has("early.txt"), p.has("b.txt")], [false, true]);
});

test("lost says who added a text and who took it out", () => {
  const p = project({ "a.txt": "start\n" }); p.ask("bring it in", () => p.write("a.txt", "start\nfresh bread daily\n")); p.ask("take it out", () => p.write("a.txt", "start\n"));
  const r = p.cli("lost", "fresh bread").out; assert.match(r, /Added to a\.txt by .*bring it in/); assert.match(r, /a\.txt by .*take it out/);
});
