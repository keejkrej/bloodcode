# Install or update this server and the desktop app for the current Windows user, without starting it or changing PATH.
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

# Follow parent links as well as a final junction. The target may be a new home
# that does not exist yet. Resolve ".." only after following the preceding link.
function Resolve-BloodcodeLocation([string]$Path) {
  $pending = [Collections.Generic.Stack[string]]::new()
  $target = $Path
  $current = ''
  for ($links = 0; $links -le 40; $links++) {
    $root = [IO.Path]::GetPathRoot($target)
    if ($root) { $current = $root; $target = $target.Substring($root.Length) }
    $parts = @($target -split '[\\/]')
    for ($i = $parts.Length - 1; $i -ge 0; $i--) { $pending.Push($parts[$i]) }
    $target = ''
    while ($pending.Count) {
      $part = $pending.Pop()
      if (-not $part -or $part -eq '.') { continue }
      if ($part -eq '..') {
        $parent = [IO.Path]::GetDirectoryName($current)
        if ($parent) { $current = $parent }
        continue
      }
      $next = [IO.Path]::Combine($current, $part)
      try { $item = Get-Item -LiteralPath $next -Force }
      catch [Management.Automation.ItemNotFoundException] { $current = $next; continue }
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        $targets = @($item.Target)
        if ($targets.Count -ne 1 -or -not $targets[0]) { throw "Cannot verify the target of $next." }
        $target = $targets[0]
        break
      }
      $current = $next
    }
    if (-not $target) { return $current.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar }
  }
  throw "Too many links while checking $Path."
}

function Assert-BloodcodeDirectory([string]$Path) {
  Assert-BloodcodePath $Path
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { throw "Expected a directory at $Path." }
  Assert-BloodcodeAccess $Path
}

function Assert-BloodcodeFile([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
    throw "Expected an unlinked file at $Path."
  }
  Assert-BloodcodeAccess $Path
}

function Assert-BloodcodeAccess([string]$Path) {
  if (-not $onWindows) { return }
  $acl = Get-Acl -LiteralPath $Path
  $sid = [Security.Principal.SecurityIdentifier]
  # What an elevated process makes belongs to the local Administrators.
  if ($acl.GetOwner($sid).Value -notin $trusted) { throw "$Path belongs to another account." }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl) { throw "$Path has unrestricted access." }
  $write = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue }
    # Include inheritance-only rules, which may expose a key or database created later.
    # GenericAll and GenericWrite may still be present on an inheritable rule.
    $rights = [int]$rule.FileSystemRights
    if (($rights -band [int]$write) -or ($rights -band 0x50000000)) {
      throw "$Path grants write access to another account."
    }
    if ($Path -ne $dest -and (($rights -band [int][Security.AccessControl.FileSystemRights]::Read) -or
        ($rights -band 0x80000000))) {
      throw "$Path grants read access to another account."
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

$official = Join-Path $env:USERPROFILE '.t3'
$ours = Resolve-BloodcodeLocation $base
$theirs = Resolve-BloodcodeLocation $official
if ($ours.StartsWith($theirs, [StringComparison]::OrdinalIgnoreCase) -or
    $theirs.StartsWith($ours, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing overlapping Bloodcode and T3 Code directories at $base."
}
New-BloodcodeDirectory $base
foreach ($relative in @('bin', 'runtime', 'runtime/versions', 'runtime/launcher-blood', 'userdata',
    'userdata/secrets', 'userdata/attachments', 'userdata/logs', 'userdata/logs/terminals')) {
  $existing = Join-Path $base $relative
  if (Test-Path -LiteralPath $existing) { Assert-BloodcodeDirectory $existing }
}
$files = @('service.env', 'runtime/service-state.json', 'runtime/.restart-pending',
  'runtime/.service-request', 'runtime/.service-stopping', 'userdata/logs/boot-service.log',
  'userdata/logs/boot-service.log.1', 'userdata/preferences-imported', 'userdata/settings.json',
  'userdata/keybindings.json', 'userdata/client-settings.json', 'userdata/environment-id', 'userdata/server-runtime.json')
foreach ($db in @('userdata/statev2.sqlite', 'userdata/server-owner.sqlite', 'runtime/service-launcher.lock')) {
  foreach ($suffix in @('', '-wal', '-shm', '-journal')) { $files += $db + $suffix }
}
foreach ($relative in $files) {
  $existing = Join-Path $base $relative
  if (Test-Path -LiteralPath $existing) { Assert-BloodcodeFile $existing }
}
foreach ($relative in @('userdata/secrets', 'userdata/logs/terminals')) {
  $dir = Join-Path $base $relative
  if (-not (Test-Path -LiteralPath $dir)) { continue }
  $pattern = if ($relative -eq 'userdata/secrets') { '*.bin' } else { '*.log' }
  foreach ($file in Get-ChildItem -LiteralPath $dir -Force) {
    if ($file.Name -like $pattern) { Assert-BloodcodeFile $file.FullName }
  }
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
    if ($line -cnotmatch '^([0-9a-f]{64})  (bloodcode\.exe|app/Bloodcode\.exe|app/(?:relay|source)\.json|NOTICE\.md|docs/licenses/OpenSSL\.txt|vendor/httpd/LICENSE|client/(\.t3-web-client|\.vite/manifest\.json|index\.html|icon\.svg|assets/[a-z]+-[0-9a-f]{8}\.(css|js|wasm)))$') {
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
  foreach ($extra in @('app/relay.json', 'app/source.json')) { if (Test-Path -LiteralPath (Join-Path $staged $extra)) { $count-- } }
  if ($count -ne 18 -or -not (Test-Path -LiteralPath (Join-Path $staged 'client/index.html') -PathType Leaf)) { throw 'Incomplete installation.' }
  # Validate the DOS and PE signatures, AMD64 machine field and PE32+ optional header of both programs.
  foreach ($program in @('bloodcode.exe', 'app/Bloodcode.exe')) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead((Join-Path $staged $program)))
    try {
      if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Expected a Windows executable.' }
      $reader.BaseStream.Position = 0x3c
      $pe = $reader.ReadUInt32()
      $reader.BaseStream.Position = $pe
      if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
        throw 'Wrong architecture for this Windows x64 package.'
      }
      $reader.BaseStream.Position = $pe + 24
      if ($reader.ReadUInt16() -ne 0x020b) { throw 'Expected a PE32+ executable.' }
    } finally { $reader.Dispose() }
  }
  [IO.File]::WriteAllText((Join-Path $staged $marker), 'Bloodcode server')
  if (Test-Path -LiteralPath $dest) {
    Assert-BloodcodeDirectory $dest
    $receipt = Join-Path $dest $marker
    Assert-BloodcodePath $receipt
    if ([IO.File]::ReadAllText($receipt) -cne 'Bloodcode server') { throw 'bin is not a Bloodcode installation.' }
    [IO.Directory]::Move($dest, $previous)
  }
  [IO.Directory]::Move($staged, $dest)
  Write-Output "Installed $dest\bloodcode.exe and $dest\app\Bloodcode.exe"
  if (Test-Path -LiteralPath $previous) { Write-Output "Previous installation saved at $previous" }
} finally {
  if ((Test-Path -LiteralPath $previous) -and -not (Test-Path -LiteralPath $dest)) { [IO.Directory]::Move($previous, $dest) }
  if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force }
  if ((Test-Path -LiteralPath $work) -and -not (Test-Path -LiteralPath $previous)) { [IO.Directory]::Delete($work) }
  [IO.Directory]::Delete($lock)
}
