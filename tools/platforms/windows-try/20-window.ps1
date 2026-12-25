# The real window with its own server in a fresh home: it opens, draws, serves, closes, and leaves nothing running.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$port = 48711
$app = Start-App (Join-Path $Package 'app\Bloodcode.exe') $Out $port
try {
  $window = Wait-For 'window' { Get-Windows $app | Where-Object { $_.W -gt 300 -and $_.H -gt 200 } | Select-Object -First 1 } 60 $app
  Pass "a window '$($window.Title)' of $($window.W) x $($window.H), class $($window.Class)"
  Save-Screen "$Out\1-first.png"
  Wait-For 'answer of the server' {
    try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$port/").Content -match '<html' } catch { $false }
  } 90 $app | Out-Null
  Pass 'its server answers with the web client'
  [BloodcodeTry.Win]::SetForegroundWindow($window.Handle) | Out-Null
  Start-Sleep -Seconds 8
  Save-Screen "$Out\2-connected.png"
  $colors = Measure-Colors "$Out\2-connected.png" $window
  if ($colors -lt 12) { throw "The window shows only $colors colors." }
  Pass "the window is drawn, $colors colors"
  Get-Leftovers $Package | ForEach-Object { Write-Output "    $($_.Name) $($_.Id) $([int]($_.WorkingSet64 / 1MB)) MB" }
  if (@(Get-Process conhost, cmd, OpenConsole, WindowsTerminal -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.StartTime -gt $app.StartTime })) { throw 'A console window opened.' }
  Stop-App $app
  if ($app.ExitCode -ne 0) { throw "The app ended with exit code $($app.ExitCode)." }
  Pass 'closing the window ends the app'
} finally {
  Get-ChildItem -LiteralPath $Out -Recurse -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output "--- $($_.Name)"; Get-Content -LiteralPath $_.FullName -Tail 40 }
  Get-Content -LiteralPath "$Out\app.err" -Tail 40 -ErrorAction SilentlyContinue
  if (-not $app.HasExited) { $app.Kill() }
}
$left = @(Wait-For 'end of the server' { $l = @(Get-Leftovers $Package); if (-not $l) { 'none' } } 15)
Pass 'nothing stays behind'
