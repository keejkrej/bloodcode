# The server on Windows x64: handover

State on 2026-12-24. All of this was written on a Mac, and then run for the first time on one Windows 11
Pro machine (10.0.26300, x64) with PowerShell 7.7 and Windows PowerShell 5.1. What came of it is under
"What was tried". The background service is still missing.

## Leave the T3 Code in use alone

- It lives in `%USERPROFILE%\.t3`, which is also where our `t3.exe` goes when nothing says otherwise.
  Set `$env:T3CODE_HOME` to a new folder in every shell, and also pass `--base-dir` and `--port`.
- Never use port 3773, never stop a process you did not start, and never end one by its name.
- Do not touch its scheduled task (`schtasks /query` only) or `%USERPROFILE%\.t3\userdata`.
- Listening on all addresses (`--lan`, `--host 0.0.0.0`) makes the firewall ask the person at the
  machine. Ask that person first.
- The other rules in `docs/PLAN.md` hold too.

## First run: with what a Mac built

This installs nothing. The machine needs Windows 10 or 11 (x64) and Git, which T3 Code needs anyway.

1. On the Mac, in the checkout:

   ```sh
   . tools/dev-env.sh platforms
   tools/platforms/windows-bundle.sh          # makes out/windows-bundle, about 100 MB
   ```

2. Copy that folder as a whole to a new folder on the Windows machine, such as `D:\t3-try`. It holds:

   | | |
   | --- | --- |
   | `t3.exe` | The server, from `tools/platforms/build.sh windows-x64`. It needs no other file to start. |
   | `client\` | Our web client, from `web/build`. The server looks for it beside `t3.exe`. |
   | `tools\test-server.mjs`, `tools\workspace-check.mjs`, `tools\platforms\*` | The check. The scripts find each other by these places. |
   | `node\node.exe` | Node 24, only for the check. T3 Code itself does not use it. |
   | `WINDOWS.md`, `COMMIT.txt` | This page, and the commit all of it was built from. |

   There is no installer and nothing to undo: to be rid of it, delete the folder.

3. In that folder on Windows:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\check.ps1 .\t3.exe
   ```

4. Then go through the list under "What was tried" by hand.

To try a change, edit it in a checkout, build `t3.exe` on the Mac again and copy that one file. Stop the
server first: Windows does not replace a program that runs.

## What the check does

It takes a few minutes and is safe beside a T3 in use: everything is in one new temporary folder, there
is no option for another home, port 3773 is refused, Codex and Claude Code are stand-ins, it stops only
what it started, and it opens no window.

T3 Code starts PowerShell with the user's profile, as the original does. The check must not, so it makes a
`pwsh.exe` of its own in the temporary folder (`own-shell.ps1`), which the server finds first and which
starts Windows PowerShell without profile and typing history. If that one cannot be made, for example
because the machine's rules forbid unknown programs, the check stops before it opens a terminal. So it does
not show how PowerShell 7 or a real profile behaves; step 9 below does.

`docs/PLATFORMS.md` lists what it checks. Parts of their own for Windows: Codex as npm's batch file, Claude
Code as an unknown batch file with `&` in its name, a setup script in PowerShell, file names that
reach hidden streams (`a.txt:x`) or leave the folder with `\`, folder junctions in place of links,
Ctrl+C in place of SIGTERM (`ctrl-c.ps1`), and that `t3 service install` refuses.

`attack.mjs` and `work.mjs` in `server/src/tools/check` run on Windows too, each with a program and a free
port: `node server\src\tools\check\work.mjs T3_BINARY PORT`. The checks of pull requests
(`tools/stand-ins.mjs`) and the database driver's (`server/schema/driver`) run on macOS and Linux only.

## What was tried

Each step needs the ones before it. Steps 1 to 9 are what `check.ps1` does; when it fails, try
the step by hand. On that one machine everything here worked in the end, except what was not tried: step 11,
because of the firewall's question, and in step 17 a second drive, which the machine does not have.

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
| 14 | An older home is brought up to date | `store/upgrade.blood` | Only on a home made for this, never on a copy of the user's. The backup beside the database, and its size. |
| 15 | An agent uses T3's own tools: starts a thread, asks for a browser | `tools`, `provider/session.blood` | Codex and Claude Code reach the server's `/mcp` address with their token. |
| 16 | Pull requests of a project, with the user's `gh` | `pulls` | Reading only: `gh` is signed in as a real person. `gh.exe` is found, links and local branches match. |
| 17 | A home on another drive, with blanks, umlauts, over 260 characters | `platform/paths.blood` | |

What that machine settled, for itself at least:

- Ctrl+C reaches the server also when its parent had it turned off.
- Programs that the server starts get no console window, and none shares the server's console.
- The server answers 1.1 to 1.5 seconds after its start, with `PATH` read through PowerShell.
- Neither Defender nor SmartScreen objected to the unsigned `t3.exe`. It was unpacked from an archive that no
  browser had fetched, so SmartScreen had no reason to look.
- `Win32_Process`, which only the check scripts use, is allowed.
- A real Claude Code turn asked for its command, ran it once approved and answered. The real Codex started, but it
  wanted to read a file first, so its turn was stopped, and an approved command of it is still to be seen.

## Second: build there, only after the user's yes

It needs LLVM 16 or newer (`clang`, `lld-link`) and Visual Studio's
C++ build tools with a Windows SDK, several gigabytes that stay installed. **Ask the user before installing them:**

```powershell
winget install LLVM.LLVM
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Then, in the checkout:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\build.ps1      # out\windows-x64\t3.exe
```

It fetches Blood 0.0.21 (118 MB), SQLite's source and, if there is no Node 22, Node, all pinned, into
`%LOCALAPPDATA%\bloodcode`. It installs nothing. The first build took eight minutes, later ones one.

A machine with Zig needs no LLVM: `zig clang`, `zig lld-link` and `zig ar` are the same programs. Three small
programs named `clang.exe`, `lld-link.exe` and `llvm-ar.exe` that pass their arguments on, and `BLOOD_CC` with
the path of the first, are enough. Zig's `clang` does not look for Visual Studio, so `INCLUDE` and `LIB` must
come from `vcvars64.bat`, and it needs `-resource-dir ZIG\lib --target=x86_64-pc-windows-msvc`.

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

`t3.exe` from the Mac is linked with mingw-w64's libraries instead of Microsoft's, so a fault seen in only
one of the two builds points at the build.

Unit tests: `$env:BLOODCODE_TEST = "server/src/platform server/src/cli wire"`, then `build.ps1`.
Start with these. 56 of their 72 passed. The tests were not ported, so what fails on Windows says little yet: they
expect `/` in paths and Unix file modes, put paths into JSON without escaping them, look for Git only in
`/usr/bin`, or use stand-in shell scripts (`#!/bin/sh`). With `core.autocrlf` on, "files go back" fails as well;
the original's tests switch that off. Each failure was looked at, and what it is about was tried in a running
server where that was in doubt. Porting them is still to be done.

## Known gaps

Each of the first three is refused with a message.

- **Background service.** The original registers a task with the Task Scheduler
  (`apps/server/src/cloud/bootService.ts`) that starts `serviceLauncher.ts`. Ours has none:
  `t3 service install` says so, and `t3 up` falls back to a server in the terminal. This is the next thing to
  write; see the next part.
- `--bootstrap-fd` other than 0. A desktop app for Windows would use standard input.
- Setup scripts when the machine has only `cmd.exe`; the original refuses the same.
- Everything that `docs/status/server.md` lists as missing on every system.
- Live output of a Claude command while it runs. The original leaves it out on Windows too.
- The server does not notice that a desktop app which started it is gone; the original neither.
- Secret files get the rights of their folder. Below the user's profile only that user, administrators and the system can read them; a home elsewhere may be open to others.
- WSL paths (`\\wsl$\...`), drives of other machines, and Windows on ARM were not considered beyond the path rules.
- The desktop app does not build for Windows, and `tools/dev-env.sh` is for `sh` only.

## The background service: what the original does, and what ours needs

Read from the original at `6269920` (`cloud/bootService.ts`, `serviceLauncher.ts`), not tried: no task was
registered. **Its task has one name for each Windows account, not for each home, so a test of ours on a
machine with T3 Code in use would replace that person's service.** Test it in another account or another machine.

**The task.** Its name is `t3code-USERDOMAIN-USERNAME`. Its file is `%LOCALAPPDATA%\t3code\t3code-task.xml`,
UTF-16LE with a byte order mark and without an XML declaration. Without `LOCALAPPDATA` or a user name the
service is unsupported. The file says, as version 1.2:

- Triggers: at the logon of `USERDOMAIN\USERNAME`, and from 2000-01-01T00:00:00 every minute (`PT1M`). The
  second one is the restart: `conhost` always reports 0, so restarting on failure would never happen.
- Principal: that user, `InteractiveToken`, `LeastPrivilege`. So nothing asks for an administrator, and the
  service runs only while the user is signed in.
- Settings: `IgnoreNew` for a second instance, batteries do not matter, no time limit (`PT0S`), priority 5
  (the usual 7 is below normal).
- Action: `%SystemRoot%\System32\conhost.exe` in the user's home folder, with
  `--headless "VERSION\t3.exe" "__service-launcher" "--base-dir" "HOME" "--log-file" "LOGS\boot-service.log" "--service-unit" "t3code-task.xml"`.
  Each argument is quoted and backslashes at its end are doubled. `--headless` is what keeps a window away. The
  launcher takes flags because a task can neither set variables nor redirect output.

**Commands**, all `%SystemRoot%\System32\schtasks.exe` with `/TN NAME`:

| | |
| --- | --- |
| Install | Stop the old one, write the state, then the file, `/Create /XML FILE /F`, `/Run`. |
| Stop | `/Change /DISABLE` first, or the minute trigger starts it again. Then `/End`, then wait up to 120 s until the launcher's lock is free. |
| `/End` refused | Find the `conhost.exe` whose command line holds `"__service-launcher" "--base-dir" "HOME"` through `Win32_Process`, and `taskkill /PID N /F`. |
| Start again | `/Change /ENABLE`, or `/Create` when it is gone, then `/Run`. |
| Restart from inside the service | `/Create`, `/End`, `/Run`. `/End` ends only `conhost`; the old launcher stops in order while the new one waits for the lock. |
| Install without starting | `/Create`, with `<Enabled>false</Enabled>` in the settings if the task was disabled or absent. |
| Remove | Stop, then `/Delete /F`. |
| Status | `/Query /XML` for whether it is disabled, the launcher's lock for whether it runs. `/Query /HRESULT` ends with `0x80070002` when there is no such task. |

**What ours has to do**, in `cli/service.blood` and `cli/launcher.blood`:

1. A third kind of `Host` beside launchd and systemd, with the file, its `UTF-16LE` form and the steps above.
   `Step` knows only programs; waiting for the lock and disabling need steps of their own.
2. `refuse_others` before anything else. The file cannot carry our mark as a variable, so put it into the
   `Description`, and read home and program back out of the `Arguments`. A task that exists without
   its file counts as another's.
3. The launcher reads `--log-file` and `--service-unit`, and writes its own lines and the server's output
   to that log itself.
4. A lock in `runtime\service-launcher.lock`: an exclusive SQLite transaction, as the original's, so that
   each sees the other. It is taken before the state is read again.
5. A stop. `/End` kills `conhost` without a word, and the launcher learns of it only through its console. Ours
   must notice that too, as `CTRL_CLOSE_EVENT` or as the end of its standard input, and has only
   seconds for the first. Which of the two arrives below `conhost --headless` has to be tried.
6. Passing the stop on. `launch` kills the server with `Signal.Term`, which on Windows ends it at once. The original
   sends a message through a pipe. Ours could start the server in the same console and send it Ctrl+C, which it
   understands already, or give it standard input and close that.
7. `free_kib` asks `df`, which Windows does not have, so the launcher would never wait for space.
8. When the launcher fails, it runs `/End` on its own task. Agents that were left behind would otherwise keep
   `conhost`, and so the task, alive, and the minute trigger would never start it again.
9. What the server starts ends with it, through job objects. So a `t3 service restart` that runs inside the
   service would be ended by its own `/End` before it gets to `/Run`. It has to leave that job first, or trust
   the minute trigger to start the service again.
