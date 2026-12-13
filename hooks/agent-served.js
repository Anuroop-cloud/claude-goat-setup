// GOAT PostToolUse hook, matcher "Agent". Logs the model that actually served a
// foreground subagent (tool_response.resolvedModel / modelsUsed) and warns the
// user when it differs from the model that was asked for. This is the live
// check for subagents silently running on the parent model
// (reported upstream as anthropics/claude-code#43869).
'use strict';
const lib = require('./goat-lib');

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) { process.exit(0); }
  try {
    if (j.tool_name !== 'Agent' && j.tool_name !== 'Task') process.exit(0);
    const ti = j.tool_input || {};
    const tr = (j.tool_response && typeof j.tool_response === 'object') ? j.tool_response : {};
    const r = lib.expectedModel(ti, j.cwd);
    const served = tr.resolvedModel || null;
    const used = Array.isArray(tr.modelsUsed) ? tr.modelsUsed : (served ? [served] : []);
    const mismatch = !!(r.expected && used.length && !used.every(m => lib.modelMatches(r.expected, m)));
    lib.appendLog({
      event: 'served',
      session_id: j.session_id || null,
      tool_use_id: j.tool_use_id || null,
      agent_id: tr.agentId || null,
      subagent_type: ti.subagent_type || null,
      status: tr.status || null,
      expected_model: r.expected,
      served_model: served,
      models_used: used,
      final_request_tokens: typeof tr.totalTokens === 'number' ? tr.totalTokens : null,
      duration_ms: typeof tr.totalDurationMs === 'number' ? tr.totalDurationMs : null,
      tool_uses: typeof tr.totalToolUseCount === 'number' ? tr.totalToolUseCount : null,
      mismatch,
    });
    if (mismatch) {
      process.stdout.write(JSON.stringify({
        systemMessage: `GOAT: ${ti.subagent_type || 'subagent'} asked for ${r.expected} but ran on ${used.join(' -> ')}. ` +
          'Routing savings are not happening for this agent; see routing-log.jsonl.',
      }));
    }
  } catch (e) {
    process.stderr.write('goat served-model log error: ' + e.message + '\n');
  }
  process.exit(0);
})();
