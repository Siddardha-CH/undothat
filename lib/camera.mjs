import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tempFolder } from "./copies.mjs";
import { cleanEnv, fail } from "./core.mjs";

const PLACES = {
  darwin: ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`),
  win32: ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"].flatMap((v) => ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe"].map((p) => path.join(process.env[v] ?? "C:\\", p))),
}[process.platform] ?? ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];

export function findChrome() {
  const all = [process.env.CHROME_PATH, ...PLACES].filter(Boolean);
  return all.find((p) => (path.isAbsolute(p) ? fs.existsSync(p) : spawnSync("which", [p]).status === 0));
}

// On Mac and Windows, Chrome never answers if HOME was changed to somewhere unusual. Tell it the real one.
const home = () => { if (!/^(darwin|win32)$/.test(process.platform)) return {}; const { homedir } = os.userInfo(); return { HOME: homedir, USERPROFILE: homedir }; };

// The user's own Chrome, without a window. It is steered through a pipe, so no port is opened.
export class Camera {
  async open() {
    const chrome = findChrome() ?? fail("this needs Chrome, Edge, Brave or Chromium on this computer. If it is somewhere unusual, set CHROME_PATH.");
    this.dir = tempFolder("camera"); this.waiting = new Map(); this.heard = []; this.next = 1;
    const quiet = ["--headless=new", "--remote-debugging-pipe", "--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--use-mock-keychain", "--password-store=basic", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", `--user-data-dir=${path.join(this.dir, "profile")}`];
    if (process.getuid?.() === 0) quiet.push("--no-sandbox"); // Chrome refuses to run as root otherwise
    this.chrome = spawn(chrome, [...quiet, "about:blank"], { env: { ...cleanEnv(), ...home() }, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    this.chrome.on("error", () => this.end()).on("close", () => this.end());
    this.chrome.stdio[3].on("error", () => {});
    let rest = "";
    this.chrome.stdio[4].setEncoding("utf8").on("data", (d) => {
      const parts = (rest + d).split("\0"); rest = parts.pop();
      for (const m of parts.map((p) => JSON.parse(p))) {
        if (!m.id) { for (const h of [...this.heard]) h(m); continue; }
        const { done, fail: no } = this.waiting.get(m.id) ?? {}; this.waiting.delete(m.id);
        m.error ? no?.(new Error(m.error.message)) : done?.(m.result);
      }
    });
    const { targetInfos } = await this.send("Target.getTargets");
    const page = targetInfos.find((t) => t.type === "page") ?? await this.send("Target.createTarget", { url: "about:blank" });
    this.session = (await this.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
    await this.send("Page.enable");
    await this.send("Page.bringToFront"); // Chrome may not draw a page it thinks nobody sees
    return this;
  }

  send(method, params = {}) {
    return new Promise((done, no) => {
      if (this.over) return no(new Error("Chrome closed unexpectedly."));
      const id = this.next++, timer = setTimeout(() => { this.waiting.delete(id); no(new Error(`Chrome took too long (${method}).`)); }, 30e3), stop = (f) => (x) => { clearTimeout(timer); f(x); };
      this.waiting.set(id, { done: stop(done), fail: stop(no) });
      this.chrome.stdio[3].write(`${JSON.stringify({ id, method, params, ...(this.session && { sessionId: this.session }) })}\0`);
    });
  }

  // The whole page, as tall as it is, laid out for a normal window.
  async picture(url, { width = 1280, height = 640, tallest = 5000, look } = {}) {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    let loaded; const ready = new Promise((done) => { loaded = (m) => m.method === "Page.loadEventFired" && done(); this.heard.push(loaded); });
    const { errorText } = await this.send("Page.navigate", { url });
    if (errorText) fail(`the page did not open: ${errorText}`);
    await Promise.race([ready, new Promise((r) => setTimeout(r, 10e3))]);
    this.heard = this.heard.filter((h) => h !== loaded);
    // Let fonts, pictures and opening animations settle.
    await this.send("Runtime.evaluate", { awaitPromise: true, expression: "Promise.race([document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 700))), new Promise((r) => setTimeout(r, 4000))]).then(() => document.getAnimations().forEach((a) => { try { a.finish(); } catch {} }))" });
    const seen = look && JSON.parse((await this.send("Runtime.evaluate", { expression: look, returnByValue: true })).result.value);
    const { cssContentSize } = await this.send("Page.getLayoutMetrics");
    const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(Math.max(Math.ceil(cssContentSize.height), height), tallest), scale: 1 } });
    const png = Buffer.from(data, "base64");
    return look ? { png, seen } : png;
  }

  end() { this.over = true; for (const { fail: no } of this.waiting.values()) no(new Error("Chrome closed unexpectedly.")); this.waiting.clear(); }

  close() {
    this.over = true;
    this.chrome?.kill("SIGKILL");
    try { fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* the system clears temporary folders */ }
  }
}
