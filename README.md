# /wolf

**An on-demand Claude Code command: Sonnet builds, Haiku searches and runs tests, and one Opus review checks the diff, only when you ask for it.**

[![ci](https://github.com/Anuroop-cloud/claude-goat-setup/actions/workflows/ci.yml/badge.svg)](https://github.com/Anuroop-cloud/claude-goat-setup/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-orange)

Type `/wolf <task>` and, for that session only, a fixed procedure loads. Without it nothing changes: a plain session, no extra rules, hooks or CLAUDE.md text.

## Why

I tested several multi-model setups against plain single-model runs on the same task. Orchestration cost more than a single model did, and it did not pass more tests. What was worth keeping was narrow:

- **Sonnet stays the builder.** One model holds the whole task in context.
- **Haiku does the cheap, mechanical work:** read-only code search and running tests (failures returned verbatim, never summarized).
- **Opus appears twice at most:** one review of the final diff, and a fixer if the tests fail twice.

`/wolf` is that shape and nothing more. It only runs when you type it.

## How `/wolf` works

```mermaid
flowchart TD
    A["/wolf task"] --> B["Haiku scout<br/>searches the code"]
    B --> C["Builder: Sonnet<br/>or Opus if you chose it<br/>tests first, then code"]
    C --> D["Haiku wolf-tests<br/>runs the tests<br/>failures returned verbatim"]
    D -->|tests fail| E{"failed<br/>twice?"}
    E -->|no| C
    E -->|yes| F["Opus wolf-fixer<br/>fixes from the verbatim failures"]
    F --> D
    D -->|tests pass| G["Opus wolf-reviewer<br/>one review of the diff<br/>since task start"]
    G -->|blocking issues| H["Builder fixes once<br/>wolf-tests reruns"]
    H --> I
    G -->|no issues| I["Commit<br/>never pushes"]
    I --> J{"session<br/>getting long?"}
    J -->|yes| K["Write HANDOFF.md<br/>then /clear"]
    J -->|no| L(["Done"])
    K --> L
```

1. **Search: Haiku.** `wolf-scout` finds code (read-only).
2. **Build: Sonnet**, or Opus if you picked it for a hard task. The builder writes the tests first, then the code.
3. **Test: Haiku.** `wolf-tests` runs the tests through `wolf-run` and returns the exit code and every failure **verbatim**. The full log is saved in `.wolf/logs/`. The skill tells the builder never to run the suite itself.
4. **Escalate: Opus.** If the same tests fail twice, `wolf-fixer` (Opus) gets the verbatim failures and fixes them in the same session.
5. **Review: Opus, always.** When the tests pass, one `wolf-reviewer` pass reads a review pack: your task text, the full diff since the task started, and a fresh unfiltered test run. This is a fixed rule in the skill, not the builder's judgment. On blocking issues the builder fixes once, tests rerun, then it commits.
6. **Long session.** The builder writes `HANDOFF.md` (goal, status, files, changes, what failed and why, test command, next step) and you run `/clear`.

The model choices are real settings: each agent file sets `model:` in its frontmatter (`haiku`, `haiku`, `opus`, `opus`). The skill does not pin the builder, so it runs on whatever model your session uses.

## Results

Task r4, graded by the same hidden tests, fuzz cases and spec checks. Costs are API list prices computed from the session transcripts, not what a plan bills.

| Setup | Cost | Wall time |
|---|---:|---:|
| Sonnet alone | **$0.358** | 113 s |
| Sonnet + Opus review | **$0.778** | 253 s |
| Plain Opus | **$0.858** | 221 s |
| Old "slim" setup on Opus | **$1.232** | 315 s |
| Opus + separate review | **$2.069** | 527 s |

All five passed **91/91** hidden tests, **5/5** corrupted-file tests and **40/40** spec checks, so this table shows cost, not quality. One run each. The harness and raw files are in a private repository, so the numbers cannot be re-run from here.

### What this does and doesn't show

- **One run per setup, one task.** It shows what happened on this task. It is not a general saving.
- **`/wolf` itself has not been benchmarked.** It is modelled on the "Sonnet + Opus review" run. It adds the Haiku test-runner and the escalation path, which that run did not use.
- **Nothing verifies which model served each helper.** The agent files request a model; check with `/agents` or the session transcript.

## Quick start

**Prerequisites:** [Claude Code](https://code.claude.com) (recent), `node` 18+, `git`. On Windows, Claude Code uses Git Bash, which the skill's shell steps need. Works on macOS, Linux and Windows.

```mermaid
flowchart LR
    R[("this repo")] --> P["Plugin (recommended)<br/>/plugin marketplace add + install"]
    R --> C["Copy installer<br/>node scripts/wolf.js install"]
    P --> P2["command: /wolf:wolf<br/>agents: wolf:wolf-scout, ..."]
    C --> C2["command: /wolf<br/>files copied into ~/.claude"]
```

Use one path, not both: you would get two copies.

### 1. Install as a plugin (recommended)

In Claude Code:

```
/plugin marketplace add Anuroop-cloud/claude-goat-setup
/plugin install wolf@wolf
```

Or from a shell:

```bash
claude plugin marketplace add Anuroop-cloud/claude-goat-setup
claude plugin install wolf@wolf
```

Update later with `/plugin marketplace update wolf`.

### Alternative: copy installer

Installs as plain `/wolf`. Writes four agents and one skill folder into `~/.claude` (or `$CLAUDE_CONFIG_DIR`); it does not touch CLAUDE.md, hooks or env.

macOS / Linux:

```bash
git clone https://github.com/Anuroop-cloud/claude-goat-setup wolf && cd wolf
node scripts/wolf.js install --dry-run       # shows what would change, writes nothing
node scripts/wolf.js install --backup-all    # backs up your agents, skills, hooks, CLAUDE.md, settings.json first
```

Windows (PowerShell):

```powershell
git clone https://github.com/Anuroop-cloud/claude-goat-setup wolf; cd wolf
node scripts\wolf.js install --dry-run
node scripts\wolf.js install --backup-all
```

`./install.sh` and `.\install.ps1` are wrappers for the same command. The installer never overwrites a file of yours silently: if a file with the same name exists it stops, lists it and changes nothing. `--force` replaces it after copying it to `~/.claude/backup-wolf-<timestamp>/`. Every file it changes is copied there first.

### 2. Use it

Open Claude Code in a git repository, pick your model (Sonnet by default; `/model opus` for a hard task) and type the task:

```
/wolf:wolf add a --json flag to the export command, with tests
```

With the copy installer the command is `/wolf`. It only runs when you type it; the model cannot start it. It commits to the current branch when done and never pushes.

### 3. Uninstall / restore

```
/plugin uninstall wolf@wolf
```

For the copy installer:

```bash
node scripts/wolf.js uninstall    # removes only the files /wolf installed
```

To restore a file, copy it back from `~/.claude/backup-wolf-<timestamp>/` (same relative path). Backups are never deleted by the installer.

Other installer options: `--set-model sonnet` sets your default model; `--remove-goat` first removes an older GOAT setup (v1 to slim) as recorded in its `.goat-install.json`. `node scripts/wolf.js verify` checks the installed files against this repo.

## What is in the repo

```
.claude-plugin/                plugin.json + marketplace.json (the plugin)
skills/wolf/SKILL.md           the procedure (user-typed only: disable-model-invocation)
skills/wolf/bin/wolf-run.js    test wrapper: full log on disk, exit code first, failures never shortened
skills/wolf/bin/wolf-review-pack.js   spec + diff since .wolf/base + fresh test run, for the reviewer
agents/wolf-scout.md           Haiku, read-only search
agents/wolf-tests.md           Haiku, runs tests, copies failures verbatim
agents/wolf-reviewer.md        Opus (high), read-only, blocking issues only
agents/wolf-fixer.md           Opus, used only after two failed test runs
scripts/wolf.js                install, uninstall, verify
test/                          node:test suites, temp dirs only: node --test test/*.test.js
```

## Known limits

- The four agent descriptions are visible in every session (a few lines in the subagent list), because Claude Code loads agents globally. Their prompts only run if called.
- A skill cannot change the session's model. "Switch to Opus" is done by delegating the fix to the Opus `wolf-fixer`, which starts with the failure output and not the builder's context.
- The old slim hooks (served-model check, test-command rewrite, stop gate) were removed: they were always on.
- Only local Claude Code, only git repos.

## History

Round 3: plain Opus $0.645 vs GOAT v3 $1.579 (one task, one run each). v2 and v3 are on `main` history and the `goat-v3` branch. "slim" (branch `goat-slim`) is replaced by `/wolf`. Based on the "Model Routing Playbook" by @donimas.

## License

[MIT](LICENSE)
