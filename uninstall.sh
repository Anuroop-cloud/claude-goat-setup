#!/usr/bin/env bash
# Remove /wolf from $CLAUDE_CONFIG_DIR or ~/.claude. Usage: ./uninstall.sh [--dry-run]
set -euo pipefail
command -v node >/dev/null 2>&1 || { echo "node is required." >&2; exit 1; }
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scripts/wolf.js" uninstall "$@"
