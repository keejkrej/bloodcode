# The window on a screen that Windows shows at 150 %: its size, the parts of its bar, a click on each, and pictures of
# the demo's screens. A machine that offers no such screen says so, and nothing is checked.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
Add-Type -Namespace BloodcodeTry -Name Screen -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Mode {
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device;
  public ushort Spec, Driver, Size, Extra; public uint Fields; public int X, Y; public uint Turn, Fixed;
  public short Color, Duplex, YResolution, TTOption, Collate;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Form;
  public ushort LogPixels; public uint Bits, Width, Height, Flags, Rate, A, B, C, D, E, F, G, H;
}
[StructLayout(LayoutKind.Sequential)] public struct Edges { public int Left, Top, Right, Bottom; }
[StructLayout(LayoutKind.Sequential)] public struct Spot { public int X, Y; }
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string device, int n, ref Mode mode);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsW(ref Mode mode, uint flags);
[DllImport("user32.dll")] static extern bool SystemParametersInfoW(uint what, int n, IntPtr p, uint how);
[DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
[DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Edges edges);
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Spot at);
[DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr more);
static Mode New() { var m = new Mode(); m.Size = (ushort)Marshal.SizeOf(typeof(Mode)); return m; }
public static string Now() { var m = New(); return EnumDisplaySettingsW(null, -1, ref m) ? m.Width + "x" + m.Height : ""; }
public static bool Resize(uint w, uint h) {
  var m = New();
  for (int i = 0; EnumDisplaySettingsW(null, i, ref m); i++) if (m.Width == w && m.Height == h) return ChangeDisplaySettingsW(ref m, 0) == 0;
  return false;
}
// Steps from the scale Windows recommends, as its Settings do it.
public static bool Scale(int steps) { return SystemParametersInfoW(0x009F, steps, IntPtr.Zero, 1); }
'@
$screen = [BloodcodeTry.Screen]
$screen::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$was = $screen::Now()
$larger = $false
foreach ($size in (1920, 1080), (1920, 1200), (1600, 1200), (1600, 900)) { if ($screen::Resize($size[0], $size[1])) { $larger = $true; break } }
Write-Output "    the screen was $was, now $($screen::Now())"
$screen::Scale(2) | Out-Null
Start-Sleep -Seconds 3
. "$PSScriptRoot\lib\app.ps1"
$script:faults = @()
function Say([string]$What, [bool]$Ok) { if ($Ok) { Pass $What } else { Write-Output "FAIL $What"; $script:faults += $What } }
$app = $null
try {
  $exe = Join-Path $Package 'app\Bloodcode.exe'
  $app = Start-App $exe $Out 48781
  $window = Wait-For 'window' { Get-Windows $app | Where-Object { $_.Class -eq 'BloodUiWindowClass' } | Select-Object -First 1 } 60 $app
  Start-Sleep -Seconds 8
  $h = $window.Handle
  $k = $screen::GetDpiForWindow($h) / 96.0
  Save-Screen "$Out\window.png"
  if ($k -eq 1) { Write-Output 'This machine shows nothing larger than 100 %: not checked.'; Stop-App $app; exit 0 }
  $r = [BloodcodeTry.Screen+Edges]::new()
  $screen::GetClientRect($h, [ref]$r) | Out-Null
  $w = $r.Right / $k
  Say "at $($k * 100) % the window is $w x $($r.Bottom / $k) points" ($w -ge 900)
  function Get-At([double]$X, [double]$Y) { $at = [BloodcodeTry.Screen+Spot]@{ X = [int]($X * $k); Y = [int]($Y * $k) }; $screen::ClientToScreen($h, [ref]$at) | Out-Null; $at }
  $parts = foreach ($spot in ($w - 115), ($w - 69), ($w - 23), ($w - 230)) { $at = Get-At $spot 26; [int]$screen::SendMessageW($h, 0x0084, [IntPtr]::Zero, [IntPtr](($at.Y -shl 16) -bor ($at.X -band 0xFFFF))) }
  Say "minimize, maximize, close and bar are where they belong: $parts" ("$parts" -eq '8 9 20 2')
  $at = Get-At ($w - 69) 26
  $screen::SetCursorPos($at.X, $at.Y) | Out-Null
  Start-Sleep -Milliseconds 400
  foreach ($how in 2, 4) { $screen::mouse_event($how, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 80 }
  Start-Sleep -Seconds 2
  Save-Screen "$Out\maximized.png"
  Say 'a click on the maximize button maximizes' $screen::IsZoomed($h)
  $screen::GetClientRect($h, [ref]$r) | Out-Null
  $w = $r.Right / $k
  $at = Get-At ($w - 23) 26
  $screen::SetCursorPos($at.X, $at.Y) | Out-Null
  Start-Sleep -Milliseconds 400
  foreach ($how in 2, 4) { $screen::mouse_event($how, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 80 }
  Say 'a click on its X ends the app' ($app.WaitForExit(30000) -and $app.ExitCode -eq 0)

  # The demo's screens, for people to look at.
  $shots = (New-Item -ItemType Directory -Force -Path "$Out\demo").FullName
  Save-Orange "$shots\drop.png"
  $env:BLOODCODE_TEST_SEEN = '1'
  $app = Start-Process -FilePath $exe -ArgumentList '--self-test', "`"$shots`"", '--base-dir', "`"$Out\home\demo`"" -PassThru -RedirectStandardOutput "$Out\demo.out" -RedirectStandardError "$Out\demo.log"
  $null = $app.Handle
  for ($i = 1; $i -le 40 -and -not $app.HasExited; $i++) { Start-Sleep -Milliseconds 700; try { Save-Screen ("$shots\{0:d2}.png" -f $i) } catch { Write-Output "no picture: $_" } }
  if (-not $app.WaitForExit(60000)) { Show-Stacks $app; $app.Kill(); $app.WaitForExit(); Say 'the self-test ends' $false }
  $told = @(Get-Content -LiteralPath "$Out\demo.log")
  $told | Write-Output
  Say 'the self-test at this scale' (-not ($told -match '^FAIL') -and @($told -match '^ok ').Count -ge 19)
} finally {
  $env:BLOODCODE_TEST_SEEN = $null
  if ($app -and -not $app.HasExited) { $app.Kill() }
  $screen::Scale(0) | Out-Null
  if ($larger) { $old = $was -split 'x'; $screen::Resize($old[0], $old[1]) | Out-Null }
}
if ($script:faults) { throw "$($script:faults.Count) faults: $($script:faults -join '; ')" }
