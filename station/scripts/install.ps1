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
Write-Host "Step 1 of 4: Setup code" -ForegroundColor Cyan
Write-Host "Get this from the Station Alerting admin page (Stations > Setup code)."
$oldCode = if ($existing) { $existing.setupCode } else { "" }
do {
  $code = Ask "Paste the setup code$(if ($oldCode) { ' (Enter = keep current)' })" ""
  if (-not $code) { $code = $oldCode }
  $ok = $code -like "SA1.*"
  if (-not $ok) { Write-Host "That doesn't look right - it should start with SA1." -ForegroundColor Red }
} until ($ok)

Write-Host ""
Write-Host "Step 2 of 4: Station lights (Shelly Plus RGBW PM)" -ForegroundColor Cyan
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
Write-Host "Step 3 of 4: Night hours (quieter tone and voice, dimmer lights)" -ForegroundColor Cyan
$oldStart = if ($existing -and $existing.night) { $existing.night.start } else { "22:00" }
$oldEnd = if ($existing -and $existing.night) { $existing.night.end } else { "07:00" }
$nStart = Ask "Night starts at (24-hour time)" $oldStart
$nEnd = Ask "Night ends at" $oldEnd

# ---- Optional: Piper natural voice -----------------------------------------
# Piper 2023.11.14-2 (MIT) from the original rhasspy/piper project, and the
# public-domain LJ Speech voice. Files are checked against known SHA-256
# hashes. Any failure keeps the built-in Windows voice.
$PiperZipUrl = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip"
$PiperZipSha = "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea"
$VoiceName = "en_US-ljspeech-medium"
$VoiceBase = "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ljspeech/medium"
$VoiceSha = @{
  "$VoiceName.onnx"      = "6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22"
  "$VoiceName.onnx.json" = "141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860"
}
$PiperRel = "tools/piper/piper.exe"
$DefaultModelRel = "voices/$VoiceName.onnx"

function Get-Checked($url, $dest, $sha) {
  $tmp = "$dest.download"
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tmp
  $got = (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower()
  if ($got -ne $sha) { Remove-Item $tmp -Force; throw "checksum mismatch for $(Split-Path -Leaf $dest)" }
  Move-Item -Force $tmp $dest
}

function Install-Piper {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $oldProgress = $ProgressPreference
  $ProgressPreference = "SilentlyContinue"   # the progress bar makes downloads very slow in PowerShell 5
  try {
    $exe = Join-Path $root $PiperRel
    if (-not (Test-Path $exe)) {
      Write-Host "  Downloading Piper (about 22 MB)..."
      New-Item -ItemType Directory -Force -Path (Join-Path $root "tools") | Out-Null
      $zip = Join-Path $root "tools\piper_windows_amd64.zip"
      Get-Checked $PiperZipUrl $zip $PiperZipSha
      Expand-Archive -Force -Path $zip -DestinationPath (Join-Path $root "tools")
      Remove-Item -Force $zip
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $root "voices") | Out-Null
    foreach ($f in $VoiceSha.Keys) {
      $dest = Join-Path $root "voices\$f"
      if (-not (Test-Path $dest)) {
        Write-Host "  Downloading voice $f$(if ($f -like '*.onnx') { ' (about 63 MB)' })..."
        Get-Checked "$VoiceBase/$f" $dest $VoiceSha[$f]
      }
    }
    # Prove it works before switching the station over.
    $testWav = Join-Path $env:TEMP "station-alerting-piper-test.wav"
    Remove-Item -Force $testWav -ErrorAction SilentlyContinue
    $eap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"   # PowerShell 5 would turn Piper's stderr output into a terminating error
    "Station alerting voice test." | & $exe --model (Join-Path $root $DefaultModelRel) --output_file $testWav --quiet 2>$null
    $ErrorActionPreference = $eap
    if (-not (Test-Path $testWav) -or (Get-Item $testWav).Length -lt 1000) { throw "Piper did not produce audio in a test run" }
    Remove-Item -Force $testWav
    return $true
  } catch {
    Write-Host ""
    Write-Host "  Could not set up the Piper voice: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "  KEEPING THE BUILT-IN WINDOWS VOICE. Alerts will still be spoken." -ForegroundColor Yellow
    Write-Host "  (Check the internet connection and run Install.cmd again to retry.)" -ForegroundColor Yellow
    return $false
  } finally {
    $ProgressPreference = $oldProgress
  }
}

Write-Host ""
Write-Host "Step 4 of 4: Voice" -ForegroundColor Cyan
Write-Host "Piper is a more natural-sounding voice that runs on this PC (about 85 MB download)."
Write-Host "If it ever fails, the built-in Windows voice is used automatically."
$oldTts = if ($existing -and $existing.audio -and $existing.audio.tts) { $existing.audio.tts } else { $null }
$oldUsesPiper = $oldTts -and $oldTts.engine -eq "piper"
$wantPiper = (Ask "Use the Piper natural voice? (Y/N)" $(if ($oldUsesPiper) { "Y" } else { "N" })) -match "^[Yy]"

$tts = [ordered]@{}
if ($oldTts) { $oldTts.PSObject.Properties | ForEach-Object { $tts[$_.Name] = $_.Value } }
if ($wantPiper -and (Install-Piper)) {
  $tts["engine"] = "piper"
  $tts["piper"] = $PiperRel
  # Keep a voice chosen by hand if its files are present; otherwise use the default voice.
  $keep = $tts.Contains("model") -and $tts["model"] -and (Test-Path (Join-Path $root $tts["model"])) -and (Test-Path ((Join-Path $root $tts["model"]) + ".json"))
  if (-not $keep) { $tts["model"] = $DefaultModelRel }
  Write-Host "  Piper voice ready ($($tts['model']))." -ForegroundColor Green
} else {
  $tts["engine"] = "windows"
  if (-not $wantPiper) { Write-Host "  Using the built-in Windows voice." }
}

# Keep any advanced settings that were added by hand.
$cfg = [ordered]@{}
if ($existing) { $existing.PSObject.Properties | ForEach-Object { $cfg[$_.Name] = $_.Value } }
$cfg["setupCode"] = $code
$lights = [ordered]@{}
if ($existing -and $existing.lights) { $existing.lights.PSObject.Properties | ForEach-Object { $lights[$_.Name] = $_.Value } }
$lights["devices"] = $devices
$cfg["lights"] = $lights
$cfg["night"] = [ordered]@{ start = $nStart; end = $nEnd }
$audio = [ordered]@{}
if ($existing -and $existing.audio) { $existing.audio.PSObject.Properties | ForEach-Object { $audio[$_.Name] = $_.Value } }
$audio["tts"] = $tts
$cfg["audio"] = $audio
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
