// Shared helpers for the GOAT hooks and bin scripts. No dependencies.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const LOG_FILE = () => path.join(CONFIG_DIR(), 'routing-log.jsonl');
const LOG_MAX_BYTES = 10 * 1024 * 1024;
// v3: task folders live in <project>/.goat/work/<slug>/, outside .claude/.
// Reason (hypothesis, not verified): Claude Code appears to guard writes under
// .claude/ even with an allow rule; round 2 saw .claude/work writes denied.
// bin/goat-task.js keeps its own copy of this constant (it runs without the
// hooks folder); test/lint.test.js checks that the two agree.
const WORK_REL = ['.goat', 'work'];
const workDir = root => path.join(root, ...WORK_REL);

// Built-in agent types that run on the parent's model unless a model is passed.
// Explore is listed because without a user/project override it runs on Opus
// (subscription) or the parent model; GOAT ships an Explore override on haiku.
const BUILTIN_INHERITS = new Set(['general-purpose', 'Plan', 'Explore']);
const MODEL_ALIASES = new Set(['haiku', 'sonnet', 'opus', 'fable']);

function readStdin() {
  return new Promise(resolve => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { s += d; });
    process.stdin.on('end', () => resolve(s));
    process.stdin.on('error', () => resolve(s));
  });
}

function appendLog(entry) {
  const file = LOG_FILE();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > LOG_MAX_BYTES) fs.renameSync(file, file + '.1');
    } catch (e) { /* no log yet */ }
    fs.appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n');
  } catch (e) {
    process.stderr.write('goat: could not write routing log: ' + e.message + '\n');
  }
}

// Minimal frontmatter reader: top-level "key: value" scalars only. Nested
// blocks (hooks:, lists) are skipped, which is all the guard needs.
function frontmatter(text) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[kv[1]] = v;
  }
  return out;
}

function walkMd(dir, out, depth = 0) {
  if (depth > 4) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out, depth + 1);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

function projectRoot(cwd) {
  let d = cwd ? path.resolve(cwd) : process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, '.claude', 'agents'))) return d;
    const up = path.dirname(d);
    if (up === d) return cwd ? path.resolve(cwd) : process.cwd();
    d = up;
  }
}

// Find the agent definition Claude Code would use for a subagent_type.
// Priority as documented: project .claude/agents over ~/.claude/agents.
// Managed settings, --agents and plugins are not visible to a hook: they come
// back as source "unknown".
function resolveAgent(type, cwd) {
  if (!type) return null;
  const dirs = [
    ['project', path.join(projectRoot(cwd), '.claude', 'agents')],
    ['user', path.join(CONFIG_DIR(), 'agents')],
  ];
  for (const [source, dir] of dirs) {
    for (const file of walkMd(dir, [])) {
      let fm;
      try { fm = frontmatter(fs.readFileSync(file, 'utf8')); } catch (e) { continue; }
      if (fm && fm.name === type) return { source, file, model: fm.model || null, effort: fm.effort || null };
    }
  }
  return null;
}

// Decide what model a launch will run on, as far as a hook can tell.
// Returns { expected, why, inherits }.
function expectedModel(toolInput, cwd) {
  const ti = toolInput || {};
  const type = ti.subagent_type || null;
  if (ti.model) return { expected: ti.model, why: 'call parameter', inherits: false, def: resolveAgent(type, cwd) };
  if (!type) return { expected: null, why: 'no subagent_type (fork or general-purpose)', inherits: true, def: null };
  const def = resolveAgent(type, cwd);
  if (def) {
    if (def.model && def.model !== 'inherit') return { expected: def.model, why: `${def.source} agent file`, inherits: false, def };
    return { expected: null, why: `${def.source} agent file has ${def.model ? 'model: inherit' : 'no model'}`, inherits: true, def };
  }
  if (BUILTIN_INHERITS.has(type)) return { expected: null, why: `built-in ${type} uses the parent or Opus model`, inherits: true, def: null };
  return { expected: null, why: 'definition not visible to the hook (plugin, managed or --agents)', inherits: false, unknown: true, def: null };
}

// "haiku" matches "claude-haiku-5-5"; a full id must match exactly.
function modelMatches(expected, served) {
  if (!expected || !served) return true;
  if (MODEL_ALIASES.has(expected)) return served.toLowerCase().includes(expected);
  return served === expected;
}

// Every routing-log entry, oldest first. Partial lines are skipped.
function readLog() {
  let lines;
  try { lines = fs.readFileSync(LOG_FILE(), 'utf8').split('\n'); } catch (e) { return []; }
  const out = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch (err) { /* partial line */ }
  }
  return out;
}

// Newest modification time (ms) of any code change in the working tree:
// modified, added or untracked files reported by git status, except GOAT and
// Claude files. Also counts HEAD's commit time when HEAD changed after
// sinceMs, so a change that was committed still counts. Deleted files have no
// mtime and are counted as "now" only if sinceMs is given. Returns 0 when
// nothing changed or git is unavailable.
function lastCodeChange(root, sinceMs) {
  const { spawnSync } = require('child_process');
  const git = args => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const st = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (st.status !== 0) return 0;
  let newest = 0;
  const entries = st.stdout.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || e.length < 4) continue;
    const code = e.slice(0, 2);
    let file = e.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++;            // -z puts the old name next
    const top = file.split('/')[0];
    if (top === '.goat' || top === '.claude') continue;
    if (code.includes('D')) { if (sinceMs) newest = Math.max(newest, Date.now()); continue; }
    try { newest = Math.max(newest, fs.statSync(path.join(root, file)).mtimeMs); } catch (err) { /* raced away */ }
  }
  const head = git(['log', '-1', '--format=%ct']);
  if (head.status === 0 && head.stdout.trim()) {
    const t = Number(head.stdout.trim()) * 1000;
    if (sinceMs && t >= sinceMs) newest = Math.max(newest, t);
  }
  return newest;
}

function expandHome(p) {
  if (!p) return p;
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

module.exports = {
  CONFIG_DIR, LOG_FILE, BUILTIN_INHERITS, MODEL_ALIASES, WORK_REL, workDir, readLog, lastCodeChange,
  readStdin, appendLog, frontmatter, resolveAgent, expectedModel, modelMatches, expandHome, projectRoot,
};
