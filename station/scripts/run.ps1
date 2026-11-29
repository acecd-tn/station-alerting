# Keeps the station alerting client running: restarts it if it ever exits,
# and writes its output to data\station.log (rotated at 10 MB).
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
New-Item -ItemType Directory -Force -Path "$root\data" | Out-Null
$log = "$root\data\station.log"
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "$env:ProgramFiles\nodejs\node.exe" }

while ($true) {
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 10MB)) {
    Move-Item -Force $log "$log.1"
  }
  Add-Content $log "===== $(Get-Date -Format o) starting station client ====="
  & $node "$root\src\index.js" "$root\config.json" *>> $log
  Add-Content $log "===== $(Get-Date -Format o) station client exited with code $LASTEXITCODE; restarting in 5s ====="
  Start-Sleep -Seconds 5
}
