// GOAT agent-scoped PreToolUse hook for Write/Edit/NotebookEdit. Used in the
// frontmatter of agents that must not touch the code (reviewers, test-runner,
// researchers, synthesizer, planner): they may only write under .goat/work/ (v3; was .claude/work/).
'use strict';
const path = require('path');
const lib = require('./goat-lib');

(async () => {
  let j;
  try { j = JSON.parse(await lib.readStdin()); } catch (e) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'GOAT: could not read hook input' } }));
    process.exit(0);
  }
  const ti = j.tool_input || {};
  const target = ti.file_path || ti.notebook_path || ti.path;
  if (!target) process.exit(0);
  const root = lib.projectRoot(j.cwd);
  const abs = path.resolve(j.cwd || root, target);
  const work = lib.workDir(root) + path.sep;
  if (abs.startsWith(work)) process.exit(0);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `GOAT: ${j.agent_type || 'this agent'} is read-only for code. Write your report under ${work} instead of ${abs}.`,
    },
  }));
  process.exit(0);
})();
