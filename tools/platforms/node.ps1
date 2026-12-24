# Prints the path of a Node 22 or newer: the one in $env:NODE, beside these scripts (windows-bundle.sh),
# on PATH or where Node installs itself, else a pinned one in %LOCALAPPDATA%\bloodcode.
# Works in Windows PowerShell 5.1 and newer PowerShell. Nothing is installed.
$ErrorActionPreference = 'Stop'
$name = 'node-v24.24.0-win-x64'
$sum = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
# SHA-256 of node.exe extracted from the pinned archive above.
$nodeSum = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
$cache = if ($env:BLOODCODE_CACHE) { $env:BLOODCODE_CACHE } else { Join-Path $env:LOCALAPPDATA 'bloodcode' }
$cache = [IO.Path]::GetFullPath($cache)
$folder = Join-Path $cache $name
$cached = Join-Path $folder 'node.exe'
$bundled = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\node\node.exe'))

function Assert-BloodcodeNodeDir([string]$Path) {
    $dir = Get-Item -LiteralPath $Path -Force
    if (-not $dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Refusing a linked or invalid Node directory.'
    }
}

function Confirm-BloodcodeNode([string]$Path) {
    Assert-BloodcodeNodeDir ([IO.Path]::GetDirectoryName($Path))
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
        throw 'Refusing a linked or invalid Node executable.'
    }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash -ne $nodeSum) {
        throw 'Node executable does not match the pinned archive.'
    }
    return $Path
}

$tried = @()
if ($env:NODE) { $tried += $env:NODE }
$tried += $bundled
$tried += @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
if ($env:ProgramFiles) { $tried += Join-Path $env:ProgramFiles 'nodejs\node.exe' }
foreach ($node in $tried) {
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { continue }
    $path = [IO.Path]::GetFullPath($node)
    if ($path -eq $cached) { Assert-BloodcodeNodeDir $cache; return Confirm-BloodcodeNode $cached }
    if ($path -eq $bundled) { return Confirm-BloodcodeNode $bundled }
    $major = & $node -p 'process.versions.node.split(`.`)[0]' 2>$null
    if ($LASTEXITCODE -eq 0 -and [int]"$major" -ge 22) { return $node }
}
if (-not (Test-Path -LiteralPath $cache)) { [IO.Directory]::CreateDirectory($cache) | Out-Null }
Assert-BloodcodeNodeDir $cache
if (Test-Path -LiteralPath $folder) { return Confirm-BloodcodeNode $cached }
$part = Join-Path $cache (".new-" + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $part)
try {
    $zip = Join-Path $part 'node.zip'
    [Console]::Error.WriteLine("no Node 22 or newer here: fetching $name into $cache")
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v24.24.0/$name.zip" -OutFile $zip
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $sum) { throw 'the download is not the expected Node' }
    Expand-Archive -LiteralPath $zip -DestinationPath $part
    $stage = Join-Path $part $name
    Confirm-BloodcodeNode (Join-Path $stage 'node.exe') | Out-Null
    [IO.Directory]::Move($stage, $folder)
} finally {
    Remove-Item -LiteralPath $part -Recurse -Force -ErrorAction SilentlyContinue
}
return Confirm-BloodcodeNode $cached
