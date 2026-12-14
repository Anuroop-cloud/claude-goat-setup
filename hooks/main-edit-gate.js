// GOAT PreToolUse hook, matcher "Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell".
// Makes delegation binding: the MAIN session may only make T0-sized code edits
// itself (one file, up to T0_MAX_LINES changed lines per session). Anything
// bigger is denied with a message to hand the work to the implementer.
//
// Why: Claude Code's built-in Agent-tool guidance tells the model to spawn
// subagents only when the user asks, so a router that reads the routing rules
// as advice will often just write the code itself (seen in two comparison
// runs). This hook turns the T0 limit into a hard limit.
//
// Allowed without counting: subagent tool calls (input has agent_id or
// agent_type), files under <project>/.claude/ and <project>/.goat/, files outside the project, and
// non-code files (see DOC_EXT). Bash/PowerShell commands are checked only for
// redirections, tee and Set-Content/Add-Content/Out-File into a code file
// (best effort: a script that writes files itself is not caught).
// State: <config dir>/goat-state/<session_id>.json. Bypass: GOAT_EDIT_GATE=off.
// Fails open on any internal error, so a broken hook never stops work.
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./goat-lib');

const T0_MAX_LINES = 20;
const DOC_EXT = new Set(['.md', '.txt', '.rst', '.json', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.gitignore', '']);
const CODE_EXT = /\.(py|js|mjs|cjs|ts|tsx|jsx|go|rs|java|kt|cs|cpp|cc|c|h|hpp|rb|php|swift|scala|sh|ps1|sql)$/i;
// Write targets in a shell command: `> f`, `>> f`, `tee [-a] f`, Set-Content/Add-Content/Out-File f.
const SHELL_TARGETS = [
  /(?:^|[^0-9&<>=])>{1,2}(?!&)\s*(["']?)([^\s"'|&;<>()]+)\1/g,
  /\btee\s+(?:-a\s+)?(["']?)([^\s"'|&;<>()]+)\1/g,
  /\b(?:Set-Content|Add-Content|Out-File)\b(?:\s+-(?:Path|FilePath|LiteralPath))?\s+(["']?)([^\s"'|&;<>()-][^\s"'|&;<>()]*)\1/gi,
];
function shellTargets(cmd) {
  const out = [];
  for (const re of SHELL_TARGETS) for (const m of cmd.matchAll(re)) out.push(m[2]);
  return out;
}

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
}

function lines(s) { return typeof s === 'string' && s.length ? s.split(/\r?\n/).length : 0; }

function editLines(tool, ti) {
  if (tool === 'Write') return lines(ti.content);
  if (tool === 'Edit') return Math.max(lines(ti.new_string), lines(ti.old_string));
  if (tool === 'MultiEdit') return (ti.edits || []).reduce((n, e) => n + Math.max(lines(e.new_string), lines(e.old_string)), 0);
  if (tool === 'NotebookEdit') return lines(ti.new_source);
  return 0;
}

function isCodeTarget(abs, root) {
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;         // outside the project
  const top = rel.split(path.sep)[0];
  if (top === '.claude' || top === '.goat') return false;                // settings, GOAT task folders
  return !DOC_EXT.has(path.extname(abs).toLowerCase());
}

function statePath(sid) {
  return path.join(lib.CONFIG_DIR(), 'goat-state', String(sid).replace(/[^\w.-]/g, '_') + '.json');
}
function loadState(sid) {
  try { return JSON.parse(fs.readFileSync(statePath(sid), 'utf8')); } catch (e) { return { files: [], lines: 0 }; }
}
function saveState(sid, st) {
  try {
    fs.mkdirSync(path.dirname(statePath(sid)), { recursive: true });
    fs.writeFileSync(statePath(sid), JSON.stringify(st));
  } catch (e) { process.stderr.write('goat edit gate: could not save state: ' + e.message + '\n'); }
}

const MSG = 'GOAT edit gate: this is T1+ work (more than one file or more than ' + T0_MAX_LINES +
  ' changed lines), and the user has told you to delegate T1+ work. Do not write the code in the main session. ' +
  'Create the task folder with goat-task, then launch the implementer (T1) or planner -> implementer -> test-runner -> reviewer (T2/T3) ' +
  'with the Agent tool, as the routing rules say. The user can set GOAT_EDIT_GATE=off to bypass.';

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) {
    process.stderr.write('goat edit gate: could not parse hook input, allowing the call\n');
    process.exit(0);
  }
  try {
    if (/^(off|0|false)$/i.test(process.env.GOAT_EDIT_GATE || '')) process.exit(0);
    if (j.agent_id || j.agent_type) process.exit(0);                       // a subagent: allowed
    const tool = j.tool_name;
    const ti = j.tool_input || {};
    const sid = j.session_id || 'unknown';
    const root = lib.projectRoot(j.cwd);

    if (tool === 'Bash' || tool === 'PowerShell') {
      const cmd = String(ti.command || '');
      const hit = shellTargets(cmd).map(t => path.resolve(j.cwd || root, t))
        .find(abs => CODE_EXT.test(abs) && isCodeTarget(abs, root));
      if (!hit) process.exit(0);
      const abs = hit;
      lib.appendLog({ event: 'edit-gate', session_id: sid, cwd: j.cwd || null, tool, target: abs, decision: 'deny', why: 'shell write to a code file in the main session' });
      deny(MSG + ' (Shell commands that write code files count as edits.)');
      process.exit(0);
    }

    const target = ti.file_path || ti.notebook_path || ti.path;
    if (!target) process.exit(0);
    const abs = path.resolve(j.cwd || root, target);
    if (!isCodeTarget(abs, root)) process.exit(0);

    const st = loadState(sid);
    const files = new Set(st.files);
    files.add(abs);
    const total = st.lines + editLines(tool, ti);
    const allow = files.size <= 1 && total <= T0_MAX_LINES;
    lib.appendLog({ event: 'edit-gate', session_id: sid, cwd: j.cwd || null, tool, target: abs, lines_total: total, files: files.size, decision: allow ? 'allow' : 'deny' });
    if (allow) { saveState(sid, { files: [...files], lines: total }); process.exit(0); }
    deny(MSG);
  } catch (e) {
    process.stderr.write('goat edit gate error, allowing the call: ' + e.message + '\n');
  }
  process.exit(0);
})();
