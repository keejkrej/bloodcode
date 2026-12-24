# A click on a notification starts the app anew with nothing but the link. It must reach the window that showed the
# notification, also when that one has a Bloodcode home of its own, and leave the usual home alone.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
Add-Type -Namespace BloodcodeTry -Name Door -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string kind, string name);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int how);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
'@
$exe = Join-Path $Package 'app\Bloodcode.exe'

# The self-test shows one for a moment, under a name of its own. PowerShell 7 cannot ask Windows for it.
$seen = "$Out\notification.xml"
$shots = (New-Item -ItemType Directory -Force -Path "$Out\home\self-test").FullName
Save-Screen "$shots\drop.png"
$look = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes(@"
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
for (`$i = 0; `$i -lt 900; `$i++) {
  try { `$all = @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('Bloodcode.Test')) } catch { `$all = @() }
  if (`$all) { `$all[0].Content.GetXml() | Set-Content -LiteralPath '$seen' -Encoding UTF8; exit 0 }
  Start-Sleep -Milliseconds 100
}
"@)))
$null = $look.Handle
$test = Start-Process -FilePath $exe -ArgumentList '--self-test', "`"$shots`"", '--base-dir', "`"$shots`"" -PassThru -RedirectStandardOutput "$Out\self-test.out" -RedirectStandardError "$Out\self-test.log"
$null = $test.Handle
if (-not $look.WaitForExit(100000)) { $look.Kill() }
if (-not $test.HasExited) { $test.Kill() }
$test.WaitForExit()
if (-not (Test-Path -LiteralPath $seen)) { Get-Content -LiteralPath "$Out\self-test.log"; throw 'Windows was shown no notification.' }
$launch = ([xml](Get-Content -LiteralPath $seen -Raw -Encoding UTF8)).toast.launch
if ($launch -notmatch '^bloodcode://threads/[^?]+\?app=Bloodcode-[0-9a-f]{16}$') { throw "The notification does not say which app showed it: $launch" }
Pass "a notification opens $launch"

$app = Start-App $exe $Out 48761
$user = Join-Path $Out 'user'
$click = $null
# As Windows does it: without the options, and without the environment, of the app that is open.
function Open-Link([string]$Link) {
  $saved = $env:USERPROFILE
  $env:USERPROFILE = $user
  try { $p = Start-Process -FilePath $exe -ArgumentList "`"$Link`"" -PassThru } finally { $env:USERPROFILE = $saved }
  $null = $p.Handle
  $p
}
try {
  $window = Wait-For 'window' { Get-Windows $app | Where-Object { $_.W -gt 300 -and $_.H -gt 200 } | Select-Object -First 1 } 60 $app
  # The self-test has ended, so the only app is this one.
  $door = [BloodcodeTry.Door]::FindWindowExW([IntPtr](-3), [IntPtr]::Zero, 'BloodcodeDoor', [NullString]::Value)
  $name = [Text.StringBuilder]::new(256)
  [BloodcodeTry.Win]::GetWindowTextW($door, $name, 256) | Out-Null
  if ("$name" -notmatch '^Bloodcode-[0-9a-f]{16}$') { throw "Unexpected name of the running app: $name" }
  Start-Sleep -Seconds 5
  [BloodcodeTry.Door]::ShowWindow($window.Handle, 6) | Out-Null
  Wait-For 'minimized window' { [BloodcodeTry.Door]::IsIconic($window.Handle) } 10 $app | Out-Null
  $click = Open-Link "bloodcode://threads/here/none?app=$name"
  if (-not $click.WaitForExit(30000)) { throw 'The clicked link opened a second app.' }
  Wait-For 'window back on the screen' { -not [BloodcodeTry.Door]::IsIconic($window.Handle) } 10 $app | Out-Null
  Start-Sleep -Seconds 1
  Save-Screen "$Out\clicked.png"
  if (Test-Path -LiteralPath "$user\.bloodcode") { throw 'The click touched the usual home.' }
  Pass 'a click brings the app of another home forward'
  Stop-App $app

  $click = Open-Link "bloodcode://threads/here/none?app=$name"
  $box = Wait-For 'message' { Get-Windows $click | Where-Object { $_.Class -eq '#32770' } | Select-Object -First 1 } 20 $click
  Save-Screen "$Out\ended.png"
  [BloodcodeTry.Win]::PostMessageW($box.Handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  if (-not $click.WaitForExit(10000)) { throw 'The message did not close.' }
  if (Test-Path -LiteralPath "$user\.bloodcode") { throw 'The click opened the usual home.' }
  Pass 'after that app ended, a click says so and opens no other home'
} finally {
  foreach ($p in @($app, $click)) { if ($p -and -not $p.HasExited) { $p.Kill() } }
}
