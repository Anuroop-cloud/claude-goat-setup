#!/usr/bin/env node
// Builds the one file a reviewer reads: the spec, the full diff from the
// starting commit, and the verbatim output of a fresh test run.
//
//   goat-review-pack --spec SPEC.md [--base <commit>] [-- <test command>]
//
// --base defaults to the repository's first commit (the task's starting
// point). The diff covers committed and uncommitted changes and new files,
// except .goat/ and .claude/. The test command defaults to .claude/test-command.
// Writes .goat/review/pack-<n>.md and prints its path.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const dd = args.indexOf('--');
const opts = dd >= 0 ? args.slice(0, dd) : args;
const opt = k => { const i = opts.indexOf(k); return i >= 0 ? opts[i + 1] : null; };
const git = a => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const rootR = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
const root = rootR.status === 0 && rootR.stdout.trim() ? rootR.stdout.trim() : process.cwd();

const specArg = opt('--spec');
if (!specArg || !fs.existsSync(path.resolve(specArg))) {
  process.stderr.write('usage: goat-review-pack --spec <file> [--base <commit>] [-- <test command>]\n');
  process.exit(2);
}
const spec = fs.readFileSync(path.resolve(specArg), 'utf8');
let base = opt('--base');
if (!base) base = git(['rev-list', '--max-parents=0', 'HEAD']).stdout.trim().split('\n').pop();
const EXCL = [':(exclude).goat', ':(exclude).claude'];
let diff = git(['diff', base, '--', '.', ...EXCL]).stdout;
const untracked = git(['ls-files', '--others', '--exclude-standard', '--', '.', ...EXCL]).stdout.split('\n').filter(Boolean);
for (const f of untracked) diff += git(['diff', '--no-index', '--', '/dev/null', f]).stdout;
const stat = git(['diff', '--stat', base, '--', '.', ...EXCL]).stdout.trim();

const runner = path.join(__dirname, 'goat-run.js');
const testArgs = dd >= 0 ? ['--', ...args.slice(dd + 1)] : [];
const t = spawnSync(process.execPath, [runner, '--full', ...testArgs], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const dir = path.join(root, '.goat', 'review');
fs.mkdirSync(dir, { recursive: true });
let n = 1;
for (const f of fs.readdirSync(dir)) { const m = /^pack-(\d+)\.md$/.exec(f); if (m) n = Math.max(n, Number(m[1]) + 1); }
const fence = s => { let f = '```'; while (s.includes(f)) f += '`'; return f; };
const block = (s, lang = '') => `${fence(s)}${lang}\n${s.replace(/\n$/, '')}\n${fence(s)}`;
const body = [
  `# Review pack ${n}`,
  '',
  `Base commit: ${base}. Untracked files included: ${untracked.length ? untracked.join(', ') : 'none'}.`,
  '',
  '## Spec',
  '',
  block(spec),
  '',
  '## Diff stat',
  '',
  block(stat || '(no committed changes)'),
  '',
  `## Full diff (${Buffer.byteLength(diff)} bytes)`,
  '',
  block(diff || '(empty)', 'diff'),
  '',
  `## Test run, verbatim (exit code ${t.status})`,
  '',
  block((t.stdout || '') + (t.stderr || '')),
  '',
].join('\n');
const p = path.join(dir, `pack-${n}.md`);
fs.writeFileSync(p, body);
console.log(path.relative(root, p).split(path.sep).join('/'));
