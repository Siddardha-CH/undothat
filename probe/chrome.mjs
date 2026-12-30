import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { findChrome } from "../lib/camera.mjs";
const chrome = findChrome(); console.log(process.platform, chrome);
const quiet = ["--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps"];
const run = (name, args, { env = process.env, stdio = ["ignore", "pipe", "pipe", "pipe", "pipe"], url = "about:blank", wait = 25e3 } = {}) => new Promise((done) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-")), t = Date.now(), c = spawn(chrome, [...args, `--user-data-dir=${path.join(dir, "p")}`, url], { env, stdio }); let err = "", got = "";
  const end = (how) => { clearTimeout(k); console.log(`\n## ${name}: ${how} after ${Date.now() - t} ms\n   got: ${got.slice(0, 160)}\n   said: ${err.replace(/\s+/g, " ").slice(0, 500)}`); c.kill("SIGKILL"); done(); };
  const k = setTimeout(() => end("NO ANSWER"), wait); c.on("error", (e) => end(`error ${e.message}`)); c.on("exit", (code) => { if (!got) end(`exited ${code}`); });
  c.stderr?.on("data", (d) => { err += d; if (/DevTools listening/.test(err) && args.some((a) => /port=0/.test(a))) { got = "port ok"; end("ANSWERED"); } });
  c.stdio[4]?.on("data", (d) => { got += d; end("ANSWERED"); }); c.stdio[3]?.on("error", (e) => { err += e.message; }); c.stdio[3]?.write(JSON.stringify({ id: 1, method: "Target.getTargets", params: {} }) + "\0");
});
const pipe = "--remote-debugging-pipe", home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
await run("as now", ["--headless=new", pipe, ...quiet]);
await run("as now, no quiet flags", ["--headless=new", pipe]);
await run("other home folder", ["--headless=new", pipe, ...quiet], { env: { ...process.env, HOME: home, USERPROFILE: home } });
await run("stdout and stderr ignored", ["--headless=new", pipe, ...quiet], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
await run("overlapped", ["--headless=new", pipe, ...quiet], { stdio: ["ignore", "pipe", "pipe", "overlapped", "overlapped"] });
await run("port", ["--headless=new", "--remote-debugging-port=0", ...quiet], { stdio: ["ignore", "pipe", "pipe"] });
await run("--no-sandbox", ["--headless=new", pipe, "--no-sandbox", ...quiet]);
