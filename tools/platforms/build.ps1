# Builds bloodcode.exe on this Windows machine. What it fetches and needs is at the top of build-windows.mjs.
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\build.ps1 [OUT_FILE]
$ErrorActionPreference = 'Stop'
$node = & (Join-Path $PSScriptRoot 'node.ps1')
& $node (Join-Path $PSScriptRoot 'build-windows.mjs') @args
exit $LASTEXITCODE
