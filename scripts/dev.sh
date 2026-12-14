#!/usr/bin/env bash
# Start OSRM (if needed) then the Vite dev server.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/osrm-ensure.sh"
cd "$ROOT"
echo "[Korridor] Starting dev server on http://localhost:3000 ..."
npm run dev
