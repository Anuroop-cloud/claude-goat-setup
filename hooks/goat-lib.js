// Shared helpers for the GOAT hooks and bin scripts. No dependencies.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
// Slim: everything GOAT writes in a project goes under <project>/.goat/
// (logs/, review/, HANDOFF.md stays at the root). Not under .claude/, where
// round 2 saw writes denied.
const GOAT_REL = '.goat';
const goatDir = root => path.join(root, GOAT_REL);

// Where this copy of the hooks is installed: "project" when it sits in
// <project>/.claude/hooks/goat, "user" when it sits in the config dir.
function installRoot() { return path.resolve(__dirname, '..', '..'); }
function installMode() {
  const r = installRoot();
  return path.basename(r) === '.claude' && path.resolve(r) !== path.resolve(CONFIG_DIR()) ? 'project' : 'user';
}
// Routing log: GOAT_LOG_FILE if set; for a project install <project>/.goat/routing-log.jsonl;
// for a user install <config dir>/routing-log.jsonl (as in v2 and v3).
function LOG_FILE() {
  if (process.env.GOAT_LOG_FILE) return process.env.GOAT_LOG_FILE;
  if (installMode() === 'project') return path.join(path.dirname(installRoot()), GOAT_REL, 'routing-log.jsonl');
  return path.join(CONFIG_DIR(), 'routing-log.jsonl');
}
const LOG_MAX_BYTES = 10 * 1024 * 1024;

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

// Fingerprint of an installed GOAT config: sha256 of every file under dir
// (forward-slash relative path + NUL + bytes), sorted by path. Bookkeeping
// files that change on their own are left out. Same files give the same
// fingerprint on every OS, because the installer writes LF line endings.
const FP_SKIP = new Set(['.goat-install.json', 'settings.local.json']);
function listFilesDeep(dir, base = dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    const rel = path.relative(base, p).split(path.sep).join('/');
    if (e.isDirectory()) { if (!/^backup-goat-/.test(e.name)) listFilesDeep(p, base, out); }
    else if (e.isFile() && !FP_SKIP.has(rel)) out.push(rel);
  }
  return out.sort();
}
function fileHashes(dir) {
  const out = {};
  for (const rel of listFilesDeep(dir)) {
    out[rel] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, ...rel.split('/')))).digest('hex');
  }
  return out;
}
function fingerprint(hashes) {
  const h = crypto.createHash('sha256');
  for (const rel of Object.keys(hashes).sort()) h.update(rel + '\0' + hashes[rel] + '\n');
  return h.digest('hex');
}

function expandHome(p) {
  if (!p) return p;
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

module.exports = {
  CONFIG_DIR, LOG_FILE, BUILTIN_INHERITS, MODEL_ALIASES, GOAT_REL, goatDir, installRoot, installMode, readLog,
  readStdin, appendLog, frontmatter, resolveAgent, expectedModel, modelMatches, expandHome, projectRoot,
  listFilesDeep, fileHashes, fingerprint,
};
