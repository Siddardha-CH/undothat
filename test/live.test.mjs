import "./home.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Store } from "../lib/core.mjs";
import { findChrome } from "../lib/camera.mjs";
import { serve } from "../lib/live.mjs";
import { begin, end } from "../lib/record.mjs";

const CLI = fileURLToPath(new URL("../undothat.mjs", import.meta.url));

async function site() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-live-")));
  const put = (f, s) => fs.writeFileSync(path.join(root, f), s);
  const store = new Store(root), ask = (prompt, work) => { begin(store, "s", prompt); work(); end(store, "s"); };
  put("index.html", '<link rel="stylesheet" href="/style.css"><h1>One</h1>');
  put("style.css", "h1 { color: red }");
  ask("two", () => put("index.html", '<link rel="stylesheet" href="/style.css"><h1>Two</h1>'));
  ask("blue", () => put("style.css", "h1 { color: blue }"));
  const s = await serve(store), [at, key] = s.url.split("#"), headers = { "x-undothat": key };
  test.after(() => { s.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const state = async () => (await fetch(`${at}api/state`, { headers })).json();
  const post = (action, ...args) => fetch(`${at}api/run`, { method: "POST", headers, body: JSON.stringify({ action, args }) });
  return { root, at, headers, state, post, views: (await state()).views, read: (f) => fs.readFileSync(path.join(root, f), "utf8") };
}
const code = (url, headers) => new Promise((done) => { const u = new URL(url); http.get({ host: u.hostname, port: u.port, path: u.pathname, headers }, (r) => { r.resume(); done(r.statusCode); }); });

test("shows the page at every moment, and without one request", async () => {
  const s = await site(), page = async (k, f = "index.html", headers) => (await fetch(`${s.views}${k}/${f}`, { headers })).text();
  assert.match(await page("b1"), /One/); assert.match(await page("a1"), /Two/); assert.match(await page("a2", ""), /Two/);
  assert.match(await page("a1", "style.css"), /red/); assert.match(await page("a2", "style.css"), /blue/); assert.match(await page("x2", "style.css"), /red/); assert.match(await page("x1"), /One/);
  const alone = async (id) => (await fetch(`${s.at}api/alone/${id}`, { headers: s.headers })).text();
  assert.deepEqual([await alone(1), await alone(2), await alone(9)], ["true", "true", "false"]);
  const origin = new URL(s.views).origin;
  assert.match(await (await fetch(`${origin}/style.css`, { headers: { referer: `${s.views}a1/index.html` } })).text(), /red/, "/style.css comes from the same moment");
});

test("the buttons work", async () => {
  const s = await site(), before = await s.state();
  assert.deepEqual(before.pages, ["index.html"]); assert.equal(before.steps.length, 2);
  const r = await (await s.post("undo", 1)).json();
  assert.ok(r.ok, r.text); assert.match(s.read("index.html"), /One/); assert.match(s.read("style.css"), /blue/);
  const now = await s.state();
  assert.notEqual(now.version, before.version); assert.equal(now.steps[0].undoneBy, 3);
  assert.equal((await (await s.post("undo", 1)).json()).ok, false);
});

test("other websites and odd requests are turned away", async () => {
  const s = await site();
  assert.equal(await code(`${s.at}api/state`, {}), 403);
  assert.equal(await code(`${s.at}api/state`, { ...s.headers, host: "evil.example" }), 403, "a trick domain name");
  assert.equal(await code(`${s.views}a1/index.html`, { host: "evil.example" }), 403);
  for (const [action, ...args] of [["uninstall"], ["undo", "--agent"], ["undo", "1; touch x"], ["constructor", "x"], ["__proto__"], ["remix"]]) assert.equal((await s.post(action, ...args)).status, 400, action);
  assert.equal(await code(`${new URL(s.views).origin}/guess/a1/index.html`, {}), 404);
  for (const f of ["../../../etc/passwd", "%2e%2e/%2e%2e/x", ".undothat/requests.json"]) assert.equal(await code(`${s.views}a1/${f}`, {}), 404, f);
});

test("live --background starts once and can be found again", async () => {
  const s = await site(), run = () => new Promise((done) => { const c = spawn("node", [CLI, "live", "--background", "--no-open"], { cwd: s.root }); let o = ""; c.stdout.on("data", (d) => { o += d; }); c.on("close", () => done(o)); });
  const first = await run(), pid = JSON.parse(s.read(".undothat/live.json")).pid;
  try { assert.match(first, /http:\/\/127\.0\.0\.1:\d+\/#/); assert.equal(await run(), first); } finally {
    process.kill(pid);
    // Its folder stays in use until it has really ended, which on Windows takes a moment.
    for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { break; } await new Promise((r) => setTimeout(r, 50)); }
  }
});

test("the page's own code is valid", () => {
  const code = fs.readFileSync(new URL("../story.html", import.meta.url), "utf8").match(/<script type="module">([\s\S]*)<\/script>/)[1];
  const r = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: code, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("runs the user's app at each moment, in a copy", { skip: process.platform === "win32" }, async () => {
  const s = await site(), root = s.root, server = (word) => `require("node:http").createServer((q, a) => a.end("${word} " + process.cwd())).listen(process.env.PORT)`;
  const store = new Store(root), ask = (prompt, work) => { begin(store, "s", prompt); work(); end(store, "s"); };
  ask("server", () => fs.writeFileSync(path.join(root, "server.cjs"), server("first")));
  ask("second", () => fs.writeFileSync(path.join(root, "server.cjs"), server("second")));
  const show = async (slot, key) => (await s.post("show", slot, key)).json(), read = async (url) => (await fetch(url)).text();
  assert.equal((await s.post("show", "a", "a3")).status, 400, "nothing runs before the user says how");
  try {
    await s.post("start", "node server.cjs"); assert.equal((await s.state()).start, "node server.cjs");
    const a = await show("a", "a3"); assert.ok(a.ok, a.text);
    const first = await read(a.url); assert.match(first, /^first/); assert.ok(!first.includes(root), "not in the project itself");
    assert.match(await read((await show("a", "a4")).url), /^second/);
    const [x, y] = await Promise.all([show("a", "a4"), show("b", "a3")]); assert.match(await read(x.url), /^second/); assert.match(await read(y.url), /^first/);
    await s.post("start", "echo oh no; exit 3"); assert.match((await show("a", "a4")).text, /did not start[\s\S]*oh no/);
    const dir = first.slice(6).trim(); await s.post("start", ""); assert.equal(fs.existsSync(dir), false, "the copy is gone"); await assert.rejects(read(a.url));
  } finally { await s.post("start", ""); }
});

test("switches: any mix of requests, without touching the project", async () => {
  const s = await site(), mix = async (...ids) => (await s.post("mix", ...ids)).json(), page = async (k, f = "index.html") => (await fetch(`${s.views}${k}/${f}`)).text(), mine = s.read("index.html");
  assert.deepEqual([await mix(1), await mix(2), await mix(1, 2), await mix()], Array(4).fill({ ok: true }));
  assert.match(await page("m1m2"), /One/); assert.match(await page("m1m2", "style.css"), /blue/); assert.match(await page("m2m2", "style.css"), /red/); assert.match(await page("m1.2m2"), /One/); assert.match(await page("m1.2m2", "style.css"), /red/);
  assert.match(await (await fetch(`${new URL(s.views).origin}/style.css`, { headers: { referer: `${s.views}m2m2/index.html` } })).text(), /red/);
  assert.equal(s.read("index.html"), mine); assert.equal((await s.state()).steps.length, 2);
  assert.deepEqual(await mix(9), { ok: false }); assert.equal((await s.post("mix", "1; rm")).status, 400); assert.equal((await fetch(`${s.views}m9m2/index.html`)).status, 404);
  const store = new Store(s.root); begin(store, "s", "green"); fs.writeFileSync(path.join(s.root, "style.css"), "h1 { color: green }"); end(store, "s");
  assert.deepEqual(await mix(2), { ok: false, by: 2, files: ["style.css"], along: 3 }); assert.deepEqual(await mix(2, 3), { ok: true });
});

test("makes a picture of who made what", { skip: !findChrome() }, async () => {
  const s = await site(), r = await fetch(`${s.at}api/picture?xray&id=2&at=index.html`, { method: "POST", headers: s.headers }), said = await r.text(); assert.equal(r.status, 200, said);
  const { png, boxes, up, who } = JSON.parse(said);
  assert.equal(Buffer.from(png, "base64").subarray(1, 4).toString(), "PNG");
  assert.equal(boxes.length, who.length); assert.equal(up.length, who.length);
  const h1 = who.find((w) => w.where === "index.html:1" && !w.part); assert.ok(h1); assert.ok(who.some((w) => w.styled.some((x) => x.id === 2)), "the blue is from request 2");
  assert.equal((await fetch(`${s.at}api/picture?xray&id=2&at=index.html`, { method: "POST" })).status, 403);
});

test("takes whole-page pictures with the user's Chrome", { skip: !findChrome() }, async () => {
  const s = await site(), shoot = (id) => fetch(`${s.at}api/picture?id=${id}&at=index.html`, { method: "POST", headers: s.headers });
  const [a, b] = await Promise.all([shoot(1), shoot(2)]), size = async (r) => { const png = Buffer.from(await r.arrayBuffer()); assert.equal(png.toString("latin1", 1, 4), "PNG"); return [png.readUInt32BE(16), png.readUInt32BE(20), png.length]; };
  assert.deepEqual((await size(a)).slice(0, 2), [1280, 640]); await size(b);
  assert.equal((await shoot("1;x")).status, 400);
});

test("the demo opens a real history, and can be played with", async () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undothat-demo-"))), run = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: path.join(cwd, "undothat-demo"), encoding: "utf8" });
  const c = spawn(process.execPath, [CLI, "demo", "--no-open"], { cwd });
  try {
    const out = await new Promise((done, no) => { let o = ""; c.stdout.on("data", (d) => { o += d; if (o.includes("Ctrl+C")) done(o); }); c.on("close", () => no(new Error(o))); });
    assert.match(out, /http:/); assert.match(run("list").stdout, /#8.*closed Mondays/);
    assert.match(run("culprit", "node order.test.mjs").stdout, /#6 "Make total[\s\S]*PROVEN/);
    assert.equal(run("undo", "5").status, 0);
  } finally { const gone = new Promise((r) => c.on("close", r)); c.kill(); await gone; fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
