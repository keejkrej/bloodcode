# Installs, starts, updates and uninstalls Bloodcode with the real installer, under the current account.
# usage: check.ps1 SETUP_EXE       only on a machine to throw away, such as a CI runner without Bloodcode
param([Parameter(Mandatory)][string]$Setup)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:USERPROFILE '.bloodcode'
$program = Join-Path $base 'bin\bloodcode.exe'
$support = Join-Path $env:LOCALAPPDATA 'Programs\Bloodcode'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Bloodcode.lnk'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Bloodcode'
foreach ($path in @($base, $support, $link, $key)) { if (Test-Path -LiteralPath $path) { throw "Bloodcode is already here: $path" } }
function Run([string]$Path, [string[]]$Arguments) {
  $p = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
  if (-not $p.WaitForExit(600000)) { throw "$Path did not finish." }
  if ($p.ExitCode -ne 0) { throw "$Path ended with exit code $($p.ExitCode)." }
}

Run $Setup @('/S')
foreach ($path in @($program, "$support\Bloodcode.cmd", "$support\uninstall.exe", $link, $key)) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Missing after the installation: $path" }
}
$version = & $program --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^bloodcode v') { throw "Unexpected version: $version" }
Write-Output "ok  installed, $version"

$port = 48731
$server = Start-Process -FilePath $program -ArgumentList @('serve', '--host', '127.0.0.1', '--port', "$port") -PassThru -WindowStyle Hidden
try {
  $page = $null
  for ($i = 0; $i -lt 120 -and -not $page; $i++) {
    if ($server.HasExited) { throw "The server ended with exit code $($server.ExitCode)." }
    try { $page = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$port/").Content } catch { Start-Sleep -Seconds 1 }
  }
  if (-not $page -or $page -notmatch '<html') { throw 'The server does not serve its page.' }
} finally { if (-not $server.HasExited) { $server.Kill(); $server.WaitForExit() } }
Write-Output 'ok  the server starts and serves its page'

Run $Setup @('/S')
Write-Output 'ok  installed again over it'

# With _?= the uninstaller runs from its own folder, so its end can be waited for.
Run "$support\uninstall.exe" @('/S', "_?=$support")
foreach ($path in @((Join-Path $base 'bin'), "$support\Bloodcode.cmd", $link, $key)) {
  if (Test-Path -LiteralPath $path) { throw "Left behind by the uninstaller: $path" }
}
if (Get-ChildItem -LiteralPath $base -Force -Filter '.install*') { throw 'The uninstaller left a previous program behind.' }
if (-not (Test-Path -LiteralPath (Join-Path $base 'userdata'))) { throw 'The uninstaller removed the user data.' }
Write-Output 'ok  uninstalled, the data stays'
