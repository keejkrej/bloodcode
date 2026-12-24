# Tries a built bloodcode.exe on this machine, without touching the T3 Code that may already run here.
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\check.ps1 T3_BINARY [PORT] [--without-service]
# PORT and the two after it must be free; by default free ones are looked for. It needs Git.
# What it does and leaves alone is at the top of check.mjs.
$ErrorActionPreference = 'Stop'
if ($args.Count -lt 1) { [Console]::Error.WriteLine('usage: check.ps1 T3_BINARY [PORT] [--without-service]'); exit 2 }
if (-not (Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue)) { [Console]::Error.WriteLine('check: needs git'); exit 2 }
$node = & (Join-Path $PSScriptRoot 'node.ps1')
& $node (Join-Path $PSScriptRoot 'check.mjs') @args
exit $LASTEXITCODE
