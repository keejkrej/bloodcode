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
  # Only this disposable, empty directory gets rules for a fictitious SID.
  $state = Join-Path $base 'userdata'
  New-Item -ItemType Directory -Path $state | Out-Null
  $clean = Get-Acl -LiteralPath $state
  $stranger = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-111111111-222222222-333333333-4444')
  foreach ($kind in @('write', 'read')) {
    $unsafe = Get-Acl -LiteralPath $state
    $rule = if ($kind -eq 'write') {
      [Security.AccessControl.FileSystemAccessRule]::new($stranger, 'Write', 'Allow')
    } else {
      [Security.AccessControl.FileSystemAccessRule]::new(
        $stranger, 'ReadAndExecute', 'ContainerInherit, ObjectInherit', 'InheritOnly', 'Allow')
    }
    $unsafe.AddAccessRule($rule)
    Set-Acl -LiteralPath $state -AclObject $unsafe
    $initial = (Get-Acl -LiteralPath $state).Sddl
    $refused = $false
    try { & $installer | Out-Null } catch {
      if ($_.Exception.Message -notmatch "$kind access to another account") { throw }
      $refused = $true
    }
    if (-not $refused -or (Get-Acl -LiteralPath $state).Sddl -ne $initial) { throw 'Unsafe existing ACL was accepted or modified.' }
    Set-Acl -LiteralPath $state -AclObject $clean
  }
  # Protected legacy files can have access rules independent of a safe parent.
  $secrets = Join-Path $state 'secrets'
  New-Item -ItemType Directory -Path $secrets | Out-Null
  foreach ($file in @((Join-Path $state 'statev2.sqlite'), (Join-Path $secrets 'synthetic-key.BIN'))) {
    $stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
      $bytes = [Text.Encoding]::ASCII.GetBytes('unchanged')
      $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
    $legacy = Get-Acl -LiteralPath $file
    $legacy.SetAccessRuleProtection($true, $true)
    $legacy.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($stranger, 'Read', 'Allow'))
    Set-Acl -LiteralPath $file -AclObject $legacy
    $initial = (Get-Acl -LiteralPath $file).Sddl
    $refused = $false
    try { & $installer | Out-Null } catch {
      if ($_.Exception.Message -notmatch 'read access to another account' -or
          -not $_.Exception.Message.Contains($file)) { throw }
      $refused = $true
    }
    if (-not $refused -or (Get-Acl -LiteralPath $file).Sddl -ne $initial -or
        [IO.File]::ReadAllText($file) -ne 'unchanged') { throw 'Unsafe legacy file was accepted or modified.' }
    # Discard this fixture after checking it. Restoring a full descriptor can require audit privileges.
    $fixture = Get-Item -LiteralPath $file -Force
    if ($fixture -isnot [IO.FileInfo] -or $fixture.LinkType -or ($fixture.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'Expected an unlinked, disposable test file.'
    }
    [IO.File]::Delete($file)
  }
  if (Get-ChildItem -LiteralPath $env:T3CODE_HOME -Force) { throw 'Installer wrote into the T3 test directory.' }
  [IO.Directory]::Delete($env:T3CODE_HOME)
  New-Item -ItemType Junction -Path $env:T3CODE_HOME -Target $base | Out-Null
  $refused = $false
  try { & $installer | Out-Null } catch {
    if ($_.Exception.Message -notmatch 'overlapping Bloodcode and T3 Code') { throw }
    $refused = $true
  } finally { [IO.Directory]::Delete($env:T3CODE_HOME) }
  if (-not $refused -or -not (Test-Path -LiteralPath $binary)) { throw 'Unsafe reverse junction was accepted.' }
  Write-Output 'ok  private install and upgrade, unsafe directory and file ACLs refused, reverse junction refused'

} finally {
  $env:USERPROFILE = $previousProfile
  $env:HOME = $previousHome
  $env:BLOODCODE_HOME = $previousBloodcode
  $env:T3CODE_HOME = $previousT3
  Remove-Item -LiteralPath $root -Recurse -Force
}
