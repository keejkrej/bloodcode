# Probe: the dragged file of 30-shell.ps1 again and again, with the time of each event.
param([string]$Package, [string]$Out, [int]$Times = 14)
. "$PSScriptRoot\..\lib\app.ps1"
Add-Type -Namespace BloodcodeTry -Name Shell -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr more);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
'@
$user32 = [BloodcodeTry.Shell]
$Package = (Resolve-Path $Package).Path; $Out = (New-Item -ItemType Directory -Force $Out).FullName
$exe = Join-Path $Package 'app\Bloodcode.exe'
$drag1 = Get-Content -Raw "$PSScriptRoot\..\lib\drag.ps1"
$stamp = 'function T([string]$w) { [IO.File]::AppendAllText("$Told.times", "$([DateTime]::UtcNow.ToString("HH:mm:ss.fff")) $w`n") }'
$drag1 = $drag1.Replace('Add-Type -AssemblyName System.Windows.Forms, System.Drawing', "Add-Type -AssemblyName System.Windows.Forms, System.Drawing`n$stamp")
$drag1 = $drag1.Replace('$form.Add_MouseDown({', "`$form.Add_QueryContinueDrag({ T `"continue `$(`$_.Action) keys `$(`$_.KeyState)`" })`n`$form.Add_GiveFeedback({ T `"over `$(`$_.Effect)`" })`n`$form.Add_MouseDown({`n  T 'down'")
$drag1 = $drag1.Replace('  $form.Close()', "  T 'done'`n  `$form.Close()")
Set-Content "$Out\drag.ps1" $drag1
$bad = 0
for ($n = 1; $n -le $Times; $n++) {
  $shots = (New-Item -ItemType Directory -Force "$Out\$n").FullName
  Save-Orange "$shots\drop.png"; Copy-Item "$shots\drop.png" "$shots\dragged.png"
  $drag = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList "-NoProfile -STA -File `"$Out\drag.ps1`" -File `"$shots\dragged.png`" -Told `"$shots\drag.txt`"" -PassThru -RedirectStandardError "$shots\drag.log" -RedirectStandardOutput "$shots\drag.out"
  Wait-For 'window to drag from' { Test-Path -LiteralPath "$shots\drag.txt.ready" } 60 $drag | Out-Null
  $env:BLOODCODE_TEST_SEEN = '1'
  $p = Start-Process -FilePath $exe -ArgumentList '--self-test', "`"$shots`"", '--base-dir', "`"$shots\home`"" -PassThru -RedirectStandardOutput "$shots\self-test.out" -RedirectStandardError "$shots\self-test.log"
  $null = $p.Handle
  function T([string]$w) { [IO.File]::AppendAllText("$shots\check.times", "$([DateTime]::UtcNow.ToString("HH:mm:ss.fff")) $w`n") }
  function Read-Log { try { $f = [IO.File]::Open("$shots\self-test.log", 'Open', 'Read', 'ReadWrite'); $r = [IO.StreamReader]::new($f); $r.ReadToEnd(); $r.Dispose() } catch { '' } }
  $dragged = $false; $small = $false
  for ($i = 1; $i -le 300 -and -not $p.HasExited; $i++) {
    Start-Sleep -Milliseconds 160
    if (-not $dragged -and (Read-Log) -match 'orange, as it is') {
      $dragged = $true
      $to = Get-Windows $p | Where-Object { $_.Class -eq 'BloodUiWindowClass' } | Select-Object -First 1
      T 'press'
      $user32::SetCursorPos(30, 30) | Out-Null
      $user32::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
      for ($s = 1; $s -le 10; $s++) { Start-Sleep -Milliseconds 40; $user32::SetCursorPos(30 + [int](($to.X + $to.W / 2 - 30) * $s / 10), 30 + [int](($to.Y + $to.H / 2 - 30) * $s / 10)) | Out-Null; $user32::mouse_event(1, 1, 0, 0, [IntPtr]::Zero) }
      Start-Sleep -Milliseconds 80
      T 'there'
      Save-Screen "$shots\drag.png"
      T "release, minimized: $($user32::IsIconic($to.Handle))"
      $user32::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
      Start-Sleep -Milliseconds 300
    }
    if ($dragged -and -not $small -and $user32::IsIconic($to.Handle)) { $small = $true; T 'minimized' }
  }
  $env:BLOODCODE_TEST_SEEN = $null
  if (-not $p.HasExited) { "HANG"; Show-Stacks $p; $p.Kill() }
  if (-not $drag.WaitForExit(3000)) { $drag.Kill() }
  $took = "$(Get-Content -LiteralPath "$shots\drag.txt" -ErrorAction SilentlyContinue)"
  if ($took -ne 'Copy') { $bad++ }
  "== $n took: $took, exit code $($p.ExitCode)"
  @(Get-Content "$shots\check.times") + @(Get-Content "$shots\drag.txt.times" -ErrorAction SilentlyContinue | ForEach-Object { "     $_" }) | Sort-Object { $_.Trim() } | Group-Object { $_.Trim().Substring(13) } | ForEach-Object { "$($_.Group[0])$(if ($_.Count -gt 1) { ' .. ' + $_.Group[-1].Trim().Substring(0, 12) })" }
}
"$bad of $Times drags were not taken"
