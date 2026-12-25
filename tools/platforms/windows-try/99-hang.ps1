param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$exe = Join-Path $Package 'app\Bloodcode.exe'
$bad = 0
$page = Start-Process node -ArgumentList "`"$PSScriptRoot\..\..\..\desktop\src\shell\preview_page.mjs`"", 48731 -PassThru -NoNewWindow -RedirectStandardOutput "$Out\page.log"
Start-Sleep 2
foreach ($n in 1..40) {
  $dir = (New-Item -ItemType Directory -Force "$Out\$n\up").Parent.FullName
  foreach ($f in 'one', 'two') { Set-Content -LiteralPath "$dir\up\$f.txt" $f }
  New-Item -ItemType SymbolicLink -Force -Path "$dir\up\out.txt" -Target "$env:SystemRoot\System32\drivers\etc\hosts" | Out-Null
  $env:BLOODCODE_TEST_SEEN = if ($n % 4 -eq 0) { '1' } else { $null }
  $p = Start-Process -FilePath $exe -ArgumentList '--base-dir', "`"$Out\home\$n`"", '--preview-test', "`"$($dir -replace '\\', '/')`"", '--project', "http://127.0.0.1:48731/" -PassThru -RedirectStandardOutput "$dir\out.txt" -RedirectStandardError "$dir\log.txt"
  $null = $p.Handle
  $t = [Diagnostics.Stopwatch]::StartNew()
  $ok = $p.WaitForExit(80000)
  "run $n ended $ok after $([int]$t.Elapsed.TotalSeconds) s, code $(if ($ok) { $p.ExitCode })"
  Get-Content "$dir\log.txt" | Select-String '^FAIL'
  if (-not $ok) { Get-Content "$dir\log.txt" -Tail 2; Show-Stacks $p; $p.Kill(); $bad++; if ($bad -ge 2) { break } }
}
$page.Kill()
