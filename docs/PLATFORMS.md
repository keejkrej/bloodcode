# Linux and Windows

State on 2026-12-24. The server is developed on macOS (arm64).

| Target | State |
| --- | --- |
| Linux arm64 | Builds from a Mac and on Linux. Run on 2026-12-24 on Ubuntu 24.04 (kernel 7.0, 4 KB pages): all tests and `check.sh` pass. Not tried: real systemd, real providers, 64 KB pages. |
| Linux x64 | Builds from a Mac and on Linux. Run on 2026-12-24 on Ubuntu 26.04.1 (kernel 7.0.0-48, glibc 2.43), a desktop in use: see below. Not tried: real systemd, other distributions. |
| Windows x64 | Builds from a Mac and on Windows. Run on one Windows 11 machine, but not its background service. |

## What was run on Linux x64

All on fresh homes in temporary folders, with the static program unless it says otherwise:

- `blood test` for `server`, `wire` and `sqlite`; `check.sh` with the static program and with the official web client;
  `workspace-check.mjs` with TERM and KILL; `server/schema/driver/check.sh`.
- The native build passes `check.sh` too, except for the line that wants a program without libraries.
- One supervised turn each with the real Codex 0.180.0 and Claude Code 2.1.357, each with one approved command.
- Terminals: vim and less, resizing, Ctrl+C and Ctrl+Z, 2.7 MB of output, odd bytes, programs in the background.
- PATH set only in `.profile`, `.bash_profile`, below the guard in Ubuntu's `.bashrc` (nvm), and by a hook as mise and fnm
  do; no `SHELL`; a profile that is slow, noisy or leaves a program running. These were made-up profiles for bash.
- SIGTERM, SIGINT, SIGKILL and a closed terminal in the middle of a turn, with children of children: nothing was left.
- 410,000 mixed calls in 40 seconds with terminals and clients that hang up: 15 MB before, 17.5 MB after.
  371 turns in 8 threads in 45 seconds: from 15 to 35 MB, still rising slowly when it ended.
- 400 connections to a server started with a limit of 256 open files.
- Our web client (`web/check.sh`) and the official one, in headless Chrome.

Not run: an hour or more in real time, zsh and fish (not installed there), a home on NFS or btrfs, the desktop app.

## User installers

[Distribution](DISTRIBUTION.md) covers the Mac disk image and the Linux and Windows
server archives, including installation in a private user folder and updating a service.

## Build for Linux

```sh
brew install llvm lld                      # once, if they are missing
. tools/dev-env.sh platforms
tools/platforms/build.sh linux-x64         # out/linux-x64/bloodcode
tools/platforms/build.sh linux-arm64       # out/linux-arm64/bloodcode
```

On Linux the same command works. It looks for clang in `/usr/lib/llvm-*/bin`; for one elsewhere set `BLOOD_CC` and put its
`ld.lld` on the PATH, with `llvm-ar` beside clang. It also needs `curl`, `unzip`, `shasum`, Perl and make. A program for this machine only,
which uses its C library, is made by `blood build server`. That needs SQLite's header and library (`libsqlite3-dev`),
and a clang whose headers are in `../lib/clang` from its own folder, because Blood refuses headers from elsewhere.

A build takes a few minutes. The first one also downloads musl and libgcc from Debian’s snapshot
archive, SQLite from sqlite.org and the pinned OpenSSL source archive into `~/.cache/bloodcode`, or `$BLOODCODE_CACHE`. Versions
and SHA-256 sums are in `tools/platforms/sysroot.sh` and `tools/platforms/openssl.sh`. A different sum stops the build. Nothing is
installed. The two targets can be built side by side.

The result is one static program. It needs no C library, SQLite or loader of the
machine it runs on, and no processor features beyond plain x86-64 or ARMv8. `BLOOD_CPU=…` builds
for a newer processor.

## Copy and start

```sh
ssh BOX mkdir -p bloodcode-test
scp out/linux-x64/bloodcode BOX:bloodcode-test/bloodcode
scp -r CLIENT BOX:bloodcode-test/client          # the web client's files, with index.html on top
ssh BOX bloodcode-test/bloodcode serve --port 3999 --base-dir '~/.bloodcode-test'
```

`CLIENT` is our own web client, made on the Mac with `web/build CLIENT`. The official client's files are
no longer needed. Without a client the server works but shows no page. The machine needs `git`, and the Codex or Claude Code programs for turns. Give it a home of
its own while an official T3 runs there: two servers cannot share one.

## Try it on the machine

```sh
tools/platforms/check.sh PATH/TO/bloodcode        # from a checkout; about half a minute
```

Run it as an ordinary user, without root or containers. It needs git and Node 22; without Node it
fetches a pinned one into a temporary folder. It is safe beside a T3 in use:

- its home folder and T3 home are in one new temporary folder, and only that is removed. There is
  no option for another home. It refuses port 3773 and picks free ports from 20000 up;
- Codex and Claude Code are stand-ins, named by full path. Nothing signs in or reaches a provider;
- it stops only what it started, and calls no real `systemctl`, `loginctl`, `busctl` or `systemd-run`.

It checks: the program starts and needs no library; web client; name, system and processor of the
machine; finding and starting a provider's program; a whole turn with a command; a new worktree with
its setup script; terminals and the program running in one; a server started in a terminal; file names that differ in case; one server per home; a restart;
files, attachments, Git and leftover processes after SIGTERM and SIGKILL (`workspace-check.mjs`
twice); the systemd unit, written to the temporary folder and read by `systemd-analyze verify`; and
the service's launcher, started by hand.

It passes on macOS and Linux. The parts about libraries, letter case and systemd run only on Linux.

The comparison with the official server's records also works without Blood on the machine. It needs
Node 22 and Python 3:

```sh
tools/platforms/build.sh linux-x64 out/linux-x64/orch-driver driver      # on the Mac
server/schema/driver/check.sh /tmp/t3-orch PATH/TO/orch-driver           # on the Linux machine
```

### Only with the user's own yes

These commands change the user's systemd session. The check script leaves them out. Bloodcode uses
`bloodcode.service`. An existing `t3code.service` keeps running, and the two homes remain separate.

1. `bloodcode service install --base-dir NEW_HOME`: writes `~/.config/systemd/user/bloodcode.service`, then
   `daemon-reload`, `enable` and `restart`. If lingering is off it runs `loginctl enable-linger`,
   which keeps the user's services running after logout.
2. `bloodcode service status`; then kill the server and see systemd start it again after 5 seconds.
3. `bloodcode service restart`, from a shell and from a terminal inside T3.
4. `bloodcode service install` with a newer build, from a shell and from a terminal inside T3 (through
   `systemd-run`).
5. Log out and in, then restart the machine: the server must be back.
6. `bloodcode service uninstall`. The home stays, and so does lingering.

## What differs on Linux

| | |
| --- | --- |
| Processes | `/proc`, so `ps` and `lsof` are not needed. |
| Agents' PATH | Asked of a login shell: `SHELL`, then the account's in `/etc/passwd`, then `/bin/bash`. It gets a session of its own, or the system would stop it when the server was started from a terminal. It has 5 seconds, then once 20 more. If none answers, the usual tool folders are added. Terminals and setup scripts get the same PATH. |
| Terminals | `SHELL` or the account's shell, then zsh, bash and sh in `/bin`. |
| Open files | The limit is raised to what the user may have, and programs inherit it. |
| User | Id from the kernel; home and shell from `/etc/passwd` when the environment lacks them, as under systemd. |
| Machine name | `PRETTY_HOSTNAME` of `/etc/machine-info`, then `hostnamectl`, then the host name. |
| Browser | `xdg-open`, only with a display. Otherwise the address is only printed. |
| Service | A systemd user unit with lingering. Root through `sudo` is told so instead of borrowing the user's session. |

File watching asks Git at intervals on every system, so it uses no inotify watches. The server has
no trash, port list or "open in editor" on any system yet, so there was nothing to carry over.

### What a static build changes

- **TLS** uses the system trust store. Blood reads `/etc/ssl/certs/ca-certificates.crt`, `/etc/ssl/ca-bundle.pem` or
  `/etc/ssl/cert.pem`, and not `SSL_CERT_FILE`.
- **Names**: musl reads `/etc/hosts` and `/etc/resolv.conf`, not `nsswitch.conf`. Names that only
  mDNS (`.local`) or another NSS module knows are not found.
- **Users**: only `/etc/passwd`. For a user from LDAP or SSSD, `HOME` and `SHELL` must be set.
- **Locale**: the server does not use it. Programs it starts get `LANG` and `LC_*` unchanged.

## Gaps against the official server on Linux

- No lock for a home on NFS that two machines share, no copy-on-write switch for databases on btrfs.
- Nothing special for WSL.
- A login shell that never finishes holds up the start for 25 seconds, as in the original. A stop asked for meanwhile happens only then.
- `bloodcode service protect`, and `BLOODCODE_TERMINAL_SHELL`.
- Shells outside `/bin` are used only when `SHELL` or the account names them.

## Windows

`tools/platforms/build.sh windows-x64` builds `out/windows-x64/bloodcode.exe` on a Mac in about a minute. The
first time it downloads mingw-w64's free headers and import libraries from Debian's snapshot archive,
pinned in `sysroot-windows.sh`. The program needs only DLLs that are part of Windows 10 and 11.

`tools/platforms/windows-bundle.sh` makes the folder for a run there. How to build it on Windows, how to
check it, what was tried and what is missing is in [WINDOWS.md](WINDOWS.md).

## Beside T3 Code

`tools/platforms/beside-check.mjs OUR_SERVER OFFICIAL_T3 PORT WORK_DIR [OUR_APP]` starts ours by its bare name in a
terminal of a running official server, in a user folder made for it, and then again with T3 Code closed and its variables
set. Seen on 24 December 2026 on macOS 27.2 with the official 6701: ours works in `~/.bloodcode` on port 4773, its
terminals name both homes, the session cookies differ, and T3 Code's folder does not change by a byte. The background
service was not part of it: only its names are tested.
