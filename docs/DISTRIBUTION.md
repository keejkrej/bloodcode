# Installing and distributing Bloodcode

## Mac app

The disk image contains Bloodcode.app and a link to Applications. On an Apple silicon Mac
running macOS 15 or later, copy the app into Applications or into `~/Applications` for a
user-local install. Eject the image before launching the copy. A user-local update only
requires quitting Bloodcode and replacing the entire app in that directory.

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
