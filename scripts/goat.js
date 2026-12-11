#!/usr/bin/env node
// GOAT routing installer / uninstaller. Called by install.sh, install.ps1,
// uninstall.sh and uninstall.ps1 so that every platform runs the same logic.
//
//   node scripts/goat.js install   [--force]
//   node scripts/goat.js uninstall [--force]
//
// Target: $CLAUDE_CONFIG_DIR if set, else ~/.claude (os.homedir()).
// Every file it changes is first copied to <target>/backup-goat-<timestamp>/.
// Running install twice changes nothing the second time.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const TARGET = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const AGENTS_SRC = path.join(REPO, 'agents');
// Agents are whatever .md files the repo ships in agents/ (name = file name).
const AGENTS = fs.readdirSync(AGENTS_SRC, { withFileTypes: true })
  .filter(d => d.isFile() && d.name.endsWith('.md'))
  .map(d => d.name.slice(0, -3))
  .sort();
// Names read back from .goat-install.json are only trusted if they are plain
// file names, so a damaged manifest can never point a delete outside agents/.
const SAFE_NAME = /^[A-Za-z0-9_-]+$/;
const HOOK_FILES = ['check.sh', 'log-subagent.js'];
const HOOKS_DIR = path.join(TARGET, 'hooks', 'goat');
const MANIFEST = path.join(TARGET, '.goat-install.json');
const START = '<!-- goat:start -->';
const END = '<!-- goat:end -->';

const args = process.argv.slice(2);
const cmd = args[0];
const force = args.includes('--force');

const fwd = p => p.split(path.sep).join('/');
const read = p => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const lf = s => s.replace(/\r\n/g, '\n');

let backupDir = null;
function backup(file) {
  if (!fs.existsSync(file)) return;
  if (!backupDir) {
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    backupDir = path.join(TARGET, `backup-goat-${ts}`);
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const rel = path.relative(TARGET, file);
  const dest = path.join(backupDir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
}
function write(file, content) {
  backup(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function hookEntries() {
  const tpl = fs.readFileSync(path.join(REPO, 'settings', 'hooks.json'), 'utf8');
  return JSON.parse(tpl.split('{{GOAT_HOOKS_DIR}}').join(fwd(HOOKS_DIR))).hooks;
}
function goatCommands() {
  const set = new Set();
  for (const groups of Object.values(hookEntries()))
    for (const g of groups) for (const h of g.hooks) set.add(h.command);
  return set;
}
function routingBlock() {
  const body = lf(fs.readFileSync(path.join(REPO, 'rules', 'routing.md'), 'utf8')).trimEnd();
  return `${START}\n${body}\n${END}\n`;
}
function readSettings(file) {
  const raw = read(file);
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch (e) {
    console.error(`settings.json at ${file} is not valid JSON; fix it first. Nothing was changed.`);
    process.exit(1);
  }
}

function install() {
  const changes = [];
  const manifest = JSON.parse(read(MANIFEST) || 'null') || {
    created: {}, claudeMdSeparator: '', agents: [],
  };
  const firstRun = !fs.existsSync(MANIFEST);
  if (!Array.isArray(manifest.agents)) manifest.agents = [];
  const prevAgents = manifest.agents.slice();

  // 1. Agents: check for conflicts before changing anything.
  const agentPlan = [];
  for (const a of AGENTS) {
    const src = lf(fs.readFileSync(path.join(AGENTS_SRC, `${a}.md`), 'utf8'));
    const dest = path.join(TARGET, 'agents', `${a}.md`);
    const cur = read(dest);
    if (cur !== null && lf(cur) === src) continue;
    if (cur !== null && !manifest.agents.includes(a) && !force) {
      console.error(`An agent named "${a}" already exists at ${dest} and differs from this repo's.`);
      console.error('Nothing was changed. Rename yours, or re-run with --force to replace it (it is backed up first).');
      process.exit(1);
    }
    agentPlan.push([a, dest, src]);
  }
  if (firstRun) manifest.created.agentsDir = !fs.existsSync(path.join(TARGET, 'agents'));
  // Agents this setup installed earlier but the repo no longer ships (for
  // example "escalate", now "xdeep"): back up and remove. This runs after the
  // conflict check, so a conflict still aborts with nothing changed.
  for (const a of prevAgents) {
    if (AGENTS.includes(a)) continue;
    if (!SAFE_NAME.test(a)) { console.warn(`Ignoring odd agent name in .goat-install.json: ${JSON.stringify(a)}`); continue; }
    const dest = path.join(TARGET, 'agents', `${a}.md`);
    if (fs.existsSync(dest)) {
      backup(dest); fs.unlinkSync(dest);
      changes.push(`removed old agent ${a}`);
    } else {
      changes.push(`removed old agent ${a} (file was already gone)`);
    }
  }
  for (const [a, dest, src] of agentPlan) {
    write(dest, src);
    changes.push(`agent ${a}`);
  }
  manifest.agents = AGENTS.slice();

  // 2. Hook scripts.
  if (firstRun) manifest.created.hooksDir = !fs.existsSync(path.join(TARGET, 'hooks'));
  for (const f of HOOK_FILES) {
    const src = lf(fs.readFileSync(path.join(REPO, 'hooks', f), 'utf8'));
    const dest = path.join(HOOKS_DIR, f);
    if (read(dest) !== null && lf(read(dest)) === src) continue;
    write(dest, src);
    if (f.endsWith('.sh')) fs.chmodSync(dest, 0o755);
    changes.push(`hooks/goat/${f}`);
  }

  // 3. CLAUDE.md routing block between markers.
  const mdPath = path.join(TARGET, 'CLAUDE.md');
  const md = read(mdPath);
  const block = routingBlock();
  if (firstRun) manifest.created.claudeMd = md === null;
  if (md === null || !md.includes(START)) {
    const cur = md || '';
    const sep = cur.length === 0 ? '' : cur.endsWith('\n') ? '\n' : '\n\n';
    manifest.claudeMdSeparator = sep;
    write(mdPath, cur + sep + block);
    changes.push('CLAUDE.md routing block');
  } else {
    const re = new RegExp(`${START}[\\s\\S]*?${END}\\r?\\n?`);
    const next = md.replace(re, block);
    if (next !== md) { write(mdPath, next); changes.push('CLAUDE.md routing block (updated)'); }
  }

  // 4. Merge hooks into settings.json (other keys untouched).
  const sPath = path.join(TARGET, 'settings.json');
  const settings = readSettings(sPath);
  if (firstRun) manifest.created.settings = settings === null;
  const j = settings || {};
  let touched = false;
  j.hooks = j.hooks || {};
  for (const [event, groups] of Object.entries(hookEntries())) {
    j.hooks[event] = j.hooks[event] || [];
    for (const g of groups) for (const h of g.hooks) {
      const present = j.hooks[event].some(x => (x.hooks || []).some(y => y.command === h.command));
      if (!present) { j.hooks[event].push({ hooks: [h] }); touched = true; }
    }
  }
  if (touched) {
    write(sPath, JSON.stringify(j, null, 2) + '\n');
    changes.push('settings.json hooks (Stop, SubagentStop)');
  }

  if (changes.length) fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
  report('Installed', changes);
}

function uninstall() {
  const changes = [];
  const manifest = JSON.parse(read(MANIFEST) || 'null');
  if (!manifest) { console.log(`GOAT is not installed in ${TARGET} (no .goat-install.json). Nothing to do.`); return; }

  for (const a of manifest.agents || []) {
    if (!SAFE_NAME.test(a)) { console.warn(`Ignoring odd agent name in .goat-install.json: ${JSON.stringify(a)}`); continue; }
    const dest = path.join(TARGET, 'agents', `${a}.md`);
    const cur = read(dest);
    if (cur === null) continue;
    const srcPath = path.join(AGENTS_SRC, `${a}.md`);
    if (!fs.existsSync(srcPath)) {
      // The repo no longer ships this agent (renamed or dropped), so there is
      // nothing to compare against: remove it, backed up first.
      backup(dest); fs.unlinkSync(dest); changes.push(`removed old agent ${a}`);
      continue;
    }
    const src = lf(fs.readFileSync(srcPath, 'utf8'));
    if (lf(cur) !== src && !force) { console.warn(`Keeping agents/${a}.md: it was edited after install (use --force to remove).`); continue; }
    backup(dest); fs.unlinkSync(dest); changes.push(`agent ${a}`);
  }
  for (const f of HOOK_FILES) {
    const dest = path.join(HOOKS_DIR, f);
    if (fs.existsSync(dest)) { backup(dest); fs.unlinkSync(dest); changes.push(`hooks/goat/${f}`); }
  }

  const mdPath = path.join(TARGET, 'CLAUDE.md');
  const md = read(mdPath);
  if (md !== null && md.includes(START)) {
    const s = md.indexOf(START);
    let e = md.indexOf(END, s) + END.length;
    if (md[e] === '\r') e++;
    if (md[e] === '\n') e++;
    const sep = manifest.claudeMdSeparator || '';
    const from = sep && md.slice(s - sep.length, s) === sep ? s - sep.length : s;
    const next = md.slice(0, from) + md.slice(e);
    backup(mdPath);
    if (manifest.created.claudeMd && next.trim() === '') fs.unlinkSync(mdPath);
    else fs.writeFileSync(mdPath, next);
    changes.push('CLAUDE.md routing block');
  }

  const sPath = path.join(TARGET, 'settings.json');
  const j = readSettings(sPath);
  if (j && j.hooks) {
    const cmds = goatCommands();
    let touched = false;
    for (const event of Object.keys(j.hooks)) {
      if (!Array.isArray(j.hooks[event])) continue;
      const groups = j.hooks[event]
        .map(g => {
          const hooks = (g.hooks || []).filter(h => !cmds.has(h.command));
          if (hooks.length !== (g.hooks || []).length) touched = true;
          return { ...g, hooks };
        })
        .filter(g => g.hooks.length > 0);
      if (groups.length) j.hooks[event] = groups; else delete j.hooks[event];
    }
    if (Object.keys(j.hooks).length === 0) delete j.hooks;
    if (touched) {
      backup(sPath);
      if (manifest.created.settings && Object.keys(j).length === 0) fs.unlinkSync(sPath);
      else fs.writeFileSync(sPath, JSON.stringify(j, null, 2) + '\n');
      changes.push('settings.json hooks');
    }
  }

  const rmIfEmpty = d => { try { if (fs.readdirSync(d).length === 0) fs.rmdirSync(d); } catch (e) {} };
  rmIfEmpty(HOOKS_DIR);
  if (manifest.created.hooksDir) rmIfEmpty(path.join(TARGET, 'hooks'));
  if (manifest.created.agentsDir) rmIfEmpty(path.join(TARGET, 'agents'));
  fs.unlinkSync(MANIFEST);
  report('Removed', changes);
}

function report(verb, changes) {
  if (!changes.length) { console.log(`Nothing to change in ${TARGET}: already up to date.`); return; }
  console.log(`${verb} in ${TARGET}:`);
  for (const c of changes) console.log(`  - ${c}`);
  if (backupDir) console.log(`Backup of the files it changed: ${backupDir}`);
}

if (cmd === 'install') install();
else if (cmd === 'uninstall') uninstall();
else { console.error('usage: node scripts/goat.js install|uninstall [--force]'); process.exit(2); }
