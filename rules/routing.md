## Routing (GOAT)
1. Questions, explanations and 1-2 line edits: do them yourself, no subagents.
2. Otherwise call triage first, then the agent matching its route (quick, build, deep) with the full task and triage JSON, then the verifier with the task, triage's risk and checks, and the worker's REPORT.
3. On FAIL, retry once based on the verifier's Failure type: diligence -> same agent with an effort parameter one level above its default (quick: high, build: high, deep: xhigh); capability -> next model up (quick -> build; build or deep -> xdeep); environment -> no retry, report to the user what couldn't run. Every retry gets the task, triage JSON, the first worker's REPORT and the verifier's FAIL log, so it is never a blind repeat. If the retry fails, stop and report to the user with both FAIL logs.
4. After any escalation, ask triage to save one line to its memory: "<task pattern> -> <route that worked>".
5. Never pass a model parameter when calling an agent. Pass effort only for a retry.
