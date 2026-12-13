// Tests for scripts/goat.js. Every run points CLAUDE_CONFIG_DIR at a fresh
// temp directory, so the real ~/.claude is never touched.
// Run with: node --test test/
'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const GOAT = path.join(REPO, 'scripts', 'goat.js');
const REPO_AGENTS = fs.readdirSync(path.join(REPO, 'agents'))
  .filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)).sort();
const V1_AGENTS = ['build', 'deep', 'quick', 'triage', 'verifier', 'xdeep'];
const REPO_SKILLS = fs.readdirSync(path.join(REPO, 'skills'), { withFileTypes: true })
  .filter(d => d.isDirectory()).map(d => d.name).sort();

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'goat-test-'));
  dirs.push(d);
  return d;
}
function goat(dir, ...args) {
  const r = spawnSync(process.execPath, [GOAT, ...args], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: dir },
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
// Map of relative path -> file content for everything under dir.
function snapshot(dir) {
  const snap = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { snap[path.relative(dir, p).split(path.sep).join('/') + '/'] = null; walk(p); }
      else snap[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  })(dir);
  return snap;
}
const lf = s => s.replace(/\r\n/g, '\n');
const fwd = p => p.split(path.sep).join('/');
const render = (dir, s) => lf(s).split('{{GOAT_HOOKS_DIR}}').join(fwd(path.join(dir, 'hooks', 'goat')))
  .split('{{GOAT_BIN_DIR}}').join(fwd(path.join(dir, 'goat', 'bin')));
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const backupDirs = dir => fs.readdirSync(dir).filter(n => n.startsWith('backup-goat-'));
function countHook(settings, event, needle) {
  return (settings.hooks[event] || [])
    .flatMap(g => g.hooks || [])
    .filter(h => h.command.includes(needle)).length;
}

test('repo ships the eleven v2 agents and two skills', () => {
  assert.deepEqual(REPO_AGENTS, ['debugger', 'doc-writer', 'explore', 'implementer', 'planner', 'researcher',
    'researcher-quick', 'reviewer', 'security-reviewer', 'synthesizer', 'test-runner']);
  assert.deepEqual(REPO_SKILLS, ['goat-handoff', 'goat-research']);
});

test('fresh install creates everything once; second install changes nothing', () => {
  const dir = tmp();
  const r = goat(dir, 'install');
  assert.equal(r.code, 0, r.out);

  for (const a of REPO_AGENTS) {
    const dest = path.join(dir, 'agents', `${a}.md`);
    assert.ok(fs.existsSync(dest), `missing agent ${a}`);
    const text = fs.readFileSync(dest, 'utf8');
    assert.ok(!text.includes('{{GOAT_'), `unrendered placeholder in ${a}`);
    assert.equal(text, render(dir, fs.readFileSync(path.join(REPO, 'agents', `${a}.md`), 'utf8')));
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'agents')).sort(), REPO_AGENTS.map(a => `${a}.md`).sort());
  assert.ok(fs.existsSync(path.join(dir, 'hooks', 'goat', 'check.sh')));
  for (const f of fs.readdirSync(path.join(REPO, 'hooks'))) assert.ok(fs.existsSync(path.join(dir, 'hooks', 'goat', f)), f);
  for (const f of fs.readdirSync(path.join(REPO, 'bin'))) assert.ok(fs.existsSync(path.join(dir, 'goat', 'bin', f)), f);
  for (const sk of REPO_SKILLS) assert.ok(fs.existsSync(path.join(dir, 'skills', sk, 'SKILL.md')), sk);

  const md = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.equal(md.split('<!-- goat:start -->').length - 1, 1);
  assert.equal(md.split('<!-- goat:end -->').length - 1, 1);

  const s = readJson(path.join(dir, 'settings.json'));
  assert.equal(countHook(s, 'Stop', 'hooks/goat/check.sh'), 1);
  assert.equal(countHook(s, 'SubagentStop', 'hooks/goat/log-subagent.js'), 1);
  assert.equal(countHook(s, 'PreToolUse', 'hooks/goat/agent-guard.js'), 1);
  assert.equal(countHook(s, 'PostToolUse', 'hooks/goat/agent-served.js'), 1);
  assert.equal(s.hooks.PreToolUse[0].matcher, 'Agent|Task');
  assert.equal(s.model, 'sonnet');
  assert.deepEqual(s.env, { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1', CLAUDE_CODE_FORK_SUBAGENT: '0' });

  const man = readJson(path.join(dir, '.goat-install.json'));
  assert.deepEqual(man.agents, REPO_AGENTS);
  assert.deepEqual(man.skills, REPO_SKILLS);

  const before = snapshot(dir);
  const r2 = goat(dir, 'install');
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /already up to date/);
  assert.deepEqual(snapshot(dir), before);

  // Uninstall from a fresh install leaves only the backups behind.
  const r3 = goat(dir, 'uninstall');
  assert.equal(r3.code, 0, r3.out);
  assert.deepEqual(fs.readdirSync(dir).filter(n => !n.startsWith('backup-goat-')), []);
});

test('existing settings.json and CLAUDE.md are kept and restored exactly', () => {
  for (const mdText of ['# My rules\n\nBe brief.\n', '# My rules\nno trailing newline']) {
    const dir = tmp();
    const settings = {
      model: 'opus',
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }] },
    };
    const settingsText = JSON.stringify(settings, null, 2) + '\n';
    fs.writeFileSync(path.join(dir, 'settings.json'), settingsText);
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), mdText);

    const r = goat(dir, 'install');
    assert.equal(r.code, 0, r.out);
    const s = readJson(path.join(dir, 'settings.json'));
    assert.equal(s.model, 'opus', 'an existing model must be kept');
    assert.match(r.out, /kept yours/);
    assert.equal(countHook(s, 'PreToolUse', 'echo mine'), 1);
    assert.equal(countHook(s, 'PreToolUse', 'agent-guard.js'), 1);
    assert.equal(countHook(s, 'Stop', 'hooks/goat/check.sh'), 1);
    assert.equal(countHook(s, 'SubagentStop', 'hooks/goat/log-subagent.js'), 1);
    const md = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
    assert.ok(md.startsWith(mdText));
    assert.ok(md.includes('<!-- goat:start -->'));

    const r2 = goat(dir, 'uninstall');
    assert.equal(r2.code, 0, r2.out);
    assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), settingsText);
    assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), mdText);
  }
});

test('conflicting agent not in the manifest aborts with nothing changed', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'agents'));
  fs.writeFileSync(path.join(dir, 'agents', 'planner.md'), 'my own planner\n');
  const before = snapshot(dir);
  const r = goat(dir, 'install');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /already exists/);
  assert.deepEqual(snapshot(dir), before);
});

test('migration from v1: the six v1 agents are backed up and removed, v2 installed', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'agents'));
  for (const a of V1_AGENTS) fs.writeFileSync(path.join(dir, 'agents', `${a}.md`), `old ${a}\n`);
  fs.writeFileSync(path.join(dir, '.goat-install.json'), JSON.stringify({
    created: { agentsDir: false, hooksDir: true, claudeMd: true, settings: true },
    claudeMdSeparator: '',
    agents: V1_AGENTS,
  }, null, 2) + '\n');

  const r = goat(dir, 'install');
  assert.equal(r.code, 0, r.out);
  for (const a of V1_AGENTS) {
    assert.match(r.out, new RegExp(`removed old agent ${a}`));
    assert.ok(!fs.existsSync(path.join(dir, 'agents', `${a}.md`)));
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'agents')).sort(), REPO_AGENTS.map(a => `${a}.md`).sort());
  const backups = backupDirs(dir).filter(b => fs.existsSync(path.join(dir, b, 'agents', 'triage.md')));
  assert.equal(backups.length, 1, 'triage.md backup not found');
  assert.equal(fs.readFileSync(path.join(dir, backups[0], 'agents', 'triage.md'), 'utf8'), 'old triage\n');

  const m = readJson(path.join(dir, '.goat-install.json'));
  assert.deepEqual(m.agents, REPO_AGENTS);
  assert.equal(m.version, 2);

  const before = snapshot(dir);
  const r2 = goat(dir, 'install');
  assert.match(r2.out, /already up to date/);
  assert.deepEqual(snapshot(dir), before);
});

test('dry run writes nothing, for install and for uninstall', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# mine\n');
  const before = snapshot(dir);
  const r = goat(dir, 'install', '--dry-run');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Would install/);
  assert.match(r.out, /agent implementer/);
  assert.deepEqual(snapshot(dir), before);

  assert.equal(goat(dir, 'install').code, 0);
  const installed = snapshot(dir);
  const u = goat(dir, 'uninstall', '--dry-run');
  assert.equal(u.code, 0, u.out);
  assert.match(u.out, /Would remove/);
  assert.deepEqual(snapshot(dir), installed);
});

test('env keys and model you set are kept on install and on uninstall', () => {
  const dir = tmp();
  const settings = { model: 'opus', env: { CLAUDE_CODE_FORK_SUBAGENT: '1', MY_VAR: 'x' } };
  const text = JSON.stringify(settings, null, 2) + '\n';
  fs.writeFileSync(path.join(dir, 'settings.json'), text);
  const r = goat(dir, 'install');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /CLAUDE_CODE_FORK_SUBAGENT is "1"/);
  const s = readJson(path.join(dir, 'settings.json'));
  assert.equal(s.env.CLAUDE_CODE_FORK_SUBAGENT, '1');
  assert.equal(s.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, '1');
  assert.equal(s.env.MY_VAR, 'x');
  assert.equal(goat(dir, 'uninstall').code, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), text);
});

test('a model override in settings env is warned about', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } }));
  const r = goat(dir, 'install');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /CLAUDE_CODE_SUBAGENT_MODEL is set/);
});

test('an edited skill is kept by uninstall unless --force', () => {
  const dir = tmp();
  assert.equal(goat(dir, 'install').code, 0);
  const f = path.join(dir, 'skills', 'goat-handoff', 'SKILL.md');
  fs.appendFileSync(f, '\nmy note\n');
  const r = goat(dir, 'uninstall');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Keeping skills\/goat-handoff/);
  assert.ok(fs.existsSync(f));
});

test('uninstall removes a manifest agent whose repo file is gone', () => {
  const dir = tmp();
  assert.equal(goat(dir, 'install').code, 0);
  const mPath = path.join(dir, '.goat-install.json');
  const m = readJson(mPath);
  m.agents.push('escalate');
  fs.writeFileSync(mPath, JSON.stringify(m, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'agents', 'escalate.md'), 'edited by hand, still removed\n');

  const r = goat(dir, 'uninstall');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /removed old agent escalate/);
  assert.ok(!fs.existsSync(path.join(dir, 'agents', 'escalate.md')));
  for (const a of REPO_AGENTS) assert.ok(!fs.existsSync(path.join(dir, 'agents', `${a}.md`)));
  assert.ok(backupDirs(dir).some(b => fs.existsSync(path.join(dir, b, 'agents', 'escalate.md'))));
});

test('manifest agent names with path parts are never deleted', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'outside.md'), 'keep me\n');
  fs.mkdirSync(path.join(dir, 'agents'));
  fs.writeFileSync(path.join(dir, '.goat-install.json'), JSON.stringify({
    created: {}, claudeMdSeparator: '', agents: ['../outside'],
  }) + '\n');

  assert.equal(goat(dir, 'install').code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'outside.md')));
  const m = readJson(path.join(dir, '.goat-install.json'));
  m.agents.push('../outside');
  fs.writeFileSync(path.join(dir, '.goat-install.json'), JSON.stringify(m) + '\n');
  assert.equal(goat(dir, 'uninstall').code, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'outside.md'), 'utf8'), 'keep me\n');
});
