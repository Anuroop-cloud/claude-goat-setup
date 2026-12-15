// Tests for bin/wolf-run.js (test output that keeps every failure),
// skills/wolf/bin/wolf-review-pack.js (the one file the reviewer reads) and

'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const RUN = path.join(REPO, 'skills', 'wolf', 'bin', 'wolf-run.js');
const PACK = path.join(REPO, 'skills', 'wolf', 'bin', 'wolf-review-pack.js');
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wolf-tool-')); dirs.push(d); return d; }
function project() {
  const d = tmp();
  const git = (...a) => spawnSync('git', a, { cwd: d, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  return d;
}
const node = (script, cwd, ...a) => {
  const r = spawnSync(process.execPath, [script, ...a], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
// A fake pytest run: passing progress lines, then one failure with its traceback.
const FAKE = 'f.js';
const fakeTest = (dir, { passLines = 3, failLines = 4, exit = 1 } = {}) => {
  const out = [];
  for (let i = 0; i < passLines; i++) out.push('tests/test_a.py ' + '.'.repeat(20) + ` [${i}%]`);
  out.push('tests/test_b.py ..F. [99%]');
  out.push('=================================== FAILURES ===================================');
  for (let i = 0; i < failLines; i++) out.push(`E   failure detail line ${i}`);
  out.push(exit ? '1 failed, 63 passed in 0.12s' : '64 passed in 0.10s');
  fs.writeFileSync(path.join(dir, FAKE), `process.stdout.write(${JSON.stringify(out.join('\n') + '\n')}); process.exit(${exit});`);
  return `node ${FAKE}`;
};

test('wolf-run keeps every failure line, drops only passing noise, saves the full log and passes the exit code', () => {
  const d = project();
  const cmd = fakeTest(d, { passLines: 50 });
  const r = node(RUN, d, '--', cmd);
  assert.equal(r.code, 1);
  const lines = r.out.split('\n');
  assert.equal(lines[0], `[wolf-run] FAIL: exit code 1; command: ${cmd}`);
  assert.equal(lines[1], '[wolf-run] counts: 1 failed, 63 passed in 0.12s');
  assert.match(lines[2], /^\[wolf-run\] full log: \.wolf\/logs\/test-1\.log \(57 lines\); cut 50 passing-test lines; nothing else was cut$/);
  for (let i = 0; i < 4; i++) assert.ok(lines.includes(`E   failure detail line ${i}`));
  assert.ok(lines.includes('tests/test_b.py ..F. [99%]'), 'a progress line with a failure is kept');
  assert.ok(!r.out.includes('tests/test_a.py ....'), 'pure passing lines are dropped');
  const log = fs.readFileSync(path.join(d, '.wolf', 'logs', 'test-1.log'), 'utf8');
  assert.equal(log.split('\n').filter(l => l.startsWith('tests/test_a.py')).length, 50, 'the log keeps everything');
  const sum = JSON.parse(fs.readFileSync(path.join(d, '.wolf', 'logs', 'test-1.json'), 'utf8'));
  assert.equal(sum.exit_code, 1);
  assert.equal(sum.status, 'FAIL');
  assert.equal(sum.noise_lines_cut, 50);
  const second = node(RUN, d, '--', cmd);
  assert.match(second.out, /test-2\.log/);
});

test('wolf-run says plainly when long output is cut, and --full prints everything', () => {
  const d = project();
  const cmd = fakeTest(d, { failLines: 2000 });
  const r = node(RUN, d, '--max-lines', '300', '--', cmd);
  assert.equal(r.code, 1);
  assert.match(r.out, /lines of long output, so some failure text may be missing below: read the full log/);
  assert.match(r.out, /\[wolf-run\] \.\.\. \d+ lines cut here because the output is long; read \.wolf\/logs\/test-1\.log for them \.\.\./);
  assert.ok(r.out.includes('E   failure detail line 1999'), 'the end of the output is kept');
  const full = node(RUN, d, '--full', '--', cmd);
  for (let i = 0; i < 2000; i += 199) assert.ok(full.out.includes(`E   failure detail line ${i}\n`), `line ${i}`);
  assert.match(full.out, /showing all of it/);
});

test('wolf-run: PASS on exit 0, NOT RUN on a missing command or none at all', () => {
  const d = project();
  const pass = node(RUN, d, '--', fakeTest(d, { exit: 0 }));
  assert.equal(pass.code, 0);
  assert.match(pass.out, /^\[wolf-run\] PASS: exit code 0/);
  const missing = node(RUN, d, '--', 'no-such-command-wolf-xyz');
  assert.equal(missing.code, 127);
  assert.match(missing.out, /^\[wolf-run\] NOT RUN: exit code 127/);
  const none = node(RUN, d);
  assert.equal(none.code, 2);
  assert.match(none.out, /NOT RUN: no test command/);
});

test('wolf-review-pack holds the spec, the whole diff with new files, and the verbatim test run', () => {
  const d = project();
  fs.writeFileSync(path.join(d, 'SPEC.md'), '# Spec\nRule one: never ```break``` fences.\n');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one\ntwo\n');
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src', 'new.py'), 'print("new")\n');
  fs.mkdirSync(path.join(d, '.wolf', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(d, '.wolf', 'logs', 'old.log'), 'must not be in the diff\n');
  fs.mkdirSync(path.join(d, '.claude'));
  fs.writeFileSync(path.join(d, '.claude', 'x.md'), 'must not be in the diff\n');
  const cmd = fakeTest(d);
  const r = node(PACK, d, '--spec', 'SPEC.md', '--', cmd);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), '.wolf/review/pack-1.md');
  const pack = fs.readFileSync(path.join(d, '.wolf', 'review', 'pack-1.md'), 'utf8');
  assert.ok(pack.includes('Rule one: never ```break``` fences.'));
  assert.ok(pack.includes('````'), 'the fence is longer than any backtick run inside');
  assert.match(pack, /\+two/);
  assert.match(pack, /\+print\("new"\)/);
  assert.match(pack, /Untracked files included: .*src\/new\.py/);
  assert.ok(!pack.includes('must not be in the diff'));
  assert.match(pack, /## Test run, verbatim \(exit code 1\)/);
  for (let i = 0; i < 4; i++) assert.ok(pack.includes(`E   failure detail line ${i}`));
  assert.ok(pack.includes('tests/test_a.py ....'), 'the review pack shows the full, unfiltered run');
  assert.equal(node(PACK, d).code, 2, 'no spec is a usage error');
});

test('wolf-review-pack diffs from the commit /wolf recorded, not from the repo\'s first commit', () => {
  const d = project();
  const git = (...a) => spawnSync('git', a, { cwd: d, encoding: 'utf8' });
  fs.writeFileSync(path.join(d, 'old.txt'), 'history before the task\n');
  git('add', '.'); git('commit', '-qm', 'earlier work');
  fs.mkdirSync(path.join(d, '.wolf'));
  fs.writeFileSync(path.join(d, '.wolf', 'base'), git('rev-parse', 'HEAD').stdout.trim() + '\n');
  fs.writeFileSync(path.join(d, 'SPEC.md'), 'spec\n');
  fs.writeFileSync(path.join(d, 'task.txt'), 'the task change\n');
  git('add', 'task.txt'); git('commit', '-qm', 'task');
  const r = node(PACK, d, '--spec', 'SPEC.md', '--', fakeTest(d, { exit: 0 }));
  assert.equal(r.code, 0, r.err);
  const pack = fs.readFileSync(path.join(d, '.wolf', 'review', 'pack-1.md'), 'utf8');
  assert.match(pack, /\+the task change/);
  assert.ok(!pack.includes('history before the task'), 'earlier history is not in the diff');
  assert.ok(!pack.includes('+one'), 'the first commit is not in the diff');
});
