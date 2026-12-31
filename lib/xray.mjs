// X-ray: which request made this part of the page? Finds the code behind what you see, then asks the history who wrote it.
import http from "node:http";
import net from "node:net";
import { history } from "./time.mjs";
import { treeOf } from "./core.mjs";

const MARKUP = /\.(html?|jsx?|tsx?|mjs|vue|svelte|astro|mdx?|php|erb|py|jinja2?|j2|hbs|handlebars|ejs|liquid|twig|njk|heex|cshtml|razor)$/i, STYLE = /\.(css|scss|less|vue|svelte|astro|html?)$/i;
const SKIP = /(^|\/)(node_modules|dist|build|out|coverage|vendor|\.next|\.output)\/|\.min\.|\.(test|spec|d)\.\w+$|(^|\/)tests?\//i;
const squash = (s) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#0?39;|&apos;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/’/g, "'").replace(/\s+/g, " ").trim();
// Tools rename classes: dial becomes _dial_1x2y3_4 or App_dial__k3Jd9.
const plain = (c) => c.match(/^_([\w-]+?)_[\da-z]{4,}_\d+$/i)?.[1] ?? c.match(/^[A-Z\d][\w-]*?_([\w-]+?)__[\w-]{4,}$/i)?.[1] ?? c;
const selector = (s) => s.replace(/\[data-v-\w+\]|\.svelte-\w+|\.astro-\w+|:where\(\.astro-\w+\)/g, "").replace(/\.([\w-]+)/g, (_, c) => `.${plain(c)}`).replace(/\s*([>+~,])\s*/g, "$1").replace(/::/g, ":").replace(/['"]/g, "").replace(/\s+/g, " ").trim();

// Every innermost { … } of the styles with what stands before it, in one pass. In a page, only its <style> parts count.
function blocks(file, text) {
  const found = [];
  const parts = /\.(css|scss|less)$/i.test(file) ? [{ at: 0, css: text }] : [...text.matchAll(/<style[^>]*>/gi)].map((m) => { const at = m.index + m[0].length, end = text.indexOf("</style", at); return { at, css: text.slice(at, end < 0 ? undefined : end) }; });
  for (const { at, css } of parts) {
    const clean = css.replace(/\/\*[^]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
    const marks = [...clean.matchAll(/[{};]/g)];
    let start = 0;
    marks.forEach((m, k) => { // a ; or } ends one thing and starts the next; so does a { that holds other blocks, like @media
      if (m[0] !== "{") { start = Math.max(start, m.index + 1); return; }
      const end = marks.slice(k + 1, k + 400).find((x) => x[0] !== ";");
      if (end?.[0] === "}") found.push({ name: clean.slice(start, m.index), from: at + start + clean.slice(start, m.index).search(/\S|$/), to: at + end.index });
      start = m.index + 1;
    });
  }
  return found;
}

// Everything worth knowing about the code at one moment.
function read(store, commit) {
  const { commits, line, by } = history(store), tree = treeOf(store, commit), i = line.findLastIndex((s) => s.tree === tree);
  if (i < 0) return null;
  const list = store.git(["ls-tree", "-r", "-l", "-z", "--full-tree", tree]).stdout.split("\0").filter(Boolean)
    .map((l) => { const [info, file] = l.split("\t"), [mode, , hash, size] = info.split(/\s+/); return { mode, hash, size: Number(size), file }; })
    .filter((f) => f.mode.startsWith("100") && f.size < 400e3 && (MARKUP.test(f.file) || STYLE.test(f.file)) && !SKIP.test(f.file)).slice(0, 1500);
  const tags = [], rules = new Map(), files = new Map();
  for (const { file, text } of contents(store, list)) {
    const starts = [0]; for (let k = text.indexOf("\n"); k >= 0; k = text.indexOf("\n", k + 1)) starts.push(k + 1);
    const lineAt = (p) => { let a = 0, b = starts.length - 1; while (a < b) { const m = (a + b + 1) >> 1; starts[m] <= p ? (a = m) : (b = m - 1); } return a + 1; };
    files.set(file, text);
    if (MARKUP.test(file)) for (const m of text.matchAll(/<([A-Za-z][\w.:-]*)(?=[\s/>])/g)) {
      const rest = text.slice(m.index, m.index + 1500), stop = rest.search(/(?<!=)>/), open = stop < 0 ? rest : rest.slice(0, stop + 1), after = rest.slice(open.length, open.length + 600);
      const words = new Set(open.split(/[\s"'`{}()<>=,;?]+/).flatMap((w) => [w, ...(w.includes(".") ? w.split(".") : [])]));
      tags.push({ file, pos: m.index, line: lineAt(m.index), name: m[1].split(".").pop(), words, open, after: squash(after.replace(/\{\s*["'`]([^"'`]*)["'`]\s*\}/g, "$1")) });
    }
    if (STYLE.test(file)) for (const { name, from, to } of blocks(file, text)) {
      const s = selector(name);
      if (s && s[0] !== "@") rules.set(s, [...(rules.get(s) ?? []), { file, from: lineAt(from), to: lineAt(to) }]);
    }
  }
  // Who wrote every line of a file, at one point in the history. Asked once per file, because starting git is the slow part.
  const blames = new Map();
  const wrote = (commit, file) => {
    const k = `${commit}:${file}`;
    if (!blames.has(k)) {
      const names = new Map(), all = []; let now;
      for (const l of store.git(["-c", "core.quotePath=false", "blame", "--porcelain", commit, "--", file], { ok: [0, 128] }).stdout.split("\n")) {
        const m = l.match(/^([\da-f]{40}) (\d+) \d+/);
        if (m) all.push(now = { commit: m[1], line: Number(m[2]) }); else if (l.startsWith("filename ")) names.set(now.commit, l.slice(9));
      }
      for (const x of all) { x.file = names.get(x.commit) ?? file; x.who = by.get(x.commit) ?? 0; }
      blames.set(k, all);
    }
    return blames.get(k);
  };
  const blame = (file) => wrote(commits[i], file).map((x) => x.who);
  // The last request to touch a line is often not the one that made the thing on it. Follow it back.
  const origins = new Map();
  // What a thing says, and how it is labelled, kept apart: a new class on the same words is still the same thing.
  const bag = (t) => new Set(squash(t).toLowerCase().match(/[\p{L}\d]{2,}/gu) ?? []);
  const parts = (lines, j, tag) => {
    const from = lines.slice(j, j + 8).join("\n"), start = from.search(new RegExp(`<${tag.replace(/\./g, "\\.")}(?![\\w.:-])`)), rest = from.slice(Math.max(start, 0)), end = rest.indexOf(`</${tag}`), whole = end < 0 ? rest.split("\n")[0] : rest.slice(0, end);
    const open = whole.search(/(?<!=)>/);
    return { says: bag((open < 0 ? "" : whole.slice(open + 1)).replace(/<\/?[A-Za-z][^>]*>/g, " ")), label: bag((open < 0 ? whole : whole.slice(0, open)).replace(/^<[\w.:-]+|\b(className|class|style|type)=/g, " ")) };
  };
  const alike = (a, b) => { let same = 0; for (const x of a) if (b.has(x)) same++; return { same, like: (2 * same) / Math.max(1, a.size + b.size) }; };
  const diffs = new Map();
  const hunksOf = (then, now) => {
    if (!diffs.has(now)) {
      const all = []; let file = null, head = false;
      for (const l of store.git(["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-color", "--no-renames", "-U0", then, now]).stdout.split("\n")) {
        const m = l.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (l.startsWith("diff --git ")) { head = true; file = l.slice(l.lastIndexOf(" b/") + 3); }
        else if (m) { head = false; all.push({ file, from: Number(m[1]), had: Number(m[2] ?? 1), to: Number(m[3]), has: Number(m[4] ?? 1), old: [], fresh: [] }); }
        else if (!head && l[0] === "-") all.at(-1).old.push(l.slice(1));
        else if (!head && l[0] === "+") all.at(-1).fresh.push(l.slice(1));
      }
      diffs.set(now, all);
    }
    return diffs.get(now);
  };
  // Where was the same thing before this change? Null if it is new.
  const before = (now, then, file, n) => {
    const all = hunksOf(then, now), hunk = all.find((h) => h.file === file && n >= h.to && n < h.to + h.has);
    if (!hunk) return null;
    const k = n - hunk.to, tag = hunk.fresh[k]?.match(/<([A-Za-z][\w.:-]*)/)?.[1];
    if (!tag) { // following the words themselves
      const mine = bag(hunk.fresh[k] ?? ""), old = all.flatMap((h) => h.old.map((l, j) => ({ h, j, ...alike(mine, bag(l.replace(/<\/?[A-Za-z][^>]*>/g, " "))) }))).sort((x, y) => y.like - x.like)[0];
      return old?.like >= 0.6 && old.same >= 2 ? { file: old.h.file, line: old.h.from + old.j } : null;
    }
    const me = parts(hunk.fresh, k, tag), has = (lines) => lines.flatMap((l, j) => ([...l.matchAll(/<([A-Za-z][\w.:-]*)/g)].some((m) => m[1] === tag) ? [j] : []));
    const best = (hunks) => hunks.flatMap((h) => has(h.old).map((j) => { const w = parts(h.old, j, tag); return { h, j, ...(me.says.size || w.says.size ? alike(me.says, w.says) : alike(me.label, w.label)) }; })).sort((x, y) => y.like - x.like || y.same - x.same)[0];
    const at = ({ h, j }) => ({ file: h.file, line: h.from + j + (/^\s*<[\w.:-]+>\s*$/.test(h.old[j]) && /^\s*[^<\s]/.test(h.old[j + 1] ?? "") ? 1 : 0) });
    const here = best([hunk]), moved = best(all.filter((h) => h !== hunk));
    if (here?.like >= 0.5) return at(here);
    if ((moved?.like >= 0.7 && moved.same >= 2) || moved?.like === 1) return at(moved); // it was only moved, maybe to another file
    // The same tag in the same place, or the only one of its kind, is still the same button or headline after a rewording.
    if (hunk.had === hunk.has && has([hunk.old[k]]).length) return { ...at({ h: hunk, j: k }), reworded: true };
    return here && has(hunk.old).length === 1 && has(hunk.fresh).length === 1 && /^(h1|main|header|footer|nav|form|body|html|table)$/i.test(tag) ? { ...at(here), reworded: true } : null;
  };
  // A bare <p> with its words on the next line: the words are what you see, so those count.
  const telling = (t) => {
    if (!/^<[\w.:-]+>\s*$/.test(t.open + (files.get(t.file).slice(t.pos + t.open.length).match(/^[^\n]*/)?.[0] ?? ""))) return t.line;
    const next = files.get(t.file).split("\n", t.line + 1)[t.line] ?? "";
    return /^\s*[^<\s]/.test(next) ? t.line + 1 : t.line;
  };
  const latest = (t) => { const x = wrote(commits[i], t.file)[telling(t) - 1]; return !x || line[commits.indexOf(x.commit)].by?.session === "you" ? 0 : x.who; }; // an undo or redo is not a change of its own
  // Undo, redo and go back only bring things back. Whoever made it before still made it.
  const texts = new Map(), textOf = (commit, file) => { const k = `${commit}:${file}`; if (!texts.has(k)) texts.set(k, store.git(["cat-file", "blob", k], { ok: [0, 128] }).stdout.split("\n")); return texts.get(k); };
  const returned = (x) => {
    const j = commits.indexOf(x.commit), now = textOf(x.commit, x.file), same = now[x.line - 1]?.trim();
    if (!same || (same.length < 12 && line[j].by?.session !== "you")) return null; // a short line can come back by chance
    const places = (all) => all.flatMap((l, k) => (l.trim() === same ? [k] : [])), mine = places(now), nth = mine.indexOf(x.line - 1);
    for (let c = j - 1; c >= 0; c--) { const was = places(textOf(commits[c], x.file)); if (was.length >= mine.length) return { commit: commits[c], file: x.file, line: was[nth] + 1 }; }
    return null;
  };
  const origin = (t) => {
    const key = `${t.file}:${t.pos}`;
    if (origins.has(key)) return origins.get(key);
    let { file } = t, n = telling(t), commit = commits[i], id = 0, reworded = false;
    for (let hop = 0; hop < 25; hop++) {
      const x = wrote(commit, file)[n - 1];
      if (!x || (reworded && !x.who)) break; // a starter page's headline is not the one you asked for
      id = x.who;
      const parent = commits[commits.indexOf(x.commit) - 1], was = parent && (before(x.commit, parent, x.file, x.line) ?? returned(x));
      if (!was) break;
      commit = was.commit ?? parent; file = was.file; n = was.line; reworded = was.reworded;
    }
    origins.set(key, id);
    return id;
  };
  return { tags, rules, files, blame, origin, latest };
}

function contents(store, list) {
  if (!list.length) return [];
  const out = store.git(["cat-file", "--batch"], { input: list.map((f) => f.hash).join("\n") + "\n", encoding: "buffer" }).stdout, all = [];
  for (let i = 0, at = 0; i < list.length; i++) {
    const nl = out.indexOf(10, at), size = Number(out.subarray(at, nl).toString().split(" ")[2]);
    all.push({ file: list[i].file, text: out.subarray(nl + 1, nl + 1 + size).toString("utf8") });
    at = nl + size + 2;
  }
  return all;
}

const seen = new Map();
export function xray(store, commit, items) {
  const key = `${store.root}:${commit}`;
  let code = seen.get(key);
  if (!code) { code = read(store, commit); if (seen.size > 7) seen.delete(seen.keys().next().value); if (code) seen.set(key, code); }
  if (!code) return items.map(() => null);
  const { tags, rules, blame, origin, latest } = code, names = new Map(), found = [], used = new Map();
  for (const t of tags) names.set(t.name.toLowerCase(), (names.get(t.name.toLowerCase()) ?? 0) + 1);
  for (const it of items) {
    const tag = String(it.tag), classes = (it.cls ?? []).map((c) => plain(String(c))), text = squash(String(it.text ?? "")).slice(0, 80), above = it.up >= 0 ? found[it.up] : null;
    const facts = [it.id, ...(it.attrs ?? [])].filter(Boolean).map(String), hint = String(it.file ?? "").replace(/^[./]+/, "");
    let best = 0, tied = [];
    for (const t of tags) {
      const same = t.name.toLowerCase() === tag, here = hint && (hint === t.file || hint.endsWith(`/${t.file}`) || t.file.endsWith(`/${hint}`));
      if (!same && !/^[A-Z]/.test(t.name)) continue;
      let sure = 0;
      for (const c of classes) if (t.words.has(c)) sure += 2;
      for (const f of facts) if (t.words.has(f) || (/[\s/.:]/.test(f) && t.open.includes(f))) sure += 3;
      if (text.length > 1 && t.after.startsWith(text)) sure += 5; else if (text.length > 3 && t.after.includes(text)) sure += 2;
      if (here && it.line === t.line) sure += 6;
      if (!sure && !(same && (here || names.get(tag) === 1))) continue; // the kind of tag alone proves nothing
      if (!same && sure < 4) continue;
      const score = sure + (same ? 2 : 0) + (here ? 3 : 0) + (above?.at && above.at.file === t.file && above.at.pos < t.pos ? 1 : 0);
      if (score > best) { best = score; tied = [t]; } else if (score === best) tied.push(t);
    }
    // Equal ones, such as cards in a list, come in the same order in the code as on the page.
    let at = null, guess = () => false;
    if (tied.length) {
      // Counted within what they are in: the title of the second card is still the first title in that card.
      const under = above?.at ? tied.filter((t) => t.file === above.at.file && t.pos > above.at.pos) : [];
      if (under.length) tied = under;
      const k = `${it.up}|${tied.map((t) => `${t.file}:${t.pos}`).join()}`, n = used.get(k) ?? 0;
      at = tied[Math.min(n, tied.length - 1)]; used.set(k, n + 1);
      guess = () => !under.length && used.get(k) !== tied.length && new Set(tied.map(latest)).size > 1; // as many on the page as in the code? Then the order settles it
    }
    const last = at ? latest(at) : null, id = at ? origin(at) : above?.id ?? null, styled = new Map();
    for (const raw of (it.rules ?? []).slice(0, 60)) for (const r of rules.get(selector(String(raw))) ?? []) for (let l = r.from; l <= r.to; l++) {
      const who = blame(r.file)[l - 1];
      if (who && who !== id && !styled.has(who)) styled.set(who, `${r.file}:${l}`);
    }
    found.push({ id, at, changed: last && last !== id ? last : null, guess, part: !at && Boolean(above), where: at ? `${at.file}:${at.line}` : above?.where, styled: [...styled].map(([who, where]) => ({ id: who, where })) });
  }
  return found.map(({ id, where, guess, part, changed, styled }) => ({ id, where, guess: guess(), part, changed, styled: styled.filter((s) => s.id !== changed) }));
}

// ---------- the eyes: a script that runs inside the page and reports what is on it ----------

const LOOK = `let els = [], was = "";
const rules = [];
const learn = () => { rules.length = 0; const walk = (l) => { for (const r of l) { if (r.selectorText) rules.push(r.selectorText); if (r.cssRules?.length) walk(r.cssRules); } }; for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) try { walk(s.cssRules); } catch {} };
const matches = (e, s) => { try { return e.matches(s.replace(/::?(before|after|hover|focus(-visible|-within)?|active|placeholder|marker|selection|first-letter|first-line|visited|disabled|checked)\\b/g, "") || "*"); } catch { return false; } };
const source = (e) => {
  try {
    const f = e[Object.keys(e).find((k) => k.startsWith("__reactFiber$"))];
    if (f?._debugSource) return { file: f._debugSource.fileName, line: f._debugSource.lineNumber };
    const at = String(f?._debugStack?.stack ?? "").split("\\n").slice(1).find((l) => /\\.(jsx?|tsx?)\\b/.test(l) && !/node_modules|react-stack|jsx-(dev-)?runtime/.test(l));
    if (at) return { file: at.match(/(?:https?:\\/\\/[^/]+|webpack-internal:\\/\\/\\/(?:\\([^)]*\\)\\/)?\\.?)\\/([^?:]+)/)?.[1] };
    if (e.__svelte_meta) return { file: e.__svelte_meta.loc.file, line: e.__svelte_meta.loc.line };
    if (e.dataset.astroSourceFile) return { file: e.dataset.astroSourceFile, line: parseInt(e.dataset.astroSourceLoc) };
    if (e.__vueParentComponent) return { file: e.__vueParentComponent.type.__file };
  } catch {} return {};
};
const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
const ATTRS = ["href", "src", "alt", "placeholder", "name", "type", "for", "aria-label", "title", "role"];
function collect() {
  learn(); els = []; const items = [], index = new Map();
  const walk = (e, up) => {
    if (items.length >= 600 || /^(script|style|link|meta|title|head|template|noscript|br|vite-error-overlay|nextjs-portal)$/i.test(e.localName)) return;
    const r = e.getBoundingClientRect(), css = getComputedStyle(e);
    if (css.display === "none") return;
    let mine = up;
    if (r.width * r.height > 40 && css.visibility !== "hidden") {
      const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim()).sort((a, b) => b.length - a.length)[0] ?? "";
      mine = items.length; els.push(e);
      items.push({ up, tag: e.localName, id: e.id, cls: typeof e.className === "string" ? [...e.classList].slice(0, 30) : [...(e.classList ?? [])], text: text.slice(0, 120), attrs: ATTRS.map((a) => e.getAttribute(a)).filter((v) => v && v.length < 200), rules: [...new Set(rules.filter((s) => s !== "*" && matches(e, s)))], ...source(e) });
    }
    if (e.localName !== "svg") for (const c of e.shadowRoot?.children ?? e.children) walk(c, mine);
  };
  if (document.body) walk(document.body, -1);
  was = ""; say({ items, boxes: els.map(box) }); was = JSON.stringify(els.map(box));
}
`;
// The same once, for a picture. The page is at its top, so places in the window are places on the page.
export const lookOnce = `(() => { let seen = { items: [], boxes: [] }; const say = (m) => { seen = m; }; ${LOOK} collect(); return JSON.stringify(seen); })()`;

export const eyes = (parentOrigin) => `(() => {
document.currentScript?.remove();
const TO = ${JSON.stringify(parentOrigin)}, say = (m) => (m.items?.length < 3 && performance.now() < (document.readyState === "complete" ? 700 : 1500) ? setTimeout(collect, 100) : parent.postMessage({ xray: 1, ...m }, TO)); // an app is empty until it has started
if (parent === window) return;
let late, over = -2, mouse;
${LOOK}const boxes = () => { const b = els.map(box), s = JSON.stringify(b); if (s !== was) { was = s; say({ boxes: b }); if (mouse) hover(which({ target: document.elementFromPoint(...mouse) })); } };
const soon = () => { clearTimeout(late); late = setTimeout(collect, 250); };
let frame; const move = () => { frame ??= requestAnimationFrame(() => { frame = null; boxes(); }); };
const which = (e) => { let t = e.composedPath?.()[0] ?? e.target; while (t && !els.includes(t)) t = t.parentElement ?? t.getRootNode?.().host; return els.indexOf(t); };
const hover = (i) => { if (i !== over) { over = i; say({ over: i }); } };
const start = () => {
  collect(); new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "id", "data-theme"] });
  addEventListener("scroll", move, { capture: true, passive: true }); addEventListener("resize", soon); addEventListener("load", soon); setInterval(boxes, 400);
  addEventListener("pointermove", (e) => { mouse = [e.clientX, e.clientY]; hover(which(e)); }, true); document.documentElement.addEventListener("pointerleave", () => { mouse = null; hover(-1); });
  for (const n of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "submit", "keydown"]) addEventListener(n, (e) => { if (n === "keydown" && /^(Tab|Page|Arrow|Home|End| )/.test(e.key)) return; e.preventDefault(); e.stopImmediatePropagation(); }, true);
  addEventListener("click", (e) => { e.preventDefault(); e.stopImmediatePropagation(); say({ pick: which(e) }); }, true);
};
document.readyState === "loading" ? addEventListener("DOMContentLoaded", start) : start();
})();`;

export const EYES = "/__undothat-eyes.js";
const TAG = `<script src="${EYES}"></script>`;
export const withEyes = (html) => { const s = html.toString("latin1"), m = s.match(/<head[^>]*>/i) ?? s.match(/<html[^>]*>/i) ?? s.match(/<!doctype[^>]*>/i), at = m ? m.index + m[0].length : 0; return Buffer.concat([html.subarray(0, at), Buffer.from(TAG), html.subarray(at)]); };

// A relay in front of the running copy of the app, which only adds the eyes to its pages.
export async function relay(target, parentOrigin) {
  const script = eyes(parentOrigin);
  let mine;
  const headers = (h, t) => { const out = { ...h, host: t.host }; for (const k of ["origin", "referer"]) if (out[k]?.startsWith(mine)) out[k] = t.origin + out[k].slice(mine.length); return out; }; // other websites keep their own name, so the app can still refuse them
  const server = http.createServer((q, a) => {
    if (`http://${q.headers.host}` !== mine) return a.writeHead(403).end("Not here.");
    if (q.url === EYES) return a.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" }).end(script);
    const t = target() && new URL(target());
    if (!t) return a.writeHead(502).end("The app is not running.");
    const page = q.method === "GET" && /text\/html/.test(q.headers.accept ?? ""), h = headers(q.headers, t);
    if (page) for (const k of ["accept-encoding", "if-none-match", "if-modified-since"]) delete h[k];
    const up = http.request({ hostname: t.hostname.replace(/^\[|\]$/g, ""), port: t.port, path: q.url, method: q.method, headers: h }, (r) => {
      const back = { ...r.headers };
      if (back.location?.startsWith(t.origin)) back.location = mine + back.location.slice(t.origin.length);
      if (!page || !/text\/html/.test(back["content-type"] ?? "") || back["content-encoding"]) { a.writeHead(r.statusCode, back); return r.pipe(a); }
      delete back["content-length"]; delete back.etag; delete back["transfer-encoding"];
      const parts = []; r.on("data", (d) => parts.push(d)); r.on("end", () => a.writeHead(r.statusCode, back).end(withEyes(Buffer.concat(parts))));
      r.on("error", () => a.destroy());
    });
    up.on("error", () => { a.headersSent ? a.destroy() : a.writeHead(502).end("The app did not answer."); });
    a.on("close", () => up.destroy()); q.pipe(up);
  });
  const open = new Set();
  server.on("connection", (s) => { open.add(s); s.on("close", () => open.delete(s)); });
  server.on("upgrade", (q, sock, head) => { // live reload
    const t = target() && new URL(target());
    if (!t || `http://${q.headers.host}` !== mine) return sock.destroy();
    const up = net.connect(Number(t.port), t.hostname.replace(/^\[|\]$/g, ""), () => { up.write(`${q.method} ${q.url} HTTP/1.1\r\n${Object.entries(headers(q.headers, t)).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`); up.write(head); up.pipe(sock).pipe(up); });
    const end = () => { up.destroy(); sock.destroy(); }; up.on("error", end); sock.on("error", end); up.on("close", end); sock.on("close", end);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  mine = `http://127.0.0.1:${server.address().port}`;
  return { url: mine, close: () => { server.close(); for (const s of open) s.destroy(); } };
}
