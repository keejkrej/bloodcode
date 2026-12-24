# Dictation and reading aloud with a made-up microphone and into memory, see desktop/src/shell/live_voice.blood.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$run = Invoke-App (Join-Path $Package 'app\Bloodcode.exe') @('--base-dir', "$Out\home", '--voice-test', $Out) $Out 90
Write-Output $run.Out $run.Err
if ($run.Err -match '(?m)^FAIL') { throw 'A step failed.' }
if ($run.Err -notmatch '(?m)^ok   the reading ends by itself') { throw 'The check did not reach its end.' }
Pass 'it dictates and reads'
