import { spawnSync } from "./start.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP, cleanEnv, fail, HOME, Store } from "./core.mjs";
import { pilotFile } from "./autopilot.mjs";
import { bringIn } from "./import.mjs";
import { startFile } from "./live.mjs";

export const shell = () => `node ${JSON.stringify(path.join(HOME, "undothat.mjs"))} hook || exit 0`;
export const nested = (h) => [{ hooks: [h] }];
export const AGENTS = {
  claude: {
    name: "Claude Code", uses: [".claude", "CLAUDE.md"], config: ".claude/settings.local.json", skill: ".claude/skills/undothat",
    hooks: () => {
      const h = nested({ type: "command", command: "node", args: [path.join(HOME, "undothat.mjs"), "hook"], timeout: 60 });
      return { SessionStart: h, UserPromptSubmit: h, PostToolUse: h.map((x) => ({ matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", ...x })), Stop: h, Interrupt: h };
    },
  },
  codex: {
    name: "Codex", uses: [".codex"], config: ".codex/hooks.json", skill: ".agents/skills/undothat", note: "run /hooks in Codex and trust the undothat hooks",
    hooks: () => {
      const h = (timeout) => nested({ type: "command", command: shell(), timeout });
      return { SessionStart: h(30), UserPromptSubmit: h(60), PostToolUse: h(30), Stop: h(60), Interrupt: h(3) };
    },
  },
  cursor: {
    name: "Cursor", uses: [".cursor"], config: ".cursor/hooks.json", skill: ".agents/skills/undothat", base: { version: 1 },
    hooks: () => ({ beforeSubmitPrompt: [{ command: shell(), timeout: 60 }], afterFileEdit: [{ command: shell(), timeout: 30 }], stop: [{ command: shell(), timeout: 60 }] }),
  },
};

export function editConfig(file, base, change) {
  let json = { ...base };
  if (fs.existsSync(file)) {
    try { json = JSON.parse(fs.readFileSync(file, "utf8") || "{}"); } catch { fail(`${file} is not valid JSON, so it was left alone. Fix it and try again.`); }
  }
  const hooks = (json.hooks ??= {});
  for (const event in hooks) {
    hooks[event] = hooks[event].filter((h) => !JSON.stringify(h).includes("undothat.mjs"));
    if (!hooks[event].length) delete hooks[event];
  }
  change(hooks);
  if (!Object.keys(hooks).length) delete json.hooks;
  if (Object.keys(json).every((k) => k in (base ?? {}))) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
}

export function chosen(flags, root) {
  const asked = Object.keys(AGENTS).filter((a) => flags.includes(`--${a}`));
  if (asked.length) return asked;
  const found = Object.keys(AGENTS).filter((a) => AGENTS[a].uses.some((u) => fs.existsSync(path.join(root, u))));
  return found.length ? found : ["claude"];
}

export function install(root, flags) {
  const v = spawnSync("git", ["--version"], { encoding: "utf8" }).stdout?.match(/(\d+)\.(\d+)/);
  if (!v || v[1] * 1000 + +v[2] < 2040) fail(`git 2.40 or newer is needed${v ? `, and you have ${v[0]}` : ", and it was not found"}. Get it from https://git-scm.com`);
  const store = new Store(root);
  store.locked(() => {});
  if (path.resolve(APP) !== HOME) {
    fs.mkdirSync(HOME, { recursive: true });
    fs.rmSync(path.join(HOME, "lib"), { recursive: true, force: true });
    for (const f of ["undothat.mjs", "story.html", "lib", "demo"]) fs.cpSync(path.join(APP, f), path.join(HOME, f), { recursive: true });
  }
  const skill = fs.readFileSync(path.join(APP, "skills", "undothat", "SKILL.md"), "utf8");
  const lines = [], made = [];
  for (const a of chosen(flags, root)) {
    const agent = AGENTS[a];
    editConfig(path.join(root, agent.config), agent.base, (hooks) => {
      for (const [event, h] of Object.entries(agent.hooks())) hooks[event] = [...(hooks[event] ?? []), ...h];
    });
    fs.mkdirSync(path.join(root, agent.skill), { recursive: true });
    fs.writeFileSync(path.join(root, agent.skill, "SKILL.md"), skill.replaceAll("${CLAUDE_PLUGIN_ROOT}", HOME));
    made.push(`/${agent.config}`, `/${agent.skill}/`);
    lines.push(`Added to ${agent.name}.${agent.note ? ` One more step: ${agent.note}.` : ""}`);
  }
  // These files are personal, so keep them out of the user's commits without touching .gitignore.
  const ex = spawnSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: root, env: cleanEnv(), encoding: "utf8" });
  if (ex.status === 0) {
    const file = path.resolve(root, ex.stdout.trim()), had = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const add = [...new Set(made)].filter((l) => !had.split("\n").includes(l));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const noted = path.join(store.home, "ignored.json"), before = (() => { try { return JSON.parse(fs.readFileSync(noted, "utf8")); } catch { return []; } })();
    fs.writeFileSync(noted, JSON.stringify([...new Set([...before, ...add])])); // so that uninstall takes out these and no others
    if (add.length) fs.writeFileSync(file, `${had}${had && !had.endsWith("\n") ? "\n" : ""}${add.join("\n")}\n`);
  }
  lines.push(`Changed in this project: ${made.map((f) => f.slice(1)).join(", ")}${ex.status === 0 ? " (kept out of your commits)" : ""}`, `Your history is kept in .undothat, and the program in ${HOME.replace(os.homedir(), "~")}. To take it all out again: node ~/.undothat/undothat.mjs uninstall`);
  let past = 0;
  if (!store.load().requests.length) try { past = bringIn(store); } catch { /* the history starts now instead */ }
  if (past) lines.push(`Brought in your last ${past === 1 ? "commit" : `${past} commits`}, so you can look back right away: node ~/.undothat/undothat.mjs live`);
  return `${lines.join("\n")}\nRestart your agent, build something, then say: "undo the <thing>, keep the rest".`;
}

export function uninstall(root, history) {
  const tidy = (dir) => { for (let d = dir; d !== root && d.startsWith(root + path.sep); d = path.dirname(d)) try { fs.rmdirSync(d); } catch { return; } }; // only folders that are empty now
  for (const agent of Object.values(AGENTS)) {
    const file = path.join(root, agent.config), skill = path.join(root, agent.skill);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("undothat.mjs")) { editConfig(file, agent.base, () => {}); tidy(path.dirname(file)); }
    if (fs.existsSync(skill)) { fs.rmSync(skill, { recursive: true, force: true }); tidy(path.dirname(skill)); }
  }
  // Take our own lines out of git's private ignore list again.
  const ex = spawnSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: root, env: cleanEnv(), encoding: "utf8" }), list = ex.status === 0 && path.resolve(root, ex.stdout.trim());
  if (list && fs.existsSync(list)) {
    let noted; try { noted = JSON.parse(fs.readFileSync(path.join(root, ".undothat", "ignored.json"), "utf8")); } catch { /* installed by an older version: only what is surely ours */ }
    const all = Object.values(AGENTS).flatMap((a) => [`/${a.config}`, `/${a.skill}/`]), ours = new Set(Array.isArray(noted) ? all.filter((l) => noted.includes(l)) : all.filter((l) => !fs.existsSync(path.join(root, l)))), had = fs.readFileSync(list, "utf8"), kept = had.split("\n").filter((l) => !ours.has(l)).join("\n");
    if (kept !== had) fs.writeFileSync(list, kept);
    fs.rmSync(path.join(root, ".undothat", "ignored.json"), { force: true });
  }
  for (const f of [pilotFile(new Store(root)), startFile(new Store(root))]) fs.rmSync(f, { force: true });
  const home = path.join(root, ".undothat");
  if (history) {
    try { fs.rmSync(path.join(HOME, "stores", fs.readFileSync(path.join(home, "id"), "utf8").trim()), { force: true }); } catch { /* it had none */ }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return `Removed. ${history ? "Your undo history in this project is deleted too." : "Your undo history is still in .undothat. To delete that too: undothat uninstall --history"}\nIf no other project uses UndoThat, delete ${HOME.replace(os.homedir(), "~")} as well.`;
}
