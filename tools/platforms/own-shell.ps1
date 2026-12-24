# Makes pwsh.exe in the folder INTO: Windows PowerShell without the user's profile and typing history.
# usage: own-shell.ps1 INTO      (with Windows PowerShell; newer ones cannot make programs)
# T3 Code starts PowerShell with the profile, as it should. PowerShell looks for profile and history in
# the account's folders whatever the environment says, so the check puts INTO first in PATH, where the
# server finds this one. It starts the real one in the same console and passes everything else on.
param([Parameter(Mandatory)][string]$Into)
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Diagnostics;
static class OwnShell {
    static int Main() {
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string rest = end <= 0 || end >= line.Length ? "" : line.Substring(end);
        string args = "-NoProfile " + rest;
        // What follows -Command, always the last option here, is all one script.
        if (rest.IndexOf("-NoExit", StringComparison.OrdinalIgnoreCase) >= 0) args += " ; try { Set-PSReadLineOption -HistorySaveStyle SaveNothing } catch { }";
        // Ctrl+C is for the shell and what runs in it. A handler, unlike ignoring it, is not inherited.
        Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
        ProcessStartInfo start = new ProcessStartInfo(@"REAL", args);
        start.UseShellExecute = false;
        using (Process shell = Process.Start(start)) { shell.WaitForExit(); return shell.ExitCode; }
    }
}
'@
Add-Type -TypeDefinition $source.Replace('REAL', (Join-Path $PSHOME 'powershell.exe')) -OutputType ConsoleApplication -OutputAssembly (Join-Path $Into 'pwsh.exe')
