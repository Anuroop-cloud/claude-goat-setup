#!/usr/bin/env node
// GOAT usage report. Reads Claude Code session transcripts and the GOAT routing
// log and answers two questions:
//   1. Which model actually served each subagent? (catches silent fallback to
//      the parent model, reported upstream as anthropics/claude-code#43869)
//   2. How many tokens went to each model, and what share went to Opus?
//
//   goat-usage [--since 24h|7d|2026-12-01] [--project <substring>] [--session <id>]
//              [--prices prices.json] [--json] [--dir <claude config dir>] [--log <routing-log.jsonl>]
//
// Transcripts: <dir>/projects/<project>/<session>.jsonl (main conversation) and
// <dir>/projects/<project>/<session>/subagents/agent-<id>.jsonl (subagents).
// Usage is counted once per API message id: Claude Code writes one line per
// content block and repeats the same usage object on each.
// No prices are built in, because they change. Pass --prices with
// {"<model id or alias substring>": {"input": usd_per_mtok, "output": ..., "cache_write": ..., "cache_read": ...}}
// to get a cost column.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const DIR = opt('--dir') || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const AS_JSON = args.includes('--json');
// A project install logs to <project>/.goat/routing-log.jsonl: pass it with --log.
const LOG = opt('--log') || path.join(DIR, 'routing-log.jsonl');

function parseSince(s) {
  if (!s) return 0;
  const m = /^(\d+)([hd])$/.exec(s);
  if (m) return Date.now() - Number(m[1]) * (m[2] === 'h' ? 3600e3 : 86400e3);
  const t = Date.parse(s);
  if (Number.isNaN(t)) { console.error(`bad --since: ${s}`); process.exit(2); }
  return t;
}
const SINCE = parseSince(opt('--since'));
const PROJECT = opt('--project');
const SESSION = opt('--session');
const PRICES = opt('--prices') ? JSON.parse(fs.readFileSync(opt('--prices'), 'utf8')) : null;

function listTranscripts() {
  const root = path.join(DIR, 'projects');
  const out = [];
  let projects = [];
  try { projects = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()); } catch (e) { return out; }
  for (const p of projects) {
    if (PROJECT && !p.name.includes(PROJECT)) continue;
    const pdir = path.join(root, p.name);
    for (const e of fs.readdirSync(pdir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.jsonl')) {
        const session = e.name.slice(0, -6);
        if (SESSION && session !== SESSION) continue;
        out.push({ file: path.join(pdir, e.name), project: p.name, session, agentId: null });
      } else if (e.isDirectory()) {
        if (SESSION && e.name !== SESSION) continue;
        const sdir = path.join(pdir, e.name, 'subagents');
        let subs = [];
        try { subs = fs.readdirSync(sdir); } catch (err) { continue; }
        for (const f of subs) {
          const m = /^agent-(.+)\.jsonl$/.exec(f);
          if (m) out.push({ file: path.join(sdir, f), project: p.name, session: e.name, agentId: m[1] });
        }
      }
    }
  }
  return out;
}

const empty = () => ({ input: 0, output: 0, cache_write: 0, cache_read: 0, messages: 0 });
function add(acc, u) {
  acc.input += u.input_tokens || 0;
  acc.output += u.output_tokens || 0;
  acc.cache_write += u.cache_creation_input_tokens || 0;
  acc.cache_read += u.cache_read_input_tokens || 0;
  acc.messages += 1;
}
const total = a => a.input + a.output + a.cache_write + a.cache_read;

function readRoutingLog() {
  const byAgent = {};
  const byToolUse = {};
  for (const f of [LOG + '.1', LOG]) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch (err) { continue; }
      if (e.event === 'launch' && e.tool_use_id) byToolUse[e.tool_use_id] = e;
      if (e.event === 'served' && e.agent_id) byAgent[e.agent_id] = { ...(byAgent[e.agent_id] || {}), served: e };
      if ((e.event === 'stop' || (!e.event && e.agent_type)) && e.agent_id) byAgent[e.agent_id] = { ...(byAgent[e.agent_id] || {}), stop: e };
    }
  }
  for (const [id, v] of Object.entries(byAgent)) if (v.served && byToolUse[v.served.tool_use_id]) v.launch = byToolUse[v.served.tool_use_id];
  return byAgent;
}

function family(model) {
  const m = (model || '').toLowerCase();
  for (const f of ['opus', 'sonnet', 'haiku', 'fable']) if (m.includes(f)) return f;
  return m || 'unknown';
}

function price(model, a) {
  if (!PRICES) return null;
  const key = Object.keys(PRICES).find(k => model.toLowerCase().includes(k.toLowerCase()));
  if (!key) return null;
  const p = PRICES[key];
  return (a.input * (p.input || 0) + a.output * (p.output || 0) + a.cache_write * (p.cache_write || 0) + a.cache_read * (p.cache_read || 0)) / 1e6;
}

function main() {
  const routing = readRoutingLog();
  const byModel = {};
  const scopes = { main: empty(), subagents: empty() };
  const runs = [];
  for (const t of listTranscripts()) {
    let text;
    try { text = fs.readFileSync(t.file, 'utf8'); } catch (e) { continue; }
    const seen = new Set();
    const run = { project: t.project, session: t.session, agent_id: t.agentId, agent_type: null, models: {}, tokens: empty() };
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch (err) { continue; }
      if (!run.agent_type && e.agentType) run.agent_type = e.agentType;
      if (e.type !== 'assistant' || !e.message || !e.message.usage || !e.message.model) continue;
      if (e.message.model === '<synthetic>') continue;
      if (SINCE && e.timestamp && Date.parse(e.timestamp) < SINCE) continue;
      const key = e.message.id || e.requestId || e.uuid;
      if (key) { if (seen.has(key)) continue; seen.add(key); }
      const model = e.message.model;
      byModel[model] = byModel[model] || empty();
      add(byModel[model], e.message.usage);
      add(scopes[t.agentId ? 'subagents' : 'main'], e.message.usage);
      run.models[model] = (run.models[model] || 0) + 1;
      add(run.tokens, e.message.usage);
    }
    if (!t.agentId || run.tokens.messages === 0) continue;
    const r = routing[t.agentId] || {};
    run.agent_type = run.agent_type || (r.stop && r.stop.agent_type) || (r.served && r.served.subagent_type) || null;
    run.expected = (r.served && r.served.expected_model) || (r.launch && r.launch.expected_model) || null;
    run.effort = (r.launch && r.launch.effort) || (r.stop && r.stop.effort) || null;
    const served = Object.keys(run.models);
    run.served = served;
    run.mismatch = !!(run.expected && served.some(m => family(m) !== family(run.expected) && !(m === run.expected)));
    runs.push(run);
  }

  const grand = Object.values(byModel).reduce((s, a) => s + total(a), 0);
  const opus = Object.entries(byModel).filter(([m]) => family(m) === 'opus').reduce((s, [, a]) => s + total(a), 0);
  const result = {
    config_dir: DIR,
    since: SINCE ? new Date(SINCE).toISOString() : null,
    by_model: Object.fromEntries(Object.entries(byModel).map(([m, a]) => [m, { ...a, total: total(a), usd: price(m, a) }])),
    main: { ...scopes.main, total: total(scopes.main) },
    subagents: { ...scopes.subagents, total: total(scopes.subagents) },
    opus_share: grand ? opus / grand : 0,
    runs: runs.map(r => ({ agent_id: r.agent_id, agent_type: r.agent_type, expected: r.expected, served: r.served, effort: r.effort, tokens: total(r.tokens), mismatch: r.mismatch, session: r.session })),
    mismatches: runs.filter(r => r.mismatch).length,
  };
  if (AS_JSON) { console.log(JSON.stringify(result, null, 2)); return; }

  const fmt = n => n.toLocaleString('en-US');
  console.log(`GOAT usage from ${DIR}${result.since ? ' since ' + result.since : ''}`);
  console.log('\nTokens by model (input + output + cache write + cache read):');
  for (const [m, a] of Object.entries(result.by_model).sort((x, y) => y[1].total - x[1].total)) {
    console.log(`  ${m.padEnd(28)} ${fmt(a.total).padStart(14)}  in ${fmt(a.input)} / out ${fmt(a.output)} / cw ${fmt(a.cache_write)} / cr ${fmt(a.cache_read)}${a.usd != null ? `  ~$${a.usd.toFixed(2)}` : ''}`);
  }
  console.log(`\nMain conversation: ${fmt(result.main.total)} tokens   Subagents: ${fmt(result.subagents.total)} tokens`);
  console.log(`Opus share of all tokens: ${(result.opus_share * 100).toFixed(1)}%`);
  if (runs.length) {
    console.log('\nSubagent runs (expected model from the GOAT log, served model from the transcript):');
    for (const r of result.runs) {
      console.log(`  ${(r.agent_type || '?').padEnd(18)} expected ${(r.expected || '?').padEnd(8)} served ${r.served.join(',').padEnd(26)} ${fmt(r.tokens).padStart(10)} tok${r.mismatch ? '   <-- MISMATCH' : ''}`);
    }
  }
  console.log(result.mismatches ? `\n${result.mismatches} subagent run(s) did not run on the expected model.` : '\nNo model mismatches found.');
}

main();
