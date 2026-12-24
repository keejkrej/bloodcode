# Bloodcode

Bloodcode is an unofficial rewrite of T3 Code's server, CLI and desktop app in Blood.
Use the Mac app to work locally or control a Bloodcode server on another computer. Install
Git and the Codex or Claude Code CLI separately on each machine that runs agents. Sign in
to the provider there.

Bloodcode runs alongside T3 Code with its own `bloodcode` command, service and
[`~/.bloodcode` home](wire/src/identity.blood) (`%USERPROFILE%\.bloodcode` on Windows).
The server defaults to loopback on port 4773 and ignores `T3CODE_HOME`. Set `BLOODCODE_HOME`
to change homes. The `--base-dir` flag overrides it. Never share a home with T3 Code.

The first server start in a fresh default home can [import selected preferences](server/src/config/copy.blood)
from T3 Code once, including a built-in theme, display settings and navigation shortcuts.
The originals stay unchanged. Bloodcode skips the import for existing settings and custom
homes. It never imports threads, projects, secrets, scripts, permissions or machine links.

## Choose where to work

**On this Mac**, the app starts its own server or connects to one already running for that home.
Choose **Add project** or **Add local project** and select a folder you trust. A new thread opens
with supervised access by default. Local work needs no Railway account.

**Login with Railway** gives one configured owner access through a [self-hosted relay](docs/SELF_HOSTING.md).
Use only a relay you trust. The relay and its host can read chats, code and terminal traffic.
The operator runs `bloodcode relay prepare` on each machine, registers the returned public key,
then runs `bloodcode relay join` with the relay's HTTPS address while the server is running.
Use the built-in connector. Skip legacy instructions for a standalone connector or setup code.

1. In a configured app, choose **Sign in with Railway**. For a build without a preset relay,
   open **Settings → Environments → Account → Sign in** and enter your relay's HTTPS address.
2. Finish in your browser with the configured owner's account. The app discovers the registered
   machines automatically. There are no pairing codes to carry between devices.
3. Choose an **Online** machine and open a project there.

If a machine stays **Offline**, run `bloodcode relay status` on it with the server running and the
same home selected. The connector can be disabled (`off`), connecting (`joining`), reachable
(`online`) or retrying (`away`). See `bloodcode relay --help` for the available commands.

Connecting the app gives you access to your machines. It grants no agent access between them.
A link under **Linked environments** would let agents on one machine work on another. Each
direction needs separate permission. The Bloodcode server does not yet support creating these links.

## Build and check the source

On macOS or Linux, start in the repository root with [Blood 0.0.20](workspace.blood).
Use the same shell throughout so [the development script](tools/dev-env.sh) keeps both
programs in separate temporary homes. A custom home skips preference import.

```sh
BLOODCODE_HOMES=$(mktemp -d) || exit 1
export BLOODCODE_HOMES
export BLOODCODE_CACHE="$BLOODCODE_HOMES/cache"
. tools/dev-env.sh quickstart
blood --frozen pkg fetch
```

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

1. To disconnect this app, sign out under **Settings → Environments**. To disconnect a server
   from its relay, run `bloodcode relay leave` on that machine while the server is running.
2. Quit the app or press Ctrl+C in the server terminal. If you installed a background service,
   run `bloodcode service uninstall`. You can remove the app and executable and keep the home.
3. Before changing versions, back up the stopped server's home privately. Try an older build
   with a fresh home or a separate copy of a matching backup. An older build may refuse a newer
   database. T3 Code needs no rollback.

## Verification limits

This is development source. The [desktop relay check](tools/desktop-relay.mjs) uses a local
stand-in for Railway. Live owner sign-in and service startup at login need separate verification.
The [Android client](mobile/android) is being staged. Device behavior remains unverified.
[Component reports](docs/status) record individual checks and gaps, including earlier T3 comparisons.
See the [development plan](docs/PLAN.md) for isolation rules and the [notice](NOTICE.md) for attribution.
