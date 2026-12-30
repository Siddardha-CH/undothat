import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { savePilot } from "./autopilot.mjs";
import { APP, cleanEnv, fail, findRoot, Store } from "./core.mjs";

const MOST = 50;

// Bring in the project's git commits, so there is a past to look at from the first minute.
export function bringIn(store, most = MOST) {
  return store.locked(() => {
    const db = store.load();
    if (db.requests.length) fail("this project already has a recorded history, so commits can't be put in front of it.");
    const git = (args) => spawnSync("git", args, { cwd: store.root, env: cleanEnv(), encoding: "utf8", maxBuffer: 1 << 28 });
    const log = git(["log", "--first-parent", `-${most + 1}`, "--format=%H%x00%ct%x00%B%x01"]);
    if (log.status !== 0) return 0; // no git, or no commits yet
    const list = log.stdout.split("\x01").map((c) => c.trim().split("\0")).filter((c) => c.length === 3).reverse();
    if (list.length < 2) return 0;
    store.git(["fetch", "-q", "--no-tags", "--no-write-fetch-head", "--update-shallow", `--depth=${most + 1}`, pathToFileURL(store.root).href, "HEAD:refs/undothat/imported"]);

    store.writeExcludes();
    const index = path.join(store.gitDir, "copy-index");
    const clean = (commit) => { // the same rules as for snapshots: no packages, no secrets
      store.git(["read-tree", commit], { index });
      const unwanted = store.git(["ls-files", "-c", "-i", "-z", `--exclude-from=${path.join(store.gitDir, "info", "exclude")}`], { index }).stdout;
      if (unwanted) store.git(["update-index", "--force-remove", "-z", "--stdin"], { index, input: unwanted });
      return store.commit(store.git(["write-tree"], { index }).stdout.trim(), "commit");
    };
    let before = clean(list[0][0]);
    for (const [hash, time, message] of list.slice(1)) {
      const after = clean(hash), id = db.next;
      if (store.changes(before, after).length) {
        db.next++;
        db.requests.push({ id, ask: message.trim().slice(0, 500), session: "git", at: Number(time) * 1000, before, after });
        store.git(["update-ref", `refs/undothat/${id}-before`, before]);
        store.git(["update-ref", `refs/undothat/${id}-after`, after]);
      }
      before = after;
    }
    store.git(["update-ref", "-d", "refs/undothat/imported"]);
    store.save(db);
    return db.requests.length;
  });
}

// A real project with a real history, to play with before installing anything.
export function demo() {
  const dir = path.resolve("undothat-demo");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(path.join(dir, ".undothat"), { recursive: true });
    const store = new Store(fs.realpathSync(dir)), from = path.join(APP, "demo");
    store.locked(() => {
      store.git(["fetch", "-q", "--no-write-fetch-head", path.join(from, "history.bundle"), "refs/undothat/*:refs/undothat/*"]);
      fs.copyFileSync(path.join(from, "requests.json"), store.file);
      const { after } = store.load().requests.at(-1), empty = store.git(["mktree"], { input: "" }).stdout.trim();
      store.write(after, store.changes(empty, after));
    });
    savePilot(store, { root: store.root, checks: [{ command: "node order.test.mjs", ok: false, by: 6, tree: "" }] }); // as it really was
  }
  return new Store(findRoot(dir));
}
