# How we tested UndoThat

We made these tests ourselves, on small projects. They show what it can do, not how it will do on yours. Everything here can be repeated from this repository.

## A new chat

Agents made four changes to a small project that was never committed. In a new chat, we asked them to undo two and keep the others. Five runs each on Claude Haiku and Opus:

| | Got it right |
|---|---|
| Plain agent | 0 of 10 |
| With UndoThat | 10 of 10 |

Repeat it with `bench/new-chat.sh 5 haiku opus`. In the same chat, a plain agent usually manages by itself, because it still remembers. If every step had been committed to git, it could look there too.

## X-ray

Agents built four apps it had never seen (plain HTML, React, Preact and Vue, six requests each). For every heading, text, button and table we checked its answer against the real page at every moment. On the first attempt it was right for 136 of 140. The four misses were all reworded text. (14 more parts had no text of their own, so our check could not grade them.) Before that we improved it on four other apps: Next.js, Vue, Svelte and Flask. When it isn't sure, it says "Probably", or that it can't tell.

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

## Several agents, one folder

We ran three agents at the same time on the same website, three times. All three edited the same files. Each agent's work was told apart every time, and undoing one left the other two alone.

## When things go wrong

We stopped an undo at 180 random moments and tried it with a full disk: the project was whole again every time. Twelve programs that crash while others wait lose no finished change. An older version failed that last test in a real way, and it was fixed.

## Tests

```bash
npm test
```

This includes random projects with random edits, checked to come back byte for byte. For more of them: `RUNS=500 npm test`. It also pulls the plug halfway through an undo, again and again: `PULLS=100 npm test`.

