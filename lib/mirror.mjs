import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { cleanEnv, HOME, treeOf } from "./core.mjs";
import { copyTo } from "./time.mjs";

const HOT = /vite|next|nuxt|astro|remix|react-scripts|webpack|parcel|svelte|expo|ng serve|gatsby|nodemon|watch|reload|--debug|live-server|browser-sync/i;
const PATIENCE = 60; // seconds for the app to start

const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
const answers = async (url) => { try { await fetch(url, { signal: AbortSignal.timeout(1500), redirect: "manual" }); return true; } catch { return false; } };

// Tools that ignore PORT but have a name of their own for it.
const ports = (port) => Object.fromEntries(["PORT", "FLASK_RUN_PORT", "UVICORN_PORT", "STREAMLIT_SERVER_PORT", "GRADIO_SERVER_PORT"].map((k) => [k, String(port)]));

// Next.js won't follow links out of its folder, so it gets real files, on the same disk as the project to keep that cheap.
function needsRealFiles(root) {
  const uses = (f) => { try { const p = JSON.parse(fs.readFileSync(f, "utf8")); return Boolean(p.dependencies?.next ?? p.devDependencies?.next); } catch { return false; } };
  const inside = ["", "apps", "packages"].flatMap((d) => (d ? (fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d)).map((n) => path.join(root, d, n)) : []) : [root]));
  if (!inside.some((d) => uses(path.join(d, "package.json")))) return {};
  const disk = (d) => fs.statSync(d).dev;
  return { real: true, ...(disk(os.tmpdir()) !== disk(root) && { base: path.join(HOME, "apps") }) };
}

// One running copy of the user's app. Moving through time swaps the files underneath it.
export class Mirror {
  constructor(store, command) { Object.assign(this, { store, command, log: "", url: null }); }

  // Tools that reload by themselves keep running; anything else has to start again to see new files.
  get hot() {
    const name = this.command.match(/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)/)?.[1];
    let script = "";
    try { script = JSON.parse(fs.readFileSync(path.join(this.dir, "package.json"), "utf8")).scripts?.[name] ?? ""; } catch { /* no package.json */ }
    return HOT.test(`${this.command} ${script}`);
  }

  async show(commit) {
    const tree = treeOf(this.store, commit);
    if (tree !== this.tree) {
      if (!this.dir) this.dir = this.store.locked(() => copyTo(this.store, commit, "app", needsRealFiles(this.store.root)));
      else {
        const changes = this.store.changes(this.tree, tree);
        this.store.locked(() => this.store.write(tree, changes, this.dir));
        if (this.child && !this.hot) this.stop();
      }
      this.tree = tree;
    }
    if (!this.child) await this.start();
    return this.url;
  }

  async start() {
    const port = await freePort();
    this.log = ""; this.url = null;
    const child = this.child = spawn(this.command.replace(/(manage\.py\s+runserver)\s*$/, `$1 ${port}`), { cwd: this.dir, shell: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: { ...cleanEnv(), ...ports(port), PYTHONDONTWRITEBYTECODE: "1", NEXT_TELEMETRY_DISABLED: "1", BROWSER: "none", NO_COLOR: "1", FORCE_COLOR: "0" } });
    let ended = false;
    child.on("close", () => { ended = true; if (this.child === child) this.child = null; });
    child.on("error", (e) => { ended = true; this.log += e.message; });
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { this.log = (this.log + d).slice(-6000); });
    for (const until = Date.now() + PATIENCE * 1000; Date.now() < until && !ended; await new Promise((r) => setTimeout(r, 150))) {
      const said = this.log.replace(/\x1b\[[\d;]*m/g, "").match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+/)?.[0].replace(/0\.0\.0\.0|\[::\]/, "localhost");
      for (const url of [said, `http://localhost:${port}`]) if (url && await answers(url)) { this.url = url; return; }
    }
    const log = this.log.trim();
    this.stop();
    throw new Error(`Your app did not start with "${this.command}". It said:\n${log.slice(-1500) || "(nothing)"}`);
  }

  stop() {
    const { child } = this;
    this.child = null;
    if (!child?.pid) return;
    try { process.platform === "win32" ? spawn("taskkill", ["/pid", child.pid, "/t", "/f"]) : process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
  }

  close() { this.stop(); if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); this.dir = this.tree = null; }
}
