# Started from a console, the command-line modes write there, and the app itself does not depend on it: Ctrl+C there
# leaves it open.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$exe = Join-Path $Package 'app\Bloodcode.exe'
$user = (New-Item -ItemType Directory -Force -Path "$Out\user").FullName
# The console of its own in which a person would type this. What it shows is read back from its screen.
$inside = "$Out\inside.ps1"
Set-Content -LiteralPath $inside -Encoding ASCII -Value @'
param([string]$Exe, [string]$Out)
& $Exe --states
Start-Sleep -Seconds 5
$ui = $Host.UI.RawUI
$cells = $ui.GetBufferContents([Management.Automation.Host.Rectangle]::new(0, 0, $ui.BufferSize.Width - 1, $ui.CursorPosition.Y))
$text = for ($y = 0; $y -lt $cells.GetLength(0); $y++) { (-join (0..($cells.GetLength(1) - 1) | ForEach-Object { $cells[$y, $_].Character })).TrimEnd() }
$text | Set-Content -LiteralPath "$Out\console.txt" -Encoding UTF8
& $Exe --base-dir "$Out\home" --port 48751
'started' | Set-Content -LiteralPath "$Out\started.txt"
Start-Sleep -Seconds 600
'@
$saved = $env:USERPROFILE
$env:USERPROFILE = $user
try { $console = Start-Process -FilePath powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$inside`" -Exe `"$exe`" -Out `"$Out`"" -PassThru -WindowStyle Minimized }
finally { $env:USERPROFILE = $saved }
$null = $console.Handle
$app = $null
try {
  Wait-For 'start of the app' { Test-Path -LiteralPath "$Out\started.txt" } 60 $console | Out-Null
  $shown = @(Get-Content -LiteralPath "$Out\console.txt")
  if ('home' -notin $shown) { throw "--states wrote nothing to its console: $($shown -join ' / ')" }
  Pass '--states writes to the console it was started from'
  $app = Wait-For 'process of the app' { Get-Process -Name Bloodcode -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Select-Object -First 1 } 20
  $null = $app.Handle
  Wait-For 'window' { Get-Windows $app | Where-Object { $_.W -gt 300 -and $_.H -gt 200 } | Select-Object -First 1 } 60 $app | Out-Null
  Wait-For 'answer of the server' { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 'http://127.0.0.1:48751/').Content -match '<html' } catch { $false } } 90 $app | Out-Null
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\..\ctrl-c.ps1" $console.Id
  if ($LASTEXITCODE -ne 0) { throw "Ctrl+C could not be sent: $LASTEXITCODE" }
  # The shell ends by it, which shows that it arrived; its console goes with it.
  if (-not $console.WaitForExit(20000)) { throw 'Ctrl+C did not reach the console.' }
  Start-Sleep -Seconds 4
  if ($app.HasExited) { throw "Ctrl+C in the console ended the app with exit code $($app.ExitCode)." }
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 'http://127.0.0.1:48751/' | Out-Null
  Pass 'Ctrl+C in that console, and its end, leave the app and its server alone'
  Stop-App $app
  Wait-For 'end of the server' { -not (Get-Leftovers $Package) } 15 | Out-Null
} finally {
  if (-not $console.HasExited) { $console.Kill() }
  if ($app -and -not $app.HasExited) { $app.Kill() }
}
