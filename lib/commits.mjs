import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cleanEnv, fail } from "./core.mjs";
import { states } from "./time.mjs";

// Turn the recorded requests into one clean git commit each, on a new branch. The user's files, index and current branch stay as they are.
export function commits(store, name) {
  const git = (args, { ok = [0], input, index } = {}) => {
    const r = spawnSync("git", args, { cwd: store.root, env: { ...cleanEnv(), ...(index && { GIT_INDEX_FILE: index }) }, encoding: "utf8", input, maxBuffer: 1 << 28 });
    if (!ok.includes(r.status)) fail(`git ${args[0]}: ${r.stderr.trim()}`);
    return r;
  };
  if (git(["rev-parse", "--show-toplevel"], { ok: [0, 128] }).status) fail("this project doesn't use git yet. Run git init first.");
  if (!git(["config", "user.email"], { ok: [0, 1] }).stdout.trim()) fail('git needs to know who you are first:\n  git config --global user.name "Your Name"\n  git config --global user.email you@example.com');
  const branch = name ?? "undothat/history", full = `refs/heads/${branch}`;
  if (git(["check-ref-format", full], { ok: [0, 1] }).status) fail(`"${branch}" is not a valid branch name.`);
  if (!git(["show-ref", "-q", full], { ok: [0, 1] }).status) fail(`the branch ${branch} already exists. Pick another name: undothat commits <branch>`);

  // Bring the snapshots into the user's git.
  const line = store.locked(() => {
    const all = states(store, store.load(), store.snapshot("now"));
    let tip = null;
    for (const s of all) tip = store.git(["commit-tree", s.tree, ...(tip ? ["-p", tip] : []), "-m", "x"]).stdout.trim();
    store.git(["update-ref", "refs/undothat/export", tip]);
    return all;
  });
  git(["fetch", "-q", "--no-tags", "--no-write-fetch-head", store.gitDir, "refs/undothat/export:refs/undothat-export"]);
  try {
    const head = git(["rev-parse", "-q", "--verify", "HEAD^{commit}"], { ok: [0, 1] }).stdout.trim();
    // Some files are in git but never in a snapshot, such as a committed .env. Carry them along unchanged.
    const index = path.join(store.home, "commits-index");
    let carried = "";
    if (head) {
      git(["read-tree", head], { index });
      const files = git(["ls-files", "-c", "-i", "-z", "--exclude-standard", `--exclude-from=${path.join(store.gitDir, "info", "exclude")}`], { index }).stdout.split("\0").filter(Boolean);
      if (files.length) carried = git(["ls-tree", "-r", "-z", "--full-tree", head, "--", ...files.map((f) => `:(literal)${f}`)]).stdout;
      if (carried) for (const s of line) { git(["read-tree", s.tree], { index }); git(["update-index", "-z", "--index-info"], { index, input: carried }); s.tree = git(["write-tree"], { index }).stdout.trim(); }
      fs.rmSync(index, { force: true });
    }
    // Start from the newest snapshot that matches the last commit, so nothing is committed twice.
    let start = 0, tree, parent = head;
    if (head) {
      const same = line.findLastIndex((s) => git(["diff", "--quiet", head, s.tree], { ok: [0, 1] }).status === 0);
      start = Math.max(same, 0);
      tree = git(["rev-parse", `${head}^{tree}`]).stdout.trim();
    }
    const add = (next, message) => {
      if (next === tree) return 0;
      parent = git(["commit-tree", next, ...(parent ? ["-p", parent] : []), "-F", "-"], { input: message }).stdout.trim();
      tree = next;
      return 1;
    };
    let made = add(line[start].tree, head ? "Work from before the recorded requests\n" : "Start of the project\n");
    for (const s of line.slice(start + 1)) {
      const ask = s.by?.ask.trim() ?? "", first = ask.split("\n")[0], subject = first.length > 72 ? `${first.slice(0, 71).replace(/\s+\S*$/, "")}…` : first;
      made += add(s.tree, s.by ? `${subject || `Request #${s.by.id}`}\n${ask !== subject ? `\n${ask}\n` : ""}\nUndoThat-Request: ${s.by.id}\n` : "Changes made by hand\n");
    }
    if (!made) return "Everything recorded is already in your last commit.";
    git(["update-ref", full, parent]);
    const log = git(["log", "--reverse", "--format=  %h %s", `-${made}`, parent]).stdout.trimEnd();
    return `Made the branch ${branch} with ${made} commit${made > 1 ? "s, one per request" : ""}:\n${log}\n\nYou are still on your own branch and your files are untouched. Files that were never committed before are included, so look through it before you push.`;
  } finally { git(["update-ref", "-d", "refs/undothat-export"], { ok: [0, 1] }); }
}
