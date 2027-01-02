---
name: undothat
description: This project's full history of past requests, including other chats and work never committed to git. Check it before you say there is no history. Use it for any question about how the project got this way ("which request removed that sentence?", "where did my headline go?", "why does this line exist?", "when did we add this?"); to undo or take back one earlier change and keep the rest ("undo the dark mode thing", "bring back the file you deleted"); when something that used to work is broken ("login stopped working", "what broke this?"); to see the project without a change ("what if we never added X?"); to build a new version from only the requests they pick ("remix 1, 4 and 7", "a version with just the good parts"); to be warned as soon as a request breaks something ("turn on autopilot", "tell me when something breaks"); or for a story or recap of what was built.
argument-hint: "[what to undo, find or explain]"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" list*) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" show *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" undo *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" redo *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" whatif *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" remix *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" lost *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" why *) Bash(node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" story)
---

Every request in this project was recorded, with the project before and after it. The user said: $ARGUMENTS

Run commands from the project folder as `node "${CLAUDE_PLUGIN_ROOT}/undothat.mjs" <command>`:

| The user wants | Command |
|---|---|
| to undo one or more things | `list`, then `undo <number> --agent` for each, newest first |
| to see what an undo would do first | `undo <number> --preview` |
| to know what broke something | `culprit "<command>"` |
| something undone back again | `redo <number> --agent`, with the number of the original request |
| to find missing text or code | `lost "<exact text>"` |
| to know why a line is there | `why <file> <line>` |
| to try the project without a change | `whatif <number> [<number> ...]` |
| a new version from only some requests | `list`, then `remix <number> [<number> ...] --agent` |
| to be told when a request breaks something | `autopilot on "<command>"`, `autopilot`, `autopilot off` |
| a broken check fixed safely | `heal`, then `heal take --agent` if they want it |
| everything back as it was at some moment ("before we added X", "yesterday morning") | `list`, then `back <number> --agent`, or `back <number> --before --agent` for the moment before it |
| clean git commits from past requests | `commits [branch]` |
| to see and click through it all, point at a part of the page to see which request made it ("who made this button?"), turn requests off and on, run the app at an old moment, or make a picture or time-lapse video | `live --background`, then give them the address. The buttons are "X-ray", "Switches", "Run my app" and "Time-lapse" |
| a recap to look at or share | `story` |

Run `list` before you choose any number: what you were told at the start of the chat is only the latest few. "Undo X" takes back X and keeps what came later. "Go back to before X" also takes away everything later, which `back` does in one step. Don't remove things by hand when a request can be undone.

Don't use git checkout, reset, revert or stash for any of this: they can destroy other work.

## Undo

1. Match the user's words to a request in `list`. `show <number>` prints its exact changes. If two fit equally well, or none does, ask. If a feature took several requests, undo each, newest first.
2. If `undo` says NOT FINISHED, newer work was built on top. Edit the files it names: use the diff it prints to remove that feature completely, including where newer work uses it, and leave other newer work alone.
3. If it says LOOK HERE, read those lines and make sure they still make sense.
4. Check the code still runs. Say in one or two sentences what is gone, what was kept, and anything you had to decide.

To bring something back, `redo` it. Only project files can be undone, not pushed commits, databases, deployments or installed packages. Say so if the request did any of those.

## Culprit

1. You need a command that fails now because of this exact problem and passed when it worked. Use an existing test if one fits. Otherwise write a tiny check script in a temporary folder outside the project, and give its full path. It runs in the root of a clean copy of each old version, so use relative paths for project files, and make it work even if newer files are missing.
2. Run `culprit`. It tries old versions, names the request, and tests a copy with only that request removed.
3. If it says only one file matters, offer `undo <number> --only <file> --agent`, which keeps the rest of the request.
4. Tell the user which of their requests did it, in their own words, and why the change broke it. Don't undo yet: offer to undo it, or to fix the bug and keep the feature.

## Remix

1. Match what they want to request numbers with `list`. Undone requests can be chosen too: they come back in the remix. Don't pick requests that undo others.
2. `remix ... --agent` makes a new folder next to the project. The project itself stays as it is. If they also want edits they made by hand, add `--mine`.
3. If it says NOT FINISHED, edit the files it names in the new folder, using the diffs, so each chosen feature works without the ones left out.
4. Try it, then say where it is, what is in it, and anything you had to adapt.

## Heal

`heal` (or `heal "<command>"`) has an agent fix a failing check in a separate copy, without touching tests, and can take a few minutes. Show the user the result. If it says LOOK FIRST, the fix works by taking back what they asked for: explain that choice plainly. `heal take` applies it, only when they say so.

## Autopilot

It runs the user's checks after every request that changes files, and tells them which request broke one.

1. Use the project's own fast test command. It must pass now and finish in under 45 seconds. If there are no tests, offer to write a few tiny check scripts for what the user cares about most, in `.undothat/checks/`, and pass the full path.
2. Tell the user the exact command before turning it on: from then on it runs by itself, without asking.
3. When Autopilot reports a break and the user says "undo it", undo that request. If they say "fix it", fix the code and leave the checks and tests alone.
