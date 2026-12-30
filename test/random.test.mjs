// Random projects, random requests, random hand edits. Whatever happens, these must hold:
//   1. undo followed by redo, or by undoing the undo, changes nothing
//   2. undoing everything, newest first, gives back the original project exactly
//   3. going back to a moment gives exactly that moment
//   4. a refused undo changes nothing
import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../lib/core.mjs";
import { begin, end, noteTool } from "../lib/record.mjs";
import { goBack, redo, undo } from "../lib/undo.mjs";

const RUNS = Number(process.env.RUNS ?? 6), STEPS = Number(process.env.STEPS ?? 8), SEED = Number(process.env.SEED ?? 1);
function rng(seed) { let a = seed >>> 0; return (n) => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; }; }

function look(root) {
  const all = {};
  (function walk(d) {
    for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (f === ".undothat") continue;
      if (e.isDirectory()) walk(f);
      else if (e.isSymbolicLink()) all[f] = `-> ${fs.readlinkSync(path.join(root, f))}`;
      else all[f] = `${fs.statSync(path.join(root, f)).mode & 0o100}:${fs.readFileSync(path.join(root, f), "base64")}`;
    }
  })("");
  return all;
}

function mess(root, r) {
  const names = ["a.txt", "b.txt", "src/c.js", "src/deep/d.js", "e f.md", "ünï.txt", "bin.dat", "link"], file = path.join(root, names[r(names.length)]);
  const now = fs.lstatSync(file, { throwIfNoEntry: false }), what = r(10);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (file.endsWith("link")) { fs.rmSync(file, { force: true }); if (what > 3) fs.symlinkSync(names[r(4)], file); return; }
  if (!now) return fs.writeFileSync(file, Array.from({ length: r(30) }, (_, i) => `line ${i}`).join(r(5) ? "\n" : "\r\n"));
  if (what === 0) { fs.rmSync(file); if (path.dirname(file) !== root) try { fs.rmdirSync(path.dirname(file)); } catch { /* not empty */ } return; }
  if (what === 1) return fs.chmodSync(file, r(2) ? 0o755 : 0o644);
  if (what === 2) return fs.writeFileSync(file, Buffer.from(Array.from({ length: 40 }, () => r(256))));
  if (what === 3) return fs.renameSync(file, path.join(root, `moved-${r(3)}.txt`));
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (let i = 0; i <= r(3); i++) lines.splice(r(lines.length + 1), r(3), ...Array.from({ length: r(3) }, () => `edit ${r(1e6)}`));
  fs.writeFileSync(file, lines.join("\n"));
}

// Up to four agents at once, in any order. Their work is told apart or marked as shared, and nothing on disk changes because of it.
for (let run = 0; run < RUNS; run++) test(`random crowd ${SEED + run}`, () => {
  const r = rng(SEED + run + 7e6), root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-crowd-")));
  try {
    for (let i = 0; i < 6; i++) mess(root, r);
    const store = new Store(root), first = look(root), busy = new Set(), names = ["A", "B", "C", "D"];
    let n = 0;
    for (let i = 0; i < STEPS * 5 || busy.size; i++) {
      const who = names[r(4)], late = i >= STEPS * 5;
      if (!busy.has(who)) { if (!late && r(3) === 0) { begin(store, who, `${who} ${++n}`); busy.add(who); } continue; }
      if (late || r(5) === 0) { end(store, who); busy.delete(who); } else { mess(root, r); noteTool(store, who); }
    }
    const now = look(root), db = store.load();
    assert.equal(db.together, undefined);
    begin(store, "last", "nothing"); end(store, "last");
    assert.deepEqual(look(root), now);
    // No work may vanish from the history: every step has to start where the one before it ended, unless it is marked.
    const line = store.load().requests.filter((x) => x.after);
    for (let i = 1; i < line.length; i++) if (!line[i].shared && !line[i - 1].shared) { const [x, y] = store.trees([line[i - 1].after, line[i].before]); assert.equal(x, y, `gap before #${line[i].id}`); }
    const all = store.load().requests.filter((x) => x.after && store.changes(x.before, x.after).length);
    if (all.some((x) => x.shared)) return; // some really overlapped, and are marked
    for (const x of all.reverse()) undo(store, x.id);
    assert.deepEqual(look(root), first);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

for (let run = 0; run < RUNS; run++) test(`random project ${SEED + run}`, () => {
  const r = rng(SEED + run), root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-random-")));
  try {
    for (let i = 0; i < 6; i++) mess(root, r);
    const store = new Store(root), first = look(root), after = {};
    const request = (n) => { begin(store, "s", `request ${n}`); for (let i = 0; i <= r(4); i++) mess(root, r); end(store, "s"); };
    const recorded = () => store.load().requests.filter((x) => x.after && store.changes(x.before, x.after).length);
    const tryUndo = (id) => {
      const before = look(root);
      try { undo(store, id); return true; } catch (e) { assert.match(e.message, /overlaps/); assert.deepEqual(look(root), before, "a refused undo changes nothing"); return false; }
    };
    for (let n = 0; n < STEPS; n++) { request(n); const last = store.load().requests.at(-1); if (last) after[last.id] = look(root); }
    // 1
    for (const { id } of recorded()) { const before = look(root); if (tryUndo(id)) { if (r(2)) undo(store, store.load().requests.at(-1).id); else redo(store, id); assert.deepEqual(look(root), before, `undo twice, #${id}`); } }
    // 3
    const here = look(root), some = recorded().filter((x) => after[x.id]);
    if (some.length) { const x = some[r(some.length)]; let moved = true; try { goBack(store, x.id, {}); } catch (e) { assert.match(e.message, /already as it was/); moved = false; } assert.deepEqual(look(root), after[x.id], `back to #${x.id}`); if (moved) undo(store, store.load().requests.at(-1).id); assert.deepEqual(look(root), here); }
    // 2
    for (const x of recorded().filter((y) => after[y.id]).reverse()) assert.ok(tryUndo(x.id), `#${x.id} is the newest, so it must undo cleanly`);
    assert.deepEqual(look(root), first);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
