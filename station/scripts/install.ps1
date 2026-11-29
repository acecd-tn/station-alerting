# Station Alerting installer. Run by double-clicking Install.cmd.
# Safe to run again at any time to change settings.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
Get-ChildItem -Recurse $root | Unblock-File -ErrorAction SilentlyContinue

function Ask($prompt, $default = "") {
  $suffix = if ($default) { " [$default]" } else { "" }
  $a = Read-Host "$prompt$suffix"
  if ([string]::IsNullOrWhiteSpace($a)) { return $default } else { return $a.Trim() }
}

Write-Host ""
Write-Host "=========================================" -ForegroundColor Red
Write-Host "        STATION ALERTING - SETUP" -ForegroundColor Red
Write-Host "=========================================" -ForegroundColor Red
Write-Host ""

# ---- 1. Node.js ------------------------------------------------------------
function NodeOk {
  $n = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $n) { return $false }
  $v = (& node.exe --version).TrimStart("v").Split(".")
  return ([int]$v[0] -gt 22) -or ([int]$v[0] -eq 22 -and [int]$v[1] -ge 4)
}
if (-not (NodeOk)) {
  Write-Host "Installing Node.js (needed to run Station Alerting)..." -ForegroundColor Yellow
  winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not (NodeOk)) { throw "Node.js 22.4 or newer is required. Install the LTS version from https://nodejs.org and run Install.cmd again." }
}
Write-Host "Node.js $(node --version) OK" -ForegroundColor Green

# ---- 2. Settings -----------------------------------------------------------
$configPath = Join-Path $root "config.json"
$existing = $null
if (Test-Path $configPath) {
  try { $existing = Get-Content $configPath -Raw | ConvertFrom-Json } catch { }
}

Write-Host ""
Write-Host "Step 1 of 3: Setup code" -ForegroundColor Cyan
Write-Host "Get this from the Station Alerting admin page (Stations > Setup code)."
$oldCode = if ($existing) { $existing.setupCode } else { "" }
do {
  $code = Ask "Paste the setup code$(if ($oldCode) { ' (Enter = keep current)' })" ""
  if (-not $code) { $code = $oldCode }
  $ok = $code -like "SA1.*"
  if (-not $ok) { Write-Host "That doesn't look right - it should start with SA1." -ForegroundColor Red }
} until ($ok)

Write-Host ""
Write-Host "Step 2 of 3: Station lights (Shelly Plus RGBW PM)" -ForegroundColor Cyan
Write-Host "Enter the IP address of each Shelly, separated by commas. Leave blank for none."
$oldIps = if ($existing -and $existing.lights -and $existing.lights.devices) { ($existing.lights.devices | ForEach-Object { $_.host }) -join ", " } else { "" }
$ips = Ask "Shelly IP address(es)" $oldIps
$oldPw = if ($existing -and $existing.lights -and $existing.lights.devices -and $existing.lights.devices[0].password) { $existing.lights.devices[0].password } else { "" }
$devices = @()
if ($ips) {
  $pw = Ask "Shelly password (leave blank if the Shelly has no password)" $oldPw
  $i = 1
  foreach ($ip in ($ips -split "[,; ]+" | Where-Object { $_ })) {
    $devices += [ordered]@{ name = "Lights $i"; host = $ip; password = $pw; channels = @(0, 1, 2, 3) }
    $i++
    try {
      $info = Invoke-RestMethod -TimeoutSec 4 "http://$ip/rpc/Shelly.GetDeviceInfo"
      if ($info.profile -and $info.profile -ne "light") {
        Write-Host "  $ip is in '$($info.profile)' mode. Set it to 'Light' (4 channels) in the Shelly web page or app." -ForegroundColor Yellow
      } else {
        Write-Host "  $ip found: $($info.name) $($info.model)" -ForegroundColor Green
      }
    } catch {
      Write-Host "  Could not reach a Shelly at $ip right now. Check the address later with the Test button." -ForegroundColor Yellow
    }
  }
}

Write-Host ""
Write-Host "Step 3 of 3: Night hours (quieter tone and voice, dimmer lights)" -ForegroundColor Cyan
$oldStart = if ($existing -and $existing.night) { $existing.night.start } else { "22:00" }
$oldEnd = if ($existing -and $existing.night) { $existing.night.end } else { "07:00" }
$nStart = Ask "Night starts at (24-hour time)" $oldStart
$nEnd = Ask "Night ends at" $oldEnd

# Keep any advanced settings that were added by hand.
$cfg = [ordered]@{}
if ($existing) { $existing.PSObject.Properties | ForEach-Object { $cfg[$_.Name] = $_.Value } }
$cfg["setupCode"] = $code
$lights = [ordered]@{}
if ($existing -and $existing.lights) { $existing.lights.PSObject.Properties | ForEach-Object { $lights[$_.Name] = $_.Value } }
$lights["devices"] = $devices
$cfg["lights"] = $lights
$cfg["night"] = [ordered]@{ start = $nStart; end = $nEnd }
$json = $cfg | ConvertTo-Json -Depth 10
[IO.File]::WriteAllText($configPath, $json, (New-Object Text.UTF8Encoding $false))
Write-Host ""
Write-Host "Saved settings to $configPath" -ForegroundColor Green

# Check the settings parse before going further.
& node.exe -e "import('./src/config.js').then(m => { m.loadConfig('config.json'); console.log('Settings OK'); }).catch(e => { console.error(e.message); process.exit(1); })"
if ($LASTEXITCODE -ne 0) { throw "The settings have a problem (see above). Run Install.cmd again." }

# ---- 3. Start automatically ------------------------------------------------
$taskName = "Station Alerting"
Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$root*index.js*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\scripts\run.ps1`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "Station Alerting will start automatically when $env:USERNAME signs in." -ForegroundColor Green

# Desktop shortcut to reopen the display if someone closes it.
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($edge) {
  $port = if ($existing -and $existing.display -and $existing.display.port) { $existing.display.port } else { 8090 }
  $sc = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Desktop'))\Alert Display.lnk")
  $sc.TargetPath = $edge
  $sc.Arguments = "--kiosk http://127.0.0.1:$port/ --edge-kiosk-type=fullscreen --no-first-run --user-data-dir=`"$root\data\browser-profile`""
  $sc.Save()
  Write-Host "Added an 'Alert Display' shortcut to the desktop (Alt+F4 closes the display)."
}

# Keep the computer and screen awake.
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
powercfg /change monitor-timeout-ac 0 | Out-Null
Write-Host "Turned off sleep and screen timeout."

Start-ScheduledTask -TaskName $taskName
Write-Host ""
Write-Host "All done! The alert display will open in a few seconds." -ForegroundColor Green
Write-Host "Use the 'Test alert' button at the bottom of the display to check tone, voice and lights."
Write-Host ""
Write-Host "Recommended: turn on automatic sign-in for this Windows account so alerting"
Write-Host "comes back by itself after a power outage (see README)."
Write-Host "Log file: $root\data\station.log"
