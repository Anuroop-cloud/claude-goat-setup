# claude-goat-setup: GOAT slim

A small Claude Code setup that saves tokens without lowering quality: one session builds, tests and fixes; cheap Haiku helpers do only noisy, self-contained jobs; Opus reviews once, and only when the change is risky.

> **Status (15 Dec 2026):** slim is tested by 47 automated tests (CI on Linux, Windows and macOS). It has **not yet been run in a real Claude Code build**. Round 4 of [orchestrator-comparison](https://github.com/Anuroop-cloud/orchestrator-comparison) is the first real test. Any saving below is a design goal, not a result.

## Why slim replaced v2 and v3

Round 3 built the same task twice: plain Opus cost $0.645 (279k tokens); GOAT v3 (Sonnet router, planner, implementer, Haiku tests, two Opus reviews) cost $1.579 (1.61M tokens), 2.45x more, for one extra fuzz case passed. Published work points the same way: multi-agent setups use many times more tokens than one agent, and coding splits into parallel parts less well than research does. So slim cuts what cost the most and keeps what caught bugs:

| Removed (cost, little gain) | Kept or added (cheap, catches bugs) |
|---|---|
| Sonnet router in front of every task | One main session, model chosen once per task |
| Planner, implementer, debugger, doc-writer, researchers, synthesizer, security-reviewer | Spec-to-tests first: a test for every case the spec names |
| Task folders, report files, the edit gate and the review gate | A test-output hook: full log on disk, failures shown verbatim, only passing noise cut |
| Two review passes on every heavy task | One Opus review, only on risky changes, from a single review pack (spec + full diff + verbatim tests); a second only if the first found a blocker |
| | HANDOFF.md with failures marked checked or guessed, then /clear |

## What it installs

| Part | What it does |
|---|---|
| `rules/routing.md` | The CLAUDE.md block (under 400 words): model choice, risk list, how to build, when to review, handoff |
| `agents/explore.md` | Explore override pinned to Haiku, read-only search |
| `agents/test-runner.md` | Haiku fallback for test output too long to read; copies failures verbatim, never diagnoses |
| `agents/reviewer.md` | Opus high, read-only; reads one review pack, reports blocking issues with the spec sentence quoted |
| `skills/goat-handoff` | HANDOFF.md template: goal, state, files, changes, failures (checked or guess), test command, next step |
| `hooks/session-start.js` | SessionStart: logs the goat commit and a fingerprint of every installed file (stderr only, nothing added to Claude's context) |
| `hooks/test-wrap.js` | PreToolUse on Bash: routes plain test commands (`pytest`, `python -m pytest`, `node --test`, `npm test`, or the exact `.claude/test-command`) through goat-run. Commands with pipes, quotes or `&&` are left alone. `GOAT_TEST_WRAP=off` turns it off. Fails open |
| `hooks/agent-guard.js` | PreToolUse on Agent: logs launches; blocks ones that would run on the parent model (general-purpose, Plan, forks). `GOAT_GUARD=off` bypasses |
| `hooks/agent-served.js`, `hooks/log-subagent.js` | Log the model that actually served each subagent and warn on a mismatch (issue #43869) |
| `hooks/check.sh` | Stop: blocks stopping once while `.claude/test-command` fails in a dirty repo |
| `bin/goat-run.js` | Test wrapper: saves `.goat/logs/test-N.log`, passes the exit code through, prints exit code, counts and log path first. Cuts long output only past 1,500 lines and says so |
| `bin/goat-review-pack.js` | Writes `.goat/review/pack-N.md`: spec, full diff from the first commit (with new files), and a fresh, unfiltered test run |
| `bin/goat-usage.js` | Tokens by model, main vs subagents, served-model mismatches |
| `settings/` | Hook entries; spawn depth 1, no forks. **No main model is set** |

## Install

Requirements: a recent Claude Code, `node` 18+, `git`. On Windows, Claude Code runs hooks with Git Bash.

### Into one project (recommended for trying it)

```bash
git clone -b goat-slim https://github.com/Anuroop-cloud/claude-goat-setup goat
node goat/scripts/goat.js install --project /path/to/repo --test-command "python -m pytest -q"
```

This writes only `/path/to/repo/.claude/` and adds `.claude/`, `.goat/` and `HANDOFF.md` to that repo's `.git/info/exclude`. Your `~/.claude` is not touched. Installed files contain no absolute paths (hooks use `${CLAUDE_PROJECT_DIR}`), so the same goat commit gives byte-identical files in any folder on any OS.

**Important:** Claude Code merges hooks from user and project settings, and loads your user agents, skills and CLAUDE.md too. To run a project with slim and nothing from `~/.claude`, start it with:

```bash
CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 ENABLE_CLAUDEAI_MCP_SERVERS=false \
  claude --setting-sources project,local --strict-mcp-config
```

`--setting-sources project,local` leaves out the user source (`~/.claude` settings, hooks, agents, skills, CLAUDE.md). Managed policy and `~/.claude.json` still load.

### Into ~/.claude (every project)

```bash
./install.sh --dry-run && ./install.sh        # or .\install.ps1
```

Upgrading over v2 or v3 removes their agents, the goat-research skill, goat-task, the edit and review gates and their `settings.json` entries, and the router `model` GOAT set (only if you haven't changed it since). Everything changed is backed up to `backup-goat-<timestamp>/`.

## Verify it is really this version

```bash
node goat/scripts/goat.js manifest --test-command "python -m pytest -q"     # expected files, hashes, fingerprint
node goat/scripts/goat.js verify --project /path/to/repo --test-command "python -m pytest -q"
```

`verify` exits 1 and lists every missing, different or extra file (for example a leftover `agents/planner.md`), and a goat commit in `.goat-install.json` that differs from the checkout. In a session, the SessionStart hook prints `GOAT slim commit <c> mode project fingerprint <fp> files <n>` and logs it to `.goat/routing-log.jsonl`. With `claude -p --output-format stream-json --include-hook-events`, the `system/init` event lists the loaded agents and skills, and the SessionStart hook event carries that line.

## Uninstall

`node scripts/goat.js uninstall --project /path/to/repo`, or `./uninstall.sh` for `~/.claude`. It removes only what it installed and you haven't edited (unless `--force`). Backups stay.

## Known limitations

- **Not yet run end to end.** Hooks are tested against sample inputs shaped like the documented payloads.
- **The model rule is guidance.** The user or command line picks the model; the rule says which to pick.
- **test-wrap only sees simple test commands.** Anything with shell syntax runs unwrapped, with the normal output.
- **Only local Claude Code.**

## Repo layout

```
agents/               Explore, test-runner, reviewer
skills/goat-handoff/  HANDOFF.md protocol
hooks/                session-start, test-wrap, agent-guard, agent-served, log-subagent, check.sh, goat-lib
bin/                  goat-run, goat-review-pack, goat-usage
rules/routing.md      the CLAUDE.md block
settings/             hook entries and env defaults
scripts/goat.js       install, uninstall, manifest, verify
templates/            per-project CLAUDE.md example
test/                 node:test suites (temp dirs only)
```

Run the tests with `node --test test/*.test.js`. v2 and v3 are on `main` and `goat-v3`.

### Why these models

```mermaid
xychart-beta
    title "Cost per solved task, SWE-bench Pro subset (478 problems)"
    x-axis ["Sonnet 5.5 high", "Opus 5.5 low", "Opus 5.5 medium"]
    y-axis "USD per solved task" 0 --> 0.25
    bar [0.11, 0.12, 0.22]
```

| Model | Effort | Solved | Cost | Run |
|---|---|---|---|---|
| Sonnet 5.5 | high | 87.6% | $0.11 per solved task | 478 problems |
| Opus 5.5 | low | 87.4% | $0.12 per solved task | 478 problems |
| Opus 5.5 | medium | 92.8% | $0.22 per solved task | 478 problems |
| Opus 5.5 | high | 95.5% | $0.30 per solved task | 463 problems |
| Fable 5.2 | high | 96.3% | $1.39 per solved task | 463 problems |

On a defect-search task too big for one context window, Opus 5.5 with Sonnet 5.5 subagents scored like Opus alone (F1 0.831 vs 0.827) for 31% less cost. Haiku 5.5 subagents dropped F1 to 0.677. That is why slim keeps Haiku away from writing and judging code.

Source: Anthropic, [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence), as recorded for v1 in Dec 2026. Vendor benchmark, not this repo's measurements.

## Credits

Based on the "Model Routing Playbook" by @donimas. v1 added escalation and the test gate, v2 rule-based tiers and served-model checks, v3 task files and the review gate. Slim keeps the checks and drops the tiers.

## License

MIT
