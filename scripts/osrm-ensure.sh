#!/usr/bin/env bash
# Ensure OSRM is running on http://127.0.0.1:5000 (reuse stopped container when possible).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONTAINER="osrm-nigeria"
IMAGE="ghcr.io/project-osrm/osrm-backend:v26.6.5-debian"
HEALTH_URL="http://127.0.0.1:5000/route/v1/driving/3.35,6.45;3.40,6.50?overview=false"

export MSYS_NO_PATHCONV=1

osrm_ready() {
  curl -sf "$HEALTH_URL" >/dev/null 2>&1
}

cd "$ROOT"

if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  current_image="$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")"
  status="$(docker inspect -f '{{.State.Status}}' "$CONTAINER")"
  if [ "$current_image" != "$IMAGE" ]; then
    echo "[Korridor] Recreating OSRM container with pinned image ${IMAGE}..."
    docker rm -f "$CONTAINER" >/dev/null
    docker compose up -d osrm
  elif [ "$status" = "running" ] && osrm_ready; then
    echo "[Korridor] OSRM already running on http://127.0.0.1:5000"
    exit 0
  elif [ "$status" != "running" ]; then
    echo "[Korridor] Starting existing OSRM container (graph load may take ~1 min)..."
    docker start "$CONTAINER" >/dev/null
  else
    echo "[Korridor] OSRM container running but not ready yet — waiting..."
  fi
else
  echo "[Korridor] Creating OSRM container via docker compose..."
  docker compose up -d osrm
fi

echo "[Korridor] Waiting for OSRM on http://127.0.0.1:5000 ..."
for _ in $(seq 1 360); do
  if osrm_ready; then
    curl -sf "$HEALTH_URL" >/dev/null 2>&1 || true
    echo "[Korridor] OSRM ready on http://127.0.0.1:5000"
    echo "         Logs: docker logs -f ${CONTAINER}"
    echo "         Stop: docker stop ${CONTAINER}"
    exit 0
  fi
  sleep 2
done

echo "[Korridor] OSRM not responding yet. Check: docker logs -f ${CONTAINER}"
exit 1
