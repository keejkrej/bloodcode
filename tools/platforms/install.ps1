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
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "Refusing a linked path: $Path leads somewhere else. Nothing was changed. Put a real one in its place, then run this again."
  }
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
    throw "Expected an unlinked file at $Path. Nothing was changed. Put a copy in its place, then run this again."
  }
  Assert-BloodcodeAccess $Path
}

# The name people know an account by. A deleted one has only its number, and so has a mark that Codex's sandbox gives
# to its programs.
function Get-BloodcodeAccount([string]$Sid) {
  try { [Security.Principal.SecurityIdentifier]::new($Sid).Translate([Security.Principal.NTAccount]).Value } catch { "$Sid (an account without a name)" }
}
function Join-BloodcodeAccounts($Sids) { (@($Sids) | Sort-Object -Unique | ForEach-Object { Get-BloodcodeAccount $_ }) -join ', ' }

# Everything found that others may change, so that one run names it all.
$writable = [Collections.Generic.List[object]]::new()
# What others can still read after the repair, or may be able to.
$readable = [Collections.Generic.List[string]]::new()

function Assert-BloodcodeAccess([string]$Path) {
  if (-not $onWindows) { return }
  $acl = Get-Acl -LiteralPath $Path
  $sid = [Security.Principal.SecurityIdentifier]
  # What an elevated process makes belongs to the local Administrators.
  $holder = $acl.GetOwner($sid).Value
  if ($holder -notin $trusted) {
    throw ("$Path belongs to another account, $(Get-BloodcodeAccount $holder). Nothing was changed. If it is yours, make yourself " +
      'its owner under Properties > Security > Advanced. If not, move it away. Then run this again.')
  }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl) {
    throw "$Path has unrestricted access: every account may change it. Nothing was changed. Limit it under Properties > Security, then run this again."
  }
  $write = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
  $writers = @(foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue }
    # Include inheritance-only rules, which may expose a key or database created later.
    # GenericAll and GenericWrite may still be present on an inheritable rule.
    $rights = [int]$rule.FileSystemRights
    if (($rights -band [int]$write) -or ($rights -band 0x50000000)) { [pscustomobject]@{ Account = $rule.IdentityReference.Value; Taken = $rule.IsInherited } }
  })
  if ($writers) { $writable.Add([pscustomobject]@{ Path = [IO.Path]::GetFullPath($Path); Writers = $writers }) }
}

# Ends the installation if somebody else may change anything that was looked at so far.
function Assert-BloodcodeUnshared {
  $named = [Collections.Generic.List[object]]::new()
  foreach ($found in $writable) {
    # An entry that is only taken over from a folder named already goes away with the one there.
    $above = @($named | Where-Object { $found.Path.StartsWith($_.Path + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.Accounts })
    $more = @($found.Writers | Where-Object { -not $_.Taken -or $_.Account -notin $above } | ForEach-Object { $_.Account })
    if ($more) { $named.Add([pscustomobject]@{ Path = $found.Path; Accounts = $more }) }
  }
  if (-not $named.Count) { return }
  throw ((@($named | ForEach-Object { "$($_.Path) grants write access to another account: $(Join-BloodcodeAccounts $_.Accounts)." }) -join [Environment]::NewLine) +
    [Environment]::NewLine + 'Nothing was changed. Remove each of these entries under Properties > Security, then run this again.')
}

# Only for the user, Local System and local Administrators, whatever the folder around it allows.
# $Readers may read it too.
function New-BloodcodeAcl([bool]$Directory = $true, [string[]]$Readers = @()) {
  $acl = if ($Directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
  $acl.SetAccessRuleProtection($true, $false)
  $below = if ($Directory) { 'ContainerInherit, ObjectInherit' } else { 'None' }
  foreach ($value in $trusted) {
    $sid = [Security.Principal.SecurityIdentifier]::new($value)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $below, 'None', 'Allow'))
  }
  foreach ($value in $Readers) {
    $sid = [Security.Principal.SecurityIdentifier]::new($value)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'ReadAndExecute', $below, 'None', 'Allow'))
  }
  $acl
}

function New-BloodcodeDirectory([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    if ($onWindows) {
      # Apply a protected ACL at creation.
      $acl = New-BloodcodeAcl
      $acl.SetOwner($owner)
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

# Get-Acl and Set-Acl take their time and rewrite more than the access rules.
function Read-BloodcodeAcl($Item) {
  $parts = [Security.AccessControl.AccessControlSections]'Access, Owner'
  if ($PSVersionTable.PSEdition -eq 'Desktop') { $Item.GetAccessControl($parts) } else { [IO.FileSystemAclExtensions]::GetAccessControl($Item, $parts) }
}
function Write-BloodcodeAcl($Item, $Acl) {
  if ($PSVersionTable.PSEdition -eq 'Desktop') { $Item.SetAccessControl($Acl) } else { [IO.FileSystemAclExtensions]::SetAccessControl($Item, $Acl) }
}

# The rules that let another account in. S-1-15 is no account: it stands for a kind of program, such as a browser's
# own sandbox, that this user runs. $Readers may read, but no more than that.
function Get-BloodcodeStrangers($Acl, [string[]]$Readers = @()) {
  $read = [int][Security.AccessControl.FileSystemRights]'ReadAndExecute, Synchronize'
  foreach ($rule in $Acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    $account = $rule.IdentityReference.Value
    if ($account -in $Readers -and -not ([int]$rule.FileSystemRights -band -bnot $read)) { continue }
    if ($rule.AccessControlType -eq 'Allow' -and $account -notin $trusted -and $account -notlike 'S-1-15-*') { $rule }
  }
}

# Everything from $Root down that lets another account in, without following a link and without the folders in $Except.
function Find-BloodcodeShared([string]$Root, [string[]]$Except, [string[]]$Readers) {
  $pending = [Collections.Generic.Stack[object]]::new()
  $pending.Push([IO.DirectoryInfo]::new($Root))
  while ($pending.Count) {
    $item = $pending.Pop()
    try {
      $rules = @(Get-BloodcodeStrangers (Read-BloodcodeAcl $item) $Readers)
      if ($rules) {
        [pscustomobject]@{ Item = $item; Accounts = @($rules | ForEach-Object { $_.IdentityReference.Value })
          Own = @($rules | Where-Object { -not $_.IsInherited }).Count -gt 0 }
      }
      if ($item -is [IO.DirectoryInfo]) {
        foreach ($child in $item.EnumerateFileSystemInfos()) {
          if (-not ($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $child.FullName -notin $Except) { $pending.Push($child) }
        }
      }
    } catch {
      # A running service may have removed it meanwhile.
      if (Test-Path -LiteralPath $item.FullName) { $readable.Add($item.FullName); Write-Warning "Could not check who can read $($item.FullName): $($_.Exception.Message)" }
    }
  }
}

function Write-BloodcodeLeft([string]$Path, $Accounts, [string]$Why) {
  $readable.Add($Path)
  Write-Warning ("$Path is still open to $(Join-BloodcodeAccounts $Accounts)." + $(if ($Why) { " Its access was not changed: $Why" }) +
    ' Remove these entries under Properties > Security, as an administrator if Windows asks for one.')
}

# Takes other accounts out of a folder of ours, and out of what is in it, apart from $Readers, who get to read it. Safe to
# stop and to repeat: each step leaves the user's own access as it is, and the next run looks at everything again. What
# this user may not change is no reason to stop: the rest is done, and a warning names what is left.
function Protect-BloodcodeDirectory([string]$Path, [string[]]$Except = @(), [string[]]$Readers = @()) {
  $folder = [IO.DirectoryInfo]::new($Path)
  $shared = @(Find-BloodcodeShared $Path $Except $Readers)
  $let = @((Read-BloodcodeAcl $folder).GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | Where-Object {
    $_.AccessControlType -eq 'Allow' -and $_.FileSystemRights.HasFlag([Security.AccessControl.FileSystemRights]::ReadAndExecute) -and $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit' -and $_.PropagationFlags -eq 'None' } | ForEach-Object { $_.IdentityReference.Value })
  $missing = @($Readers | Where-Object { $_ -notin $let })
  if (-not $shared -and -not $missing) { return }
  $why = @{}
  # Windows passes this on to everything below that follows its folder.
  try { Write-BloodcodeAcl $folder (New-BloodcodeAcl $true $Readers) } catch { $why[$Path] = $_.Exception.GetBaseException().Message }
  foreach ($found in $shared) {
    if (-not $found.Own -or $found.Item.FullName -eq $Path) { continue }
    try {
      # A file with a second name elsewhere has its rules there too.
      if ((Get-Item -LiteralPath $found.Item.FullName -Force).LinkType) { $why[$found.Item.FullName] = 'It is also in another place.'; continue }
      $acl = Read-BloodcodeAcl $found.Item
      $holder = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
      if ($holder -notin $trusted) { $why[$found.Item.FullName] = "It belongs to $(Get-BloodcodeAccount $holder)."; continue }
      # Follow the folder again, which keeps the user's access where only a stranger's rule gave it.
      $acl.SetAccessRuleProtection($false, $false)
      foreach ($account in $found.Accounts) { $acl.PurgeAccessRules([Security.Principal.SecurityIdentifier]::new($account)) }
      Write-BloodcodeAcl $found.Item $acl
    } catch { $why[$found.Item.FullName] = $_.Exception.GetBaseException().Message }
  }
  $left = @(Find-BloodcodeShared $Path $Except $Readers)
  if ($shared -and -not $why.ContainsKey($Path)) { Write-Output "Made $Path private. Until now $(Join-BloodcodeAccounts $shared.Accounts) had access to it or to something in it." }
  foreach ($item in $left) { Write-BloodcodeLeft $item.Item.FullName $item.Accounts $why[$item.Item.FullName] }
  if ($missing -and $why.ContainsKey($Path)) { Write-Warning "$(Join-BloodcodeAccounts $missing) cannot read ${Path}: $($why[$Path])" }
}

$official = Join-Path $env:USERPROFILE '.t3'
$ours = Resolve-BloodcodeLocation $base
$theirs = Resolve-BloodcodeLocation $official
if ($ours.StartsWith($theirs, [StringComparison]::OrdinalIgnoreCase) -or
    $theirs.StartsWith($ours, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing overlapping Bloodcode and T3 Code directories at $base."
}
New-BloodcodeDirectory $base
foreach ($relative in @('bin', 'runtime', 'runtime/versions', 'runtime/launcher-blood', 'caches', 'userdata',
    'userdata/secrets', 'userdata/attachments', 'userdata/browser-artifacts', 'userdata/logs', 'userdata/logs/terminals')) {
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
Assert-BloodcodeUnshared
Assert-BloodcodePath $payload
Assert-BloodcodePath $manifest
if ($onWindows) {
  # Others may read the base: Codex's sandbox gives its own accounts that for nearly every folder in the user's, again and
  # again. What holds keys, sign-ins, conversations or settings keeps them out instead. The rest, such as the worktrees
  # that agents work in, stays as it is.
  $strangers = @(Get-BloodcodeStrangers (Read-BloodcodeAcl ([IO.DirectoryInfo]::new($base))))
  foreach ($name in @('runtime', 'caches', 'userdata')) {
    $folder = Join-Path $base $name
    $new = -not (Test-Path -LiteralPath $folder)
    New-BloodcodeDirectory $folder
    # Once more, so that what is made in it later marks its rules as taken over and follows its folder.
    if ($new) { Write-BloodcodeAcl ([IO.DirectoryInfo]::new($folder)) (New-BloodcodeAcl) }
  }
  Assert-BloodcodeUnshared
  # Agents are told the path of an attached file or a saved picture and read it themselves, in Codex's sandbox under an
  # account of its own. So its group, and nobody else, may read these two. The server does the same when that sandbox is
  # set up later.
  $sandbox = @()
  try {
    $sandbox = @([Security.Principal.NTAccount]::new($env:COMPUTERNAME, 'CodexSandboxUsers').Translate([Security.Principal.SecurityIdentifier]).Value)
  } catch { } # It is not set up here.
  $open = @()
  if ($sandbox) {
    $open = @('attachments', 'browser-artifacts' | ForEach-Object { [IO.Path]::Combine($base, 'userdata', $_) })
    foreach ($folder in $open) {
      New-BloodcodeDirectory $folder
      Assert-BloodcodeUnshared
      Protect-BloodcodeDirectory $folder -Readers $sandbox
    }
  }
  foreach ($name in @('runtime', 'caches', 'userdata')) { Protect-BloodcodeDirectory (Join-Path $base $name) $open }
  $variables = Join-Path $base 'service.env'
  if (Test-Path -LiteralPath $variables) {
    $item = [IO.FileInfo]::new($variables)
    $rules = @(Get-BloodcodeStrangers (Read-BloodcodeAcl $item))
    if ($rules) {
      try {
        Write-BloodcodeAcl $item (New-BloodcodeAcl $false)
        Write-Output "Made $variables private. Until now $(Join-BloodcodeAccounts $rules.IdentityReference.Value) had access to it."
      } catch { Write-BloodcodeLeft $variables $rules.IdentityReference.Value $_.Exception.GetBaseException().Message }
    }
  }
  if ($strangers) {
    Write-Output ("$(Join-BloodcodeAccounts $strangers.IdentityReference.Value) may look into $base. " + $(
      if ($readable.Count) { 'What they may still be able to read there, and should not, is named above.' }
      else { 'That is fine: your keys, sign-ins and conversations there are kept from other accounts.' }))
  }
  if ($sandbox) {
    Write-Output "Agents in Codex's sandbox ($(Join-BloodcodeAccounts $sandbox)) can read the files you attach and saved browser pictures, in $($open -join ' and ')."
  }
}
$lock = Join-Path $base '.install-lock'
New-Item -ItemType Directory -Path $lock | Out-Null
$work = Join-Path $base ('.install.' + [Guid]::NewGuid().ToString('N'))
$staged = Join-Path $work 'new'
$previous = Join-Path $work 'previous'
try {
  New-BloodcodeDirectory $work
  Assert-BloodcodeUnshared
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
    Assert-BloodcodeUnshared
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
