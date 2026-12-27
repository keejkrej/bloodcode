# Rehearse a checked, extracted package under a fresh Windows test profile. The server never runs.
# With -Accounts, only as an administrator and only on a machine to throw away, it also makes the group of Codex's sandbox
# and a user who is no administrator, and takes both away again.
param([Parameter(Mandatory)][string]$PackageDir, [switch]$Accounts)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'This check requires native Windows ACLs.' }
$installer = Join-Path $PackageDir 'install.ps1'
if ((Get-FileHash -LiteralPath $installer).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'install.ps1')).Hash) {
  throw 'The packaged installer differs from the checked source.'
}
$group = 'CodexSandboxUsers'
if ($Accounts -and (Get-LocalGroup -Name $group -ErrorAction SilentlyContinue)) { throw "Codex's sandbox is set up here, so this is not a machine for -Accounts." }
$plain = ''
$root = Join-Path ([IO.Path]::GetTempPath()) ('bloodcode-install-' + [Guid]::NewGuid().ToString('N'))
$previousProfile = $env:USERPROFILE
$previousHome = $env:HOME
$previousBloodcode = $env:BLOODCODE_HOME
$previousT3 = $env:T3CODE_HOME
New-Item -ItemType Directory -Path $root | Out-Null
try {
  $env:USERPROFILE = $root
  $env:HOME = $root
  $env:T3CODE_HOME = Join-Path $root '.t3'
  $env:BLOODCODE_HOME = $env:T3CODE_HOME
  New-Item -ItemType Directory -Path $env:T3CODE_HOME | Out-Null
  $base = Join-Path $root '.bloodcode'
  & $installer | Out-Null
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  try { $userSid = $identity.User.Value } finally { $identity.Dispose() }
  $sid = [Security.Principal.SecurityIdentifier]
  $acl = Get-Acl -LiteralPath $base
  if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner($sid).Value -ne $userSid) { throw 'Expected a private user-owned folder.' }
  $trusted = @($userSid, 'S-1-5-18', 'S-1-5-32-544')
  $grants = @($acl.GetAccessRules($true, $true, $sid) | ForEach-Object { $_.IdentityReference.Value })
  if (Compare-Object $trusted $grants) { throw 'Unexpected access rule.' }
  $before = $acl.Sddl
  & $installer | Out-Null
  if ((Get-Acl -LiteralPath $base).Sddl -ne $before) { throw 'Upgrade changed existing permissions.' }
  $binary = Join-Path $base 'bin/bloodcode.exe'
  if ((Get-FileHash -LiteralPath $binary).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PackageDir 'payload/bloodcode.exe')).Hash) {
    throw 'Installed binary differs from the checked package.'
  }
  # Only this disposable installation gets rules for a fictitious account, which Windows shows by its number.
  $stranger = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-111111111-222222222-333333333-4444')
  $second = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-111111111-222222222-333333333-5555')
  $state = Join-Path $base 'userdata'
  # Set-Acl can require audit privileges, because it writes back more than the rules.
  function Set-Rules([string]$Path, $Acl) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($PSVersionTable.PSEdition -eq 'Desktop') { $item.SetAccessControl($Acl) } else { [IO.FileSystemAclExtensions]::SetAccessControl($item, $Acl) }
  }
  function Add-Rule([string]$Path, [string]$Rights, [string]$Below = 'None', [string]$Spread = 'None', $Account = $stranger) {
    $acl = Get-Acl -LiteralPath $Path
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($Account, $Rights, $Below, $Spread, 'Allow'))
    Set-Rules $Path $acl
  }
  function Test-Rule([string]$Path, $Account = $stranger) { @((Get-Acl -LiteralPath $Path).GetAccessRules($true, $true, $sid) | Where-Object { $_.IdentityReference -eq $Account }).Count -gt 0 }
  # Each path with its access rules and, for a file, what is in it.
  function Get-Picture([string]$Folder) {
    @(Get-Item -LiteralPath $Folder -Force; Get-ChildItem -LiteralPath $Folder -Recurse -Force) | ForEach-Object {
      "$($_.FullName) $((Get-Acl -LiteralPath $_.FullName).Sddl) $(if (-not $_.PSIsContainer) { (Get-FileHash -LiteralPath $_.FullName).Hash })"
    }
  }
  function Assert-Refused([string]$Words, [string[]]$Names) {
    $was = Get-Picture $base
    $why = ''
    try { & $installer | Out-Null } catch { $why = $_.Exception.Message }
    if ($why -notmatch $Words -or @($Names | Where-Object { -not $why.Contains($_) }) -or $why -notmatch 'Nothing was changed') { throw "Expected a refusal with '$Words' and '$Names', got: $why" }
    if (Compare-Object $was (Get-Picture $base)) { throw "A refused installation changed something: $Words" }
    $why
  }
  foreach ($folder in $state, (Join-Path $base 'runtime'), (Join-Path $base 'caches')) {
    if (-not (Get-Acl -LiteralPath $folder).AreAccessRulesProtected) { throw "A new installation left $folder open to who may read the home." }
    $new = Join-Path $folder 'new.txt'
    [IO.File]::WriteAllText($new, 'x')
    if (@((Get-Acl -LiteralPath $new).GetAccessRules($true, $true, $sid) | Where-Object { -not $_.IsInherited })) { throw "A new file does not follow $folder." }
  }

  # Folders and files as an earlier version left them: they take over who may read the home.
  # Where a junction in it leads, the stranger's rule comes from the folder around that place, so that it shows if the
  # installer or Windows itself goes there.
  $outside = Join-Path $root 'around\outside'
  New-Item -ItemType Directory -Path $outside | Out-Null
  Add-Rule (Split-Path $outside) 'ReadAndExecute' 'ContainerInherit, ObjectInherit'
  foreach ($folder in 'runtime', 'caches', 'userdata') { Remove-Item -LiteralPath (Join-Path $base $folder) -Recurse -Force }
  foreach ($folder in 'runtime\versions', 'caches\ask', 'userdata\secrets', 'userdata\attachments', 'userdata\logs\provider', 'worktrees\project') {
    New-Item -ItemType Directory -Path (Join-Path $base $folder) | Out-Null
  }
  $files = 'service.env', 'runtime\service-state.json', 'caches\ask\settings.json', 'userdata\statev2.sqlite', 'userdata\secrets\synthetic-key.BIN',
    'userdata\logs\provider\talk.log', 'userdata\attachments\note.txt', 'worktrees\project\code.txt' | ForEach-Object { Join-Path $base $_ }
  foreach ($file in $files + (Join-Path $outside 'kept.txt')) { [IO.File]::WriteAllText($file, 'unchanged') }
  New-Item -ItemType Junction -Path (Join-Path $state 'elsewhere') -Target $outside | Out-Null
  $beside = Get-Picture $outside
  if (-not (Test-Rule (Join-Path $outside 'kept.txt'))) { throw 'The rule does not reach the folder outside.' }
  $private = @($files | Where-Object { $_ -notmatch 'worktrees' }) + @('runtime', 'caches', 'userdata', 'userdata\secrets', 'userdata\logs', 'userdata\attachments' | ForEach-Object { Join-Path $base $_ })
  function Assert-Repaired([string]$Said, [string]$Named) {
    if (-not $Said.Contains($stranger.Value) -or $Said -match 'WARNING|still open' -or $Said -notmatch $Named) { throw "Unexpected words of the installer: $Said" }
    foreach ($path in $private) {
      if (Test-Rule $path) { throw "Another account can still read $path." }
      if (-not (Test-Path -LiteralPath $path -PathType Container) -and [IO.File]::ReadAllText($path) -ne 'unchanged') { throw "The installer changed $path." }
    }
    if (Compare-Object $beside (Get-Picture $outside)) { throw 'The installer followed a junction out of the home.' }
  }
  # As Codex's sandbox does it: on the home, for everything below. The second time around it is there again.
  foreach ($time in 1, 2) {
    if ($time -eq 2) {
      $acl = Get-Acl -LiteralPath $base
      $acl.PurgeAccessRules($stranger)
      Set-Rules $base $acl
      if (Test-Rule $base) { throw 'The rule was not taken away.' }
    }
    Add-Rule $base 'ReadAndExecute' 'ContainerInherit, ObjectInherit'
    if ($time -eq 1 -and @($private | Where-Object { -not (Test-Rule $_) })) { throw 'The rule on the home does not reach what an earlier version made.' }
    $said = & $installer 3>&1 | Out-String -Width 1000
    Write-Output $said.Trim()
    Assert-Repaired $said $(if ($time -eq 1) { 'Made .*userdata private' } else { 'may look into' })
    foreach ($path in $base, (Join-Path $base 'worktrees\project\code.txt')) {
      if (-not (Test-Rule $path)) { throw "The installer took a sandboxed agent's access from $path." }
    }
    $new = Join-Path $state "new-$time.txt"
    [IO.File]::WriteAllText($new, 'x')
    if (Test-Rule $new) { throw 'Another account can read a new file in userdata.' }
  }
  $was = Get-Picture $state
  $said = & $installer 3>&1 | Out-String -Width 1000
  if ($said -match 'Made ' -or (Compare-Object $was (Get-Picture $state))) { throw "A repeated installation changed something: $said" }

  # An earlier version of the installer let everyone who may read the home into the attached files.
  Add-Rule (Join-Path $state 'attachments') 'ReadAndExecute' 'ContainerInherit, ObjectInherit'
  if (-not (Test-Rule (Join-Path $state 'attachments\note.txt'))) { throw 'The rule does not reach the attached file.' }
  Assert-Repaired (& $installer 3>&1 | Out-String -Width 1000) 'Made .*userdata private'

  # Rules of its own on a folder and on files, which a private folder around them does not end.
  Add-Rule $state 'ReadAndExecute' 'ContainerInherit, ObjectInherit' 'InheritOnly'
  foreach ($file in @((Join-Path $state 'statev2.sqlite'), (Join-Path $state 'secrets\synthetic-key.BIN'), (Join-Path $state 'logs\provider\talk.log'))) {
    $acl = Get-Acl -LiteralPath $file
    $acl.SetAccessRuleProtection($true, $true)
    Set-Rules $file $acl
    Add-Rule $file 'Read'
  }
  Assert-Repaired (& $installer 3>&1 | Out-String -Width 1000) 'Made .*userdata private'

  # Stopped after the folder itself was done: what is in it still has the old rules, and the next run ends the work.
  Add-Rule (Join-Path $state 'logs') 'ReadAndExecute' 'ContainerInherit, ObjectInherit'
  if (-not (Test-Rule (Join-Path $state 'logs\provider\talk.log'))) { throw 'The rule does not reach the log.' }
  Assert-Repaired (& $installer 3>&1 | Out-String -Width 1000) 'Made .*userdata private'

  # Who may write, or owns it, could change what runs or is trusted here. That stays a reason to stop.
  foreach ($path in $base, $state, (Join-Path $state 'statev2.sqlite')) {
    $clean = (Get-Acl -LiteralPath $path).Sddl
    Add-Rule $path 'Write'
    Assert-Refused 'write access to another account' $stranger.Value | Out-Null
    $acl = Get-Acl -LiteralPath $path
    $acl.SetSecurityDescriptorSddlForm($clean, 'Access')
    Set-Rules $path $acl
  }
  # All of them at once, and what only takes a rule over is not named beside its folder.
  $variables = Join-Path $base 'service.env'
  $acl = Get-Acl -LiteralPath $variables
  $acl.SetAccessRuleProtection($false, $false)
  foreach ($account in $trusted) { $acl.PurgeAccessRules([Security.Principal.SecurityIdentifier]::new($account)) }
  Set-Rules $variables $acl
  $clean = @{}
  foreach ($path in $base, $state) { $clean[$path] = (Get-Acl -LiteralPath $path).Sddl }
  Add-Rule $base 'Modify' 'ContainerInherit, ObjectInherit'
  Add-Rule $base 'Modify' 'ContainerInherit, ObjectInherit' 'None' $second
  Add-Rule $state 'Modify' 'ContainerInherit, ObjectInherit' 'None' $second
  $why = Assert-Refused 'write access to another account' $stranger.Value, $second.Value, "$state grants"
  if (@($why -split 'grants write access').Count -ne 3 -or -not (Test-Rule $variables)) { throw "Expected the home and userdata, and nothing else, in: $why" }
  Write-Output $why
  foreach ($path in $state, $base) {
    $acl = Get-Acl -LiteralPath $path
    $acl.SetSecurityDescriptorSddlForm($clean[$path], 'Access')
    Set-Rules $path $acl
  }
  $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value
  if ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    foreach ($path in $base, $state) {
      $holder = (Get-Acl -LiteralPath $path).GetOwner($sid).Value
      & "$env:WINDIR\System32\icacls.exe" $path /setowner '*S-1-5-32-545' /q | Out-Null
      if ((Get-Acl -LiteralPath $path).GetOwner($sid).Value -ne 'S-1-5-32-545') { throw 'Could not give the folder another owner.' }
      Assert-Refused 'belongs to another account' $users | Out-Null
      & "$env:WINDIR\System32\icacls.exe" $path /setowner "*$holder" /q | Out-Null
    }
  } else { Write-Output 'not checked: another owner, which only an administrator can set' }
  & $installer | Out-Null

  if ($Accounts) {
    # The group of Codex's sandbox gets to read attached files and saved pictures, and nobody else does.
    New-LocalGroup -Name $group -Description 'Made by a check of Bloodcode' | Out-Null
    $agents = [Security.Principal.NTAccount]::new($env:COMPUTERNAME, $group).Translate($sid)
    $note = Join-Path $state 'attachments\note.txt'
    Add-Rule $base 'ReadAndExecute' 'ContainerInherit, ObjectInherit' 'None' $agents
    Add-Rule (Join-Path $state 'attachments') 'ReadAndExecute' 'ContainerInherit, ObjectInherit'
    # A file by itself that the group may change goes back to being read.
    Add-Rule $note 'Modify' 'None' 'None' $agents
    foreach ($time in 1, 2) {
      $said = & $installer 3>&1 | Out-String -Width 1000
      Write-Output $said.Trim()
      Assert-Repaired ($said + $stranger.Value) $(if ($time -eq 1) { 'Made .*attachments private' } else { "Agents in Codex's sandbox" })
      if ($time -eq 2 -and $said -match 'Made ') { throw 'A repeated installation repaired something again.' }
      foreach ($path in $note, (Join-Path $state 'attachments'), (Join-Path $state 'browser-artifacts'), (Join-Path $base 'worktrees\project\code.txt')) {
        if (-not (Test-Rule $path $agents)) { throw "Agents in Codex's sandbox cannot read $path." }
      }
      foreach ($path in $private | Where-Object { $_ -notmatch 'attachments' }) { if (Test-Rule $path $agents) { throw "Agents in Codex's sandbox can read $path." } }
      $rights = @((Get-Acl -LiteralPath $note).GetAccessRules($true, $true, $sid) | Where-Object { $_.IdentityReference -eq $agents } | ForEach-Object { "$($_.FileSystemRights)" })
      if ("$rights" -ne 'ReadAndExecute, Synchronize') { throw "Agents in Codex's sandbox may do this with an attached file: $rights" }
    }
    # Without that sandbox its number is one of a stranger.
    Remove-LocalGroup -Name $group
    & $installer 3>&1 | Out-Null
    if ((Test-Rule $note $agents) -or (Test-Rule (Join-Path $state 'attachments') $agents)) { throw 'A group that is gone can still read attached files.' }
    $acl = Get-Acl -LiteralPath $base
    $acl.PurgeAccessRules($agents)
    Set-Rules $base $acl

    # The same for a user who is no administrator, with one file that only an administrator may open up or close, as a
    # restored backup leaves it. The rest is repaired, that one is named, and the installation goes on.
    $plain = 'bc-check-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $word = ConvertTo-SecureString ('aA1!' + [Guid]::NewGuid().ToString('N')) -AsPlainText -Force
    New-LocalUser -Name $plain -Password $word -Description 'Made by a check of Bloodcode' | Out-Null
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $plain
    $person = [Security.Principal.NTAccount]::new($env:COMPUTERNAME, $plain).Translate($sid)
    # Not below the folder of the user who runs this, which that one may not look into.
    $place = Join-Path $env:SystemDrive "\$plain"
    New-Item -ItemType Directory -Path $place | Out-Null
    Add-Rule $place 'FullControl' 'ContainerInherit, ObjectInherit' 'None' $person
    Copy-Item -LiteralPath $PackageDir -Destination (Join-Path $place 'package') -Recurse
    New-Item -ItemType Directory -Path (Join-Path $place 'user') | Out-Null
    [IO.File]::WriteAllText((Join-Path $place 'run.ps1'), @"
`$env:USERPROFILE = '$place\user'
`$env:PSModulePath = "`$PSHOME\Modules" # PowerShell 7 leaves its own here.
try { `$said = & '$place\package\install.ps1' 3>&1 | Out-String -Width 1000; `$code = 0 } catch { `$said = "`$_"; `$code = 1 }
[IO.File]::WriteAllText('$place\said.txt', "`$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value) `$said")
exit `$code
"@)
    function Install-Plain {
      $p = Start-Process -FilePath "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -WorkingDirectory $place -PassThru `
        -Credential ([Management.Automation.PSCredential]::new("$env:COMPUTERNAME\$plain", $word)) `
        -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$place\run.ps1`""
      $null = $p.Handle
      if (-not $p.WaitForExit(300000)) { $p.Kill(); throw 'The installer of the other user did not end.' }
      $said = [IO.File]::ReadAllText((Join-Path $place 'said.txt'))
      Write-Output $said.Trim()
      if ($p.ExitCode -ne 0 -or -not $said.StartsWith("$($person.Value) ")) { throw "The installer of the other user ended with $($p.ExitCode)." }
    }
    Install-Plain
    $home2 = Join-Path $place 'user\.bloodcode'
    $data = Join-Path $home2 'userdata'
    $restored = Join-Path $data 'logs\restored.log'
    New-Item -ItemType Directory -Path (Join-Path $data 'logs') | Out-Null
    foreach ($file in $restored, (Join-Path $data 'statev2.sqlite')) { [IO.File]::WriteAllText($file, 'unchanged') }
    & "$env:WINDIR\System32\icacls.exe" $data /setowner "*$($person.Value)" /t /q | Out-Null
    $acl = Get-Acl -LiteralPath $data
    $acl.SetAccessRuleProtection($false, $false)
    foreach ($account in @($person) + ($trusted | ForEach-Object { [Security.Principal.SecurityIdentifier]::new($_) })) { $acl.PurgeAccessRules($account) }
    Set-Rules $data $acl
    Add-Rule $home2 'ReadAndExecute' 'ContainerInherit, ObjectInherit'
    $acl = Get-Acl -LiteralPath $restored
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'), 'FullControl'), @($person, 'Modify'), @($stranger, 'Read')) {
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($rule[0], $rule[1], 'Allow'))
    }
    Set-Rules $restored $acl
    & "$env:WINDIR\System32\icacls.exe" $restored /setowner '*S-1-5-32-544' /q | Out-Null
    foreach ($path in $data, $restored, (Join-Path $data 'statev2.sqlite')) { if (-not (Test-Rule $path)) { throw "The rule does not reach $path." } }
    $before = (Get-Item -LiteralPath (Join-Path $home2 'bin')).CreationTimeUtc
    $said = Install-Plain | Out-String -Width 1000
    Write-Output $said.Trim()
    if (-not $said.Contains("$restored is still open to $($stranger.Value)") -or $said -notmatch 'as an administrator' -or $said -match 'That is fine') { throw 'The installer does not say what it had to leave.' }
    foreach ($path in $data, (Join-Path $data 'logs'), (Join-Path $data 'statev2.sqlite')) { if (Test-Rule $path) { throw "Another account can still read $path." } }
    if (-not (Test-Rule $restored) -or [IO.File]::ReadAllText($restored) -ne 'unchanged') { throw 'The restored file is not as it was.' }
    if ((Get-Item -LiteralPath (Join-Path $home2 'bin')).CreationTimeUtc -eq $before) { throw 'The installation did not go on.' }
    # As the words ask for.
    $acl = Get-Acl -LiteralPath $restored
    $acl.PurgeAccessRules($stranger)
    Set-Rules $restored $acl
    $said = Install-Plain | Out-String -Width 1000
    if ($said -match 'WARNING|still' -or $said -notmatch 'That is fine') { throw "Unexpected words after the file was closed: $said" }
  } else { Write-Output "not checked without -Accounts: the group of Codex's sandbox, and a user who is no administrator" }
  [IO.Directory]::Delete((Join-Path $state 'elsewhere'))
  if (Get-ChildItem -LiteralPath $env:T3CODE_HOME -Force) { throw 'Installer wrote into the T3 test directory.' }
  [IO.Directory]::Delete($env:T3CODE_HOME)
  New-Item -ItemType Junction -Path $env:T3CODE_HOME -Target $base | Out-Null
  $refused = $false
  try { & $installer | Out-Null } catch {
    if ($_.Exception.Message -notmatch 'overlapping Bloodcode and T3 Code') { throw }
    $refused = $true
  } finally { [IO.Directory]::Delete($env:T3CODE_HOME) }
  if (-not $refused -or -not (Test-Path -LiteralPath $binary)) { throw 'Unsafe reverse junction was accepted.' }
  Write-Output 'ok  private install and upgrade, read access of others taken from secrets and nothing else, write access and another owner refused, reverse junction refused'
} finally {
  if ($Accounts) { Remove-LocalGroup -Name $group -ErrorAction SilentlyContinue }
  if ($plain) {
    Remove-LocalUser -Name $plain -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $env:SystemDrive "\$plain") -Recurse -Force -ErrorAction SilentlyContinue
  }
  $env:USERPROFILE = $previousProfile
  $env:HOME = $previousHome
  $env:BLOODCODE_HOME = $previousBloodcode
  $env:T3CODE_HOME = $previousT3
  Remove-Item -LiteralPath $root -Recurse -Force
}
