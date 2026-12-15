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
  const r = run('agent-guard.js', launch(project, { subagent_type: 'reviewer' }), { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.err);
  assert.equal(decision(r), undefined, r.out);
  const [e] = log(config);
  assert.equal(e.event, 'launch');
  assert.equal(e.subagent_type, 'reviewer');
  assert.equal(e.expected_model, 'opus');
  assert.equal(e.effort, 'high');
  assert.equal(e.decision, 'allow');
});

test('guard: a per-call model wins over the agent file', () => {
  const { config, project } = setup();
  const r = run('agent-guard.js', launch(project, { subagent_type: 'reviewer', model: 'sonnet' }), { CLAUDE_CONFIG_DIR: config });
  assert.equal(decision(r), undefined, r.out);
  assert.equal(log(config)[0].expected_model, 'sonnet');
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
  fs.writeFileSync(path.join(project, '.claude', 'agents', 'impl.md'), '---\nname: test-runner\nmodel: sonnet\n---\n');
  run('agent-guard.js', launch(project, { subagent_type: 'test-runner' }), { CLAUDE_CONFIG_DIR: config });
  const [e] = log(config);
  assert.equal(e.expected_model, 'sonnet');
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
    tool_input: { subagent_type: 'test-runner' },
    tool_response: { status: 'completed', agentId: 'a3', resolvedModel: 'claude-haiku-5-5' },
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
  // Without an installed goat-run next to it, check.sh runs the command directly.
  const again = spawnSync('bash', [path.join(HOOKS, 'check.sh')], { input: JSON.stringify({ cwd: project, stop_hook_active: true }), encoding: 'utf8', cwd: project });
  assert.equal(again.status, 0);
  assert.equal(again.stdout.trim(), '');
});

// ---- test-wrap.js: plain test commands go through goat-run -----------------
function installedHooks() {
  // test-wrap only rewrites when goat-run is installed at ../../goat/bin.
  const root = tmp();
  const claude = path.join(root, '.claude');
  fs.mkdirSync(path.join(claude, 'hooks', 'goat'), { recursive: true });
  fs.mkdirSync(path.join(claude, 'goat', 'bin'), { recursive: true });
  for (const f of fs.readdirSync(HOOKS)) fs.copyFileSync(path.join(HOOKS, f), path.join(claude, 'hooks', 'goat', f));
  for (const f of fs.readdirSync(path.join(REPO, 'bin'))) fs.copyFileSync(path.join(REPO, 'bin', f), path.join(claude, 'goat', 'bin', f));
  fs.mkdirSync(path.join(root, '.git'));
  return { root, claude, hook: path.join(claude, 'hooks', 'goat') };
}
function runAt(dir, hook, input, env = {}) {
  const r = spawnSync(process.execPath, [path.join(dir, hook)], { input: JSON.stringify(input), env: { ...process.env, ...env }, encoding: 'utf8' });
  let json = null;
  try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (e) { /* not JSON */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
const bash = (cwd, command, extra = {}) => ({ session_id: 's1', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'run tests', ...extra } });

test('test-wrap rewrites plain test commands to goat-run and keeps the other fields', () => {
  const { root, hook } = installedHooks();
  for (const c of ['python -m pytest -q', 'python3 -m pytest tests/test_a.py -x', 'py -m pytest -q', 'pytest -q tests', 'node --test test/a.test.js', 'npm test', 'npm run test']) {
    const r = runAt(hook, 'test-wrap.js', bash(root, c, { timeout: 60000 }));
    assert.equal(r.code, 0, r.err);
    const u = r.json.hookSpecificOutput.updatedInput;
    assert.equal(r.json.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(r.json.hookSpecificOutput.permissionDecision, undefined, 'must not grant permissions');
    assert.match(u.command, new RegExp(`^node ".*goat/bin/goat-run\\.js" -- ${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    assert.equal(u.description, 'run tests');
    assert.equal(u.timeout, 60000);
  }
  const wraps = fs.readFileSync(path.join(root, '.goat', 'routing-log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(wraps.filter(e => e.event === 'test_wrap').length, 7, 'project install logs under <project>/.goat');
});

test('test-wrap leaves other commands, pipes, quotes and goat-run itself alone', () => {
  const { root, hook } = installedHooks();
  for (const c of ['ls -la', 'python -m pytest -q | tail', 'python -m pytest -q && echo hi', 'pytest -k "a or b"', 'pytest > out.txt',
    'python -m pytest; rm -rf x', 'node "x/goat-run.js" -- pytest', 'git commit -m test', 'pythonx -m pytest']) {
    const r = runAt(hook, 'test-wrap.js', bash(root, c));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), '', `${c} -> ${r.out}`);
  }
});

test('test-wrap also wraps the exact .claude/test-command, can be switched off, and fails open', () => {
  const { root, claude, hook } = installedHooks();
  fs.writeFileSync(path.join(claude, 'test-command'), 'PYTHONPATH=src python -m pytest -q tests\r\n');
  const r = runAt(hook, 'test-wrap.js', bash(root, 'PYTHONPATH=src python -m pytest -q tests'));
  assert.match(r.json.hookSpecificOutput.updatedInput.command, /goat-run\.js" -- PYTHONPATH=src python -m pytest -q tests$/);
  const off = runAt(hook, 'test-wrap.js', bash(root, 'pytest -q'), { GOAT_TEST_WRAP: 'off' });
  assert.equal(off.out.trim(), '');
  const bad = spawnSync(process.execPath, [path.join(hook, 'test-wrap.js')], { input: 'nope', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout.trim(), '');
});

test('test-wrap does nothing when goat-run is not installed next to it', () => {
  const project = tmp();
  const r = run('test-wrap.js', bash(project, 'pytest -q'));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), '');
});

// ---- session-start.js: which config did this session load? -----------------
test('session-start logs the installed fingerprint to stderr only, never to Claude', () => {
  const { root, claude, hook } = installedHooks();
  fs.writeFileSync(path.join(claude, '.goat-install.json'), JSON.stringify({ goatVersion: 'slim', goatCommit: 'abc123' }));
  const r = runAt(hook, 'session-start.js', { session_id: 's9', source: 'startup', model: 'claude-opus-5-5', cwd: root, hook_event_name: 'SessionStart' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '', 'plain stdout would be added to Claude\'s context');
  const lib = require(path.join(REPO, 'hooks', 'goat-lib.js'));
  const fp = lib.fingerprint(lib.fileHashes(claude));
  assert.match(r.err, new RegExp(`^GOAT slim commit abc123 mode project fingerprint ${fp} files \\d+\\n$`));
  const [e] = fs.readFileSync(path.join(root, '.goat', 'routing-log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(e.event, 'session_start');
  assert.equal(e.fingerprint, fp);
  assert.equal(e.goat_commit, 'abc123');
  assert.equal(e.model, 'claude-opus-5-5');
  // One changed file changes the fingerprint.
  fs.appendFileSync(path.join(claude, 'hooks', 'goat', 'check.sh'), '\n# edited\n');
  const r2 = runAt(hook, 'session-start.js', { session_id: 's9', cwd: root });
  assert.doesNotMatch(r2.err, new RegExp(fp));
});

test('fingerprint ignores the install manifest, settings.local.json and backups but not other files', () => {
  const lib = require(path.join(REPO, 'hooks', 'goat-lib.js'));
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.txt'), 'a');
  const base = lib.fingerprint(lib.fileHashes(d));
  fs.writeFileSync(path.join(d, '.goat-install.json'), '{}');
  fs.writeFileSync(path.join(d, 'settings.local.json'), '{}');
  fs.mkdirSync(path.join(d, 'backup-goat-20260101-000000'));
  fs.writeFileSync(path.join(d, 'backup-goat-20260101-000000', 'x'), 'x');
  assert.equal(lib.fingerprint(lib.fileHashes(d)), base);
  fs.mkdirSync(path.join(d, 'agents'));
  fs.writeFileSync(path.join(d, 'agents', 'planner.md'), 'old');
  assert.notEqual(lib.fingerprint(lib.fileHashes(d)), base, 'a leftover v3 agent must change the fingerprint');
});

test('Stop gate runs tests through goat-run when installed, keeping the log path', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const { root, claude, hook } = installedHooks();
  fs.rmSync(path.join(root, '.git'), { recursive: true });
  if (spawnSync('git', ['init', '-q'], { cwd: root }).status !== 0) return;
  fs.writeFileSync(path.join(claude, 'test-command'), 'echo "FAIL: boom"; exit 1');
  fs.writeFileSync(path.join(root, 'x.txt'), 'dirty');
  const r = spawnSync('bash', [path.join(hook, 'check.sh')], { input: JSON.stringify({ cwd: root, stop_hook_active: false }), encoding: 'utf8', cwd: root });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /FAIL: boom/);
  assert.match(out.reason, /\[goat-run\] FAIL: exit code 1/);
  assert.match(out.reason, /full log: \.goat\/logs\/test-1\.log/);
});
