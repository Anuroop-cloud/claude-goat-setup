// The installer, run against temp config dirs only (CLAUDE_CONFIG_DIR).
'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'wolf.js');
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wolf-inst-')); dirs.push(d); return d; };
const run = (dir, ...a) => spawnSync(process.execPath, [SCRIPT, ...a], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: dir } });
const tree = dir => {
  const out = {};
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(dir); return out;
};

test('install adds only the wolf skill and agents, is idempotent, verify passes, uninstall restores', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), 'mine\n');
  fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/x' }] }] } }));
  const before = tree(d);
  const dry = run(d, 'install', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(tree(d), before, 'dry run writes nothing');
  const r = run(d, 'install');
  assert.equal(r.status, 0, r.stderr);
  const after1 = tree(d);
  const added = Object.keys(after1).filter(f => !(f in before)).map(f => f.split(path.sep).join('/')).sort();
  assert.deepEqual(added, ['.wolf-install.json', 'agents/wolf-fixer.md', 'agents/wolf-reviewer.md', 'agents/wolf-scout.md', 'agents/wolf-tests.md',
    'skills/wolf/SKILL.md', 'skills/wolf/bin/wolf-review-pack.js', 'skills/wolf/bin/wolf-run.js']);
  assert.equal(after1['CLAUDE.md'], 'mine\n');
  assert.equal(after1['settings.json'], before['settings.json'], 'settings.json untouched');
  assert.match(run(d, 'install').stdout, /already up to date/);
  assert.equal(run(d, 'verify').status, 0);
  fs.appendFileSync(path.join(d, 'skills', 'wolf', 'SKILL.md'), 'x');
  assert.equal(run(d, 'verify').status, 1);
  assert.equal(run(d, 'uninstall').status, 0);
  const left = Object.keys(tree(d)).filter(f => !f.startsWith('backup-wolf-'));
  assert.deepEqual(left.sort(), ['CLAUDE.md', 'settings.json']);
});

test('--remove-goat removes GOAT hooks, block, agents and files but keeps other hooks; --set-model sets the default', () => {
  const d = tmp();
  const w = (rel, c) => { const p = path.join(d, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
  w('agents/planner.md', 'old'); w('agents/mine.md', 'keep'); w('skills/goat-handoff/SKILL.md', 'old');
  w('hooks/goat/check.sh', 'old'); w('goat/bin/goat-task.js', 'old');
  w('CLAUDE.md', 'before\n<!-- goat:start -->\nrouter\n<!-- goat:end -->\n');
  const cmd = 'node "C:/x/.claude/hooks/goat/agent-guard.js"';
  w('settings.json', JSON.stringify({ model: 'haiku', env: { CLAUDE_CODE_FORK_SUBAGENT: '0', KEEP: '1' }, hooks: {
    PreToolUse: [{ matcher: 'Agent', hooks: [{ type: 'command', command: cmd }] }, { matcher: '*', hooks: [{ type: 'http', url: 'http://127.0.0.1:4317/hook' }] }] } }));
  w('.goat-install.json', JSON.stringify({ created: {}, agents: ['planner'], skills: ['goat-handoff'], files: ['hooks/goat/check.sh', 'goat/bin/goat-task.js'], hookCommands: [cmd], env: { CLAUDE_CODE_FORK_SUBAGENT: '0' } }));
  const r = run(d, 'install', '--remove-goat', '--set-model', 'sonnet');
  assert.equal(r.status, 0, r.stderr);
  const t = tree(d);
  assert.ok(!t[path.join('agents', 'planner.md')]);
  assert.equal(t[path.join('agents', 'mine.md')], 'keep');
  assert.ok(!(path.join('skills', 'goat-handoff', 'SKILL.md') in t));
  assert.ok(!(path.join('hooks', 'goat', 'check.sh') in t));
  assert.ok(!('.goat-install.json' in t));
  assert.equal(t['CLAUDE.md'], 'before\n');
  const s = JSON.parse(t['settings.json']);
  assert.equal(s.model, 'sonnet');
  assert.deepEqual(s.env, { KEEP: '1' });
  assert.equal(s.hooks.PreToolUse.length, 1);
  assert.equal(s.hooks.PreToolUse[0].hooks[0].url, 'http://127.0.0.1:4317/hook');
  const bk = Object.keys(t).filter(f => f.startsWith('backup-wolf-'));
  assert.ok(bk.some(f => f.endsWith('check.sh')) && bk.some(f => f.endsWith('settings.json')) && bk.some(f => f.endsWith('CLAUDE.md')), 'everything removed was backed up first');
});

test('a file of yours with a shipped name stops the install, unchanged, unless --force; --backup-all copies your config', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'agents'));
  fs.writeFileSync(path.join(d, 'agents', 'wolf-tests.md'), 'my own agent\n');
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), 'mine\n');
  const r = run(d, 'install', '--backup-all');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /agents\/wolf-tests\.md/);
  assert.match(r.stderr, /Nothing was changed/);
  assert.equal(fs.readFileSync(path.join(d, 'agents', 'wolf-tests.md'), 'utf8'), 'my own agent\n');
  assert.ok(!fs.existsSync(path.join(d, 'skills')));
  const f = run(d, 'install', '--force', '--backup-all');
  assert.equal(f.status, 0, f.stderr);
  assert.match(f.stdout, /REPLACED YOUR FILE/);
  const bk = fs.readdirSync(d).find(n => n.startsWith('backup-wolf-'));
  assert.equal(fs.readFileSync(path.join(d, bk, 'agents', 'wolf-tests.md'), 'utf8'), 'my own agent\n');
  assert.equal(fs.readFileSync(path.join(d, bk, 'CLAUDE.md'), 'utf8'), 'mine\n');
});
