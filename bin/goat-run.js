#!/usr/bin/env node
// GOAT test runner wrapper. The test-wrap hook routes plain test commands
// through it; you can also run it yourself.
//
//   goat-run [--full] [--max-lines N] [-- <command>]
//
// With no command it runs .claude/test-command. It always:
//   - keeps the FULL output (stdout and stderr interleaved) in
//     .goat/logs/test-<n>.log and a summary in .goat/logs/test-<n>.json;
//   - exits with the test command's own exit code;
//   - prints the exit code, the counts line and the log path first, then the
//     output with only passing-test noise removed (pytest progress dots,
//     "PASSED"/"ok" lines). Failure text is never shortened. Only when the
//     remaining output is over --max-lines (default 1500) does it keep the
//     first 1000 and last 400 lines, and it says exactly how many lines it cut
//     and where the full log is. --full prints everything unfiltered.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const args = process.argv.slice(2);
const dd = args.indexOf('--');
const opts = dd >= 0 ? args.slice(0, dd) : args;
const FULL = opts.includes('--full');
const mi = opts.indexOf('--max-lines');
const MAX_LINES = mi >= 0 ? Math.max(100, Number(opts[mi + 1]) || 1500) : 1500;
const HEAD_KEEP = Math.round(MAX_LINES * 2 / 3);
const TAIL_KEEP = Math.round(MAX_LINES * 4 / 15);

function root() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : process.cwd();
}
function testCommand() {
  if (dd >= 0 && args.length > dd + 1) return args.slice(dd + 1).join(' ');
  const f = path.join(root(), '.claude', 'test-command');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\r/g, '').trim() : null;
}
// Same shell rule as the Stop gate (hooks/check.sh): bash, which Claude Code
// on Windows needs anyway (Git Bash); else the system shell.
function shell() {
  if (process.platform !== 'win32') return 'bash';
  return spawnSync('bash', ['-c', 'exit 0'], { stdio: 'ignore' }).status === 0 ? 'bash' : null;
}
function nextIndex(dir) {
  let n = 1;
  try { for (const f of fs.readdirSync(dir)) { const m = /^test-(\d+)\.log$/.exec(f); if (m) n = Math.max(n, Number(m[1]) + 1); } } catch (e) { /* none */ }
  return n;
}
// Lines that only say a test passed. Everything else is kept.
const NOISE = [
  /^[.sxX]+\s*(\[\s*\d+%\])?\s*$/,                 // pytest -q progress with no failure on the line
  /^\S+::\S+.*\bPASSED\b(\s+\[\s*\d+%\])?\s*$/,     // pytest -v passing line
  /^\S+\.py\s+[.sxX]+\s*(\[\s*\d+%\])?\s*$/,       // pytest progress per file, no failure
  /^\s*ok \d+ - /,                                   // TAP / node --test passing test
  /^\s*✔ /,                                          // node --test spec reporter pass
];
const COUNTS = [
  /=+ .*\b(passed|failed|error|errors|skipped|deselected|no tests ran)\b.* =+$/,
  /^\d+ (passed|failed)\b.*\bin \d/,
  /^(FAILED|ERROR|ERRORS)?\s*\d+ (failed|passed|errors?)\b/,
  /^# (tests|pass|fail|skipped|todo) \d+/,
  /^Tests?:\s+\d+/,
];

const command = testCommand();
const r0 = root();
const logs = path.join(r0, '.goat', 'logs');
if (!command) {
  console.log('[goat-run] NOT RUN: no test command (pass one after -- or create .claude/test-command)');
  process.exit(2);
}
fs.mkdirSync(logs, { recursive: true });
const n = nextIndex(logs);
const logPath = path.join(logs, `test-${n}.log`);
const rel = path.relative(r0, logPath).split(path.sep).join('/');
const fd = fs.openSync(logPath, 'w');
const started = Date.now();
const sh = shell();
const child = sh === 'bash'
  ? spawn('bash', ['-c', command], { cwd: process.cwd(), stdio: ['ignore', fd, fd] })
  : spawn(command, { shell: true, cwd: process.cwd(), stdio: ['ignore', fd, fd] });
child.on('error', err => { fs.writeSync(fd, `\n[goat-run] could not start: ${err.message}\n`); });
child.on('close', (code, signal) => {
  fs.closeSync(fd);
  const text = fs.readFileSync(logPath, 'utf8');
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const exit = code === null ? 1 : code;
  const status = exit === 0 ? 'PASS' : exit === 127 ? 'NOT RUN' : 'FAIL';
  const counts = lines.filter(l => COUNTS.some(re => re.test(l.trim()))).slice(-3);
  let shown = FULL ? lines : lines.filter(l => !NOISE.some(re => re.test(l)));
  const noiseCut = lines.length - shown.length;
  let sizeCut = 0;
  if (!FULL && shown.length > MAX_LINES) {
    sizeCut = shown.length - HEAD_KEEP - TAIL_KEEP;
    shown = [...shown.slice(0, HEAD_KEEP), `[goat-run] ... ${sizeCut} lines cut here because the output is long; read ${rel} for them ...`, ...shown.slice(-TAIL_KEEP)];
  }
  const summary = {
    command, exit_code: exit, status, signal: signal || null, duration_ms: Date.now() - started,
    log: rel, log_lines: lines.length, counts, noise_lines_cut: noiseCut, long_output_lines_cut: sizeCut,
  };
  fs.writeFileSync(path.join(logs, `test-${n}.json`), JSON.stringify(summary, null, 2) + '\n');
  const out = [
    `[goat-run] ${status}: exit code ${exit}${signal ? ` (killed by ${signal})` : ''}; command: ${command}`,
    `[goat-run] counts: ${counts.length ? counts.join(' | ') : 'none found in the output'}`,
    `[goat-run] full log: ${rel} (${lines.length} lines); ${FULL ? 'showing all of it' : sizeCut ? `cut ${noiseCut} passing-test lines and ${sizeCut} lines of long output, so some failure text may be missing below: read the full log` : `cut ${noiseCut} passing-test lines; nothing else was cut`}`,
    '',
    ...shown,
  ];
  process.stdout.write(out.join('\n') + '\n');
  process.exit(exit);
});
