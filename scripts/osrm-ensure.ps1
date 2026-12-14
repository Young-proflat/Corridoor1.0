# Ensure OSRM is running on http://127.0.0.1:5000.
# Reuses a stopped container (fast) instead of recreating it (slow ~1 min graph load).
$ErrorActionPreference = "Stop"
$Root = Join-Path $PSScriptRoot ".." | Resolve-Path
$Container = "osrm-nigeria"
$Image = "ghcr.io/project-osrm/osrm-backend:v26.6.5-debian"
$HealthUrl = "http://127.0.0.1:5000/route/v1/driving/3.35,6.45;3.40,6.50?overview=false"

function Test-OsrmReady {
  try {
    $r = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 15
    return ($r.code -eq "Ok")
  } catch {
    return $false
  }
}

Push-Location $Root

$status = docker inspect -f "{{.State.Status}}" $Container 2>$null
$exists = ($LASTEXITCODE -eq 0)
$currentImage = if ($exists) { docker inspect -f "{{.Config.Image}}" $Container 2>$null } else { "" }

if ($exists -and $currentImage -ne $Image) {
  Write-Host "[Korridor] Recreating OSRM container with pinned image $Image..."
  docker rm -f $Container | Out-Null
  docker compose up -d osrm
  if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }
} elseif ($exists -and $status -eq "running") {
  if (Test-OsrmReady) {
    Write-Host "[Korridor] OSRM already running on http://127.0.0.1:5000"
    Pop-Location
    exit 0
  }
  Write-Host "[Korridor] OSRM container running but not ready yet - waiting..."
} elseif ($exists) {
  Write-Host "[Korridor] Starting existing OSRM container (graph load may take ~1 min)..."
  docker start $Container | Out-Null
  if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }
} else {
  Write-Host "[Korridor] Creating OSRM container via docker compose..."
  docker compose up -d osrm
  if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }
}

Write-Host "[Korridor] Waiting for OSRM on http://127.0.0.1:5000 ..."
$ok = $false
for ($i = 1; $i -le 360; $i++) {
  if (Test-OsrmReady) {
    # Warm-up: first query after cold start can be slower than subsequent ones.
    try { Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 30 | Out-Null } catch {}
    Write-Host "[Korridor] OSRM ready on http://127.0.0.1:5000"
    Write-Host "         Logs: docker logs -f $Container"
    Write-Host "         Stop: docker stop $Container"
    $ok = $true
    break
  }
  Start-Sleep -Seconds 2
}

Pop-Location
if (-not $ok) {
  Write-Host "[Korridor] OSRM not responding yet. Check: docker logs -f $Container"
  exit 1
}
