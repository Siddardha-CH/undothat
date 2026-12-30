// Pull the plug at random moments. Afterwards the project must be entirely as it was, or entirely changed. Never half.
import "./home.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Store } from "../lib/core.mjs";
import { begin, end } from "../lib/record.mjs";
import { list } from "../lib/undo.mjs";

const CLI = fileURLToPath(new URL("../undothat.mjs", import.meta.url)), PULLS = Number(process.env.PULLS ?? 12), FILES = 300;
const look = (d) => Array.from({ length: FILES + 1 }, (_, i) => { try { const s = fs.readFileSync(path.join(d, `d${i % 7}`, `${i}.txt`)); return createHash("sha1").update(s).digest("hex").slice(0, 8); } catch { return "-"; } }).join(" ");

test("an undo that is stopped halfway leaves the project whole", { skip: process.platform === "win32" }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-plug-"))), store = new Store(dir), count = { before: 0, after: 0 };
  try {
    const put = (i, s) => { fs.mkdirSync(path.join(dir, `d${i % 7}`), { recursive: true }); fs.writeFileSync(path.join(dir, `d${i % 7}`, `${i}.txt`), s); };
    for (let i = 0; i < FILES; i++) put(i, `old ${i}\n`.repeat(400));
    begin(store, "s", "big change"); for (let i = 0; i < FILES; i++) i % 5 ? put(i, `new ${i}\n`.repeat(400)) : fs.rmSync(path.join(dir, `d${i % 7}`, `${i}.txt`)); put(FILES, "added\n"); end(store, "s");
    const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: dir, encoding: "utf8" });
    const changed = look(dir), t = Date.now(); assert.equal(run("undo", "1").status, 0); const took = Date.now() - t, original = look(dir); assert.equal(run("redo", "1").status, 0); assert.equal(look(dir), changed);
    for (let n = 0; n < PULLS; n++) {
      const undone = Boolean(store.load().requests.find((r) => r.id === 1).undoneBy), [from, to] = undone ? [original, changed] : [changed, original];
      const p = spawn(process.execPath, [CLI, undone ? "redo" : "undo", "1"], { cwd: dir, detached: true, stdio: "ignore" });
      const gone = new Promise((r) => p.on("exit", r));
      await new Promise((r) => setTimeout(r, took * (0.15 + 0.85 * Math.random())));
      try { process.kill(-p.pid, "SIGKILL"); } catch { /* finished already */ }
      await gone;
      const next = new Store(dir), said = list(next), now = look(dir), done = Boolean(next.load().requests.find((r) => r.id === 1).undoneBy) !== undone; // looking is enough to put things right
      const want = (done ? to : from).split(" "), wrong = now.split(" ").filter((h, i) => h !== want[i]).length;
      assert.equal(wrong, 0, `pull ${n}: ${wrong} of ${FILES} files are not as the history says (${done ? "done" : "not done"})`); assert.match(said, /big change/);
      count[done ? "after" : "before"]++;
    }
    console.log(`stopped before it counted: ${count.before}, after: ${count.after}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
