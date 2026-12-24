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
if (-not (Test-Path -LiteralPath $base)) { [IO.Directory]::CreateDirectory($base) | Out-Null }
Assert-BloodcodePath $base
Assert-BloodcodePath $payload
Assert-BloodcodePath $manifest
$lock = Join-Path $base '.install-lock'
New-Item -ItemType Directory -Path $lock | Out-Null
$work = Join-Path $base ('.install.' + [Guid]::NewGuid().ToString('N'))
$staged = Join-Path $work 'new'
$previous = Join-Path $work 'previous'
try {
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
    Assert-BloodcodePath $dest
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
