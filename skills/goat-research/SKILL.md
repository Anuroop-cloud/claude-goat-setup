---
name: goat-research
description: GOAT R3 deep research. Use for architecture choices, novel problems, conflicting sources or literature reviews. Runs parallel Sonnet researchers, then one Opus synthesizer at high effort.
argument-hint: "[question]"
---
# GOAT R3 deep research

Cheap models read, Opus thinks. Opus never reads raw web pages; it reads short, sourced notes.

1. Create the task folder: `node "{{GOAT_BIN_DIR}}/goat-task.js" new <slug> --goal "<the decision to make>"`. In task.md fill Goal (the question and what a good answer lets the user decide), Constraints (budget, stack, deadlines, must-haves) and Acceptance criteria (what the answer must cover).
2. Split the question into 2 or 3 sub-questions that do not overlap (for example: option A in depth, option B in depth, real-world failure reports). Write them under "## Decisions" as "R3 split: ...".
3. Launch the researchers in ONE message so they run in parallel: `researcher` agents, one per sub-question, each told its sub-question, the folder path and its report name (reports/researcher-1.md, -2.md, -3.md). Restate any project rule they need; they don't load CLAUDE.md.
4. Wait for all of them. If one returns BLOCKED or its UNSURE line shows a gap that matters, rerun that one researcher once with the gap named. Do not start the synthesizer on incomplete notes without saying so in its prompt.
5. Launch `synthesizer` with the folder path. It reads task.md and every reports/researcher*.md and writes reports/synthesizer.md.
6. Answer the user from reports/synthesizer.md: the decision, the top reasons, what was rejected and why, confidence, and every item in its "Unsure or skipped" section. Link the report path.

Use R2 (one `researcher`) instead when one source type answers it or the user wants a how-to, and R1 (`researcher-quick`) for a single fact.
