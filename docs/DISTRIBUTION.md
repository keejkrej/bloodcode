# Installing and distributing Bloodcode

## Mac app

The disk image contains Bloodcode.app and a link to Applications. On an Apple silicon Mac
running macOS 15 or later, copy the app into Applications or into `~/Applications` for a
user-local install. Eject the image before launching the copy. To update the app, quit
Bloodcode and replace the entire app in that directory.

If you installed a background service, it runs a private copy of the server. After replacing
the app, refresh that copy with `"$HOME/Applications/Bloodcode.app/Contents/Helpers/bloodcode" service install`.
Use the actual app location and the same `--base-dir` as before. Skip this step if you only
run the server through the app.

The app carries its own local server and web client. The default home is `~/.bloodcode`
and the local port is 4773. A custom `~/.bloodcode/userdata/settings.json` can be placed
there before installation. Existing Bloodcode preferences and custom homes skip the
one-time import. A clean default home can import selected appearance and navigation
preferences from T3 Code. It never imports projects, conversations, providers, permissions,
credentials or scripts. The app registers the `bloodcode` URL scheme only.

### Build and verify locally

From the repository root on Apple silicon with Xcode, Blood, Node, LLVM and lld installed,
run the following commands. Use the repository toolchain versions from the build guide.

```sh
export BLOODCODE_HOMES="$(mktemp -d)"
. tools/dev-env.sh p1
desktop/bundle
desktop/check-dmg --keep
desktop/dmg --keep --out out/Bloodcode.dmg
```

The default build uses local ad hoc signatures, suitable for testing on the build Mac.
Do not present it as an Apple-verified download. The check packs a disposable copy with
a fictitious HTTPS relay, mounts the disk read-only and launches a hidden test window
against its own local server in a temporary home. It verifies both a clean home and one
with custom settings before installation. Without `--keep`, the check makes a release
build with an unrelated test file left in the previous web build to prove its exclusion.

For account sign-in, add `--relay https://relay.example` to `desktop/dmg`, replacing the
example with the public HTTPS origin of the intended relay. The packed app receives
only that origin in `Contents/Resources/relay.json`. Credentials, user identities, tokens,
codes and machine keys have no place in a build. A local app without a configured
relay can still work locally.

### Developer ID and notarization

Use a fresh reviewed release build. Set `SIGNER` to the exact SHA-1 fingerprint of a valid
Developer ID Application identity available for signing on the Mac. Select the identity
explicitly. Apple identifies its holder in the signature. Set `RELAY` to the chosen public
origin. Signing always rebuilds in release mode and requests secure timestamps from Apple. A reused local build cannot be signed for distribution.

```sh
desktop/dmg --sign "$SIGNER" --relay "$RELAY" --out out/Bloodcode.dmg
codesign --verify --strict out/Bloodcode.dmg
hdiutil verify out/Bloodcode.dmg
```

The helper and app are signed in that order after the final resources are in place.
Both use hardened runtime. The app has an audio-input entitlement for dictation,
subject to macOS microphone permission. The helper has no extra entitlements.
The disk image is signed last. The local `out/Bloodcode.app` remains unchanged.

Notarization is a separate submission to Apple. When authorized and an existing
notarytool keychain profile is available, set `PROFILE` to its name and submit the
signed outer disk image only. For a rejected submission, inspect the job log and
rebuild after addressing the reason. Never distribute a failed submission.

```sh
xcrun notarytool submit out/Bloodcode.dmg --keychain-profile "$PROFILE" --wait
```

After an **Accepted** result, staple and verify the same image, then compute its
distribution checksum. Do not edit or repack it after stapling.

```sh
xcrun stapler staple out/Bloodcode.dmg
xcrun stapler validate out/Bloodcode.dmg
spctl --assess --type open --context context:primary-signature -vv out/Bloodcode.dmg
hdiutil verify out/Bloodcode.dmg
shasum -a 256 out/Bloodcode.dmg
```

See [Apple’s notarization guide](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

## Builds on GitHub

The [Build workflow](../.github/workflows/build.yml) runs on every push to `main`, on pull
requests and by hand. Its run page offers three downloads:

| Download | Contents | On first use |
| --- | --- | --- |
| `Bloodcode-mac` | The disk image for Apple silicon, signed ad hoc | Gatekeeper blocks it. Allow it in **System Settings → Privacy & Security**. |
| `Bloodcode-windows` | The installer of the x64 desktop app and its server, not signed | SmartScreen warns. Choose **More info → Run anyway**. |
| `Bloodcode-android-test` | The test app, for arm64 | It installs beside a release and has no relay address, so it cannot sign in. Each run signs with a new key: uninstall the previous test app first. |

The downloads are public. The workflow has no signing keys and no relay address. Use the
commands in this guide for signed builds or builds with a preset relay.

The Windows installer wraps the package below. It needs no administrator rights and starts
no background service. It adds a Start menu entry that opens the app, `bloodcode://` links
for the current user and an uninstaller. An installation of the earlier version, which opened
the browser, becomes the app by running the new installer.

- The app and its server live in `%USERPROFILE%\.bloodcode\bin`: `app\Bloodcode.exe` is the
  window, and `bloodcode.exe` is the server and the command line. They need two folders,
  because Windows takes their names for the same.
- As on the Mac, the app starts its own server and ends it with its window. If a background
  service or a server started by hand already has the home, the app connects to that one.
- An update or uninstall first closes the app, after asking. A silent one (`/S`) closes the
  app too, but stops with exit code 2 if a server somebody started by hand still runs.
- An update also refreshes a background service that is already there. If that fails, or the
  service is for a custom home, the service stays as it is, and a silent installer ends with
  exit code 3 after installing the rest. Before you uninstall, remove a service for a custom
  home with `bloodcode service uninstall --base-dir FOLDER`.
- Uninstalling removes the program, the links and a background service, and keeps
  `%USERPROFILE%\.bloodcode`.

Before offering the installer as `Bloodcode-windows`, the workflow runs
[its check](../tools/platforms/setup/check.ps1) on a Windows Server machine: the silent
installer and the one with its pages and questions, an update of what the last build of `main`
installed, an update of a service from an older build, a service for a custom home, the access
of other accounts, and the uninstaller. It does not cover a service update
that fails halfway, a new sign-in to Windows, SmartScreen, or Windows 10 and 11. A run also shows `windows-unchecked` for a day, which hands the installer
from one job to the next. Do not use that one.
To make it locally, run `tools/platforms/package.sh windows-x64`, then
`tools/platforms/setup/build.sh`. The second needs `makensis`. For your own relay, add
`--relay https://relay.example` to the first, as for the Mac app.

### Trying the Windows app from a Mac

`tools/platforms/build-desktop-windows.sh` builds only `out/windows-x64/app/Bloodcode.exe`. To run
it on Windows, push the commit to a branch named `try/NAME`. The [Windows try
workflow](../.github/workflows/windows-try.yml) builds it and runs each script of
`tools/platforms/windows-try`. The run keeps pictures of the window and logs as
`windows-try-results`. The runner has no graphics card, so Windows draws in software there.

## Linux and Windows server packages

Each server archive contains an installer, a `payload` directory and a file manifest.
The payload includes the server executable, browser client and license notices, and on
Windows the desktop app. Both
installers work in the current user's home. They check the hashes and executable
architecture before switching versions, refuse a linked home or unrelated existing
`bin` directory, and leave the
previous version in a backup directory printed at the end. They leave settings,
runtime data, PATH and background services alone. They never enroll a machine or
carry sign-in credentials.

Use a trusted download and verify its separate SHA-256 checksum first. Quit any
foreground Bloodcode process using this installation before an update.

### Linux

Pick `linux-x64` for x86-64 or `linux-arm64` for 64-bit ARM. In the directory containing
the archive and its checksum, substitute the target in all three commands.

```sh
sha256sum -c bloodcode-linux-x64.tar.gz.sha256
tar -xzf bloodcode-linux-x64.tar.gz
sh bloodcode-linux-x64/install.sh
"$HOME/.bloodcode/bin/bloodcode" serve
```

### Windows x64

Use PowerShell as the installing user. Compare the first two outputs before continuing.

```powershell
Get-FileHash -Algorithm SHA256 .\bloodcode-windows-x64.zip
Get-Content .\bloodcode-windows-x64.zip.sha256
Expand-Archive .\bloodcode-windows-x64.zip -DestinationPath .
.\bloodcode-windows-x64\install.ps1
& "$env:USERPROFILE\.bloodcode\bin\app\Bloodcode.exe"
```

The last line opens the app. For a server without a window, run
`& "$env:USERPROFILE\.bloodcode\bin\bloodcode.exe" serve` instead.

On Windows the installer creates a private directory for the current account, Local
System and local Administrators. It stops, with nothing changed, if a Bloodcode directory
or file is a link, belongs to another account or can be changed by one. It names every account
that may change something at once, and what to do.

Other accounts may read `.bloodcode` itself. Codex's elevated sandbox, for one, gives its
group `CodexSandboxUsers` that right on nearly every folder in the user's, and adds it again
when it is gone. The installer names such accounts and goes on. What holds keys, sign-ins,
conversations or settings is kept from them: `userdata`, `runtime`, `caches` and `service.env`.
If another account can read one of these, or something in it, the installer takes that access
away and says so. It follows no link, and can be stopped and run again. A file whose access this
user may not change, such as one that a backup tool restored as an administrator, does not stop
it: a warning names the file, who can read it and what to do.
Two folders in `userdata` stay readable for Codex's sandbox, and for nobody else: `attachments`
and `browser-artifacts`. Agents get paths into them and read the files themselves. Everything
else in `.bloodcode`, such as `worktrees`, stays as it is, and so does every other folder.

The app and the server make the same private folders when they create a home on Windows, also a
custom one, and do not take access to existing ones away. So a custom home that a version before
0.1.3 made keeps its readers: close Bloodcode, turn inheritance off for its `userdata` under
Properties > Security > Advanced and remove the others there. While it runs, the server lets
Codex's sandbox into the two folders above as soon as that sandbox is set up. The portable
executable rejects linked state files and directories at startup. It does not audit Windows
access control lists. Use a private, user-owned folder for portable or custom homes.

To verify a release on Windows from its source checkout, extract the checked archive
into a new folder. Run `tools\platforms\check-install-windows.ps1 PATH_TO_EXTRACTED_PACKAGE`
with the folder containing `install.ps1`. In a temporary profile this checks ownership, an
upgrade, the repair of folders that others can read, and the refusal of write access. It checks
the refusal of another owner only as an administrator. With `-Accounts`, only on a machine to
throw away, it also makes a group named as the one of Codex's sandbox and a user who is no
administrator, installs as that user, and removes both. It never starts the server.

### Running and updating

The server listens locally on port 4773 by default. Keep its terminal private. To run
it in the background, replace `serve` with `service install` in the last command, only
on a machine where the user wants a service. Repeat that service command after an
upgrade to refresh its private copy. `service uninstall` removes the service and keeps
the home. Remote enrollment is a separate operator action.

### Building and testing archives

Start with the prerequisites in [PLATFORMS.md](PLATFORMS.md). Cross-packaging also
uses Node 22 or newer, Perl, make, tar, zip, unzip, file and shasum. Run the desired target
from the repository root.

```sh
export BLOODCODE_HOMES="$(mktemp -d)"
. tools/dev-env.sh p1
tools/platforms/package.sh linux-x64
tools/platforms/package.sh linux-arm64
tools/platforms/package.sh windows-x64
```

For a coordinated release, build the ordinary web client once from the clean,
pinned checkout with an empty compiler store. Leave out `--fleet`. Review the
client and record the commit-bound digest before packaging.

```sh
stage=$(mktemp -d)
BLOOD_DB="$stage/web.db" web/build "$stage/client"
node tools/platforms/package-files.mjs client-digest "$stage/client"
```

Set `BLOODCODE_RELEASE_CLIENT` to that client directory and
`BLOODCODE_RELEASE_CLIENT_SHA256` to its approved digest for each server and app
build. The packager checks the files, source revision and digest before and
after copying. Leave both unset for a normal independent build.

Archives and their matching `.sha256` files land under `out/packages`. For an isolated
installation rehearsal, use `node tools/platforms/package-check.mjs ARCHIVE` on macOS
or Linux. On Linux, use a Linux package matching the host CPU. Supply the path of a
PowerShell 7 executable as a second argument for the
Windows archive if `pwsh` is unavailable on PATH. The rehearsal checks replacement,
backup, checksum failures and link refusal without executing a target binary.
Run the platform-specific runtime checks on a matching machine separately.
