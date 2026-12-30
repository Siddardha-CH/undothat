// Many programs, one history, and some of them crash while they hold the lock. No finished change may be lost.
import { sweep } from "./home.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const CORE = new URL("../lib/core.mjs", import.meta.url).href;
const WORKER = `
  import fs from "node:fs"; const { Store } = await import(${JSON.stringify(CORE)});
  const [dir, go] = process.argv.slice(1), s = new Store(dir), count = dir + "/count", holder = dir + "/holder"; s.init = s.mend = () => {};
  let done = 0, clash = 0; const say = () => fs.writeFileSync(dir + "/said-" + process.pid, done + " " + clash);
  while (Date.now() < Number(go));
  for (let i = 0; i < 4; i++) s.locked(() => {
    const n = Number(fs.readFileSync(count, "utf8")); fs.writeFileSync(holder, String(process.pid));
    if (Math.random() < 0.12) { say(); process.kill(process.pid, "SIGKILL"); }
    for (const t = Date.now() + Math.random() * 4; Date.now() < t;);
    if (fs.readFileSync(holder, "utf8") !== String(process.pid)) clash++;
    fs.writeFileSync(count, String(n + 1)); done++;
  });
  say();`;

test("no change is lost when programs crash while others wait", async () => {
  for (let round = 0; round < Number(process.env.ROUNDS ?? 5); round++) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-lock-"))), go = Date.now() + 900;
    try {
      fs.writeFileSync(path.join(dir, "count"), "0"); fs.mkdirSync(path.join(dir, ".undothat")); fs.writeFileSync(path.join(dir, ".undothat", "lock"), "999999");
      let err = "";
      await Promise.all(Array.from({ length: 12 }, () => new Promise((done) => { const c = spawn(process.execPath, ["--input-type=module", "-e", WORKER, dir, String(go)]); c.stderr.on("data", (d) => { err += d; }); c.on("close", done); })));
      const said = fs.readdirSync(dir).filter((f) => f.startsWith("said-")).map((f) => fs.readFileSync(path.join(dir, f), "utf8").split(" ").map(Number));
      assert.equal(err, ""); assert.equal(said.length, 12); assert.equal(said.reduce((n, x) => n + x[1], 0), 0, "two at once");
      assert.equal(Number(fs.readFileSync(path.join(dir, "count"), "utf8")), said.reduce((n, x) => n + x[0], 0), "a change was lost");
    } finally { sweep(dir); }
  }
});
