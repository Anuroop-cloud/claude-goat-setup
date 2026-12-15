#!/usr/bin/env node
// /wolf installer.
//
//   node scripts/wolf.js install   [--dry-run] [--force] [--backup-all] [--remove-goat] [--set-model <alias>]
//   node scripts/wolf.js uninstall [--dry-run]
//   node scripts/wolf.js verify
//
// Target: $CLAUDE_CONFIG_DIR, else ~/.claude. Installs only:
//   agents/wolf-*.md           four helper agents (models set in their frontmatter)
//   skills/wolf/**             the /wolf skill and its two scripts
// It does not touch CLAUDE.md, hooks or env. --remove-goat also removes an
// older GOAT setup (v1-v3, slim) recorded in .goat-install.json: its agents,
// skills, hook scripts, CLAUDE.md block, settings.json hook entries and env keys.
// Hooks and settings that are not GOAT's are left alone. --set-model sets the
// default "model" in settings.json (use: sonnet).
// --backup-all first copies all your agents, skills, hooks, CLAUDE.md and
// settings.json. Files of yours with the same name as a shipped file stop the
// install unless --force. Every file it changes or deletes is first copied to <target>/backup-wolf-<timestamp>/.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = k => argv.includes(k);
const optVal = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const DRY = flag('--dry-run');
const TARGET = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SAFE_NAME = /^[A-Za-z0-9_-]+$/;
const SAFE_FILE = /^(hooks\/goat|goat\/bin)\/[A-Za-z0-9._-]+$/;

const lf = s => s.replace(/\r\n/g, '\n');
const read = p => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const listFiles = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name).sort() : []);

// What this repo ships: [relative path under the target, source file].
function shipped() {
  const out = [];
  for (const f of listFiles(path.join(REPO, 'agents'))) if (/^wolf-[a-z-]+\.md$/.test(f)) out.push([`agents/${f}`, path.join(REPO, 'agents', f)]);
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(REPO, rel), { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r); else out.push([r, path.join(REPO, r)]);
    }
  };
  walk('skills/wolf');
  return out;
}

let backupDir = null;
function backup(file) {
  if (DRY || !fs.existsSync(file)) return;
  if (!backupDir) {
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    backupDir = path.join(TARGET, `backup-wolf-${ts}`);
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const dest = path.join(backupDir, path.relative(TARGET, file));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
}
function write(file, content, mode) {
  if (DRY) return;
  backup(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  if (mode) fs.chmodSync(file, mode);
}
function remove(file) {
  if (DRY || !fs.existsSync(file)) return;
  backup(file);
  fs.unlinkSync(file);
}
const rmIfEmpty = d => { if (DRY) return; try { if (fs.readdirSync(d).length === 0) fs.rmdirSync(d); } catch (e) { /* not there */ } };
function readSettings(file) {
  const raw = read(file);
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch (e) {
    console.error(`${file} is not valid JSON; fix it first. Nothing was changed.`);
    process.exit(1);
  }
}

// Remove an older GOAT setup, as recorded in its .goat-install.json.
function removeGoat(changes) {
  const mp = path.join(TARGET, '.goat-install.json');
  const raw = read(mp);
  if (raw === null) { changes.push('no older GOAT setup found (.goat-install.json missing)'); return; }
  let m;
  try { m = JSON.parse(raw); } catch (e) { console.error(`${mp} is not valid JSON; fix or delete it first. Nothing was changed.`); process.exit(1); }
  const names = k => (Array.isArray(m[k]) ? m[k] : []);
  for (const a of names('agents')) {
    if (!SAFE_NAME.test(a)) continue;
    const f = path.join(TARGET, 'agents', `${a}.md`);
    if (fs.existsSync(f)) { remove(f); changes.push(`removed GOAT agent ${a}`); }
  }
  for (const s of names('skills')) {
    if (!SAFE_NAME.test(s)) continue;
    const dir = path.join(TARGET, 'skills', s);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    // Only plain files directly inside; a skill folder GOAT made has no subfolders.
    for (const f of listFiles(dir)) remove(path.join(dir, f));
    rmIfEmpty(dir);
    changes.push(`removed GOAT skill ${s}`);
  }
  for (const rel of new Set([...names('files'), 'hooks/goat/check.sh', 'hooks/goat/log-subagent.js'])) {
    if (!SAFE_FILE.test(rel)) continue;
    const p = path.join(TARGET, ...rel.split('/'));
    if (fs.existsSync(p)) { remove(p); changes.push(`removed ${rel}`); }
  }
  for (const d of ['hooks/goat', 'goat/bin', 'goat']) rmIfEmpty(path.join(TARGET, ...d.split('/')));
  if (m.created && m.created.hooksDir) rmIfEmpty(path.join(TARGET, 'hooks'));

  const mdPath = path.join(TARGET, 'CLAUDE.md');
  const md = read(mdPath);
  const START = '<!-- goat:start -->', END = '<!-- goat:end -->';
  if (md !== null && md.includes(START) && md.includes(END)) {
    const s = md.indexOf(START);
    let e = md.indexOf(END, s) + END.length;
    if (md[e] === '\r') e++;
    if (md[e] === '\n') e++;
    const sep = m.claudeMdSeparator || '';
    const from = sep && md.slice(s - sep.length, s) === sep ? s - sep.length : s;
    const next = md.slice(0, from) + md.slice(e);
    if (!DRY) { backup(mdPath); if (m.created && m.created.claudeMd && next.trim() === '') fs.unlinkSync(mdPath); else fs.writeFileSync(mdPath, next); }
    changes.push('removed GOAT block from CLAUDE.md');
  }

  const sPath = path.join(TARGET, 'settings.json');
  const j = readSettings(sPath);
  if (j) {
    let touched = false;
    const cmds = new Set(names('hookCommands'));
    const isGoatCmd = c => cmds.has(c) || /hooks[\\/]goat[\\/]/.test(String(c || ''));
    if (j.hooks) {
      for (const event of Object.keys(j.hooks)) {
        if (!Array.isArray(j.hooks[event])) continue;
        const groups = j.hooks[event]
          .map(g => { const hooks = (g.hooks || []).filter(h => !isGoatCmd(h.command)); if (hooks.length !== (g.hooks || []).length) touched = true; return { ...g, hooks }; })
          .filter(g => g.hooks.length > 0);
        if (groups.length) j.hooks[event] = groups; else delete j.hooks[event];
      }
      if (Object.keys(j.hooks).length === 0) delete j.hooks;
      if (touched) changes.push('removed GOAT hook entries from settings.json');
    }
    if (j.env && m.env) {
      for (const [k, v] of Object.entries(m.env)) if (j.env[k] === v) { delete j.env[k]; touched = true; changes.push(`removed GOAT env ${k} from settings.json`); }
      if (Object.keys(j.env).length === 0) delete j.env;
    }
    if (m.model !== undefined && j.model === m.model) { delete j.model; touched = true; changes.push('removed the model GOAT set from settings.json'); }
    if (touched && !DRY) { backup(sPath); fs.writeFileSync(sPath, JSON.stringify(j, null, 2) + '\n'); }
  }
  remove(mp);
  changes.push('removed .goat-install.json');
}

// Copy the files that configure Claude Code (not caches, history or credentials).
function backupAll(changes) {
  if (DRY) return;
  for (const item of ['agents', 'skills', 'hooks', 'goat', 'CLAUDE.md', 'settings.json', '.goat-install.json', '.wolf-install.json']) {
    const p = path.join(TARGET, item);
    if (!fs.existsSync(p)) continue;
    const walk = f => { if (fs.statSync(f).isDirectory()) fs.readdirSync(f).forEach(n => walk(path.join(f, n))); else backup(f); };
    walk(p);
  }
  changes.push('backed up your existing agents, skills, hooks, CLAUDE.md and settings.json');
}

function install() {
  const changes = [];
  if (flag('--backup-all')) backupAll(changes);
  if (flag('--remove-goat')) removeGoat(changes);
  const model = optVal('--set-model');
  if (model !== null && !/^(sonnet|opus|haiku|fable)$/.test(model || '')) { console.error('--set-model takes sonnet, opus, haiku or fable'); process.exit(2); }
  const manifest = { files: [] };
  const prev = (() => { try { return JSON.parse(read(path.join(TARGET, '.wolf-install.json')) || '{}').files || []; } catch (e) { return []; } })();
  // Never overwrite a file of yours that this installer did not write.
  const clash = shipped().filter(([rel, src]) => {
    const cur = read(path.join(TARGET, ...rel.split('/')));
    return cur !== null && lf(cur) !== lf(fs.readFileSync(src, 'utf8')) && !prev.includes(rel);
  }).map(([rel]) => rel);
  if (clash.length && !flag('--force')) {
    console.error('These files already exist in ' + TARGET + ' and were not installed by /wolf:\n  ' + clash.join('\n  ') +
      '\nNothing was changed. Rename or move yours, or re-run with --force to replace them (each is copied to a backup-wolf-<timestamp> folder first).');
    process.exit(1);
  }
  for (const [rel, src] of shipped()) {
    const text = lf(fs.readFileSync(src, 'utf8'));
    const dest = path.join(TARGET, ...rel.split('/'));
    manifest.files.push(rel);
    const cur = read(dest);
    if (cur !== null && lf(cur) === text) continue;
    write(dest, text);
    changes.push(`${cur === null ? 'added' : clash.includes(rel) ? 'REPLACED YOUR FILE (backed up)' : 'updated'} ${rel}`);
  }
  if (model !== null) {
    const sPath = path.join(TARGET, 'settings.json');
    const j = readSettings(sPath) || {};
    if (j.model !== model) { changes.push(`settings.json model: ${j.model === undefined ? '(unset)' : j.model} -> ${model}`); j.model = model; if (!DRY) { backup(sPath); fs.writeFileSync(sPath, JSON.stringify(j, null, 2) + '\n'); } }
  }
  const mp = path.join(TARGET, '.wolf-install.json');
  if (!DRY) fs.writeFileSync(mp, JSON.stringify(manifest, null, 2) + '\n');
  report(DRY ? 'Would change' : 'Changed', changes);
}

function uninstall() {
  const mp = path.join(TARGET, '.wolf-install.json');
  const raw = read(mp);
  if (raw === null) { console.log(`/wolf is not installed in ${TARGET} (no .wolf-install.json).`); return; }
  const changes = [];
  const files = JSON.parse(raw).files || [];
  for (const rel of files) {
    if (!/^(agents\/wolf-[a-z-]+\.md|skills\/wolf\/[A-Za-z0-9._\/-]+)$/.test(rel) || rel.includes('..')) continue;
    const p = path.join(TARGET, ...rel.split('/'));
    if (fs.existsSync(p)) { remove(p); changes.push(`removed ${rel}`); }
  }
  for (const d of ['skills/wolf/bin', 'skills/wolf']) rmIfEmpty(path.join(TARGET, ...d.split('/')));
  remove(mp);
  report(DRY ? 'Would remove' : 'Removed', changes);
}

function verify() {
  const problems = [];
  for (const [rel, src] of shipped()) {
    const cur = read(path.join(TARGET, ...rel.split('/')));
    if (cur === null) problems.push(`missing: ${rel}`);
    else if (lf(cur) !== lf(fs.readFileSync(src, 'utf8'))) problems.push(`different: ${rel}`);
  }
  console.log(JSON.stringify({ ok: problems.length === 0, target: TARGET, files: shipped().length, problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
}

function report(verb, changes) {
  if (!changes.length) { console.log(`Nothing to change in ${TARGET}: already up to date.`); return; }
  console.log(`${verb} in ${TARGET}:`);
  for (const c of changes) console.log(`  - ${c}`);
  if (backupDir) console.log(`Backup of the files it changed: ${backupDir}`);
  if (DRY) console.log('Dry run: nothing was written.');
}

if (cmd === 'install') install();
else if (cmd === 'uninstall') uninstall();
else if (cmd === 'verify') verify();
else { console.error('usage: node scripts/wolf.js install|uninstall|verify [--dry-run] [--force] [--backup-all] [--remove-goat] [--set-model sonnet]'); process.exit(2); }
