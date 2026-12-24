# Phone app status

**Neither app has ever been run, on a phone, a simulator or an emulator.** Both build. On
2026-12-24 T3 Code's device tools could open neither the Android emulator nor the iPhone simulator,
so everything below was checked on the Mac. Expect to find faults the first time you start one.

A remote control for one T3 server on the local network: thread list with search, a thread with its
timeline, writing and sending, approvals and questions, stop, new thread, model and permissions, light
and dark. It never runs a server or an agent. Left out on purpose: tablets, photos and files, haptics,
QR codes and T3 Connect.

## Put it on your phone

You need our server on the Mac first. In one terminal, from the repository:

```sh
. tools/dev-env.sh phone
blood build server.main -o out/t3
out/t3 serve --host 0.0.0.0 --port 3773 --no-browser     # everyone on this network can now reach it
```

macOS may ask whether `t3` may accept connections; allow it. If port 3773 is taken, choose another and
use it below as well. In a second terminal, with the Mac's address (`ipconfig getifaddr en0`):

```sh
. tools/dev-env.sh phone
out/t3 project add ~/path/to/a/project
out/t3 auth pairing create --base-url http://192.168.1.20:3773
```

The last command prints a link that works once. Send it to yourself, paste it into the app's first
field and press Pair. A server home of its own (`tools/dev-env.sh`) keeps this away from `~/.t3`.

### Android phone (Android 9 or later, 64-bit ARM)

1. `mobile/android/build.sh` makes `out/mobile/bloodcode.apk`. It uses the SDK, NDK and Java this Mac
   has; `ANDROID_HOME`, `ANDROID_NDK_HOME` and `JAVA_HOME` name others.
2. On the phone: Settings, About phone, press Build number seven times. Then Settings, System,
   Developer options, turn on USB debugging. Connect the cable and accept the Mac.
3. `/Volumes/SSD/mac-offload/Library/Android/sdk/platform-tools/adb install -r out/mobile/bloodcode.apk`

The build signs with a key it makes in `out/mobile/debug.keystore`. Keep that file: an update with
another key needs the app to be removed first, and with it the pairing.

### iPhone (iOS 18 or later)

1. In Xcode, Settings, Accounts, add your Apple account. A free one works; its apps stop after 7 days
   and are then built and installed again.
2. Find your team's id, ten letters and digits: on developer.apple.com under Membership, or in
   Keychain Access as "Organizational Unit" of your "Apple Development" certificate.
3. Connect the iPhone and trust the Mac. On the phone: Settings, Privacy & Security, Developer Mode, on.
4. `mobile/ios/build.sh device TEAMID com.yourname.bloodcode` builds and lets Xcode sign it.
5. `xcrun devicectl list devices` shows the phone's name, then
   `xcrun devicectl device install app --device "NAME" out/mobile/ios/build/Release-iphoneos/bloodcode.app`
6. With a free account, first allow it: Settings, General, VPN & Device Management.
7. On the first pairing iOS asks for the local network. Allow it, or nothing can be reached.

For the simulator: `mobile/ios/build.sh simulator` makes
`out/mobile/ios/build/Release-iphonesimulator/bloodcode.app`. The build with a team has not been tried:
this Mac has no signing identity. The same project does build for a phone without a signature.

## How it fits together

- `src/` is the app, in Blood, the same for both. It uses the desktop's timeline and the shared
  `client.Link`. `src/bridge.blood` holds the eight functions a phone calls, and explains the
  commands the app answers with.
- `android/host.c` and `android/java` are Android's window: Canvas drawing, the system's own text
  fields laid over the app, a small HTTP and WebSocket client, the Keystore. No Gradle, no libraries.
- `ios/App/host.m` is the iPhone's, with the UI library's Metal renderer, UIKit text fields,
  NSURLSession and the Keychain.
- `shots/` draws every screen into pictures: `out/t3mobile-shots FOLDER WIDTH HEIGHT ZOOM% [STATE…]`.

## Safety

- The credential never enters the shared code, the saved state or a log. Android seals it with a key
  that stays in the Keystore; the iPhone keeps it in the Keychain, for this device and only while
  unlocked. In both it belongs to one address and is not sent to another.
- Backups and transfers to a new phone are off on Android. The Keychain entry does not leave the iPhone.
- The connection is **not encrypted**, and the app says so when pairing, in the list and in the
  settings. Only private, link-local, Tailscale, loopback and `.local` addresses are accepted. Android
  checks the address it really connects to. On the iPhone a `.local` name is trusted as it is, and
  `NSAllowsLocalNetworking` is the only exception from the system's rule. The iPhone app uses Wi-Fi
  only, which may also keep it from a Tailscale address.
- "Disconnect" deletes the credential on the phone. The server still knows it: end it with
  `out/t3 auth session list` and `out/t3 auth session revoke`.

## Checked, without a phone

| What | How |
| --- | --- |
| Press areas, layout, dialogs, pairing rules on 375x667, 402x874 and 412x915, and with large text | `blood test mobile`, 13 tests; pictures looked at |
| Pairing, wrong code, foreign address, new thread, model, send, approve, decline, question, stop, server restart, rotation, scrolling, start again with the kept credential, disconnect | `mobile/check.sh bridge`: the shared app through its bridge, against our server on a fresh home with a stand-in agent. A Node script plays the phone |
| Android's HTTP, WebSocket and address rules | `mobile/check.sh net`, on the Mac's Java |
| Both apps build from their scripts | Android APK; iPhone app for the simulator, and unsigned for a phone |

Both parts of `check.sh` take a few seconds and need no model:

```sh
. tools/dev-env.sh m1
blood build server.main -o out/t3
blood build t3mobile_shots.main -o out/t3mobile-shots
mobile/check.sh net
mobile/check.sh bridge out/mobile/pictures
```

## Not checked

- Everything in `android/java` except `Net.java`, `android/host.c` and all of `ios/App/host.m`: starting,
  drawing, fingers, keyboard, notch and system bars, rotation, storing the credential, permission
  questions, coming back from the background, battery use.
- Real networks: Wi-Fi changes, sleep, a server on another machine, the official server.
- The planned `check.sh ios|android`, which does the bridge check on a device. It needs the device tools.

## Known gaps

- Messages in the timeline are drawn, so TalkBack and VoiceOver cannot read them, nor select text. The
  buttons, titles and fields are named. The desktop has the same gap.
- No notifications: the app only knows what happens while it is open.
- A thread started within the first second after the server starts can have no model yet. Choose one with
  the button under the text.
- Blood 0.0.20 does not export `JNI_OnLoad` from C, so `src/android.blood` does. Newer Blood does not need it.
