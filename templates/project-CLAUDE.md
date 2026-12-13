<!-- Copy into a project's CLAUDE.md (or .claude/CLAUDE.md) and edit.
     The global GOAT block in ~/.claude/CLAUDE.md holds the routing rules;
     this file only adds what is specific to this project. Keep it short:
     every agent that reads CLAUDE.md pays for it on every turn. -->

## GOAT project notes

### Always heavy here (T3: planner, security-reviewer, your approval)
- Anything that touches tenant, portal, report or user scoping (queries, filters, auth middleware).
- Migrations and any delete or bulk update of stored records.
- Auth, sessions, tokens, secrets handling, file upload parsing.
- Background job retries and anything that must be idempotent.

### Always light here (T0/T1)
- Copy, docs, comments, test fixtures that add no new behaviour.

### Tests
- Command: put the one command that runs the suite in `.claude/test-command`, e.g. `pytest -q` or `npm test --silent`.
- The test-runner agent runs it through `goat-task test`, which records the exit code, the verbatim failing lines and the full log. The exit code decides PASS or FAIL.
- Slow suites: name a fast subset here (e.g. `pytest -q tests/unit`) and say when the full suite must run.

### Do not touch without asking
- `infra/`, production config, `.env*`, anything under `migrations/` that already shipped.
