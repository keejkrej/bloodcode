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
Remove-Item "$Out\secrets-check.*" -ErrorAction SilentlyContinue

# ---- The app's own check in a window that is seen, with the demo's data
$shots = (New-Item -ItemType Directory -Force -Path (Join-Path $Out 'self-test')).FullName
# The file it lets go over the window, orange so that swapped colors are seen.
$sheet = [Drawing.Bitmap]::new(300, 200)
$ink = [Drawing.Graphics]::FromImage($sheet)
$ink.Clear([Drawing.Color]::FromArgb(240, 120, 20))
$ink.Dispose()
$sheet.Save("$shots\drop.png", [Drawing.Imaging.ImageFormat]::Png)
$sheet.Dispose()
$env:BLOODCODE_TEST_SEEN = '1'
$p = Start-Process -FilePath $exe -ArgumentList '--self-test', "`"$shots`"", '--base-dir', "`"$Out\home\self-test`"" -PassThru -RedirectStandardOutput "$Out\self-test.out" -RedirectStandardError "$Out\self-test.log"
$null = $p.Handle
for ($i = 1; $i -le 60 -and -not $p.HasExited; $i++) { Start-Sleep -Milliseconds 800; if ($i -le 16) { try { Save-Screen ("$shots\screen-{0:d2}.png" -f $i) } catch { Write-Output "no picture: $_" } } }
$env:BLOODCODE_TEST_SEEN = $null
if (-not $p.HasExited) { $p.Kill(); Say 'the self-test ends' $false }
$p.WaitForExit()
$told = @(Get-Content -LiteralPath "$Out\self-test.log")
$told | Write-Output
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
  Send-Key 0x12
  Save-Screen "$Out\5-menu.png"
  Send-Key 0x1B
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
  Stop-App $app
  Say 'its X ends the app' ($app.ExitCode -eq 0)
  $app = Start-Real '--port', '48731'
  $again = Wait-For 'window' { Get-Main $app } 60 $app
  Start-Sleep -Seconds 3
  $again = Get-Main $app
  Say "it opens where it was: $($before.X), $($before.Y), $($before.W) x $($before.H), now $($again.X), $($again.Y), $($again.W) x $($again.H)" ([Math]::Abs($again.X - $before.X) -le 1 -and [Math]::Abs($again.Y - $before.Y) -le 1 -and [Math]::Abs($again.W - $before.W) -le 1 -and [Math]::Abs($again.H - $before.H) -le 1)
  $user32::ShowWindow($again.Handle, 3) | Out-Null
  Start-Sleep -Seconds 1
  Stop-App $app
  $app = Start-Real '--port', '48731'
  Wait-For 'window' { Get-Main $app } 60 $app | Out-Null
  Start-Sleep -Seconds 3
  Say 'maximized, it opens maximized' $user32::IsZoomed((Get-Main $app).Handle)
  Stop-App $app
} finally {
  Get-Content -LiteralPath "$Out\app.err" -Tail 30 -ErrorAction SilentlyContinue
  if ($app -and -not $app.HasExited) { $app.Kill() }
  Remove-Item 'HKCU:\Software\Classes\bloodcode' -Recurse -ErrorAction SilentlyContinue
}
if ($script:faults) { throw "$($script:faults.Count) faults: $($script:faults -join '; ')" }
