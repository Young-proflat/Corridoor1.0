# Start / ensure the OSRM routing server (http://127.0.0.1:5000).
& "$PSScriptRoot\osrm-ensure.ps1"
exit $LASTEXITCODE
