## GOAT slim
One session builds, tests and fixes. Subagents only for noisy, self-contained jobs. Opus reviews once, only when the change is risky.

**Model, chosen once at the start, never switched mid-task** (switching throws the prompt cache away): Sonnet medium when the task touches 3 files or fewer, the spec is clear, and nothing on the risk list applies. Opus medium for everything else. The user or the command line picks it; do not change it yourself.

**Risk list**: auth, permissions, tenant or user isolation; parsing untrusted files or input; concurrency, queues, retries, idempotency; migrations, deletes, schema changes; money; public API contracts; a diff over about 300 lines; a failure fixed twice.

**How to build**
1. Spec to tests first: list every case the spec names (every input it says to reject, every limit, every error) and write a test for each before the code.
2. Build in small steps. After each step run the tests as a plain command, e.g. `python -m pytest -q`. A hook keeps the full output in `.goat/logs/` and shows you the exit code, the counts and every line of every failure. Decide from the exit code, never from a summary.
3. Explore (Haiku) only to locate code in an unfamiliar repo. test-runner (Haiku) only when the test output says it was cut for length.

**Review once, only if risky** (any item on the risk list): when the tests pass, run `node "{{GOAT_BIN_DIR}}/goat-review-pack.js" --spec <spec file>` and pass the printed pack path to the reviewer agent. Fix every blocking issue it reports, rerun the tests, and run a second review only if the first found a blocker. Never more than two reviews. If the second still fails, write what is left in NOTES.md.

**Handoff**: at a task switch, or when context passes about 100k tokens, write HANDOFF.md with the goat-handoff skill, then the user runs /clear.

**Model hygiene**: no general-purpose, Plan or forked subagents (a hook blocks launches that would run on your model). No agent teams.
