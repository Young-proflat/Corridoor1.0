#!/usr/bin/env bash
# Start / ensure the OSRM routing server (http://127.0.0.1:5000).
set -euo pipefail
"$(cd "$(dirname "$0")" && pwd)/osrm-ensure.sh"
