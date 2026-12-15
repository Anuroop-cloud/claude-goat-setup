// The plugin manifests: valid, names agree, source resolves, nothing machine-specific.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '..');
const json = p => JSON.parse(fs.readFileSync(path.join(REPO, p), 'utf8'));

test('plugin.json and marketplace.json agree and point at the repo root', () => {
  const p = json('.claude-plugin/plugin.json');
  const m = json('.claude-plugin/marketplace.json');
  assert.equal(p.name, 'wolf');
  assert.ok(m.owner && m.owner.name);
  assert.equal(m.plugins.length, 1);
  assert.equal(m.plugins[0].name, p.name, 'entry name must equal manifest name');
  assert.equal(m.plugins[0].version, p.version);
  assert.ok(fs.existsSync(path.join(REPO, m.plugins[0].source, 'skills', 'wolf', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(REPO, 'agents', 'wolf-scout.md')));
});

test('no shipped file hardcodes a user path', () => {
  const files = ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'skills/wolf/SKILL.md', 'skills/wolf/bin/wolf-run.js', 'skills/wolf/bin/wolf-review-pack.js',
    ...fs.readdirSync(path.join(REPO, 'agents')).map(f => `agents/${f}`)];
  for (const f of files) assert.ok(!/C:\\Users|\/Users\/|\/home\/\w+/i.test(fs.readFileSync(path.join(REPO, f), 'utf8')), `${f} has a machine-specific path`);
});
