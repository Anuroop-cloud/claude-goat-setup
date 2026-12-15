// Static checks on what the repo ships: the model choices are real settings in
// agent frontmatter, the skill is user-typed only, and nothing always-on exists.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
function fm(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, 'missing frontmatter');
  const out = {};
  for (const l of m[1].split('\n')) {
    const kv = /^([A-Za-z][\w-]*): (.*)$/.exec(l);
    assert.ok(kv, `unparseable frontmatter line: ${l}`);
    assert.ok(!/^[^'"].*(: | #)/.test(kv[2]), `unquoted ": " or " #" breaks YAML: ${l}`);
    out[kv[1]] = kv[2];
  }
  return out;
}
const AGENTS = {
  'wolf-scout': { model: 'haiku', write: false },
  'wolf-tests': { model: 'haiku', write: false },
  'wolf-reviewer': { model: 'opus', write: false },
  'wolf-fixer': { model: 'opus', write: true },
};

test('every agent exists, is named like its file, and has the model the design says', () => {
  const files = fs.readdirSync(path.join(REPO, 'agents')).sort();
  assert.deepEqual(files, Object.keys(AGENTS).map(a => `${a}.md`).sort());
  for (const [name, want] of Object.entries(AGENTS)) {
    const f = fm(read(`agents/${name}.md`));
    assert.equal(f.name, name);
    assert.equal(f.model, want.model, `${name} model`);
    assert.ok(f.description && f.description.length > 20);
    const tools = f.tools.split(',').map(t => t.trim());
    assert.equal(tools.includes('Edit') || tools.includes('Write'), want.write, `${name} write access`);
  }
});

test('the skill is typed by the user only and tells the builder to use every helper and the review', () => {
  const text = read('skills/wolf/SKILL.md');
  const f = fm(text);
  assert.equal(f.name, 'wolf');
  assert.equal(f['disable-model-invocation'], 'true');
  assert.equal(f.model, undefined, 'the skill must not pin the builder model');
  for (const a of Object.keys(AGENTS)) assert.ok(text.includes(a), `skill mentions ${a}`);
  assert.match(text, /Never run the test suite yourself/);
  assert.match(text, /Fixed rule, always, once/);
  assert.match(text, /however small/);
  assert.match(text, /\$\{CLAUDE_SKILL_DIR\}/);
  assert.match(text, /\$ARGUMENTS/);
  for (const w of ['## Goal', '## Status', '## Files', '## Changes', '## What failed and why', '## Test command', '## Next step']) assert.ok(text.includes(w), w);
  assert.ok(!/risk list|only if risky|only when risky/i.test(text), 'the review must not depend on a judgment');
});

test('nothing always-on ships: no hooks, no CLAUDE.md block, no settings entries', () => {
  for (const d of ['hooks', 'rules', 'settings']) assert.ok(!fs.existsSync(path.join(REPO, d)), `${d}/ must not exist`);
  for (const f of fs.readdirSync(path.join(REPO, 'agents'))) assert.ok(!/\bhooks:/.test(read(`agents/${f}`)));
  assert.ok(!/hooks:/.test(read('skills/wolf/SKILL.md').split('\n---\n')[0]));
});

test('shipped files contain no GOAT placeholders or absolute user paths', () => {
  for (const f of ['skills/wolf/SKILL.md', 'agents/wolf-tests.md', 'agents/wolf-reviewer.md', 'agents/wolf-scout.md', 'agents/wolf-fixer.md']) {
    const t = read(f);
    assert.ok(!/\{\{|C:\/Users|\.goat\b/.test(t), `${f} has a placeholder or a user path`);
  }
});
