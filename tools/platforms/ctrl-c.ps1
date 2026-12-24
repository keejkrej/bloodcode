# Presses Ctrl+C in the console of another process. usage: ctrl-c.ps1 PID
# Windows has no signals: a program is told to stop through its console, or it is ended at once.
param([Parameter(Mandatory)][uint32]$Id)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace T3Check -Name Console -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint id);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint what, uint group);
'@
[void][T3Check.Console]::FreeConsole()
if (-not [T3Check.Console]::AttachConsole($Id)) { exit 2 }
# This process is in that console now too, and must live to report.
[void][T3Check.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
if (-not [T3Check.Console]::GenerateConsoleCtrlEvent(0, 0)) { exit 3 }
Start-Sleep -Milliseconds 200
exit 0
