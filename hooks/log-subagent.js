// GOAT SubagentStop hook: append one JSON line per finished subagent to
// <claude config dir>/routing-log.jsonl ($CLAUDE_CONFIG_DIR, else ~/.claude).
const fs = require('fs'), os = require('os'), path = require('path');
const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
let s = '';
process.stdin.on('data', d => s += d).on('end', () => {
  try {
    const j = JSON.parse(s);
    const line = {
      time: new Date().toISOString(),
      cwd: j.cwd || null,
      agent_type: j.agent_type || null,
      effort: (j.effort && j.effort.level) || j.effort || null,
      model: j.model || null,
    };
    fs.appendFileSync(path.join(dir, 'routing-log.jsonl'), JSON.stringify(line) + '\n');
  } catch (e) {
    process.stderr.write('goat routing log: ' + e.message + '\n');
  }
  process.exit(0);
});
