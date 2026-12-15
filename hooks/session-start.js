// GOAT SessionStart hook. Proves which GOAT config this session loaded: it
// hashes every file of the installed config and logs the fingerprint with the
// goat commit the installer recorded. It prints to stderr only, so nothing is
// added to Claude's context. The runbook compares the fingerprint with the one
// expected for the goat-slim commit and stops the run if they differ.
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./goat-lib');

(async () => {
  let j = {};
  try { j = JSON.parse(await lib.readStdin()); } catch (e) { /* still report */ }
  try {
    const root = lib.installRoot();
    const mode = lib.installMode();
    let manifest = {};
    try { manifest = JSON.parse(fs.readFileSync(path.join(root, '.goat-install.json'), 'utf8')); } catch (e) { /* none */ }
    // A user install shares its folder with everything else in ~/.claude, so
    // only a project install is fingerprinted as a whole.
    const hashes = mode === 'project' ? lib.fileHashes(root) : {};
    const fp = mode === 'project' ? lib.fingerprint(hashes) : null;
    lib.appendLog({
      event: 'session_start',
      session_id: j.session_id || null,
      source: j.source || null,
      model: j.model || null,
      cwd: j.cwd || null,
      mode,
      install_root: root,
      goat_version: manifest.goatVersion || null,
      goat_commit: manifest.goatCommit || null,
      fingerprint: fp,
      files: Object.keys(hashes).length,
    });
    process.stderr.write(`GOAT ${manifest.goatVersion || '?'} commit ${manifest.goatCommit || '?'} mode ${mode} fingerprint ${fp || 'n/a'} files ${Object.keys(hashes).length}\n`);
  } catch (e) {
    process.stderr.write('goat session-start error: ' + e.message + '\n');
  }
  process.exit(0);
})();
