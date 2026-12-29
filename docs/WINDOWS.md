# Bloodcode on Windows x64: handover

The desktop app is a window of its own with this server in it. Its installer, its updates and what they do are in
[Distribution](DISTRIBUTION.md#builds-on-github), its parts under "The desktop app" below. The rest of this page is
about the server.

State on 2026-12-24. All of this was written on a Mac, and then run for the first time on one Windows 11
Pro machine (10.0.26300, x64) with PowerShell 7.7 and Windows PowerShell 5.1. What came of it is under
"What was tried". The app and its installer run on a Windows Server 2025 runner, see `tools/platforms/setup/check.ps1`
and `tools/platforms/windows-try/`. The background service has only run there, see its section.

## Leave the T3 Code in use alone

- It lives in `%USERPROFILE%\.t3`, and ours in `%USERPROFILE%\.bloodcode`.
  For a trial set `$env:BLOODCODE_HOME` to a new folder in every shell, and also pass `--base-dir` and `--port`.
- Never use port 3773, never stop a process you did not start, and never end one by its name.
- Do not touch its scheduled task `t3code-DOMAIN-USER` (`schtasks /query` only) or `%USERPROFILE%\.t3\userdata`.
- Listening on all addresses (`--lan`, `--host 0.0.0.0`) makes the firewall ask the person at the
  machine. Ask that person first.
- `bloodcode service install` and `bloodcode up` register a scheduled task of our own, `bloodcode-DOMAIN-USER`. Run them only after the user's yes, or under a check's name (see "The background service").
- The other rules in `docs/PLAN.md` hold too.

## Who can read the home

The installer, the app and the server keep `userdata`, `runtime`, `caches` and `service.env` to the user, Local System and
the administrators, whatever the folder around them allows. What the installer repairs, refuses and leaves alone is in
[Distribution](DISTRIBUTION.md#windows-x64). The reason, from the source of Codex 0.180.0 (`windows-sandbox-rs/src/setup.rs`,
`setup_provisioning.rs`), not tried with the real Codex: its elevated sandbox runs commands under accounts of its own. It lets
their group `CodexSandboxUsers` read every folder directly in the user's, except a few such as `.ssh`, with all that is in it.

- An agent in that sandbox reads attached files and saved browser pictures by their path. So its group, and nobody else, is let
  into `userdata\attachments` and `userdata\browser-artifacts`: by the installer, and by the server when it starts and then once
  a second, because the sandbox can be set up at any time and the installer does not know a custom home. A command that such an
  agent runs within the first second after the setup can still be refused.
- The list is set by `platform/access_win.blood` for what the server has just made, by `t3_shell_private_folder` for what the app
  makes before its server runs, and by `tools/platforms/install.ps1`.
- When a sandboxed agent works directly in the user's folder, Codex lets two accounts change every folder in it: its group, and
  a mark for its programs that has only a number. The installer then stops and names both.
- A `service.env` made by hand can be read by whoever may read `.bloodcode`, until the server changes it or an update repairs it.

## Server package

See [Distribution](DISTRIBUTION.md) for a normal user installation and update.
The separate testing bundle below includes Node and integration scripts.

## First run: with what a Mac built

This installs nothing. The machine needs Windows 10 or 11 (x64) and Git, which T3 Code needs anyway.

1. On the Mac, in the checkout:

   ```sh
   . tools/dev-env.sh platforms
   tools/platforms/windows-bundle.sh          # makes out/windows-bundle, about 100 MB
   ```

2. Copy that folder as a whole to a new folder on the Windows machine, such as `D:\bloodcode-try`. It holds:

   | | |
   | --- | --- |
   | `bloodcode.exe` | The server, from `tools/platforms/build.sh windows-x64`. It needs no other file to start. |
   | `client\` | Our web client, from `web/build`. The server looks for it beside `bloodcode.exe`. |
   | `tools\test-server.mjs`, `tools\workspace-check.mjs`, `tools\platforms\*` | The check. The scripts find each other by these places. |
   | `node\node.exe` | Node 24, only for the check. Bloodcode does not use it. |
   | `WINDOWS.md`, `COMMIT.txt` | This page, and the commit all of it was built from. |

   There is no installer and nothing to undo: to be rid of it, delete the folder.

3. In that folder on Windows:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\check.ps1 .\bloodcode.exe
   ```

   With `--without-service` at the end it leaves out all of the service, for a user who has not agreed to that.

4. Then go through the list under "What was tried" by hand.

To try a change, edit it in a checkout, build `bloodcode.exe` on the Mac again and copy that one file. Stop the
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
Ctrl+C in place of SIGTERM (`ctrl-c.ps1`), and the first part of `service-check.mjs`: the service's launcher,
started by hand. No task is registered.

`attack.mjs` and `work.mjs` in `server/src/tools/check` run on Windows too, each with a program and a free
port: `node server\src\tools\check\work.mjs T3_BINARY PORT`. The checks of pull requests
(`tools/stand-ins.mjs`) and the database driver's (`server/schema/driver`) run on macOS and Linux only.

## What was tried

Each step needs the ones before it. Steps 1 to 9 are what `check.ps1` does; when it fails, try
the step by hand. On that one machine everything here worked in the end, except what was not tried: step 11,
because of the firewall's question, and in step 17 a second drive, which the machine does not have.

| | What | Where | What to look for |
| --- | --- | --- | --- |
| 1 | `bloodcode.exe --version`, `--help` | build scripts | Starts without a missing DLL. |
| 2 | `bloodcode serve --port 3999 --base-dir D:\x\home`, a second one on the same home | `config/files.blood` | Home created, exit code 78 for the second, `server-runtime.json` with the right pid. |
| 3 | `bloodcode pair`, `auth session issue`, the web client, `/ws` | `cli`, `http` | Sockets. Its loop waits with `WSAPoll`. |
| 4 | Ctrl+C, then ending it with the Task Manager | `cli/serve.blood` | It stops within seconds; no `git`, `node` or shell is left in either case. A job object must see to that. |
| 5 | A Git project: status, diff, worktrees, checkpoints | `vcs`, `platform/programs.blood` | Paths shown with the right slashes. Git's real `git.exe` is started, not its launcher. |
| 6 | Files: list, read, write, search, pictures | `files` | Nothing outside the project, no `.git`, no hidden stream, no credentials through short names (`PROGRA~1`). |
| 7 | Codex and Claude Code found and started | `platform/windows_path.blood`, `platform/programs.blood` | `PATH` from the registry and the profile. npm's `.cmd` files are read and their `node` script or `.exe` started directly; others go through `cmd.exe`. |
| 8 | A turn with the stand-in, then one trivial real one | `provider` | Arguments with quotes, line breaks and umlauts arrive whole. Stopping a turn ends its commands. |
| 9 | Terminals: PowerShell 7, Windows PowerShell, `cmd` | `terminal` | Typing, colours, resizing, closing, the name of the running program, idle processor load. ConPTY has no handle to wait on, so the server asks every 8 ms while something is written and every 40 ms otherwise. |
| 10 | A setup script for new worktrees | `orch/setup_script.blood` | Its exit code arrives, also with `exit 3`, quotes and several lines. |
| 11 | `--lan` (firewall, see above) | `cli/lan.blood`, `platform/windows.blood` | The address and adapter name; a caller from outside private networks is closed at once. |
| 12 | `bloodcode up`, `bloodcode status`, `bloodcode project add D:\...` | `cli` | Suggested commands can be pasted into PowerShell. Tried before `bloodcode up` could register the service. |
| 13 | Scheduled tasks: next run, a gate script, the time zone shown | `orch/schedule.blood`, `platform/windows_path.blood` | Gate scripts run in `cmd.exe`, as the original's do. The zone's name comes from `icu.dll`; without it `UTC` is shown, though times stay right. |
| 14 | An older home is brought up to date | `store/upgrade.blood` | Only on a home made for this, never on a copy of the user's. The backup beside the database, and its size. |
| 15 | An agent uses T3's own tools: starts a thread, asks for a browser | `tools`, `provider/session.blood` | Codex and Claude Code reach the server's `/mcp` address with their token. |
| 16 | Pull requests of a project, with the user's `gh` | `pulls` | Reading only: `gh` is signed in as a real person. `gh.exe` is found, links and local branches match. |
| 17 | A home on another drive, with blanks, umlauts, over 260 characters | `platform/paths.blood` | |

What that machine settled, for itself at least:

- Ctrl+C reaches the server also when its parent had it turned off.
- Programs that the server starts get no console window, and none shares the server's console.
- The server answers 1.1 to 1.5 seconds after its start, with `PATH` read through PowerShell.
- Neither Defender nor SmartScreen objected to the unsigned `bloodcode.exe`. It was unpacked from an archive that no
  browser had fetched, so SmartScreen had no reason to look.
- `Win32_Process`, which only the check scripts use, is allowed.
- A real Claude Code turn asked for its command, ran it once approved and answered.
- **An approved command of the real Codex has not worked, and that is Codex's sandbox, not this server.** In four turns
  with `agent-check.mjs` it asked for `mkdir yes-codex` alone once; the others were stopped because it wanted to look around first.
  The approved command ended with "access denied". `codex sandbox` 0.180.0 shows why without any model, with `windows.sandbox=unelevated`:
  - PowerShell 7 from the Microsoft Store, which Codex picks there, cannot be started in it at all, not even to print a word
    (`CreateProcessAsUserW failed: 5`), read-only or not.
  - `cmd` and Windows PowerShell start, but read-only, as in a supervised thread, they may not make the folder. With
    workspace-write they may.
  - Codex runs an approved command in the sandbox first, and asks again to run it without only when the output has words from a
    list, such as "permission denied". "Access is denied", as Windows says it, is not among them (its source, `sandboxing/src/violation.rs`).

  So a supervised command that writes works only if Codex itself asks to run it outside the sandbox. The original sends the same
  policy, sandbox and answer. Not tried: Codex's other sandbox on Windows, which needs an administrator to set up.

## Second: build there, only after the user's yes

A native build needs Strawberry Perl and NASM on the PATH for static OpenSSL, LLVM 16 or newer (`clang`, `lld-link`) and Visual Studio's
C++ build tools with a Windows SDK, several gigabytes that stay installed. **Ask the user before installing them:**

```powershell
winget install LLVM.LLVM
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Open an **x64 Native Tools Command Prompt** in the checkout. Verify that `cl.exe`, `nmake.exe`,
`perl.exe` and `nasm.exe` are on the PATH, then run the following command.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\build.ps1      # out\windows-x64\bloodcode.exe
```

It fetches Blood 0.0.21 (118 MB), SQLite and OpenSSL source and, if there is no Node 22, Node, all pinned, into
`%LOCALAPPDATA%\bloodcode`. It installs nothing. The first build compiles OpenSSL under MSVC with `nmake build_libs`.
The verified static libraries and headers are reused from the cache. This native Windows recipe
needs testing on a Windows machine after the OpenSSL change. A Mac rehearsal validates the
reduced workspace and pinned compiler using its own macOS libraries.

A machine with Zig needs no LLVM: `zig clang`, `zig lld-link` and `zig ar` are the same programs. Three small
programs named `clang.exe`, `lld-link.exe` and `llvm-ar.exe` that pass their arguments on, and `BLOOD_CC` with
the path of the first, are enough. Zig's `clang` does not look for Visual Studio, so `INCLUDE` and `LIB` must
come from `vcvars64.bat`, and it needs `-resource-dir ZIG\lib --target=x86_64-pc-windows-msvc`.

Blood itself need not be installed. The project uses 0.0.20, but 0.0.21 is the first for Windows. The script builds the
server alone, in a copy at `out\windows-src` that it makes anew each time. For the desktop app's tests the copy also
holds Blood's terminal pane as a package named `uiterm`, because 0.0.21 cannot resolve its own `ui.terminal`. Change code in the checkout. To have
`blood` in a shell for `check`, `test` and `show`, run a build once, then:

```powershell
$c = "$env:LOCALAPPDATA\bloodcode"; $b = "$c\blood-0.0.21-win32-x64-v1-14a9f40f751a"
$env:PATH = "$b\bin;$env:PATH"; $env:BLOOD_STD_STORE = "$b\share\blood\std-store"
$env:BLOOD_PKG_CACHE = "$c\packages-0.0.21"; $env:BLOOD_TOOLCHAIN = 'local'; $env:BLOOD_CPU = 'generic'
cd out\windows-src; blood check server
```

`bloodcode.exe` from the Mac is linked with mingw-w64's libraries instead of Microsoft's, so a fault seen in only
one of the two builds points at the build.

Unit tests: `$env:BLOODCODE_TEST = "server wire sqlite desktop"`, then `build.ps1`; `windows-try\lib\tests.cmd FOLDER...`
does the same from any prompt, and the workflow "Windows try" runs it on each branch `try/NAME`. A shorter start is
`"server/src/platform server/src/cli wire"`.

These tests were ported so that a failure on Windows means something: paths come in the system's own form, also inside
JSON, file modes are only compared where there are any, Git is found through `PATH` and does not see the user's own
settings, and the parts about links are left out where `can_link` says that none could be made, as Blood makes none on Windows.
What makes links there, `server/src/platform/links.blood`, is tested on every system. The other helpers are in
`server/src/platform/ground.blood`. All of them pass on that Windows machine, in about two minutes with four jobs. As
`PATH` is the real one there, run them with one that holds Git but no `gh`, `codex` or `claude`.

The tests marked `@tag("unix")` are left out on Windows, because they need a Unix shell for stand-in programs, Unix
signals, `launchd` or `systemd`. What covers the same on Windows, with the built `bloodcode.exe`:

| Left out | On Windows |
| --- | --- |
| A provider's session: start, a command, the answer, a restart of the server | `check.mjs` with its stand-in provider |
| A terminal: open, input, what runs in it | `check.mjs` |
| The service on launchd and systemd | `cli/tasks_tests.blood` with a made-up Task Scheduler, `service-check.mjs` |
| Interrupts, a rewind, a changed option, a crash; `up` and `status`; names, skills and commands from the CLIs; pull requests through `gh`; the desktop app's bootstrap line | not covered by a check |

## Codex accounts beside a shared home

An additional Codex account has a home of its own beside the usual one, which it shares through links (`shadow.blood`). Nothing
is copied or kept in step. Only these names are ever linked or looked at:

| Names | |
| --- | --- |
| `sessions`, `archived_sessions`, `thread-writer-locks` | Needed. Without them the account would not see the same threads, or two programs could write one thread. If the shared home lacks one, it is made there, empty. |
| `skills`, `agents`, `mcp-oauth-locks`, `config.toml`, `AGENTS.md`, `hooks.json`, `history.jsonl` | Linked if the shared home has them and the account has nothing under the name. What the account has there is its own and stays. `config.toml` has exceptions, below. |

Everything else belongs to the home it is in, whatever a later Codex adds: `auth.json`, the sign-ins to MCP servers
(`.credentials.json`, `secrets`), plugins, `rules`, caches, and the folders of Codex's own service. The databases are the shared ones,
through `CODEX_SQLITE_HOME` and not by links. An account folder that the original laid out, with links to other names too, works as it is.

Plugins have to be installed for each account, also those that a shared `config.toml` names and those that come with the Codex app.
At each start Codex deletes the plugins from `plugins/cache` that the signed-in ChatGPT account has not installed, so in one folder
the accounts would delete each other's. Where an older version or the original has linked `plugins`, that link stays; to end it,
remove the link by hand.

`config.toml` is not linked while the shared one sets `forced_login_method` or `forced_chatgpt_workspace_id` at its top level, or
cannot be read: Codex deletes the sign-in of an account that does not match them. Nor is it while the shared one has Amazon Bedrock as
its `model_provider` (`amazon-bedrock` or `amazon-bedrock-runtime`): when an account signs out, Codex takes the provider, the `model`
and the AWS region and profile out of `config.toml`, and through a link out of the shared one. The account then uses a `config.toml` of
its own, and to go on with a Bedrock thread there it needs Bedrock set up in that. A link that is already there stays, also when such a
setting is added to the shared file later. So before you add one, remove the link by hand, for a `forced_` setting from each account that
does not match, for Bedrock from every account.

On Windows it is not linked either while the shared one turns on Codex's elevated sandbox (`sandbox = "elevated"` under `[windows]`, or
the older `elevated_windows_sandbox` under `[features]`). That sandbox runs commands as the users `CodexSandboxOffline` and
`CodexSandboxOnline`. A computer has one pair of them, but each home keeps their passwords for itself, in `.sandbox-secrets`. A home
that lacks them sets new ones, mostly after Windows has asked for an administrator, and those in the other home are wrong from then on.
With the setting in two homes, they would do that to each other at every change between them. So use the elevated sandbox in one home
of a computer only, also when the account has a `config.toml` of its own, and `sandbox = "unelevated"` in the others. That one needs no
users. This is from the source of 0.180.0 (`windows-sandbox-rs/src/identity.rs`, `setup_provisioning/sandbox_users.rs`); it was not
tried on a Windows machine. Here too, remove a link that is already there by hand.

**Rules for commands are not shared, and that includes those that forbid a command.** A command that a file in `rules` of the shared home
forbids, or lets run only after a question, is not stopped by it in the account: with full access it simply runs, and nothing says so.
Before you use a new account, copy the `.rules` files from the shared home's `rules` folder into a `rules` folder in the account's, and
again when you change them. Copy them: Codex passes over a `.rules` file that is a link.

The folder is not linked because of the commands that you always allow, which are in it too (`rules/default.rules`). Codex 0.180 cleans
that file up once in every home, so in one folder each new account would take rules away that were allowed since. In a copy it
takes them from the copy only. Where an older version or the original has linked `rules`, that link stays; to end it, remove the link
by hand and put a copy in its place.

Codex reads a relative path in `config.toml`, such as `model_instructions_file = "instructions.md"`, from the home it runs in, also
when `config.toml` is a link. If the file is not there, no thread starts in the account, and the error names the missing file. Write
the full path in `config.toml`, or put the file into the account's home too. `config.toml` is shared all the same: without it Codex
does not open threads that use a model provider named there.

Codex reads `.env` only from the home it runs in, and Bloodcode does not share it, since it can hold the keys of an account. If a model
provider in `config.toml` takes its key from a variable (`env_key`) that is set in the shared home's `.env`, a message in the account
fails and the error names the missing variable. Set it in a `.env` in the account's home too.

An MCP server's sign-in may be in the system's keyring, by default on macOS and Linux, and is then the same in every home. The lock with
which only one Codex at a time renews it is in `mcp-oauth-locks` of the home it runs in; Codex itself does not keep two homes apart there. The
link does, but it is made only if the shared home has that folder before the account makes one. To be sure of it, make the folder
`mcp-oauth-locks` in the shared home before you add the account.

Trust the hooks in each account. Codex notes the trust in a hook under the path of the home it runs in, for `hooks.json` as for hooks
in `config.toml`, also when these are links. A hook trusted in the shared home is therefore not trusted in the account and does not
run there, and nothing in the thread says so. Start `codex` in a terminal once with `CODEX_HOME` set to the account's folder and trust
it with `/hooks`. With a shared `config.toml` it stays trusted in both homes.

Keep the folder of an account that you no longer use. The threads that were started in it are files of the shared home, but Codex
notes their place in the shared database as one below the account's folder. Once that folder is gone, no home can open or archive a
thread that no other home has opened before. To get such threads back, add an account with the same path again: that makes the links
anew.

Codex makes a `skills` folder in a home the first time it runs there, and with the first thread `sessions` and `thread-writer-locks`.
So give the account a folder in which no thread was started yet, best an empty one.

A name is on the list only if Codex takes nothing of the user's away below it because of what a single home notes (markers, caches,
version) or because of the account. This is what the source of 0.180.0 (`codex-rs`) does there by itself. Look again before adding a name:

| Name | |
| --- | --- |
| `sessions`, `archived_sessions` | Thread files are deleted only when somebody deletes a thread. Two jobs replace old ones by the same thread in another form: `rollout/src/compression.rs` and `thread-store/src/local/rollout_migration.rs`. Both run only if their feature is turned on, which it is not by itself, or when a client asks. The lock that lets only one of them run (`.tmp/rollout-maintenance.lock`) is one for each home, so two accounts can run them at once. Each file is replaced under the thread's lock in `thread-writer-locks`, which is shared. A compression checks once more under it that the file is unchanged; the migration reads which form a file has before it takes the lock. |
| `thread-writer-locks` | Empty lock files. One is deleted only if nobody holds it (`rollout/src/writer_lock.rs`). |
| `skills` | Only `skills/.system` is deleted and written anew, when its marker does not fit the version that runs (`skills/src/lib.rs`). It holds nothing but the skills that come with Codex; a change made in there is lost in a single home too. All else in `skills` is only read. |
| `agents`, `AGENTS.md`, `hooks.json` | Only read (`agent-roles/src/loader.rs`, `codex-home/src/instructions`, `hooks/src/engine/discovery.rs`). An import from another agent, when asked for, writes only what is missing or empty (`external-agent-migration/src`). |
| `mcp-oauth-locks` | Lock files, and random numbers that tell whether a company sign-in is still the same, under a name made from user and workspace (`rmcp-client/src/oauth`, `config/src/mcp_ema.rs`). No sign-in is in there. |
| `config.toml` | Written after a choice or an answer of the user, and to note what was shown (`core/src/config/edit.rs`, `config/src/plugin_edit.rs`, `config/src/marketplace_edit.rs`). No clean-up at the start. A sign-out takes Amazon Bedrock out of it (`app-server/src/request_processors/bedrock_auth.rs`, `cli/src/login.rs`), see above, as is what it can do to an account's sign-in. |
| `history.jsonl` | Lines are added. The oldest go only if `history.max_bytes` is set, which it is not by itself (`message-history/src/lib.rs`). An account with a `config.toml` of its own goes by the limit in that. |
| not `.env` | Only read, but only in the home that runs (`load_dotenv` in `arg0/src/lib.rs`), and it can hold an account's keys. |
| not `rules` | `execpolicy/src/sandbox_migration.rs` deletes allow rules from `rules/default.rules` in each home that has no `.sandbox_migration` yet. Rules that forbid stay behind with it, as told above. |
| not `.sandbox-secrets`, `.sandbox` | The passwords of the elevated Windows sandbox and the note that it is set up. They would have to be shared together, before either home has its own, and the setup through Codex's service takes no folder that is a link (`windows-sandbox-service/src/ipc/home.rs`). |
| not `plugins` | `remove_stale_remote_plugin_caches` in `core-plugins/src/remote/remote_installed_plugin_sync.rs`, as told above. |

On every system Bloodcode only makes what is not there. It never removes, renames, replaces or writes anything that exists in
either home. It refuses the account, says why on its card and changes nothing when

- the two homes are the same folder, or one lies in the other. Links are followed, so another spelling makes no difference.
- the account's home has something else under one of the three needed names. The card names it and where it leads. Use an empty
  folder for the account and keep this one. The same goes for the links to the former home after the shared home of an account
  was changed.
- one of the three in the shared home is a file, or a link to nothing that is there now.
- `auth.json` in the account's home is a link.

On Windows:

- Folders are linked by junctions, which everybody may make. Both homes must be on NTFS drives of this computer, or the account is
  refused with that reason.
- Links to files need Developer Mode, in the Windows settings, or an administrator. Without them the account works all the same,
  with a `config.toml`, `AGENTS.md`, `hooks.json` and `history.jsonl` of its own. To share these four too, turn on Developer Mode.
  Files that the account has made for itself by then stay its own until they are moved away by hand.
- A junction gets its name only when it leads somewhere. If the server is ended just before that, a link such as
  `skills.bloodcode-new-4711-1` is left. It does no harm and may be removed by hand.

## Known gaps

Each of the first two is refused with a message.

- `--bootstrap-fd` other than 0. The desktop app uses standard input.
- Setup scripts when the machine has only `cmd.exe`; the original refuses the same.
- Everything that `docs/status/server.md` lists as missing on every system.
- Live output of a Claude command while it runs. The original leaves it out on Windows too.
- The server notices that the app which started it is gone only if the app says `stopOnClose` in its bootstrap line, as ours does (see "The desktop app's server").
- Secret files get the rights of their folder. Below the user's profile only that user, administrators and the system can read them; a home elsewhere may be open to others.
- WSL paths (`\\wsl$\...`), drives of other machines, and Windows on ARM were not considered beyond the path rules.
- The desktop app is built on a Mac, not on Windows, and `tools/dev-env.sh` is for `sh` only.

## The desktop app

`tools/platforms/build-desktop-windows.sh` links it on a Mac against the same mingw-w64 files as the server:

- `windows-headers.pl` takes the inline assembly out of those headers, which Blood does not allow in a package's
  C code, and gives Direct3D's macros the form the toolkit expects.
- Blood's Direct3D code draws 4096 triangles and 4096 strokes a frame and drops the rest without a word. A sidebar with
  many environments takes 10,331, so the clang of `sysroot-windows.sh` builds that one file with 32,768 of each.
  `desktop/src/shell/frame_tests.blood` holds every demo screen under it.
- The same build puts thin plain lines on whole pixels. At 150 % a border was otherwise one pixel wide in one place and two in another.
- Blood takes the picture off a closing window before it waits for the last frames. Without a graphics card those frames then never
  end, and about one run in twenty of the checks hung as an empty window. The same build lets the frames end first.
- That Direct3D code does not blur, so menus stay solid and Settings has no "Glass opacity". The window's own three buttons lie over the
  welcome page too.
- `desktop/windows/app.rc` holds the icon, the version and the manifest (scaling per monitor, UTF-8, long paths, common
  controls 6). It takes the place of the resource that Blood makes, so there is only one manifest.
- The same resource embeds Inter Variable and its SIL Open Font License. DirectWrite loads the font privately from
  memory. The checked overlay in `tools/platforms/windows-fonts.h` binds regular, medium, semibold and bold together
  so that layout and drawing use the same family. The system fonts stay available for missing characters.
- `native_console_win.c` lets the windowed program write to the console it was started from, for `--headless-render`,
  `--states` and the checks. The app itself takes no part in that console, so that Ctrl+C there or closing it does not end it.
- A notification's link ends in `?app=` and the name of the app that showed it, which comes from its Bloodcode home. A
  click starts a new process without that app's options; it hands the link to the window with that name.

In **Settings → Appearance → Typography**, Interface font defaults to Inter at a 16 px root size. A named
`fontFamilySans` selects an installed family. Clear it to restore Inter. The separate Interface zoom setting
uses Chromium zoom levels. In `client-settings.json`, `"interfaceZoomLevel": 0` means 100% and
`"interfaceZoomLevel": 0.5` means 109.5%. The window limits the combined font-size and zoom scale to 75–160%.
Windows display scaling still applies on each monitor.

In **Settings → Labs**, enable **Boring sidebar (group by project)** to keep running threads under their
project. **Two-line folder rows** then shows thread details below the title. Dragging the sidebar divider
saves its width in `bloodcode-shell.json` as `sidebarWidth`, in logical pixels before zoom and display scaling.

A branch `try/NAME` runs it on Windows, see [Trying the Windows app from a Mac](DISTRIBUTION.md#trying-the-windows-app-from-a-mac).

## The desktop app's server

The app runs the `bloodcode.exe` beside its folder with `--bootstrap-fd 0` and keeps that pipe open. Closing it is what
SIGTERM is elsewhere: the server ends its sessions and terminals and goes. It also closes when the app crashes, and the
server is in a job of the app that Windows ends with it. `tools/platforms/windows-try/client.ps1` checks both, after it
sent a message to a stand-in for Claude and ran commands in a terminal, in a folder with a space and umlauts in its name.

`desktop/src/model/ground.blood` holds what differs by system: the names of keys, paths and words such as "File Explorer".
The toolkit's `cmd` is Ctrl on Windows, and `keys.blood` follows the original's `mod+` rules with it. In a terminal
Ctrl+letter goes to the shell, except the window's own shortcuts there, Ctrl+C with a selection and Ctrl+V.

An installed app reads `app\source.json` for the repository to look for newer versions in, as the Mac app does from its resources.

Not there on Windows: SnapShots, words of the dictionary for dictation (Windows' recogniser takes none), and the load and process
list of the machine in Diagnostics.

## The background service

`bloodcode service install`, `status`, `restart`, `uninstall` and `bloodcode up` work through a task of the Task Scheduler,
as the original does it (`cloud/bootService.ts`, `serviceLauncher.ts`). On the Windows Server 2025 runner the installer's check registers
it, joins it with the app, updates it from a build with another digest and removes it. **Nobody has seen it start at a sign-in, restart after a
crash, or run on Windows 10 or 11.** Unit tests play the Task Scheduler.

Bloodcode registers `bloodcode-USERDOMAIN-USERNAME` and leaves T3 Code's `t3code-USERDOMAIN-USERNAME`
alone. The task description contains `Bloodcode server (bloodcode ID)`, where `ID` identifies this Bloodcode home.
Before changing an existing task, Bloodcode checks the ownership mark. A missing mark or an ambiguous answer
from the Task Scheduler stops the operation.

**The trial.** Only after the user has said yes to a scheduled task for about two minutes:

```powershell
$node = powershell -NoProfile -ExecutionPolicy Bypass -File tools\platforms\node.ps1
& $node tools\platforms\service-check.mjs .\bloodcode.exe 24611 --register-a-task
```

It uses a task named `bloodcode-check-` and twelve letters, which it removes at the end.

*See for yourself that your own service stays as it is.* This only reads. In one PowerShell window, before the check:

```powershell
function Look {
  $name = "t3code-$env:USERDOMAIN-$env:USERNAME"
  "== task $name"
  schtasks /Query /TN $name /XML
  "== its state"
  (Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue).State
  "== launchers"
  Get-CimInstance Win32_Process -Filter "Name='conhost.exe'" | Where-Object CommandLine -Match '__service-launcher' |
    ForEach-Object { "$($_.ProcessId) since $($_.CreationDate.ToString('o')) $($_.CommandLine)" }
  "== port 3773"
  Get-NetTCPConnection -LocalPort 3773 -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { $p = Get-Process -Id $_.OwningProcess; "$($_.LocalAddress) $($p.Id) $($p.ProcessName) since $($p.StartTime.ToString('o'))" }
  "== tasks of a check"
  (Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -Match '^bloodcode-check-').TaskName
}
Look | Tee-Object "$env:TEMP\service-before.txt"
```

And after it, in the same window:

```powershell
Look | Tee-Object "$env:TEMP\service-after.txt"
Compare-Object (Get-Content "$env:TEMP\service-before.txt") (Get-Content "$env:TEMP\service-after.txt")
```

The last line prints nothing when all is the same: the same task, state, launcher (number and start time) and server on
port 3773, and no task of a check. Without a service of your own the first line of the task is an error, both times.
An update of your own T3 Code in these two minutes would show up here as well.

*If the check breaks off half way*, this one command removes its task and nothing else. The name must match whole, so
`t3code-...` cannot:

```powershell
Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -Match '^bloodcode-check-[0-9a-f]{12}$' | ForEach-Object { $null = $_ | Disable-ScheduledTask; $_ | Stop-ScheduledTask; $_ | Unregister-ScheduledTask -Confirm:$false }
```

Its launcher then sees that its console is gone and stops the check's server, within about 15 seconds. `Look` shows
whether both are gone. What stays is one temporary folder.

`bloodcode` takes that name only when both the variable `BLOODCODE_CHECK_TASK` and the file `check-task` in the Bloodcode home hold the
same twelve letters. With only one of them every service command fails; it never goes on with the real name.
The usual home `%USERPROFILE%\.bloodcode` cannot be a check's.

**The task**, in `cli/tasks.blood`, is the original's but for the description:

- The file is `%LOCALAPPDATA%\bloodcode\bloodcode-task.xml`, UTF-16LE with a byte order mark. Without `LOCALAPPDATA` or a
  user name there is no service.
- It starts when the user signs in, and every minute if it does not run. The second is the restart: `conhost`
  always reports success, so restarting on failure would never happen.
- It runs as that user without more rights, and only while the user is signed in.
- It starts `conhost.exe --headless "VERSION\bloodcode.exe" "__service-launcher" "--base-dir" "HOME" "--log-file" "LOG" "--service-unit" "bloodcode-task.xml"`.
  `--headless` keeps a window away.
- The Task Scheduler puts values in place of `%NAME%` and `$(NAME)`, so an install with these in a path is refused.

**What the commands do:**

| | |
| --- | --- |
| Install | Stop, write the state and the file, `/Create`, `/Run`, wait up to 10 s for the launcher. |
| Stop, as part of the others | `/Change /DISABLE`, so that the next minute does not start it. Ask the launcher through `runtime\.service-request`, up to 25 s. Then `/End`. |
| `/End` refused, or without effect | Look for the `conhost.exe` that runs a build of ours for this very home, and end it by its number and start time. After 120 s in all: say so, and switch the task on again. |
| Restart | Stop, `/Change /ENABLE` or `/Create` when the task is gone, `/Run`. |
| Restart or install from inside the service | Only ask the launcher, which starts the build that is selected then. A command that stopped its own service would end with it. |
| Uninstall | Stop, `/Delete`, remove the file. From inside: the same, with the stop last. |

**The launcher** writes the server's output and its own lines to the log. It holds the original's lock
`runtime\service-launcher.lock`, which is how the commands see that it runs. It stops the server through the file
`runtime\.service-stopping`, which the server looks for each second, and ends it after 15 s. When its console is gone, as
after `/End`, it does the same. What the server started ends with it.

**To be found out in the trial:** whether the launcher outlives its console after `/End` long enough to stop the server in
order (otherwise the server is ended at once, as by the Task Manager), whether `/Query /HRESULT` gives 2 for a
missing task, and how names with umlauts come back from `schtasks`.

Unlike the original: its locks for choosing a version and for "serving" are not taken, and there is no install
without starting. `bloodcode service stop` does not exist there, so it does not here.
