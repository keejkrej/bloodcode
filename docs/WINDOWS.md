# The server on Windows x64: handover

State on 2026-12-24. All of this was written on a Mac. `t3.exe` builds and links there, and
**it was never run**, nor were the PowerShell scripts. This page is for the person or agent who starts with
a checkout on a real Windows machine.

## Leave the T3 Code in use alone

- It lives in `%USERPROFILE%\.t3`, which is also where our `t3.exe` goes when nothing says otherwise.
  Set `$env:T3CODE_HOME` to a new folder in every shell, and also pass `--base-dir` and `--port`.
- Never use port 3773, never stop a process you did not start, and never end one by its name.
- Do not touch its scheduled task (`schtasks /query` only) or `%USERPROFILE%\.t3\userdata`.
- Listening on all addresses (`--lan`, `--host 0.0.0.0`) makes the firewall ask the person at the
  machine. Ask that person first.
- The other rules in `docs/PLAN.md` hold too.

## Build

The machine needs Windows 10 or 11, Git, LLVM 16 or newer (`clang`, `lld-link`) and Visual Studio's
C++ build tools with a Windows SDK. Installing them needs the user's yes:

```powershell
winget install LLVM.LLVM
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Then, in the checkout:

```powershell
powershell -ExecutionPolicy Bypass -File tools\platforms\build.ps1      # out\windows-x64\t3.exe
```

It fetches Blood 0.0.21 (118 MB), SQLite's source and, if there is no Node 22, Node, all pinned, into
`%LOCALAPPDATA%\bloodcode`. It installs nothing. The first build should take a few minutes.

Blood itself need not be installed. The project uses 0.0.20, but 0.0.21 is the first for Windows, and
with it the desktop app's packages cannot be resolved. So the script builds the server alone, in a
copy at `out\windows-src` that it makes anew each time. Change code in the checkout. To have
`blood` in a shell for `check`, `test` and `show`, run a build once, then:

```powershell
$c = "$env:LOCALAPPDATA\bloodcode"; $b = "$c\blood-0.0.21-win32-x64"
$env:PATH = "$b\bin;$env:PATH"; $env:BLOOD_STD_STORE = "$b\share\blood\std-store"
$env:BLOOD_PKG_CACHE = "$c\packages-0.0.21"; $env:BLOOD_TOOLCHAIN = 'local'; $env:BLOOD_CPU = 'generic'
cd out\windows-src; blood check server
```

**Without build tools** on that machine, build on a Mac and copy the one file:
`tools/platforms/build.sh windows-x64`. It links with mingw-w64's libraries instead of Microsoft's,
so a fault seen in only one of the two builds points at the build.

For the web client run `web/build OUT_DIR` on a Mac or Linux and copy the folder to `client\` beside
`t3.exe`. The check below does without it.

## Check

```powershell
powershell -ExecutionPolicy Bypass -File tools\platforms\check.ps1 out\windows-x64\t3.exe
```

It needs Git, takes a minute or two, and is safe beside a T3 in use: everything is in one new temporary folder, there
is no option for another home, port 3773 is refused, Codex and Claude Code are stand-ins, and
it stops only what it started. It leaves one trace: it opens PowerShell in a terminal as T3 Code does,
so the user's profile runs, and the few lines typed stay in PowerShell's history.

`docs/PLATFORMS.md` lists what it checks. Parts of their own for Windows: Codex as npm's batch file, Claude
Code as an unknown batch file with `&` in its name, a setup script in PowerShell, file names that
reach hidden streams (`a.txt:x`) or leave the folder with `\`, folder junctions in place of links,
Ctrl+C in place of SIGTERM (`ctrl-c.ps1`), and that `t3 service install` refuses.

Unit tests: `$env:BLOODCODE_TEST = "server/src/platform server/src/cli wire"`, then `build.ps1`.
Start with these. Tests with stand-in shell scripts (`#!/bin/sh`) in `provider`, `terminal`, `vcs` and
`config` were not ported, so failures there say nothing yet.

## Never run: try in this order

Each step needs the ones before it. Steps 1 to 9 are what `check.ps1` does; when it fails, try
the step by hand.

| | What | Where | What to look for |
| --- | --- | --- | --- |
| 1 | `t3.exe --version`, `--help` | build scripts | Starts without a missing DLL. |
| 2 | `t3 serve --port 3999 --base-dir D:\x\home`, a second one on the same home | `config/files.blood` | Home created, exit code 78 for the second, `server-runtime.json` with the right pid. |
| 3 | `t3 pair`, `auth session issue`, the web client, `/ws` | `cli`, `http` | Sockets. Its loop waits with `WSAPoll`. |
| 4 | Ctrl+C, then ending it with the Task Manager | `cli/serve.blood` | It stops within seconds; no `git`, `node` or shell is left in either case. A job object must see to that. |
| 5 | A Git project: status, diff, worktrees, checkpoints | `vcs`, `platform/programs.blood` | Paths shown with the right slashes. Git's real `git.exe` is started, not its launcher. |
| 6 | Files: list, read, write, search, pictures | `files` | Nothing outside the project, no `.git`, no hidden stream, no credentials through short names (`PROGRA~1`). |
| 7 | Codex and Claude Code found and started | `platform/windows_path.blood`, `platform/programs.blood` | `PATH` from the registry and the profile. npm's `.cmd` files are read and their `node` script or `.exe` started directly; others go through `cmd.exe`. |
| 8 | A turn with the stand-in, then one trivial real one | `provider` | Arguments with quotes, line breaks and umlauts arrive whole. Stopping a turn ends its commands. |
| 9 | Terminals: PowerShell 7, Windows PowerShell, `cmd` | `terminal` | Typing, colours, resizing, closing, the name of the running program, idle processor load. ConPTY has no handle to wait on, so the server asks every 8 ms while something is written and every 40 ms otherwise. |
| 10 | A setup script for new worktrees | `orch/setup_script.blood` | Its exit code arrives, also with `exit 3`, quotes and several lines. |
| 11 | `--lan` (firewall, see above) | `cli/lan.blood`, `platform/windows.blood` | The address and adapter name; a caller from outside private networks is closed at once. |
| 12 | `t3 up`, `t3 status`, `t3 project add D:\...` | `cli` | Suggested commands can be pasted into PowerShell. |
| 13 | Scheduled tasks: next run, a gate script, the time zone shown | `orch/schedule.blood`, `platform/windows_path.blood` | Gate scripts run in `cmd.exe`, as the original's do. The zone's name comes from `icu.dll`; without it `UTC` is shown, though times stay right. |
| 14 | A home on another drive, with blanks, umlauts, over 260 characters | `platform/paths.blood` | |

Things only a real machine can settle:

- Whether Ctrl+C reaches the server when its parent had it turned off, as some launchers do.
- Whether a console window flashes when the server runs without a console and starts a program.
- How long reading `PATH` takes at start: it runs PowerShell once, and again with the user's profile when Node is not found.
- Whether Defender or SmartScreen objects to an unsigned `t3.exe`.
- Whether `Win32_Process`, which only the check script uses, is allowed there. The server uses `CreateToolhelp32Snapshot`.

## Known gaps

Each of the first three is refused with a message.

- **Background service.** The original registers a task with the Task Scheduler
  (`apps/server/src/cloud/bootService.ts`) that starts `serviceLauncher.ts`. Ours has none:
  `t3 service install` says so, and `t3 up` falls back to a server in the terminal. This is the next thing to write.
- `--bootstrap-fd` other than 0. A desktop app for Windows would use standard input.
- Setup scripts when the machine has only `cmd.exe`; the original refuses the same.
- Everything that `docs/status/server.md` lists as missing on every system.
- Live output of a Claude command while it runs. The original leaves it out on Windows too.
- The server does not notice that a desktop app which started it is gone; the original neither.
- Secret files get the rights of their folder. Below the user's profile only that user, administrators and the system can read them; a home elsewhere may be open to others.
- WSL paths (`\\wsl$\...`), drives of other machines, and Windows on ARM were not considered beyond the path rules.
- The desktop app does not build for Windows, and `tools/dev-env.sh` is for `sh` only.
