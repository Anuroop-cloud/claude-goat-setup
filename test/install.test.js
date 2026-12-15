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

test('repo ships the three slim agents and one skill', () => {
  assert.deepEqual(REPO_AGENTS, ['explore', 'reviewer', 'test-runner']);
  assert.deepEqual(REPO_SKILLS, ['goat-handoff']);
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
  assert.equal(countHook(s, 'PreToolUse', 'hooks/goat/test-wrap.js'), 1);
  assert.equal(countHook(s, 'SessionStart', 'hooks/goat/session-start.js'), 1);
  assert.equal(s.hooks.PreToolUse[0].matcher, 'Agent|Task');
  assert.equal(s.hooks.PreToolUse[1].matcher, 'Bash');
  assert.equal(s.model, undefined, 'slim sets no main model');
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
  fs.writeFileSync(path.join(dir, 'agents', 'reviewer.md'), 'my own reviewer\n');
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
  assert.match(r.out, /agent reviewer/);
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

// ---- v3 -> slim migration ------------------------------------------------
const V3_AGENTS = ['debugger', 'doc-writer', 'explore', 'implementer', 'planner', 'researcher', 'researcher-quick',
  'reviewer', 'security-reviewer', 'synthesizer', 'test-runner'];
test('upgrade over v3 removes old agents, skills, scripts, stale hook entries and the router model', () => {
  const dir = tmp();
  const hooksDir = fwd(path.join(dir, 'hooks', 'goat'));
  const old = ['main-edit-gate.js', 'review-gate.js', 'work-only.js'];
  const oldCmds = old.map(f => `node "${hooksDir}/${f}"`);
  fs.mkdirSync(path.join(dir, 'agents'));
  for (const a of V3_AGENTS) fs.writeFileSync(path.join(dir, 'agents', `${a}.md`), `v3 ${a}\n`);
  fs.mkdirSync(path.join(dir, 'skills', 'goat-research'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', 'goat-research', 'SKILL.md'), 'v3\n');
  fs.mkdirSync(path.join(dir, 'hooks', 'goat'), { recursive: true });
  for (const f of old) fs.writeFileSync(path.join(dir, 'hooks', 'goat', f), '// v3\n');
  fs.mkdirSync(path.join(dir, 'goat', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'goat', 'bin', 'goat-task.js'), '// v3\n');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    model: 'sonnet',
    hooks: {
      PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: oldCmds[0] }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }],
      Stop: [{ hooks: [{ type: 'command', command: oldCmds[1] }] }],
    },
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, '.goat-install.json'), JSON.stringify({
    version: 2, created: { agentsDir: true, hooksDir: true, claudeMd: true, settings: true }, claudeMdSeparator: '',
    agents: V3_AGENTS, skills: ['goat-handoff', 'goat-research'],
    files: [...old.map(f => `hooks/goat/${f}`), 'goat/bin/goat-task.js'], hookCommands: oldCmds, env: {}, model: 'sonnet',
  }, null, 2) + '\n');

  const r = goat(dir, 'install');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'agents')).sort(), REPO_AGENTS.map(a => `${a}.md`).sort());
  assert.ok(!fs.existsSync(path.join(dir, 'skills', 'goat-research')));
  for (const f of old) assert.ok(!fs.existsSync(path.join(dir, 'hooks', 'goat', f)), f);
  assert.ok(!fs.existsSync(path.join(dir, 'goat', 'bin', 'goat-task.js')));
  const s = readJson(path.join(dir, 'settings.json'));
  assert.equal(s.model, undefined, 'the v3 router model is removed');
  const all = JSON.stringify(s.hooks);
  for (const c of old) assert.ok(!all.includes(c), `stale hook ${c} left in settings.json`);
  assert.equal(countHook(s, 'PreToolUse', 'echo mine'), 1, 'your own hooks stay');
  assert.equal(countHook(s, 'Stop', 'hooks/goat/check.sh'), 1);
  assert.match(r.out, /removed old hook/);
  const m = readJson(path.join(dir, '.goat-install.json'));
  assert.equal(m.goatVersion, 'slim');
  assert.equal(m.mode, 'user');
});

test('a router model you changed after v3 is kept', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: 'opus' }) + '\n');
  fs.writeFileSync(path.join(dir, '.goat-install.json'), JSON.stringify({ version: 2, created: {}, agents: [], model: 'sonnet' }) + '\n');
  assert.equal(goat(dir, 'install').code, 0);
  assert.equal(readJson(path.join(dir, 'settings.json')).model, 'opus');
});

// ---- project install: <repo>/.claude only, never ~/.claude -----------------
function goatP(config, ...args) {
  const r = spawnSync(process.execPath, [GOAT, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: config }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}
function fakeRepo() {
  const d = tmp();
  fs.mkdirSync(path.join(d, '.git', 'info'), { recursive: true });
  return d;
}
const lib = require(path.join(REPO, 'hooks', 'goat-lib.js'));
const TC = 'python -m pytest -q';

test('project install writes only <repo>/.claude, leaves the user config alone and hides itself from git', () => {
  const config = tmp();
  fs.writeFileSync(path.join(config, 'settings.json'), '{"model":"haiku"}\n');
  fs.mkdirSync(path.join(config, 'agents'));
  fs.writeFileSync(path.join(config, 'agents', 'planner.md'), 'his v2 planner\n');
  const before = snapshot(config);
  const repo = fakeRepo();
  const r = goatP(config, 'install', '--project', repo, '--test-command', TC);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(snapshot(config), before, 'the user config dir must not change');
  const c = path.join(repo, '.claude');
  assert.deepEqual(fs.readdirSync(path.join(c, 'agents')).sort(), REPO_AGENTS.map(a => `${a}.md`).sort());
  assert.equal(fs.readFileSync(path.join(c, 'test-command'), 'utf8'), TC + '\n');
  const s = readJson(path.join(c, 'settings.json'));
  for (const g of Object.values(s.hooks).flat()) for (const h of g.hooks) {
    assert.match(h.command, /^(node|bash) "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/goat\/[a-z-]+\.(js|sh)"$/, h.command);
  }
  // Nothing installed names the repo's own path, so any folder gives the same files.
  for (const [rel] of Object.entries(lib.fileHashes(c))) {
    const t = fs.readFileSync(path.join(c, rel), 'utf8');
    assert.ok(!t.includes(fwd(repo)) && !t.includes(repo), `${rel} contains the repo path`);
    assert.ok(!t.includes('{{GOAT_'), `${rel} has an unrendered placeholder`);
  }
  assert.match(fs.readFileSync(path.join(c, 'agents', 'test-runner.md'), 'utf8'), /node "\$\(git rev-parse --show-toplevel\)\/\.claude\/goat\/bin\/goat-run\.js"/);
  const ex = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n');
  for (const x of ['.claude/', '.goat/', 'HANDOFF.md']) assert.ok(ex.includes(x), x);
  const m = readJson(path.join(c, '.goat-install.json'));
  assert.equal(m.goatVersion, 'slim');
  assert.equal(m.mode, 'project');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
  if (head.status === 0) assert.match(m.goatCommit, new RegExp(`^${head.stdout.trim()}(-dirty)?$`));
  const again = goatP(config, 'install', '--project', repo, '--test-command', TC);
  assert.match(again.out, /already up to date/);
  assert.equal(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('.goat/').length, 2, 'exclude lines added once');
});

test('two repos in different folders get byte-identical installs and the manifest predicts them', () => {
  const config = tmp();
  const a = fakeRepo();
  const b = path.join(fakeRepo(), 'deeper folder');
  fs.mkdirSync(path.join(b, '.git'), { recursive: true });
  assert.equal(goatP(config, 'install', '--project', a, '--test-command', TC).code, 0);
  assert.equal(goatP(config, 'install', '--project', b, '--test-command', TC).code, 0);
  const ha = lib.fileHashes(path.join(a, '.claude'));
  assert.deepEqual(lib.fileHashes(path.join(b, '.claude')), ha);
  const man = goatP(config, 'manifest', '--test-command', TC);
  assert.equal(man.code, 0, man.out);
  const exp = JSON.parse(man.stdout);
  assert.deepEqual(exp.files, ha);
  assert.equal(exp.fingerprint, lib.fingerprint(ha));
  assert.equal(exp.goatVersion, 'slim');
  const v = goatP(config, 'verify', '--project', a, '--test-command', TC);
  assert.equal(v.code, 0, v.out);
  const vj = JSON.parse(v.stdout);
  assert.equal(vj.ok, true);
  assert.equal(vj.installedFingerprint, exp.fingerprint);
  // Without the same test command the files differ, so verify must fail.
  assert.equal(goatP(config, 'verify', '--project', a).code, 1);
});

test('verify catches a leftover old agent, an edited hook and a wrong goat commit', () => {
  const config = tmp();
  const repo = fakeRepo();
  assert.equal(goatP(config, 'install', '--project', repo).code, 0);
  const c = path.join(repo, '.claude');
  fs.writeFileSync(path.join(c, 'agents', 'planner.md'), '---\nname: planner\nmodel: opus\n---\n');
  fs.appendFileSync(path.join(c, 'hooks', 'goat', 'agent-guard.js'), '\n// edited\n');
  const mp = path.join(c, '.goat-install.json');
  const m = readJson(mp); m.goatCommit = '1f2293a'; fs.writeFileSync(mp, JSON.stringify(m));
  const v = goatP(config, 'verify', '--project', repo);
  assert.equal(v.code, 1, v.out);
  const vj = JSON.parse(v.stdout);
  assert.equal(vj.ok, false);
  assert.ok(vj.problems.some(p => /^extra .*agents\/planner\.md$/.test(p)), vj.problems.join('\n'));
  assert.ok(vj.problems.some(p => /^different: \.claude\/hooks\/goat\/agent-guard\.js$/.test(p)), vj.problems.join('\n'));
  assert.ok(vj.problems.some(p => /goat commit 1f2293a/.test(p)), vj.problems.join('\n'));
});

test('project uninstall removes what it installed and keeps the user config untouched', () => {
  const config = tmp();
  fs.writeFileSync(path.join(config, 'settings.json'), '{}\n');
  const before = snapshot(config);
  const repo = fakeRepo();
  assert.equal(goatP(config, 'install', '--project', repo, '--test-command', TC).code, 0);
  const u = goatP(config, 'uninstall', '--project', repo);
  assert.equal(u.code, 0, u.out);
  const left = fs.readdirSync(path.join(repo, '.claude')).filter(n => !n.startsWith('backup-goat-'));
  assert.deepEqual(left, [], `left behind: ${left.join(', ')}`);
  assert.deepEqual(snapshot(config), before);
});

