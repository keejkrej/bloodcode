# The server on Windows x64: handover

State on 2026-12-24. All of this was written on a Mac. `t3.exe` builds and links there, and
**it was never run**, nor were the PowerShell scripts. This page is for the person or agent who tries it
on a real Windows machine.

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

4. Then go through the list under "Never run" by hand.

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

The checks of the agents' tools and pull requests (`server/src/tools/check`, `tools/stand-ins.mjs`) and the
database driver's (`server/schema/driver`) run on macOS and Linux only.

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
| 14 | An older home is brought up to date | `store/upgrade.blood` | Only on a home made for this, never on a copy of the user's. The backup beside the database, and its size. |
| 15 | An agent uses T3's own tools: starts a thread, asks for a browser | `tools`, `provider/session.blood` | Codex and Claude Code reach the server's `/mcp` address with their token. |
| 16 | Pull requests of a project, with the user's `gh` | `pulls` | Reading only: `gh` is signed in as a real person. `gh.exe` is found, links and local branches match. |
| 17 | A home on another drive, with blanks, umlauts, over 260 characters | `platform/paths.blood` | |

Things only a real machine can settle:

- Whether Ctrl+C reaches the server when its parent had it turned off, as some launchers do.
- Whether a console window flashes when the server runs without a console and starts a program.
- How long reading `PATH` takes at start: it runs PowerShell once, and again with the user's profile when Node is not found.
- Whether Defender or SmartScreen objects to an unsigned `t3.exe`.
- Whether `Win32_Process`, which only the check script uses, is allowed there. The server uses `CreateToolhelp32Snapshot`.

## Second: build there, only after the user's yes

This is worth it once the first run shows that there is much to change. It needs LLVM 16 or newer (`clang`, `lld-link`) and Visual Studio's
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

`t3.exe` from the Mac is linked with mingw-w64's libraries instead of Microsoft's, so a fault seen in only
one of the two builds points at the build.

Unit tests: `$env:BLOODCODE_TEST = "server/src/platform server/src/cli wire"`, then `build.ps1`.
Start with these. Tests with stand-in shell scripts (`#!/bin/sh`) in `provider`, `terminal`, `vcs` and
`config` were not ported, so failures there say nothing yet.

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
