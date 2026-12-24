# Runs each check of this folder on its own, one after the other, against a built Bloodcode.
# usage: run.ps1 PACKAGE_DIR OUT_DIR [-Only NAME_PATTERN]
# PACKAGE_DIR is laid out as installed: bloodcode.exe, client\ and app\Bloodcode.exe. A check is a script here, called
# with -Package PACKAGE_DIR -Out A_FOLDER_OF_ITS_OWN. It fails by an exit code or an error, and leaves pictures and
# logs in its folder. What it writes is shown and kept in OUT_DIR\NAME.log.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out, [string]$Only = '*', [int]$Minutes = 10)
. "$PSScriptRoot\lib\app.ps1"
$Package = (Resolve-Path -LiteralPath $Package).Path.TrimEnd('\')
$Out = (New-Item -ItemType Directory -Force -Path $Out).FullName
$failed = 0
$table = @('| Check | Result | Seconds |', '| --- | --- | --- |')
foreach ($check in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' | Sort-Object Name) {
  if ($check.Name -eq 'run.ps1' -or $check.BaseName -notlike $Only) { continue }
  $folder = (New-Item -ItemType Directory -Force -Path (Join-Path $Out $check.BaseName)).FullName
  $log = Join-Path $Out "$($check.BaseName).log"
  Write-Output "::group::$($check.BaseName)"
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $why = ''
  $p = Start-Process -FilePath (Get-Process -Id $PID).Path -NoNewWindow -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err" `
    -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$($check.FullName)`" -Package `"$Package`" -Out `"$folder`""
  $null = $p.Handle
  if (-not $p.WaitForExit($Minutes * 60000)) { $p.Kill(); $why = "not done after $Minutes minutes" }
  elseif ($p.ExitCode -ne 0) { $why = "exit code $($p.ExitCode)" }
  $p.WaitForExit()
  if ($why) { try { Save-Screen (Join-Path $folder 'screen-at-failure.png') } catch { Write-Output "no screenshot: $_" } }
  $left = @(Get-Leftovers $Package)
  if ($left) {
    if (-not $why) { $why = 'left running: ' + (($left | ForEach-Object { $_.Name }) -join ', ') }
    $left | Stop-Process -Force -ErrorAction SilentlyContinue
  }
  # Windows puts folders into a user's folder that nobody may list, and an upload of the results would stop there.
  foreach ($made in 'user', 'home') { if (Test-Path -LiteralPath "$folder\$made") { & cmd.exe /d /c "rd /s /q `"$folder\$made`"" 2>&1 | Out-Null } }
  Get-Content -LiteralPath $log
  if ((Get-Item -LiteralPath "$log.err").Length) { Get-Content -LiteralPath "$log.err" } else { Remove-Item -LiteralPath "$log.err" }
  Write-Output '::endgroup::'
  $result = if ($why) { $failed++; "FAIL: $why" } else { 'ok' }
  Write-Output "$($check.BaseName): $result"
  $table += "| $($check.BaseName) | $result | $([int]$clock.Elapsed.TotalSeconds) |"
}
if ($table.Count -eq 2) { throw "No check is called $Only." }
$table | Set-Content -LiteralPath (Join-Path $Out 'summary.md') -Encoding ASCII
if ($env:GITHUB_STEP_SUMMARY) { $table | Out-File -LiteralPath $env:GITHUB_STEP_SUMMARY -Append -Encoding utf8 }
if ($failed) { Write-Output "$failed failed"; exit 1 }
