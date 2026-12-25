# What the checks beside this folder share. Dot-source it: . "$PSScriptRoot\lib\app.ps1"
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
if (-not ('BloodcodeTry.Win' -as [type])) {
  Add-Type -Namespace BloodcodeTry -Name Win -MemberDefinition @'
public struct Edges { public int Left, Top, Right, Bottom; }
public delegate bool Each(IntPtr window, IntPtr data);
[DllImport("user32.dll")] public static extern bool EnumWindows(Each each, IntPtr data);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Edges edges);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr window, System.Text.StringBuilder text, int size);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr window, System.Text.StringBuilder text, int size);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
public static System.Collections.Generic.List<IntPtr> Of(uint wanted) {
  var found = new System.Collections.Generic.List<IntPtr>();
  EnumWindows((w, d) => { uint p; GetWindowThreadProcessId(w, out p); if (p == wanted && IsWindowVisible(w)) found.Add(w); return true; }, IntPtr.Zero);
  return found;
}
'@
  [BloodcodeTry.Win]::SetProcessDPIAware() | Out-Null
}
# No graphics card here: Direct3D's software renderer, whatever the machine has.
$env:BLOOD_UI_FORCE_WARP = '1'

function Pass([string]$What) { Write-Output "ok  $What" }

# Runs the app in one of its command-line modes. Returns ExitCode, Out and Err; ends it after $Seconds.
function Invoke-App([string]$App, [string[]]$Arguments, [string]$Out, [int]$Seconds = 120) {
  $name = Join-Path $Out ('run-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  $line = ($Arguments | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } }) -join ' '
  $p = Start-Process -FilePath $App -ArgumentList $line -PassThru -RedirectStandardOutput "$name.out" -RedirectStandardError "$name.err"
  $null = $p.Handle # Without it, Windows PowerShell forgets the exit code.
  if (-not $p.WaitForExit($Seconds * 1000)) { $p.Kill(); throw "'$line' did not end within $Seconds seconds." }
  $p.WaitForExit()
  $result = [pscustomobject]@{ ExitCode = $p.ExitCode; Out = [IO.File]::ReadAllText("$name.out"); Err = [IO.File]::ReadAllText("$name.err") }
  Remove-Item "$name.out", "$name.err"
  $result
}

# The app in a home and an account folder of its own: the settings of this machine stay out of it.
function Start-App([string]$App, [string]$Out, [int]$Port, [string[]]$More = @()) {
  $user = Join-Path $Out 'user'
  $home_ = Join-Path $Out 'home'
  New-Item -ItemType Directory -Force -Path $user | Out-Null
  $saved = $env:USERPROFILE
  $env:USERPROFILE = $user
  try {
    $p = Start-Process -FilePath $App -ArgumentList (@('--base-dir', "`"$home_`"", '--port', "$Port") + $More) -PassThru `
      -RedirectStandardOutput (Join-Path $Out 'app.out') -RedirectStandardError (Join-Path $Out 'app.err')
    $null = $p.Handle
  } finally { $env:USERPROFILE = $saved }
  $p
}

# Tries $Test each half second until it returns something, for as long as $Process lives.
function Wait-For([string]$What, [scriptblock]$Test, [int]$Seconds = 60, $Process = $null) {
  $end = [DateTime]::UtcNow.AddSeconds($Seconds)
  while ([DateTime]::UtcNow -lt $end) {
    $value = & $Test
    if ($value) { return $value }
    if ($Process -and $Process.HasExited) { throw "The app ended with exit code $($Process.ExitCode) while waiting for $What." }
    Start-Sleep -Milliseconds 500
  }
  throw "No $What within $Seconds seconds."
}

function Get-Windows($Process) {
  foreach ($w in [BloodcodeTry.Win]::Of([uint32]$Process.Id)) {
    $title = [Text.StringBuilder]::new(256); $class = [Text.StringBuilder]::new(256)
    [BloodcodeTry.Win]::GetWindowTextW($w, $title, 256) | Out-Null
    [BloodcodeTry.Win]::GetClassNameW($w, $class, 256) | Out-Null
    $r = [BloodcodeTry.Win+Edges]::new()
    [BloodcodeTry.Win]::GetWindowRect($w, [ref]$r) | Out-Null
    [pscustomobject]@{ Handle = $w; Title = "$title"; Class = "$class"; X = $r.Left; Y = $r.Top; W = $r.Right - $r.Left; H = $r.Bottom - $r.Top }
  }
}

# A picture of the whole desktop as it is on the screen.
function Save-Screen([string]$Path) {
  $area = [Windows.Forms.SystemInformation]::VirtualScreen
  $picture = [Drawing.Bitmap]::new($area.Width, $area.Height)
  $g = [Drawing.Graphics]::FromImage($picture)
  try { $g.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size); $picture.Save($Path, [Drawing.Imaging.ImageFormat]::Png) }
  finally { $g.Dispose(); $picture.Dispose() }
}

# The file the self-test lets go over the window, orange so that swapped colors are seen.
function Save-Orange([string]$Path) {
  $sheet = [Drawing.Bitmap]::new(300, 200)
  $ink = [Drawing.Graphics]::FromImage($sheet)
  $ink.Clear([Drawing.Color]::FromArgb(240, 120, 20))
  $ink.Dispose()
  $sheet.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
  $sheet.Dispose()
}

# How many different colors a grid over a part of a picture has: an empty or black window has one or two.
function Measure-Colors([string]$Path, $Window = $null) {
  $picture = [Drawing.Bitmap]::new($Path)
  try {
    $x = 0; $y = 0; $w = $picture.Width; $h = $picture.Height
    if ($Window) { $x = [Math]::Max(0, $Window.X); $y = [Math]::Max(0, $Window.Y); $w = [Math]::Min($Window.W, $w - $x); $h = [Math]::Min($Window.H, $h - $y) }
    $seen = @{}
    for ($i = 2; $i -lt 100; $i++) { for ($j = 2; $j -lt 100; $j++) {
      $seen[$picture.GetPixel($x + [int](($w - 1) * $i / 100), $y + [int](($h - 1) * $j / 100)).ToArgb()] = $true
    } }
    $seen.Count
  } finally { $picture.Dispose() }
}

# Closes the window as the taskbar does; 30-shell.ps1 clicks the X itself. The app and its server must then end by themselves.
# What a process that hangs is waiting for, where the machine has a debugger.
function Show-Stacks($Process) {
  $Process.Refresh()
  $Process.Threads | ForEach-Object { "thread $($_.Id) $($_.ThreadState) $($_.WaitReason)" }
  $cdb = "${env:ProgramFiles(x86)}\Windows Kits\10\Debuggers\x64\cdb.exe"
  $lldb = "$env:ProgramFiles\LLVM\bin\lldb.exe"
  if (Test-Path $cdb) { & $cdb -pv -p $Process.Id -c '~*k 40; lm m Bloodcode; qd' 2>&1 | Select-Object -Last 260 }
  elseif (Test-Path $lldb) { & $lldb --batch -p $Process.Id -o 'bt all' -o 'image list Bloodcode.exe' -o detach 2>&1 | Select-Object -Last 260 }
  else { 'no debugger here' }
}

function Stop-App($Process, [int]$Seconds = 30) {
  foreach ($w in Get-Windows $Process) { [BloodcodeTry.Win]::PostMessageW($w.Handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
  if (-not $Process.WaitForExit($Seconds * 1000)) { throw "The app did not end within $Seconds seconds of closing its window." }
}

function Get-Leftovers([string]$Folder) {
  @(Get-Process | Where-Object { try { $_.Path -and $_.Path.StartsWith($Folder, [StringComparison]::OrdinalIgnoreCase) } catch { $false } })
}
