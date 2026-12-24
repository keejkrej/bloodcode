# Phone app status

## Android

The Android app connects to a self-hosted Bloodcode relay. Tap **Sign in with Railway** and
finish in the system browser. When Android returns to Bloodcode, the app lists the machines
on that account. The phone needs no pairing link, device code or server address. A machine
whose owner has enabled device approval waits for consent at that machine and retries.

The app can search threads across machines, create a thread on a connected machine, change
the model and access mode, send a message or photo, stop an agent, approve or decline a
request, and answer a question. Settings shows the machines and lets the user reconnect,
switch appearance, enable updates or sign out.

### Agent updates

In **Settings → Agent updates**, enable notifications and grant Android's permission when
asked. This is optional. While enabled, a quiet foreground notification explains what is
running and offers **Turn off**. The app uses a WebSocket to the relay without an external
push provider. Android may suspend networking or stop the service. Reopening the app resumes
updates. There is no boot receiver.

After the app leaves the screen it drains outgoing messages briefly and closes machine
sockets. When updates are off, the relay connection also closes. With updates on, the
relay sends a machine list, pending thread IDs and content-free changes. The app asks the
corresponding machine for details and closes the connections when work is complete. A short
relay history covers brief interruptions. After a longer gap or relay restart, a snapshot
restores outstanding requests, but completed turns may have aged out of history.

Tap an alert to open its thread. **Approve** and **Decline** appear only for a short,
single-line command that matches the active request in the same run. Use **Open to review**
for other requests, clipped commands and multipart questions. A single question can offer
**Reply**, with choices when available. Completed or failed turns can also take a reply.

Alerts hide their content on the lock screen. Actions require an unlocked phone. The app
checks that the request still matches before answering and waits for confirmation of that
exact command. The 40-second reply window includes time spent restoring the account and
reconnecting. If the server refuses or the answer times out, check the thread before
retrying. The thread offers **Retry** or **Discard** for submitted messages that the
machine did not confirm. If an answer never reached the outbox, the app keeps its text
with the draft for review.

### Build

The test APK targets 64-bit ARM, Android 9 or later. The build uses the installed Android
SDK platform 36, Build Tools 36.0.0, NDK 29 and Java 21. It looks for the SDK in the standard
user folder on macOS and Linux, and for a JDK on PATH or in a registered or Homebrew
installation on macOS. Set `ANDROID_HOME`, `ANDROID_NDK_HOME`, `ANDROID_BUILD_TOOLS` or
`JAVA_HOME` to choose other installations. There is no Gradle download. A source archive
defaults to version code 1. Set `BLOODCODE_VERSION_CODE` for an update without Git history.
From the repository root, replace the example with the relay's HTTPS origin.

```sh
export BLOODCODE_HOMES="$(mktemp -d)"
. tools/dev-env.sh m1
export BLOOD_JOBS=1
BLOOD_DB="$PWD/.blood/m1-android" mobile/android/build.sh --relay https://relay.example.org
```

`out/mobile/Bloodcode-test.apk` has package `dev.bloodcode.phone.test` and its own test
signing key. Building without `--relay` produces a preview that cannot sign in. The release
path uses `--release --relay https://relay.example.org`, requires the existing release
signing setup, and produces `out/mobile/Bloodcode.apk` under `dev.bloodcode.phone`. Both
packages register `bloodcode://signin`. If both are installed, choose the app that started
the sign-in. Only that app has the matching verifier and key.

### Connection and data handling

- The relay must support the app authorization, roster, connection and feed endpoints.
  The relay and its machine subdomains need certificates Android trusts. The app rejects
  cleartext transport, follows no API redirects and checks each server's environment ID.
  The relay and TLS terminator are trusted intermediaries.
- Authorization uses PKCE with S256 and DPoP with a P-256 key in Android Keystore.
  The pending browser state expires in ten minutes. The host consumes the verifier before
  exchanging the callback. Tokens stay in the host. A second Keystore key seals session
  records, the thread cache and drafts. If Android cannot read the saved account or
  drafts, **Retry** attempts to reopen the same records. The app waits before loading a
  session or saving changes. Android backups and device transfers are disabled.
- The system picker grants one image. A camera app can write only to its temporary output
  URI. The app requests neither storage nor camera permission. It re-encodes each chosen
  photo as a JPEG up to 2048 pixels on the longer side, stripping metadata. A draft can
  have up to eight pictures. The app keeps its private copy through upload and a refused
  submission so **Retry** can upload it again. It removes the copy after the machine
  accepts the message, when the user removes or discards it, or when the machine leaves
  the account. Sign-out and process restart clear all temporary photos. Unsent photo
  attachments do not survive restart.
- Sign-out stops connections and alerts, records that the account is being removed, then
  requests revocation from the relay. The phone can renew an expired token for this last
  request. If Android stops the app during revocation, startup finishes removal before
  opening any account. A completed sign-out erases local records and both keys. When the
  relay cannot confirm revocation, check **Devices** on its dashboard.

## iPhone

`BLOOD_DB="$PWD/.blood/m1-ios" mobile/ios/build.sh simulator` builds
`out/mobile/ios/build/Release-iphonesimulator/bloodcode.app`. The shared Blood app compiles
for the simulator. The iOS host still uses the former connection interface and needs an
implementation of the relay account, notification and attachment commands before sign-in
will work. The simulator build is a compatibility check only.

## Verification on the host

Run the checks in a checkout containing the integrated server, relay and mobile changes.
Use the isolated environment above, the [native build prerequisites](../../transport/README.md)
and separate databases for the targets. Build the Android test APK before running the APK check.

```sh
blood --db .blood/m1-check check mobile
blood --db .blood/m1-test test mobile
blood --db .blood/m1-lint lint mobile
blood --db .blood/m1-server build server -o out/t3
blood --db .blood/m1-relay build relayd.main -o out/t3-relay
blood --db .blood/m1-shots build t3mobile_shots.main -o out/t3mobile-shots
mobile/check.sh net
mobile/check.sh bridge out/mobile/pictures
mobile/check.sh apk
```

- `net` runs the Android transport, browser state, DPoP and feed code on Java with a
  temporary trust store, a local signed identity provider, one real relay and four
  pre-enrolled local servers. It checks TLS rejection, callback validation, renewal,
  machine approval, authenticated RPC and API requests, feed recovery, late replies after
  session or route retirement, secure-storage failures, notification queues and revocation
  after an interrupted sign-out. The TLS fixture returns one expired response to exercise
  the renewal path.
  Test events use synthetic rows in a temporary server database. The test substitutes a
  JVM key pair and the Android SDK's Gson JAR for Keystore and the Android JSON
  reader. The APK has no Gson dependency.
- `bridge` drives the shared app with a stand-in agent on a fresh home. It checks writing,
  search and navigation, approval and question actions, photo upload, disconnect and
  restart, background behavior, delayed confirmations, refused answers and sign-out.
  It can save screen images without starting a device.
- `apk` verifies the latest local build's signature, manifest, permissions, native
  dependencies and 16 KiB alignment. It runs the SDK's Android lint offline using the
  matching Java classes. Set `ANDROID_LINT` if the tool is outside `cmdline-tools/latest/bin`.
  The iPhone simulator build also completed.

## Android device checks

A separate ARM64 Android 16 emulator run used Chrome, Android Keystore and four local
servers. A loopback identity provider signed the test login. A disposable test package
kept the same Java bytecode and native library as the test APK and trusted a temporary
certificate authority only for the local relay and its machine hosts. The distributed
app uses Android's standard certificate trust.

- The browser callback completed sign-in even after the app process was killed. One
  machine required explicit approval at that machine. All four then came online.
- Denying notification permission left the service off. After granting it, the test
  declined a command, chose an answer and replied to a completed turn in the notification
  shade. The server confirmed the answers. Tapping the completion opened its thread.
- An encrypted draft survived process death. Making a saved record unreadable produced
  a recovery dialog. The app left all records unchanged on **Retry**. Restoring the
  original test record brought back the draft without another login.
- The system picker and emulated camera both attached images. Removing an image deleted
  the private copy. A test endpoint then acknowledged an upload without storing it. The
  server refused the message for the missing image. **Retry** uploaded the image again
  and produced one accepted message with the matching JPEG. **Discard** after a second
  refusal removed the private copy without another upload.
- Interrupting sign-out during a network wait left the app signed out and completed
  revocation at the next launch.

Real Railway login, physical camera hardware and network handovers remain untested. The
timeline is drawn on a canvas and has limited screen reader and selection support.
