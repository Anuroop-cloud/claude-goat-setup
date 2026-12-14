#!/usr/bin/env node
// GOAT task folder helper. Deterministic parts of the handoff protocol live
// here, so no model has to get them right:
//
//   goat-task new   <slug> [--goal "..."] [--tier T1|T2|T3|R3]
//                                              create .goat/work/<slug>/ from the template
//   goat-task size  <slug> [--spec FILE] [--files N]
//                                              rule-based planner decision (v3): prints JSON and
//                                              writes "Planner: yes|no (why)" into task.md
//   goat-task test  <slug> [--timeout S] [-- <command>]
//                                              run the tests, keep the FULL log, print exit
//                                              code + failure lines verbatim as JSON
//   goat-task diff  <slug>                     save git diff (incl. untracked files) to logs/
//   goat-task check <slug>                     enforce the size cap and required sections
//   goat-task path  <slug>                     print the folder path
//
// Run from anywhere inside the project. Exit codes: 0 ok, 1 check failed /
// tests failed (test passes the test command's own code through), 2 usage.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const WORD_CAP = 1500;
// v3: task folders moved out of .claude/ (see hooks/goat-lib.js WORK_REL; the
// lint test checks both say the same thing).
const WORK_REL = ['.goat', 'work'];
const WORK_POSIX = WORK_REL.join('/');
// v3 planner rule. The planner runs only for big work. Thresholds were set
// before the round 3 runs and are guesses, not measured optima.
const PLANNER_RULE = { specWords: 1200, criteria: 12, files: 6 };
const FAIL_RE = /(\bFAIL(ED|URE|S)?\b|\bnot ok\b|✗|✖|×|\bError\b|Error:|AssertionError|Traceback \(most recent call last\)|\bpanic(ked)?\b|\bfailing\b|\bfailed\b|Exception\b)/;
const MAX_FAIL_LINES = 80;
// Run test commands with bash, like the Stop gate (hooks/check.sh) does, so one
// .claude/test-command means the same thing to both. On Windows, Claude Code
// needs Git Bash anyway; without bash we fall back to the system shell (cmd.exe).
function testShell() {
  if (process.platform !== 'win32') return 'bash';
  const r = spawnSync('bash', ['-c', 'exit 0'], { stdio: 'ignore' });
  return r.status === 0 ? 'bash' : true;
}
const TAIL_LINES = 40;

const usage = () => { process.stderr.write('usage: goat-task new|size|test|diff|check|path <slug> [options]\n'); process.exit(2); };

function root() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  return process.cwd();
}
function taskDir(slug) {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug || '')) {
    process.stderr.write('slug must be 1-64 chars of a-z, 0-9, ".", "_" or "-", starting with a letter or digit\n');
    process.exit(2);
  }
  return path.join(root(), ...WORK_REL, slug);
}
function nextIndex(dir, prefix, ext) {
  let n = 1;
  try {
    for (const f of fs.readdirSync(dir)) {
      const m = new RegExp(`^${prefix}-(\\d+)\\.${ext}$`).exec(f);
      if (m) n = Math.max(n, Number(m[1]) + 1);
    }
  } catch (e) { /* empty */ }
  return n;
}
const rel = p => path.relative(root(), p).split(path.sep).join('/');

function templatePath() {
  // Installed layout: <config>/goat/bin/goat-task.js, template in
  // <config>/skills/goat-handoff/task-template.md. Repo layout: bin/ and skills/.
  const cands = [
    path.join(__dirname, '..', '..', 'skills', 'goat-handoff', 'task-template.md'),
    path.join(__dirname, '..', 'skills', 'goat-handoff', 'task-template.md'),
  ];
  return cands.find(p => fs.existsSync(p));
}

function cmdNew(slug, args) {
  const dir = taskDir(slug);
  if (fs.existsSync(path.join(dir, 'task.md'))) { console.log(rel(path.join(dir, 'task.md')) + ' already exists; reusing it.'); return; }
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  const tpl = templatePath();
  let text = tpl ? fs.readFileSync(tpl, 'utf8') : '# Task: {{slug}}\n\n## Goal\n{{goal}}\n';
  const gi = args.indexOf('--goal');
  const goal = gi >= 0 && args[gi + 1] ? args[gi + 1] : '<one or two sentences: what done looks like>';
  const ti = args.indexOf('--tier');
  const tier = ti >= 0 && /^(T[0-3]|R[1-3])$/i.test(args[ti + 1] || '') ? args[ti + 1].toUpperCase() : '<T1|T2|T3|R3>';
  text = text.split('{{slug}}').join(slug).split('{{goal}}').join(goal).split('{{tier}}').join(tier)
    .split('{{planner}}').join('<run goat-task size>').split('{{date}}').join(new Date().toISOString().slice(0, 10));
  fs.writeFileSync(path.join(dir, 'task.md'), text);
  // Keep task folders out of commits without touching the project's .gitignore.
  const exclude = path.join(root(), '.git', 'info', 'exclude');
  if (fs.existsSync(path.dirname(exclude))) {
    const cur = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    if (!/^\/?\.goat\/work\/?$/m.test(cur)) fs.appendFileSync(exclude, (cur && !cur.endsWith('\n') ? '\n' : '') + WORK_POSIX + '/\n');
  }
  console.log(rel(path.join(dir, 'task.md')));
}

function testCommand(args) {
  const dd = args.indexOf('--');
  if (dd >= 0 && args.length > dd + 1) return args.slice(dd + 1).join(' ');
  const f = path.join(root(), '.claude', 'test-command');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').replace(/\r/g, '').trim();
  return null;
}

function cmdTest(slug, args) {
  const dir = taskDir(slug);
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const command = testCommand(args);
  if (!command) {
    const out = { command: null, exit_code: null, status: 'NOT RUN', reason: 'no test command: pass one after -- or create .claude/test-command' };
    console.log(JSON.stringify(out, null, 2));
    process.exit(2);
  }
  const ti = args.indexOf('--timeout');
  const timeoutS = ti >= 0 ? Number(args[ti + 1]) : 1800;
  const n = nextIndex(logs, 'test', 'log');
  const logPath = path.join(logs, `test-${n}.log`);
  const fd = fs.openSync(logPath, 'w');
  const started = Date.now();
  // One fd for stdout and stderr keeps the real interleaving in the log.
  const shell = testShell();
  const child = shell === 'bash'
    ? spawn('bash', ['-c', command], { cwd: root(), stdio: ['ignore', fd, fd] })
    : spawn(command, { shell: true, cwd: root(), stdio: ['ignore', fd, fd] });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutS * 1000);
  child.on('error', err => { fs.writeSync(fd, `\n[goat-task] could not start: ${err.message}\n`); });
  child.on('close', (code, signal) => {
    clearTimeout(timer);
    fs.closeSync(fd);
    const text = fs.readFileSync(logPath, 'utf8');
    const lines = text.split(/\r?\n/);
    const failing = [];
    lines.forEach((l, i) => { if (FAIL_RE.test(l) && failing.length < MAX_FAIL_LINES) failing.push(`${i + 1}: ${l}`); });
    const exit = code === null ? null : code;
    let status = exit === 0 ? 'PASS' : 'FAIL';
    let reason = null;
    if (timedOut) { status = 'FAIL'; reason = `timed out after ${timeoutS}s`; }
    else if (exit === 127) { status = 'NOT RUN'; reason = 'test command not found (exit 127)'; }
    else if (signal) reason = `killed by ${signal}`;
    const out = {
      command,
      shell: shell === 'bash' ? 'bash' : 'system shell',
      exit_code: exit,
      status,
      reason,
      duration_ms: Date.now() - started,
      log: rel(logPath),
      log_lines: lines.length,
      failure_lines: failing,
      failure_lines_truncated: failing.length >= MAX_FAIL_LINES,
      tail: lines.slice(-TAIL_LINES),
    };
    fs.writeFileSync(path.join(logs, `test-${n}.json`), JSON.stringify(out, null, 2) + '\n');
    console.log(JSON.stringify(out, null, 2));
    process.exit(exit === null ? 1 : exit);
  });
}

function git(args) { return spawnSync('git', args, { cwd: root(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); }

function cmdDiff(slug) {
  const dir = taskDir(slug);
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const head = git(['rev-parse', '--verify', 'HEAD']).status === 0;
  let patch = head ? git(['diff', 'HEAD', '--', '.', `:(exclude)${WORK_POSIX}`]).stdout : '';
  const untracked = git(['ls-files', '--others', '--exclude-standard']).stdout.split('\n').filter(f => f && !f.startsWith(WORK_POSIX + '/'));
  for (const f of untracked) patch += git(['diff', '--no-index', '--', '/dev/null', f]).stdout;
  const n = nextIndex(logs, 'diff', 'patch');
  const p = path.join(logs, `diff-${n}.patch`);
  fs.writeFileSync(p, patch);
  const stat = head ? git(['diff', 'HEAD', '--stat', '--', '.', `:(exclude)${WORK_POSIX}`]).stdout.trim() : '';
  console.log(JSON.stringify({ patch: rel(p), bytes: Buffer.byteLength(patch), untracked, stat }, null, 2));
}

const REQUIRED_TASK = ['## Goal', '## Acceptance criteria', '## Constraints', '## Do not touch', '## Decisions'];
function cmdCheck(slug) {
  const dir = taskDir(slug);
  const problems = [];
  const taskFile = path.join(dir, 'task.md');
  if (!fs.existsSync(taskFile)) { console.log(JSON.stringify({ ok: false, problems: [`missing ${rel(taskFile)}`] }, null, 2)); process.exit(1); }
  const task = fs.readFileSync(taskFile, 'utf8');
  const words = task.split(/\s+/).filter(Boolean).length;
  if (words > WORD_CAP) problems.push(`task.md has ${words} words (cap ${WORD_CAP}): condense older notes, move detail into reports/ and link it`);
  for (const h of REQUIRED_TASK) if (!task.includes(h)) problems.push(`task.md is missing the "${h}" section`);
  if (/<one or two sentences/.test(task)) problems.push('task.md goal is still the template placeholder');
  const reportsDir = path.join(dir, 'reports');
  const reports = fs.existsSync(reportsDir) ? fs.readdirSync(reportsDir).filter(f => f.endsWith('.md')) : [];
  for (const r of reports) {
    const t = fs.readFileSync(path.join(reportsDir, r), 'utf8');
    if (!/^##\s+Unsure or skipped/m.test(t)) problems.push(`reports/${r} has no "## Unsure or skipped" section`);
    if (!/^Status:\s*\S+/m.test(t)) problems.push(`reports/${r} has no "Status:" line`);
  }
  console.log(JSON.stringify({ ok: problems.length === 0, task_words: words, reports, problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
}

// v3: decide by rule whether the planner runs. Big work = Tier T3, or a spec
// of PLANNER_RULE.specWords+ words, or PLANNER_RULE.criteria+ acceptance
// criteria, or an estimate of PLANNER_RULE.files+ files touched (--files N,
// given by the router after reading the spec). Spec = --spec FILE if given,
// else task.md's Goal + Acceptance criteria + Constraints sections.
function section(text, name) {
  const i = text.search(new RegExp('^## ' + name, 'm'));
  if (i < 0) return '';
  return text.slice(i).split('\n').slice(1).join('\n').split(/^## /m)[0];
}
function cmdSize(slug, args) {
  const dir = taskDir(slug);
  const taskFile = path.join(dir, 'task.md');
  if (!fs.existsSync(taskFile)) { process.stderr.write(`missing ${rel(taskFile)}: run goat-task new first\n`); process.exit(2); }
  const task = fs.readFileSync(taskFile, 'utf8');
  const si = args.indexOf('--spec');
  const fi = args.indexOf('--files');
  let spec = ['Goal', 'Acceptance criteria', 'Constraints'].map(s => section(task, s)).join('\n');
  let specSource = 'task.md';
  if (si >= 0) {
    const f = path.resolve(process.cwd(), args[si + 1] || '');
    if (!fs.existsSync(f)) { process.stderr.write(`--spec file not found: ${f}\n`); process.exit(2); }
    spec = fs.readFileSync(f, 'utf8');
    specSource = rel(f);
  }
  const words = spec.split(/\s+/).filter(Boolean).length;
  const criteria = (si >= 0 ? spec : section(task, 'Acceptance criteria')).split('\n')
    .filter(l => /^\s*(?:[-*]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+)\S/.test(l) && !/^\s*[-*]\s+(?:\[[ xX]\]\s*)?<.*>\s*$/.test(l)).length;
  const files = fi >= 0 ? Number(args[fi + 1]) : null;
  const tierM = /^Tier:\s*(T[0-3]|R[1-3])\b/mi.exec(task);
  const tier = tierM ? tierM[1].toUpperCase() : null;
  const reasons = [];
  if (tier === 'T3') reasons.push('tier T3');
  if (words >= PLANNER_RULE.specWords) reasons.push(`spec has ${words} words (>= ${PLANNER_RULE.specWords})`);
  if (criteria >= PLANNER_RULE.criteria) reasons.push(`${criteria} acceptance criteria (>= ${PLANNER_RULE.criteria})`);
  if (files !== null && files >= PLANNER_RULE.files) reasons.push(`about ${files} files touched (>= ${PLANNER_RULE.files})`);
  const planner = reasons.length > 0;
  const why = planner ? reasons.join('; ') : `small: ${words} words, ${criteria} criteria${files !== null ? `, ~${files} files` : ''}`;
  const line = `Planner: ${planner ? 'yes' : 'no'} (${why})`;
  const updated = /^Planner:.*$/m.test(task) ? task.replace(/^Planner:.*$/m, line) : task.replace(/^(Tier:.*)$/m, `$1\n${line}`);
  fs.writeFileSync(taskFile, updated);
  console.log(JSON.stringify({ planner, tier, spec_source: specSource, spec_words: words, acceptance_criteria: criteria, files_estimate: files, reasons, rule: PLANNER_RULE }, null, 2));
}

const [cmd, slug, ...rest] = process.argv.slice(2);
if (!cmd || !slug) usage();
if (cmd === 'new') cmdNew(slug, rest);
else if (cmd === 'size') cmdSize(slug, rest);
else if (cmd === 'test') cmdTest(slug, rest);
else if (cmd === 'diff') cmdDiff(slug);
else if (cmd === 'check') cmdCheck(slug);
else if (cmd === 'path') console.log(rel(taskDir(slug)));
else usage();
