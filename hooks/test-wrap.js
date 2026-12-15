// GOAT PreToolUse hook, matcher "Bash". When the command is a plain test run
// (the project's .claude/test-command, or pytest / node --test / npm test with
// simple arguments), it is rewritten to run through goat-run, which keeps the
// FULL output in .goat/logs/test-<n>.log and shows Claude the exit code, the
// counts and every line of every failure, cutting only passing-test noise.
// Anything else (pipes, &&, quotes, redirects) is left alone.
// Fails open: on any error the command runs unchanged.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const lib = require('./goat-lib');

const SAFE_ARGS = String.raw`(?:\s+[A-Za-z0-9_./:=@,+%-]+)*`;
const PATTERNS = [
  new RegExp(String.raw`^(?:python3?|py)\s+-m\s+pytest${SAFE_ARGS}$`),
  new RegExp(String.raw`^pytest${SAFE_ARGS}$`),
  new RegExp(String.raw`^node\s+--test${SAFE_ARGS}$`),
  new RegExp(String.raw`^npm\s+(?:run\s+)?test${SAFE_ARGS}$`),
];
const RUNNER = path.resolve(__dirname, '..', '..', 'goat', 'bin', 'goat-run.js');

function gitRoot(cwd) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : cwd;
}
function isTestCommand(cmd, cwd) {
  const c = cmd.trim();
  if (PATTERNS.some(re => re.test(c))) return true;
  try {
    const f = path.join(gitRoot(cwd), '.claude', 'test-command');
    const tc = fs.readFileSync(f, 'utf8').replace(/\r/g, '').trim();
    return tc.length > 0 && c === tc;
  } catch (e) { return false; }
}

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) { process.exit(0); }
  try {
    if (j.tool_name !== 'Bash') process.exit(0);
    if (/^(off|0|false)$/i.test(process.env.GOAT_TEST_WRAP || '')) process.exit(0);
    const ti = j.tool_input || {};
    const cmd = typeof ti.command === 'string' ? ti.command : '';
    if (!cmd || cmd.includes('goat-run.js') || !fs.existsSync(RUNNER)) process.exit(0);
    if (!isTestCommand(cmd, j.cwd || process.cwd())) process.exit(0);
    const runner = RUNNER.split(path.sep).join('/');
    const wrapped = `node "${runner}" -- ${cmd.trim()}`;
    lib.appendLog({ event: 'test_wrap', session_id: j.session_id || null, agent: j.agent_type || 'main', original: cmd.trim() });
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...ti, command: wrapped } },
    }));
  } catch (e) {
    process.stderr.write('goat test-wrap error, running the command unchanged: ' + e.message + '\n');
  }
  process.exit(0);
})();
