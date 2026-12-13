#!/usr/bin/env bash
# Install the GOAT orchestrator into $CLAUDE_CONFIG_DIR or ~/.claude. Usage: ./install.sh [--force] [--dry-run]
set -euo pipefail
command -v node >/dev/null 2>&1 || { echo "node is required (it merges settings.json and runs the hooks)." >&2; exit 1; }
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scripts/goat.js" install "$@"
