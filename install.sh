#!/usr/bin/env bash
# Install GOAT slim into $CLAUDE_CONFIG_DIR or ~/.claude (or one repo with --project <repo>). Usage: ./install.sh [--force] [--dry-run] [--project <repo> [--test-command "<cmd>"]]
set -euo pipefail
command -v node >/dev/null 2>&1 || { echo "node is required (it merges settings.json and runs the hooks)." >&2; exit 1; }
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scripts/goat.js" install "$@"
