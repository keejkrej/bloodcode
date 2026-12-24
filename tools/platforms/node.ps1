# Prints the path of a Node 22 or newer: the one in $env:NODE, beside these scripts (windows-bundle.sh),
# on PATH or where Node installs itself,
# else a pinned one that is fetched into %LOCALAPPDATA%\bloodcode. Nothing is installed.
# Works in the PowerShell 5.1 that Windows has, and in newer ones.
$ErrorActionPreference = 'Stop'
$tried = @()
if ($env:NODE) { $tried += $env:NODE }
$tried += [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\node\node.exe'))
$tried += @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
if ($env:ProgramFiles) { $tried += Join-Path $env:ProgramFiles 'nodejs\node.exe' }
foreach ($node in $tried) {
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { continue }
    $major = & $node -p 'process.versions.node.split(`.`)[0]' 2>$null
    if ($LASTEXITCODE -eq 0 -and [int]"$major" -ge 22) { return $node }
}
$name = 'node-v24.24.0-win-x64'
$sum = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$cache = if ($env:BLOODCODE_CACHE) { $env:BLOODCODE_CACHE } else { Join-Path $env:LOCALAPPDATA 'bloodcode' }
$node = Join-Path $cache "$name\node.exe"
if (Test-Path -LiteralPath $node) { return $node }
$part = Join-Path $cache (".new-" + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Force -Path $part)
try {
    $zip = Join-Path $part 'node.zip'
    [Console]::Error.WriteLine("no Node 22 or newer here: fetching $name into $cache")
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    # The progress bar makes a download many times slower in PowerShell 5.1.
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v24.24.0/$name.zip" -OutFile $zip
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $sum) { throw 'the download is not the expected Node' }
    Expand-Archive -LiteralPath $zip -DestinationPath $part
    Move-Item -LiteralPath (Join-Path $part $name) -Destination $cache
} finally {
    Remove-Item -LiteralPath $part -Recurse -Force -ErrorAction SilentlyContinue
}
return $node
