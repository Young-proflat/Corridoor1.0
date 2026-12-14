# OSRM MLD customize step — prepares graph files (one-off, container EXITS when done).
# This does NOT start the routing server. After this, run osrm-serve.ps1
$DataDir = Join-Path $PSScriptRoot "..\data" | Resolve-Path
$Name = "nigeria-260612"

Write-Host "Customizing OSRM dataset in $DataDir (this is NOT the server) ..."
docker run -t `
  -v "${DataDir}:/data" `
  ghcr.io/project-osrm/osrm-backend:v26.6.5-debian `
  osrm-customize "/data/$Name"

if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Done. Start the server with: .\scripts\osrm-serve.ps1"
