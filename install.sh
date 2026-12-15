#!/usr/bin/env bash
# Install /wolf into $CLAUDE_CONFIG_DIR or ~/.claude. Usage: ./install.sh [--dry-run] [--remove-goat] [--set-model sonnet]
set -euo pipefail
command -v node >/dev/null 2>&1 || { echo "node is required." >&2; exit 1; }
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scripts/wolf.js" install "$@"
