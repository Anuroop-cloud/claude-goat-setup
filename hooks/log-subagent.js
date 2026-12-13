// GOAT SubagentStop hook: one JSON line per finished subagent in
// <claude config dir>/routing-log.jsonl. SubagentStop input has no model field,
// so the model is read from the subagent's own transcript (last assistant
// message). Works for background subagents, which PostToolUse can't see.
'use strict';
const fs = require('fs');
const lib = require('./goat-lib');

function lastModel(file) {
  try {
    const lines = fs.readFileSync(lib.expandHome(file), 'utf8').trimEnd().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const e = JSON.parse(lines[i]);
        if (e.type === 'assistant' && e.message && e.message.model) return e.message.model;
      } catch (err) { /* partial line */ }
    }
  } catch (e) { /* transcript not written yet */ }
  return null;
}

(async () => {
  try {
    const j = JSON.parse(await lib.readStdin());
    lib.appendLog({
      event: 'stop',
      session_id: j.session_id || null,
      cwd: j.cwd || null,
      agent_id: j.agent_id || null,
      agent_type: j.agent_type || null,
      effort: (j.effort && j.effort.level) || (typeof j.effort === 'string' ? j.effort : null),
      model: lastModel(j.agent_transcript_path),
      transcript: j.agent_transcript_path || null,
    });
  } catch (e) {
    process.stderr.write('goat routing log: ' + e.message + '\n');
  }
  process.exit(0);
})();
