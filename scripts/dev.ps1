# Start OSRM (if needed) then the Vite dev server.
$ErrorActionPreference = "Stop"
$ScriptDir = $PSScriptRoot

& "$ScriptDir\osrm-ensure.ps1"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Set-Location (Join-Path $ScriptDir ".." | Resolve-Path)
Write-Host "[Korridor] Starting dev server on http://localhost:3000 ..."
npm run dev
