// GOAT PreToolUse hook, matcher "Agent". Blocks a subagent launch that would
// silently run on the parent's model (no model on the call and none in the
// agent file), and logs every launch to routing-log.jsonl.
// Fails open: if anything goes wrong it allows the call and says why on stderr,
// so a broken hook can never stop Claude from working.
'use strict';
const lib = require('./goat-lib');

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) {
    process.stderr.write('goat guard: could not parse hook input, allowing the call\n');
    process.exit(0);
  }
  try {
    if (j.tool_name !== 'Agent' && j.tool_name !== 'Task') process.exit(0);
    const ti = j.tool_input || {};
    const r = lib.expectedModel(ti, j.cwd);
    const bypass = /^(off|0|false)$/i.test(process.env.GOAT_GUARD || '');
    const block = r.inherits && !bypass;
    lib.appendLog({
      event: 'launch',
      session_id: j.session_id || null,
      cwd: j.cwd || null,
      parent: j.agent_type || 'main',
      tool_use_id: j.tool_use_id || null,
      subagent_type: ti.subagent_type || null,
      description: ti.description || null,
      requested_model: ti.model || null,
      definition_model: r.def ? r.def.model : null,
      expected_model: r.expected,
      effort: ti.effort || (r.def && r.def.effort) || null,
      definition_source: r.def ? r.def.source : (r.unknown ? 'unknown' : null),
      why: r.why,
      decision: block ? 'deny' : 'allow',
    });
    if (block) {
      const who = ti.subagent_type ? `"${ti.subagent_type}"` : 'This launch';
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason:
            `GOAT guard: ${who} would run on the parent model (${r.why}). ` +
            'Use a GOAT agent (Explore, researcher-quick, researcher, synthesizer, planner, implementer, ' +
            'test-runner, debugger, reviewer, security-reviewer, doc-writer) or pass model explicitly. ' +
            'The user can set GOAT_GUARD=off to bypass.',
        },
      }));
    }
  } catch (e) {
    process.stderr.write('goat guard error, allowing the call: ' + e.message + '\n');
  }
  process.exit(0);
})();
