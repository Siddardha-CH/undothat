# UndoThat

**Undo any one thing your AI agent did. Keep the rest.**

Point at any part of your running app and see which request made it, in your own words. Click to take back only that.

![X-ray in action: pointing at parts of a website shows the request that made each one, and one click removes the footer](docs/xray-demo.webp)

## Try it in one minute

Open a terminal in an empty folder and run:

```bash
npx github:Siddardha-CH/undothat demo
```

Your browser opens a small bakery website that an AI built in seven requests. One of them broke its tests. Press **X-ray** and point at things. Press **Switches** and turn requests off and on. Undo the one that broke it.

It only creates a folder called `undothat-demo` and, in your home folder, a small note about it in `.undothat`. Delete both when you are done.

You need [Node](https://nodejs.org) 18 or newer and [git](https://git-scm.com) 2.40 or newer. To check, run `node -v` and `git --version`. You need no account, and no AI tool for the demo.

## Use it in your project

**What installing changes.** It adds hooks to `.claude/settings.local.json` (for Codex `.codex/hooks.json`, for Cursor `.cursor/hooks.json`) and a skill next to it, so your agent knows how to undo. It keeps its history in `.undothat/` and the program in `~/.undothat`. None of this shows up in your git commits. The program never updates itself. It prints this list when it is done. `uninstall` takes the hooks and the skill out again, and `uninstall --history` deletes the history too.

In your project folder:

```bash
npx github:Siddardha-CH/undothat install
```

Restart your agent and work as usual. Later, in any chat, say: *"undo the dark theme, keep the rest."*

Prefer to read the code first? Download it, look through it, and run your own copy. It stays as it is until you change it:

```bash
git clone https://github.com/Siddardha-CH/undothat
```

Then, in your project folder, run `node <where you put it>/undothat/undothat.mjs install`. The same works with `demo`.

| | Status |
|---|---|
| **Claude Code** | Works. Tested with live agents |
| **Codex** | Works in the real program (0.180), tested with a simulated model. Codex asks you to trust the hooks: run `/hooks` |
| **Cursor** | Not tried in the real program yet. Tested with messages in the format a community package describes. [Tell us](https://github.com/Siddardha-CH/undothat/issues) how it goes |
| **Mac, Linux, Windows** | The tests run on all three for every version. We have not heard from a person using it on Windows yet |

It sets up whichever of the three your project uses. To choose, add `--claude`, `--codex` or `--cursor`. For every project at once in Claude Code, use the plugin: `claude plugin marketplace add Siddardha-CH/undothat`, then `claude plugin install undothat@undothat`.

## Why

Your agent rewrites a page, then adds three good things on top. Next morning you want the old page back. Rewinding takes the good things away too, and a new chat no longer knows what the old page said.

We gave agents that exact job: in a new chat, undo two of four changes that were never committed to git, and keep the others. Alone they got it right 0 of 10 times. With UndoThat, 10 of 10. This is the case it is made for. If you commit after every request, or are still in the same chat, a plain agent often manages by itself. [How we tested everything](docs/TESTED.md), and how to repeat it.

## Just say it

| You say | What happens |
|---|---|
| "Undo the dark mode thing, keep the rest" | Only that request is taken back |
| "What would undoing it change?" | You see the exact lines first. Nothing changes yet |
| "Put it back" | It returns. Everything here can be undone, including an undo |
| "Login stopped working. What broke it?" | It tries older versions of your project, names the request that broke it, and checks that the problem is gone without it |
| "Fix it" | An agent repairs it in a separate copy. Your own tests decide whether it worked. You choose whether to take the fix |
| "Turn on autopilot" | Your tests run after every request, and you hear which request broke something |
| "Where did my old headline go?" | It finds the request that removed it, and the exact words |
| "Why is this line here?" | It shows the request that wrote it |
| "Take me back to after request 5" | The whole project returns to that moment |
| "Make a version with only requests 1, 4 and 7" | A new folder with only those |
| "Turn this into clean commits" | One git commit per request, on a new branch |
| "Show me the live view" | The time machine opens in your browser |

Every new chat also starts with a few lines about where you left off.

## The live view

Your project at every moment, with your real app running. Say "show me the live view", or run `node ~/.undothat/undothat.mjs live`.

**X-ray** paints your page by request. Point at a button and read the request that made it, who changed it later and who styled it. When it isn't sure, it says so. It can't see inside pictures or text that comes from a database. One click saves it all as a picture:

![A bakery website coloured by request, with a list of the five requests beside it](docs/picture.webp)

**Switches** gives every request a light switch. Turn one off and your running app changes in front of you. Your project isn't touched until you press **Keep it like this**.

![Switches: a list of requests with on and off switches beside the running website](docs/switches.webp)

**Time-lapse** makes a video of your project being built, in your own words. Look at pictures and videos before you share them: they show your pages and your requests.

Apps run in a separate copy with your own start command, for example `npm run dev`. Tried with React, Preact, Vue, Svelte, Next.js, Flask, Django, a plain Node server and plain HTML. Pictures and videos need Chrome, Edge, Brave or Chromium.

## Is it safe?

- **Your git is never touched.** Only "clean commits" writes to it, on a new branch, when you ask.
- **It sends nothing anywhere itself.** It has no dependencies and makes no network calls. Two features, Heal and Untangle, start your own agent, which sends code to its AI provider as it always does.
- **It never replaces a file it hasn't saved.** If one is in the way, it stops and tells you.
- **All or nothing.** If your computer dies halfway through an undo, your project is put back the next time you use it.
- **Secrets are left out.** Files that git ignores, and `.env`, `*.pem` and similar files, are never saved. When your app or tests run in a copy, `.env` is linked into it so they work. A password typed into normal code is saved like any other line.
- **The live view opens only on your computer,** at a secret address.
- **Autopilot runs the command you gave it after every request,** without asking again. That includes test code your agent wrote, so use it on projects you trust.
- **A history inside a project you downloaded is ignored,** because it could be a trap. If it is your own, from another computer, run `trust` in that project to accept it.

## Good to know

- **Only files can be undone.** Not pushed commits, databases, deployments or installed packages.
- **When newer work is built on the same words,** nothing is mixed by guessing. Your agent gets the exact old lines and takes them apart. In the live view, **Untangle** does that in a copy and shows you the result first. If only other words on a line changed, both changes stay and you are told where to look.
- **Several agents in one folder** are told apart, unless they change the very same words. Then those requests are marked as shared. Edits you make by hand while two agents work may be counted as theirs. Tested in Claude Code.
- **Not saved:** new files over 50 MB, and changes inside git submodules. The last 200 requests are kept.
- **Speed:** in projects up to 5,000 files, about a tenth of a second per request. With 92,000 files, about half a second, after 6 seconds the first time.

If your project uses git, your last 50 commits are brought in when you install, so you can look back right away.

**Commands.** `node ~/.undothat/undothat.mjs` lists them all. The main ones: `list`, `undo 3 --preview`, `undo 3`, `redo 3`, `live`, `culprit "npm test"`, `heal`, `uninstall`.

**How it works.** When you send a request, and again when the agent finishes, a hook saves the project in a private git store, `.undothat/`. To undo request 3, it takes the difference that request made out of the project as it is now.

MIT license. Found a problem or something confusing? [Open an issue](https://github.com/Siddardha-CH/undothat/issues).
