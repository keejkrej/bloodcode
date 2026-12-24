# Installs, opens, updates and uninstalls Bloodcode with the real installer, under the current account.
# usage: check.ps1 SETUP_EXE [OUT_DIR]       only on a machine to throw away, such as a CI runner without Bloodcode
param([Parameter(Mandatory)][string]$Setup, [string]$Out = (Join-Path ([IO.Path]::GetTempPath()) 'bloodcode-setup-check'))
. "$PSScriptRoot\..\windows-try\lib\app.ps1"
$Out = (New-Item -ItemType Directory -Force -Path $Out).FullName
$base = Join-Path $env:USERPROFILE '.bloodcode'
$bin = Join-Path $base 'bin'
$program = Join-Path $bin 'bloodcode.exe'
$appPath = Join-Path $bin 'app\Bloodcode.exe'
$support = Join-Path $env:LOCALAPPDATA 'Programs\Bloodcode'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Bloodcode.lnk'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Bloodcode'
$links = 'HKCU:\Software\Classes\bloodcode'
$task = Join-Path $env:LOCALAPPDATA 'bloodcode\bloodcode-task.xml'
$url = 'http://127.0.0.1:4773/'
foreach ($path in @($base, $support, $link, $key, $links, $task)) { if (Test-Path -LiteralPath $path) { throw "Bloodcode is already here: $path" } }
function Run([string]$Path, [string[]]$Arguments, [int]$Expected = 0) {
  $p = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit(600000)) { Save-Screen "$Out\stuck.png"; throw "$Path did not finish." }
  if ($p.ExitCode -ne $Expected) { throw "$Path ended with exit code $($p.ExitCode), expected $Expected." }
}
function Test-Page { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 $url).Content -match '<html' } catch { $false } }
function Get-App { Get-Process | Where-Object { try { $_.Path -eq $appPath } catch { $false } } | Select-Object -First 1 }
# Opens the app the way a person does, and waits for its window and a server that answers.
function Open-Installed([string]$How, [string]$Picture) {
  Start-Process $How
  $app = Wait-For 'process of the app' { Get-App } 30
  $null = $app.Handle
  $window = Wait-For 'window' { Get-Windows $app | Where-Object { $_.W -gt 300 -and $_.H -gt 200 } | Select-Object -First 1 } 60 $app
  Wait-For 'answer of the server' { Test-Page } 90 $app | Out-Null
  Start-Sleep -Seconds 5
  Save-Screen "$Out\$Picture.png"
  $colors = Measure-Colors "$Out\$Picture.png" $window
  if ($colors -lt 12) { throw "The window shows only $colors colors." }
  $app
}

try {
  Run $Setup @('/S')
  foreach ($path in @($program, $appPath, "$support\uninstall.exe", $link, $key)) {
    if (-not (Test-Path -LiteralPath $path)) { throw "Missing after the installation: $path" }
  }
  $version = & $program --version
  if ($LASTEXITCODE -ne 0 -or $version -notmatch '^bloodcode v') { throw "Unexpected version: $version" }
  $target = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath
  if ($target -ne $appPath) { throw "The Start menu entry opens $target." }
  if ((Get-ItemProperty -LiteralPath "$links\shell\open\command").'(default)' -ne "`"$appPath`" `"%1`"") { throw 'bloodcode:// links do not open the app.' }
  $info = (Get-Item -LiteralPath $appPath).VersionInfo
  if ($info.ProductName -ne 'Bloodcode' -or $info.ProductVersion -ne (Get-ItemProperty -LiteralPath $key).DisplayVersion) { throw "Unexpected version of the app: $($info.ProductName) $($info.ProductVersion)" }
  Pass "installed, $version"

  $app = Open-Installed $link '1-start-menu'
  if (@(Get-Leftovers $bin).Count -ne 2) { throw "Expected the app and one server, found: $((Get-Leftovers $bin).Name -join ', ')" }
  Pass 'the Start menu entry opens the app with its own server'

  Run $Setup @('/S')
  if (-not $app.HasExited -or (Get-Leftovers $bin)) { throw 'The update left the old app running.' }
  Pass 'an update closes the open app first'

  # What the version for the browser had left.
  Set-Content -LiteralPath "$support\Bloodcode.cmd" -Value '@echo off' -Encoding ASCII
  Set-Content -LiteralPath "$support\bloodcode.ico" -Value 'icon' -Encoding ASCII
  $old = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
  $old.TargetPath = "$support\Bloodcode.cmd"
  $old.Save()
  Remove-Item -LiteralPath $links -Recurse
  $server = Start-Process -FilePath $program -ArgumentList 'serve' -PassThru -WindowStyle Hidden
  $null = $server.Handle
  Wait-For 'answer of a server started by hand' { Test-Page } 90 $server | Out-Null
  $before = (Get-Item -LiteralPath $bin).CreationTimeUtc
  Run $Setup @('/S') 2
  if ($server.HasExited -or (Get-Item -LiteralPath $bin).CreationTimeUtc -ne $before) { throw 'A silent update ended or replaced a server that somebody started.' }
  Pass 'a silent update refuses while a server started by hand runs'
  $server.Kill(); $server.WaitForExit()
  Run $Setup @('/S')
  $target = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath
  if ($target -ne $appPath -or (Test-Path -LiteralPath "$support\Bloodcode.cmd") -or (Test-Path -LiteralPath "$support\bloodcode.ico") -or -not (Test-Path -LiteralPath $links)) {
    throw 'The version for the browser did not become the app.'
  }
  Pass 'an installation for the browser becomes the app'

  $app = Open-Installed 'bloodcode://new?prompt=hello' '2-link'
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Pass 'a bloodcode:// link opens the app'

  & $program service install 2>&1 | Tee-Object -Variable said | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'The background service could not be installed.' }
  Wait-For 'answer of the background service' { Test-Page } 90 | Out-Null
  $owner = (Get-Content -LiteralPath "$base\userdata\server-runtime.json" -Raw | ConvertFrom-Json).pid
  $app = Open-Installed $link '3-with-service'
  if ((Get-Content -LiteralPath "$base\userdata\server-runtime.json" -Raw | ConvertFrom-Json).pid -ne $owner -or @(Get-Leftovers $bin).Count -ne 1) {
    throw 'The app did not join the background service on the same home.'
  }
  Pass 'the app joins a background service instead of starting a server'
  Run $Setup @('/S')
  Wait-For 'answer of the updated service' { Test-Page } 120 | Out-Null
  Pass 'an update refreshes the background service'
} finally {
  try { Save-Screen "$Out\last.png" } catch { Write-Output "no screenshot: $_" }
  Get-ChildItem -LiteralPath "$base\userdata\logs" -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $Out }
}

# With _?= the uninstaller runs from its own folder, so its end can be waited for.
Run "$support\uninstall.exe" @('/S', "_?=$support")
foreach ($path in @($bin, $link, $key, $links, $task, 'HKCU:\Software\Classes\AppUserModelId\Bloodcode')) { if (Test-Path -LiteralPath $path) { throw "Left behind by the uninstaller: $path" } }
if (Get-ChildItem -LiteralPath $base -Force -Filter '.install*') { throw 'The uninstaller left a previous program behind.' }
if (-not (Test-Path -LiteralPath (Join-Path $base 'userdata'))) { throw 'The uninstaller removed the user data.' }
if (Test-Page) { throw 'A server still answers.' }
Pass 'uninstalled, the data stays'
