---
name: wolf
description: Build a coding task with cheap Haiku helpers and one binding Opus review of the final diff. Type /wolf <task> at the start of a task.
argument-hint: <the task, in your words>
disable-model-invocation: true
---
# /wolf: build with helpers, tests and one Opus review

Task: $ARGUMENTS

These rules apply to this task only. The builder is you, on whatever model this session runs (Sonnet by default; Opus if the user picked it). You write the code and the tests. Haiku helpers do the noisy jobs. These rules are fixed. Do not decide that a step is unnecessary, and do not skip one because the task looks small or safe.

Helper agents (each has its model set in its own file; do not pass a `model` argument):
- `wolf-scout`: Haiku. Finds code.
- `wolf-tests`: Haiku. Runs tests and returns the failures verbatim.
- `wolf-reviewer`: Opus. Reviews the final diff.
- `wolf-fixer`: Opus. Used only after two failed test runs.

If /wolf was installed as a plugin, the same agents are named with a prefix (`wolf:wolf-scout`, `wolf:wolf-tests`, `wolf:wolf-reviewer`, `wolf:wolf-fixer`). Pass the name exactly as it appears in the agent list; everywhere below, `wolf-scout` etc. means that agent.

Use no other subagent type: no general-purpose, no Plan, no Explore, no forks.

Scripts live in `${CLAUDE_SKILL_DIR}/bin/`. Call that folder BIN below.

## 0. Start
1. If the task text above is empty, ask the user for it and stop.
2. Run `git rev-parse --show-toplevel`. If this is not a git repo, tell the user and stop. Do not run `git init`.
3. Create `.wolf/` in the repo root and run these (they keep wolf files out of commits and record where the task started):
   `mkdir -p .wolf && grep -qxF '.wolf/' .git/info/exclude 2>/dev/null || echo '.wolf/' >> .git/info/exclude` and the same for `HANDOFF.md`;
   `git rev-parse -q --verify HEAD > .wolf/base || true`
4. Write the task text, exactly as the user gave it, to `.wolf/spec.md`. This is the spec the reviewer reads. Add the project's test command to it once you know it.
5. If `HANDOFF.md` exists in the repo root, read it first and follow "Resume" in section 6.

## 1. Search: Haiku
To find code in a repo you do not know, launch `wolf-scout` with a precise question. Use its paths instead of reading whole files yourself. For one known file, just read it.

## 2. Build: you
1. Tests first. List every case the spec names (each input it says to reject, each limit, each error) and write a test for each before the code.
2. Build in small steps. Find the project's test command (README, package.json, pyproject, Makefile, CI file) and write it into `.wolf/spec.md`.

## 3. Test: Haiku. Always through wolf-tests
Never run the test suite yourself. Launch `wolf-tests` with this as its whole prompt:
`node "BIN/wolf-run.js" -- <test command>` (with BIN replaced by the real path).
It returns STATUS, EXIT CODE, COUNTS, LOG and the failures verbatim. Decide from EXIT CODE and the failure text, never from a summary. If a failure looks cut or unclear, Read the LOG file. Never say tests pass unless you saw `STATUS: PASS` with `EXIT CODE: 0`.

Counting: a test run with any failure is a failed run. Fix and rerun.
- **Two failed runs in a row on the same problem** and you are not on Opus: stop fixing it yourself. Launch `wolf-fixer` with the goal, the verbatim failures, the log path and what you already tried. Then rerun the tests through `wolf-tests`. (The user can also type `/model opus` to continue on Opus in this session; if they have, carry on yourself and skip `wolf-fixer`.)
- If a run fails after `wolf-fixer`, or you are already on Opus and failed twice: stop, write HANDOFF.md (section 6) with the failures and ask the user.

## 4. Review: Opus. Fixed rule, always, once
When `wolf-tests` returns `STATUS: PASS`, run this step. Every time, on every task, however small:
1. `node "BIN/wolf-review-pack.js" --spec .wolf/spec.md -- <test command>` prints the pack path.
2. Launch `wolf-reviewer` with the pack path as its whole prompt.
3. `Verdict: PASS`: go to step 5.
4. `Verdict: FAIL`: fix every blocking issue once, rerun the tests through `wolf-tests`. If they pass, go to step 5 (no second review). If they fail, follow the failure rules in section 3. If a blocking issue is unfixable or contradicts the spec, stop and tell the user instead of committing.
5. Commit.

## 5. Commit
Only after `STATUS: PASS` and a finished review. Commit the work with a clear message on the current branch. Do not add `.wolf/` or `HANDOFF.md` (they are excluded). Do not push. Tell the user: the commit hash, the final test counts line, the review verdict and any unfixed non-blocking points the reviewer listed.

## 6. Long sessions: HANDOFF.md
If the context is long (about 100k tokens, or the session has been compacted), or the user wants to stop, write `HANDOFF.md` in the repo root, replacing the whole file, then tell the user to run `/clear` and start `/wolf` again.
```
# Handoff: <task>
## Goal
<what done looks like, 1-2 lines>
## Status
<what works now; last test result: exit code, counts line, log path>
## Files
- <path>: <why it matters>
## Changes
- <edit made so far>
## What failed and why (DO NOT REPEAT)
- <attempt>: <why>. [checked: <verbatim test output line(s) and log path>] or [guess]
## Test command
<exact command>
## Next step
<one concrete action>
```
Mark every failure reason `checked` (with the verbatim output that proves it) or `guess`. Paths, not file contents.

Resume: read HANDOFF.md, rerun the tests through `wolf-tests` before changing anything, compare with Status, treat `guess` entries as unproven, and do not retry anything under DO NOT REPEAT.
