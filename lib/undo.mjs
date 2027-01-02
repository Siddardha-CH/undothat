import fs from "node:fs";
import { withFiles } from "./autopilot.mjs";
import { fail, pick, title } from "./core.mjs";



// Run a change to the project as one undoable step. If an agent is making it for the user, it belongs to that request.
export function step(store, ask, byAgent, work) {
  return store.locked(() => {
    const db = store.load();
    let mine = db.requests.findLast((x) => !x.after);
    const own = !byAgent || !mine;
    if (own) mine = { id: db.next, ask: ask(db).slice(0, 500), session: "you", at: Date.now() };
    const now = store.snapshot(own ? `${mine.id}-before` : "safety");
    return store.carefully(now, (token) => {
      const result = work(db, mine, now);
      if (own) { db.next++; mine.before = now; mine.after = store.snapshot(`${mine.id}-after`); db.requests.push(mine); }
      store.save({ ...db, done: token });
      return result;
    });
  });
}

const look = (files) => files.length ? `\nLOOK HERE: newer work changed other words on the same lines, so they were merged word by word:\n  ${files.join("\n  ")}` : "";
const names = (changes) => changes.length ? `\n  ${changes.map((c) => c.file).join("\n  ")}` : " none";

// "only" takes back a request's changes to some files and keeps the rest of it.
export function undo(store, id, byAgent, only) {
  return step(store, (db) => `undo #${id}${only ? ` in ${only.join(", ")}` : ""}: ${pick(db, id).ask}`, byAgent, (db, mine, now) => {
    const r = pick(db, id), find = (n) => db.requests.find((x) => x.id === n);
    if (r.undoneBy) fail(`#${r.id} is already undone. To bring it back: redo ${r.id}`);
    const touched = store.changes(r.before, r.after).map((c) => c.file), wrong = only?.find((f) => !touched.includes(f));
    if (wrong) fail(`${title(r)} didn't change ${wrong}. It changed:\n  ${touched.join("\n  ")}`);
    const { tree, stuck, mixed } = store.merge(r.after, now, only ? store.commit(withFiles(store, r.after, r.before, only), "part") : r.before);
    const done = store.changes(now, tree).filter((c) => !stuck.includes(c.file));
    if (stuck.length && !byAgent)
      fail(`newer work overlaps ${title(r)} in:\n  ${stuck.join("\n  ")}\nNothing was changed. Ask your agent to undo it, or have one do it in a copy for you to look at: untangle ${r.id}`);

    store.write(tree, done);
    if (!only) {
      (mine.undoes ??= []).push(r.id);
      r.undoneBy = mine.id;
      // Remember exactly what this took back, so redo gives back that and no more.
      delete r.undo;
      if (!stuck.length) {
        r.undo = { from: now, to: store.commit(tree, "undone") };
        for (const k in r.undo) store.git(["update-ref", `refs/undothat/${r.id}-${k}`, r.undo[k]]);
      }
    }
    if (!only) for (const x of (r.undoes ?? []).map(find)) if (x?.undoneBy === r.id) delete x.undoneBy;
    if (!only) for (const { id: n, by } of r.revives ?? []) { const x = find(n); if (x && !x.undoneBy) x.undoneBy = by; }

    if (!stuck.length) return `Undid ${only ? `the changes to ${only.join(", ")} from ` : ""}${title(r)}. Everything ${only ? "else" : "after it"} is kept.\nFiles restored:${names(done)}${look(mixed)}\nChanged your mind? ${only ? `Undo #${mine.id}.` : `redo ${r.id}`}`;
    const patch = store.git(["diff", "--no-ext-diff", "--no-color", r.before, r.after, "--", ...stuck]).stdout;
    return `Partly undid ${title(r)}.\nFiles restored:${names(done)}${look(mixed)}\nNOT FINISHED. Newer work overlaps in these files, which were left as they are:\n  ${stuck.join("\n  ")}\n` +
      `Edit them by hand: remove what the diff below added, put back what it removed, and keep all newer work.\n\n${patch}`;
  });
}

// What an undo would do, without doing it.
export function preview(store, id, only) {
  return store.locked(() => {
    const db = store.load(), r = pick(db, id), now = store.snapshot("preview");
    if (r.undoneBy) fail(`#${r.id} is already undone. To bring it back: redo ${r.id}`);
    const touched = store.changes(r.before, r.after).map((c) => c.file), wrong = only?.find((f) => !touched.includes(f));
    if (wrong) fail(`${title(r)} didn't change ${wrong}. It changed:\n  ${touched.join("\n  ")}`);
    const { tree, stuck, mixed } = store.merge(r.after, now, only ? store.commit(withFiles(store, r.after, r.before, only), "part") : r.before), clean = store.changes(now, tree).filter((c) => !stuck.includes(c.file));
    if (stuck.length) return `${title(r)} can't be undone by itself. Newer work is built on it in:\n  ${stuck.join("\n  ")}\nYour agent can take it apart, or have one do it in a copy for you to look at: untangle ${r.id}\nNothing was changed.`;
    if (!clean.length) return `Undoing ${title(r)} would change nothing: none of it is left in your project.`;
    return `This is what undoing ${title(r)} would do. Nothing was changed yet.\n\n${store.git(["diff", "--no-ext-diff", "--no-color", "--stat", "--patch", now, tree]).stdout.trimEnd()}${look(mixed)}\n\nTo do it: undo ${r.id}${only ? ` --only ${only.map((f) => (/^[\w./-]+$/.test(f) ? f : JSON.stringify(f))).join(" ")}` : ""}`;
  });
}

// Bring back a request that was undone, whatever happened since.
export function redo(store, id, byAgent) {
  return step(store, (db) => `redo #${id}: ${pick(db, id).ask}`, byAgent, (db, mine, now) => {
    const r = pick(db, id);
    if (!r.undoneBy) fail(`#${r.id} isn't undone, so there is nothing to bring back.`);
    const { tree, stuck, mixed } = r.undo ? store.merge(r.undo.to, now, r.undo.from) : store.merge(r.before, now, r.after);
    const done = store.changes(now, tree).filter((c) => !stuck.includes(c.file));
    if (stuck.length && !byAgent) fail(`newer work overlaps ${title(r)} in:\n  ${stuck.join("\n  ")}\nNothing was changed. Ask your agent to bring it back: it can untangle the overlap.`);
    store.write(tree, done);
    if (r.undoneBy === mine.id) mine.undoes = mine.undoes.filter((n) => n !== r.id);
    else (mine.revives ??= []).push({ id: r.id, by: r.undoneBy });
    delete r.undoneBy;
    if (!stuck.length) return `Brought back ${title(r)}. Everything else is kept.\nFiles changed:${names(done)}${look(mixed)}`;
    const patch = store.git(["diff", "--no-ext-diff", "--no-color", r.before, r.after, "--", ...stuck]).stdout;
    return `Partly brought back ${title(r)}.\nFiles changed:${names(done)}\nNOT FINISHED. Newer work overlaps in these files, which were left as they are:\n  ${stuck.join("\n  ")}\nEdit them by hand: add what the diff below adds, take out what it removes, and keep all newer work.\n\n${patch}`;
  });
}

// Take the whole project back to one moment.
export function goBack(store, id, { before, byAgent }) {
  return step(store, (db) => `go back to ${before ? "before" : "after"} #${id}: ${pick(db, id).ask}`, byAgent, (db, mine, now) => {
    const r = pick(db, id), target = before ? r.before : r.after, last = before ? r.id - 1 : r.id;
    const done = store.changes(now, target);
    if (!done.length) fail(`your project is already as it was right ${before ? "before" : "after"} ${title(r)}.`);
    store.write(target, done);
    const gone = db.requests.filter((x) => x.id > last && x.after && !x.undoneBy && x !== mine);
    // Requests that were undone later are alive again at that moment.
    const back = db.requests.filter((x) => x.id <= last && x.undoneBy > last);
    mine.revives = [...(mine.revives ?? []), ...back.map((x) => ({ id: x.id, by: x.undoneBy }))];
    for (const x of back) delete x.undoneBy;
    mine.undoes = [...(mine.undoes ?? []), ...gone.map((x) => x.id)];
    for (const x of gone) { x.undoneBy = mine.id; delete x.undo; }
    return `Your project is as it was right ${before ? "before" : "after"} ${title(r)}.\nFiles changed:${names(done)}\nEverything later, including your own edits, is saved. To return, undo #${mine.id}.`;
  });
}

export function list(store, all) {
  const { requests } = fs.existsSync(store.file) ? store.load() : { requests: [] };
  const rows = requests.filter((r) => r.after).map((r) => ({ r, files: store.touched(r).map((file) => ({ file })) })).filter((x) => x.files.length);
  if (!rows.length) return "Nothing recorded yet. Ask your agent to change something first.";
  return (all ? rows : rows.slice(-30)).map(({ r, files }) => {
    const t = new Date(r.at), when = `${t.toDateString().slice(4, 10)} ${t.toTimeString().slice(0, 5)}`;
    const names = files.slice(0, 4).map((f) => f.file).join(", ") + (files.length > 4 ? ` +${files.length - 4} more` : "");
    const notes = [r.undoneBy && `undone by #${r.undoneBy}`, r.shared && "another agent was working at the same time"].filter(Boolean);
    return `#${r.id}  ${when}  ${r.ask.replace(/\s+/g, " ").slice(0, 90)}\n     ${names}${notes.length ? `  [${notes.join("; ")}]` : ""}`;
  }).join("\n");
}

export function show(store, id) {
  const r = pick(store.load(), id);
  return `${title(r)}\n\n${store.git(["diff", "--no-ext-diff", "--no-color", r.before, r.after]).stdout}`;
}
