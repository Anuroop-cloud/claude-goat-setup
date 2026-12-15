// Static checks on what the repo ships: agent and skill frontmatter uses only
// fields the Claude Code docs define, values are valid, placeholders are known,
// JSON parses, and the always-loaded routing block stays small.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const AGENT_FIELDS = new Set(['name', 'description', 'tools', 'disallowedTools', 'model', 'effort', 'skills', 'hooks',
  'memory', 'maxTurns', 'omitClaudeMd', 'permissionMode', 'background', 'isolation', 'color', 'mcpServers', 'initialPrompt']);
const SKILL_FIELDS = new Set(['name', 'description', 'argument-hint', 'disable-model-invocation', 'user-invocable',
  'allowed-tools', 'model', 'effort', 'context', 'agent', 'hooks', 'paths', 'when_to_use']);
const MODELS = new Set(['haiku', 'sonnet', 'opus', 'fable', 'inherit']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const TOOLS = new Set(['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch', 'NotebookEdit']);
const PLACEHOLDERS = new Set(['{{GOAT_HOOKS_DIR}}', '{{GOAT_BIN_DIR}}']);

function fm(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, 'missing frontmatter');
  const out = {};
  let key = null;
  for (const l of m[1].split('\n')) {
    const top = /^([A-Za-z][\w-]*):\s?(.*)$/.exec(l);
    if (top) { key = top[1]; out[key] = top[2]; continue; }
    const item = /^ {2}- (.+)$/.exec(l);
    if (item && key) out[key] = (Array.isArray(out[key]) ? out[key] : []).concat(item[1]);
  }
  return out;
}
// Claude Code parses frontmatter as YAML: an unquoted value containing ": " or
// " #" breaks the whole block (a real bug this check caught in goat-research).
function yamlSafeScalars(file, text) {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)[1];
  for (const l of block.split('\n')) {
    const m = /^([A-Za-z][\w-]*): (.+)$/.exec(l);
    if (!m || /^['"]/.test(m[2])) continue;
    assert.ok(!/: | #/.test(m[2]), `${file}: unquoted ${m[1]} contains ": " or " #", which is invalid YAML`);
  }
}
const agents = fs.readdirSync(path.join(REPO, 'agents')).filter(f => f.endsWith('.md'));
const skills = fs.readdirSync(path.join(REPO, 'skills'));

test('every agent has valid frontmatter', () => {
  const names = new Set();
  for (const f of agents) {
    const text = read(`agents/${f}`);
    yamlSafeScalars(f, text);
    const m = fm(text);
    for (const k of Object.keys(m)) assert.ok(AGENT_FIELDS.has(k), `${f}: unknown field ${k}`);
    assert.match(m.name, /^[A-Za-z][A-Za-z0-9-]*$/, `${f}: name`);
    assert.ok(!names.has(m.name), `${f}: duplicate name ${m.name}`);
    names.add(m.name);
    assert.ok(m.description && m.description.length > 20 && m.description.length < 400, `${f}: description`);
    assert.ok(MODELS.has(m.model) && m.model !== 'inherit', `${f}: every GOAT agent must pin a model, got ${m.model}`);
    assert.ok(EFFORTS.has(m.effort), `${f}: effort ${m.effort}`);
    for (const t of m.tools.split(',').map(s => s.trim())) assert.ok(TOOLS.has(t), `${f}: tool ${t}`);
    assert.ok(!/\bAgent\b/.test(m.tools), `${f}: GOAT agents do not spawn agents`);
    for (const s of [].concat(m.skills || [])) assert.ok(skills.includes(s), `${f}: skill ${s} not shipped`);
    if (m.omitClaudeMd !== undefined) assert.match(m.omitClaudeMd, /^(true|false)$/);
    for (const p of text.match(/\{\{[A-Z_]+\}\}/g) || []) assert.ok(PLACEHOLDERS.has(p), `${f}: unknown placeholder ${p}`);
    assert.ok(text.split('\n---\n')[1].trim().length > 100, `${f}: body is too short to be a real prompt`);
  }
  assert.ok(names.has('Explore'), 'Explore override must be named exactly "Explore"');
});

test('slim ships exactly Explore, test-runner and reviewer, and none of them can write files', () => {
  const byName = Object.fromEntries(agents.map(f => [fm(read(`agents/${f}`)).name, fm(read(`agents/${f}`))]));
  assert.deepEqual(Object.keys(byName).sort(), ['Explore', 'reviewer', 'test-runner']);
  assert.equal(byName.Explore.model, 'haiku');
  assert.equal(byName['test-runner'].model, 'haiku');
  assert.equal(byName.reviewer.model, 'opus');
  for (const [n, m] of Object.entries(byName)) assert.ok(!/\b(Write|Edit|NotebookEdit)\b/.test(m.tools), `${n} must not edit files`);
});

test('nothing shipped still refers to removed v2/v3 parts', () => {
  const gone = ['planner', 'implementer', 'debugger', 'doc-writer', 'synthesizer', 'security-reviewer', 'researcher',
    'goat-task', 'main-edit-gate', 'review-gate', 'work-only', 'goat-research', '.goat/work', '.claude/work'];
  const files = ['rules/routing.md', 'settings/hooks.json', 'settings/env.json', 'skills/goat-handoff/SKILL.md',
    ...agents.map(a => `agents/${a}`), ...fs.readdirSync(path.join(REPO, 'hooks')).map(f => `hooks/${f}`),
    ...fs.readdirSync(path.join(REPO, 'bin')).map(f => `bin/${f}`)];
  for (const f of files) {
    const t = read(f);
    for (const g of gone) assert.ok(!new RegExp(`(^|[^\\w-])${g.replace(/[.]/g, '\\.')}([^\\w-]|$)`, 'm').test(t), `${f} mentions ${g}`);
  }
});

test('every skill has valid frontmatter and a short description', () => {
  for (const s of skills) {
    const text = read(`skills/${s}/SKILL.md`);
    yamlSafeScalars(s, text);
    const m = fm(text);
    for (const k of Object.keys(m)) assert.ok(SKILL_FIELDS.has(k), `${s}: unknown field ${k}`);
    assert.equal(m.name, s);
    assert.ok(m.description.length + (m.when_to_use || '').length <= 1536, `${s}: description over 1536 chars`);
    for (const p of text.match(/\{\{[A-Z_]+\}\}/g) || []) assert.ok(PLACEHOLDERS.has(p), `${s}: unknown placeholder ${p}`);
  }
});

test('JSON files parse and hook template uses only known placeholders', () => {
  for (const f of ['settings/hooks.json', 'settings/env.json']) JSON.parse(read(f));
  const hooks = JSON.parse(read('settings/hooks.json')).hooks;
  for (const [event, groups] of Object.entries(hooks)) {
    assert.ok(['SessionStart', 'PreToolUse', 'PostToolUse', 'SubagentStop', 'Stop'].includes(event), event);
    for (const g of groups) for (const h of g.hooks) {
      assert.equal(h.type, 'command');
      for (const p of h.command.match(/\{\{[A-Z_]+\}\}/g) || []) assert.ok(PLACEHOLDERS.has(p), p);
      const file = /\}\}\/([\w.-]+)"/.exec(h.command)[1];
      assert.ok(fs.existsSync(path.join(REPO, 'hooks', file)), `hook file ${file} missing`);
    }
  }
});

test('the always-loaded routing block stays under 400 words', () => {
  const words = read('rules/routing.md').split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 400, `rules/routing.md is ${words} words; it is loaded on every main turn`);
});

test('agents named in the routing rules all exist', () => {
  const names = agents.map(f => fm(read(`agents/${f}`)).name);
  const rules = read('rules/routing.md');
  for (const n of names) assert.ok(rules.includes(n), `routing rules never mention ${n}`);
});
