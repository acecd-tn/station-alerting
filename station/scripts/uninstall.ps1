# Removes the startup task and desktop shortcut. Leaves files and settings in place.
$root = Split-Path -Parent $PSScriptRoot
Get-ScheduledTask -TaskName "Station Alerting" -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "Station Alerting" -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$root*index.js*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Remove-Item "$([Environment]::GetFolderPath('Desktop'))\Alert Display.lnk" -ErrorAction SilentlyContinue
Write-Host "Station Alerting removed from startup."
