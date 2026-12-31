import fs from "node:fs";
import path from "node:path";
import { findRoot, HOUR, Store, title, treeOf } from "./core.mjs";
import { patrol, pilot, savePilot, withFiles } from "./autopilot.mjs";
import { fixNote } from "./heal.mjs";

export function begin(store, session, ask) {
  store.locked(() => {
    const db = store.load(), now = Date.now();
    let open = db.requests.filter((r) => !r.after);
    if (open.some((r) => r.session === session && r.ask === ask && now - r.at < 5000)) return; // hook installed twice
    const id = db.next++;
    const before = store.snapshot(`${id}-before`);
    const over = open.filter((r) => r.session === session || now - r.at >= 6 * HOUR); // interrupted, or abandoned
    if (over.length) credit(store, db, before, over.length === 1 && open.length === 1 ? over[0].id : null);
    for (const r of over) close(store, r, before);
    open = open.filter((r) => !over.includes(r));
    if (!open.length) straighten(store, db);
    db.requests = db.requests.filter((r) => {
      const empty = r.after && !db.together && !store.touched(r).length;
      if (empty) store.forget(r);
      return !empty;
    });
    if (id % 25 === 0) store.tidy();
    if (open.length) {
      // Several agents in one folder: from here on, note who changes what.
      if (!db.together) db.together = { ids: [open[0].id], start: open[0].before, at: open[0].before, parts: [] };
      db.together.ids.push(id);
      credit(store, db, before, open.length === 1 ? open[0].id : null);
      for (const r of open) r.shared = true;
    }
    db.requests.push({ id, ask, session, at: now, before, ...(open.length && { shared: true }) });
    keep(store, db);
    store.save(db);
  });
}

export function end(store, session) {
  if (!fs.existsSync(store.file)) return;
  store.locked(() => {
    const db = store.load(), last = db.requests.at(-1);
    // Agents can stop, continue on their own and stop again, so the latest request may be extended.
    const r = db.requests.find((x) => !x.after && x.session === session) ?? (last?.session === session && !last.undoneBy && !last.shared ? last : null);
    if (!r) return;
    const now = store.snapshot(`${r.id}-after`);
    credit(store, db, now, r.id);
    close(store, r, now);
    if (!db.requests.some((x) => !x.after)) straighten(store, db);
    keep(store, db);
    store.save(db);
  });
}

function close(store, r, after) {
  r.after = after;
  store.git(["update-ref", `refs/undothat/${r.id}-after`, after]);
}

// ---------- several agents at once ----------

// Everything new since the last look belongs to this request, or to nobody we know.
function credit(store, db, now, id, only) {
  const t = db.together;
  if (!t) return;
  const next = only ? store.commit(withFiles(store, t.at, now, only), "together") : now;
  if (store.changes(t.at, next).length) t.parts.push({ id, from: t.at, to: next });
  t.at = next;
}

// Keep the noted moments from being cleaned up while the agents are still working.
function keep(store, db) {
  const ref = "refs/undothat/together";
  if (!db.together) { store.git(["update-ref", "-d", ref]); return; }
  const all = [db.together.start, db.together.at, ...db.together.parts.flatMap((p) => [p.from, p.to])];
  store.git(["update-ref", ref, store.git(["commit-tree", `${db.together.at}^{tree}`, ...[...new Set(all)].flatMap((c) => ["-p", c]), "-m", "together"]).stdout.trim()]);
}

// Called after every tool an agent uses. Does nothing unless several are at work.
export function noteTool(store, session, file) {
  if (!fs.existsSync(store.file) || !store.load().together) return;
  store.locked(() => {
    const db = store.load(), r = db.requests.find((x) => !x.after && x.session === session);
    if (!db.together || !r) return;
    const rel = file && path.relative(store.root, path.resolve(store.root, file)).split(path.sep).join("/");
    credit(store, db, store.snapshot("tool"), r.id, rel && !rel.startsWith("..") ? [rel] : undefined);
    keep(store, db);
    store.save(db);
  });
}

// When all of them are done, rewrite what happened as if they had worked one after the other.
function straighten(store, db) {
  const t = db.together;
  if (!t) return;
  delete db.together;
  const mine = db.requests.filter((r) => t.ids.includes(r.id)), group = mine.filter((r) => t.parts.some((p) => p.id === r.id)).sort((a, b) => a.id - b.id), plan = [];
  let at = t.start;
  for (const r of group) {
    const before = at;
    for (const p of t.parts.filter((x) => x.id === r.id)) {
      const { tree, stuck } = store.merge(p.from, at, p.to);
      if (stuck.length) return; // they worked on the same lines, so they really can't be told apart
      at = store.commit(tree, "straight");
    }
    plan.push([r, before, at]);
  }
  // Changes by nobody we know come last. Then the story has to end exactly where the project really is, or it isn't true.
  let last = at;
  for (const p of t.parts.filter((x) => !x.id)) {
    const { tree, stuck } = store.merge(p.from, last, p.to);
    if (stuck.length) return;
    last = store.commit(tree, "straight");
  }
  if (treeOf(store, last) !== treeOf(store, t.at)) return;
  for (const [r, before, after] of plan) {
    Object.assign(r, { before, after });
    delete r.shared;
    store.git(["update-ref", `refs/undothat/${r.id}-before`, before]);
    store.git(["update-ref", `refs/undothat/${r.id}-after`, after]);
  }
  for (const r of mine) if (!t.parts.some((p) => p.id === r.id)) { r.before = r.after; delete r.shared; } // changed nothing
}

// What a new chat should know: where the user left off.
export function recap(store) {
  if (!fs.existsSync(store.file)) return "";
  const recent = store.load().requests.filter((r) => r.after && r.session !== "git" && store.touched(r).length);
  if (!recent.length) return "";
  const last = recent.slice(-5), more = recent.length - last.length;
  const lines = last.map((r) => `- ${title(r)}${r.undoneBy ? " (undone)" : ""}, ${new Date(r.at).toDateString()}`);
  const broken = (pilot(store)?.checks ?? []).filter((c) => !c.ok).map((c) => `- Failing now: ${c.command}`);
  return `The user's latest requests in this project, from any chat (recorded by UndoThat)${more ? `. These are the last 5 of ${recent.length}: #${recent[0].id} was the first` : ""}:\n${[...lines, ...broken].join("\n")}\nFor ${more ? "the full list" : "details"}, for how the project got this way, or to undo one, use the undothat skill. This is background: don't bring it up unless it helps.`;
}

export function hook() {
  if (process.env.UNDOTHAT_OFF) return; // a healing agent working on a copy
  const e = JSON.parse(fs.readFileSync(0, "utf8"));
  const dir = e.workspace_roots?.[0] ?? process.env.CLAUDE_PROJECT_DIR ?? e.cwd ?? process.cwd();
  const store = new Store(findRoot(dir)), session = e.session_id ?? e.conversation_id ?? "agent";
  const event = e.hook_event_name, cursor = Boolean(e.workspace_roots);
  if (event === "afterFileEdit") return noteTool(store, session, e.file_path);
  if (event === "PostToolUse") return noteTool(store, session, /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.tool_name) ? e.tool_input?.file_path ?? e.tool_input?.notebook_path : undefined);
  if (/^(UserPromptSubmit|beforeSubmitPrompt)$/.test(event)) {
    begin(store, session, String(e.prompt ?? "").trim().slice(0, 500));
    if (cursor) return console.log('{"continue":true}'); // all that Cursor reads here
    const p = pilot(store), context = [], fix = fixNote(store);
    if (p?.tell) {
      context.push(`Note from UndoThat Autopilot about the previous request (the user has seen it):\n${p.news}\nIf the user asks to undo it, use the undothat skill with that request number. If they ask to fix it, fix the code, not the check. Otherwise just do what they ask.`);
      savePilot(store, { ...p, tell: false });
    }
    if (fix) context.push(`Note from UndoThat (the user sees it too):\n${fix}\nIf the user wants it, use the undothat skill: heal take.`);
    if (context.length) console.log(JSON.stringify({ ...(fix && { systemMessage: fix }), hookSpecificOutput: { hookEventName: event, additionalContext: context.join("\n\n") } }));
  } else if (event === "SessionStart") {
    const text = e.source === "resume" ? "" : recap(store);
    if (text) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
  } else if (/^(Stop|Interrupt|stop)$/.test(event)) {
    end(store, session);
    const news = event !== "Interrupt" && patrol(store, session); // an interrupt hook gets only 3 seconds
    if (news && !cursor) console.log(JSON.stringify({ systemMessage: news }));
  }
}
