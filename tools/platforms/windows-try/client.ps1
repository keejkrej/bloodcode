# The whole way once: the app starts its server, opens a folder with a space and an umlaut in its name, sends a
# message to a stand-in for Claude, a claude.cmd as npm makes them, and runs commands in a terminal. Nothing may
# stay behind, neither after closing the window nor after the app was killed.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$port = 48721
$repo = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$project = Join-Path $Out ('Mein Projekt ' + [char]0xE4 + [char]0xF6 + [char]0xFC)
$tools = Join-Path $Out 'npm shims'
$data = Join-Path $Out 'home\userdata'
foreach ($d in $project, $tools, $data) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
# As npm installs a program on Windows.
"@ECHO off`r`nnode `"$repo\desktop\src\shell\stand_in_claude.mjs`" --stand-in %*`r`n" | Set-Content -LiteralPath "$tools\claude.cmd" -Encoding ASCII -NoNewline
# By its full path: a real claude on this machine must never answer, and the check in the window makes sure of it.
$agent = ConvertTo-Json "$tools\claude.cmd"
"{`"defaultRuntimeMode`":`"full-access`",`"providerInstances`":{`"codex`":{`"driver`":`"codex`",`"enabled`":false},`"claudeAgent`":{`"driver`":`"claudeAgent`",`"enabled`":true,`"config`":{`"binaryPath`":$agent}}}}" |
  Set-Content -LiteralPath "$data\settings.json" -Encoding ASCII

# Everything the app started, as id and start time: a number alone can belong to somebody else later.
$family = @{}
function Add-Family($Root) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate)
  # The number of a parent that has ended can belong to a new process, and then its children are older than that.
  $born = @{}
  foreach ($p in $all) { if ($p.ProcessId -eq $Root.Id) { $born[$p.ProcessId] = $p.CreationDate } }
  do {
    $more = $false
    foreach ($p in $all) {
      if (-not $born[$p.ProcessId] -and $born[$p.ParentProcessId] -and $p.CreationDate -ge $born[$p.ParentProcessId]) { $born[$p.ProcessId] = $p.CreationDate; $more = $true; $family["$($p.ProcessId)/$($p.CreationDate.Ticks)"] = $p.Name }
    }
  } while ($more)
}
function Get-Family {
  foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, Name, CreationDate) { if ($family["$($p.ProcessId)/$($p.CreationDate.Ticks)"]) { "$($p.Name) $($p.ProcessId)" } }
}
function Assert-Gone([string]$After) {
  $end = [DateTime]::UtcNow.AddSeconds(15)
  while (($left = @(Get-Family)) -and [DateTime]::UtcNow -lt $end) { Start-Sleep -Milliseconds 500 }
  if ($left) { throw "Still running after ${After}: $($left -join ', ')" }
  if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port is still open after $After." }
  Pass "nothing is left after $After, of $($family.Count) processes: $(($family.Values | Sort-Object -Unique) -join ', ')"
}
function Show-Logs {
  foreach ($log in @(Get-ChildItem -LiteralPath "$Out\home" -Recurse -Filter '*.log' -ErrorAction SilentlyContinue)) { Write-Output "--- $($log.Name)"; Get-Content -LiteralPath $log.FullName -Tail 60 -Encoding utf8 }
}

# Seen, as pictures of the screen are taken when it fails.
$env:BLOODCODE_TEST_SEEN = '1'
$app = Start-App (Join-Path $Package 'app\Bloodcode.exe') $Out $port @('--client-test', "`"$Out`"", '--project', "`"$project`"")
$env:BLOODCODE_TEST_SEEN = $null
$consoles = @{}
$told = 0
$end = [DateTime]::UtcNow.AddMinutes(6)
while (-not $app.HasExited -and [DateTime]::UtcNow -lt $end) {
  Add-Family $app
  foreach ($p in Get-Process conhost, cmd, node, OpenConsole, WindowsTerminal, powershell, pwsh, git -ErrorAction SilentlyContinue) {
    try { if ($p.MainWindowHandle -ne 0 -and $p.StartTime -gt $app.StartTime) { $consoles["$($p.Name) $($p.Id)"] = $true } } catch { }
  }
  # The toolkit cannot picture a window on Windows itself.
  $now = @(Get-Content -LiteralPath "$Out\app.err" -Encoding utf8 -ErrorAction SilentlyContinue).Count
  if ($now -ne $told) { $told = $now; try { Save-Screen ("$Out\after-{0:d2}.png" -f $now) } catch { Write-Output "no picture: $_" } }
  Start-Sleep -Milliseconds 300
}
if (-not $app.HasExited) { Save-Screen "$Out\stuck.png"; $app.Kill() }
$app.WaitForExit()
$said = @(Get-Content -LiteralPath "$Out\app.err" -Encoding utf8)
$said | ForEach-Object { Write-Output "    $_" }
if ($said -match '^FAIL' -or -not ($said -match '^ok   the check came to its end$')) { Show-Logs; throw 'The check in the window failed.' }
if ($app.ExitCode -ne 0) { Show-Logs; throw "The app ended with exit code $($app.ExitCode)." }
if ((Get-Content -LiteralPath "$project\made.txt" -Raw).Trim() -ne 'hello') { throw 'The agent did not write in the project folder.' }
Pass 'the agent wrote its file in the project folder'
if ($consoles.Count) { throw "Console windows opened: $($consoles.Keys -join ', ')" }
Pass 'no console window opened'
Assert-Gone 'the window closed'
if (-not (Select-String -LiteralPath "$data\logs\desktop-backend.log" -SimpleMatch 'desktop launcher closed its end' -Quiet)) { Show-Logs; throw 'The server was ended, not asked to end.' }
Pass 'the server was asked to end and did'

# A crash: nobody can tell the server any more.
$family.Clear()
$app = Start-App (Join-Path $Package 'app\Bloodcode.exe') $Out $port
try {
  Wait-For 'answer of the server' { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$port/").StatusCode -eq 200 } catch { $false } } 90 $app | Out-Null
  Add-Family $app
  if ($family.Values -notcontains 'bloodcode.exe') { throw 'The server does not run below the app.' }
  $app.Kill()
  $app.WaitForExit()
  Assert-Gone 'the app was killed'
} finally { if (-not $app.HasExited) { $app.Kill() } }
