# Desktop shell status

Code: `desktop/src/main.blood`, `desktop/src/shell`, `desktop/bundle`. Checked on 2026-12-23
against the official server 0.1.18-nightly.20261222.6627.

## Try it

```sh
. tools/dev-env.sh f2
blood build desktop -o out/t3desktop
out/t3desktop --t3 T3_PROGRAM --port 48880                  # the app, on $T3CODE_HOME
out/t3desktop --headless-render home.png --state home       # one demo screen; --states lists them
desktop/src/shell/shots.sh                                  # all of them, dark and light, to out/shots
out/t3desktop --self-test out/live                          # clicks through a real window, demo data, 4 s
desktop/src/shell/server_check.sh out/t3desktop T3_PROGRAM 48880 out/server   # the same on a real server
desktop/src/shell/chat_check.sh out/t3desktop T3_PROGRAM 48900 out/chat       # a real conversation, two short turns
desktop/bundle                                              # out/T3 Code (Blood).app
```

Without `--t3` the app runs the `t3` beside itself, which is where the bundle puts it.

## How it fits together

- `host.blood` is the only loop that does I/O. It reads `client.data()` when `wake_fd` says so, sends
  `App.out` to the client, and carries out `App.fx` (clipboard, Finder, files).
- `update.blood` turns messages into state, `frame.blood` draws it. Views do no I/O.
- `pane.blood` joins the chat pane (`desktop/src/chat`, see [chat.md](chat.md)) to the window: where it
  sits, which keys are its own, and its actions and effects. `turn` there is the window's update.
- `files.blood` lists a project's files for `@`, a little at a time.
- `demo.blood` holds invented data for renders, tests and `--self-test` (through `client.Fake`).
- `native_mac.m` adds what the `ui` host lacks: menu items, right clicks, clicks in the title bar's
  strip, `t3code://` links, and which screens exist.

## Works

| What | Checked how |
| --- | --- |
| Connect, add a project, new draft, a thread made elsewhere appears, open, rename, pin, archive | Real window, official server |
| Pick a model, send, read the answer, answer an approval | Real window, official server, Claude Haiku |
| Chat and shell share the keys: Enter, Escape, arrows, Cmd+K, Cmd+B, Cmd+1 to 9, rebound keys | Tests |
| Changes beside the chat, or over it in a window under 980 pt | Tests and PNGs |
| A failed action shows the reason until dismissed | Real window, official server; test |
| The server stops with the window | Real window; the port was busy during and free after |
| A server that cannot run: reason, log path, Reconnect | Real window with a program that exits |
| `t3` found beside the program | Real window, release build |
| Right-click menu, title-bar buttons, menu bar, opening a `t3code://threads/ENV/THREAD` link | Real window, real AppKit events |
| Window place and size kept between runs | Real window |
| Sidebar: pinned, active, working, settled, search, project scope, grouping, rename, keys | Tests and PNGs |
| Palette, settings, dialogs, empty, loading, offline and error screens | Tests and PNGs |
| Default keybindings | All 102 equal the file the official server writes, in the same order |
| `keybindings.json`, `client-settings.json` read again when the window gets focus or connects | Tests |
| 1,000 threads | Release build: about 0.1 ms a frame, 16 µs to rebuild the list |
| Bundle: plist valid, signature verifies, not registered with Launch Services | `plutil`, `codesign`, `lsregister -dump` |

## Not checked

- The app opened from the bundle, and a link that starts the app: both would register the scheme here.
- Dragging the window by its title bar, VoiceOver, and full-screen by hand.
- Unread marks on a live server: seen only with demo data.

## Missing compared with the original

- The bundle's `t3` is this branch's server, which does not serve yet, so the bundled app shows
  "Not connected". It needs no change here once the server works.
- Snooze, mark unread, thread groups, moving a thread to another project, subagents: not in the model.
- Threads sort by last update. The original also orders by when a thread was pinned or became active,
  which the model does not carry.
- Links: `new` and `pair` links only say they are not available. Copied links use `t3code://`; the
  original copies a web link.
- Themes other than the default one. The light, dark or system choice is kept in our own
  `userdata/bloodcode-shell.json`, because the original keeps it in the browser's storage.
- Settings can store switches and choices for features that do not exist here yet. Other values are
  shown as stored. Keys we do not know are never dropped.
- Commands for missing features (terminal, preview and others) have no effect, and their
  keys stay free.
- Closing the window quits the app. That a window was maximized is not remembered, only its size.

## Known limits

- For a moment after connecting, a home with projects can show "What should we work on?", because
  the model cannot say whether the list has arrived.
- On a 1x display a wrapped offline message can leave an empty line below it.
