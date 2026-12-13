#!/usr/bin/env node
// GOAT orchestrator installer / uninstaller. Called by install.sh, install.ps1,
// uninstall.sh and uninstall.ps1 so that every platform runs the same logic.
//
//   node scripts/goat.js install   [--force] [--dry-run]
//   node scripts/goat.js uninstall [--force] [--dry-run]
//
// Target: $CLAUDE_CONFIG_DIR if set, else ~/.claude (os.homedir()).
// What it manages (everything else in the target is left alone):
//   agents/<name>.md             one per file in the repo's agents/
//   skills/<name>/...            one folder per skill in the repo's skills/
//   hooks/goat/*                 hook scripts
//   goat/bin/*                   goat-task and goat-usage
//   CLAUDE.md                    routing block between goat markers
//   settings.json                hook entries, env keys and "model" (only keys
//                                that are absent; existing values are kept)
// Every file it changes is first copied to <target>/backup-goat-<timestamp>/.
// Running install twice changes nothing the second time. --dry-run prints what
// would change and writes nothing.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const TARGET = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const AGENTS_SRC = path.join(REPO, 'agents');
const SKILLS_SRC = path.join(REPO, 'skills');
const HOOKS_SRC = path.join(REPO, 'hooks');
const BIN_SRC = path.join(REPO, 'bin');
const HOOKS_DIR = path.join(TARGET, 'hooks', 'goat');
const BIN_DIR = path.join(TARGET, 'goat', 'bin');
const MANIFEST = path.join(TARGET, '.goat-install.json');
const START = '<!-- goat:start -->';
const END = '<!-- goat:end -->';
// Names read back from .goat-install.json are only trusted if they are plain
// names, so a damaged manifest can never point a delete outside its folder.
const SAFE_NAME = /^[A-Za-z0-9_-]+$/;
const SAFE_FILE = /^(hooks\/goat|goat\/bin)\/[A-Za-z0-9._-]+$/;

const listMd = dir => fs.readdirSync(dir, { withFileTypes: true })
  .filter(d => d.isFile() && d.name.endsWith('.md')).map(d => d.name.slice(0, -3)).sort();
const listDirs = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true })
  .filter(d => d.isDirectory()).map(d => d.name).sort() : []);
const listFiles = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true })
  .filter(d => d.isFile()).map(d => d.name).sort() : []);

const AGENTS = listMd(AGENTS_SRC);
const SKILLS = listDirs(SKILLS_SRC);
const HOOK_FILES = listFiles(HOOKS_SRC);
const BIN_FILES = listFiles(BIN_SRC);
const SHIPPED_FILES = [...HOOK_FILES.map(f => `hooks/goat/${f}`), ...BIN_FILES.map(f => `goat/bin/${f}`)];

const args = process.argv.slice(2);
const cmd = args[0];
const force = args.includes('--force');
const DRY = args.includes('--dry-run');

const fwd = p => p.split(path.sep).join('/');
const read = p => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const lf = s => s.replace(/\r\n/g, '\n');
// Placeholders used in agents, skills, rules and the hook template.
const render = s => lf(s).split('{{GOAT_HOOKS_DIR}}').join(fwd(HOOKS_DIR)).split('{{GOAT_BIN_DIR}}').join(fwd(BIN_DIR));
const srcText = p => render(fs.readFileSync(p, 'utf8'));
const skillFiles = s => listFiles(path.join(SKILLS_SRC, s));

let backupDir = null;
function backup(file) {
  if (DRY || !fs.existsSync(file)) return;
  if (!backupDir) {
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    backupDir = path.join(TARGET, `backup-goat-${ts}`);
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

function hookEntries() {
  return JSON.parse(render(fs.readFileSync(path.join(REPO, 'settings', 'hooks.json'), 'utf8'))).hooks;
}
function goatCommands(manifest) {
  const set = new Set((manifest && manifest.hookCommands) || []);
  for (const groups of Object.values(hookEntries())) for (const g of groups) for (const h of g.hooks) set.add(h.command);
  return set;
}
const settingsPlan = () => JSON.parse(fs.readFileSync(path.join(REPO, 'settings', 'env.json'), 'utf8'));
const routingBlock = () => `${START}\n${srcText(path.join(REPO, 'rules', 'routing.md')).trimEnd()}\n${END}\n`;
function readSettings(file) {
  const raw = read(file);
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch (e) {
    console.error(`settings.json at ${file} is not valid JSON; fix it first. Nothing was changed.`);
    process.exit(1);
  }
}
function loadManifest() {
  let m;
  try { m = JSON.parse(read(MANIFEST) || 'null'); } catch (e) {
    console.error(`${MANIFEST} is not valid JSON; fix or delete it first. Nothing was changed.`);
    process.exit(1);
  }
  if (!m) return null;
  m.created = m.created || {};
  for (const k of ['agents', 'skills', 'files', 'hookCommands']) if (!Array.isArray(m[k])) m[k] = [];
  m.env = m.env || {};
  return m;
}
function conflict(kind, dest) {
  console.error(`A ${kind} file ${dest} already exists and differs from this repo's.`);
  console.error('Nothing was changed. Rename yours, or re-run with --force to replace it (it is backed up first).');
  process.exit(1);
}

function install() {
  const changes = [];
  const warnings = [];
  const firstRun = !fs.existsSync(MANIFEST);
  const manifest = loadManifest() || { created: {}, claudeMdSeparator: '', agents: [], skills: [], files: [], hookCommands: [], env: {} };
  const prevAgents = manifest.agents.slice();
  const prevSkills = manifest.skills.slice();

  // 1. Plan agents and skills; check for conflicts before changing anything.
  const plan = [];
  for (const a of AGENTS) {
    const src = srcText(path.join(AGENTS_SRC, `${a}.md`));
    const dest = path.join(TARGET, 'agents', `${a}.md`);
    const cur = read(dest);
    if (cur !== null && lf(cur) === src) continue;
    if (cur !== null && !prevAgents.includes(a) && !force) conflict('agent', dest);
    plan.push([dest, src, `agent ${a}`]);
  }
  for (const s of SKILLS) {
    for (const f of skillFiles(s)) {
      const src = srcText(path.join(SKILLS_SRC, s, f));
      const dest = path.join(TARGET, 'skills', s, f);
      const cur = read(dest);
      if (cur !== null && lf(cur) === src) continue;
      if (cur !== null && !prevSkills.includes(s) && !force) conflict('skill', dest);
      plan.push([dest, src, `skill ${s}/${f}`]);
    }
  }
  if (firstRun) {
    manifest.created.agentsDir = !fs.existsSync(path.join(TARGET, 'agents'));
    manifest.created.hooksDir = !fs.existsSync(path.join(TARGET, 'hooks'));
  }
  if (manifest.created.skillsDir === undefined) manifest.created.skillsDir = !fs.existsSync(path.join(TARGET, 'skills'));

  // 2. Remove what an earlier version installed but this repo no longer ships
  //    (v1: triage, quick, build, deep, xdeep, verifier). Runs after the
  //    conflict check, so a conflict still aborts with nothing changed.
  for (const a of prevAgents) {
    if (AGENTS.includes(a)) continue;
    if (!SAFE_NAME.test(a)) { warnings.push(`Ignoring odd agent name in .goat-install.json: ${JSON.stringify(a)}`); continue; }
    const dest = path.join(TARGET, 'agents', `${a}.md`);
    if (fs.existsSync(dest)) { remove(dest); changes.push(`removed old agent ${a}`); }
    else changes.push(`removed old agent ${a} (file was already gone)`);
  }
  for (const s of prevSkills) {
    if (SKILLS.includes(s) || !SAFE_NAME.test(s)) continue;
    const dir = path.join(TARGET, 'skills', s);
    for (const f of listFiles(dir)) remove(path.join(dir, f));
    rmIfEmpty(dir);
    changes.push(`removed old skill ${s}`);
  }
  for (const rel of manifest.files) {
    if (SHIPPED_FILES.includes(rel) || !SAFE_FILE.test(rel)) continue;
    const p = path.join(TARGET, ...rel.split('/'));
    if (fs.existsSync(p)) { remove(p); changes.push(`removed old ${rel}`); }
  }

  // 3. Write agents, skills, hook scripts and bin scripts.
  for (const [dest, src, label] of plan) { write(dest, src); changes.push(label); }
  for (const [dir, srcDir, names, relDir] of [[HOOKS_DIR, HOOKS_SRC, HOOK_FILES, 'hooks/goat'], [BIN_DIR, BIN_SRC, BIN_FILES, 'goat/bin']]) {
    for (const f of names) {
      const src = lf(fs.readFileSync(path.join(srcDir, f), 'utf8'));
      const dest = path.join(dir, f);
      const cur = read(dest);
      if (cur !== null && lf(cur) === src) continue;
      write(dest, src, /\.(sh|js)$/.test(f) ? 0o755 : undefined);
      changes.push(`${relDir}/${f}`);
    }
  }
  manifest.agents = AGENTS.slice();
  manifest.skills = SKILLS.slice();
  manifest.files = SHIPPED_FILES.slice();

  // 4. CLAUDE.md routing block between markers (replaces a v1 block in place).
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
    const next = md.replace(re, () => block);
    if (next !== md) { write(mdPath, next); changes.push('CLAUDE.md routing block (updated)'); }
  }

  // 5. settings.json: hooks, env and model. Keys you already set are kept.
  const sPath = path.join(TARGET, 'settings.json');
  const settings = readSettings(sPath);
  if (firstRun) manifest.created.settings = settings === null;
  const j = settings || {};
  let touched = false;
  j.hooks = j.hooks || {};
  const cmds = [];
  for (const [event, groups] of Object.entries(hookEntries())) {
    j.hooks[event] = j.hooks[event] || [];
    for (const g of groups) for (const h of g.hooks) {
      cmds.push(h.command);
      const present = j.hooks[event].some(x => (x.hooks || []).some(y => y.command === h.command));
      if (!present) {
        j.hooks[event].push(g.matcher ? { matcher: g.matcher, hooks: [h] } : { hooks: [h] });
        touched = true;
        changes.push(`settings.json hook ${event}${g.matcher ? ` (${g.matcher})` : ''}`);
      }
    }
  }
  manifest.hookCommands = cmds;
  const sp = settingsPlan();
  j.env = j.env || {};
  for (const [k, v] of Object.entries(sp.env)) {
    if (j.env[k] === undefined) { j.env[k] = v; manifest.env[k] = v; touched = true; changes.push(`settings.json env ${k}=${v}`); }
    else if (j.env[k] !== v && manifest.env[k] === undefined) warnings.push(`settings.json env ${k} is "${j.env[k]}"; GOAT expects "${v}". Kept yours.`);
  }
  if (Object.keys(j.env).length === 0) delete j.env;
  if (j.model === undefined) { j.model = sp.model; manifest.model = sp.model; touched = true; changes.push(`settings.json model=${sp.model}`); }
  else if (j.model !== sp.model && manifest.model === undefined) warnings.push(`Your main model is "${j.model}". GOAT v2 assumes "${sp.model}" as the router; kept yours (run /model ${sp.model} to try it).`);
  for (const k of sp.warnIfSet) {
    if ((j.env && j.env[k] !== undefined) || process.env[k] !== undefined) {
      warnings.push(`${k} is set; it overrides per-agent ${k.includes('EFFORT') ? 'effort' : 'models'}, so GOAT routing will not work as designed. Unset it.`);
    }
  }
  if (touched) write(sPath, JSON.stringify(j, null, 2) + '\n');

  manifest.version = 2;
  if (changes.length && !DRY) fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
  report(DRY ? 'Would install' : 'Installed', changes, warnings);
}

function uninstall() {
  const changes = [];
  const warnings = [];
  const manifest = loadManifest();
  if (!manifest) { console.log(`GOAT is not installed in ${TARGET} (no .goat-install.json). Nothing to do.`); return; }

  for (const a of manifest.agents) {
    if (!SAFE_NAME.test(a)) { warnings.push(`Ignoring odd agent name in .goat-install.json: ${JSON.stringify(a)}`); continue; }
    const dest = path.join(TARGET, 'agents', `${a}.md`);
    const cur = read(dest);
    if (cur === null) continue;
    const srcPath = path.join(AGENTS_SRC, `${a}.md`);
    // An agent the repo no longer ships has nothing to compare against: remove it, backed up.
    if (fs.existsSync(srcPath) && lf(cur) !== srcText(srcPath) && !force) {
      warnings.push(`Keeping agents/${a}.md: it was edited after install (use --force to remove).`);
      continue;
    }
    remove(dest);
    changes.push(fs.existsSync(srcPath) ? `agent ${a}` : `removed old agent ${a}`);
  }
  for (const s of manifest.skills) {
    if (!SAFE_NAME.test(s)) { warnings.push(`Ignoring odd skill name in .goat-install.json: ${JSON.stringify(s)}`); continue; }
    const dir = path.join(TARGET, 'skills', s);
    if (!fs.existsSync(dir)) continue;
    const shipped = SKILLS.includes(s);
    const edited = shipped && skillFiles(s).some(f => {
      const cur = read(path.join(dir, f));
      return cur !== null && lf(cur) !== srcText(path.join(SKILLS_SRC, s, f));
    });
    if (edited && !force) { warnings.push(`Keeping skills/${s}: it was edited after install (use --force to remove).`); continue; }
    for (const f of shipped ? skillFiles(s) : listFiles(dir)) remove(path.join(dir, f));
    rmIfEmpty(dir);
    changes.push(`skill ${s}`);
  }
  // v1 manifests have no "files" list; its two hook scripts are always ours.
  for (const rel of new Set([...manifest.files, 'hooks/goat/check.sh', 'hooks/goat/log-subagent.js'])) {
    if (!SAFE_FILE.test(rel)) continue;
    const p = path.join(TARGET, ...rel.split('/'));
    if (fs.existsSync(p)) { remove(p); changes.push(rel); }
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
    if (!DRY) {
      backup(mdPath);
      if (manifest.created.claudeMd && next.trim() === '') fs.unlinkSync(mdPath);
      else fs.writeFileSync(mdPath, next);
    }
    changes.push('CLAUDE.md routing block');
  }

  const sPath = path.join(TARGET, 'settings.json');
  const j = readSettings(sPath);
  if (j) {
    let touched = false;
    if (j.hooks) {
      const cmds = goatCommands(manifest);
      let hooksTouched = false;
      for (const event of Object.keys(j.hooks)) {
        if (!Array.isArray(j.hooks[event])) continue;
        const groups = j.hooks[event]
          .map(g => {
            const hooks = (g.hooks || []).filter(h => !cmds.has(h.command));
            if (hooks.length !== (g.hooks || []).length) hooksTouched = true;
            return { ...g, hooks };
          })
          .filter(g => g.hooks.length > 0);
        if (groups.length) j.hooks[event] = groups; else delete j.hooks[event];
      }
      if (Object.keys(j.hooks).length === 0) delete j.hooks;
      if (hooksTouched) { touched = true; changes.push('settings.json hooks'); }
    }
    if (j.env) {
      // Only keys GOAT added, and only if you haven't changed them since.
      for (const [k, v] of Object.entries(manifest.env)) {
        if (j.env[k] === v) { delete j.env[k]; touched = true; changes.push(`settings.json env ${k}`); }
      }
      if (Object.keys(j.env).length === 0) delete j.env;
    }
    if (manifest.model !== undefined && j.model === manifest.model) { delete j.model; touched = true; changes.push('settings.json model'); }
    if (touched && !DRY) {
      backup(sPath);
      if (manifest.created.settings && Object.keys(j).length === 0) fs.unlinkSync(sPath);
      else fs.writeFileSync(sPath, JSON.stringify(j, null, 2) + '\n');
    }
  }

  rmIfEmpty(HOOKS_DIR);
  rmIfEmpty(BIN_DIR);
  rmIfEmpty(path.join(TARGET, 'goat'));
  if (manifest.created.hooksDir) rmIfEmpty(path.join(TARGET, 'hooks'));
  if (manifest.created.agentsDir) rmIfEmpty(path.join(TARGET, 'agents'));
  if (manifest.created.skillsDir) rmIfEmpty(path.join(TARGET, 'skills'));
  if (!DRY) fs.unlinkSync(MANIFEST);
  report(DRY ? 'Would remove' : 'Removed', changes, warnings);
}

function report(verb, changes, warnings) {
  for (const w of warnings) console.warn(`warning: ${w}`);
  if (!changes.length) { console.log(`Nothing to change in ${TARGET}: already up to date.`); return; }
  console.log(`${verb} in ${TARGET}:`);
  for (const c of changes) console.log(`  - ${c}`);
  if (backupDir) console.log(`Backup of the files it changed: ${backupDir}`);
  if (DRY) console.log('Dry run: nothing was written.');
}

if (cmd === 'install') install();
else if (cmd === 'uninstall') uninstall();
else { console.error('usage: node scripts/goat.js install|uninstall [--force] [--dry-run]'); process.exit(2); }
