---
name: goat-handoff
description: GOAT handoff protocol. Use when starting a T1+ task or R3 research, delegating to a GOAT agent, or writing a report. Task folder layout, report format, test-result rules.
---
# GOAT handoff protocol

Full context lives in files. A file costs tokens only when someone reads it, so detail goes on disk and the chat carries pointers.

## Task folder
`node "{{GOAT_BIN_DIR}}/goat-task.js" new <slug> --goal "..." --tier T2` creates the folder below. For T2, then run `goat-task size <slug>` (add `--spec <file>`, `--files N`): it applies the v3 planner rule and writes `Planner: yes|no` into task.md.
```
.goat/work/<slug>/
  task.md        shared brief, read first by every agent, cap ~1,500 words
  reports/       one full report per agent run: implementer.md, reviewer.md, researcher-2.md ...
  logs/          test-<n>.log + test-<n>.json (from goat-task test), diff-<n>.patch (goat-task diff)
```
It also adds `.goat/work/` to `.git/info/exclude`, so nothing here is committed.
The main session fills Goal, Acceptance criteria, Constraints and Do not touch before the first delegation, and passes the folder path in every delegation prompt.

## task.md rules
- Rewrite, don't log: each agent replaces its own section; no running diary.
- Paths, not contents: logs, diffs and reports stay in their files; task.md points to them.
- "Files read" lists path:start-end so the next agent reads those ranges instead of re-exploring.
- Over ~1,500 words: condense old sections, move detail into reports/. `goat-task check <slug>` enforces the cap and the required sections.
- Read only the sections you need. The test runner reads only Goal and the test command.

## Full report (every agent except Explore and researcher-quick)
Write `reports/<agent>[-<n>].md`:
```
# <agent> report: <slug>
Status: DONE | PARTIAL | BLOCKED | PASS | FAIL | NOT RUN
## What I did
## Output            (diff path, plan, notes, verdict: whatever your role produces, in full)
## Reasoning         (why, for anything non-obvious)
## Evidence          (commands run, exit codes, log paths, file:line)
## Unsure or skipped (required: assumptions, unchecked edge cases, skipped steps; "nothing" only if true)
```

## Short summary (what you return to the main session)
```
STATUS: <status>
REPORT: .goat/work/<slug>/reports/<file>.md
SUMMARY: <at most 10 lines>
UNSURE: <count> - <first item, or "none">
```
The UNSURE line is mandatory, so a short summary can never hide that something was skipped.

## Test results
- Only `goat-task test` produces a test result. The exit code decides PASS or FAIL; prose never does.
- Failure lines are copied verbatim with line numbers; the full log path always travels with them.
- Whoever diagnoses reads the full log, not the summary. Exit 127 or no command is NOT RUN, never PASS.

## Readers
- Reviewer and security-reviewer read task.md, every report in full (including Unsure or skipped), the latest diff patch and the latest test JSON. Never a summary alone.
- On a retry, the caller passes the paths of the failing log and the report that triggered the retry; read them in full.
