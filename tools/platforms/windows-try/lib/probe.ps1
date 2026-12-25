# Probe: runs the tests of $Folders and tells each half minute what runs and how much it worked, with stacks now and then.
param([string]$Folders, [int]$Minutes = 150, [int[]]$StacksAt = @(12, 25, 40, 60, 90, 120))
$ErrorActionPreference = 'Continue'
$env:BLOOD_TEST_PROFILE = '1'
$results = (New-Item -ItemType Directory -Force -Path "$PSScriptRoot\..\..\..\..\out\results").FullName
$name = ($Folders -split ' ')[0] -replace '/', '-'
$log = "$results\tests-$name.log"
$cdb = "${env:ProgramFiles(x86)}\Windows Kits\10\Debuggers\x64\cdb.exe"
$p = Start-Process -FilePath cmd.exe -ArgumentList "/d /c `"`"$PSScriptRoot\tests.cmd`" $Folders`"" -PassThru -NoNewWindow
$null = $p.Handle
$start = [DateTime]::UtcNow
$told = 0; $done = @{}
function Get-Family {
  $all = @(Get-CimInstance Win32_Process)
  $ids = @{ [uint32]$p.Id = $true }
  do { $more = $false; foreach ($q in $all) { if (-not $ids[$q.ProcessId] -and $ids[$q.ParentProcessId]) { $ids[$q.ProcessId] = $true; $more = $true } } } while ($more)
  $all | Where-Object { $ids[$_.ProcessId] -and $_.Name -notin 'cmd.exe', 'conhost.exe', 'powershell.exe' }
}
while (-not $p.WaitForExit(30000)) {
  $min = ([DateTime]::UtcNow - $start).TotalMinutes
  $lines = @(try { $f = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite'); $r = [IO.StreamReader]::new($f); $r.ReadToEnd() -split "`r?`n"; $r.Dispose() } catch { })
  if ($lines.Count -gt $told) { $lines[$told..($lines.Count - 1)] | Where-Object { $_ -notmatch 'warning C4|^[\w-]+\.c$' } | Select-Object -Last 40 | ForEach-Object { "  | $_" }; $told = $lines.Count }
  $family = @(Get-Family)
  $os = Get-CimInstance Win32_OperatingSystem
  '== {0:n1} min, {1:n1} GB free, {2} processes' -f $min, ($os.FreePhysicalMemory / 1MB), $family.Count
  $family | Group-Object Name | ForEach-Object { $_.Name + ' x' + $_.Count } | Join-String -Separator ', '
  $family | Sort-Object { $_.UserModeTime } -Descending | Select-Object -First 6 | ForEach-Object {
    $line = "$($_.CommandLine)"; if ($line.Length -gt 170) { $line = $line.Substring(0, 80) + ' ... ' + $line.Substring($line.Length - 85) }
    '   {0,6} cpu {1,7:n1}s mem {2,6:n0} MB  since {3:HH:mm:ss}  {4}' -f $_.ProcessId, (($_.UserModeTime + $_.KernelModeTime) / 1e7), ($_.WorkingSetSize / 1MB), $_.CreationDate, $line }
  foreach ($at in $StacksAt) {
    if ($min -ge $at -and -not $done[$at]) {
      $done[$at] = $true
      foreach ($q in $family | Select-Object -First 12) { "### at $at min: $($q.Name) $($q.ProcessId) $($q.CommandLine)" | Out-File "$results\stacks-$name.txt" -Append; & $cdb -pv -p $q.ProcessId -c '~*k 30; qd' 2>&1 | Select-Object -Skip 45 | Out-File "$results\stacks-$name.txt" -Append }
    }
  }
  if ($min -gt $Minutes) { 'time is up'; taskkill /T /F /PID $p.Id; exit 1 }
}
"ended with $($p.ExitCode) after $(([DateTime]::UtcNow - $start).TotalMinutes) min"
exit $p.ExitCode
