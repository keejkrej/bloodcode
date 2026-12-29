# The window's own work: its frame and three buttons, the self-test of the live window, stored sessions, a
# second start, links, light and dark, the menu, and its place after a restart.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
Add-Type -Namespace BloodcodeTry -Name Shell -MemberDefinition @'
public struct Edges { public int Left, Top, Right, Bottom; }
public struct Spot { public int X, Y; }
[DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr w, string l, uint flags, uint wait, out IntPtr result);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr more);
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, IntPtr more);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int how);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Edges edges);
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Spot at);
[DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, uint what, out int value, int size);
'@
$user32 = [BloodcodeTry.Shell]
$exe = Join-Path $Package 'app\Bloodcode.exe'

# Every fault is told, and the check fails at its end.
$script:faults = @()
function Say([string]$What, [bool]$Ok) { if ($Ok) { Pass $What } else { Write-Output "FAIL $What"; $script:faults += $What } }

# ---- Stored sessions
$check = Join-Path $Out 'secrets-check.exe'
$source = Join-Path $PSScriptRoot '..\..\..\desktop\src\client\secrets_win_check.c'
& clang -std=c23 -Wall -Wextra -DUNICODE -D_UNICODE -D_CRT_SECURE_NO_WARNINGS $source -o $check -lcrypt32 2>&1 | ForEach-Object { "$_" }
if ($LASTEXITCODE) { Say 'the check of stored sessions builds' $false } else {
  $folder = (New-Item -ItemType Directory -Force -Path (Join-Path $Out 'home\sessions')).FullName
  & $check $folder
  Say 'sessions are sealed for the user' ($LASTEXITCODE -eq 0)
}
& clang -std=c23 -Wall -Wextra (Join-Path $PSScriptRoot '..\..\..\desktop\src\shell\native_win_place_check.c') -o "$Out\place-check.exe" 2>&1 | ForEach-Object { "$_" }
if ($LASTEXITCODE) { Say 'the check of places builds' $false } else { & "$Out\place-check.exe"; Say 'the window finds its screen among several scales' ($LASTEXITCODE -eq 0) }
Remove-Item "$Out\secrets-check.*", "$Out\place-check.*" -ErrorAction SilentlyContinue

# ---- The app's own check in a window that is seen, with the demo's data
$shots = (New-Item -ItemType Directory -Force -Path (Join-Path $Out 'self-test')).FullName
Save-Orange "$shots\drop.png"
# While the check runs, a file comes from another program by the mouse alone, through Windows' own drag and drop.
Copy-Item "$shots\drop.png" "$shots\dragged.png"
$drag = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList "-NoProfile -STA -File `"$PSScriptRoot\lib\drag.ps1`" -File `"$shots\dragged.png`" -Told `"$Out\drag.txt`"" -PassThru -RedirectStandardError "$Out\drag.log" -RedirectStandardOutput "$Out\drag.out"
Wait-For 'window to drag from' { Test-Path -LiteralPath "$Out\drag.txt.ready" } 60 $drag | Out-Null
$env:BLOODCODE_TEST_SEEN = '1'
$p = Start-Process -FilePath $exe -ArgumentList '--self-test', "`"$shots`"", '--base-dir', "`"$Out\home\self-test`"" -PassThru -RedirectStandardOutput "$Out\self-test.out" -RedirectStandardError "$Out\self-test.log"
$null = $p.Handle
function Read-Log { try { $f = [IO.File]::Open("$Out\self-test.log", 'Open', 'Read', 'ReadWrite'); $r = [IO.StreamReader]::new($f); $r.ReadToEnd(); $r.Dispose() } catch { '' } }
$dragged = $false
for ($i = 1; $i -le 300 -and -not $p.HasExited; $i++) {
  Start-Sleep -Milliseconds 160
  if ($i % 5 -eq 0 -and $i -le 80) { try { Save-Screen ("$shots\screen-{0:d2}.png" -f ($i / 5)) } catch { Write-Output "no picture: $_" } }
  if (-not $dragged -and (Read-Log) -match 'orange, as it is') {
    $dragged = $true
    $to = Get-Windows $p | Where-Object { $_.Class -eq 'BloodUiWindowClass' } | Select-Object -First 1
    # The button goes up only when the window has said that it takes the file: how soon the other program takes up
    # the drag, and this one answers it, depends on how busy the computer is.
    # Until then the pointer goes to and fro, for the drag is only looked at when it has moved.
    function Wait-Told([string]$File, [int]$X, [int]$Y) {
      for ($n = 1; $n -le 200 -and -not (Test-Path -LiteralPath $File); $n++) { $user32::SetCursorPos($X + 8 * ($n % 2), $Y) | Out-Null; $user32::mouse_event(1, 1, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40 }
      Test-Path -LiteralPath $File
    }
    $user32::SetCursorPos(30, 30) | Out-Null
    $user32::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
    Say 'the other program takes up the drag' (Wait-Told "$Out\drag.txt.began" 30 30)
    # Each step is a real move, or Windows would not ask the windows on the way.
    for ($s = 1; $s -le 10; $s++) { Start-Sleep -Milliseconds 40; $user32::SetCursorPos(30 + [int](($to.X + $to.W / 2 - 30) * $s / 10), 30 + [int](($to.Y + $to.H / 2 - 30) * $s / 10)) | Out-Null; $user32::mouse_event(1, 1, 0, 0, [IntPtr]::Zero) }
    Say 'the window says that it takes the file' (Wait-Told "$Out\drag.txt.over" ($to.X + $to.W / 2) ($to.Y + $to.H / 2))
    Start-Sleep -Milliseconds 80
    Save-Screen "$shots\drag.png"
    $user32::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 300
    Save-Screen "$shots\dragged-in.png"
  }
}
$env:BLOODCODE_TEST_SEEN = $null
if (-not $p.HasExited) { $p.Kill(); Say 'the self-test ends' $false }
$p.WaitForExit()
$told = @(Get-Content -LiteralPath "$Out\self-test.log")
$told | Write-Output
if (-not $drag.WaitForExit(3000)) { $drag.Kill() }
Get-Content -LiteralPath "$Out\drag.log" -ErrorAction SilentlyContinue
$took = "$(Get-Content -LiteralPath "$Out\drag.txt" -ErrorAction SilentlyContinue)"
Say "a file dragged in from another program with the mouse is taken: $took" ($took -eq 'Copy')
Say "the self-test: $(@($told -match '^ok ').Count) points" ($p.ExitCode -eq 0 -and @($told -match '^ok ').Count -ge 19 -and -not ($told -match '^FAIL'))

# On a computer in use it must not come into view.
$quiet = (New-Item -ItemType Directory -Force -Path (Join-Path $Out 'home\unseen')).FullName
$p = Start-Process -FilePath $exe -ArgumentList '--self-test', "`"$quiet`"", '--base-dir', "`"$quiet`"" -PassThru -RedirectStandardOutput "$Out\unseen.out" -RedirectStandardError "$Out\unseen.log"
$null = $p.Handle
Start-Sleep -Seconds 4
Save-Screen "$Out\0-unseen.png"
if (-not $p.WaitForExit(60000)) { $p.Kill() }
$told = @(Get-Content -LiteralPath "$Out\unseen.log")
$told | Select-Object -First 3
Say 'nobody sees the self-test unless asked' ([bool]($told -match '^ok +the window is out of sight'))

# ---- The real window with its server
$env:BLOODCODE_HOME = "$Out\home\real"
$env:USERPROFILE = (New-Item -ItemType Directory -Force -Path "$Out\user").FullName
# The outside can fit even when the rendered close button and composer are off the right and bottom.
$zoomHome = "$Out\home\zoom"
$null = New-Item -ItemType Directory -Force -Path "$zoomHome\userdata", "$zoomHome\shots"
foreach ($zoom in @(
  @{ Level = 0.5; State = '{"mainWindowMaximized":true}'; Maximized = $true }
  @{ Level = 2.5; State = '{"mainWindowBounds":{"x":40,"y":40,"width":400,"height":360},"mainWindowMaximized":false}'; Maximized = $false }
)) {
  [IO.File]::WriteAllText("$zoomHome\userdata\client-settings.json", (ConvertTo-Json @{ interfaceZoomLevel = $zoom.Level }))
  [IO.File]::WriteAllText("$zoomHome\userdata\desktop-settings.json", $zoom.State)
  $result = Invoke-App $exe @('--base-dir', $zoomHome, '--startup-test', "$zoomHome\shots", '--port', '48732') $Out
  $result.Err | Write-Output
  $saved = Get-Content -Raw -LiteralPath "$zoomHome\userdata\desktop-settings.json" | ConvertFrom-Json
  Say "the view fits at zoom level $($zoom.Level)" ($result.ExitCode -eq 0 -and $result.Err -match 'ok +the zoomed view fits' -and $saved.mainWindowMaximized -eq $zoom.Maximized)
}

$themes = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
function Set-Light([int]$Light) {
  if (-not (Test-Path $themes)) { New-Item -Path $themes -Force | Out-Null }
  Set-ItemProperty -Path $themes -Name AppsUseLightTheme -Value $Light -Type DWord
  $r = [IntPtr]::Zero
  $user32::SendMessageTimeoutW([IntPtr]0xFFFF, 0x001A, [IntPtr]::Zero, 'ImmersiveColorSet', 2, 3000, [ref]$r) | Out-Null
  Start-Sleep -Seconds 2
}
function Start-Real([string[]]$Arguments) {
  $p = Start-Process -FilePath $exe -ArgumentList $Arguments -PassThru -RedirectStandardOutput "$Out\app.out" -RedirectStandardError "$Out\app.err"
  $null = $p.Handle
  $p
}
function Get-Main($Process) { Get-Windows $Process | Where-Object { $_.Class -eq 'BloodUiWindowClass' } | Select-Object -First 1 }
# What the window says lies there, in points of its inside, as Windows itself asks.
function Get-Part($Handle, [double]$X, [double]$Y) {
  $k = $user32::GetDpiForWindow($Handle) / 96.0
  $at = [BloodcodeTry.Shell+Spot]@{ X = [int]($X * $k); Y = [int]($Y * $k) }
  $user32::ClientToScreen($Handle, [ref]$at) | Out-Null
  [int]$user32::SendMessageW($Handle, 0x0084, [IntPtr]::Zero, [IntPtr](($at.Y -shl 16) -bor ($at.X -band 0xFFFF)))
}
function Move-Mouse($Handle, [double]$X, [double]$Y) {
  $k = $user32::GetDpiForWindow($Handle) / 96.0
  $at = [BloodcodeTry.Shell+Spot]@{ X = [int]($X * $k); Y = [int]($Y * $k) }
  $user32::ClientToScreen($Handle, [ref]$at) | Out-Null
  $user32::SetCursorPos($at.X, $at.Y) | Out-Null
  $user32::mouse_event(1, 1, 0, 0, [IntPtr]::Zero); $user32::mouse_event(1, -1, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 400
}
function Send-Click([int]$Times = 1) { for ($i = 0; $i -lt $Times; $i++) { $user32::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); $user32::mouse_event(4, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 60 }; Start-Sleep -Milliseconds 900 }
function Send-Key([byte[]]$Keys) {
  foreach ($k in $Keys) { $user32::keybd_event($k, 0, 0, [IntPtr]::Zero) }
  [array]::Reverse($Keys)
  foreach ($k in $Keys) { $user32::keybd_event($k, 0, 2, [IntPtr]::Zero) }
  Start-Sleep -Milliseconds 900
}
function Test-Menu { [bool](Get-Windows $app | Where-Object { $_.Class -eq '#32768' }) }
function Get-Inside($Handle) { $r = [BloodcodeTry.Shell+Edges]::new(); $user32::GetClientRect($Handle, [ref]$r) | Out-Null; $k = $user32::GetDpiForWindow($Handle) / 96.0; [pscustomobject]@{ W = $r.Right / $k; H = $r.Bottom / $k } }

$app = $null
try {
  Set-Light 0
  $app = Start-Real '--port', '48731'
  $main = Wait-For 'window' { Get-Main $app } 60 $app
  $h = $main.Handle
  Start-Sleep -Seconds 12
  $user32::ShowWindow($h, 5) | Out-Null
  [BloodcodeTry.Win]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Seconds 1
  Save-Screen "$Out\1-dark.png"
  $in = Get-Inside $h
  Write-Output "    outside $($main.W) x $($main.H) at $($main.X), $($main.Y); inside $($in.W) x $($in.H) points"
  Say 'the window has no title bar of the system' ($main.H - $in.H -lt 20)
  $dark = 0
  $user32::DwmGetWindowAttribute($h, 20, [ref]$dark, 4) | Out-Null
  Say 'its frame is dark in the dark' ($dark -eq 1)
  # HTMINBUTTON 8, HTMAXBUTTON 9, HTCLOSE 20, HTCAPTION 2, HTTOP 12, HTCLIENT 1
  $parts = @((Get-Part $h ($in.W - 115) 26), (Get-Part $h ($in.W - 69) 26), (Get-Part $h ($in.W - 23) 26), (Get-Part $h ($in.W - 220) 26), (Get-Part $h ($in.W / 2) 1), (Get-Part $h ($in.W / 2) 300))
  Say "minimize, maximize, close, bar, edge and inside are where they belong: $parts" ("$parts" -eq '8 9 20 2 12 1')
  Move-Mouse $h ($in.W - 23) 26
  Save-Screen "$Out\2-close-hover.png"
  Move-Mouse $h ($in.W - 69) 26
  Start-Sleep -Seconds 2
  Save-Screen "$Out\3-snap-layouts.png"
  Send-Click
  Say 'a click on the maximize button maximizes' $user32::IsZoomed($h)
  Save-Screen "$Out\4-maximized.png"
  Move-Mouse $h ((Get-Inside $h).W - 260) 26
  Send-Click 2
  Say 'a double click on the bar gives the size back' (-not $user32::IsZoomed($h))
  # The bar moves the window.
  $before = Get-Main $app
  Move-Mouse $h ($in.W - 220) 26
  $user32::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
  for ($i = 0; $i -lt 10; $i++) { $user32::mouse_event(1, -6, 4, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 30 }
  $user32::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 700
  $after = Get-Main $app
  Say "dragging the bar moves it by $($after.X - $before.X), $($after.Y - $before.Y)" ($after.X -lt $before.X -and $after.Y -gt $before.Y -and $after.W -eq $before.W)
  # Alt+3 answers a question, Alt+Up edits a queued message, Alt+B is for the shell, and F10 for its programs.
  foreach ($chord in (0x12, 0x33), (0x12, 0x26), (0x12, 0x42), (, 0x79)) {
    Send-Key $chord
    $open = Test-Menu
    Say "no menu after the keys $chord" (-not $open)
    if ($open) { Send-Key 0x1B }
  }
  Send-Key 0x12
  Save-Screen "$Out\5-menu.png"
  Say 'Alt alone opens the menu' (Test-Menu)
  Send-Key 0x1B
  Say 'and Escape closes it' (-not (Test-Menu))
  Send-Key 0x7A
  Save-Screen "$Out\6-full-screen.png"
  $full = Get-Inside $h
  Say "F11 fills the screen, $($full.W) x $($full.H)" ($full.W -gt $in.W)
  Send-Key 0x7A
  Say 'and again leaves it' ((Get-Inside $h).W -eq $in.W)
  Send-Key 0x11, 0x4B
  Save-Screen "$Out\7-palette.png"
  Send-Key 0x1B
  Set-Light 1
  Save-Screen "$Out\8-light.png"
  $user32::DwmGetWindowAttribute($h, 20, [ref]$dark, 4) | Out-Null
  Say 'it follows the system to light' ($dark -eq 0)
  Set-Light 0

  # A second start, and a link that Windows itself opens.
  $user32::ShowWindow($h, 6) | Out-Null
  Start-Sleep -Seconds 1
  $second = Start-Real '--port', '48731'
  Say 'a second start ends at once' ($second.WaitForExit(15000) -and $second.ExitCode -eq 0)
  Start-Sleep -Seconds 1
  Say 'and brings the window back' (-not $user32::IsIconic($h) -and $user32::GetForegroundWindow() -eq $h)
  $open = 'HKCU:\Software\Classes\bloodcode'
  New-Item -Path "$open\shell\open\command" -Force | Out-Null
  Set-ItemProperty -Path $open -Name 'URL Protocol' -Value ''
  Set-ItemProperty -Path "$open\shell\open\command" -Name '(default)' -Value "`"$exe`" `"%1`""
  $user32::ShowWindow($h, 6) | Out-Null
  Start-Process 'bloodcode://threads/nowhere/t-1'
  Start-Sleep -Seconds 4
  Save-Screen "$Out\9-link.png"
  Say 'a link brings the window back' (-not $user32::IsIconic($h))
  $all = @(Get-Process Bloodcode -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
  Say "one app runs, not $($all.Count)" ($all.Count -eq 1)

  # Its place and size after a restart.
  $before = Get-Main $app
  # The earlier drag can leave part of the window off a small display.
  $work = [System.Windows.Forms.Screen]::FromHandle($h).WorkingArea
  $before.X = [Math]::Max($work.Left, [Math]::Min($before.X, $work.Right - $before.W))
  $before.Y = [Math]::Max($work.Top, [Math]::Min($before.Y, $work.Bottom - $before.H))
  $user32::ShowWindow($h, 5) | Out-Null
  [BloodcodeTry.Win]::SetForegroundWindow($h) | Out-Null
  Move-Mouse $h ((Get-Inside $h).W - 23) 26
  Send-Click
  Say 'a click on its X ends the app' ($app.WaitForExit(30000) -and $app.ExitCode -eq 0)
  # Zoom changes the number of logical points in the view, never the saved window or the maximized frame.
  [IO.File]::WriteAllText("$Out\home\real\userdata\client-settings.json", '{"interfaceZoomLevel":0.5}')
  $app = Start-Real '--port', '48731'
  $again = Wait-For 'window' { Get-Main $app } 60 $app
  Start-Sleep -Seconds 3
  $again = Get-Main $app
  Say "it opens where it was: $($before.X), $($before.Y), $($before.W) x $($before.H), now $($again.X), $($again.Y), $($again.W) x $($again.H)" ([Math]::Abs($again.X - $before.X) -le 1 -and [Math]::Abs($again.Y - $before.Y) -le 1 -and [Math]::Abs($again.W - $before.W) -le 1 -and [Math]::Abs($again.H - $before.H) -le 1)
  $user32::ShowWindow($again.Handle, 3) | Out-Null
  Start-Sleep -Seconds 1
  $maximized = Get-Inside $again.Handle
  Stop-App $app
  $app = Start-Real '--port', '48731'
  Wait-For 'window' { Get-Main $app } 60 $app | Out-Null
  Start-Sleep -Seconds 3
  $h = (Get-Main $app).Handle
  Say 'maximized, it opens maximized' $user32::IsZoomed($h)
  $opened = Get-Inside $h
  Say 'startup zoom keeps the maximized client inside the work area' ($opened.W -eq $maximized.W -and $opened.H -eq $maximized.H)
  Stop-App $app

  # A link whose writer got options in beside it. The port is then the usual one too.
  $app = Start-Real '"bloodcode://threads/nowhere/t-1"', '--self-test', '""'
  $h = (Wait-For 'window' { Get-Main $app } 60 $app).Handle
  Start-Sleep -Seconds 3
  $cloaked = -1
  $user32::DwmGetWindowAttribute($h, 14, [ref]$cloaked, 4) | Out-Null
  $user32::ShowWindow($h, 6) | Out-Null
  $second = Start-Real @('--port', '48731')
  $ended = $second.WaitForExit(15000)
  Start-Sleep -Seconds 1
  Say 'options beside a link do not hide the app' ($cloaked -eq 0 -and $ended -and -not $user32::IsIconic($h))
  Stop-App $app
} finally {
  Get-Content -LiteralPath "$Out\app.err" -Tail 30 -ErrorAction SilentlyContinue
  if ($app -and -not $app.HasExited) { $app.Kill() }
  Remove-Item 'HKCU:\Software\Classes\bloodcode' -Recurse -ErrorAction SilentlyContinue
}
if ($script:faults) { throw "$($script:faults.Count) faults: $($script:faults -join '; ')" }
