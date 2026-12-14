// GOAT Stop hook: makes the T2 review step binding.
// If this session ran the T2 flow (it launched the planner) and launched an
// implementer, it may only finish once a reviewer was launched after the last
// implementer launch. Otherwise the stop is blocked with an instruction to run
// the test-runner and reviewer (v2 T2 flow). Read from routing-log.jsonl
// (agent-guard logs every launch with session_id).
// Loop guard: blocks at most MAX_BLOCKS times per session, then lets go.
// Bypass: GOAT_REVIEW_GATE=off. Fails open on any internal error.
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./goat-lib');

const MAX_BLOCKS = 2;

function launches(sid) {
  let lines;
  try { lines = fs.readFileSync(lib.LOG_FILE(), 'utf8').split('\n'); } catch (e) { return []; }
  const out = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      const e = JSON.parse(l);
      if (e.event === 'launch' && e.session_id === sid && e.decision !== 'deny') out.push(e);
    } catch (err) { /* partial line */ }
  }
  return out;
}

function statePath(sid) {
  return path.join(lib.CONFIG_DIR(), 'goat-state', String(sid).replace(/[^\w.-]/g, '_') + '.review.json');
}

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) { process.exit(0); }
  try {
    if (/^(off|0|false)$/i.test(process.env.GOAT_REVIEW_GATE || '')) process.exit(0);
    const sid = j.session_id;
    if (!sid) process.exit(0);
    const ls = launches(sid);
    const isT2 = ls.some(e => e.subagent_type === 'planner');
    let lastImpl = -1;
    ls.forEach((e, i) => { if (e.subagent_type === 'implementer') lastImpl = i; });
    if (!isT2 || lastImpl < 0) process.exit(0);
    const reviewed = ls.slice(lastImpl + 1).some(e => e.subagent_type === 'reviewer' || e.subagent_type === 'security-reviewer');
    if (reviewed) process.exit(0);

    let st = { blocks: 0 };
    try { st = JSON.parse(fs.readFileSync(statePath(sid), 'utf8')); } catch (e) { /* first time */ }
    if (st.blocks >= MAX_BLOCKS) {
      lib.appendLog({ event: 'review-gate', session_id: sid, decision: 'allow', why: `gave up after ${MAX_BLOCKS} blocks` });
      process.exit(0);
    }
    st.blocks += 1;
    try {
      fs.mkdirSync(path.dirname(statePath(sid)), { recursive: true });
      fs.writeFileSync(statePath(sid), JSON.stringify(st));
    } catch (e) { /* state is best effort */ }
    lib.appendLog({ event: 'review-gate', session_id: sid, decision: 'block', block_number: st.blocks });
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: 'GOAT review gate: this is a T2 task (the planner ran) and no reviewer has run since the last implementer. ' +
        'The user requires the full T2 flow: launch the test-runner, then the reviewer (Agent tool, subagent_type "reviewer") ' +
        'with the task folder, act on its verdict, and only then finish. The user can set GOAT_REVIEW_GATE=off to bypass.',
    }));
  } catch (e) {
    process.stderr.write('goat review gate error, allowing the stop: ' + e.message + '\n');
  }
  process.exit(0);
})();
