#!/usr/bin/env bash
# OSRM customize for Git Bash on Windows.
# MSYS_NO_PATHCONV stops Git Bash from rewriting /data paths incorrectly.
set -euo pipefail

DATA_DIR="$(cd "$(dirname "$0")/../data" && pwd -W)"
NAME="nigeria-260612"

export MSYS_NO_PATHCONV=1

echo "Customizing OSRM dataset in ${DATA_DIR} ..."
docker run -t \
  -v "${DATA_DIR}:/data" \
  ghcr.io/project-osrm/osrm-backend:v26.6.5-debian \
  osrm-customize "/data/${NAME}"

echo "Done. Start the server with: ./scripts/osrm-serve.sh"
