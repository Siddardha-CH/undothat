// Builds docs/try.html: the live view of the bakery demo, in one page that needs no computer behind it.
// Everything it can show is worked out here by the real program: every mix of switches, every X-ray answer, every test result.
// Run: node bench/build-try.mjs   (needs Playwright with Chromium)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.HOME = process.env.USERPROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "undothat-web-")); // not the real home folder
const { demo } = await import("../lib/import.mjs"), { Store } = await import("../lib/core.mjs"), { without, storyData } = await import("../lib/time.mjs"), { undo } = await import("../lib/undo.mjs"), { eyes, lookOnce, xray } = await import("../lib/xray.mjs");
const { chromium } = createRequire(import.meta.url)("playwright"), root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-web-"))); process.chdir(work);
const store = demo(), ids = store.load().requests.filter((r) => store.touched(r).length).map((r) => r.id), now = store.load().requests.at(-1).after;
const file = (s, commit, f) => { const r = s.git(["cat-file", "blob", `${commit}:${f}`], { ok: [0, 128] }); return r.status ? "" : r.stdout; };
const page = (s, commit) => {
  const html = file(s, commit, "index.html"), css = file(s, commit, "style.css"), js = file(s, commit, "order.js");
  return html.replace(/<link rel="stylesheet" href="\/?style\.css">/, () => `<style>${css}</style>`).replace(/<script src="\/?order\.js"><\/script>/, () => `<script>${js}</script>`);
};
// A part of the page is known by what it is and what it is in, so an answer worked out here fits any window size.
const SIGN = `(items) => { const own = [], seen = {}; return items.map((x, i) => { const s = own[i] = (x.up >= 0 ? own[x.up] + ">" : "") + x.tag + "#" + x.id + "." + x.cls.join(".") + "|" + x.text, n = seen[s] = (seen[s] ?? 0) + 1; return s + "@" + n; }); }`, sign = eval(SIGN);

const browser = await chromium.launch(), pages = [], who = [], known = new Map();
const keep = async (s, commit) => {
  const html = page(s, commit);
  if (known.has(html)) return known.get(html);
  const n = pages.push(html) - 1, all = {}; known.set(html, n);
  for (const width of [1280, 820, 390]) {
    const p = await browser.newPage({ viewport: { width, height: 800 } }); await p.route(/^https?:/, (r) => r.abort());
    await p.setContent(html); await p.waitForTimeout(60);
    const { items } = JSON.parse(await p.evaluate(lookOnce)), answers = xray(s, commit, items);
    sign(items).forEach((k, i) => { all[k] ??= answers[i]; }); await p.close();
  }
  who.push(all); return n;
};
const moments = {}, mixes = {};
for (const r of store.load().requests.filter((x) => ids.includes(x.id))) { moments[`a${r.id}`] = await keep(store, r.after); moments[`b${r.id}`] = await keep(store, r.before); }
for (let bits = 0; bits < 2 ** ids.length; bits++) {
  const off = ids.filter((_, i) => bits & (1 << i)), key = off.join("."), db = store.load();
  const r = off.length ? without(store, db, now, off.map(String)) : { commit: now };
  if (!r.commit) { mixes[key] = { by: r.overlap.id, files: r.files }; continue; }
  // Do it for real in a copy, with the real undo, newest first.
  const dir = path.join(work, `mix-${key || "none"}`); fs.cpSync(store.root, dir, { recursive: true }); fs.rmSync(path.join(dir, ".undothat", "live.json"), { force: true });
  const s = new Store(dir), said = {}; for (const id of [...off].reverse()) said[id] = undo(s, String(id));
  const last = s.load().requests.findLast((x) => x.after).after, test = fs.existsSync(path.join(dir, "order.test.mjs")) ? spawnSync(process.execPath, ["order.test.mjs"], { cwd: dir }).status === 0 : null;
  mixes[key] = { page: await keep(s, last), ok: test, ...(off.length === 1 && { said: said[off[0]] }) };
}
for (const key in mixes) if (!mixes[key].page && mixes[key].page !== 0) { const off = key.split(".").map(Number), along = ids.filter((i) => i > mixes[key].by && !off.includes(i)).reverse().find((i) => mixes[[...off, i].sort((a, b) => a - b).join(".")].page !== undefined); if (along) mixes[key].along = along; }
await browser.close();

const data = { state: { ...storyData(store), pages: ["index.html"], film: false, start: null, guess: null }, ids, pages, who, moments, mixes, eyes: eyes("*") };
const glue = `<script>
const D = JSON.parse(document.getElementById("baked").textContent), sign = ${SIGN};
globalThis.DEMO = (() => {
  const S = D.state, where = {}, real = S.steps.map((s) => s.id), key = (off) => [...off].sort((a, b) => a - b).join("."), mix = (off) => D.mixes[key(off)] ?? {}, GET = "npx github:Siddardha-CH/undothat demo";
  let off = [], version = 1; S.views = ""; S.checks = []; S.name = "bakery";
  const check = () => { const m = mix(off); S.checks = m.ok === null ? [] : [{ command: "node order.test.mjs", ok: m.ok, ...(!m.ok && { by: 6 }) }]; S.version = version; };
  const pageOf = (k) => { const m = k.match(/^m([\\d.]*)m/); if (m) return mix([...new Set(m[1].split(".").filter(Boolean).concat(off).map(Number))]).page; const id = Number(k.slice(1)); if (k[0] === "x") return mix([...new Set([...off, id])]).page; return where[k] ?? D.moments[k]; };
  const step = (ask, next, like) => { const id = Math.max(...S.steps.map((s) => s.id)) + 1, s = S.steps.find((x) => x.id === like), back = ask.startsWith("redo"); where["b" + id] = mix(off).page; off = next; where["a" + id] = mix(off).page; version++;
    const flip = (l) => (back ? l : /^(\\+\\+\\+|---|diff|@@)/.test(l) ? l : l[0] === "+" ? "-" + l.slice(1) : l[0] === "-" ? "+" + l.slice(1) : l);
    S.steps.push({ id, ask, at: Date.now(), files: s.files, add: back ? s.add : s.del, del: back ? s.del : s.add, diff: s.diff.map(flip), more: s.more });
    for (const x of S.steps) if (real.includes(x.id)) { if (off.includes(x.id)) x.undoneBy ??= id; else delete x.undoneBy; } check(); return id; };
  const ask = (id) => S.steps.find((s) => s.id === id)?.ask ?? "", no = (text) => ({ ok: false, text });
  const run = (action, args) => { const id = Number(args[0]);
    if (action === "mix") { const m = mix([...new Set([...off, ...args.map(Number)])]); return m.page === undefined ? { ok: false, by: m.by, files: m.files, along: m.along } : { ok: true }; }
    if (action === "undo" && off.includes(id)) return no("#" + id + " is already undone. To bring it back, press Bring it back.");
    if (action === "undo" && real.includes(id)) { const m = mix([...off, id]); if (m.page === undefined) return no("Newer work is built on request " + id + " in " + m.files.join(", ") + ".\\n\\nOn your computer, an agent can take it apart in a separate copy."); step("undo #" + id + ": " + ask(id), [...off, id], id); return { ok: true, text: (D.mixes[id]?.said ?? 'Undid #' + id + ' "' + ask(id) + '". Everything after it is kept.').replace(/\\nChanged your mind\\?[^]*/, "") }; }
    if (action === "redo" && off.includes(id)) { const next = off.filter((x) => x !== id); if (mix(next).page === undefined) return no("Another request that is switched off is needed for this one. Bring that one back first."); step("redo #" + id + ": " + ask(id), next, id); return { ok: true, text: 'Brought back #' + id + ' "' + ask(id) + '". Everything else is kept.' }; }
    if (action === "back" && real.includes(id)) { const next = real.filter((x) => x > id); if (mix(next).page === mix(off).page) return no("The project is already as it was right after request " + id + "."); step("go back to after #" + id + ": " + ask(id), next, next.at(-1) ?? id); return { ok: true, text: "The project is as it was right after request " + id + "." }; }
    return no("This demo runs only in your browser, so it can't do that here.\\nTo try the real thing on your computer:\\n\\n" + GET); };
  const answer = (x) => ({ ok: true, json: async () => structuredClone(x), text: async () => String(x) });
  check();
  return {
    api: async (at, body) => at === "state" ? answer(S) : at === "version" ? answer(version) : at.startsWith("alone/") ? answer(mix([...new Set([...off, Number(at.slice(6))])]).page !== undefined)
      : at === "xray" ? answer((() => { const w = D.who[pageOf("a" + body.id)], out = []; sign(body.items).forEach((k, i) => out.push(w[k] ?? { ...(out[body.items[i].up] ?? { id: null, styled: [] }), part: true })); return out; })()) : answer(run(body.action, body.args ?? [])),
    show: (frame, k, seeing) => { const html = D.pages[pageOf(k)]; frame.srcdoc = seeing ? html.replace(/<head[^>]*>/i, (h) => h + "<script>" + D.eyes + "<\\/script>") : html; },
  };
})();
</script>`;
const story = fs.readFileSync(path.join(root, "story.html"), "utf8"), at = story.indexOf('<script type="module">');
const bar = `<style>#web { display: flex; flex-wrap: wrap; gap: 4px 20px; align-items: center; padding: 9px 28px; background: #17130a; color: #fffdf6; } #web a { color: #ffc42e; font-weight: 700; } #web span { flex: 1 1 320px; } #runapp, #tools, #film, #print { display: none !important; } @media (max-width: 760px) { #web { padding: 9px 20px; } }</style><div id="web" role="region" aria-label="About this demo"><span>An AI built this bakery website in seven requests. Try <b>X-ray</b> and <b>Switches</b>. Nothing is installed: this runs in your browser.</span><a href="https://github.com/Siddardha-CH/undothat">Use it on your own project</a></div>`;
const out = story.slice(0, at).replace("<title>UndoThat</title>", '<title>UndoThat: try it in your browser</title>\n<meta name="description" content="Point at any part of a website an AI built, and see which request made it. Undo only that one.">\n<meta property="og:title" content="Point at any part of a website. See which request to the AI made it."><meta property="og:description" content="Try it in your browser. Nothing to install."><meta property="og:type" content="website"><meta property="og:url" content="https://siddardha-ch.github.io/undothat/try.html"><meta property="og:image" content="https://siddardha-ch.github.io/undothat/media/share.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="627"><meta property="og:image:alt" content="A bakery website in colours, one for each request that made it"><meta name="twitter:card" content="summary_large_image">').replace(/<header>/, () => `${bar}<header>`) + `<script type="application/json" id="baked">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>\n${glue}\n${story.slice(at)}`;
fs.writeFileSync(path.join(root, "docs", "try.html"), out);
const good = Object.values(mixes).filter((m) => m.page !== undefined).length;
console.log(`docs/try.html: ${(out.length / 1024).toFixed(0)} KB. ${ids.length} requests, ${good} of ${Object.keys(mixes).length} mixes work, ${pages.length} different pages, tests pass in ${Object.values(mixes).filter((m) => m.ok).length}.`);
for (const d of [work, process.env.HOME]) { process.chdir(os.tmpdir()); fs.rmSync(d, { recursive: true, force: true }); }
