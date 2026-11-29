# Renders text (read from STDIN, never the command line) to a WAV file
# using the built-in Windows voice.
param([Parameter(Mandatory = $true)][string]$Out, [string]$Voice = "", [int]$Rate = 0)
$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$text = [Console]::In.ReadToEnd()
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($Voice) { try { $synth.SelectVoice($Voice) } catch { } }
$synth.Rate = [Math]::Max(-10, [Math]::Min(10, $Rate))
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$synth.SetOutputToWaveFile($Out, $fmt)
$synth.Speak($text)
$synth.Dispose()
