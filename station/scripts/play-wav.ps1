# Plays a WAV file to the default audio device and waits until it finishes.
param([Parameter(Mandatory = $true)][string]$File)
$player = New-Object System.Media.SoundPlayer $File
$player.PlaySync()
