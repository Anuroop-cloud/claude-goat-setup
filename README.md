# claude-goat-routing

Model routing for Claude Code: a small, cheap model decides how hard a task is, then hands it to the right model and effort level, and a verifier checks the result before Claude stops.

## What it does

GOAT adds six subagents, a routing section in `~/.claude/CLAUDE.md` and two hooks. Claude handles questions and one- or two-line edits itself. For anything bigger, it asks **triage** (Sonnet, low effort) to classify the task. Triage returns `quick`, `build` or `deep` plus a risk level and the checks to run. The matching worker does the change and ends with a REPORT block (files changed, files read, tests PASS, FAIL or NOT RUN, assumptions, anything left undone), and **verifier** runs the checks and answers PASS or FAIL with a failure type: diligence, capability, environment or none. On FAIL there is one retry, either at higher effort or on the next model up, chosen by that failure type; an environment failure is not retried. A Stop hook keeps Claude from finishing while the repo's tests fail. A SubagentStop hook logs every routing decision so you can see what actually ran.

```mermaid
flowchart TD
    A[You give a task<br/>main session] --> B{Question or<br/>1-2 line edit?}
    B -- yes --> M[Main session does it itself<br/>no subagents]
    B -- no --> T[triage<br/>Sonnet low<br/>reads its MEMORY.md]
    T -->|route: quick| Q[quick<br/>Sonnet medium]
    T -->|route: build| W[build<br/>Opus medium]
    T -->|route: deep| D[deep<br/>Opus high]
    Q --> V[verifier<br/>Sonnet medium<br/>runs checks, never edits]
    W --> V
    D --> V
    V -->|PASS| S{Stop hook:<br/>repo has .claude/test-command<br/>and changed files?}
    S -- no --> Done([Done])
    S -->|"yes, tests pass"| Done
    S -->|"yes, tests fail"| Block[Blocks once:<br/>agent must fix] --> V
    V -->|FAIL| R{Already retried?}
    R -- yes --> You([Stop and report to you<br/>with both FAIL logs])
    R -- no --> K{Why did it fail?}
    K -->|"diligence:<br/>skipped work or no tests"| E[Same agent,<br/>effort one level up]
    K -->|"environment:<br/>a check could not run"| Env([No retry:<br/>report what could not run])
    K -->|"capability:<br/>full context, still wrong"| N[Next model at default:<br/>quick to build,<br/>build or deep to xdeep: Opus xhigh]
    E --> V
    N --> V
    N -.-> L[triage saves one line:<br/>task pattern to route that worked]
    L -.->|next similar task| T
    V -.-> Log[(SubagentStop hook logs<br/>agent_type, effort, model<br/>to routing-log.jsonl)]
```

Dotted lines are side effects: the routing-log line is written on every subagent run, the triage memory line only after an escalation.

## The setup at a glance

```mermaid
mindmap
  root((GOAT routing))
    Files in ~/.claude
      agents
        triage: Sonnet low
        quick: Sonnet medium
        build: Opus medium
        deep: Opus high
        xdeep: Opus xhigh
        verifier: Sonnet medium
      CLAUDE.md routing rules
        skip triage for small tasks
        domain beats size
        never pass a model parameter
        one retry, then stop
      hooks/goat
        check.sh
        log-subagent.js
      settings.json
        Stop hook: test gate
        SubagentStop hook: routing log
      settings.json model: your own choice, untouched by the installer
      per repo
        .claude/test-command
        .claude/agent-memory/triage
    Escalation rules
      diligence: more effort
      capability: bigger model
      environment: no retry, tell you
      second FAIL: back to you
    Where it applies
      Yes
        terminal
        Desktop local sessions
        VS Code extension
      No
        claude.ai chats
        claude.ai Projects
        cloud sessions
    Monitoring
      Is it routing?
        /tasks
        routing-log.jsonl
        triage MEMORY.md
      Is it saving?
        /usage cost by model
        /usage cache hit rate
        escalation rate
        baseline week vs routed week
    Do not set
      CLAUDE_CODE_EFFORT_LEVEL
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE
```

## Routing table

| Agent | Model | Effort | Why |
|---|---|---|---|
| triage | sonnet | low | Classification is a short, cheap job. Read-only tools, JSON-only reply, project memory of routes that worked. |
| quick | sonnet | medium | Small, well-specified 1-2 file changes don't need Opus. |
| build | opus | medium | Normal features and bug fixes. Opus at its default effort is the everyday workhorse. |
| deep | opus | high | Architecture, migrations, auth, payments, data isolation, or anything unclear: read widely, think longer. |
| xdeep | opus | xhigh | Escalation-only: runs after a verified FAIL with failure type capability on build or deep work, where the previous agent had full context. Same model as deep at the highest effort, with the failure evidence (the first REPORT and the FAIL log). Triage never routes to it. Fable 5.2 would be stronger; switching xdeep to `model: fable` is a one-line change once the account has usage credits. |
| verifier | sonnet | medium | Runs the checks and reads the diff. Read and Bash only, never edits. |

Triage has one rule that beats size: a change that touches auth, payments, migrations or tenant/user data isolation is always `deep` and high risk, even if it is one line. This was added after a test in which triage sent a one-line auth change to `quick` (see Results).

## Escalation ladder

| What went wrong | Retry |
|---|---|
| Diligence (skipped a file, didn't run tests, stopped early) | Same agent, effort one level above its default (quick high, build high, deep xhigh) |
| Capability (full context, still wrong) | Next model at its default effort (quick to build; build or deep to xdeep) |
| Environment (a check could not run: missing tool, denied command) | No retry; you get a report of what couldn't run |
| The retry also fails | Stop and report to you with both FAIL logs |

The failure type comes from the verifier's reply, in its `Failure type` line. Every retry gets the task, the triage JSON, the first worker's REPORT and the verifier's FAIL log, so it is never a blind repeat. xdeep is escalation-only: triage still routes only to quick, build or deep.

## Install

Requirements: Claude Code, `node` (any current LTS), `git`. On Windows, Claude Code runs hooks with Git Bash, which comes with Git for Windows.

```bash
git clone <this repo> && cd claude-goat-routing
./install.sh            # macOS, Linux, Git Bash
```

```powershell
.\install.ps1           # Windows PowerShell
```

The installer writes to `$CLAUDE_CONFIG_DIR` if it is set, otherwise `~/.claude`:

- copies the six agents (triage, quick, build, deep, xdeep, verifier) to `agents/`. An agent that an earlier install put there but the repo no longer ships (for example `escalate`, now `xdeep`) is backed up and removed. If an agent with the same name already exists and differs, it refuses and changes nothing, unless you pass `--force` / `-Force`.
- copies the two hook scripts to `hooks/goat/`.
- appends the routing section to `CLAUDE.md` between `<!-- goat:start -->` and `<!-- goat:end -->`, only if the markers are not already there.
- merges the two hook entries into `settings.json` using node. Every other key, including your `model`, stays as it was.
- backs up every file it is about to change into `backup-goat-<timestamp>/`, and records what it did in `.goat-install.json`.

Running it again changes nothing.

### Turn on the test gate in a repo

The Stop hook only acts in repos that opt in. Put the test command in `.claude/test-command`:

```bash
echo "npm test" > .claude/test-command
```

## Verify

1. Start Claude Code in any repo and run `/agents`. You should see triage, quick, build, deep, xdeep and verifier.
2. Give it a real task, not a question. While it runs, `/tasks` shows the subagents.
3. Read the routing log:

   ```bash
   tail ~/.claude/routing-log.jsonl
   ```

   ```json
   {"time":"...","cwd":"...","agent_type":"triage","effort":"low","model":"claude-sonnet-5-5"}
   {"time":"...","cwd":"...","agent_type":"quick","effort":"medium","model":"claude-sonnet-5-5"}
   {"time":"...","cwd":"...","agent_type":"verifier","effort":"medium","model":"claude-sonnet-5-5"}
   ```

4. Non-interactive check: `claude -p "<task>" --output-format json` and look at `modelUsage` to see which models were billed.
5. After a FAIL, the verifier's `Failure type` line tells you which retry happened.

## Uninstall

```bash
./uninstall.sh          # or .\uninstall.ps1
```

This removes exactly what was installed: the marker block, the six agents (it keeps any you edited after install unless you pass `--force`; an agent the repo no longer ships, such as an old `escalate`, is removed with a backup), the two hook scripts and the two hook entries in `settings.json`. Everything else stays. A file the installer created is deleted only if it ends up empty. Backups stay in `backup-goat-*/`.

## Results (small, single runs)

These are one run each on a throwaway Node repo with one test. They show the wiring works. They are not a benchmark.

| Test | Route taken | Models billed | Cost |
|---|---|---|---|
| Add a one-line JSDoc comment | triage → quick → verifier, PASS | Sonnet only | $0.36 |
| Restrict user-id validation in `auth.js` (first try) | triage → **quick**, low risk | Sonnet only | $0.20 |
| Same task after adding the "domain beats size" rule | triage → **deep** (Opus, high) → verifier, PASS | Sonnet + Opus | $0.49 |
| Break a test, then ask Claude to stop | Stop hook blocked once with the failing output, then allowed the stop (no loop) | n/a | n/a |
| Dirty repo with failing tests but no `.claude/test-command` | Stop hook did nothing | n/a | n/a |

In the first auth run, triage judged the change by size, not by domain. That run is the reason triage now has the domain rule.

### End-to-end check, 11 Dec 2026

| Case | What happened | Models billed | Cost |
|---|---|---|---|
| Plain question | Answered directly, no subagents (rule 1) | Sonnet | $0.06 |
| One-line JSDoc edit | Done directly, no subagents (rule 1 covers 1-2 line edits) | Sonnet | $0.08 |
| Feature across `math.js` and `format.js` | triage build/low → build (Opus medium) → verifier PASS, 5/5 tests | Sonnet + Opus | $0.47 |
| User-id validation in `auth.js` | triage deep/high → deep (Opus high) → verifier PASS, 6/6 tests | Sonnet + Opus | $0.48 |
| Diligence retry (simulated FAIL, twice) | quick at medium, retried as quick at high, then stopped and reported both FAIL logs | Sonnet | $0.29 |
| Capability step up (simulated FAIL) | quick → build (Opus), real verifier PASS, triage saved a memory line | Sonnet + Opus | $0.44 |
| Capability escalation from build (simulated FAIL) | escalate agent (now xdeep) could not start: Fable 5.2 requires usage credits on this account (HTTP 429); main session treated it as environment and stopped. Escalate was then switched to Opus xhigh and later renamed xdeep. | Sonnet + Opus | $0.32 |
| Test runner missing (jest not installed) | worker reported NOT RUN, verifier FAIL with failure type environment, no retry | Sonnet | $0.39 |

Cases marked "simulated" had the verifier's first verdict overridden by the test prompt, because workers run the tests themselves and rarely fail naturally. Everything else in those runs was real.

Two bugs these runs found were fixed: a diligence retry passed the default effort instead of one level up (rule 3 now names the target effort), and the Stop hook treated a missing test runner as failing tests (it now skips exit code 127).

## Why these models

```mermaid
xychart-beta
    title "Cost per solved task, SWE-bench Pro subset (478 problems)"
    x-axis ["Sonnet 5.5 high", "Opus 5.5 low", "Opus 5.5 medium"]
    y-axis "USD per solved task" 0 --> 0.25
    bar [0.11, 0.12, 0.22]
```

| Model | Effort | Solved | Cost | Run |
|---|---|---|---|---|
| Sonnet 5.5 | high (default) | 87.6% | $0.11 per solved task | 478 problems |
| Opus 5.5 | low | 87.4% | $0.12 per solved task | 478 problems |
| Opus 5.5 | medium (default) | 92.8% | $0.22 per solved task | 478 problems |
| Opus 5.5 | high | 95.3% | $0.29 per task (not per solved task) | 478 problems |
| Opus 5.5 | high | 95.5% | $0.30 per solved task | 463 problems |
| Fable 5.2 | low | 94.6% | $0.39 per solved task | 463 problems |
| Fable 5.2 | high | 96.3% | $1.39 per solved task | 463 problems |

Opus 5.5 at xhigh solved 96.7% at $0.74 per task (single run, 478 problems), which is why xdeep uses it.

The page gives no exact figures for Sonnet 5.5 at medium; it says medium scores about 7 points below high for about 59% of the cost per task. This repo's quick, verifier and triage agents use Sonnet at medium or low anyway, because those jobs are small or checkable.

On a defect-search task too big for one context window, Opus 5.5 with Sonnet 5.5 subagents scored like Opus alone at medium (F1 0.831 vs 0.827) for 31% less cost. Haiku 5.5 subagents dropped F1 to 0.677, and on an internal coding benchmark Haiku subagents cut cost 32% but also cut pass rate by about 4 points. That is why no worker uses Haiku.

Source: Anthropic, [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence), checked Dec 2026. Vendor benchmark, not this repo's measurements.

## Known limitations

- **Routing is instructions, not enforcement.** The main session follows `CLAUDE.md`. It can skip triage, and nothing technically stops it. The routing log is how you see whether it did.
- **xdeep is Opus at xhigh, not a bigger model.** A deep task's last step is a second Opus attempt at xhigh with the failure evidence, not a stronger model. Fable 5.2 would be stronger but needs usage credits on accounts without Fable access (it failed with HTTP 429 in testing); switching is a one-line change: `model: fable` in agents/xdeep.md.
- **Retry paths were tested with simulated verdicts.** Workers run the tests themselves, so a natural FAIL is rare; the diligence, capability and second-failure paths were exercised by overriding the first verifier verdict in the test prompt.
- **The Stop hook is a nudge.** It blocks once per stop attempt. If Claude stops again while tests still fail, it lets it stop, so it can never trap a session. It only runs when the repo has `.claude/test-command` and uncommitted changes. It cannot tell a broken test setup from failing tests unless the runner is missing outright (exit code 127), so a misconfigured runner (for example `npx --no-install jest` without jest) still blocks once.
- **Every subagent has overhead.** Each one starts with a fresh context and re-reads files. For tiny tasks, triage plus verifier can cost more than just doing the task. That is why rule 1 keeps questions and 1-2 line edits in the main session.
- **It only applies to local Claude Code** (the CLI and the desktop app's Code tab). It does not apply to claude.ai chats, Projects, the mobile app or cloud sessions.
- Agent models are aliases (`sonnet`, `opus`), so they follow whatever those aliases point to in your Claude Code version.

## Design decisions and credits

This setup is based on the **"Model Routing Playbook" by @donimas**. I made these changes:

- **Escalation moves along one axis at a time.** Depending on why the check failed, a retry raises either effort (same agent, it stopped early or skipped tests) or the model (it had full context but was still wrong), never both. That way a retry tells you which of the two was missing.
- **A test gate that is safe to install globally.** The Stop hook does nothing unless a repo opts in with `.claude/test-command` and has uncommitted changes. It respects `stop_hook_active`, so it blocks only once. If its JSON parser is missing it exits 1 ("test gate is OFF") rather than 2, so a broken setup never blocks Claude.
- **The triage domain rule.** Risky domains route to `deep` regardless of size, after a measured misroute.
- **No Haiku workers.** The cheapest worker is Sonnet at medium effort, and effort is the first thing a retry raises. See [Why these models](#why-these-models) for Anthropic's numbers.
- **Main model left alone.** The installer never touches your `model` setting. Routing only decides which subagent and effort handle the work.

## Repo layout

```
agents/            six subagent definitions: triage, quick, build, deep, xdeep, verifier
                   (installed to ~/.claude/agents/)
hooks/check.sh     Stop hook: test gate
hooks/log-subagent.js  SubagentStop hook: routing log
rules/routing.md   the CLAUDE.md routing section
settings/hooks.json  hook entries; the installer fills in the paths
scripts/goat.js    shared install/uninstall logic (node)
test/              installer tests (node --test, temp config dirs only)
install.sh / install.ps1 / uninstall.sh / uninstall.ps1
```

## License

MIT
