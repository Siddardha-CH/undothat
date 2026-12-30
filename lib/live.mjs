import { spawn, spawnSync } from "./start.mjs";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pilot } from "./autopilot.mjs";
import { Camera, findChrome } from "./camera.mjs";
import { APP, cleanEnv, HOME, Oops } from "./core.mjs";
import { bringIn } from "./import.mjs";
import { Mirror } from "./mirror.mjs";
import { storyData, without } from "./time.mjs";
import { EYES, eyes, lookOnce, relay, withEyes, xray } from "./xray.mjs";

const IDLE = 2 * 3600e3; // stop when no page has been open for this long
const TYPES = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", txt: "text/plain", md: "text/plain" };

// What the page may ask for. Everything goes to the command line program as separate arguments, never through a shell here.
const number = /^\d{1,9}$/;
const ACTIONS = {
  undo: ([id, ...only]) => number.test(id) && !only.some((f) => f.startsWith("--")) && ["undo", id, ...(only.length ? ["--only", ...only] : [])],
  untangle: ([id]) => number.test(id) && ["untangle", id],
  redo: ([id]) => number.test(id) && ["redo", id],
  back: ([id]) => number.test(id) && ["back", id],
  remix: (ids) => ids.length > 0 && ids.every((i) => number.test(i)) && ["remix", ...ids],
  lost: ([text]) => text && ["lost", text],
  culprit: ([command]) => command && ["culprit", command],
  heal: () => ["heal"],
  take: () => ["heal", "take"],
  guard: ([command]) => command && ["autopilot", "on", command],
  unguard: () => ["autopilot", "off"],
};

// How the user starts their app. Kept outside the project, like everything that runs by itself.
export const startFile = (store) => path.join(HOME, "start", createHash("sha256").update(store.root).digest("hex").slice(0, 16) + ".txt");
const startCommand = (store) => { try { return fs.readFileSync(startFile(store), "utf8"); } catch { return null; } };

function guessStart(root) {
  const has = (f) => fs.existsSync(path.join(root, f));
  try {
    const { scripts = {} } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")), name = ["dev", "start", "serve"].find((n) => scripts[n]);
    const tool = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") || has("bun.lockb") ? "bun" : "npm";
    if (name) return `${tool} run ${name}`;
  } catch { /* not a Node project */ }
  const python = [".venv", "venv"].map((d) => path.join(d, process.platform === "win32" ? "Scripts\\python.exe" : "bin/python")).find(has) ?? (process.platform === "win32" ? "python" : "python3");
  if (has("manage.py")) return `${python} manage.py runserver`;
  for (const f of ["app.py", "wsgi.py", "main.py"]) {
    const code = has(f) ? fs.readFileSync(path.join(root, f), "utf8") : "", name = f.slice(0, -3);
    if (/\bFlask\(/.test(code)) return `${python} -m flask --app ${name} run`;
    if (/\bFastAPI\(/.test(code)) return `${python} -m uvicorn ${name}:app --reload`;
  }
  return null;
}

export async function live(store, { background, open }) {
  const note = path.join(store.home, "live.json");
  const running = async () => {
    try {
      const { url } = JSON.parse(fs.readFileSync(note, "utf8")), [at, key] = url.split("#");
      return (await fetch(`${at}api/version`, { headers: { "x-undothat": key }, signal: AbortSignal.timeout(1500) })).ok ? url : null;
    } catch { return null; }
  };
  const show = (url) => {
    if (open) spawn(...(process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]]), { stdio: "ignore", detached: true, windowsHide: false }).on("error", () => {}).unref();
    return `Your time machine:\n  ${url}\nOnly this computer can open it.`;
  };
  const already = await running();
  if (already) return show(already);
  if (background) {
    spawn(process.execPath, [path.join(APP, "undothat.mjs"), "live", "--no-open"], { cwd: store.root, detached: true, stdio: "ignore", env: cleanEnv() }).unref();
    for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); const url = await running(); if (url) return show(url); }
    throw new Oops("it did not start. Run undothat live yourself to see why.");
  }
  store.locked(() => {});
  if (!store.load().requests.length) try { bringIn(store); } catch { /* an empty page explains itself */ }
  const { url } = await serve(store);
  fs.writeFileSync(note, JSON.stringify({ url, pid: process.pid }), { mode: 0o600 });
  for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => { fs.rmSync(note, { force: true }); process.exit(0); });
  return `${show(url)}\nPress Ctrl+C to stop.`;
}

export async function serve(store) {
  const key = randomBytes(18).toString("base64url"), room = randomBytes(12).toString("base64url");
  let last = Date.now();
  const listen = (handler) => new Promise((done) => {
    const server = http.createServer((q, a) => {
      // Only answer to our own address, so other websites can't reach in through a trick domain name.
      if (q.headers.host !== `127.0.0.1:${server.address().port}`) return send(a, 403, "Not here.");
      Promise.resolve(handler(q, a)).catch((e) => send(a, 500, e instanceof Oops ? e.message : `Something went wrong: ${e.message}`));
    }).listen(0, "127.0.0.1", () => done(server));
  });
  const send = (a, code, body, type = "text/plain", more = {}) => a.writeHead(code, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff", ...more }).end(body);

  // The project's own pages run on a second address, so their code can't touch the controls.
  const views = await listen((q, a) => {
    if (q.url === EYES) return send(a, 200, eyes(`http://127.0.0.1:${app.address().port}`), "text/javascript");
    const url = new URL(q.url, "http://x"), m = url.pathname.match(/^\/([\w-]+)\/([abx]|m[\d.]*m)(\d+)\/(.*)$/);
    if (!m || m[1] !== room) { // a page asked for /style.css: send it to the same moment it came from
      const from = q.headers.referer?.match(new RegExp(`^http://${q.headers.host.replaceAll(".", "\\.")}(/${room}/(?:[abx]|m[\\d.]*m)\\d+)/`));
      return from ? send(a, 302, "", "text/plain", { location: from[1] + url.pathname + url.search }) : send(a, 404, "Not found.");
    }
    const commit = moment(m[2], Number(m[3]));
    if (!commit) return send(a, 404, "Newer requests are built on this one, so the page can't be shown without it.");
    let file = decodeURIComponent(m[4]);
    if (!file || file.endsWith("/")) file += "index.html";
    const git = spawn("git", ["--git-dir", store.gitDir, "cat-file", "blob", `${commit}:${file}`], { env: cleanEnv() }), parts = [];
    git.stdout.on("data", (d) => parts.push(d));
    git.on("close", (code) => code ? send(a, 404, `${file} did not exist yet.`)
      : a.writeHead(200, { "content-type": type(file), "cache-control": "no-store", "referrer-policy": "same-origin" }).end(url.searchParams.has("xray") && /\.html?$/i.test(file) ? withEyes(Buffer.concat(parts)) : Buffer.concat(parts)));
  });
  const type = (f) => { const t = TYPES[f.split(".").pop().toLowerCase()] ?? "application/octet-stream"; return /^(text|application\/json)/.test(t) ? `${t}; charset=utf-8` : t; };
  const outs = new Map();
  const moment = (kind, id) => {
    const db = store.load(), r = db.requests.find((x) => x.id === id && x.after);
    if (!r) return null;
    if (kind[0] === "m") return mixed(kind.slice(1, -1).split(".").filter(Boolean)).commit ?? null;
    if (kind !== "x") return kind === "a" ? r.after : r.before;
    const now = db.requests.findLast((x) => x.after).after, k = `${id}:${now}`;
    if (!outs.has(k)) outs.set(k, r.undoneBy ? null : store.locked(() => without(store, db, now, [String(id)])).commit ?? null);
    return outs.get(k);
  };

  // The project now, with some requests switched off.
  const mixed = (ids) => {
    const db = store.load(), now = db.requests.findLast((x) => x.after)?.after, off = [...new Set(ids.map(Number))].sort((a, b) => a - b), k = `m${off}:${now}`;
    if (!now || off.some((id) => !db.requests.some((x) => x.id === id && x.after && !x.undoneBy))) return {};
    if (!outs.has(k)) outs.set(k, off.length ? store.locked(() => without(store, db, now, off.map(String))) : { commit: now });
    return outs.get(k);
  };

  // The user's app, running at the moment they look at. Two of them, to compare.
  const mirrors = {}, queue = {};
  // One Chrome takes all the pictures of a time-lapse, one after the other, and leaves when it is done.
  let camera, rest, turn = Promise.resolve();
  const closeCamera = () => { clearTimeout(rest); camera?.then((c) => c.close(), () => {}); camera = null; };
  const picture = (url, options) => {
    clearTimeout(rest);
    const mine = turn.catch(() => {}).then(async () => {
      const c = new Camera();
      camera ??= c.open().catch((e) => { c.close(); camera = null; throw e; });
      return (await camera).picture(url, options);
    });
    turn = mine.catch(closeCamera);
    mine.then(() => { rest = setTimeout(closeCamera, 20e3); rest.unref(); }, () => {});
    return mine;
  };
  let lens; // only while someone uses X-ray on a running app
  const closeMirrors = () => { for (const k in mirrors) { mirrors[k].close(); delete mirrors[k]; } };
  process.on("exit", closeMirrors);
  const showApp = (slot, commit) => {
    const mine = {};
    queue[slot] = { mine, done: (queue[slot]?.done ?? Promise.resolve()).catch(() => {}).then(() => {
      if (queue[slot].mine !== mine) return null; // they have already moved on
      return (mirrors[slot] ??= new Mirror(store, startCommand(store))).show(commit);
    }) };
    return queue[slot].done;
  };

  const version = () => ["requests.json"].map((f) => fs.statSync(path.join(store.home, f), { throwIfNoEntry: false })?.mtimeMs ?? 0).join() + JSON.stringify(pilot(store)?.checks?.map((c) => c.ok) ?? null);
  const app = await listen(async (q, a) => {
    if (q.method === "GET" && q.url === "/") return send(a, 200, fs.readFileSync(path.join(APP, "story.html")), "text/html", { "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src blob:; media-src blob:; frame-src http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, "referrer-policy": "no-referrer" });
    if (q.headers["x-undothat"] !== key) return send(a, 403, "Open the full address, including the part after #.");
    last = Date.now();
    if (q.method === "GET" && q.url === "/api/version") return send(a, 200, version());
    if (q.method === "GET" && q.url === "/api/state") {
      const p = pilot(store), db = store.load(), data = storyData(store), end = db.requests.findLast((x) => x.after)?.after;
      const pages = end ? store.git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", end]).stdout.split("\0").filter((f) => /\.html?$/i.test(f) && !/(^|\/)(node_modules|dist|coverage)\//.test(f)).sort((x, y) => x.split("/").length - y.split("/").length || (y === "index.html") - (x === "index.html")).slice(0, 50) : [];
      return send(a, 200, JSON.stringify({ ...data, version: version(), views: `http://127.0.0.1:${views.address().port}/${room}/`, pages, checks: p?.checks.map(({ command, ok, by }) => ({ command, ok, by })) ?? [], film: Boolean(findChrome()), start: startCommand(store), guess: guessStart(store.root), fix: db.fix && { command: db.fix.command, files: db.fix.files, by: db.fix.by, against: db.fix.against, undo: db.fix.undo } }), "application/json");
    }
    const alone = q.method === "GET" && q.url.match(/^\/api\/alone\/(\d{1,9})$/); // can this request be left out by itself?
    if (alone) return send(a, 200, String(Boolean(moment("x", Number(alone[1])))));
    if (q.method === "POST" && q.url.startsWith("/api/picture?")) { // of the page or the running app, at one moment
      const u = new URL(q.url, "http://x").searchParams, id = u.get("id"), at = u.get("at") ?? "/";
      if (!number.test(id) || !/^\/?[^\s]*$/.test(at)) return send(a, 400, "That isn't something this page can do.");
      const commit = moment("a", Number(id)), started = startCommand(store);
      if (!commit) return send(a, 404, "No such moment.");
      const page = started ? new URL(at, await showApp("a", commit)).href : `http://127.0.0.1:${views.address().port}/${room}/a${id}/${at.replace(/^\//, "")}`;
      if (u.has("xray")) { // the picture, what is on it, and who made each part
        const { png, seen } = await picture(page, { look: lookOnce });
        return send(a, 200, JSON.stringify({ png: png.toString("base64"), boxes: seen.boxes, up: seen.items.map((x) => x.up), who: xray(store, commit, seen.items) }), "application/json");
      }
      const png = await picture(page);
      return a.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(png);
    }
    if (q.method === "POST" && q.url === "/api/xray") {
      let body = "";
      for await (const d of q) if ((body += d).length > 4e6) return send(a, 413, "This page is too big for X-ray.");
      const { id, items } = JSON.parse(body), commit = Number.isInteger(id) && Array.isArray(items) && moment("a", id);
      if (!commit) return send(a, 404, "No such moment.");
      return send(a, 200, JSON.stringify(xray(store, commit, items.slice(0, 600))), "application/json");
    }
    if (q.method === "POST" && q.url === "/api/run") {
      let body = "";
      for await (const d of q) if ((body += d).length > 1e4) return send(a, 413, "Too long.");
      const { action, args } = JSON.parse(body);
      if (action === "start") {
        closeMirrors();
        const command = String(args?.[0] ?? "").trim();
        if (command) { fs.mkdirSync(path.dirname(startFile(store)), { recursive: true }); fs.writeFileSync(startFile(store), command); } else fs.rmSync(startFile(store), { force: true });
        return send(a, 200, JSON.stringify({ ok: true }), "application/json");
      }
      if (action === "show") {
        const [slot, key, seeing] = args ?? [], m = String(key).match(/^([abx]|m[\d.]{0,2000}m)(\d{1,9})$/);
        if (!/^[ab]$/.test(slot) || !m || !startCommand(store)) return send(a, 400, "That isn't something this page can do.");
        const commit = moment(m[1], Number(m[2]));
        const r = commit ? await showApp(slot, commit).then(async (url) => ({ ok: true, url: url && seeing ? (await (lens ??= relay(() => mirrors.a?.url, `http://127.0.0.1:${app.address().port}`))).url : url }), (e) => ({ ok: false, text: e.message })) : { ok: false, text: "Newer requests are built on this one, so the app can't be shown without it." };
        return send(a, 200, JSON.stringify(r), "application/json");
      }
      const list = Array.isArray(args) ? args.map(String) : [];
      if (action === "mix") { // can these be switched off together?
        if (list.length > 300 || !list.every((i) => number.test(i))) return send(a, 400, "That isn't something this page can do.");
        const r = mixed(list);
        // Newer work is built on it. Is there one request that could go along?
        const along = r.overlap && store.load().requests.filter((x) => x.id > r.overlap.id && x.after && !x.undoneBy && !list.includes(String(x.id)) && store.touched(x).some((f) => r.files.includes(f.file ?? f))).slice(-8).find((x) => mixed([...list, x.id]).commit);
        return send(a, 200, JSON.stringify({ ok: Boolean(r.commit), ...(r.overlap && { by: r.overlap.id, files: r.files, ...(along && { along: along.id }) }) }), "application/json");
      }
      const command = Object.hasOwn(ACTIONS, action) && ACTIONS[action](list);
      if (!command) return send(a, 400, "That isn't something this page can do.");
      const child = spawn(process.execPath, [path.join(APP, "undothat.mjs"), ...command], { cwd: store.root, env: cleanEnv() });
      let out = "";
      for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { out += d; });
      return child.on("close", (code) => { last = Date.now(); send(a, 200, JSON.stringify({ ok: code === 0, text: out.trim().replace(/^undothat: /, "") }), "application/json"); });
    }
    send(a, 404, "Not found.");
  });
  const timer = setInterval(() => { if (Date.now() - last > IDLE) process.exit(0); }, 60e3);
  timer.unref();
  return { url: `http://127.0.0.1:${app.address().port}/#${key}`, key, room, close: () => { clearInterval(timer); closeCamera(); closeMirrors(); lens?.then((l) => l.close()); process.off("exit", closeMirrors); app.close(); views.close(); } };
}
