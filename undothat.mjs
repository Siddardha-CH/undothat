#!/usr/bin/env node
// UndoThat: a time machine for everything you asked your coding agent to do.
import path from "node:path";
import { autopilot, patrol } from "./lib/autopilot.mjs";
import { commits } from "./lib/commits.mjs";
import { APP, fail, findRoot, HOME, Oops, Store } from "./lib/core.mjs";
import { heal, takeFix, untangle } from "./lib/heal.mjs";
import { demo } from "./lib/import.mjs";
import { install, uninstall } from "./lib/install.mjs";
import { live } from "./lib/live.mjs";
import { hook } from "./lib/record.mjs";
import { culprit, lost, remix, story, whatif, why } from "./lib/time.mjs";
import { goBack, list, preview, redo, show, undo } from "./lib/undo.mjs";

// What to type to run this program, wherever it was started from.
const ME = process.argv[1]?.endsWith("undothat.mjs") ? `node ${APP === HOME ? "~/.undothat/undothat.mjs" : path.relative(process.cwd(), process.argv[1]) || process.argv[1]}` : /[\\/]_npx[\\/]/.test(process.argv[1] ?? "") ? "npx github:Siddardha-CH/undothat" : "undothat";
const say = (text) => text.replace(/\bundothat (?=(demo|live|heal|undo|redo|untangle|culprit|commits|autopilot|lost|why|trust|list|install|uninstall)\b)/g, `${ME} `);

const HELP = `UndoThat: undo any one thing your coding agent did, keep the rest.
Run these as: ${ME} <command>

  install [--claude] [--codex] [--cursor]   add it to this project
  demo                                      play with a real project's history, without installing
  list [--all]                              what you asked for, and what changed
  show <number>                             the exact changes of one request
  undo <number> [--only <file> ...]         undo that request only, or just part of it
  undo <number> --preview                   show what that would change, without doing it
  redo <number>                             bring back a request you undid
  back <number> [--before]                  the whole project as it was after (or before) it

  culprit "<command>"                       find which request made this command fail
  whatif <number> [<number> ...]            a copy of the project where those never happened
  remix <number> [<number> ...] [--mine]     a new project from only those requests
  lost "<text>"                             which request added or removed this text
  why <file> <line>                         the request that wrote this line
  untangle <number>                         undo a request that newer work was built on, in a copy, with an agent
  heal ["<command>"]                        fix what broke, in a copy, proven by your tests
  heal take                                 use that fix
  commits [branch]                          a clean git history, one commit per request
  autopilot on "<command>"                  run this check after every request (also: off)
  autopilot heal on                         start healing by itself when something breaks
  live                                      the time machine in your browser
  story                                     a playable page of everything you asked for

  trust                                     use a history you copied from another computer
  uninstall [--history]                     remove it from this project (and delete its history here)`;

async function main([cmd, ...args]) {
  if (cmd === "hook") {
    try { hook(); } catch (e) { process.stderr.write(`undothat: ${e.message}\n`); } // never get in the agent's way
    return;
  }
  const root = () => findRoot(process.cwd());
  const id = args.find((a) => /^#?\d+$/.test(a))?.replace("#", "");
  const need = () => id ?? fail(`which one? Example: undothat ${cmd} 3`);
  // After a change made here, not by an agent, say how the user's checks are doing.
  const check = (store, said) => { const news = args.includes("--agent") ? "" : patrol(store, "you"); return news ? `${said}\n\n${news}` : said; };
  const run = {
    install: () => install(root(), args),
    trust: () => { Store.trust(root()); return "This history can be used here now."; },
    uninstall: () => uninstall(root(), args.includes("--history")),
    list: () => list(new Store(root()), args.includes("--all")),
    show: () => show(new Store(root()), need()),
    culprit: () => culprit(new Store(root()), args.join(" ").trim() || fail('which command? Example: undothat culprit "npm test"')),
    autopilot: () => autopilot(new Store(root()), args),
    whatif: () => { need(); return whatif(new Store(root()), [...new Set(args.map((a) => a.replace("#", "")))]); },
    remix: () => { need(); return remix(new Store(root()), [...new Set(args.filter((a) => a[0] !== "-").map((a) => a.replace("#", "")))], { mine: args.includes("--mine"), byAgent: args.includes("--agent") }); },
    lost: () => lost(new Store(root()), args.join(" ") || fail('what text? Example: undothat lost "old headline"')),
    why: () => (/^\d+$/.test(args[1]) ? why(new Store(root()), args[0], args[1]) : fail("which line? Example: undothat why src/app.js 12")),
    demo: () => live(demo(), { open: !args.includes("--no-open") }),
    live: () => live(new Store(root()), { background: args.includes("--background"), open: !args.includes("--no-open") }),
    story: () => story(new Store(root())),
    redo: () => { const store = new Store(root()); return check(store, redo(store, need(), args.includes("--agent"))); },
    back: () => { const store = new Store(root()); return check(store, goBack(store, need(), { before: args.includes("--before"), byAgent: args.includes("--agent") })); },
    untangle: () => untangle(new Store(root()), need()),
    heal: () => { const store = new Store(root()); return args[0] === "take" ? check(store, takeFix(store, args.includes("--agent"))) : heal(store, args.join(" ").trim()); },
    commits: () => commits(new Store(root()), args[0]),
    undo: () => { const store = new Store(root()), o = args.indexOf("--only"), only = o < 0 ? undefined : args.slice(o + 1).filter((a) => !/^--(agent|preview)$/.test(a)); return args.includes("--preview") ? preview(store, need(), only) : check(store, undo(store, need(), args.includes("--agent"), only)); },
  }[cmd];
  if (cmd && !run && !/^(-h|--help|help)$/.test(cmd)) fail(`unknown command "${cmd}".\n\n${HELP}`);
  console.log(run ? say(await run()) : HELP);
}

try { await main(process.argv.slice(2)); } catch (e) {
  if (!(e instanceof Oops)) {
    if (process.env.UNDOTHAT_DEBUG) throw e;
    console.error(`undothat: something went wrong: ${e.message}\nThis is a bug. Please report it with the text above: https://github.com/Siddardha-CH/undothat/issues`);
  } else console.error(e.message.includes(HELP) ? `undothat: ${e.message}` : say(`undothat: ${e.message}`));
  process.exitCode = 1;
}
