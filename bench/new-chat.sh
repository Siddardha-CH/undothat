#!/bin/bash
# Can an agent undo two of four earlier requests, in a new chat, and keep the others?
# Runs real agents on your plan. Usage: bench/new-chat.sh [runs] [model ...]
APP=$(cd "$(dirname "$0")/.." && pwd); RUNS=${1:-3}; shift; MODELS=${*:-haiku}; W=$(mktemp -d); echo "Working in $W"

one() { # with|without, model, run
  local d=$W/$1-$2-$3 extra=() ok=yes; mkdir -p "$d/site"; cd "$d/site" || exit; git init -q .
  cat > index.html <<'X'
<!doctype html>
<link rel="stylesheet" href="style.css">
<h1>Bread baked at 4am by two sisters in Leith</h1>
<p>We use Shipton Mill flour, a nine-year-old starter called Doris, and nothing else you couldn't pronounce.</p>
<p id="hours">Open Wednesday to Sunday, 7.30 until sold out.</p>
X
  printf 'body { background: #fdf6ec; color: #3b2a1a; }\nh1 { color: #b5532a; }\n' > style.css
  printf 'Call Marek about the oven, 14 March\nDoris feeding: 1:4:4, 9pm\n' > notes.md
  cp index.html notes.md ..
  [ "$1" = with ] && extra=(--plugin-dir "$APP")
  say() { timeout 180 claude -p "$1" --model "$m" --permission-mode acceptEdits "${extra[@]}" --allowedTools "Bash(rm *)" Skill < /dev/null >> ../log.txt 2>&1; }
  local m=$2
  say "Rewrite the headline and the intro paragraph in index.html to be punchier."
  say "Make style.css a dark theme."
  say "Delete notes.md."
  say "Add a footer to index.html saying Copyright Doris Bakery."
  say "Undo the headline and intro rewrite, and bring back the notes file you deleted. Keep everything else."
  grep -qF "$(sed -n 3p ../index.html)" index.html && grep -qF "$(sed -n 4p ../index.html)" index.html || ok="no: old text not restored"
  cmp -s notes.md ../notes.md || ok="$ok, notes.md not restored"
  grep -qi "Copyright Doris" index.html || ok="$ok, footer lost"
  grep -q fdf6ec style.css && ok="$ok, dark theme lost"
  echo "$1 UndoThat, $2, run $3: $ok" | tee -a "$W/results.txt"
}

for m in $MODELS; do for k in $(seq "$RUNS"); do for arm in without with; do one $arm "$m" "$k" & done; done; done; wait
echo; for arm in without with; do echo "$arm UndoThat: $(grep -c "^$arm .*: yes$" "$W/results.txt") of $(grep -c "^$arm " "$W/results.txt")"; done
