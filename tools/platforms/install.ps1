# Install or update this server for the current Windows user, without starting it or changing PATH.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:USERPROFILE) -or -not [IO.Path]::IsPathRooted($env:USERPROFILE)) {
  throw 'USERPROFILE must be the current user directory.'
}
$base = Join-Path $env:USERPROFILE '.bloodcode'
$dest = Join-Path $base 'bin'
$payload = Join-Path $PSScriptRoot 'payload'
$manifest = Join-Path $PSScriptRoot 'SHA256SUMS'
$marker = '.bloodcode-server-v1'
function Assert-BloodcodePath([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing a linked path.' }
}
$onWindows = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
if ($onWindows) {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  try { $owner = $identity.User } finally { $identity.Dispose() }
  $trusted = @($owner.Value, 'S-1-5-18', 'S-1-5-32-544') # user, Local System, local Administrators
}

function Assert-BloodcodeDirectory([string]$Path) {
  Assert-BloodcodePath $Path
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { throw 'Expected a Bloodcode directory.' }
  if (-not $onWindows) { return }
  $acl = Get-Acl -LiteralPath $Path
  $sid = [Security.Principal.SecurityIdentifier]
  if ($acl.GetOwner($sid).Value -ne $owner.Value) { throw 'Bloodcode directory belongs to another account.' }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl) { throw 'Bloodcode directory has unrestricted access.' }
  $write = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue }
    # Include inheritance-only rules, which may expose a key or database created later.
    # GenericAll and GenericWrite may still be present on an inheritable rule.
    $rights = [int]$rule.FileSystemRights
    if (($rights -band [int]$write) -or ($rights -band 0x50000000)) {
      throw 'Bloodcode directory grants write access to another account.'
    }
    if ($Path -ne $dest -and (($rights -band [int][Security.AccessControl.FileSystemRights]::Read) -or
        ($rights -band 0x80000000))) {
      throw 'Bloodcode directory grants read access to another account.'
    }
  }
}

function New-BloodcodeDirectory([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    if ($onWindows) {
      # Apply a protected ACL at creation. Never replace permissions on existing folders.
      $acl = [Security.AccessControl.DirectorySecurity]::new()
      $acl.SetOwner($owner)
      $acl.SetAccessRuleProtection($true, $false)
      foreach ($value in $trusted) {
        $sid = [Security.Principal.SecurityIdentifier]::new($value)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
          $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
      }
      if ($PSVersionTable.PSEdition -eq 'Desktop') {
        [IO.Directory]::CreateDirectory($Path, $acl) | Out-Null
      } else {
        [IO.FileSystemAclExtensions]::CreateDirectory($acl, $Path) | Out-Null
      }
    } else {
      [IO.Directory]::CreateDirectory($Path) | Out-Null
    }
  }
  Assert-BloodcodeDirectory $Path
}

New-BloodcodeDirectory $base
foreach ($relative in @('bin', 'runtime', 'userdata', 'userdata/secrets')) {
  $existing = Join-Path $base $relative
  if (Test-Path -LiteralPath $existing) { Assert-BloodcodeDirectory $existing }
}
Assert-BloodcodePath $payload
Assert-BloodcodePath $manifest
$lock = Join-Path $base '.install-lock'
New-Item -ItemType Directory -Path $lock | Out-Null
$work = Join-Path $base ('.install.' + [Guid]::NewGuid().ToString('N'))
$staged = Join-Path $work 'new'
$previous = Join-Path $work 'previous'
try {
  New-BloodcodeDirectory $work
  [IO.Directory]::CreateDirectory($staged) | Out-Null
  $count = 0
  foreach ($line in Get-Content -LiteralPath $manifest -Encoding ASCII) {
    if ($line -cnotmatch '^([0-9a-f]{64})  (bloodcode\.exe|NOTICE\.md|docs/licenses/OpenSSL\.txt|vendor/httpd/LICENSE|client/(\.t3-web-client|\.vite/manifest\.json|index\.html|icon\.svg|assets/[a-z]+-[0-9a-f]{8}\.(css|js|wasm)))$') {
      throw 'Unexpected package entry.'
    }
    $expected = $Matches[1]
    $relative = $Matches[2]
    $source = $payload
    foreach ($component in $relative.Split('/')) {
      $source = Join-Path $source $component
      Assert-BloodcodePath $source
    }
    $output = Join-Path $staged $relative
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($output)) | Out-Null
    [IO.File]::Copy($source, $output, $false)
    if ((Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash -ne $expected) { throw "Wrong checksum for $relative." }
    $count++
  }
  if ($count -ne 17 -or -not (Test-Path -LiteralPath (Join-Path $staged 'bloodcode.exe') -PathType Leaf) -or
      -not (Test-Path -LiteralPath (Join-Path $staged 'client/index.html') -PathType Leaf)) { throw 'Incomplete installation.' }
  [IO.File]::WriteAllText((Join-Path $staged $marker), 'Bloodcode server')
  if (Test-Path -LiteralPath $dest) {
    Assert-BloodcodeDirectory $dest
    $receipt = Join-Path $dest $marker
    Assert-BloodcodePath $receipt
    if ([IO.File]::ReadAllText($receipt) -cne 'Bloodcode server') { throw 'bin is not a Bloodcode installation.' }
    [IO.Directory]::Move($dest, $previous)
  }
  [IO.Directory]::Move($staged, $dest)
  Write-Output "Installed $dest\bloodcode.exe"
  if (Test-Path -LiteralPath $previous) { Write-Output "Previous installation saved at $previous" }
} finally {
  if ((Test-Path -LiteralPath $previous) -and -not (Test-Path -LiteralPath $dest)) { [IO.Directory]::Move($previous, $dest) }
  if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force }
  if ((Test-Path -LiteralPath $work) -and -not (Test-Path -LiteralPath $previous)) { [IO.Directory]::Delete($work) }
  [IO.Directory]::Delete($lock)
}
