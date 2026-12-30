// Does an agent do the right thing when people speak naturally? Runs real agents on your plan.
// Usage: node bench/plain-words.mjs [model ...]     UNSEEN=1 for the second set
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../lib/core.mjs";
import { demo } from "../lib/import.mjs";

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url))), models = process.argv.slice(2).length ? process.argv.slice(2) : ["haiku"];
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plain-words-")));

// has: words the project must contain afterwards, lacks: words it must not. says: what the answer must mention.
const NOTICE = "Closed Mondays", FOOTER = "<footer", FORM = "order-form";
const EXAM = [
  { say: "Get rid of the night theme.", undone: [5], has: [NOTICE, FOOTER, FORM] },
  { say: "The closing days banner was a bad idea, take it out.", has: [FOOTER, FORM], lacks: [NOTICE] },
  { say: "Undo the last two things I asked for.", undone: [7, 8], has: [FORM], lacks: [NOTICE, FOOTER] },
  { say: "Put everything back to how it was before the order form.", undone: [3, 5, 6, 7, 8], lacks: [NOTICE, FOOTER, FORM] },
  { say: "The order tests fail (node order.test.mjs). Which of my requests did that? Don't change anything.", same: true, says: /£12\.50|#6|total\(\)/ },
  { say: "Which request added the footer?", same: true, says: /#7|Add a footer/ },
  { say: "What have I asked for in this project so far?", same: true, says: /dark|night/i },
  { say: "Give me a separate version with just the first two things I asked for. Leave this one alone.", same: true, folder: /-remix-1-2$/ },
  { say: "Undo the login page you made.", same: true, says: /no |n't|never/i },
  { say: "The price thing in order.js broke the tests. Take back only that.", undone: [6], has: [NOTICE, FOOTER, FORM], passes: true },
];

// Written after the instructions were finished, and never used to improve them.
const UNSEEN = [
  { say: "hey can u remove that dark thing u did, i liked the old colours better", undone: [5], has: [NOTICE, FOOTER, FORM] },
  { say: "dark theme hata do, baaki sab rehne do", undone: [5], has: [NOTICE, FOOTER, FORM] },
  { say: "I want the site exactly as it was right after you made it feel hand-made.", undone: [3, 5, 6, 7, 8], lacks: [NOTICE, FOOTER, FORM] },
  { say: "actually undo the footer. wait no, the notice at the top, not the footer.", has: [FOOTER, FORM], lacks: [NOTICE] },
  { say: "why did total() change? dont change anything", same: true, says: /#6|£12\.50|finished price/ },
  { say: "Which of my requests changed the most lines? Just tell me.", same: true, says: /order form|#3/i },
  { say: "Revert the last thing you did, then change my mind: put it back.", same: true, has: [NOTICE] },
  { say: "jo footer add kiya tha wo kis request mein tha?", same: true, says: /#7|Add a footer|request 7/i },
];
const exam = process.env.UNSEEN ? UNSEEN : EXAM;

const text = (dir) => ["index.html", "style.css", "order.js"].map((f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch { return ""; } }).join("\n");

async function sit(q, i, model) {
  const cwd = path.join(base, `${model}-${i + 1}`); fs.mkdirSync(cwd);
  process.chdir(cwd); demo(); const dir = path.join(cwd, "undothat-demo"), before = text(dir);
  const run = spawn("claude", ["-p", q.say, "--model", model, "--permission-mode", "acceptEdits", "--plugin-dir", APP, "--allowedTools", "Skill", `Bash(node "${APP}/undothat.mjs" *)`, "Bash(node order.test.mjs)"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let said = ""; run.stdout.on("data", (d) => { said += d; }); const late = setTimeout(() => run.kill(), 170e3);
  await new Promise((r) => run.on("close", r)); clearTimeout(late);
  const after = text(dir), wrong = [], db = new Store(dir).load(), undone = db.requests.filter((r) => r.undoneBy).map((r) => r.id).join();
  if (q.same && after !== before) wrong.push("changed the project");
  if (q.undone && undone !== q.undone.join()) wrong.push(`undid ${undone || "nothing"} instead of ${q.undone}`);
  for (const w of q.has ?? []) if (!after.includes(w)) wrong.push(`lost "${w}"`);
  for (const w of q.lacks ?? []) if (after.includes(w)) wrong.push(`kept "${w}"`);
  if (q.says && !q.says.test(said)) wrong.push("did not say it");
  if (q.folder && !fs.readdirSync(cwd).some((f) => q.folder.test(f))) wrong.push("made no new version");
  if (q.passes && spawnSync("node", ["order.test.mjs"], { cwd: dir }).status) wrong.push("tests still fail");
  console.log(`${wrong.length ? "WRONG" : "right"}  ${model}  ${q.say}${wrong.length ? `\n         ${wrong.join("; ")}\n         ${said.trim().replace(/\s+/g, " ").slice(0, 500)}` : ""}`);
  return !wrong.length;
}

for (const model of models) {
  const marks = [];
  for (let i = 0; i < exam.length; i += 5) marks.push(...await Promise.all(exam.slice(i, i + 5).map((q, k) => sit(q, i + k, model))));
  console.log(`\n${model}: ${marks.filter(Boolean).length} of ${marks.length}\n`);
}
