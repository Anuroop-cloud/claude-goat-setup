# claude-goat-setup: /wolf

`/wolf` is an on-demand Claude Code command. Without it, nothing changes: a plain session, Sonnet by default, no extra rules, hooks or CLAUDE.md text. Type `/wolf <task>` at the start of a task and, for that session only, this procedure loads:

1. **Search: Haiku.** `wolf-scout` finds code (read-only).
2. **Build: Sonnet**, or Opus if you picked it for a hard task. The builder writes the tests first, then the code.
3. **Test: Haiku.** `wolf-tests` runs the tests through `wolf-run` and returns the exit code and every failure **verbatim**, never summarized. The full log is saved in `.wolf/logs/`. The skill tells the builder never to run the suite itself.
4. **Escalate: Opus.** If the builder fails the same tests twice, `wolf-fixer` (Opus) gets the verbatim failures and fixes them in the same session. (You can also type `/model opus` yourself.)
5. **Review: Opus, always.** When the tests pass, one `wolf-reviewer` pass reads a review pack (your task text, the full diff since the task started, a fresh unfiltered test run). This is a fixed rule written in the skill, not the builder's judgment. If it finds blocking issues, the builder fixes them once, `wolf-tests` reruns, and then it commits.
6. **Long session.** The builder writes `HANDOFF.md` (goal, status, files, changes, what failed and why with test output, test command, next step) and you run `/clear`.

The model choices are real settings, not advice: each agent file sets `model:` in its frontmatter (`haiku`, `haiku`, `opus`, `opus`). The skill does not pin the builder, so it runs on whatever model your session uses.

## Round 4 results (measured, one run per setup)

Task r4, graded by the same hidden tests, fuzz cases and spec checks. USD are API list prices computed from the session transcripts, not what a plan bills. **One run per setup is a small sample: it shows what happened on this task, not a general saving.** Raw files: [orchestrator-comparison](https://github.com/Anuroop-cloud/orchestrator-comparison), branch `round4-results`.

| Run | Setup | Hidden | Fuzz | Spec | Cost | Wall | Tokens |
|---|---|---|---|---|---|---|---|
| S2 | Sonnet alone | 91/91 | 5/5 | 40/40 | **$0.358** | 113 s | 277k |
| S3 | Sonnet builds + forced Opus review | 91/91 | 5/5 | 40/40 | **$0.778** | 253 s | 577k |
| A0 | Plain Opus | 91/91 | 5/5 | 40/40 | **$0.858** | 221 s | 444k |
| S1 | Old "slim" setup on Opus | 91/91 | 5/5 | 40/40 | **$1.232** | 315 s | 521k |
| A1 | Opus + separate review | 91/91 | 5/5 | 40/40 | **$2.069** | 527 s | 1.04M |

Every setup passed every graded check on this task, so the table shows cost, not quality. Sonnet + forced Opus review (S3) cost 9% less than plain Opus here. Sonnet alone cost 42% of plain Opus. `/wolf` is built around S3's shape. **`/wolf` itself has not been measured**: it adds the Haiku test-runner and an escalation path that S3 did not use (in S2 the builder never called the test-runner, which is why this skill orders it to).

## Quick start

**Prerequisites:** [Claude Code](https://code.claude.com) (recent), `node` 18+, `git`. On Windows, Claude Code uses Git Bash, which the skill's shell steps need. Works on macOS, Linux and Windows.

**1. Install as a plugin (recommended: one command, updates through Claude Code).** In Claude Code:
```
/plugin marketplace add Anuroop-cloud/claude-goat-setup
/plugin install wolf@wolf
```
(or in a shell: `claude plugin marketplace add Anuroop-cloud/claude-goat-setup` then `claude plugin install wolf@wolf`). Update later with `/plugin marketplace update wolf`. Run it as **`/wolf:wolf <task>`**: plugin skills are prefixed with the plugin name, and the four agents appear as `wolf:wolf-scout`, `wolf:wolf-tests`, `wolf:wolf-reviewer`, `wolf:wolf-fixer`. To remove it: `/plugin uninstall wolf@wolf`. Don't use the plugin and the copy-installer below at the same time: you would get two copies.

**Alternative: copy installer.** (Installs as plain `/wolf`.) Writes four agents and one skill folder into `~/.claude`, or `$CLAUDE_CONFIG_DIR` if set; it does not touch CLAUDE.md, hooks or env.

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
(`./install.sh` and `.\install.ps1` are wrappers for the same command.)

The installer never overwrites a file of yours silently. If you already have a file with the same name as one it ships (for example your own `agents/wolf-tests.md`), it stops, lists it and changes nothing; `--force` replaces it after copying it to `~/.claude/backup-wolf-<timestamp>/`. Every file it changes is copied there first.

**2. Use it.** Open Claude Code in a git repository, pick your model (Sonnet by default; `/model opus` for a hard task) and type the task after `/wolf`:
```
/wolf add a --json flag to the export command, with tests
```
`/wolf` appears in the `/` menu. It only runs when you type it; the model cannot start it. Without it, your session is unchanged. It commits to the current branch when done and never pushes.

**3. Uninstall / restore.**
```bash
node scripts/wolf.js uninstall    # removes only the files /wolf installed
```
To restore the previous state of any file, copy it back from `~/.claude/backup-wolf-<timestamp>/` (same relative path). Backups are never deleted by the installer.

Options: `--set-model sonnet` sets your default model; `--remove-goat` first removes an older GOAT setup (v1 to slim) as recorded in its `.goat-install.json`, leaving any hook that is not GOAT's. `node scripts/wolf.js verify` checks the installed files against this repo.

## What is in the repo

```
.claude-plugin/            plugin.json + marketplace.json (the plugin)
skills/wolf/SKILL.md          the procedure (user-typed only: disable-model-invocation)
skills/wolf/bin/wolf-run.js   test wrapper: full log on disk, exit code first, failures never shortened
skills/wolf/bin/wolf-review-pack.js   spec + diff since .wolf/base + fresh test run, for the reviewer
agents/wolf-scout.md          Haiku, read-only search
agents/wolf-tests.md          Haiku, runs tests, copies failures verbatim
agents/wolf-reviewer.md       Opus (high), read-only, blocking issues only
agents/wolf-fixer.md          Opus, used only after two failed test runs
scripts/wolf.js               install, uninstall, verify
test/                         node:test suites, temp dirs only: node --test test/*.test.js
```

## Known limits

- The four agent descriptions are visible in every session (a few lines in the subagent list), because Claude Code loads agents from `~/.claude/agents`. Their prompts only run if called.
- A skill cannot change the session's model. "Switch to Opus" is done by delegating the fix to the Opus `wolf-fixer`, which starts with the failure output and not the builder's context.
- The old slim hooks (served-model check, test-command rewrite, stop gate) were removed: they were always on. Nothing now verifies which model actually served a helper; check with `/agents` or the session transcript.
- Only local Claude Code, only git repos.

## History

Round 3: plain Opus $0.645 vs GOAT v3 $1.579 (one task, one run each). v2 and v3 are on `main` history and `goat-v3`. "slim" (branch `goat-slim`) is replaced by `/wolf`. Based on the "Model Routing Playbook" by @donimas.

MIT
