// Tests for bin/goat-task.js (handoff folder + test runner) and
// bin/goat-usage.js (served-model and token report) on sample data.
'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const TASK = path.join(REPO, 'bin', 'goat-task.js');
const USAGE = path.join(REPO, 'bin', 'goat-usage.js');
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'goat-tool-')); dirs.push(d); return d; }
function project() {
  const d = tmp();
  const git = (...a) => spawnSync('git', a, { cwd: d, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  return d;
}
const task = (cwd, ...a) => {
  const r = spawnSync(process.execPath, [TASK, ...a], { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('goat-task new creates the task folder from the template and hides it from git', () => {
  const p = project();
  const r = task(p, 'new', 'fix-login', '--goal', 'Users can log in again');
  assert.equal(r.code, 0, r.err);
  const t = fs.readFileSync(path.join(p, '.goat', 'work', 'fix-login', 'task.md'), 'utf8');
  assert.match(t, /Users can log in again/);
  assert.match(t, /## Acceptance criteria/);
  assert.ok(!t.includes('{{'));
  assert.ok(fs.existsSync(path.join(p, '.goat', 'work', 'fix-login', 'reports')));
  assert.match(fs.readFileSync(path.join(p, '.git', 'info', 'exclude'), 'utf8'), /\.goat\/work\//);
  assert.match(task(p, 'new', 'fix-login').out, /reusing/);
});

test('goat-task rejects slugs with path parts', () => {
  const p = project();
  for (const bad of ['../x', 'a/b', 'UP', '']) assert.notEqual(task(p, 'new', bad).code, 0, bad);
});

test('goat-task test records exit code, verbatim failure lines and the full log', () => {
  const p = project();
  task(p, 'new', 't1');
  const cmd = 'echo "ok 1 - adds"; echo "not ok 2 - divides by zero"; echo "AssertionError: expected 1"; exit 3';
  const r = task(p, 'test', 't1', '--', cmd);
  assert.equal(r.code, 3, 'goat-task must exit with the test command\'s own code');
  const out = JSON.parse(r.out);
  assert.equal(out.status, 'FAIL');
  assert.equal(out.exit_code, 3);
  assert.ok(out.failure_lines.some(l => l === '2: not ok 2 - divides by zero'), out.failure_lines.join('\n'));
  assert.ok(out.failure_lines.some(l => l.includes('AssertionError: expected 1')));
  const log = fs.readFileSync(path.join(p, out.log), 'utf8');
  assert.match(log, /ok 1 - adds/);
  assert.ok(fs.existsSync(path.join(p, '.goat', 'work', 't1', 'logs', 'test-1.json')));
});

test('goat-task test: PASS on exit 0, NOT RUN on a missing command, reads .claude/test-command', () => {
  const p = project();
  task(p, 'new', 't2');
  fs.mkdirSync(path.join(p, '.claude'), { recursive: true });       // v3: task folders no longer create .claude/
  fs.writeFileSync(path.join(p, '.claude', 'test-command'), 'echo all good');
  const pass = task(p, 'test', 't2');
  assert.equal(pass.code, 0);
  assert.equal(JSON.parse(pass.out).status, 'PASS');
  assert.equal(JSON.parse(pass.out).command, 'echo all good');
  if (process.platform !== 'win32') {
    const missing = task(p, 'test', 't2', '--', 'definitely-not-a-command-xyz');
    assert.equal(JSON.parse(missing.out).status, 'NOT RUN');
  }
});

test('goat-task check flags missing sections, placeholders and report gaps', () => {
  const p = project();
  task(p, 'new', 't3');
  const bad = task(p, 'check', 't3');
  assert.equal(bad.code, 1);
  assert.ok(JSON.parse(bad.out).problems.some(x => /goal/i.test(x)), bad.out);

  const tf = path.join(p, '.goat', 'work', 't3', 'task.md');
  fs.writeFileSync(tf, fs.readFileSync(tf, 'utf8').replace(/## Goal\n[\s\S]*?\n## /, '## Goal\nShip it.\n\n## '));
  fs.writeFileSync(path.join(p, '.goat', 'work', 't3', 'reports', 'implementer.md'), '# implementer\nStatus: DONE\n## What I did\nx\n');
  const r = task(p, 'check', 't3');
  const out = JSON.parse(r.out);
  assert.ok(out.problems.some(x => /Unsure or skipped/.test(x)), r.out);
  fs.appendFileSync(path.join(p, '.goat', 'work', 't3', 'reports', 'implementer.md'), '## Unsure or skipped\nnothing\n');
  const ok = task(p, 'check', 't3');
  assert.equal(ok.code, 0, ok.out);
});

test('goat-task diff saves the full patch including untracked files, excluding the work folder', () => {
  const p = project();
  task(p, 'new', 't4');
  fs.writeFileSync(path.join(p, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(p, 'new.txt'), 'brand new\n');
  const r = task(p, 'diff', 't4');
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  const patch = fs.readFileSync(path.join(p, out.patch), 'utf8');
  assert.match(patch, /-one/);
  assert.match(patch, /\+brand new/);
  assert.ok(!patch.includes('.goat/work'));
});

// Transcript lines shaped like Claude Code's: one line per content block, the
// same usage repeated on each, so usage must be counted once per message id.
function line(id, model, usage, extra = {}) {
  return JSON.stringify({ type: 'assistant', timestamp: '2026-12-13T08:00:00Z', message: { id, model, usage }, ...extra });
}
test('goat-usage dedupes by message id, splits main vs subagents and flags mismatches', () => {
  const dir = tmp();
  const proj = path.join(dir, 'projects', '-home-me-app');
  fs.mkdirSync(path.join(proj, 's1', 'subagents'), { recursive: true });
  const u = { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  fs.writeFileSync(path.join(proj, 's1.jsonl'), [
    line('m1', 'claude-sonnet-5-5', u), line('m1', 'claude-sonnet-5-5', u), // same message, two blocks
    JSON.stringify({ type: 'assistant', message: { id: 'syn', model: '<synthetic>', usage: u } }),
  ].join('\n'));
  fs.writeFileSync(path.join(proj, 's1', 'subagents', 'agent-a1.jsonl'), line('m2', 'claude-opus-5-5', u));
  fs.writeFileSync(path.join(proj, 's1', 'subagents', 'agent-a2.jsonl'), line('m3', 'claude-haiku-5-5', u));
  fs.writeFileSync(path.join(dir, 'routing-log.jsonl'), [
    { event: 'launch', tool_use_id: 't1', subagent_type: 'Explore', expected_model: 'haiku', effort: 'low' },
    { event: 'served', tool_use_id: 't1', agent_id: 'a1', subagent_type: 'Explore', expected_model: 'haiku' },
    { event: 'launch', tool_use_id: 't2', subagent_type: 'test-runner', expected_model: 'haiku' },
    { event: 'served', tool_use_id: 't2', agent_id: 'a2', subagent_type: 'test-runner', expected_model: 'haiku' },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');

  const r = spawnSync(process.execPath, [USAGE, '--dir', dir, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.by_model['claude-sonnet-5-5'].total, 110, 'duplicate content-block lines must be counted once');
  assert.ok(!out.by_model['<synthetic>']);
  assert.equal(out.main.total, 110);
  assert.equal(out.subagents.total, 220);
  assert.equal(Math.round(out.opus_share * 1000), 333);
  const a1 = out.runs.find(x => x.agent_id === 'a1');
  assert.equal(a1.agent_type, 'Explore');
  assert.equal(a1.expected, 'haiku');
  assert.equal(a1.mismatch, true);
  assert.equal(out.runs.find(x => x.agent_id === 'a2').mismatch, false);
  assert.equal(out.mismatches, 1);

  const text = spawnSync(process.execPath, [USAGE, '--dir', dir], { encoding: 'utf8' });
  assert.match(text.stdout, /MISMATCH/);
});

test('goat-usage with an empty config dir reports nothing and exits 0', () => {
  const r = spawnSync(process.execPath, [USAGE, '--dir', tmp(), '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).mismatches, 0);
});

test('goat-task new --tier writes the tier; size applies the v3 planner rule', () => {
  const p = project();
  assert.equal(task(p, 'new', 'small', '--goal', 'Fix the date parser', '--tier', 't2').code, 0);
  const tf = path.join(p, '.goat', 'work', 'small', 'task.md');
  assert.match(fs.readFileSync(tf, 'utf8'), /^Tier: T2$/m);
  let r = task(p, 'size', 'small');
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).planner, false);
  assert.match(fs.readFileSync(tf, 'utf8'), /^Planner: no \(small: /m);
  r = task(p, 'size', 'small', '--files', '7');
  assert.equal(JSON.parse(r.out).planner, true);
  assert.match(fs.readFileSync(tf, 'utf8'), /^Planner: yes \(about 7 files touched/m);
  assert.equal((fs.readFileSync(tf, 'utf8').match(/^Planner:/gm) || []).length, 1, 'size replaces the line, never adds a second');
  const spec = path.join(p, 'SPEC.md');
  fs.writeFileSync(spec, Array.from({ length: 1300 }, () => 'word').join(' '));
  r = task(p, 'size', 'small', '--spec', spec);
  assert.ok(JSON.parse(r.out).reasons.some(x => /1300 words/.test(x)), r.out);
  const crit = path.join(p, 'CRIT.md');
  fs.writeFileSync(crit, Array.from({ length: 12 }, (_, i) => `- [ ] rule ${i}`).join('\n'));
  assert.equal(JSON.parse(task(p, 'size', 'small', '--spec', crit).out).planner, true);
  task(p, 'new', 'crit', '--tier', 'T3');
  assert.equal(JSON.parse(task(p, 'size', 'crit').out).planner, true);
  assert.equal(task(p, 'size', 'missing').code, 2);
});
