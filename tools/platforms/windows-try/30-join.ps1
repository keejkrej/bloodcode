# A server that already has the home, as the background service does: the app joins it, starts none, and leaves it running.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$port = 48741
$state = "$Out\home\userdata\server-runtime.json"
New-Item -ItemType Directory -Force -Path "$Out\user" | Out-Null
$saved = $env:USERPROFILE
$env:USERPROFILE = "$Out\user"
try {
  $server = Start-Process -FilePath "$Package\bloodcode.exe" -ArgumentList "serve --base-dir `"$Out\home`" --port $port" -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput "$Out\user\server.out" -RedirectStandardError "$Out\server.err"
  $null = $server.Handle
} finally { $env:USERPROFILE = $saved }
$app = $null
try {
  Wait-For 'answer of the server' { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$port/").Content -match '<html' } catch { $false } } 60 $server | Out-Null
  $owner = (Get-Content -LiteralPath $state -Raw | ConvertFrom-Json).pid
  $app = Start-App "$Package\app\Bloodcode.exe" $Out 48742
  $window = Wait-For 'window' { Get-Windows $app | Where-Object { $_.W -gt 300 -and $_.H -gt 200 } | Select-Object -First 1 } 60 $app
  # The app keeps its session with a server it joined, sealed for the user.
  Wait-For 'session with the running server' { Test-Path -LiteralPath "$Out\home\userdata\native-client-sessions.sealed" } 60 $app | Out-Null
  Start-Sleep -Seconds 5
  Save-Screen "$Out\joined.png"
  $servers = @(Get-Process -Name bloodcode -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq "$Package\bloodcode.exe" })
  if ($servers.Count -ne 1 -or $servers[0].Id -ne $server.Id -or (Get-Content -LiteralPath $state -Raw | ConvertFrom-Json).pid -ne $owner) {
    throw "Expected only the server that was there, found $($servers.Count)."
  }
  Pass 'the app joins the server that has the home'
  Stop-App $app
  Start-Sleep -Seconds 2
  if ($server.HasExited) { throw 'Closing the app ended a server it had not started.' }
  Pass 'closing the app leaves that server running'
} finally {
  Get-ChildItem -LiteralPath "$Out\home" -Recurse -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output "--- $($_.Name)"; Get-Content -LiteralPath $_.FullName -Tail 30 }
  if ($app -and -not $app.HasExited) { $app.Kill() }
  if (-not $server.HasExited) { $server.Kill(); $server.WaitForExit() }
}
