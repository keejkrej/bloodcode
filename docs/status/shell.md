# Desktop shell status

Code: `desktop/src/main.blood`, `desktop/src/shell`, `desktop/bundle`. Checked on 2026-12-24
against our own server (`out/t3`), and on 2026-12-23 against the official one, 0.1.18-nightly.20261222.6627.

## Try it

```sh
. tools/dev-env.sh f2
blood build desktop -o out/t3desktop
out/t3desktop --t3 T3_PROGRAM --port 48880                  # the app, on $T3CODE_HOME
out/t3desktop --headless-render home.png --state home       # one demo screen; --states lists them
desktop/src/shell/shots.sh                                  # all of them, dark and light, to out/shots
out/t3desktop --self-test out/live                          # clicks through a real window, demo data, 4 s
desktop/src/shell/server_check.sh out/t3desktop T3_PROGRAM 48880 out/server   # the same on a real server
desktop/src/shell/terminal_check.sh out/t3desktop T3_PROGRAM 48903 out/term   # real shells
desktop/src/shell/menu_check.sh out/t3desktop T3_PROGRAM 48906 out/menu       # menus and drafts, over a restart
desktop/src/shell/chat_check.sh out/t3desktop T3_PROGRAM 48904 out/chat       # a real conversation, two short turns
desktop/src/shell/work_check.sh out/t3desktop T3_PROGRAM 48905 out/work       # queue, steer, live output; a few turns
desktop/src/shell/past_check.sh out/t3desktop T3_PROGRAM 48907 out/past launch   # worktree launches, no model
desktop/src/shell/past_check.sh out/t3desktop T3_PROGRAM 48908 out/past past     # changes, rewinds, pictures, no model
desktop/src/shell/preview_check.sh out/t3desktop 48909 out/preview               # the browser panel and a test page, 30 s
desktop/src/shell/voice_check.sh out/t3desktop out/voice                         # dictation, reading aloud; silent, 10 s
node desktop/src/shell/fleet_check.mjs out/t3desktop T3_PROGRAM OFFICIAL_T3 48866 out/fleet   # three machines, no model, 40 s; `connect` at the end: through a link, 15 s
desktop/bundle                                              # out/T3 Code (Blood).app
```

No check shows its window: with any `--*-test` flag `native_quiet.m` keeps the app out of the Dock and
in the background, with a clear window behind all others, and the check fails if a person could see it.

The checks need absolute paths. `work_check.sh` fails when a command's output shows only after the command
has ended.

Without `--t3` the app runs the `t3` beside itself, which is where the bundle puts it.

## How it fits together

- `host.blood` is the only loop that does I/O. It reads `client.data()` when `wake_fd` says so, sends
  `App.out` to the client, and carries out `App.fx` (clipboard, Finder, files).
- `loop.blood` has the parts of that loop that the browser's page shares ([web.md](web.md)). `App.in_browser`
  and `App.is_slim()` are the only questions the screens ask about it.
- `update.blood` turns messages into state, `frame.blood` draws it. Views do no I/O.
- `pane.blood` joins the chat pane (`desktop/src/chat`, see [chat.md](chat.md)) to the window: where it
  sits, which keys are its own, and its actions and effects. `turn` there is the window's update.
- `drafts.blood` keeps drafts in `userdata/bloodcode-drafts.json`: readable only by its owner, replaced in
  one step, written at most every 300 ms and when the app quits. A draft goes when its thread is
  deleted, or after 30 days without that thread. The original keeps its drafts in its browser storage
  (`t3code:composer-drafts:v1`), which we neither read nor write.
- Which threads have an open terminal drawer, and its height, is in our `userdata/bloodcode-shell.json`.
- `snooze.blood` has the snooze times, taken from the `snoozePresets` setting, and the labels.
  `pictures.blood` makes small pictures with ImageIO and hands dropped files to the composer.
- `pulls.blood` and `tasks.blood` have the panel for pull requests ([pull-requests.md](pull-requests.md)) and
  the page for scheduled tasks ([scheduled-tasks.md](scheduled-tasks.md)).
- `demo.blood` holds invented data for renders, tests and `--self-test` (through `client.Fake`).
- `native_mac.m` adds what the `ui` host lacks: menu items, right clicks, clicks in the title bar's
  strip, `t3code://` links, which screens exist, dropped files and small pictures.

- Themes: `desktop/src/theme` has the palettes, their JSON, contrast and the VS Code import, without I/O;
  `themes.blood` picks and edits, `paint.blood` makes the window's, the code's and the terminal's
  colors from one theme, `themes_io.blood` reads and writes files.
- Browser panel: `preview.blood` (tabs, addresses, news), `preview_view.blood`, `preview_io.blood`, and
  `native_preview.m` with a `WKWebView` for each tab, laid over the window's own view. Pages get no
  script handler, http and https only, no camera, microphone or downloads. The page gives way while a
  menu over it, the palette or a dialog is open, because it lies above everything the window draws. Cookies are in a store of
  our own (macOS 14), and checks keep none.
- Agents in the browser panel: `App.browse(BrowseAsk { id, thread_id, tab, act })` in `browse.blood`, with
  the answer in `App.browsed` under the same id. It does everything the original's tools name: `BROWSE_CAN`
  in `serve.blood` is the list. It works only in tabs of that thread. A page nobody looks at is woken behind the window for half a minute, and a page gets
  the keys only from the user's click or from the app, never from a script.
- `serve.blood` does that work for the server's agents. `client/browse.blood` offers the panel on the
  stream `previewAutomation.connect` and answers each request with `previewAutomation.respond`. These
  two are ours: the original drives its tabs over file descriptors with Chrome's protocol, which WebKit
  lacks. The messages have the shapes of the original's `previewAutomation.ts`. A server that does not
  know the stream, like the original, is left alone.
- Uploads: `page_file` in `preview_io.blood` follows links first and gives a page only plain files inside
  the thread's folder, none of T3's own. A file picker that an agent's click opened waits for the agent;
  only the user's own click shows a panel. What a page asks with `alert`, `confirm` or `prompt` waits for
  the user when they see the page, and for an agent that worked in it within the last minute.
- Recordings: `native_preview.m` makes an MP4 (H.264, up to 1920 points, 10 minutes) from the page's own
  pictures, so macOS asks for nothing. They go to `browser-artifacts` in the state folder, where the
  server keeps its pictures, and go on while the page is out of sight. The original's `recording` event
  is not sent: it belongs to the channel on which its server moves the pointer in the desktop's tabs.
  Here the app moves it and draws it into the recording itself.
- WebKit drops plain mouse moves while the window is not the active one, so an agent's pointer moves as
  a drag without a pressed button. The page sees an ordinary move.
- Files that messages name: `chat/files.blood` finds them, `file.blood` shows them in a dialog or beside the
  chat (`fileLinkOpenTarget`), `client/file.blood` reads them. "Copy file" puts the file itself on the
  clipboard, but nothing of T3's own state.
- Several machines: `machines.blood` (state), `machines_act.blood` (what is pressed), `machines_view.blood`
  (Settings > Environments and its dialogs) and `machines_map.blood`. Every id names its machine, see [client.md](client.md).
- Voice: `voice.blood` (state), `voice_io.blood`, `native_voice.m`. Speech is recognised with
  `requiresOnDeviceRecognition`; a language this Mac cannot do alone is refused before anything asks for
  the microphone. In a check the microphone is a generated tone, the recogniser follows a script, and
  the system voice writes into memory.
- In a browser (`App.in_browser`) the panel and voice have no buttons; their effects answer with a message.

## Works

| What | Checked how |
| --- | --- |
| Connect, add a project, new draft, a thread made elsewhere appears, open, rename, pin, archive | Real window, official server |
| Pick a model, send, read the answer, answer an approval | Real window, official server, Claude Haiku |
| Chat and shell share the keys: Enter, Escape, arrows, Cmd+K, Cmd+B, Cmd+1 to 9, rebound keys | Tests |
| Changes beside the chat, or over it in a window under 980 pt | Tests and PNGs |
| Terminal drawer: Cmd+J, `echo hi`, resize, split with Cmd+D, reconnect, Cmd+W with its question, `exit`; 3 shells started, none left | Real window, official server |
| Drafts and unsent threads are back after a restart, and gone from disk once deleted | Real window, two runs |
| Snooze with the preset times or until woken, wake, mark unread, new title, in a thread's menu and the palette; snoozed threads have a section of their own | Real window, our server; tests |
| A failed action shows the reason until dismissed, at the top right as in the original | Real window, both servers; test |
| The server stops with the window | Real window; the port was busy during and free after |
| A server that cannot run: reason, log path, Reconnect | Real window with a program that exits |
| `t3` found beside the program | Real window, release build |
| Right-click menu, title-bar buttons, menu bar, opening a `t3code://threads/ENV/THREAD` link | Real window, real AppKit events |
| Window place and size kept between runs | Real window |
| Sidebar: pinned, active, working, settled, search, project scope, grouping, rename, keys | Tests and PNGs |
| Palette, settings, dialogs, empty, loading, offline and error screens | Tests and PNGs |
| Default keybindings | All 102 equal the file the official server writes, in the same order |
| `keybindings.json`, `client-settings.json` read again when the window gets focus or connects | Tests |
| Themes: five pairs and the app's own, light and dark apart, the server's `environment.json` theme once, own colors with a live editor, VS Code import | Tests; PNGs; one switched in the real window |
| Contrast in every shipped theme, on every surface: 4.5 to 1 for text, code and terminal, 3 to 1 for faint text and line numbers | Tests, also with odd canvas and accent pairs |
| Browser panel: typed address, clicks and typing in the page, Cmd+R, Cmd+L, Escape, tabs, new windows as tabs, reload, failure page | Real window, test page |
| `file:`, `mailto:`, redirects to a file and downloads are refused; the page finds nothing of the app and brings no cookies | Real window, test page |
| An agent's snapshot, click, typing, keys, scrolling, waiting, script and picture, also in a page nobody sees, without taking the keys from the user | Real window, test page |
| An agent hovers, chooses in lists, drags (with the page's own drag events or the mouse), gives files, answers what a page asks, sets size and appearance, and records | Real window, test page; the recording was opened and looked at once by hand |
| A link out of the thread's folder is not uploaded | Real window; tests with paths outside, folders and T3's own files |
| Files named in messages: dialog or side panel, line, Copy file, a file that is missing or not text | Real window, our server; tests; PNGs |
| The agents' stream: offer, request, answer, a stream that ends, a server that does not know it | Tests; the real window against the official server, which does not know it |
| An agent of our server uses the panel through the `preview_*` tools, which leave with the app | `server/src/tools/check/window.mjs`: a stand-in agent, our server, the real window |
| Dictation: button and Cmd+Shift+D, level and time, words as they come, Enter keeps, Escape drops | Real window with a generated tone and a scripted recogniser; tests |
| Reading an answer aloud, without code and addresses | Real window; the system voice wrote into memory; tests |
| Several machines: add by code and by link, a thread on each, offline and back, remove | Real window, one server behind TLS and an official one |
| Machines known from links, with "Connect" and why not; links that end soon; the threads of a machine that is away | Tests and PNGs; the client's side live, see [client.md](client.md) |
| The filter by machine, settings of each, rename, icon, addresses, links, equal ids on two machines | Tests and PNGs |
| The map: lines by state, links between machines, search, zoom, arrows and Tab, the same as a list | Tests and PNGs; seen in the real window |
| 1,000 threads | Release build: about 0.1 ms a frame, 16 µs to rebuild the list |
| Every check above on the bundle, with its own `t3`, after merging `blood-rewrite` at 8d1e181 | Real window, 2026-12-24 |
| Bundle: plist valid, signature verifies, not registered with Launch Services | `plutil`, `codesign`, `lsregister -dump` |

## Not checked

- The app opened from the bundle, and a link that starts the app: both would register the scheme here.
- Dragging the window by its title bar, VoiceOver, and full-screen by hand.

- Voice by hand: the first press of the microphone (macOS asks for speech recognition, then for the
  microphone), real speech, a denied permission, a missing dictation language, and how reading sounds.
- The browser panel on a screen: how the page sits in its place, the menu and palette over it, dialogs
  of a page as the user sees them, trackpad gestures, and cookies after a restart. The inspector: a check only
  asks WebKit whether there is one, and tests cover when it is closed.
- "Record page" and the menu's sizes by hand; checks go through the agent's side of the same code. Dev servers found by a real server.

## Missing compared with the original

- Terminals: dividers cannot be dragged, none in the right panel, no mark in the sidebar while one runs,
  no "add selection to composer", and the size of a grid shared with another client is not drawn. A
  hidden terminal is detached and loads its history again when shown.
- Snooze has no "Custom…" time.
- Thread groups, moving a thread to another project: not in the model.
- Threads sort by last update. The original also orders by when a thread was pinned or became active,
  which the model does not carry.
- Links: `new` and `pair` links only say they are not available. Copied links use `t3code://`; the
  original copies a web link.
- Themes: a theme's own `css`, sidebar pictures and background images. The choice, the light or dark mode
  and own themes are kept in our own files, because the original keeps them in the browser's storage.
- Agents in the browser: only the left button. Sign-in questions of a server (HTTP authentication) cannot
  be answered. Recordings show the pointer but no pressed keys. Uploads, recordings, "Copy file" and Finder
  need the server on this Mac. Keys are sent as events of the page, so what only the system's
  own keys do (menus, some shortcuts) does not happen. Snapshots carry no console or network entries.
- Browser: not there: find on the page, the device toolbar (the menu has the panel's size, a phone's and a tablet's), picking elements and notes for the agent, picture in picture,
  profiles, downloads, and tabs after a restart.
- Voice: only this Mac's recogniser and voices. Downloaded and cloud models, choosing a microphone or a
  voice, own words, clean-up by a model, pause, and marking the word being read are not there. Enter ends a
  recording without sending it.
- Settings can store switches and choices for features that do not exist here yet. Other values are
  shown as stored. Keys we do not know are never dropped.
- Commands for missing features (`preview.find` and others) have no effect, and their
  keys stay free.
- Closing the window quits the app. That a window was maximized is not remembered, only its size.

## Known limits

- A worktree launch that the user stops shows as "Failed" in the sidebar, because the server records
  it so. The thread itself says that it was stopped.

- For a moment after connecting, a home with projects can show "What should we work on?", because
  the model cannot say whether the list has arrived.
- On a 1x display a wrapped offline message can leave an empty line below it.
