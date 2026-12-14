// Tests for the GOAT hooks, run against sample hook inputs shaped like the ones
// Claude Code sends (fields from code.claude.com/docs/en/hooks). Every test
// uses a temp CLAUDE_CONFIG_DIR, so the real ~/.claude is never touched.
'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const HOOKS = path.join(REPO, 'hooks');
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'goat-hook-')); dirs.push(d); return d; }

// A config dir with the repo's agents installed as user agents, and a project dir.
function setup() {
  const config = tmp();
  fs.mkdirSync(path.join(config, 'agents'));
  for (const f of fs.readdirSync(path.join(REPO, 'agents'))) fs.copyFileSync(path.join(REPO, 'agents', f), path.join(config, 'agents', f));
  const project = tmp();
  fs.mkdirSync(path.join(project, '.git'));
  return { config, project };
}
function run(hook, input, env = {}) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, hook)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { ...process.env, GOAT_GUARD: '', ...env },
    encoding: 'utf8',
  });
  let json = null;
  try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (e) { /* not JSON */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
const log = config => {
  const f = path.join(config, 'routing-log.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
};
const launch = (project, toolInput, id = 'tu1') => ({
  session_id: 's1', cwd: project, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id,
  tool_input: { prompt: 'p', description: 'd', ...toolInput },
});
const decision = r => (r.json && r.json.hookSpecificOutput ? r.json.hookSpecificOutput.permissionDecision : undefined);

test('guard allows a GOAT agent whose file pins a model, and logs the launch', () => {
  const { config, project } = setup();
  const r = run('agent-guard.js', launch(project, { subagent_type: 'implementer' }), { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.err);
  assert.equal(decision(r), undefined, r.out);
  const [e] = log(config);
  assert.equal(e.event, 'launch');
  assert.equal(e.subagent_type, 'implementer');
  assert.equal(e.expected_model, 'sonnet');
  assert.equal(e.effort, 'medium');
  assert.equal(e.decision, 'allow');
});

test('guard: a per-call model wins over the agent file', () => {
  const { config, project } = setup();
  const r = run('agent-guard.js', launch(project, { subagent_type: 'implementer', model: 'opus' }), { CLAUDE_CONFIG_DIR: config });
  assert.equal(decision(r), undefined, r.out);
  assert.equal(log(config)[0].expected_model, 'opus');
});

test('guard denies launches that would inherit the parent model', () => {
  const { config, project } = setup();
  fs.writeFileSync(path.join(config, 'agents', 'mine.md'), '---\nname: mine\ndescription: x\n---\nbody\n');
  for (const ti of [{ subagent_type: 'general-purpose' }, { subagent_type: 'Plan' }, {}, { subagent_type: 'mine' }]) {
    const r = run('agent-guard.js', launch(project, ti), { CLAUDE_CONFIG_DIR: config });
    assert.equal(r.code, 0);
    assert.equal(decision(r), 'deny', `${JSON.stringify(ti)} -> ${r.out}`);
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /GOAT_GUARD=off/);
  }
  assert.ok(log(config).every(e => e.decision === 'deny'));
});

test('guard allows general-purpose when a model is passed', () => {
  const { config, project } = setup();
  const r = run('agent-guard.js', launch(project, { subagent_type: 'general-purpose', model: 'haiku' }), { CLAUDE_CONFIG_DIR: config });
  assert.equal(decision(r), undefined, r.out);
});

test('guard: a project agent overrides the user agent of the same name', () => {
  const { config, project } = setup();
  fs.mkdirSync(path.join(project, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', 'agents', 'impl.md'), '---\nname: implementer\nmodel: opus\n---\n');
  run('agent-guard.js', launch(project, { subagent_type: 'implementer' }), { CLAUDE_CONFIG_DIR: config });
  const [e] = log(config);
  assert.equal(e.expected_model, 'opus');
  assert.equal(e.definition_source, 'project');
});

test('guard fails open on bad input and can be switched off', () => {
  const { config, project } = setup();
  const bad = run('agent-guard.js', 'not json', { CLAUDE_CONFIG_DIR: config });
  assert.equal(bad.code, 0);
  assert.equal(decision(bad), undefined);
  const off = run('agent-guard.js', launch(project, { subagent_type: 'general-purpose' }), { CLAUDE_CONFIG_DIR: config, GOAT_GUARD: 'off' });
  assert.equal(decision(off), undefined, off.out);
});

test('served hook flags a model mismatch with a systemMessage and logs it', () => {
  const { config, project } = setup();
  run('agent-guard.js', launch(project, { subagent_type: 'Explore' }, 'tu9'), { CLAUDE_CONFIG_DIR: config });
  const post = {
    session_id: 's1', cwd: project, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu9',
    tool_input: { subagent_type: 'Explore', prompt: 'p' },
    tool_response: { status: 'completed', agentId: 'a9', resolvedModel: 'claude-opus-5-5', modelsUsed: ['claude-opus-5-5'], totalDurationMs: 5 },
  };
  const r = run('agent-served.js', post, { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.err);
  assert.match(r.json.systemMessage, /Explore asked for haiku but ran on claude-opus-5-5/);
  const served = log(config).find(e => e.event === 'served');
  assert.equal(served.agent_id, 'a9');
  assert.equal(served.mismatch, true);
});

test('served hook is silent when the model matches', () => {
  const { config, project } = setup();
  const post = {
    session_id: 's1', cwd: project, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu3',
    tool_input: { subagent_type: 'implementer' },
    tool_response: { status: 'completed', agentId: 'a3', resolvedModel: 'claude-sonnet-5-5' },
  };
  const r = run('agent-served.js', post, { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.out.trim(), '');
  assert.equal(log(config)[0].mismatch, false);
});

test('SubagentStop logger reads the served model from the subagent transcript', () => {
  const { config, project } = setup();
  const tr = path.join(tmp(), 'agent-a7.jsonl');
  fs.writeFileSync(tr, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', model: 'claude-haiku-5-5', usage: { input_tokens: 1, output_tokens: 1 } } }),
    '{"partial',
  ].join('\n'));
  const r = run('log-subagent.js', {
    session_id: 's1', cwd: project, hook_event_name: 'SubagentStop', agent_id: 'a7', agent_type: 'Explore',
    agent_transcript_path: tr, effort: { level: 'low' },
  }, { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.err);
  const [e] = log(config);
  assert.equal(e.event, 'stop');
  assert.equal(e.agent_type, 'Explore');
  assert.equal(e.model, 'claude-haiku-5-5');
  assert.equal(e.effort, 'low');
});

test('work-only hook allows writes under .claude/work and denies the rest', () => {
  const { project } = setup();
  const input = file => ({ cwd: project, hook_event_name: 'PreToolUse', tool_name: 'Write', agent_type: 'reviewer', tool_input: { file_path: file, content: 'x' } });
  const ok = run('work-only.js', input(path.join(project, '.claude', 'work', 't', 'reports', 'reviewer.md')));
  assert.equal(decision(ok), undefined, ok.out);
  const rel = run('work-only.js', input('.claude/work/t/reports/r.md'));
  assert.equal(decision(rel), undefined, rel.out);
  for (const f of [path.join(project, 'src', 'app.js'), path.join(project, '.claude', 'work-evil', 'x'), path.join(project, '.claude', 'work', '..', 'settings.json')]) {
    const r = run('work-only.js', input(f));
    assert.equal(decision(r), 'deny', `${f} -> ${r.out}`);
  }
  assert.equal(decision(run('work-only.js', 'garbage')), 'deny');
});

test('Stop gate (check.sh) still blocks once on failing tests in a dirty repo', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const project = tmp();
  const git = (...a) => spawnSync('git', a, { cwd: project, encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return;
  fs.mkdirSync(path.join(project, '.claude'));
  fs.writeFileSync(path.join(project, '.claude', 'test-command'), 'echo "FAIL: boom"; exit 1');
  fs.writeFileSync(path.join(project, 'x.txt'), 'dirty');
  const input = JSON.stringify({ cwd: project, stop_hook_active: false, hook_event_name: 'Stop' });
  const r = spawnSync('bash', [path.join(HOOKS, 'check.sh')], { input, encoding: 'utf8', cwd: project });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /FAIL: boom/);
  const again = spawnSync('bash', [path.join(HOOKS, 'check.sh')], { input: JSON.stringify({ cwd: project, stop_hook_active: true }), encoding: 'utf8', cwd: project });
  assert.equal(again.status, 0);
  assert.equal(again.stdout.trim(), '');
});

// ---- main-edit-gate.js: delegation is binding beyond T0 -------------------
const gateInput = (project, tool, toolInput, extra = {}) => ({
  session_id: 'gate1', cwd: project, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, ...extra,
});
const body = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');

test('edit gate allows one small T0 edit in the main session', () => {
  const { config, project } = setup();
  const r = run('main-edit-gate.js', gateInput(project, 'Write', { file_path: path.join(project, 'src', 'a.py'), content: body(5) }), { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.err);
  assert.equal(decision(r), undefined, r.out);
});

test('edit gate denies a main-session edit past the T0 line budget', () => {
  const { config, project } = setup();
  const env = { CLAUDE_CONFIG_DIR: config };
  assert.equal(decision(run('main-edit-gate.js', gateInput(project, 'Write', { file_path: path.join(project, 'a.py'), content: body(15) }), env)), undefined);
  const r = run('main-edit-gate.js', gateInput(project, 'Edit', { file_path: path.join(project, 'a.py'), old_string: 'x', new_string: body(10) }), env);
  assert.equal(decision(r), 'deny', r.out);
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /implementer/);
  assert.equal(log(config).pop().decision, 'deny');
});

test('edit gate denies a second code file in the main session', () => {
  const { config, project } = setup();
  const env = { CLAUDE_CONFIG_DIR: config };
  run('main-edit-gate.js', gateInput(project, 'Write', { file_path: path.join(project, 'a.py'), content: 'x' }), env);
  const r = run('main-edit-gate.js', gateInput(project, 'Write', { file_path: path.join(project, 'b.py'), content: 'y' }), env);
  assert.equal(decision(r), 'deny', r.out);
});

test('edit gate allows subagents, .claude files, docs and files outside the project', () => {
  const { config, project } = setup();
  const env = { CLAUDE_CONFIG_DIR: config };
  const big = body(200);
  const cases = [
    gateInput(project, 'Write', { file_path: path.join(project, 'a.py'), content: big }, { agent_id: 'ag1', agent_type: 'implementer' }),
    gateInput(project, 'Write', { file_path: path.join(project, '.claude', 'work', 't', 'task.md'), content: big }),
    gateInput(project, 'Write', { file_path: path.join(project, 'README.md'), content: big }),
    gateInput(project, 'Write', { file_path: path.join(os.tmpdir(), 'scratch.py'), content: big }),
  ];
  for (const c of cases) assert.equal(decision(run('main-edit-gate.js', c, env)), undefined, JSON.stringify(c.tool_input.file_path));
});

test('edit gate denies shell writes to code files but not test runs or log redirects', () => {
  const { config, project } = setup();
  const env = { CLAUDE_CONFIG_DIR: config };
  const sh = command => decision(run('main-edit-gate.js', gateInput(project, 'Bash', { command }), env));
  assert.equal(sh("cat > src/service.py <<'EOF'\nprint(1)\nEOF"), 'deny');
  assert.equal(sh('echo x | tee -a src/mod.ts'), 'deny');
  assert.equal(sh('.venv/Scripts/python scripts/run_acceptance.py > out.txt 2>&1'), undefined);
  assert.equal(sh('python -m pytest tests -q'), undefined);
  assert.equal(sh('git diff > .claude/work/t/diff.patch'), undefined);
});

test('edit gate can be bypassed with GOAT_EDIT_GATE=off and fails open on bad input', () => {
  const { config, project } = setup();
  const r = run('main-edit-gate.js', gateInput(project, 'Write', { file_path: path.join(project, 'a.py'), content: body(500) }), { CLAUDE_CONFIG_DIR: config, GOAT_EDIT_GATE: 'off' });
  assert.equal(decision(r), undefined);
  const bad = run('main-edit-gate.js', 'not json', { CLAUDE_CONFIG_DIR: config });
  assert.equal(bad.code, 0);
  assert.equal(decision(bad), undefined);
});

// ---- review-gate.js: T2 review is binding ---------------------------------
const stopInput = (project, extra = {}) => ({ session_id: 'rg1', cwd: project, hook_event_name: 'Stop', stop_hook_active: false, ...extra });
function logLaunches(config, types, sid = 'rg1') {
  const f = path.join(config, 'routing-log.jsonl');
  fs.appendFileSync(f, types.map(t => JSON.stringify({ time: new Date().toISOString(), event: 'launch', session_id: sid, subagent_type: t, decision: 'allow' })).join('\n') + '\n');
}
const blocked = r => !!(r.json && r.json.decision === 'block');

test('review gate blocks a T2 session that finishes without a reviewer', () => {
  const { config, project } = setup();
  logLaunches(config, ['planner', 'implementer', 'test-runner']);
  const r = run('review-gate.js', stopInput(project), { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.err);
  assert.ok(blocked(r), r.out);
  assert.match(r.json.reason, /reviewer/);
});

test('review gate allows a T2 session whose reviewer ran after the last implementer', () => {
  const { config, project } = setup();
  logLaunches(config, ['planner', 'implementer', 'test-runner', 'reviewer']);
  assert.equal(blocked(run('review-gate.js', stopInput(project), { CLAUDE_CONFIG_DIR: config })), false);
});

test('review gate blocks again when the implementer ran after the last review', () => {
  const { config, project } = setup();
  logLaunches(config, ['planner', 'implementer', 'reviewer', 'implementer']);
  assert.ok(blocked(run('review-gate.js', stopInput(project), { CLAUDE_CONFIG_DIR: config })));
});

test('review gate ignores T0/T1 sessions and other sessions', () => {
  const { config, project } = setup();
  logLaunches(config, ['implementer', 'test-runner']);           // T1: no planner
  logLaunches(config, ['planner', 'implementer'], 'other');      // another session
  assert.equal(blocked(run('review-gate.js', stopInput(project), { CLAUDE_CONFIG_DIR: config })), false);
  assert.equal(blocked(run('review-gate.js', stopInput(project, { session_id: 'none' }), { CLAUDE_CONFIG_DIR: config })), false);
});

test('review gate gives up after 2 blocks, honours the bypass and fails open', () => {
  const { config, project } = setup();
  logLaunches(config, ['planner', 'implementer']);
  const env = { CLAUDE_CONFIG_DIR: config };
  assert.ok(blocked(run('review-gate.js', stopInput(project), env)));
  assert.ok(blocked(run('review-gate.js', stopInput(project), env)));
  assert.equal(blocked(run('review-gate.js', stopInput(project), env)), false);
  const { config: c2, project: p2 } = setup();
  logLaunches(c2, ['planner', 'implementer']);
  assert.equal(blocked(run('review-gate.js', stopInput(p2), { CLAUDE_CONFIG_DIR: c2, GOAT_REVIEW_GATE: 'off' })), false);
  const bad = run('review-gate.js', 'not json', env);
  assert.equal(bad.code, 0);
  assert.equal(blocked(bad), false);
});
