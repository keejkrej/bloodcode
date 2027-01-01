# Bloodcode

Bloodcode is an unofficial rewrite of T3 Code's server, CLI and desktop app in Blood.
Use the Mac or Windows app to work locally or control a Bloodcode server on another computer.
Install Git on each machine that runs agents. Install and sign in to a CLI such as Codex or
Claude Code there, or [add an ACP agent](docs/ACP.md) from the registry or a local command.

Bloodcode runs alongside T3 Code with its own `bloodcode` command, service and
[`~/.bloodcode` home](wire/src/identity.blood) (`%USERPROFILE%\.bloodcode` on Windows).
The server defaults to loopback on port 4773 and ignores `T3CODE_HOME`. Set `BLOODCODE_HOME`
to change homes. The `--base-dir` flag overrides it. Never share a home with T3 Code.

The first server start in a fresh default home can [import selected preferences](server/src/config/copy.blood)
from T3 Code once, including a built-in theme, display settings and navigation shortcuts.
The originals stay unchanged. Bloodcode skips the import for existing settings and custom
homes. It never imports threads, projects, secrets, scripts, permissions or machine links.

## Choose where to work

**On this computer**, the app starts its own server or connects to one already running for that home.
Choose **Add project** or **Add local project** and select a folder you trust. A new thread opens
with supervised access by default. Local work needs no Railway account.

**Login with Railway** gives one configured owner access to registered machines. Follow the
[relay operator guide](docs/SELF_HOSTING.md) to configure the owner and register each server's
public key with `RELAY_MACHINES`. Obtain that key with `bloodcode relay prepare --json`.
With the server running on loopback, use `bloodcode relay join` with the dashboard's HTTPS origin.
The built-in connector dials out. Use only a relay you trust. Its operator and host can read
chats, code and terminal traffic.

1. In a configured app, choose **Sign in with Railway**. For a build without a preset relay,
   open **Settings → Environments → Account → Sign in** and enter your relay's HTTPS address.
2. Finish in your browser with the configured owner's account. The app discovers the registered
   machines automatically. There are no pairing codes to carry between devices.
3. Choose an **Online** machine and open a project there.

If a machine stays **Offline**, run `bloodcode relay status` on it with the server running and the
same home selected. The connector can be disabled (`off`), connecting (`joining`), reachable
(`online`) or retrying (`away`). See `bloodcode relay --help` for the available commands.

### Let agents work on another machine

Signing in connects your app. It grants no agent access between machines. A
[one-way link](docs/status/tools.md#links-between-machines-what-they-need) requires a route
from the calling server to the destination. Both servers and the relevant projects must
allow linked work.

With both machines online, choose **Settings → Environments → Linked environments → Link…**.
Under **Link from**, select the machine whose agents will make requests. Under **Linked to**,
choose the destination. **Read only** allows reading projects and threads. **Supervised**
allows starting work and asks before commands and file changes.

The reverse direction needs its own link. **Unlink…** removes the local key and asks the
destination to end its session. Keep both machines reachable for that step. Signing out of
the app is separate. [Link tests](docs/status/tools.md#links-between-machines-what-is-built)
use loopback servers. Links between physical machines still need verification.

## Build and check the source

On macOS or Linux, start in the repository root with [Blood 0.0.20](workspace.blood).
For an existing setup, keep `BLOODCODE_HOMES` pointed at your private test directory before
sourcing [the development script](tools/dev-env.sh). By default, Git worktrees share
`.ref/homes` in the main checkout. Each area keeps separate Bloodcode and reference homes.
No data moves.

For a fresh test, run the following in a new shell and keep using it throughout the build.
A custom home skips preference import.

```sh
BLOODCODE_HOMES=$(mktemp -d) || exit 1
export BLOODCODE_HOMES
export BLOODCODE_CACHE="$BLOODCODE_HOMES/cache"
. tools/dev-env.sh quickstart || exit 1
blood pkg fetch
```

For [reference comparisons](tools/oracle.sh), set `T3_OFFICIAL` to a trusted
[reference executable](server/schema/release/README.md). Without an override, the oracle
looks for the [server's pinned release](server/src/store/release.blood) in the user's T3 Code
runtime. Set `T3_OFFICIAL` explicitly to repeat an older comparison. The oracle uses the
supplied test directory as its own `HOME` and `T3CODE_HOME`. Keep any test profiles there.

### macOS on Apple silicon

The app targets macOS 15 or later. Have Xcode and its command line tools, Perl, make, Node.js
and LLVM with LLD (`wasm-ld`) available. [Stage OpenSSL](transport/README.md) before building the
standalone server. The [bundle script](desktop/bundle) handles staging for the app and includes
its own server and web client. It installs nothing.

```sh
tools/platforms/openssl.sh mac
mkdir -p out
blood build server -o out/bloodcode
out/bloodcode --version
out/bloodcode serve --help
blood test wire
blood test -k 'first start' server/src/config
desktop/bundle --dev
```

For a local trial, run `out/Bloodcode.app/Contents/MacOS/Bloodcode` from that shell to use the
temporary home. Finder may open the app with your regular home. See the
[Mac packaging guide](docs/DISTRIBUTION.md) for local verification and builds with a preset relay.

The Windows app is built on a Mac too, with `tools/platforms/package.sh windows-x64` and
`tools/platforms/setup/build.sh`, which makes the installer. The
[distribution guide](docs/DISTRIBUTION.md#builds-on-github) describes the finished downloads and what the installer does.

### Linux and Windows servers

| Target | Build from the repository root | Check on the target |
| --- | --- | --- |
| [Linux x64 or arm64](docs/PLATFORMS.md) | `tools/platforms/build.sh linux-x64` | `tools/platforms/check.sh out/linux-x64/bloodcode --without-service` |
| [Windows x64](docs/WINDOWS.md) | `powershell -NoProfile -File tools\platforms\build.ps1` | `powershell -NoProfile -File tools\platforms\check.ps1 .\out\windows-x64\bloodcode.exe --without-service` |

For Linux arm64, replace `linux-x64` with `linux-arm64` in both commands. The guides cover
prerequisites, cross builds and the separate Windows toolchain. These checks use temporary
homes and stand-in providers. `--without-service` skips service checks.

Use your executable's path wherever this guide says `bloodcode`. To run just the server on
a free local port, use `bloodcode serve --host 127.0.0.1 --port 0`. Keep the interactive
terminal private because it displays a local pairing credential. The browser UI needs a
[web build](web/build) in `client/` next to the executable.

## Stop or roll back

Let active work finish. Use the same `--base-dir` throughout if you chose a custom home.

1. To disconnect this app, sign out under **Settings → Environments**. To disconnect a server,
   run `bloodcode relay leave` while it is running. To retire its registration, also choose
   **More → Remove** in the dashboard. Removing a key from `RELAY_MACHINES` alone leaves it registered.
2. Quit the app or press Ctrl+C in the server terminal. If you installed a background service,
   run `bloodcode service uninstall`. You can remove the app and executable and keep the home.
3. Before changing versions, back up the stopped server's home privately. Try an older build
   with a fresh home or a separate copy of a matching backup. An older build may refuse a newer
   database. T3 Code needs no rollback.

## Verification limits

This is development source. The [desktop relay check](tools/desktop-relay.mjs) and
[relay test suite](docs/status/relay.md) use a local stand-in for Railway. Live owner sign-in
and service startup at login need separate verification.
The [Android client](mobile/android) is being staged. Device behavior remains unverified.
[Component reports](docs/status) record individual checks and gaps, including earlier T3 comparisons.
See the [development plan](docs/PLAN.md) for isolation rules and the [notice](NOTICE.md) for attribution.
