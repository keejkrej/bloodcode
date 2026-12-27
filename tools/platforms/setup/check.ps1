# Installs, opens, updates and uninstalls Bloodcode with the real installer, under the current account.
# usage: check.ps1 SETUP_EXE [OUT_DIR] [-Previous OLDER_SETUP_EXE]
# Only on a machine to throw away, such as a CI runner without Bloodcode. With -Previous it begins with an update of
# what that one installed, else with what SETUP_EXE installed. It makes a local group, which needs an administrator.
param([Parameter(Mandatory)][string]$Setup, [string]$Out = (Join-Path ([IO.Path]::GetTempPath()) 'bloodcode-setup-check'), [string]$Previous = '')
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
Add-Type -Namespace BloodcodeCheck -Name Dialog -MemberDefinition @'
public delegate bool Each(IntPtr window, IntPtr data);
[DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, Each each, IntPtr data);
[DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
[DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
[DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, System.Text.StringBuilder text, int size);
public static string Words(IntPtr window) { // what is written in it
  var all = new System.Text.StringBuilder();
  EnumChildWindows(window, (w, d) => { if (IsWindowVisible(w)) { var t = new System.Text.StringBuilder(2000); GetWindowTextW(w, t, 2000); all.Append(t).Append('\n'); } return true; }, IntPtr.Zero);
  return all.ToString();
}
public static bool Press(IntPtr window, string name) {
  bool done = false;
  EnumChildWindows(window, (w, d) => {
    var t = new System.Text.StringBuilder(200); GetWindowTextW(w, t, 200);
    if (done || t.ToString().Replace("&", "").Trim(' ', '<', '>') != name || !IsWindowVisible(w) || !IsWindowEnabled(w)) return true;
    done = PostMessageW(window, 0x0111, (IntPtr)GetDlgCtrlID(w), w); // WM_COMMAND, as a click sends
    return !done;
  }, IntPtr.Zero);
  return done;
}
'@
# Opens an installer or uninstaller that a person would see.
function Open-Setup([string]$Path, [string]$Arguments = ' ') { $p = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru; $null = $p.Handle; $p }
# Waits for one of its windows that says $Words, and presses a button there. $Picture is kept of it.
function Answer($Process, [string]$Words, [string]$Button, [string]$Picture = '') {
  $window = Wait-For "window that says '$Words'" { Get-Windows $Process | Where-Object { [BloodcodeCheck.Dialog]::Words($_.Handle) -match $Words } | Select-Object -First 1 } 180 $Process
  if ($Picture) { Start-Sleep -Milliseconds 700; Save-Screen "$Out\$Picture.png" }
  Wait-For "button '$Button'" { [BloodcodeCheck.Dialog]::Press($window.Handle, $Button) } 180 $Process | Out-Null
}
# Where it stops without having changed anything.
function Close-Refused($Process) {
  Answer $Process 'still running, so nothing was' 'OK'
  $end = [DateTime]::UtcNow.AddSeconds(30)
  while (-not $Process.WaitForExit(500)) {
    if ([DateTime]::UtcNow -gt $end) { Save-Screen "$Out\stuck.png"; throw 'The installer did not close.' }
    foreach ($w in @(Get-Windows $Process)) { foreach ($b in 'Yes', 'Close', 'Cancel') { if ([BloodcodeCheck.Dialog]::Press($w.Handle, $b)) { break } } }
  }
  if ($Process.ExitCode -ne 2) { throw "Expected exit code 2, got $($Process.ExitCode)." }
}
function Get-Json([string]$Path) { Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json }
function Get-ServiceState([string]$Folder) {
  $id = (Get-Json "$Folder\userdata\server-runtime.json").pid
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  [pscustomobject]@{ Version = (Get-Json "$Folder\runtime\service-state.json").activeVersion; Pid = $id; Path = $(if ($p) { $p.Path }); Started = $(if ($p) { $p.StartTime }) }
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
# As the elevated sandbox of Codex 0.180 does it for nearly every folder in the user's: a local group of its own may
# read it and all below. It adds the rule again whenever it is not there.
$group = 'CodexSandboxUsers'
# Somebody else who may read the home, such as a second person on the computer. This one has only a number.
$second = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-111111111-222222222-333333333-4444')
function Add-Readers([string]$Path = $base) {
  $item = Get-Item -LiteralPath $Path -Force
  $acl = $item.GetAccessControl('Access')
  foreach ($rule in Get-Strangers $Path) { $acl.PurgeAccessRules($rule.IdentityReference) }
  $item.SetAccessControl($acl)
  foreach ($account in [Security.Principal.NTAccount]::new($env:COMPUTERNAME, $group), $second) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account, 'ReadAndExecute', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  }
  $item.SetAccessControl($acl)
  if (@(Get-Strangers $Path).Count -ne 2) { throw "The rules did not get onto $Path." }
}
# Accounts other than the user, the system and administrators that a path lets in. S-1-15 is a kind of program.
function Get-Strangers([string]$Path) {
  $sid = [Security.Principal.SecurityIdentifier]
  $own = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544'
  @((Get-Acl -LiteralPath $Path).GetAccessRules($true, $true, $sid) | Where-Object {
    $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $own -and $_.IdentityReference.Value -notlike 'S-1-15-*' })
}
# What is in here, and only that, may be read by agents in Codex's sandbox.
$agentFolders = "$base\userdata\attachments", "$base\userdata\browser-artifacts"
function Get-Secrets {
  $all = @('userdata', 'runtime', 'caches' | ForEach-Object { "$base\$_" } | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object {
    Get-Item -LiteralPath $_ -Force; Get-ChildItem -LiteralPath $_ -Recurse -Force -ErrorAction SilentlyContinue }) | ForEach-Object { $_.FullName }
  $secrets = @($all) + @("$base\service.env" | Where-Object { Test-Path -LiteralPath $_ })
  foreach ($path in "$base\userdata\statev2.sqlite", "$base\userdata\secrets\server-signing-key.bin", "$base\service.env", "$($agentFolders[0])\note.txt") { if ($path -notin $secrets) { throw "$path is not there to be checked." } }
  $secrets
}
# As 0.1.2 and older left it: what they made takes over who may read the home. Whatever version was there before this
# one, the repair starts from there.
function Set-OldAccess {
  foreach ($path in Get-Secrets) {
    $item = Get-Item -LiteralPath $path -Force
    $acl = $item.GetAccessControl('Access')
    $acl.SetAccessRuleProtection($false, $false)
    foreach ($rule in @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]))) { $acl.PurgeAccessRules($rule.IdentityReference) }
    $item.SetAccessControl($acl)
  }
}
function Assert-Open {
  $secrets = @(Get-Secrets)
  $closed = @($secrets | Where-Object { (Test-Path -LiteralPath $_) -and @(Get-Strangers $_).Count -ne 2 })
  if ($closed) { throw "Not open to others, so their repair would not be checked: $($closed -join ', ')" }
  Write-Output "    all $($secrets.Count) files and folders with secrets are open to others before the update"
}
function Assert-Private([string]$When) {
  $agents = [Security.Principal.NTAccount]::new($env:COMPUTERNAME, $group).Translate([Security.Principal.SecurityIdentifier]).Value
  $secrets = @(Get-Secrets)
  $shared = @($secrets | Where-Object {
    $inside = $_ -in $agentFolders -or $_ -like "$($agentFolders[0])\*" -or $_ -like "$($agentFolders[1])\*"
    (Test-Path -LiteralPath $_) -and @(Get-Strangers $_ | Where-Object { -not $inside -or $_.IdentityReference.Value -ne $agents -or "$($_.FileSystemRights)" -ne 'ReadAndExecute, Synchronize' }) })
  if ($shared) { throw "Others can read this ${When}: $($shared -join ', ')" }
  foreach ($path in $base, "$base\worktrees", $agentFolders[0], "$($agentFolders[0])\note.txt") {
    if ($agents -notin @(Get-Strangers $path | ForEach-Object { $_.IdentityReference.Value })) { throw "Agents in a sandbox lost their access to $path." }
  }
  Pass "$When nobody else can read any of $($secrets.Count) files and folders with secrets, and sandboxed agents keep the worktrees and attached files"
}
function Assert-Uninstalled {
  foreach ($path in @($bin, $link, $key, $links, $task, 'HKCU:\Software\Classes\AppUserModelId\Bloodcode')) { if (Test-Path -LiteralPath $path) { throw "Left behind by the uninstaller: $path" } }
  if (Get-ChildItem -LiteralPath $base -Force -Filter '.install*') { throw 'The uninstaller left a previous program behind.' }
  if (-not (Test-Path -LiteralPath (Join-Path $base 'userdata'))) { throw 'The uninstaller removed the user data.' }
  if (Test-Page) { throw 'A server still answers.' }
}

try {
  New-LocalGroup -Name $group -Description 'Made by a check of Bloodcode' | Out-Null
  if (-not $Previous) { Write-Output 'not checked: an update of an earlier version, which needs -Previous'; $Previous = $Setup }
  Run $Previous @('/S')
  $app = Open-Installed $link '0-previous'
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Set-Content -LiteralPath "$base\service.env" -Value 'MY_KEY=made-up' -Encoding ASCII
  Set-Content -LiteralPath "$($agentFolders[0])\note.txt" -Value 'attached' -Encoding ASCII
  $older = [version](Get-Item -LiteralPath $Previous).VersionInfo.ProductVersion
  Add-Readers
  # Only a version from before the repair leaves this by itself. After a newer one it is made here.
  if ($older -ge [version]'0.1.3') { Set-OldAccess }
  Assert-Open
  if ($older -lt [version]'0.1.3') { Run $Previous @('/S') 2; Write-Output "    the installer of $older refuses that" }
  Run $Setup @('/S')
  Assert-Private "after an update of $older"
  Add-Readers
  Run $Setup @('/S')
  Assert-Private 'after the next update, with the rules there again,'
  $app = Open-Installed $link '0-updated'
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Assert-Private 'after the updated app has run'

  # Codex's sandbox set up only after Bloodcode, while it runs: its group is new, and nothing of it is in the home.
  Remove-LocalGroup -Name $group
  Run $Setup @('/S')
  if (Get-Strangers "$($agentFolders[0])\note.txt") { throw 'Others can read an attached file without a sandbox.' }
  $app = Open-Installed $link '0-before-sandbox'
  if (Get-Strangers "$($agentFolders[0])\note.txt") { throw 'The app let others read an attached file.' }
  New-LocalGroup -Name $group -Description 'Made by a check of Bloodcode' | Out-Null
  Wait-For "access of the new group to attached files" { Get-Strangers "$($agentFolders[0])\note.txt" } 30 $app | Out-Null
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Add-Readers
  Assert-Private "after Codex's sandbox was set up with the app open"

  # Somebody starts afresh: the app is the first to make the folders again, before its server runs.
  Remove-Item -LiteralPath "$base\userdata" -Recurse -Force
  $app = Open-Installed $link '0-afresh'
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Set-Content -LiteralPath "$($agentFolders[0])\note.txt" -Value 'attached' -Encoding ASCII
  foreach ($path in "$base\userdata", "$base\userdata\secrets") { if (-not (Get-Acl -LiteralPath $path).AreAccessRulesProtected) { throw "The app made $path open to who may read the home." } }
  Assert-Private 'after the app made its data folder anew'
  # The same in a folder of the user's choice, which no installer looks after.
  $around = (New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA 'bloodcode-setup-check-around')).FullName
  Add-Readers $around
  $p = Start-Process -FilePath $appPath -ArgumentList '--base-dir', "`"$around\home`"" -PassThru
  $null = $p.Handle
  Wait-For 'answer of the server for another home' { Test-Page } 90 $p | Out-Null
  Wait-For 'its folder for attached files' { Get-Strangers "$around\home\userdata\attachments" } 30 $p | Out-Null
  Stop-App $p
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  if (@(Get-Strangers "$around\home").Count -ne 2) { throw 'The home does not take over who may read the folder around it.' }
  $shared = @(Get-ChildItem -LiteralPath "$around\home\userdata", "$around\home\caches" -Recurse -Force | ForEach-Object { $_.FullName }) + "$around\home\userdata", "$around\home\caches" |
    Where-Object { $_ -notlike "$around\home\userdata\attachments*" -and $_ -notlike "$around\home\userdata\browser-artifacts*" -and (Get-Strangers $_) }
  if ($shared) { throw "Others can read this in a home that the app made: $($shared -join ', ')" }
  if (Get-Strangers "$around\home\userdata\attachments" | Where-Object { $_.IdentityReference -eq $second }) { throw 'A second person can read attached files.' }
  Remove-Item -LiteralPath $around -Recurse -Force
  Pass 'folders with secrets that the app makes itself are private too, in the usual home and in another'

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

  Add-Readers
  Run $Setup @('/S')
  if (-not $app.HasExited -or (Get-Leftovers $bin)) { throw 'The update left the old app running.' }
  Assert-Private 'after an update with the app open'
  Pass 'an update closes the open app first'

  $app = Open-Installed $link '2-before-questions'
  $created = (Get-Item -LiteralPath $bin).CreationTimeUtc
  $p = Open-Setup $Setup
  Answer $p 'Bloodcode is open' 'Cancel' '3-asks'
  Close-Refused $p
  if ($app.HasExited -or -not (Test-Page) -or (Get-Item -LiteralPath $bin).CreationTimeUtc -ne $created) { throw 'An installer that was cancelled ended or replaced the app.' }
  Pass 'the installer asks before it closes the app, and Cancel changes nothing'
  $p = Open-Setup $Setup
  Answer $p 'Bloodcode is open' 'OK'
  # The page with the progress stays until Next.
  Answer $p 'Complete' 'Next' '4-progress'
  Answer $p 'Open Bloodcode' 'Finish' '5-finish'
  if (-not $p.WaitForExit(30000) -or $p.ExitCode -ne 0) { throw 'The installer did not end well.' }
  if (-not $app.HasExited -or (Get-Item -LiteralPath $bin).CreationTimeUtc -eq $created) { throw 'The installer did not replace the app.' }
  $app = Wait-For 'app opened by the finish page' { Get-App } 30
  $null = $app.Handle
  Wait-For 'answer of its server' { Test-Page } 90 $app | Out-Null
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Pass 'with OK it closes the app, updates it, and its last page opens the new one'

  # What the version for the browser had left, with its server in a console window.
  Set-Content -LiteralPath "$support\Bloodcode.cmd" -Value "@echo off`r`n`"%USERPROFILE%\.bloodcode\bin\bloodcode.exe`" serve`r`npause" -Encoding ASCII
  Set-Content -LiteralPath "$support\bloodcode.ico" -Value 'icon' -Encoding ASCII
  $old = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
  $old.TargetPath = "$support\Bloodcode.cmd"
  $old.Save()
  Remove-Item -LiteralPath $links -Recurse
  $console = Start-Process -FilePath cmd.exe -ArgumentList "/c `"$support\Bloodcode.cmd`"" -PassThru -WindowStyle Minimized
  $null = $console.Handle
  Wait-For 'answer of a server started by hand' { Test-Page } 90 $console | Out-Null
  $server = @(Get-Leftovers $bin)[0]
  $null = $server.Handle
  $before = (Get-Item -LiteralPath $bin).CreationTimeUtc
  Run $Setup @('/S') 2
  if ($server.HasExited -or (Get-Item -LiteralPath $bin).CreationTimeUtc -ne $before) { throw 'A silent update ended or replaced a server that somebody started.' }
  Pass 'a silent update refuses while a server started by hand runs'
  $p = Open-Setup $Setup
  Answer $p 'Bloodcode is open' 'OK'
  Answer $p 'End it now' 'No' '6-end-it'
  Close-Refused $p
  if ($server.HasExited -or $console.HasExited -or (Get-Item -LiteralPath $bin).CreationTimeUtc -ne $before) { throw 'The installer ended or replaced a server without a yes.' }
  $p = Open-Setup $Setup
  Answer $p 'Bloodcode is open' 'OK'
  Answer $p 'End it now' 'Yes'
  Answer $p 'Complete' 'Next'
  if (-not $server.HasExited -or -not $console.WaitForExit(5000)) { throw 'The old server or its console window is still there.' }
  Answer $p 'Open Bloodcode' 'Finish'
  if (-not $p.WaitForExit(30000) -or $p.ExitCode -ne 0) { throw 'The installer did not end well.' }
  $app = Wait-For 'app opened by the finish page' { Get-App } 30
  $null = $app.Handle
  Wait-For 'answer of its server' { Test-Page } 90 $app | Out-Null
  Pass 'it ends a server started by hand, and its console window, only after a second yes'
  $target = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath
  if ($target -ne $appPath -or (Test-Path -LiteralPath "$support\Bloodcode.cmd") -or (Test-Path -LiteralPath "$support\bloodcode.ico") -or -not (Test-Path -LiteralPath $links)) {
    throw 'The version for the browser did not become the app.'
  }
  Pass 'an installation for the browser becomes the app'

  $p = Open-Setup "$support\uninstall.exe" "_?=$support"
  Answer $p 'Uninstall Bloodcode' 'Uninstall' '7-uninstall'
  Answer $p 'Bloodcode is open' 'Cancel'
  Close-Refused $p
  if ($app.HasExited -or -not (Test-Path -LiteralPath $key)) { throw 'An uninstaller that was cancelled ended or removed the app.' }
  $p = Open-Setup "$support\uninstall.exe" "_?=$support"
  Answer $p 'Uninstall Bloodcode' 'Uninstall'
  Answer $p 'Bloodcode is open' 'OK'
  Answer $p 'Complete' 'Close'
  if (-not $p.WaitForExit(30000) -or $p.ExitCode -ne 0) { throw 'The uninstaller did not end well.' }
  if (-not $app.HasExited) { throw 'The uninstaller left the app open.' }
  Assert-Uninstalled
  Pass 'the uninstaller asks the same, and with OK removes the app that was open'
  Run $Setup @('/S')

  $app = Open-Installed 'bloodcode://new?prompt=hello' '8-link'
  Stop-App $app
  Wait-For 'end of its server' { -not (Get-Leftovers $bin) } 15 | Out-Null
  Pass 'a bloodcode:// link opens the app'

  $other = Join-Path $env:LOCALAPPDATA 'bloodcode-setup-check-home'
  & $program service install --base-dir $other 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'The background service for another home could not be installed.' }
  Wait-For 'answer of the service for another home' { Test-Page } 90 | Out-Null
  $was = Get-ServiceState $other
  foreach ($folder in 'userdata', 'userdata\secrets', 'caches', 'runtime') {
    if (-not (Get-Acl -LiteralPath "$other\$folder").AreAccessRulesProtected -or (Get-Strangers "$other\$folder")) { throw "The server made $folder open to who may read the home." }
  }
  Pass 'folders with secrets that the server makes itself are private too'
  Run $Setup @('/S') 3
  Run "$support\uninstall.exe" @('/S', "_?=$support")
  if (Test-Path -LiteralPath $bin) { throw 'The uninstaller left the program behind.' }
  $is = Get-ServiceState $other
  if (-not $was.Path -or "$is" -ne "$was" -or -not (Test-Page) -or -not (Test-Path -LiteralPath $task)) { throw "The service for another home changed: $was, then $is." }
  Pass 'a service for another home is left alone, and an update says so by its exit code'
  Run $Setup @('/S') 3
  & $program service uninstall --base-dir $other 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $task)) { throw 'The service for another home could not be removed.' }
  if (Test-Page) { throw 'The removed service still answers.' }
  Remove-Item -LiteralPath $other -Recurse -Force

  # An older build: the same program with other bytes at its end, which Windows does not read but its digest covers.
  $file = [IO.File]::Open($program, 'Append')
  try { $file.Write([Text.Encoding]::ASCII.GetBytes('an older build..'), 0, 16) } finally { $file.Dispose() }
  & $program service install 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'The background service could not be installed.' }
  Wait-For 'answer of the background service' { Test-Page } 90 | Out-Null
  if ((Get-Content -LiteralPath "$base\service.env" -Raw) -notmatch 'MY_KEY=made-up[\s\S]*BLOODCODE_LAN' -or (Get-Strangers "$base\service.env")) { throw 'The server did not keep service.env private as it changed it.' }
  $was = Get-ServiceState $base
  $app = Open-Installed $link '9-with-service'
  if ((Get-ServiceState $base).Pid -ne $was.Pid -or @(Get-Leftovers $bin).Count -ne 1) {
    throw 'The app did not join the background service on the same home.'
  }
  Pass 'the app joins a background service instead of starting a server'
  Run $Setup @('/S')
  $is = Wait-For 'new server of the service' {
    # The server writes its file anew as it starts.
    try { $s = Get-ServiceState $base; if ($s.Path -and $s.Pid -ne $was.Pid -and (Test-Page)) { $s } } catch { $null }
  } 120
  Write-Output "    $($was.Version), process $($was.Pid)`n    $($is.Version), process $($is.Pid)"
  if ($is.Version -eq $was.Version -or $is.Path -notlike "$base\runtime\versions\$($is.Version)\*") { throw 'The service did not change to the new build.' }
  if (Get-Process -Id $was.Pid -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $was.Path }) { throw 'The server of the old build still runs.' }
  $new = (Get-FileHash -LiteralPath $program).Hash
  foreach ($copy in @($is.Path, "$base\runtime\launcher-blood\bloodcode.exe")) { if ((Get-FileHash -LiteralPath $copy).Hash -ne $new) { throw "Not the new program: $copy" } }
  if (Test-Path -LiteralPath "$base\runtime\versions\$($was.Version)") { throw 'The old build is still there.' }
  if (Test-Path -LiteralPath "$base\runtime\.restart-pending") { throw 'The update is not finished.' }
  Pass 'an update ends the old background service and starts the new build'
  Assert-Private 'after an update of the background service'
  # Access that others must not have stays a reason to stop, and nothing changes.
  $item = Get-Item -LiteralPath $base -Force
  $clean = $item.GetAccessControl('Access')
  $acl = $item.GetAccessControl('Access')
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.NTAccount]::new($env:COMPUTERNAME, $group), 'Modify', 'Allow'))
  $item.SetAccessControl($acl)
  $was = (Get-Acl -LiteralPath $base).Sddl, (Get-Acl -LiteralPath "$base\userdata").Sddl, (Get-Item -LiteralPath $bin).CreationTimeUtc
  Run $Setup @('/S') 2
  $is = (Get-Acl -LiteralPath $base).Sddl, (Get-Acl -LiteralPath "$base\userdata").Sddl, (Get-Item -LiteralPath $bin).CreationTimeUtc
  if ("$is" -ne "$was") { throw 'A refused installation changed something.' }
  $acl.SetSecurityDescriptorSddlForm($clean.Sddl, 'Access')
  $item.SetAccessControl($acl)
  Pass 'a home that another account may change is refused and left as it is'
} finally {
  Remove-LocalGroup -Name $group -ErrorAction SilentlyContinue
  try { Save-Screen "$Out\last.png" } catch { Write-Output "no screenshot: $_" }
  Get-ChildItem -LiteralPath "$base\userdata\logs" -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $Out }
}

# With _?= the uninstaller runs from its own folder, so its end can be waited for.
Run "$support\uninstall.exe" @('/S', "_?=$support")
Assert-Uninstalled
Pass 'uninstalled, the data stays'
