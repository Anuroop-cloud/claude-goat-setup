# claude-goat-routing

Model routing for Claude Code: a small, cheap model decides how hard a task is, then hands it to the right model and effort level, and a verifier checks the result before Claude stops.

## What it does

GOAT adds six subagents, a routing section in `~/.claude/CLAUDE.md` and two hooks. Claude handles questions and one- or two-line edits itself. For anything bigger, it asks **triage** (Sonnet, low effort) to classify the task. Triage returns `quick`, `build` or `deep` plus a risk level and the checks to run. The matching worker does the change, and **verifier** runs the checks and answers PASS or FAIL. On FAIL there is one retry, either at higher effort or on the next model up. A Stop hook keeps Claude from finishing while the repo's tests fail. A SubagentStop hook logs every routing decision so you can see what actually ran.

```mermaid
flowchart LR
    T[Task] --> S{Question or 1-2 line edit?}
    S -- yes --> M[Main session does it]
    S -- no --> TR[triage<br/>Sonnet, low]
    TR -- quick --> Q[quick<br/>Sonnet, medium]
    TR -- build --> B[build<br/>Opus, medium]
    TR -- deep --> D[deep<br/>Opus, high]
    Q --> V[verifier<br/>Sonnet, medium]
    B --> V
    D --> V
    V -- PASS --> DONE[Done]
    V -- FAIL --> R{Why?}
    R -- stopped early / skipped tests --> E1[same agent, effort +1]
    R -- full context, still wrong --> E2[next model up:<br/>quick to build,<br/>build/deep to escalate<br/>Fable, high]
    E1 --> V2[verifier]
    E2 --> V2
    V2 -- FAIL again --> U[Stop and report<br/>both FAIL logs]
```

## Routing table

| Agent | Model | Effort | Why |
|---|---|---|---|
| triage | sonnet | low | Classification is a short, cheap job. Read-only tools, JSON-only reply, project memory of routes that worked. |
| quick | sonnet | medium | Small, well-specified 1-2 file changes don't need Opus. |
| build | opus | medium | Normal features and bug fixes. Opus at its default effort is the everyday workhorse. |
| deep | opus | high | Architecture, migrations, auth, payments, data isolation, or anything unclear: read widely, think longer. |
| escalate | fable | high | Only after a verified FAIL where the previous agent had full context. The expensive model is used rarely and with evidence. |
| verifier | sonnet | medium | Runs the checks and reads the diff. Read and Bash only, never edits. |

Triage has one rule that beats size: a change that touches auth, payments, migrations or tenant/user data isolation is always `deep` and high risk, even if it is one line. This was added after a test in which triage sent a one-line auth change to `quick` (see Results).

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

- copies the six agents to `agents/`. If an agent with the same name already exists and differs, it refuses and changes nothing, unless you pass `--force` / `-Force`.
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

1. Start Claude Code in any repo and run `/agents`. You should see triage, quick, build, deep, escalate and verifier.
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

## Uninstall

```bash
./uninstall.sh          # or .\uninstall.ps1
```

This removes exactly what was installed: the marker block, the six agents (it keeps any you edited after install unless you pass `--force`), the two hook scripts and the two hook entries in `settings.json`. Everything else stays. A file the installer created is deleted only if it ends up empty. Backups stay in `backup-goat-*/`.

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

## Known limitations

- **Routing is instructions, not enforcement.** The main session follows `CLAUDE.md`. It can skip triage, and nothing technically stops it. The routing log is how you see whether it did.
- **The retry and escalate path is untested.** No test produced a FAIL that needed a retry, so the escalate agent and triage's memory write have not been exercised.
- **The Stop hook is a nudge.** It blocks once per stop attempt. If Claude stops again while tests still fail, it lets it stop, so it can never trap a session. It only runs when the repo has `.claude/test-command` and uncommitted changes.
- **Every subagent has overhead.** Each one starts with a fresh context and re-reads files. For tiny tasks, triage plus verifier can cost more than just doing the task. That is why rule 1 keeps questions and 1-2 line edits in the main session.
- **It only applies to local Claude Code** (the CLI and the desktop app's Code tab). It does not apply to claude.ai chats, Projects, the mobile app or cloud sessions.
- Agent models are aliases (`sonnet`, `opus`, `fable`), so they follow whatever those aliases point to in your Claude Code version.

## Design decisions and credits

This setup is based on the **"Model Routing Playbook" by @donimas**. I made these changes:

- **Escalation moves along one axis at a time.** Depending on why the check failed, a retry raises either effort (same agent, it stopped early or skipped tests) or the model (it had full context but was still wrong), never both. That way a retry tells you which of the two was missing.
- **A test gate that is safe to install globally.** The Stop hook does nothing unless a repo opts in with `.claude/test-command` and has uncommitted changes. It respects `stop_hook_active`, so it blocks only once. If its JSON parser is missing it exits 1 ("test gate is OFF") rather than 2, so a broken setup never blocks Claude.
- **The triage domain rule.** Risky domains route to `deep` regardless of size, after a measured misroute.
- **No Haiku workers.** Anthropic's [cost and intelligence guide](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence) recommends comparing cost per completed task, not per token. It reports that small-model subagents on coding work cut cost but also cut pass rate, and suggests trying lower effort first. So the cheapest worker here is Sonnet at medium effort, and effort is the first thing a retry raises.
- **Main model left alone.** The installer never touches your `model` setting. Routing only decides which subagent and effort handle the work.

## Repo layout

```
agents/            six subagent definitions (installed to ~/.claude/agents/)
hooks/check.sh     Stop hook: test gate
hooks/log-subagent.js  SubagentStop hook: routing log
rules/routing.md   the CLAUDE.md routing section
settings/hooks.json  hook entries; the installer fills in the paths
scripts/goat.js    shared install/uninstall logic (node)
install.sh / install.ps1 / uninstall.sh / uninstall.ps1
```

## License

MIT
