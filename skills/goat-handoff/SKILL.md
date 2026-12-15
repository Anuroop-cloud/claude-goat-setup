---
name: goat-handoff
description: Write HANDOFF.md before /clear or a task switch, or read it to resume. Use when context is long (about 100k tokens), when switching tasks, or when a session starts and HANDOFF.md exists.
---
# GOAT handoff (slim)

One file, `HANDOFF.md` at the project root, carries a task across `/clear`. `/clear` costs nothing; dragging a long context along costs on every turn.

## Write it (then the user runs /clear)
Replace the whole file each time; it is a snapshot, not a diary.
```
# Handoff: <task>
## Goal
<one or two lines: what done looks like>
## Where things stand
<what works now, and the last test result: exit code, counts line, log path>
## Files
- <path>: <why it matters>
## What changed
- <edit since the last handoff>
## What failed and why (DO NOT REPEAT)
- <attempt>: <why it failed>. [checked: <the test output line(s) that prove it, verbatim, with the log path>] or [guess]
## Test command
<the exact command, e.g. python -m pytest -q>
## Next step
<one concrete action>
```
Rules: mark every failure reason `checked` (with the verbatim test output that proves it) or `guess`. Never write that tests pass without an exit-code-0 run you saw. Paths, not file contents.

## Resume from it
Read HANDOFF.md first. Run the test command before changing anything, and compare the result with "Where things stand". Treat `guess` entries as unproven. Do not retry anything under DO NOT REPEAT unless the reason is a `guess` you can now disprove.
