# UndoThat

**Undo any one thing your AI agent did. Keep the rest.**

Point at any part of your running app and see which request made it, in your own words. Click to take back only that.

![X-ray in action: pointing at parts of a website shows the request that made each one, and one click removes the footer](docs/xray-demo.webp)

## Try it in one minute

You need Node 18+ and git 2.40+. No agent, no setup, no account:

```bash
npx github:Siddardha-CH/undothat demo
```

This opens a small bakery website and its real history in your browser. An AI built it in seven requests, and one of them broke its tests. Press **X-ray** and point at things, drag along the bottom, find the culprit, undo it, or make a time-lapse. To start over, delete the `undothat-demo` folder.

**Like it? Add it to your own project:**

```bash
npx github:Siddardha-CH/undothat install
```

Then work as usual, and one day say: *"undo the dark theme, keep the rest."* It works in a new chat, tomorrow, even if you never saved anything to git.

## Share who made what

One click turns your site into a picture: every part coloured by the request that made it.

![A bakery website coloured by request, with a list of the five requests beside it](docs/picture.webp)

## The problem

Your agent rewrites a page, then adds three good things on top. Next morning you want the old page back. Rewinding takes the good things away too, and a new chat no longer knows what the old page said.

We tested that. Agents made four changes to a small project that was never committed. In a new chat, we asked them to undo two and keep the others:

| | Got it right |
|---|---|
| Plain agent | **0 of 10** |
| With UndoThat | **10 of 10** |

Five runs each on Claude Haiku and Opus. Repeat it with `bench/new-chat.sh 5 haiku opus`. In the same chat, a plain agent usually manages by itself, because it still remembers. If you had committed every step to git, it could look there too.

## Just say it

| You say | What happens |
|---|---|
| "Undo the dark mode thing, keep the rest" | Only that request is taken back |
| "Login stopped working. What broke it?" | **Culprit** tries old versions of your project, names the request and the file, and proves that taking it out fixes things |
| "Undo it, even though later work uses it" | Your agent takes it apart by hand. In the live app, **Untangle** does the same in a separate copy and shows you the result first |
| "Fix it" | **Heal** has an agent repair it in a separate copy, checked by your own tests, before you take it |
| "Turn on autopilot" | **Autopilot** reruns your tests after every request and tells you which one broke something |
| "Show me the live view" | **Live** opens the time machine in your browser, with your real app running at every moment |
| "Make a time-lapse" | A video of your project being built, one request at a time, ready to share |
| "Remix requests 1, 4 and 7" | **Remix** builds a new version of your project, in its own folder, from only those |
| "What if we never added the sidebar?" | **What if** makes a separate copy where it never happened |
| "Take me back to after request 5" | **Back** returns the whole project to that moment |
| "Where did my old headline go?" | **Lost** finds the request that removed it, and the exact words |
| "Why is this line here?" | **Why** shows the request that wrote it |
| "Turn this into clean commits" | **Commits** makes one git commit per request, in your words, on a new branch |

Every new chat also starts with a few lines about where you left off.

Changed your mind? "Put it back" works too. Everything that changes your project can be undone, including an undo.

## Install

Your project doesn't have to use git. If it does, your last 50 commits are brought in, so you can look back right away.

In your project:

```bash
npx github:Siddardha-CH/undothat install
```

This sets up whichever of Claude Code, Codex and Cursor your project uses, or Claude Code if it finds none. To choose, add `--claude`, `--codex` or `--cursor`. Codex then asks you to trust the hooks: run `/hooks`.

For every project at once, in Claude Code, use the plugin instead:

```bash
claude plugin marketplace add Siddardha-CH/undothat
```

```bash
claude plugin install undothat@undothat
```

Restart your agent and work as usual.

| Agent | Status |
|---|---|
| Claude Code | Tested with live agents |
| Codex | Recording, Autopilot and recap tested in the real program (0.180), with a simulated model |
| Cursor | Tested with messages in the format a community package describes, also with parallel agents, but not yet in the real program. Autopilot and Heal don't show messages there: ask for the Autopilot status |
| Mac and Windows | Every version is tested automatically on both, but no person has used it on Windows yet |

## X-ray: who made this?

Press **X-ray** in the live app. Your page is painted in colours, one for each request. Point at a button and read, in your own words, the request that made it, who changed it later, and who styled it. Click, and undo it right there.

It works on plain pages and on running apps. It finds the code behind what you see, then follows it back through the history, also when it was moved, renamed or put in another file. **Save picture** makes the image above from your own page. It needs Chrome, Edge, Brave or Chromium.

Nothing is added to your project: the script that sees the page only goes into the separate copy.

**How often is it right?** Agents built four apps it had never seen (plain HTML, React, Preact and Vue, six requests each). For every heading, text, button and table we checked its answer against the real page at every moment. On the first attempt it was right for 136 of 140. The four misses were all reworded text. (14 more parts had no text of their own, so our check could not grade them.) Before that we improved it on four other apps: Next.js, Vue, Svelte and Flask. When it isn't sure, it says "Probably", or that it can't tell.

It can't see inside pictures, canvases or text that comes from a database. For those it names the part of the page they sit in.

## Switches: turn requests off and on

Every request you made gets a light switch. Turn "dark theme" off and your running app changes in front of you. Turn it back on. Try any mix, then press **Keep it like this**. Until then, your project isn't touched.

If newer work is built on a request, it says so, and offers to turn off both when that works.

![Switches: a list of requests with on and off switches beside the running website](docs/switches.webp)

## Live: your app, at every moment

![The live app: a bakery website with its history of requests along the bottom](docs/live.webp)

Drag along the bottom and your project goes back in time in front of you.

- **Plain websites** just appear.
- **Apps** run for real. Tell it how you start yours, for example `npm run dev`. One separate copy runs, and the files change underneath it as you move. With a small React and Vite app, each step took well under a tenth of a second. Servers without automatic reload are restarted at each step. Your own app can stay open: the copy uses a different port.
- **Tried with** React, Preact, Vue and Svelte (all with Vite), Next.js 15 and 16, Flask, Django, and a plain Node server.
- **Compare** shows your app with and without one request, side by side, both running.
- **Undo**, go back, remix or heal with a click.

**Time-lapse** turns the same history into a video. It photographs every moment with the Chrome, Edge, Brave or Chromium you already have, glides to the part of the page that changed, and saves an MP4 or WebM. It shows your requests and pages, so watch it before you share it.

## Several agents, one folder

Run three agents side by side in the same project. UndoThat notes who changes what, and when they are done it writes the history as if they had worked one after the other. So you can undo one agent's work and keep the others'.

We ran three agents at the same time on the same website, three times. All three edited the same files. Each agent's work was told apart every time, and undoing one left the other two alone.

## Autopilot and Heal

Turn Autopilot on once with your test command. It speaks up only when something changes:

```
BROKEN by #2 "Make total() return pennies"
  python3 test_price.py
Tested: it passed right before this request. Say "undo it" to take only this request back, or "fix it" to keep it.
```

It also catches the sneaky case, where the tests pass only because the request rewrote them.

Heal is built so it can't cheat. Edits to your tests, or to how they run, are thrown away. If the fix works by taking back what you asked for, it says so. If your test and your request contradict each other, it tells you that instead of picking a side. Say "turn on self-healing" to have it start by itself after a break. It uses your own agent, on your plan.

## Does it understand people?

We gave agents questions they had never seen, the way people really type: "hey can u remove that dark thing u did", "actually undo the footer. wait no, the notice", "dark theme hata do, baaki sab rehne do". On the first attempt they did the right thing in 21 of 24 runs (Haiku 13 of 16, Opus 8 of 8). One miss was Haiku asking for confirmation first. The other two led to a fix: you can now change your mind in the same message.

Later, on a different project and again with new questions, they got 16 of 16 on the first attempt.

Try it: `UNSEEN=1 node bench/plain-words.mjs haiku opus`.

## Culprit on real projects

We replayed 25 real commits from each project as requests, hid a bug in one, and ran the project's own tests:

| Project | Found the right one | Time |
|---|---|---|
| Express | Yes | 10.7 s |
| Flask | Yes | 9.4 s |
| Click | Yes | 10.2 s |

Measured with all three running at once on a small cloud machine. The script is `bench/real-projects.mjs`.

## Commands

`node ~/.undothat/undothat.mjs` lists them all. The main ones are `list`, `undo 3`, `live`, `culprit "npm test"`, `heal`, `remix 1 4 7` and `autopilot on "npm test"`.

## How it works

1. When you send a request, and again when the agent finishes, a hook saves a snapshot of your project in a private git store, `.undothat/`.
2. Undoing request 3 merges "the project before 3" into the project as it is now, so later work stays.
3. If later work changed other words on the same lines, both changes are kept and you are told where to look. Values such as numbers and colours are never mixed.
4. If later work was built on the very same words, your agent gets the exact old changes and untangles them.

No dependencies, and no network calls of its own. In the projects we tried, with up to 5,000 files, a request took about a tenth of a second longer. With 92,000 files it was about half a second, after 6 seconds for the first snapshot.

## Good to know

- **Your git is never touched.** Only Commits writes to it, on a new branch, when you ask.
- **Your code stays on your computer.** So do your request texts. The live page can only be opened from your computer, with a secret address.
- **Secrets are left out.** Files git ignores, and usual secret files such as `.env` and `*.pem`, are never saved, so changes to them can't be undone. When your checks or app run in a temporary copy, `.env` files are linked into it so they work. A password pasted into normal code is saved like any other line.
- **All or nothing.** If your computer dies halfway through an undo, your project is put back as it was the next time you use UndoThat. We stopped it at 180 random moments to check, and tried it with a full disk.
- **It never overwrites a file it hasn't saved.** If an ignored file is in the way of an undo, it stops and tells you.
- **Not saved:** new files over 50 MB, and changes inside git submodules.
- **A history only works on the computer that made it.** One that arrives inside a downloaded project is ignored, because it could be a trap. To move your own to another computer, copy the project with its `.undothat` folder and run `trust` there.
- **Only files can be undone.** Not pushed commits, databases, deployments or installed packages.
- **Copies use your installed packages.** If an old moment needs different versions, it may not run.
- **Autopilot runs your command by itself**, without asking each time, including any test code your agent wrote. Use it on projects you trust. Checks must take under 45 seconds in total, and run in a clean copy without most ignored files.
- **Several agents at once** in one folder are told apart in Claude Code, and in Cursor by its file edits, unless they change the very same words. Then those requests are marked as shared. Edits you make by hand while two agents work may be counted as theirs.
- **The last 200 requests** are kept.

To remove it, run `node ~/.undothat/undothat.mjs uninstall` in your project.

## Tests

```bash
npm test
```

This includes random projects with random edits, checked to come back byte for byte. For more of them: `RUNS=500 npm test`. It also pulls the plug halfway through an undo, again and again: `PULLS=100 npm test`.

MIT license.
