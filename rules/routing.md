## Routing (GOAT)
1. Questions, explanations and 1-2 line edits: do them yourself, no subagents.
2. Otherwise call triage first, then the agent matching its route (quick, build, deep) with the full task and triage JSON, then the verifier with triage's risk and checks.
3. On FAIL, retry once: skipped a file / stopped early / didn't run tests -> same agent with an effort parameter one level higher; full context but still wrong -> next model up (quick -> build; build or deep -> escalate). If the retry fails, stop and report to the user with both FAIL logs.
4. After any escalation, ask triage to save one line to its memory: "<task pattern> -> <route that worked>".
5. Never pass a model parameter when calling an agent. Pass effort only for a retry.
