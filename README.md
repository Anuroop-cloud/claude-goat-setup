# claude-goat-setup: GOAT orchestrator v3

A global Claude Code setup that routes every task to the cheapest model that can do it well, hands work between agents without losing context, and checks which model really ran.

Install it once into `~/.claude` and it applies to every project you open in local Claude Code.

> **v2 status:** the code is tested (36 automated tests, CI on Linux, Windows and macOS). It has **not yet been run in real Claude Code sessions**. The cost effects below are design goals to measure, not results. [v1's measured runs](#v1-history-and-results) are kept at the end.

## Contents

- [The problem](#the-problem)
- [Design goals](#design-goals)
- [Architecture](#architecture)
- [How a task is routed](#how-a-task-is-routed)
- [Agent roster](#agent-roster)
- [Handoff protocol: no lost context](#handoff-protocol-no-lost-context)
- [Deep research (R3)](#deep-research-r3)
- [Escalation ladder](#escalation-ladder)
- [Observability: did routing really happen?](#observability-did-routing-really-happen)
- [Cost model](#cost-model)
- [Failure modes and mitigations](#failure-modes-and-mitigations)
- [Install](#install), [Verify](#verify), [Uninstall](#uninstall)
- [Measuring it: the A/B experiment](#measuring-it-the-ab-experiment)
- [What changed from v1](#what-changed-from-v1)
- [v1 history and results](#v1-history-and-results)
- [Credits](#credits)

## The problem

Running everything on Opus is reliable and expensive. Pushing work down to cheaper models saves money only if three things hold:

1. **The cheap model gets the right jobs.** Searching and running a test command don't need judgment. Designing a migration does.
2. **Nothing is lost between agents.** A one-paragraph summary from a subagent is where details die: the skipped file, the test that never ran, the assumption nobody checked.
3. **The routing actually happens.** Claude Code can silently run a subagent on the parent's model ([anthropics/claude-code#43869](https://github.com/anthropics/claude-code/issues/43869), open). If that happens you pay Opus prices for "Haiku" work and never know.

v1 handled the first problem with an LLM triage step. v2 handles all three.

## Design goals

| Goal | How v2 meets it |
|---|---|
| Opus only where judgment pays | Opus plans, reviews, synthesizes research and takes escalations. It never runs as a long-lived worker. |
| Haiku only where judgment doesn't matter | Haiku searches, looks up single facts, runs tests through a script and writes docs. It never decides PASS or FAIL by reading output. |
| Nothing lost at handoffs | One task folder per task. Every agent writes a full report file. Test results are a script's JSON plus the full log, never a paraphrase. |
| Routing is checked, not trusted | A hook blocks launches that would inherit the parent model and logs what each subagent asked for and what actually served it. |
| Works across all projects | Installed globally. A project adds its own heavy triggers in its CLAUDE.md. |
| Safe to install and remove | Backs up every file it touches, keeps your settings, removes only what it added, has a dry run. |

## Architecture

```mermaid
flowchart LR
    U([You]) --> R["Main session = router<br/>Sonnet 5.5, medium<br/>follows the GOAT block in ~/.claude/CLAUDE.md"]

    subgraph Agents["11 subagents in ~/.claude/agents, each with a pinned model and effort"]
        direction TB
        subgraph H["Haiku, low: no judgment"]
            EX[Explore]
            RQ[researcher-quick]
            TR[test-runner]
            DW[doc-writer]
        end
        subgraph S["Sonnet: building"]
            IM["implementer, medium"]
            RS["researcher, medium"]
            DB["debugger, high"]
        end
        subgraph O["Opus: judgment, called in for one step"]
            PL["planner, medium"]
            RV["reviewer, high"]
            SR["security-reviewer, high"]
            SY["synthesizer, high"]
        end
    end

    R -->|Agent tool| Agents
    Agents <-->|read and write| W[("Task folder<br/>.goat/work/slug/<br/>task.md, reports/, logs/")]
    TR -->|runs| GT["goat-task test<br/>exit code, verbatim<br/>failures, full log"]
    GT --> W

    subgraph Hooks["Hooks in ~/.claude/hooks/goat"]
        G["agent-guard<br/>PreToolUse: blocks parent-model launches"]
        SV["agent-served<br/>PostToolUse: logs served model"]
        ST["log-subagent<br/>SubagentStop: model from transcript"]
        CK["check.sh<br/>Stop: test gate"]
    end
    R -.-> G
    R -.-> SV
    Agents -.-> ST
    R -.-> CK
    G --> L[("routing-log.jsonl")]
    SV --> L
    ST --> L
    L --> GU["goat-usage<br/>expected vs served model,<br/>tokens by model, Opus share"]
```

What gets installed (`$CLAUDE_CONFIG_DIR` or `~/.claude`):

| Path | What it is |
|---|---|
| `agents/*.md` | The 11 agents |
| `skills/goat-handoff/` | The handoff protocol every working agent preloads, plus the task template |
| `skills/goat-research/` | The R3 deep research procedure |
| `hooks/goat/*` | Guard, served-model logger, stop logger, work-only write guard, test gate |
| `goat/bin/goat-task.js` | Task folders, test runs, diffs, handoff checks |
| `goat/bin/goat-usage.js` | Usage and served-model report |
| `CLAUDE.md` | The routing block (about 340 words, loaded on every main-session turn) between `<!-- goat:start -->` markers |
| `settings.json` | Four hook entries; `model: sonnet`, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1` and `CLAUDE_CODE_FORK_SUBAGENT=0`, each only if you haven't set it |

## How a task is routed

Routing is rules, not a guess. v1 asked an LLM to classify each task, which cost a subagent call per task and once sent a one-line auth change to the cheapest worker. v2's router (the main session) applies a fixed table, and the highest matching tier wins.

```mermaid
flowchart TD
    A([Task]) --> Q{"Question, typo, rename,<br/>config value, or one file<br/>under ~20 lines?"}
    Q -- yes --> T0["T0: router does it itself<br/>no subagents"]
    Q -- no --> RS{Research question?}
    RS -- one fact --> R1["R1: researcher-quick<br/>Haiku"]
    RS -- how-to or compare --> R2["R2: researcher<br/>Sonnet"]
    RS -- "architecture, novel,<br/>conflicting sources" --> R3["R3: goat-research skill<br/>parallel researchers, Opus synthesizer"]
    RS -- no, it is code --> D{Docs only?}
    D -- yes --> DW["doc-writer<br/>Haiku"]
    D -- no --> P{"Prod, real-data migration,<br/>destructive data op, security?"}
    P -- yes --> T3["T3: planner, implementer, test-runner,<br/>reviewer, security-reviewer,<br/>and your approval before irreversible steps"]
    P -- no --> HT{"Heavy trigger?<br/>auth, tenant/user isolation, concurrency,<br/>retries, idempotency, schema, money,<br/>public API, over 3 files or ~150 lines,<br/>cause unknown after one failed fix"}
    HT -- yes --> T2["T2: planner, Opus → implementer →<br/>test-runner → reviewer, Opus"]
    HT -- no --> T1["T1: Explore if location unknown →<br/>implementer → test-runner"]
```

A project can add its own triggers in its CLAUDE.md. [`templates/project-CLAUDE.md`](templates/project-CLAUDE.md) shows how, for example making anything that touches tenant, portal, report or user scoping always T3.

## Agent roster

| Agent | Model | Effort | Tools | Job | Why this model |
|---|---|---|---|---|---|
| Explore | haiku | low | Read, Grep, Glob | Find files and code; returns paths and short summaries | Search needs recall, not judgment. Overrides the built-in Explore, which runs on Opus on subscription plans. |
| researcher-quick | haiku | low | + WebSearch, WebFetch | One fact with its source | A lookup checked against a cited source |
| researcher | sonnet | medium | + Write | Notes on one sub-question, with sources | Has to judge which sources to trust |
| synthesizer | opus | high | Read, WebFetch (2 max), Write | Turns researcher notes into a decision | The one research step where depth pays |
| planner | opus | medium | Read, Bash, Write | Writes the plan into task.md, flags what needs your approval | A bad plan wastes every later step |
| implementer | sonnet | medium | Read, Edit, Write, Bash | Makes the change and saves the full diff | Sonnet 5.5 at high effort solved 87.6% of a coding benchmark at half Opus medium's cost per solved task ([table](#why-these-models)). It starts at medium; the ladder raises effort before it changes model. |
| test-runner | haiku | low | Bash, Read, Write | Runs `goat-task test`, copies failures verbatim | The script decides PASS/FAIL from the exit code; Haiku only copies |
| debugger | sonnet | high | Read, Bash, Write | Diagnoses failures, never edits | Needs reasoning; high effort is cheaper than switching to Opus |
| reviewer | opus | high | Read, Bash, Write | Reads the task, every report, the full diff and the test JSON; blocking issues only | Catching what Sonnet missed is the point |
| security-reviewer | opus | high | same | Auth, isolation, injection, secrets, data exposure | Same, on the riskiest code |
| doc-writer | haiku | low | Read, Edit, Write | Docs with no behaviour change | Low-stakes text that a reviewer can catch |

Agents that read code but must not change it (reviewers, test-runner, debugger, planner, researchers, synthesizer) carry an agent-scoped hook that denies any write outside `.goat/work/`. Read-mostly agents set `omitClaudeMd: true` so they don't pay for your CLAUDE.md on every turn; the router restates any project rule they need.

**On Haiku.** v1 used no Haiku workers, because Anthropic's numbers show Haiku subagents losing quality on coding and defect search. v2 keeps that rule for anything that writes code or judges it. Haiku only gets jobs where a wrong answer is caught mechanically: a search that finds nothing useful, a script's exit code, a fact with a cited source. If it costs quality in practice, changing `model: haiku` to `sonnet` in one agent file is the fix.

## Handoff protocol: no lost context

Every T1+ task gets a folder, created by `goat-task new <slug>`:

```
.goat/work/<slug>/
  task.md     goal, acceptance criteria, constraints, do-not-touch, decisions,
              files read (with line ranges), plan, one section per agent
  reports/    one full report per agent run: planner.md, implementer.md, ...
  logs/       test-1.log + test-1.json, diff-1.patch, ...
```

The folder is added to `.git/info/exclude`, so it is never committed.

```mermaid
sequenceDiagram
    autonumber
    participant R as Router (Sonnet)
    participant W as Task folder
    participant P as planner (Opus)
    participant I as implementer (Sonnet)
    participant T as test-runner (Haiku)
    participant V as reviewer (Opus)

    R->>W: goat-task new fix-login, fill goal, criteria, constraints
    R->>P: folder path
    P->>W: read task.md, write Plan and reports/planner.md
    P-->>R: STATUS, report path, SUMMARY, UNSURE count
    R->>I: folder path
    I->>W: read task.md and planner.md, change code
    I->>W: goat-task diff, write reports/implementer.md
    I-->>R: STATUS, report path, UNSURE 1
    Note over R: UNSURE above 0, so the router reads<br/>implementer.md before moving on
    R->>T: folder path
    T->>W: goat-task test writes logs/test-1.log and test-1.json
    T-->>R: STATUS from exit code, failing lines verbatim
    R->>V: folder path
    V->>W: read task.md, ALL reports, full diff, test JSON
    V-->>R: PASS, or FAIL with blocking issues in reviewer.md
```

The rules that stop details from disappearing:

- **Short summary and full report, always both.** The summary (STATUS, report path, at most 10 lines, a mandatory `UNSURE: n` line) is for routing. The report has Status, What I did, Output, Reasoning, Evidence and a required **Unsure or skipped** section. The router reads the full report whenever UNSURE is above zero, and decides from reports and logs, never from summaries alone.
- **Tests are a script, not a reading.** `goat-task test` runs the command with stdout and stderr in one log and writes JSON with the exit code, `PASS` / `FAIL` / `NOT RUN` (exit 127 or no command), up to 80 failure lines copied verbatim with line numbers, the last 40 lines, and the log path. It exits with the test's own exit code. No model decides whether tests passed.
- **The reviewer reads everything:** the task, every report, the whole diff (including new files) and the test JSON.
- **task.md is a state file, not a log.** Agents rewrite their own section, record paths and line ranges instead of pasting file contents, and keep it under 1,500 words. `goat-task check <slug>` flags missing sections, an unfilled goal and reports without "Unsure or skipped".

## Deep research (R3)

For research that needs depth (an architecture choice, a novel problem, conflicting sources), the `goat-research` skill spreads the reading across parallel Sonnet workers and keeps the single expensive step for the end:

```mermaid
flowchart LR
    Q([Research question]) --> F["goat-task new<br/>split into 2-3 sub-questions"]
    F --> A1["researcher 1<br/>Sonnet"]
    F --> A2["researcher 2<br/>Sonnet"]
    F --> A3["researcher 3<br/>Sonnet"]
    A1 --> C{Gaps or BLOCKED?}
    A2 --> C
    A3 --> C
    C -- yes, once --> RR["rerun that researcher<br/>with the gap named"] --> C
    C -- no --> S["synthesizer<br/>Opus, high effort<br/>reads all notes, may fetch 2 sources"]
    S --> O(["Decision, reasons, rejected options,<br/>confidence, everything unsure"])
```

The researchers are launched in one message so they run in parallel. Each writes notes of at most 300 words with sources. Only the synthesizer runs on Opus, and it reads notes, not raw pages.

## Escalation ladder

```mermaid
flowchart TD
    F([A step fails]) --> S1["1. Retry the same agent once,<br/>with the error and the log path"]
    S1 -- fails --> S2["2. Test failure: debugger, Sonnet high, diagnoses,<br/>then implementer at effort one level up"]
    S2 -- fails --> S3["3. implementer with model: opus<br/>the only time the router passes a model"]
    S3 -- fails --> S4(["4. Stop. Record what was tried under<br/>Escalations in task.md and ask you"])
    RF([Review FAIL]) --> RI["implementer with reviewer.md"]
    RI -- second FAIL --> RO["implementer on opus"]
    RO -- still FAIL --> S4
```

Effort goes up before the model does, because Sonnet at high effort costs far less than Opus. There are at most two review loops.

## Observability: did routing really happen?

Issue [#43869](https://github.com/anthropics/claude-code/issues/43869) reports subagents running on the parent model whatever their settings. Also, `CLAUDE_CODE_SUBAGENT_MODEL` overrides agent-file models, and the built-in `general-purpose` and `Plan` agents inherit the parent model. v2 doesn't assume routing works; it checks.

| Hook | Event | What it does |
|---|---|---|
| `agent-guard.js` | PreToolUse on `Agent` | Logs every launch: agent type, requested model, model in the agent file, expected model, effort. **Denies** a launch that would inherit the parent model (built-in general-purpose or Plan, no agent type, or an agent file with no model) unless a model is passed. Bypass with `GOAT_GUARD=off`. Fails open on bad input. |
| `main-edit-gate.js` | PreToolUse on `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Bash`, `PowerShell` | Makes delegation binding. In the **main session** only, allows code edits up to T0 size (one file, 20 changed lines per session) and **denies** anything bigger, and shell redirects/`tee`/`Set-Content` into code files, with a message to launch the implementer or the T2 flow. Subagents, `.claude/` files, docs/config files and files outside the project are not counted. State in `<config>/goat-state/<session>.json`; decisions logged as `edit-gate`. Bypass with `GOAT_EDIT_GATE=off`. Fails open on bad input. Added because Claude Code's built-in guidance (spawn subagents only when the user asks) made routers skip delegation. |
| `review-gate.js` | Stop | Makes the T2 review binding. If the session launched the planner and an implementer, it blocks finishing until a reviewer (or security-reviewer) was launched after the last implementer launch, with a message to run test-runner and reviewer. At most 2 blocks per session, then it lets go. Reads launches from the routing log. Bypass with `GOAT_REVIEW_GATE=off`. Fails open on bad input. |
| `agent-served.js` | PostToolUse on `Agent` | Logs `resolvedModel` and `modelsUsed` from the tool result, and warns you in the session on a mismatch. |
| `log-subagent.js` | SubagentStop | Logs the model read from the subagent's own transcript, for background subagents that PostToolUse doesn't see. |

```bash
node ~/.claude/goat/bin/goat-usage.js --since 24h
node ~/.claude/goat/bin/goat-usage.js --project my-app --json
node ~/.claude/goat/bin/goat-usage.js --prices prices.json   # adds a cost column; no prices are built in
```

goat-usage reads your session transcripts (counting each API message once), totals tokens by model, splits main session from subagents, reports the **Opus share of all tokens**, and lists each subagent run with its expected and served model, marking mismatches.

## Cost model

These are the levers. None has been measured yet for v2.

| Lever | Expected effect | Risk it brings | How it's contained |
|---|---|---|---|
| Sonnet router instead of an Opus main session | Every main-session token at Sonnet price | Weaker judgment while routing | Routing is a fixed table; judgment steps go to Opus agents |
| Opus only for plan, review, synthesis, escalation | Opus tokens limited to short, high-value steps | A risky change skips review | Heavy triggers force T2/T3; projects add their own |
| Haiku for search, lookups, test runs, docs | Cheapest model on the highest-volume, lowest-judgment calls | Missed search results, sloppy docs | Haiku never judges PASS/FAIL; reviewers read the diff |
| No LLM triage call | One fewer subagent per task | Rules misclassify an unusual task | Highest tier wins; a failed fix raises the tier |
| `omitClaudeMd` on read-mostly agents | Smaller context per turn | Agent misses a project rule | Router restates rules it needs |
| Spawn depth 1, no forks | No nested agents, no full-context forks on the parent model | Less parallelism | Parallel launches from the router still work (R3) |
| Full reports instead of summaries | A little more output | n/a | Fewer wrong decisions and redo loops is the point |

Subagents have fixed overhead: each starts fresh and re-reads files. For small tasks that overhead can exceed the savings, which is why T0 keeps small work in the router.

## Failure modes and mitigations

| What can go wrong | What v2 does |
|---|---|
| A subagent silently runs on the parent model (#43869) | The guard blocks the common inherit cases, the served hook warns on every mismatch, goat-usage lists them |
| `CLAUDE_CODE_SUBAGENT_MODEL`, `..._FORCE` or `CLAUDE_CODE_EFFORT_LEVEL` is set | The installer warns: they override per-agent settings |
| Built-in Explore runs on Opus | GOAT ships a user agent named exactly `Explore` that pins Haiku |
| A summary hides a skipped step | Mandatory UNSURE line; the router reads the report when it's above zero; reports must have "Unsure or skipped" |
| A model misreads test output | PASS/FAIL comes from the exit code in goat-task's JSON; failure lines are copied verbatim |
| A reviewer edits code | The work-only hook denies writes outside `.goat/work/` |
| The router writes T1+ code itself | The edit gate denies main-session code edits beyond T0 |
| The router skips the T2 review | The review gate blocks finishing until a reviewer has run |
| Retry loops burn tokens | One retry per rung, two review loops at most, then stop and ask |
| The router moves on before a background subagent finishes | `CLAUDE_CODE_FORK_SUBAGENT=0`, so the router waits for results |
| The guard itself breaks | It fails open, and `GOAT_GUARD=off` turns it off |
| Install clobbers your config | Backups of every changed file, a conflict check, your values kept, `--dry-run` |

What v2 cannot fix: routing still depends on the router following CLAUDE.md, and a mismatch can only be reported after the subagent has run.

## Install

Requirements: Claude Code (agent `effort` and `omitClaudeMd` need a recent version; older versions ignore fields they don't know), `node` 18 or newer, `git`. On Windows, Claude Code runs hooks with Git Bash.

```bash
git clone https://github.com/Anuroop-cloud/claude-goat-setup && cd claude-goat-setup
./install.sh --dry-run     # see what would change
./install.sh               # macOS, Linux, Git Bash
```

```powershell
.\install.ps1 -DryRun
.\install.ps1
```

The installer:

- copies the 11 agents, 2 skills, the hook scripts and the two bin scripts, filling in their install paths;
- adds the routing block to `CLAUDE.md` between markers, or replaces an older GOAT block in place;
- adds four hook entries to `settings.json`, and sets `model`, spawn depth and fork mode **only if you haven't set them**, warning when yours differ;
- refuses to overwrite an agent or skill of the same name that it didn't install, unless you pass `--force`;
- backs up every file it changes to `backup-goat-<timestamp>/` and records what it did in `.goat-install.json`.

Running it again changes nothing.

### Upgrading from v1

Run `./install.sh`. It backs up and removes the six v1 agents (triage, quick, build, deep, xdeep, verifier), replaces the routing block and adds the new hooks. Your v1 routing log stays and goat-usage still reads it.

### Per project

```bash
echo "npm test --silent" > .claude/test-command   # turns on the Stop test gate; goat-task's default command
```

Optionally copy [`templates/project-CLAUDE.md`](templates/project-CLAUDE.md) into the project's CLAUDE.md and edit its heavy triggers.

## Verify

1. `/agents` lists the 11 GOAT agents.
2. Give Claude a real T1 task. `/tasks` shows the subagents while they run.
3. `tail ~/.claude/routing-log.jsonl` shows `launch`, `served` and `stop` lines.
4. `node ~/.claude/goat/bin/goat-usage.js --since 1h` should show Explore and test-runner served by Haiku and implementer by Sonnet. A `MISMATCH` row means routing isn't happening for that agent.
5. Ask `Use the general-purpose agent to list files`: the guard should block it and say why.

## Uninstall

```bash
./uninstall.sh --dry-run
./uninstall.sh             # or .\uninstall.ps1
```

It removes the agents and skills (keeping any you edited, unless `--force`), the scripts, the marker block, the hook entries, and the env keys and model, but only those it set that still have the value it set. Backups stay in `backup-goat-*/`.

## Measuring it: the A/B experiment

v2 claims no savings until they're measured. The planned test builds the same "AI Document Ingestion & Processing Pipeline" twice from one starter commit:

| Run | Setup |
|---|---|
| A | One Opus session at medium effort, no GOAT |
| B | GOAT v2 installed |

**Metric:** cost per accepted implementation. An implementation is accepted when it meets the 11-item checklist and handles the five failure scenarios (parser failure, duplicate upload, tenant leak, worker crash, bad file).

For each run, record total cost (`/usage`), `goat-usage --session <id> --json` (tokens by model, Opus share, mismatches), wall time, the number of fix loops and the checklist score. One run each shows the wiring; it takes several runs each before a cost difference means anything.

## What changed in v3

v3 is a small set of fixes from the round 2 comparison (one Opus-alone build against one orchestrated build of the same task). Nothing here is measured yet; round 3 of the comparison is meant to measure it.

| Change | Why (what round 2 showed) | Status |
|---|---|---|
| Planner only for big work: `goat-task size` says yes for T3, a spec of 1,200+ words, 12+ acceptance criteria or 6+ files touched | On the small task the planner cost about $0.49 and added little | Thresholds are guesses, set before round 3 |
| Reviewer (Opus) mandatory on the final diff of every T2/T3 task, planner or not | The reviewer was the step that caught a real bug (corrupted DOCX crash) | Enforced by the Stop hook |
| Review gate compares times: a reviewer report must be newer than the last code change and say `Verdict: PASS` (or task.md has an Escalations entry) | v2 counted launches, and a background implementer used up its blocks before the review ran | Covered by unit tests; not yet seen in a real session |
| The gate lets a stop through, uncounted, while a GOAT agent it launched is still running | Same background-implementer problem | Relies on Claude Code waking the main session when a background agent ends (not verified here) |
| Task folders moved from `.claude/work/` to `.goat/work/` | Writes under `.claude/work` were denied in round 2 even with an allow rule | Hypothesis: Claude Code guards `.claude/`. Unverified |
| `goat-task new --tier T2` writes `Tier:` into task.md; the gate reads it | The gate needs to know a task is heavy without a planner | Unit tested |

Unchanged: Sonnet router, Haiku test runner, the served-model log, the edit gate.

## What changed from v1

| v1 | v2 | Why |
|---|---|---|
| LLM triage agent classifies every task | Rule table in the router | Saves a call per task; v1's triage once misrouted an auth change |
| 6 agents: triage, quick, build, deep, xdeep, verifier | 11 agents by job: search, research, plan, build, test, debug, review, docs | Each model gets only the jobs it suits |
| Workers on Opus (build, deep) | Implementer on Sonnet; Opus called in for plan, review, synthesis, escalation | Opus for one step, not as a worker |
| Verifier reads test output | goat-task runs the tests; the exit code decides | No misread tests |
| REPORT block in the reply | Task folder, full report files, mandatory UNSURE | No context lost at handoffs |
| xdeep agent (Opus xhigh) | Escalation step 3: implementer with `model: "opus"` | One less agent to maintain |
| Triage memory of routes that worked | Removed | The rule table replaces it |
| Routing-log `model` field | Fixed: v1 read a field SubagentStop never sends, so it was always null | Now read from the transcript and from `resolvedModel` |
| Never touched your model | Sets `model: sonnet` only if you have none | The router design assumes Sonnet; your own value is always kept |
| No research path | R1, R2, R3 research tiers | Research needs its own routing |

## v1 history and results

v1 routed with an LLM triage step and Opus workers. These are one run each on a throwaway Node repo with one test. They showed the wiring worked; they are not a benchmark.

| Case (11 Dec 2026) | What happened | Models billed | Cost |
|---|---|---|---|
| Plain question | Answered directly, no subagents | Sonnet | $0.06 |
| One-line JSDoc edit | Done directly, no subagents | Sonnet | $0.08 |
| Feature across `math.js` and `format.js` | triage build/low → build (Opus medium) → verifier PASS, 5/5 tests | Sonnet + Opus | $0.47 |
| User-id validation in `auth.js` | triage deep/high → deep (Opus high) → verifier PASS, 6/6 tests | Sonnet + Opus | $0.48 |
| Diligence retry (simulated FAIL, twice) | quick retried at high effort, then stopped with both FAIL logs | Sonnet | $0.29 |
| Capability step up (simulated FAIL) | quick → build (Opus), verifier PASS | Sonnet + Opus | $0.44 |
| Test runner missing | worker reported NOT RUN, verifier FAIL (environment), no retry | Sonnet | $0.39 |

An earlier run sent a one-line auth change to the cheapest worker. That is why v1 added "domain beats size", and why v2's heavy triggers are fixed rules.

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

On a defect-search task too big for one context window, Opus 5.5 with Sonnet 5.5 subagents scored like Opus alone (F1 0.831 vs 0.827) for 31% less cost. Haiku 5.5 subagents dropped F1 to 0.677. That is why v2 keeps Haiku away from writing and judging code.

Source: Anthropic, [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence), as recorded for v1 in Dec 2026. Vendor benchmark, not this repo's measurements.

## Known limitations

- **Routing is instructions plus checks, not enforcement.** The router follows CLAUDE.md; the guard blocks the common bypasses and the logs show the rest.
- **Not yet run end to end.** The hooks were tested against sample inputs shaped like the documented hook payloads, and goat-usage against sample transcripts in the documented format. Real sessions may differ.
- **goat-usage joins runs to the routing log through `served` events.** A background subagent that PostToolUse never reports shows its served model but no expected model.
- **Only local Claude Code.** Not claude.ai chats, Projects, the mobile app or cloud sessions.
- Agent models are aliases (`haiku`, `sonnet`, `opus`) and follow whatever your Claude Code version maps them to.

## Repo layout

```
agents/               11 subagents (installed to ~/.claude/agents/)
skills/goat-handoff/  handoff protocol and task template
skills/goat-research/ R3 research procedure
hooks/                agent-guard, agent-served, log-subagent, work-only, main-edit-gate, review-gate, check.sh, goat-lib
bin/                  goat-task.js, goat-usage.js (installed to ~/.claude/goat/bin/)
rules/routing.md      the CLAUDE.md routing block
settings/             hook entries and env/model defaults
scripts/goat.js       install and uninstall logic (node)
templates/            per-project CLAUDE.md example
test/                 node:test suites (temp dirs only, never your ~/.claude)
.github/workflows/    CI: tests on 3 OSes, dry-run install, shellcheck
```

Run the tests with `node --test test/*.test.js`.

## Credits

Based on the **"Model Routing Playbook" by @donimas**. v1 added one-axis escalation, the opt-in test gate and the domain rule. v2 adds rule-based tiers, the handoff protocol, research tiers and served-model checks.

## License

MIT
