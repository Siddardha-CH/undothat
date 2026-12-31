// X-ray: from a part of the page to the request that made it.
import { sweep } from "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../lib/core.mjs";
import { serve } from "../lib/live.mjs";
import { begin, end } from "../lib/record.mjs";
import { redo, undo } from "../lib/undo.mjs";
import { EYES, relay, xray } from "../lib/xray.mjs";

function project(files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-xray-")));
  test.after(() => sweep(root));
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), s); };
  for (const f in files) put(f, files[f]);
  const store = new Store(root), ask = (prompt, work) => { begin(store, "s", prompt); for (const f in work) work[f] === null ? fs.rmSync(path.join(root, f)) : put(f, work[f]); end(store, "s"); };
  const see = (...items) => xray(store, store.load().requests.findLast((r) => r.after).after, items.map((i) => ({ up: -1, cls: [], attrs: [], rules: [], text: "", ...i })));
  return { root, put, store, ask, see };
}

test("finds who made a part, who changed it, and who styled it", () => {
  const p = project({ "index.html": "<body>\n</body>\n" });
  p.ask("start", { "index.html": "<body>\n<h1>Fresh bread</h1>\n<button>Order</button>\n</body>\n", "style.css": "h1 { color: red }\n" });
  p.ask("footer", { "index.html": "<body>\n<h1>Fresh bread</h1>\n<button>Order</button>\n<footer class=\"end\">12 High Street</footer>\n</body>\n" });
  p.ask("classes", { "index.html": "<body>\n<h1 class=\"big\">Fresh bread</h1>\n<button>Buy now</button>\n<footer class=\"end\">12 High Street</footer>\n</body>\n", "style.css": "h1 { color: red }\n.big, .huge {\n  font-size: 90px;\n}\n" });
  const [h1, button, footer, inner, ghost] = p.see({ tag: "h1", cls: ["big"], text: "Fresh bread", rules: ["h1", ".big,  .huge"] }, { tag: "button", text: "Buy now" }, { tag: "footer", cls: ["end"], text: "12 High Street" }, { tag: "span", up: 2, text: "nowhere" }, { tag: "video" });
  assert.deepEqual([h1.id, h1.changed, h1.where], [1, 3, "index.html:2"]);
  assert.deepEqual([button.id, button.changed], [1, 3], "a renamed button is the same button");
  assert.deepEqual([footer.id, footer.changed, footer.guess], [2, null, false]);
  assert.deepEqual([inner.id, inner.part], [2, true], "a part it can't find belongs to what it is in");
  assert.equal(ghost.id, null, "it says so when it doesn't know");
  assert.deepEqual(p.see({ tag: "footer", cls: ["end"], rules: [".big, .huge"] })[0].styled, [{ id: 3, where: "style.css:2" }]);
});

test("follows parts that move, also to another file", () => {
  const card = '  <p className="price" role="note">\n    Seven pounds a loaf\n  </p>\n';
  const p = project({ "App.jsx": "export default () => <main>\n</main>\n" });
  p.ask("price", { "App.jsx": `export default () => <main>\n${card}</main>\n` });
  p.ask("title", { "App.jsx": `export default () => <main>\n  <h2>Today only</h2>\n${card}</main>\n` });
  p.ask("own component", { "App.jsx": 'import Price from "./Price.jsx";\nexport default () => <main>\n  <h2>Today only</h2>\n  <Price />\n</main>\n', "Price.jsx": `export default () => <section>\n${card}</section>\n` });
  const [price, title] = p.see({ tag: "p", cls: ["price"], text: "Seven pounds a loaf" }, { tag: "h2", text: "Today only" });
  assert.deepEqual([price.id, price.where, title.id], [1, "Price.jsx:2", 2]);
});

test("cards that look alike are told apart by their order, and loops by their one line", () => {
  const li = '<li class="card"><img></li>\n', p = project({ "index.html": "" });
  p.ask("two", { "index.html": `<ul>\n${li}${li}</ul>\n` });
  p.ask("a third", { "index.html": `<ul>\n${li}${li}<li class="card"><img></li><!-- -->\n</ul>\n` });
  const c = { tag: "li", cls: ["card"] };
  assert.deepEqual(p.see(c, c, c).map((x) => [x.id, x.guess]), [[1, false], [1, false], [2, false]]);
});

test("every card made by one loop has the same maker, even with a look-alike further down", () => {
  const loop = '<main>\n  {items.map((x) => (\n    <div className="card">\n      <h3 className="t">{x.name}</h3>\n    </div>\n  ))}\n', p = project({ "a.jsx": "" });
  p.ask("cards", { "a.jsx": `${loop}</main>\n` });
  p.ask("hours", { "a.jsx": `${loop}  <aside>\n    <h3 className="t">{hours}</h3>\n  </aside>\n</main>\n` });
  const card = { tag: "div", cls: ["card"] }, title = (up) => ({ tag: "h3", cls: ["t"], up });
  assert.deepEqual(p.see(card, title(0), card, title(2), card, title(4), { tag: "aside" }, title(6)).map((x) => x.id), [1, 1, 1, 1, 1, 1, 2, 2]);
});

test("undo and redo don't take the credit", () => {
  const a = "<body>\n</body>\n", p = project({ "index.html": a });
  p.ask("hours", { "index.html": "<body>\n<table class=\"h\"><tr><td>Open</td></tr></table>\n</body>\n" });
  p.ask("other", { "x.css": "a { color: red }\n" });
  undo(p.store, "1"); redo(p.store, "1");
  assert.deepEqual(p.see({ tag: "table", cls: ["h"] }).map((x) => x.id), [1]);
  p.ask("a second one", { "index.html": "<body>\n<table class=\"h\"><tr><td>Open</td></tr></table>\n<table class=\"h\"><tr><td>Open</td></tr></table>\n</body>\n" });
  assert.deepEqual(p.see({ tag: "table", cls: ["h"] }, { tag: "table", cls: ["h"] }).map((x) => x.id), [1, 5], "a copy is new, not something that came back");
  p.ask("drop it", { "index.html": a }); undo(p.store, String(p.store.load().requests.at(-1).id));
  assert.deepEqual(p.see({ tag: "table", cls: ["h"] }).map((x) => x.id), [1]);
});

test("knows classes that build tools rename", () => {
  const p = project({ "a.jsx": "" });
  p.ask("one", { "a.jsx": "export default () => <div className={s.dial} />\n" });
  p.ask("two", { "a.module.css": ".dial { width: 9px }\n" });
  for (const cls of ["_dial_1x2y3_4", "App_dial__k3Jd9"]) { const [d] = p.see({ tag: "div", cls: [cls], rules: [`.${cls}`] }); assert.deepEqual([d.id, d.styled[0]?.id], [1, 2], cls); }
});

test("strange pages and strange files don't break it", () => {
  const p = project({ "ünï côdé.html": "<p>héllo wörld</p>\n", "bad.html": "<<<div <p class='x\n<style>{}{}}} a{", "empty.html": "", "node_modules/x/i.html": "<p>secret dependency</p>" });
  p.ask("x", { "b.html": "<p>new words</p>\n" });
  const r = p.see({ tag: "p", text: "héllo wörld" }, { tag: "p", text: "secret dependency" }, { tag: "__proto__", cls: ["constructor", "(((", "\u0000"], text: "$&`", rules: ["((", "a[b='"], file: "../../etc/passwd", line: "x" }, { tag: 5, cls: [7, null], attrs: [{}], text: 9 });
  assert.equal(r[0].id, 0); assert.equal(r[0].where, "ünï côdé.html:1"); assert.equal(r.length, 4);
  assert.notEqual(r[1].where?.startsWith("node_modules"), true);
});

test("the live page can ask, and only with the key", async () => {
  const p = project({ "index.html": "" });
  p.ask("hello", { "index.html": "<!doctype html><head></head><h1>Hello</h1>\n" });
  const s = await serve(p.store), [at, key] = s.url.split("#"), post = (body, headers) => fetch(`${at}api/xray`, { method: "POST", headers, body: JSON.stringify(body) });
  test.after(s.close);
  const good = { "x-undothat": key }, items = [{ up: -1, tag: "h1", text: "Hello" }];
  assert.equal((await (await post({ id: 1, items }, good)).json())[0].id, 1);
  assert.equal((await post({ id: 1, items }, {})).status, 403);
  for (const bad of [{ id: "1; rm", items }, { id: 99, items }, { id: 1, items: "x" }, {}]) assert.equal((await post(bad, good)).status, 404);
  const { views } = await (await fetch(`${at}api/state`, { headers: good })).json(), page = async (q) => (await fetch(`${views}a1/index.html${q}`)).text();
  assert.match(await page("?xray"), /<head><script src="\/__undothat-eyes\.js">/); assert.doesNotMatch(await page(""), /undothat/);
  const script = await (await fetch(new URL(EYES, views))).text();
  assert.ok(script.includes(JSON.stringify(new URL(at).origin)), "the eyes only report to our own page"); assert.ok(!script.includes(key));
});

// ---------- the relay in front of a running app ----------

const listen = (s) => new Promise((done) => s.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${s.address().port}`)));
const ask = (url, headers = {}, method = "GET", body) => new Promise((done, no) => { const u = new URL(url); http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (r) => { let t = ""; r.on("data", (d) => { t += d; }); r.on("end", () => done({ status: r.statusCode, headers: r.headers, text: t })); }).on("error", no).end(body); });

test("the relay only adds the eyes to pages, and passes on everything else as it is", async () => {
  const got = [];
  const app = http.createServer((q, a) => {
    got.push(q.headers);
    if (q.url === "/data") return a.writeHead(200, { "content-type": "application/json", "set-cookie": ["a=1", "b=2"] }).end('{"html":"<head>"}');
    if (q.url === "/away") return a.writeHead(302, { location: `${origin}/there?x=1` }).end();
    if (q.url === "/echo") return q.pipe(a);
    a.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength("<!doctype html><head lang=é><p>ünï") }).end("<!doctype html><head lang=é><p>ünï");
  });
  app.on("upgrade", (q, sock) => { sock.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nx-origin: ${q.headers.origin}\r\n\r\n`); sock.pipe(sock); });
  const origin = await listen(app), r = await relay(() => origin, "http://127.0.0.1:1");
  test.after(() => { r.close(); app.closeAllConnections(); app.close(); });
  const page = await ask(`${r.url}/`, { accept: "text/html,*/*", "accept-encoding": "gzip" });
  assert.equal(page.text, `<!doctype html><head lang=é><script src="${EYES}"></script><p>ünï`); assert.equal(got.at(-1).host, new URL(origin).host); assert.equal(got.at(-1)["accept-encoding"], undefined);
  const data = await ask(`${r.url}/data`, { accept: "*/*" }); assert.equal(data.text, '{"html":"<head>"}'); assert.deepEqual(data.headers["set-cookie"], ["a=1", "b=2"]);
  assert.equal((await ask(`${r.url}/away`)).headers.location, `${r.url}/there?x=1`);
  assert.equal((await ask(`${r.url}/echo`, {}, "POST", "x".repeat(2e5))).text.length, 2e5);
  // Other websites must not be able to use the relay to get past the app's own checks.
  assert.equal((await ask(`${r.url}/`, { host: "evil.example" })).status, 403);
  await ask(`${r.url}/`, { origin: "http://evil.example" }); assert.equal(got.at(-1).origin, "http://evil.example");
  await ask(`${r.url}/`, { origin: r.url, referer: `${r.url}/page` }); assert.equal(got.at(-1).origin, origin); assert.equal(got.at(-1).referer, `${origin}/page`);
  // Live reload.
  const u = new URL(r.url), said = await new Promise((done) => { let t = ""; const s = net.connect(u.port, u.hostname, () => s.write(`GET /ws HTTP/1.1\r\nHost: ${u.host}\r\nOrigin: ${r.url}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)); s.on("data", (d) => { t += d; if (t.includes("\r\n\r\n") && !t.includes("ping")) s.write("ping"); if (t.includes("ping")) { s.destroy(); done(t); } }); });
  assert.match(said, /101 Switching/); assert.ok(said.includes(`x-origin: ${origin}`));
});

test("the relay survives an app that isn't there", async () => {
  const r = await relay(() => "http://127.0.0.1:9", "http://127.0.0.1:1"), none = await relay(() => null, "http://127.0.0.1:1");
  test.after(() => { r.close(); none.close(); });
  assert.equal((await ask(`${r.url}/`)).status, 502); assert.equal((await ask(`${none.url}/`)).status, 502); assert.equal((await ask(`${r.url}/`)).status, 502);
});

test("finds styles in every shape, and stays quick on a page with thousands of lines", () => {
  const css = "/* a { } */\n@import 'x';\n.a, .b { color: red }\n@media (min-width: 9px) {\n  .a { color: blue; }\n  @supports (x: y) { .c { d: e } }\n}\n.d{e:f}.g{h:i}\n", page = `<style>\n.s { color: red }\n</style>\n${Array.from({ length: 4000 }, (_, i) => `<div class="r${i}"><p>Row ${i}</p></div>`).join("\n")}\n<style>.t { x: y }</style>`;
  const p = project({ "a.css": "" });
  p.ask("one", { "a.css": css, "index.html": page });
  const t = Date.now(), look = (...rules) => p.see({ tag: "video", rules })[0].styled.map((s) => s.where);
  for (const [rule, where] of [[".a, .b", "a.css:3"], [".a", "a.css:5"], [".c", "a.css:6"], [".d", "a.css:8"], [".g", "a.css:8"], [".s", "index.html:2"], [".t", "index.html:4004"]]) assert.deepEqual(look(rule), [where], rule);
  assert.deepEqual(look("a"), []); assert.ok(Date.now() - t < 5000, `it took ${Date.now() - t} ms`);
});
