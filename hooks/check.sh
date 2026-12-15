#!/usr/bin/env bash
# GOAT Stop hook: blocks Claude from stopping while the repo's tests fail.
# JSON is parsed with node (jq is not installed on this machine).
input=$(cat)
if ! command -v node >/dev/null 2>&1; then
  echo "test gate is OFF (node not found, cannot parse hook JSON)" >&2
  exit 1
fi
active=$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(j.stop_hook_active?"true":"false")}catch(e){process.stdout.write("bad")}})')
if [ "$active" = "bad" ]; then echo "test gate is OFF (could not parse hook input)" >&2; exit 1; fi
[ "$active" = "true" ] && exit 0
cwd=$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(j.cwd||"")})')
if [ -n "$cwd" ]; then cd "$cwd" 2>/dev/null || exit 0; fi
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
cd "$root" || exit 0
[ -f .claude/test-command ] || exit 0
git diff --quiet HEAD 2>/dev/null && [ -z "$(git ls-files --others --exclude-standard -- . ':!.claude' ':!.goat')" ] && exit 0
cmd=$(tr -d '\r' < .claude/test-command)
# goat-run saves the full output under .goat/logs/ and prints the failures
# verbatim with the log path, so nothing is lost to the 200-line tail below.
run="$(cd "$(dirname "$0")" && pwd)/../../goat/bin/goat-run.js"
if [ -f "$run" ]; then out=$(node "$run" 2>&1); rc=$?; else out=$(bash -c "$cmd" 2>&1); rc=$?; fi
[ $rc -eq 0 ] && exit 0
if [ $rc -eq 127 ]; then
  # The test runner itself is missing: that is a setup problem, not failing tests, so do not block.
  echo "test gate: test command not found ($cmd); fix .claude/test-command. Not blocking." >&2
  exit 0
fi
printf '%s' "$out" | tail -n 200 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write(JSON.stringify({decision:"block",reason:"Tests are failing. Fix them before you stop.\n"+s}))})'
exit 0
