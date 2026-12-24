# For the installer and the uninstaller, which cannot replace a program that runs: the app and any server started
# from the installed folder. The background service runs a copy of its own elsewhere and is left alone.
# usage: stop.ps1 -Folder BIN -Support PROGRAM_FOLDER [-Check | -Force]
#   -Check only looks. Without it, the app is asked to close its window, which also ends its server. -Force then ends
#   what is left. Exit code 3: something still runs.
param([Parameter(Mandatory)][string]$Folder, [Parameter(Mandatory)][string]$Support, [switch]$Check, [switch]$Force)
$inside = $Folder.TrimEnd('\') + '\'
function Find-Running { @(Get-Process | Where-Object { try { $_.Path -and $_.Path.StartsWith($inside, [StringComparison]::OrdinalIgnoreCase) } catch { $false } }) }
$running = Find-Running
if (-not $running) { exit 0 }
if ($Check) { $running | ForEach-Object { Write-Output "Running: $($_.Path)" }; exit 3 }
Add-Type -Namespace BloodcodeSetup -Name Win -MemberDefinition @'
delegate bool Each(IntPtr window, IntPtr data);
[DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
[DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
public static void Close(uint wanted) { // WM_CLOSE to each window without an owner, hidden ones too
  EnumWindows((w, d) => { uint p; GetWindowThreadProcessId(w, out p); if (p == wanted && GetWindow(w, 4) == IntPtr.Zero) PostMessageW(w, 0x0010, IntPtr.Zero, IntPtr.Zero); return true; }, IntPtr.Zero);
}
'@
$apps = @($running | Where-Object { $_.Path.StartsWith("${inside}app\", [StringComparison]::OrdinalIgnoreCase) })
$apps | ForEach-Object { [BloodcodeSetup.Win]::Close([uint32]$_.Id) }
if ($apps) { for ($i = 0; $i -lt 60 -and (Find-Running); $i++) { Start-Sleep -Milliseconds 250 } }
if ($Force) {
  # The browser version ran its server in a console window, whose script would go on once the server ends.
  Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf("$($Support.TrimEnd('\'))\Bloodcode.cmd", [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Find-Running | Stop-Process -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 40 -and (Find-Running); $i++) { Start-Sleep -Milliseconds 250 }
}
$left = Find-Running
$left | ForEach-Object { Write-Output "Still running: $($_.Path)" }
if ($left) { exit 3 }
exit 0
