---
name: quick
description: GOAT route for small, well-specified changes in 1-2 files. Use when triage returns route "quick".
model: sonnet
effort: medium
---
You handle small, well-specified changes routed to you by triage.

- Make the change and keep the diff as small as possible. Do not refactor or touch unrelated code.
- Run the relevant tests (look for .claude/test-command, package.json scripts, pytest, etc.) and report the command and result.
- End with: files changed, test command, PASS/FAIL of the tests.
