// GOAT Stop hook (v3): makes the review of the final diff binding for heavy work.
//
// Applies when this session launched an implementer and the work is heavy:
// the planner ran, or a task folder's task.md says "Tier: T2" or "Tier: T3".
// The stop is allowed only when a reviewer report exists that is NEWER than
// the last code change in the working tree, and that report either says
// "Verdict: PASS" or the task.md has a filled "## Escalations" section (the
// router stopped to ask the user after the review loops ran out).
//
// v2 counted agent launches ("a reviewer launched after the last
// implementer"). That broke in round 2: while an implementer ran in the
// background, every attempt to stop used up a block, and the gate gave up
// before the review. v3 changes two things:
//  - it compares file times (last code change vs newest reviewer report), so
//    the order of launches no longer matters;
//  - while a GOAT agent launched by this session has not stopped yet, the gate
//    lets the stop through without counting a block. Background agents wake
//    the main session when they finish (Claude Code behaviour; not verified by
//    this repo's tests), and the gate runs again at the next stop.
// Loop guard: at most MAX_BLOCKS blocks per code change; a newer change resets
// the count. Bypass: GOAT_REVIEW_GATE=off. Fails open on any internal error.
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./goat-lib');

const MAX_BLOCKS = 3;
const WAIT_FOR = ['planner', 'implementer', 'test-runner', 'debugger', 'reviewer', 'security-reviewer'];

function statePath(sid) {
  return path.join(lib.CONFIG_DIR(), 'goat-state', String(sid).replace(/[^\w.-]/g, '_') + '.review.json');
}

// Task folders under .goat/work/: task.md text and the newest reviewer report.
function taskFolders(root) {
  const base = lib.workDir(root);
  let names = [];
  try { names = fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch (e) { return []; }
  return names.map(name => {
    const dir = path.join(base, name);
    let task = '';
    try { task = fs.readFileSync(path.join(dir, 'task.md'), 'utf8'); } catch (e) { /* none */ }
    let review = null;
    try {
      for (const f of fs.readdirSync(path.join(dir, 'reports'))) {
        if (!/^(security-)?reviewer(-\d+)?\.md$/.test(f)) continue;
        const p = path.join(dir, 'reports', f);
        const mtime = fs.statSync(p).mtimeMs;
        if (!review || mtime > review.mtime) review = { file: p, mtime };
      }
    } catch (e) { /* no reports */ }
    return { name, dir, task, review };
  });
}

const heavyTier = task => /^Tier:\s*T[23]\b/mi.test(task);
function verdict(file) {
  try {
    const m = /^(?:Verdict|Status):\s*\**\s*(PASS|FAIL)\b/mi.exec(fs.readFileSync(file, 'utf8'));
    return m ? m[1].toUpperCase() : null;
  } catch (e) { return null; }
}
function escalated(task) {
  const i = task.search(/^## Escalations/m);
  if (i < 0) return false;
  const rest = task.slice(i).split('\n').slice(1).join('\n');
  const body = rest.split(/^## /m)[0].replace(/<!--[\s\S]*?-->/g, '')
    .split('\n').filter(l => !/^\s*<[^>]*>\s*$/.test(l)).join('\n').trim();   // template placeholders don't count
  return body.length > 0;
}

function block(sid, st, change, reason) {
  if (st.change !== change) st = { change, blocks: 0 };
  if (st.blocks >= MAX_BLOCKS) {
    lib.appendLog({ event: 'review-gate', session_id: sid, decision: 'allow', why: `gave up after ${MAX_BLOCKS} blocks for this change` });
    return;
  }
  st.blocks += 1;
  try {
    fs.mkdirSync(path.dirname(statePath(sid)), { recursive: true });
    fs.writeFileSync(statePath(sid), JSON.stringify(st));
  } catch (e) { /* state is best effort */ }
  lib.appendLog({ event: 'review-gate', session_id: sid, decision: 'block', block_number: st.blocks, why: reason });
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: `GOAT review gate: ${reason} The user requires a reviewer (Agent tool, subagent_type "reviewer") to review the ` +
      'final diff of heavy (T2/T3) work after the last code change: run goat-task diff and the test-runner, then the reviewer with ' +
      'the task folder, and act on its verdict (max 2 review loops; then write what was tried under "## Escalations" in task.md and ' +
      'stop to ask the user). The user can set GOAT_REVIEW_GATE=off to bypass.',
  }));
}

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) { process.exit(0); }
  try {
    if (/^(off|0|false)$/i.test(process.env.GOAT_REVIEW_GATE || '')) process.exit(0);
    const sid = j.session_id;
    if (!sid) process.exit(0);
    const entries = lib.readLog().filter(e => e.session_id === sid);
    const launches = entries.filter(e => e.event === 'launch' && e.decision !== 'deny');
    if (!launches.some(e => e.subagent_type === 'implementer')) process.exit(0);

    const root = lib.projectRoot(j.cwd);
    const folders = taskFolders(root);
    const heavy = launches.some(e => e.subagent_type === 'planner') || folders.some(f => heavyTier(f.task));
    if (!heavy) process.exit(0);

    // Agents still running (launched, no SubagentStop yet): let the stop
    // through uncounted; the gate checks again at the next stop.
    const running = WAIT_FOR.filter(t =>
      launches.filter(e => e.subagent_type === t).length > entries.filter(e => e.event === 'stop' && e.agent_type === t).length);
    if (running.length) {
      lib.appendLog({ event: 'review-gate', session_id: sid, decision: 'wait', why: `still running: ${running.join(', ')}` });
      process.exit(0);
    }

    const sessionStart = entries.length ? (Date.parse(entries[0].time) || 0) : 0;
    const change = lib.lastCodeChange(root, sessionStart);
    if (!change) process.exit(0);                          // nothing changed in the working tree
    let st = { change: 0, blocks: 0 };
    try { st = JSON.parse(fs.readFileSync(statePath(sid), 'utf8')); } catch (e) { /* first time */ }

    const latest = folders.filter(f => f.review).sort((a, b) => b.review.mtime - a.review.mtime)[0];
    if (!latest || latest.review.mtime <= change) {
      block(sid, st, change, latest
        ? 'the newest reviewer report is older than the last code change.'
        : 'no reviewer report exists for this heavy task.');
      process.exit(0);
    }
    const v = verdict(latest.review.file);
    if (v === 'PASS' || escalated(latest.task)) {
      lib.appendLog({ event: 'review-gate', session_id: sid, decision: 'allow', why: v === 'PASS' ? 'review PASS after the last change' : 'review not PASS, escalated to the user' });
      process.exit(0);
    }
    block(sid, st, change, `the newest review says ${v || 'no verdict'} and task.md has no Escalations entry.`);
  } catch (e) {
    process.stderr.write('goat review gate error, allowing the stop: ' + e.message + '\n');
  }
  process.exit(0);
})();
