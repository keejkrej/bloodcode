# Rehearse a checked, extracted package under a fresh Windows test profile. The server never runs.
param([Parameter(Mandatory)][string]$PackageDir)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'This check requires native Windows ACLs.' }
$installer = Join-Path $PackageDir 'install.ps1'
if ((Get-FileHash -LiteralPath $installer).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'install.ps1')).Hash) {
  throw 'The packaged installer differs from the checked source.'
}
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
  $state = Join-Path $base 'userdata'
  # Set-Acl can require audit privileges, because it writes back more than the rules.
  function Set-Rules([string]$Path, $Acl) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($PSVersionTable.PSEdition -eq 'Desktop') { $item.SetAccessControl($Acl) } else { [IO.FileSystemAclExtensions]::SetAccessControl($item, $Acl) }
  }
  function Add-Rule([string]$Path, [string]$Rights, [string]$Below = 'None', [string]$Spread = 'None') {
    $acl = Get-Acl -LiteralPath $Path
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($stranger, $Rights, $Below, $Spread, 'Allow'))
    Set-Rules $Path $acl
  }
  function Test-Rule([string]$Path) { @((Get-Acl -LiteralPath $Path).GetAccessRules($true, $true, $sid) | Where-Object { $_.IdentityReference -eq $stranger }).Count -gt 0 }
  # Each path with its access rules and, for a file, what is in it.
  function Get-Picture([string]$Folder) {
    @(Get-Item -LiteralPath $Folder -Force; Get-ChildItem -LiteralPath $Folder -Recurse -Force) | ForEach-Object {
      "$($_.FullName) $((Get-Acl -LiteralPath $_.FullName).Sddl) $(if (-not $_.PSIsContainer) { (Get-FileHash -LiteralPath $_.FullName).Hash })"
    }
  }
  function Assert-Refused([string]$Words, [string]$Account) {
    $was = Get-Picture $base
    $why = ''
    try { & $installer | Out-Null } catch { $why = $_.Exception.Message }
    if ($why -notmatch $Words -or -not $why.Contains($Account) -or $why -notmatch 'Nothing was changed') { throw "Expected a refusal with '$Words' and '$Account', got: $why" }
    if (Compare-Object $was (Get-Picture $base)) { throw "A refused installation changed something: $Words" }
  }
  foreach ($folder in $state, (Join-Path $base 'runtime'), (Join-Path $base 'caches')) {
    if (-not (Get-Acl -LiteralPath $folder).AreAccessRulesProtected) { throw "A new installation left $folder open to who may read the home." }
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
  $private = @($files | Where-Object { $_ -notmatch 'attachments|worktrees' }) + @('runtime', 'caches', 'userdata', 'userdata\secrets', 'userdata\logs' | ForEach-Object { Join-Path $base $_ })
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
    foreach ($path in $base, (Join-Path $base 'worktrees\project\code.txt'), (Join-Path $state 'attachments\note.txt')) {
      if (-not (Test-Rule $path)) { throw "The installer took a sandboxed agent's access from $path." }
    }
    $new = Join-Path $state "new-$time.txt"
    [IO.File]::WriteAllText($new, 'x')
    if (Test-Rule $new) { throw 'Another account can read a new file in userdata.' }
  }
  $was = Get-Picture $state
  $said = & $installer 3>&1 | Out-String -Width 1000
  if ($said -match 'Made ' -or (Compare-Object $was (Get-Picture $state))) { throw "A repeated installation changed something: $said" }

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
    Assert-Refused 'write access to another account' $stranger.Value
    $acl = Get-Acl -LiteralPath $path
    $acl.SetSecurityDescriptorSddlForm($clean, 'Access')
    Set-Rules $path $acl
  }
  $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value
  if ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    foreach ($path in $base, $state) {
      $holder = (Get-Acl -LiteralPath $path).GetOwner($sid).Value
      & "$env:WINDIR\System32\icacls.exe" $path /setowner '*S-1-5-32-545' /q | Out-Null
      if ((Get-Acl -LiteralPath $path).GetOwner($sid).Value -ne 'S-1-5-32-545') { throw 'Could not give the folder another owner.' }
      Assert-Refused 'belongs to another account' $users
      & "$env:WINDIR\System32\icacls.exe" $path /setowner "*$holder" /q | Out-Null
    }
  } else { Write-Output 'not checked: another owner, which only an administrator can set' }
  & $installer | Out-Null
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
  $env:USERPROFILE = $previousProfile
  $env:HOME = $previousHome
  $env:BLOODCODE_HOME = $previousBloodcode
  $env:T3CODE_HOME = $previousT3
  Remove-Item -LiteralPath $root -Recurse -Force
}
