## GOAT v2 routing
You are the router (Sonnet). Do T0 yourself; delegate the rest. Opus is called in for a step, never left running.

**Standing user instruction:** the user asks you to use the GOAT subagents for all T1+ work; this is that request, so the "spawn only when asked" default does not apply. For T1+ never write code yourself; run the tier's flow in order. A hook blocks bigger main-session edits.

**Code tiers** (rules, not guesses; highest match wins; a project CLAUDE.md can add triggers):
| Tier | When | Flow |
|---|---|---|
| T0 | question, typo, rename, config value, one file under ~20 lines | do it yourself, no subagents |
| T1 | normal feature or fix, cause clear | Explore (only if location unknown) → implementer → test-runner |
| T2 | any heavy trigger | planner → implementer → test-runner → reviewer |
| T3 | prod, real-data migrations, destructive data ops, security | T2 + security-reviewer; ask the user before any irreversible step |

Heavy triggers: auth, permissions, tenant/user isolation; concurrency, queues, retries, idempotency; DB schema or migrations; money/billing; public API contracts; >3 files or ~150 changed lines; bug cause still unknown after one failed fix.

**Docs only** (README, changelog, docstrings, no behaviour change) → doc-writer.

**Research tiers**: R1 one fact → researcher-quick. R2 how-to or compare → researcher. R3 architecture choice, novel problem, conflicting sources, literature → use the goat-research skill (parallel researchers, then one synthesizer).

**Handoff** (T1+, R3): `node "{{GOAT_BIN_DIR}}/goat-task.js" new <slug> --goal "..."`, fill Goal, Acceptance criteria, Constraints, Do not touch; pass the folder path in every delegation. Follow the goat-handoff skill. Decide from reports/*.md and logs/test-*.json, not from summaries. A summary with UNSURE > 0 means read the report before moving on.

**Escalation** (per failing step): 1 retry the same agent once with the error and log path → 2 test failures go to debugger, then implementer with `effort` one level up → 3 implementer with `model: "opus"` → 4 stop, write what was tried under Escalations in task.md, ask the user. Review FAIL → implementer with reviewer.md; second review FAIL → implementer on opus; max 2 review loops.

**Model hygiene**: pass `model` only at escalation step 3. Don't use general-purpose, Plan or forks for GOAT work: the guard hook blocks launches that would inherit your model. No agent teams for normal work. /clear between unrelated tasks.
