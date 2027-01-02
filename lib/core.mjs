// The private store: every request gets a before/after snapshot in .undothat/git.
import { spawn, spawnSync } from "./start.mjs";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { list } from "./undo.mjs";

const KEEP = 200; // requests remembered
export const HOUR = 3600e3;
// The program lives outside the project, so an agent allowed to edit project files can't rewrite what the hooks run.
export const HOME = path.join(os.homedir(), ".undothat");
export const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Never copied, even if the project forgot to ignore them: installed packages and the usual places for secrets.
const NEVER = ["/.undothat/", "node_modules/", ".venv/", "venv/", "__pycache__/", ".env", ".env.*", "!.env.example", "!.env.sample", "!.env.template", "*.pem", "*.key", "*.p12", "*.pfx", "id_rsa", "id_ed25519", ".npmrc", ".pypirc", ".netrc"];
export class Oops extends Error {}
export const fail = (msg) => { throw new Oops(msg); };
export const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

export function findRoot(from) {
  let dir = fs.realpathSync(from);
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".undothat", "git")) || fs.existsSync(path.join(d, ".git"))) { dir = d; break; }
    if (d === path.dirname(d)) break;
  }
  if (dir === path.parse(dir).root || dir === fs.realpathSync(os.homedir()))
    fail(`refusing to snapshot ${dir}. Run this inside a project folder.`);
  return dir;
}

// What counts as one word when merging inside a line. Numbers, colours, versions, paths and dotted names stay whole: half of 0.2 and half of 1.3 is nobody's number.
const WORD = /[\p{L}\p{N}_$#@%.+\-/\\:~]+|[^\S\n]+|\n|[^\p{L}\p{N}_$#@%.+\-/\\:~\s]/gu;
const FULL = /No space left|unable to write|ENOSPC/;
const BIG = 50 * 2 ** 20; // bigger new files, such as videos and databases, are not saved
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Windows refuses to touch a file for the moment that another program has it open.
const TAKEN = (e) => process.platform === "win32" && /^(EPERM|EBUSY|EACCES)$/.test(e.code);
export function patient(work) { for (let i = 0; ; i++) try { return work(); } catch (e) { if (!TAKEN(e) || i > 60) throw e; nap(30); } }
const put = (file, text) => { const mine = `${file}.${process.pid}.tmp`, fd = fs.openSync(mine, "w"); try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } patient(() => fs.renameSync(mine, file)); }; // nobody ever sees half a file, not even after a power cut
const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
// Make the lock, already signed, in one step. A lock without a name on it could be mistaken for one left by a crash.
function claim(lock) {
  const mine = `${lock}.${process.pid}.tmp`;
  fs.writeFileSync(mine, String(process.pid));
  try { fs.linkSync(mine, lock); return true; } catch (e) {
    if (e.code === "EEXIST" || TAKEN(e)) return false;
    try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); return true; } catch (x) { if (x.code === "EEXIST" || TAKEN(x)) return false; throw x; } // this disk can't link files
  } finally { patient(() => fs.rmSync(mine, { force: true })); }
}
// Which lock is this, exactly, and is its owner gone? Read through one handle, so that both answers are about the same file.
function examine(lock) {
  let fd;
  try {
    fd = fs.openSync(lock, "r");
    const s = fs.fstatSync(fd, { bigint: true }), age = Date.now() - Number(s.mtimeMs), pid = s.isDirectory() ? 0 : Number(fs.readFileSync(fd, "utf8"));
    return { which: `${s.ino}-${s.mtimeNs}`, dead: pid > 0 ? !running(pid) || age > 10 * 60e3 : age > 10e3 }; // after a restart, another program can have the same number
  } catch { return {}; } finally { if (fd !== undefined) fs.closeSync(fd); } // gone again, or in use at this moment
}
// Many may find the same dead lock, but only one may clear it: whoever makes the file named after exactly that lock.
function clear(lock, which) {
  for (let n = 0; n < 50; n++) {
    const right = `${lock}.${which}.${n}.old`;
    try { fs.writeFileSync(right, "", { flag: "wx" }); } catch (e) {
      if (e.code === "EEXIST" && Date.now() - (fs.statSync(right, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 10e3) continue; // that one was stopped too
      return;
    }
    if (examine(lock).which === which) patient(() => fs.rmSync(lock, { force: true, recursive: true }));
    for (let k = 0; k <= n; k++) patient(() => fs.rmSync(`${lock}.${which}.${k}.old`, { force: true }));
    return;
  }
}
function register(home) {
  const id = randomBytes(18).toString("base64url");
  fs.mkdirSync(path.join(HOME, "stores"), { recursive: true });
  fs.writeFileSync(path.join(HOME, "stores", id), home);
  put(path.join(home, "id"), id);
}

export class Store {
  constructor(root) {
    this.root = root;
    this.home = path.join(root, ".undothat");
    this.gitDir = path.join(this.home, "git");
    this.file = path.join(this.home, "requests.json");
    this.plan = path.join(this.home, "plan.json");
    this.check();
    if (fs.existsSync(this.plan)) this.locked(() => {}); // something was stopped halfway: put it right before anyone looks
  }

  // Only use a history made on this computer. One that arrives inside a cloned project could be a trap: git runs commands named in its settings.
  check() {
    const there = fs.lstatSync(this.home, { throwIfNoEntry: false });
    if (!there) return;
    if (!there.isDirectory()) fail(`${this.home} is not a normal folder, so it was left alone.`);
    const id = path.join(this.home, "id"), has = (f) => fs.existsSync(path.join(this.home, f));
    if (!has("git") && !has("requests.json") && !has("id")) return; // not set up yet
    const name = has("id") ? fs.readFileSync(id, "utf8").trim() : "";
    if (!/^[\w-]{20,60}$/.test(name) || !fs.existsSync(path.join(HOME, "stores", name)))
      fail(`the history in ${this.home} was not made on this computer, so it is not used. If it came with a project you downloaded, delete that folder. If it is your own, from another computer, run "trust".`);
  }

  // Take over a history from another computer. Its settings are written anew, so nothing in them can run.
  static trust(root) {
    const home = path.join(root, ".undothat"), hash = (v) => typeof v === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
    let db; try { db = JSON.parse(fs.readFileSync(path.join(home, "requests.json"), "utf8")); } catch { /* said below */ }
    const fine = (r) => r && Number.isSafeInteger(r.id) && r.id > 0 && typeof r.ask === "string" && Number.isFinite(r.at) && hash(r.before) && (!r.after || hash(r.after)) && (!r.undo || (hash(r.undo.from) && hash(r.undo.to)));
    if (!Array.isArray(db?.requests) || !Number.isSafeInteger(db.next) || !db.requests.every(fine)) fail("that history is damaged, so it can't be used.");
    delete db.fix;
    fs.writeFileSync(path.join(home, "requests.json"), JSON.stringify(db));
    for (const f of ["id", "live.json", "git/config", "git/config.worktree", "git/commondir", "git/hooks", "git/info", "git/objects/info/alternates"]) fs.rmSync(path.join(home, f), { recursive: true, force: true });
    fs.rmSync(path.join(home, "plan.json"), { force: true });
    register(home);
    const store = new Store(root);
    store.locked(() => {});
    return store;
  }

  git(args, { ok = [0], input, index, workTree = this.root, encoding = "utf8" } = {}) {
    const id = { NAME: "undothat", EMAIL: "undothat@localhost" };
    const env = { ...cleanEnv(), GIT_DIR: this.gitDir, GIT_WORK_TREE: workTree, GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C", ...(index && { GIT_INDEX_FILE: index }) };
    for (const who of ["AUTHOR", "COMMITTER"]) for (const k in id) env[`GIT_${who}_${k}`] = id[k];
    const r = spawnSync("git", args, { cwd: workTree, env, input: typeof input === "string" ? Buffer.from(input) : input, encoding, maxBuffer: 1 << 30 });
    if (r.error) fail(r.error.code === "ENOENT" ? "git is not installed." : r.error.message);
    if (!ok.includes(r.status)) fail(`git ${args[0]} failed: ${r.stderr.trim()}`);
    return r;
  }

  init() {
    const attributes = path.join(this.gitDir, "info", "attributes"); // written last, so it marks a finished setup
    if (fs.existsSync(attributes)) return;
    if (!fs.existsSync(path.join(this.home, "id"))) register(this.home);
    fs.writeFileSync(path.join(this.home, ".gitignore"), "*\n");
    this.git(["init", "-q", "--template="]);
    const config = {
      "core.autocrlf": "false", "core.safecrlf": "false", "core.fsmonitor": "false", "core.hooksPath": "/dev/null",
      "advice.addEmbeddedRepo": "false", "merge.directoryRenames": "false", "core.quotePath": "false",
    };
    for (const k in config) this.git(["config", k, config[k]]);
    fs.mkdirSync(path.join(this.gitDir, "info"), { recursive: true });
    // Store bytes exactly as they are on disk: no line-ending, LFS or other filters.
    fs.writeFileSync(attributes, "* -text -filter -ident -working-tree-encoding\n");
  }

  // One process at a time.
  locked(fn) {
    fs.mkdirSync(this.home, { recursive: true });
    const lock = path.join(this.home, "lock");
    for (let i = 0; !claim(lock); i++) {
      if (i > 800) fail("another undothat is still running. Try again in a moment.");
      const { which, dead } = examine(lock);
      if (dead) clear(lock, which); else nap(30 + Math.random() * 40);
    }
    try {
      // Nobody else is using the store, so these were left by something that was stopped halfway.
      for (const f of ["index.lock", "copy-index.lock", "commits-index.lock"]) fs.rmSync(path.join(this.gitDir, f), { force: true });
      this.init();
      this.mend();
      return fn();
    } finally { patient(() => fs.rmSync(lock, { force: true })); }
  }

  // Change the project as a whole or not at all. The plan is written down first, so that whoever comes next can finish the job of putting it back.
  carefully(from, work) {
    this.from = from; this.token = randomBytes(9).toString("base64url");
    try {
      const result = work(this.token);
      fs.rmSync(this.plan, { force: true });
      return result;
    } catch (e) {
      this.from = null;
      try { this.mend(); } catch { fail(`it was stopped halfway${FULL.test(e.message) ? " because the disk is full" : ""}. Nothing is lost: ${FULL.test(e.message) ? "make some room, and " : ""}your project is put back as it was the next time you use undothat.\n(${e.message})`); }
      if (FULL.test(e.message)) fail("the disk is full, so nothing was changed. Make some room and try again.");
      throw e;
    } finally { this.from = null; }
  }

  mend() {
    if (!fs.existsSync(this.plan)) return;
    const { from, to, token, files } = JSON.parse(fs.readFileSync(this.plan, "utf8"));
    if (this.load().done !== token) {
      const now = this.snapshot("mend"), unlike = new Set(this.changes(now, to, files).map((c) => c.file));
      // A file is ours to put back if it is as we wrote it, or as far as we got. Anything else, the user has changed since.
      const ours = ({ file }) => {
        if (!unlike.has(file)) return true;
        const at = path.join(this.root, file), s = fs.lstatSync(at, { throwIfNoEntry: false });
        if (!s) return true;
        const whole = this.git(["cat-file", "blob", `${to}:${file}`], { ok: [0, 128], encoding: "buffer" });
        return s.isFile() && whole.status === 0 && s.size < whole.stdout.length && whole.stdout.subarray(0, s.size).equals(fs.readFileSync(at));
      };
      this.write(from, this.changes(now, from, files).filter(ours));
    }
    fs.rmSync(this.plan, { force: true });
  }

  load() {
    const read = (f) => { const db = JSON.parse(patient(() => fs.readFileSync(f, "utf8"))); if (!Array.isArray(db?.requests)) throw new SyntaxError("no requests"); return db; };
    if (!fs.existsSync(this.file)) return { next: 1, requests: [] };
    try { return read(this.file); } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      try { return read(`${this.file}.last`); } catch { fail(`the list of requests in ${this.file} is damaged. Your project itself is fine and was not touched. To start a new history, move the .undothat folder somewhere else.`); }
    }
  }

  save(db) {
    for (const r of db.requests.splice(0, Math.max(0, db.requests.length - KEEP))) this.forget(r);
    try { JSON.parse(fs.readFileSync(this.file, "utf8")); fs.copyFileSync(this.file, `${this.file}.last`); } catch { /* the first one, or damaged: keep the older copy */ }
    put(this.file, JSON.stringify(db, null, 1));
  }

  // Pack the store now and then, so it stays small.
  tidy() { spawn("git", ["--git-dir", this.gitDir, "gc", "--auto", "--quiet"], { detached: true, stdio: "ignore", env: cleanEnv() }).on("error", () => {}).unref(); }

  forget(r) { for (const k of ["before", "after", "from", "to"]) this.git(["update-ref", "-d", `refs/undothat/${r.id}-${k}`]); }

  // What is left out: the project's own private ignore list, installed packages and secrets.
  writeExcludes() {
    const own = spawnSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: this.root, env: cleanEnv(), encoding: "utf8" });
    const file = own.status === 0 && path.resolve(this.root, own.stdout.trim());
    const extra = file && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    fs.writeFileSync(path.join(this.gitDir, "info", "exclude"), `${extra}\n${NEVER.join("\n")}\n`);
  }

  // Snapshot the whole project, including files changed by shell commands.
  snapshot(ref) {
    this.writeExcludes();
    const big = this.git(["ls-files", "-o", "-z", "--exclude-standard"]).stdout.split("\0").filter((f) => f && (fs.lstatSync(path.join(this.root, f), { throwIfNoEntry: false })?.size ?? 0) > BIG);
    if (big.length) fs.appendFileSync(path.join(this.gitDir, "info", "exclude"), big.map((f) => `/${f.replace(/[\\*?[\]!#]/g, "\\$&").replace(/ +$/, (s) => "\\ ".repeat(s.length))}\n`).join(""));
    this.git(["add", "-A", "--ignore-errors", "."], { ok: [0, 1] }); // 1: some file was unreadable
    const commit = this.git(["commit-tree", this.git(["write-tree"]).stdout.trim(), "-m", ref]).stdout.trim();
    this.git(["update-ref", `refs/undothat/${ref}`, commit]);
    return commit;
  }

  // The tree of a copy made elsewhere, for example by an agent that worked on it.
  readFolder(dir) {
    const index = path.join(this.gitDir, "copy-index");
    this.git(["read-tree", "--empty"], { index });
    this.git(["add", "-A", "--ignore-errors", "."], { index, workTree: dir, ok: [0, 1] });
    return this.git(["write-tree"], { index }).stdout.trim();
  }

  // Merge what changed between two states into a third.
  merge(base, ours, theirs) {
    const m = this.git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${base}`, ours, theirs], { ok: [0, 1] });
    const [tree, ...rest] = m.stdout.split("\0");
    return m.status ? this.mergeWords(base, ours, theirs, tree, [...new Set(rest.filter(Boolean))]) : { tree, stuck: [], mixed: [] };
  }

  // Where whole lines clash, try again word by word: two changes to different words of a line can both stand.
  mergeWords(base, ours, theirs, tree, stuck) {
    const left = [], lines = [], tmp = path.join(this.home, "words");
    for (const f of stuck) {
      const sides = [ours, base, theirs].map((c) => this.git(["ls-tree", "-z", "--full-tree", c, "--", f]).stdout.match(/^(100\d+) blob (\w+)\t/)), texts = sides.every(Boolean) && sides.every((s) => s[1] === sides[0][1]) && sides.map((s) => this.git(["cat-file", "blob", s[2]]).stdout);
      const words = texts && texts.every((t) => t.length < 5e5 && !/[\0\uFFFD]/.test(t)) && texts.map((t) => (t.match(WORD) ?? []));
      if (!words || words.some((w, i) => w.join("") !== texts[i])) { left.push(f); continue; }
      fs.mkdirSync(tmp, { recursive: true });
      const files = words.map((w, i) => { const p = path.join(tmp, String(i)); fs.writeFileSync(p, w.map((x) => `${x === "\n" ? "\\n" : x.replace(/\\/g, "\\\\")}\n`).join("")); return p; });
      const m = this.git(["merge-file", "-p", ...files], { ok: Array.from({ length: 256 }, (_, i) => i) });
      if (m.status) { left.push(f); continue; }
      const text = m.stdout.split("\n").slice(0, -1).map((x) => (x === "\\n" ? "\n" : x.replace(/\\\\/g, "\\"))).join("");
      lines.push(`${sides[0][1]} ${this.git(["hash-object", "-w", "--no-filters", "--stdin"], { input: text }).stdout.trim()}\t${f}\0`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    if (!lines.length) return { tree, stuck, mixed: [] };
    const index = path.join(this.gitDir, "copy-index");
    this.git(["read-tree", tree], { index });
    this.git(["update-index", "-z", "--index-info"], { index, input: lines.join("") });
    return { tree: this.git(["write-tree"], { index }).stdout.trim(), stuck: left, mixed: stuck.filter((f) => !left.includes(f)) };
  }

  commit(tree, message) { return this.git(["commit-tree", tree, "-m", message]).stdout.trim(); }

  changes(a, b, files) {
    const out = this.git(["diff", "--no-renames", "--no-ext-diff", "--raw", "--no-abbrev", "-z", a, b]).stdout.split("\0"), want = files && new Set(files);
    const list = [];
    for (let i = 0; i + 1 < out.length; i += 2) {
      const [m1, m2, , hash, status] = out[i].slice(1).split(" ");
      if (m1 !== "160000" && m2 !== "160000" && (!want || want.has(out[i + 1]))) list.push({ status, file: out[i + 1], mode: m2, hash }); // skip nested repos
    }
    return list;
  }

  // Stop before anything is touched if a file that was never saved, such as one git ignores, is in the way.
  clear(changes) {
    const gone = new Set(changes.filter((c) => c.status === "D").map((c) => c.file)), at = (f) => { try { return fs.lstatSync(path.join(this.root, f), { throwIfNoEntry: false }); } catch (e) { if (e.code !== "ENOTDIR") throw e; } }; // a file where a folder will be
    const stop = (f) => fail(`${f} is in the way. It was never saved, probably because git ignores it, and this would replace it.\nNothing was changed. Move it somewhere else and try again.`);
    const unsaved = (d) => fs.readdirSync(path.join(this.root, d), { withFileTypes: true }).map((e) => ({ e, f: `${d}/${e.name}` })).find(({ e, f }) => (e.isDirectory() ? unsaved(f) : !gone.has(f)))?.f;
    for (const { status, file } of changes) {
      if (status === "D") continue;
      for (let d = path.posix.dirname(file); d !== "."; d = path.posix.dirname(d)) { const s = at(d); if (s && !s.isDirectory() && !gone.has(d)) stop(d); }
      const s = at(file);
      if (s?.isDirectory()) { const f = unsaved(file); if (f) stop(f); } else if (s && status === "A") stop(file);
    }
  }

  // The files a request changed. Remembered with the request, so a long history stays quick.
  touched(r) {
    if (r.seen !== r.before + r.after) { r.files = this.changes(r.before, r.after).map((c) => c.file); r.seen = r.before + r.after; if (r.files.length > 500) r.files.length = 500; }
    return r.files;
  }

  trees(commits) { return commits.length ? this.git(["rev-parse", ...commits.map((c) => `${c}^{tree}`)]).stdout.trim().split("\n") : []; }

  // Make the given files on disk match the tree.
  write(tree, changes, dir = this.root) {
    const put = changes.filter((c) => c.status !== "D");
    if (dir === this.root) this.clear(changes);
    if (dir === this.root && this.from) {
      fs.writeFileSync(`${this.plan}.tmp`, JSON.stringify({ from: this.from, to: tree, token: this.token, files: changes.map((c) => c.file) }));
      fs.renameSync(`${this.plan}.tmp`, this.plan);
    }
    for (const { file } of changes.filter((c) => c.status === "D")) {
      fs.rmSync(path.join(dir, file), { force: true });
      for (let d = path.dirname(file); d !== "."; d = path.dirname(d)) {
        try { fs.rmdirSync(path.join(dir, d)); } catch { break; } // stops at the first non-empty folder
      }
    }
    // Tell git exactly which contents belong where. Looking them up by name takes far too long for a big change.
    const o = dir === this.root ? {} : { workTree: dir, index: path.join(this.gitDir, "copy-index") };
    const gone = changes.filter((c) => c.status === "D").map((c) => `0 ${"0".repeat(40)}\t${c.file}\0`);
    this.git(["update-index", "--replace", "-z", "--index-info"], { ...o, input: gone.concat(put.map((c) => `${c.mode} ${c.hash}\t${c.file}\0`)).join("") });
    if (put.length) this.git(["checkout-index", "-f", "-z", "--stdin"], { ...o, input: put.map((c) => `${c.file}\0`).join("") });
  }
}

export const title = (r) => `#${r.id} "${r.ask.replace(/\s+/g, " ").slice(0, 80)}"`;
export const treeOf = (store, commit) => store.git(["rev-parse", `${commit}^{tree}`]).stdout.trim();

export function pick(db, id) {
  const r = db.requests.find((x) => x.id === Number(id));
  if (!r) fail(`there is no request #${id}. Run "list" to see them.`);
  if (!r.after) fail(`#${id} is still running.`);
  return r;
}
