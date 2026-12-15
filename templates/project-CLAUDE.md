<!-- Copy into a project's CLAUDE.md and edit. The GOAT slim block holds the
     general rules; this file only adds what is specific to this project.
     Keep it short: the main session reads it on every turn. -->

## Project notes for GOAT slim

### Always on the risk list here (Opus, one review)
- Anything that touches tenant, portal, report or user scoping (queries, filters, auth middleware).
- Migrations and any delete or bulk update of stored records.
- Auth, sessions, tokens, secrets handling, file upload parsing.
- Background job retries and anything that must be idempotent.

### Tests
- Command: the one command that runs the suite goes in `.claude/test-command` (the installer's `--test-command` writes it), e.g. `pytest -q` or `npm test --silent`.
- Run it as a plain command. The test-wrap hook keeps the full log in `.goat/logs/` and shows every failure verbatim. The exit code decides PASS or FAIL.
- Slow suites: name a fast subset here (e.g. `pytest -q tests/unit`) and say when the full suite must run.

### Do not touch without asking
- `infra/`, production config, `.env*`, anything under `migrations/` that already shipped.
