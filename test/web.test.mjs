// The demo on the website is built from the live page. This fails when one was changed without the other.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("the website's demo is made from the live page as it is now", () => {
  const live = read("story.html"), web = read("docs/try.html"), own = live.slice(live.indexOf('<script type="module">'));
  assert.ok(web.endsWith(own), "run: node bench/build-try.mjs");
  const baked = JSON.parse(web.match(/<script type="application\/json" id="baked">(.*?)<\/script>/s)[1]);
  assert.equal(Object.keys(baked.mixes).length, 2 ** baked.ids.length); assert.equal(baked.pages.length, baked.who.length);
  for (const k in baked.mixes) {
    const m = baked.mixes[k], off = k.split(".");
    if (m.page === undefined) assert.ok(baked.ids.includes(m.by) && m.files.length, k); else assert.equal(typeof baked.pages[m.page], "string", k);
    if (m.ok !== undefined && m.ok !== null) assert.equal(m.ok, off.includes("6"), `request 6 is the one that broke the test: ${k}`);
  }
  assert.doesNotMatch(web, /\/tmp\/|\/home\/|\/root\//, "no paths of the computer that built it");
});
