# Desktop shell status

The desktop shell lives in `desktop/src/main.blood`, `desktop/src/shell` and `desktop/bundle`.
Checks on 2026-12-24 used Bloodcode's server and isolated homes. Earlier compatibility checks
on 2026-12-23 used the official 0.1.18-nightly.20261222.6627 server.

## Try it

```sh
. tools/dev-env.sh f2
tools/platforms/openssl.sh mac                               # stage OpenSSL once in a new Mac checkout
blood build desktop -o out/t3desktop
out/t3desktop --t3 T3_PROGRAM --port 48880                  # the app, on $BLOODCODE_HOME
out/t3desktop --headless-render home.png --state home       # one demo screen; --states lists them
desktop/src/shell/shots.sh                                  # all of them, dark and light, to out/shots
out/t3desktop --self-test out/live                          # clicks through a real window, demo data, 4 s
mkdir -p out/startup
out/t3desktop --startup-test "$PWD/out/startup" --t3 "$PWD/out/bloodcode" --base-dir "$(mktemp -d)" --port 48922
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
desktop/bundle                                              # out/Bloodcode.app
```

No check shows its window: with any `--*-test` flag `native_quiet.m` keeps the app out of the Dock and
in the background, with a clear window behind all others, and the check fails if a person could see it.

The checks need absolute paths. `work_check.sh` fails when a command's output shows only after the command
has ended.

For the TLS window check, use `fleet_check.mjs`. It creates a new temporary user, a private
Bloodcode home with only test settings, a plan and a test certificate. The launcher refuses
`--root` outside that fixture, including if a previous account or session is present.

Without `--t3`, a standalone desktop runs `bloodcode` beside itself. The Mac app runs
`Contents/Helpers/bloodcode`. Its version 1 `Contents/Resources/relay.json` supplies the HTTPS
origin for Railway sign-in. A standalone desktop can learn this address in Settings → Environments.
The Mac app uses Keychain for sessions. Hidden checks use files under their isolated home.
Both paths check the home before opening a window. A link to another directory or any location
inside the user's T3 Code home is refused. The checks include window bounds, drafts, preferences,
the import receipt and published themes. Linked files and shared write access stop startup.

On a new home, the local server imports selected preferences before writing its environment ID.
The window reads them when that ID appears and shows the import notice once. A local project can
be opened without signing in. The account connects other machines and lists those still offline.

## Icons and logos

- `desktop/src/icons` draws them as strokes and triangles, the same in the window, the headless renderer, the
  browser and on the phone. Icons are Lucide's lines (0.564.0) at the original's stroke of 1.75 on a grid of 24.
- `symbol` in `shell/widgets.blood` is the way in for the desktop. It takes Lucide's names and the older system names.
  An unknown name is a circle, and `names_tests.blood` checks the names that are used.
- `table.blood` is generated: `node tools/icons/make.mjs LUCIDE_PACKAGE`, with the unpacked `lucide-react` package.
  New icons and names go to `tools/icons/names.json`. Logos go to `tools/icons/marks.json` as SVG path data with
  `box`, `ink` and `layers`, and are drawn with `t3desktop.icons.mark`.
- `shell/marks.blood` has `provider_mark`, `provider_badge` (the letters that tell accounts of one provider apart)
  and `project_badge`. The states `icons` and `icons-light` show all of them.

## The window on Windows

`native_win.c` puts a window procedure of its own in front of the toolkit's while the window is made
(`t3_shell_claim` and `t3_shell_frame` prepare that, so they come before the window). The window has the
system's frame, shadow, snapping and animations but no title bar: the app's top bar moves it, and
`chrome.blood` draws the three buttons at the right end from what `t3_shell_caption` tells. Their
place answers `WM_NCHITTEST` as the system's own buttons would, so Windows 11 shows its snap layouts there.
`App.has_lights` and `App.caption_w` are the only questions the views ask about either system.

- Alt alone opens a menu with the Mac menu bar's commands; F10 stays a key for programs in a terminal. F11 is
  full screen. Ctrl+Q follows the quit setting, also from a page of the browser panel; the X and Alt+F4 end the
  app at once, as in the original.
- `strip_controls` in `host.blood` lists what can be pressed in the title bar's strip. The rest of it moves the window.
- A place counts in points of its screen. `desktop-settings.json` keeps the frame origin, client size,
  screen scale (`scalePercent`) and a separate maximized flag. `native_win_place.h` finds the screen and
  fits the restored frame inside its work area. `native_win_place_check.c` tries several screen layouts.
- Interface zoom changes how much fits inside the window. Windows enforces the minimum size in screen
  points. `t3_shell_zooming` keeps the frame in place and sends the toolkit the current client size
  at the new zoom. The Windows startup test checks that the rendered view fits the client area.
- One app runs per Bloodcode home. A second start hands its `bloodcode://` link over (`t3_shell_claim`), shows the
  window and ends. Beside a link every other argument is ignored, also by the C
  side's own look at the command line, because a web page may have written it.
- `native_win_files.c` has dropped files, thumbnails (WIC) and the hint for Ctrl+Q; `native_win_toast.c` the
  notifications, through WinRT. A click opens the thread's link, so the scheme has to be registered.
- `notify.blood` decides what is worth a notification there; `notices.blood` does for the Mac, and has the toasts for both.
- `secrets_win.c` keeps sessions in `native-client-sessions.sealed`, sealed with the user's Data Protection key.
  `secrets_win_check.c` checks it.
- Window checks keep the window cloaked. `BLOODCODE_TEST_SEEN=1` shows it, for pictures of the screen: the
  toolkit's own `screenshot` writes nothing for a real window on Windows, only for a render without one.
- The toolkit blurs nothing there: menus are solid (`App.blurs`), and the settings window covers what lies behind it more.

`tools/platforms/windows-try/30-shell.ps1` checks all this on a real Windows, on a branch `try/NAME`.

## How it fits together

- `host.blood` is the only loop that does I/O. It reads `client.data()` when `wake_fd` says so, sends
  `App.out` to the client, and carries out `App.fx` (clipboard, Finder, files).
- `loop.blood` has the parts of that loop that the browser's page shares ([web.md](web.md)). `App.in_browser`
  and `App.is_slim()` are the only questions the screens ask about it.
- `update.blood` turns messages into state, `frame.blood` draws it. Views do no I/O.
- `side.blood` is the bar above a thread (project, "/", title with its menu, and the buttons for details, terminal
  and right panel) and the head of the right panel. `hover.blood` is the card
  beside a thread's row. `brand.blood` draws the app's name; `BRAND_W` there is its width, which the sidebar's
  least width follows. `marks.blood` draws a provider's mark with the letters of its account.
- The right panel keeps its tabs for each thread (`App.panels`, saved as `rightPanels`): `tabs.blood` has the strip,
  its menu and the list of what can be opened, `files.blood` the tree and search, `file_bar.blood` the path above a
  file, `panel_terms.blood` terminals that live in a tab, `agents.blood` the subagents. Linked items are the pull
  requests of `pulls.blood`.
- `details.blood` is the details card: which rows there are, their order and their menu. `meters.blood` draws its
  tasks, context and machine load, `scripts.blood` the project's actions, `editors.blood` "Open in", `refs.blood`
  the branch picker. Which rows are off is in the server's settings, whether the card is closed in ours.
- `thread_menus.blood` has a thread's menu for the title and the row, with inner menus (`MenuItem.sub`).
  `thread_groups.blood` groups threads and edits a group's name, colour and icon, `row_drag.blood` sorts pinned and
  active rows by dragging.
- `App.order` and `Action.Ask` send a request a view words itself; the answer is in `Data.answer(of, key)`.
  `Data.can(id, ability)` asks what a server can do. Without the ability the control is not there.
- `pane.blood` joins the chat pane (`desktop/src/chat`, see [chat.md](chat.md)) to the window: where it
  sits, which keys are its own, and its actions and effects. `turn` there is the window's update.
- `drafts.blood` keeps drafts in `userdata/bloodcode-drafts.json`: readable only by its owner, replaced in
  one step, written at most every 300 ms and when the app quits. A draft goes when its thread is
  deleted, or after 30 days without that thread. The original keeps its drafts in its browser storage
  (`t3code:composer-drafts:v1`), which we neither read nor write.
- `userdata/bloodcode-shell.json` remembers open terminal drawers, their heights and split proportions.
- `snooze.blood` reads `snoozePresets`. `nap.blood` parses a custom local time or duration.
  `pictures.blood` makes small pictures with ImageIO and hands dropped files to the composer.
- `pulls.blood` and `tasks.blood` have the panel for pull requests ([pull-requests.md](pull-requests.md)) and
  the page for scheduled tasks ([scheduled-tasks.md](scheduled-tasks.md)).
- Behind the sidebar's foot (`sidebar_foot.blood`): `hub*.blood` are the pages for pull requests and issues of every machine, with
  filters and saved views (kept in our preferences). `hub_choices.blood` searches authors, assignees, labels and projects in the
  loaded rows and asks the hosts for more. `usage*.blood` is the usage window, with the limits of every account side
  by side and the history that the servers count. `hiddenNavigationEntries` hides the links.
- The command palette: `palette.blood` (state and keys), `palette_pages.blood` (projects, appearance, themes, files, text in
  files, new projects and clones), `palette_search.blood` and `palette_view.blood`. `clones.blood` tells of clones that run or ended.
- The sidebar: `side_scope.blood` filters by projects and machines, `side_picks.blood` has the selection of several threads with
  its menu and the recent searches, `side_found.blood` shows messages that match a search.
- `demo.blood` holds invented data for renders, tests and `--self-test` (through `client.Fake`).
- `native_mac.m` adds what the `ui` host lacks: menu items, right clicks, clicks in the title bar's
  strip, `bloodcode://` links, which screens exist, dropped files and small pictures.
  `native_window.m` hides the window on close and brings it back from the Dock.

- Themes: `desktop/src/theme` has the palettes, their JSON, contrast and the VS Code import, without I/O;
  `themes.blood` picks and edits, `paint.blood` makes the window's, the code's and the terminal's
  colors from one theme, `themes_io.blood` reads and writes files.
- Browser panel: `preview.blood` (tabs, addresses, news), `preview_view.blood`, `preview_io.blood`, and
  `native_preview.m` with a `WKWebView` for each tab, laid over the window's own view. Pages get no
  script handler, http and https only, no camera, microphone or downloads. The page gives way while a
  menu over it, the palette or a dialog is open, because it lies above everything the window draws. Cookies are in a store of
  our own (macOS 14), and checks keep none. Find on Page uses WebKit's own search. The window
  drops the query when the user leaves the tab and ignores results from earlier queries.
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
  (their dialogs). Every id names its machine, see [client.md](client.md). Settings > Environments is `env_act.blood`
  (what is on the map, chosen and dragged), `env_plan.blood` (where the map puts it: arithmetic after the original's
  `fleetMap` layout, tested for overlaps), `env_map.blood` (drawing), `env_details.blood` (what is chosen, under the map),
  `env_rows.blood` (the list, a machine's row and routes) and `env_several.blood` (the link dialogs; several links are
  a queue of one job each). Below 768 points only the list shows.
- Settings are a window over the dimmed app. `settings_pages.blood` has the order, groups and icons of the pages and
  which of them show; `settings_frame.blood` the window, its list and header; `settings_search.blood` the search;
  `settings_kit.blood` the cards, rows and controls; `settings.blood` reading, storing and the actions;
  `settings_rows.blood` rows made from a table, and "Applying settings for …"; `settings_scope.blood` the settings of all
  machines at once. With several machines that is what a page starts with: a change goes to every connected one, and
  where they differ the control says "Mixed". Providers, tasks, tools and a project's own settings stay with one. The
  default actions are a list for each machine: a change is made in every list, not copied from one.
  Each page is a file `settings_NAME.blood` with `NAME_rows()` for what is a plain setting and `draw_NAME(a, p, mut v)`; Environments and Scheduled tasks are in
  `env_rows.blood` and `tasks_view.blood`. A new page adds one line to each `match` in `settings_pages.blood`, and
  an action enum of its own under `PageAct`. A page without anything that works stays out of `has_page`.
- A chosen project's settings go to `projectSettingsOverrides`, always as the whole entry; an empty one goes away.
  Pages about this device alone (General, Appearance, Chat, Diffs, Labs) do not follow it. On others, what is kept
  on this device can only be read until all projects are chosen (`App.is_locked`).
- Code pages: `settings_projects.blood` and `projects_view.blood` (name, icon, folders, archive, removal), `action_editor.blood`
  (actions: `App.actions_of(project)` says which count), `settings_hosts.blood` (tools and logins), `settings_worktrees.blood`,
  `clone.blood`. What they are typing and asking is in `code.blood`; a value counts as saved when the server says so.
- What the settings of this device do: `tastes.blood` (chat, times, colors, order of projects) and `notices.blood`
  (toasts, notifications, sound). The chat gets its part as `Env.taste`, see `chat/taste.blood`. `proactive.blood`
  opens a panel by itself, once for each turn and never against the user. New browser tabs, a person's and an
  agent's, get their size, zoom and look from `App.usual_tab` (`settings_browser.blood`).
- Settings → Providers: `settings_provider_care.blood` has updates, installs and the check interval, `model_editor.blood`
  own models with their options, `settings_models.blood` the model and effort buttons that other pages use too.
  Settings → Tools: `settings_tools.blood` and the form in `tool_form.blood`; the page is absent without `mcpServers`.
- Voice: `voice.blood` (state), `voice_io.blood`, `native_voice.m`. Speech is recognised with
  `requiresOnDeviceRecognition`; a language this Mac cannot do alone is refused before anything asks for
  the microphone. In a check the microphone is a generated tone, the recogniser follows a script, and
  the system voice writes into memory.
- On Windows the panel is `native_preview_win.c`, with a page of Microsoft Edge WebView2 for each tab in a
  child window over the drawing. The runtime is found through Edge's updater, as Microsoft's loader does;
  only the SDK's header is needed to build, pinned in `sysroot-windows.sh`. Pages keep their data in
  `browser` in the state folder, have no web messages or host objects, and the rules of the Mac. The
  toolkit wants its drawing above all child windows; our `DCompositionCreateDevice` puts it beneath them.
  Agents work through DevTools calls inside the process, no port is opened. Without the runtime the panel
  says so and links to Microsoft's page.
- Voice on Windows is `native_voice_win.c`: SAPI, whose recogniser and voices work without a network. The
  newer recogniser of Windows sends free dictation to Microsoft and is not used, so dictation is there only
  for languages whose older recogniser is installed, and is less exact than on the Mac. Without one the
  microphone's button stays away. `native_mic_win.c` lists microphones and runs the ten second test.
- `pages_win_check.sh OUT_EXE` builds both without Blood into a program that tries them on Windows with a real
  mouse and keys; `windows-try/40-preview.ps1` and `50-voice.ps1` run the app's own checks there.
- Voice settings: `voice_set.blood`, `voice_mics.blood`, `mic_trial.blood` (the ten second test), `voice_words.blood` (the
  dictionary) and `voice_tidy.blood`, which has the server clean a transcript up; without an answer in 60 s the words stay as heard.
- Keybindings: `keymap.blood` (names, conflicts, conditions as a tree), `keys_act.blood`, `settings_keybindings.blood` and
  `settings_when.blood`. The rules are the server's (`Data.keys`), so a change there or in the file holds at once.
  With several machines the page lists and changes those of the chosen ones (`App.page_keys`), but the app follows the
  first machine's. So the shortcut of an action goes to all of them, wherever the action is.
- Fonts and sizes: `type.blood` and `settings_type.blood`. Glass menus and sliding panels: `glass.blood`.
- SnapShots, Mac only: `snap.blood`, `snap_setup.blood`, `snap_io.blood`, `native_snap.m`.
- In a browser (`App.in_browser`) the panel and voice have no buttons; their effects answer with a message.

## Works

| What | Checked how |
| --- | --- |
| First start with or without a bundled relay | Hidden AppKit window with a fresh server and synthetic bundle |
| Startup rejects T3 Code directories, aliases, linked files, shared write access and named pipes before creating files | Seven unsafe homes, 21 unsafe shell entries and 22 unsafe client entries under temporary user homes |
| An invalid test flag or existing account cannot enable a custom TLS root | 30 rejected launcher fixtures and a hidden window connected to a loopback TLS proxy |
| The Open all account view has a dashboard link and confirms sign-out. It keeps offline machines visible, with no pairing or peer management controls. | Shell input and layout tests for the account and ordinary server pages |
| Local folder selection, Railway sign-in, cancellation, retry and sign-out | Input tests with fictitious accounts |
| Closing an invitation cancels only its own connection request | Input tests and late job replies |
| Settings → Providers lists every Codex and Claude account of the selected machine and changes it: on or off, name, color, paths, arguments, variables, models, sign-in, removal. "Add provider" makes another account with a home folder of its own. The same page asks for a check, even while chatting on another machine. | Input tests in `accounts_tests.blood`, light, dark and narrow renders beside pictures of the original |
| The accounts that T3 Code has on that machine and Bloodcode has not are read and added only after a click. | Input tests; the reading in `server/src/config/others_tests.blood` |
| New tasks and missing or unknown thread permissions require approval | Model, draft and task tests |
| Active and offline machines, hidden machines, opening a project on the selected machine while others join | Input and state tests, dark and light renders at 2× |
| Connect, add a project, new draft, a thread made elsewhere appears, open, rename, pin, archive | Real window, official server |
| Pick a model, send, read the answer, answer an approval | Real window, official server, Claude Haiku |
| Chat and shell share the keys: Enter, Escape, arrows, Cmd+K, Cmd+B, Cmd+1 to 9, rebound keys | Tests |
| Changes beside the chat, or over it in a window under 980 pt | Tests and PNGs |
| Terminal drawer: Cmd+J, `echo hi`, resize, split with Cmd+D, reconnect, Cmd+W with its question, `exit`; 3 shells started, none left | Real window, official server |
| Drafts and unsent threads are back after a restart, and gone from disk once deleted | Real window, two runs |
| Resize a horizontal or vertical terminal split and reopen it with the same proportions | Pointer and persistence tests |
| Busy terminal indicators, custom snooze times and sidebar ordering by activity, pin and settlement times | Input and state tests |
| Snooze with presets or until woken, wake, mark unread and change a title in the thread menu or palette | Real window and tests |
| A failed action shows the reason until dismissed, at the top right as in the original | Real window, both servers; test |
| Closing the window hides it, the Dock brings it back and quitting stops the local server | Hidden AppKit check and listener check |
| A server that cannot run: reason, log path, Reconnect | Real window with a program that exits |
| The Mac app finds the bundled `bloodcode` helper | Hidden AppKit window in a temporary app layout |
| Right-click menu, title-bar buttons, menu bar and opening a `bloodcode://threads/ENV/THREAD` link over 4 KiB | Hidden window with AppKit events |
| Legacy T3 Code thread links, new-thread prompts up to 8,000 Unicode characters and pairing invitations that need confirmation | Input and parsing tests |
| Window place and size kept between runs | Real window |
| Sidebar: pinned, active, working, settled, search in titles and messages, filter by projects and machines, several threads at once, rename, keys | Tests and PNGs |
| Pull requests and issues of every machine, usage window (`--state hub-*`, `usage-*`) | Tests, and PNGs beside the original |
| The palette's pages: projects, appearance, files, new project, clone (`--state palette-*`) | Tests, PNGs beside the original, and `tools/starts-check.mjs SERVER PORT` against a real server |
| Bar, details, right panel, hover card, letters for accounts, and "New thread in..." in the palette, laid out as in the original (`--state work` and `work-*`) | Tests, and PNGs beside the original |
| Palette, settings, dialogs, empty, loading, offline and error screens | Tests and PNGs |
| Settings window: closing in three ways, search with `/`, arrows, Tab stays inside, reset arrows, restoring defaults, a project's own settings, text fields, narrow windows | Tests; PNGs beside the original's; `web/steps_settings.mjs` in a real browser |
| Chat width, visible steps, 24 hours, the send shortcut, opening at the last message, diffs, contrast, blue and orange, project order, toasts | Tests and PNGs |
| Default keybindings | All 102 equal the file the official server writes, in the same order |
| `keybindings.json`, `client-settings.json` read again when the window gets focus or connects | Tests |
| Settings > Keybindings: search, recording, conflicts, conditions, add, unassign, remove, reset; an edit of `keybindings.json` holds as well | Tests; PNGs beside the original's; `web/steps_keys.mjs` with a real server and browser |
| Settings > Appearance: font families and sizes with samples, glass opacity, panel animations | Tests; PNGs beside the original's |
| Settings > Voice: microphone order and test, dictionary, clean-up by a model, voice, speed | Tests with stand-ins; PNGs; clean-up over HTTP with a stand-in `claude` |
| Settings > SnapShots: setup, shortcut, sound, flash, the picture in the draft | Tests with the system's answers typed in; PNGs beside the original's |
| Themes: five pairs and the app's own, light and dark apart, the server's `environment.json` theme once, own colors with a live editor, VS Code import | Tests; PNGs; one switched in the real window |
| Contrast in every shipped theme, on every surface: 4.5 to 1 for text, code and terminal, 3 to 1 for faint text and line numbers | Tests, also with odd canvas and accent pairs |
| Browser panel: typed address, clicks and typing in the page, Cmd+R, Cmd+L, Escape, tabs, new windows as tabs, reload, failure page | Real window, test page |
| Find on Page with Cmd+F, Enter and Shift+Enter, no matches and Escape back to the page | Hidden WebKit window with a local test page and input tests |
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
| Earlier compatibility checks on the bundle with its own `t3` at 8d1e181 | Real window, 2026-12-24 |
| Bundle: plist valid, signature verifies, not registered with Launch Services | `plutil`, `codesign`, `lsregister -dump` |

## Not checked

- Opening the installed bundle from Finder and launching it by a link, which would register the scheme.
- A production Railway login and access to a user's Keychain. Tests use synthetic sessions.
- System notifications, their sound and what a click on one opens, on a screen. Linux shows none yet.
- Dragging the window by its title bar, VoiceOver, and full-screen by hand.

- SnapShots with the real system: both permissions, capturing another app's window, its text, and the shortcut from another app.
- Voice by hand: the microphone test, the first press of the microphone (macOS asks for speech recognition, then for the
  microphone), real speech, a denied permission, a missing dictation language, and how reading sounds.
- The browser panel on a screen: how the page sits in its place, the menu and palette over it, dialogs
  of a page as the user sees them, trackpad gestures, and cookies after a restart. The inspector: a check only
  asks WebKit whether there is one, and tests cover when it is closed.
- "Record page" and the menu's sizes by hand; checks go through the agent's side of the same code. Dev servers found by a real server.

## Missing compared with the original

- "Add selection to composer" in a terminal and the size of a grid shared with another client. A
  hidden terminal is detached and loads its history again when shown.
- The window's frame: no
  Device in the right panel; the blur behind dialogs.
- Pull requests and issues: people's pictures, quick actions on a row, changing an issue's title, labels and assignees, linking an
  issue to an existing thread, reactions, artifacts, stacks and guides on the page.
- Usage: own prices for models, using a reset credit (the number shows), and external sources of quotas.
- Workflows: the original has the page behind a lab switch; our server has nothing to fill it.
- Palette: the file's own icon, a rank by use, sharing with a guest, port forwards.
- Sidebar: a project on several machines is listed once for each; only the first word found in a message is marked.
- Right panel: a side chat opens in the main area, not in a tab; several tabs cannot be selected at once; no "Mute".
- Details card: no usage limits or repositories, rows cannot be reordered, issues open in the browser, git actions
  open the linked items. The running task is the first open one of the plan, because the plan does not say.
- A group's icon is one of 60, without search, emoji or letters.
- Moving a thread to another project: not in the model.
- Themes: a theme's own `css`, sidebar pictures and background images. The choice, the light or dark mode
  and own themes are kept in our own files, because the original keeps them in the browser's storage.
- Agents in the browser: only the left button. Sign-in questions of a server (HTTP authentication) cannot
  be answered. Recordings show the pointer but no pressed keys. Uploads, recordings, "Copy file" and Finder
  need the server on this Mac. Keys are sent as events of the page, so what only the system's
  own keys do (menus, some shortcuts) does not happen. Snapshots carry no console or network entries.
- The browser panel lacks the device toolbar (the menu has the panel's size, a phone's and a tablet's), picking elements and notes for the agent, picture in picture,
  profiles, downloads, and tabs after a restart.
- Voice: only this Mac's recogniser and voices. Downloaded and cloud models, a dictionary shared through the server,
  pause, and marking the word being read are not there. Enter ends a
  recording without sending it.
- Settings: a page shows only what has an effect here. What else is stored is listed under Maintenance and never
  dropped. Without a page: Devices. Left out of the others: language, usage data,
  the family of the interface's font (the toolkit draws that in the system's; a browser can choose), HTML preview
  width, shared panel width, math, rich text composer, resizing images, side chat target, load balancing, usage
  providers and text generators, browser profiles, the floating preview, key and mouse presses in recordings,
  screen reader announcements and a thread's state in the window's title, hosts other than GitHub, issue trackers,
  pull request routing, worktree layouts, own picture files as project icons, and importing projects and scripts. Panels do not open by themselves for subagents.
- Labs offers only the boring sidebar: the original's other experiments do nothing here. Diagnostics shows what the
  server sends: Bloodcode's own sends processes and use, but no traces. A newer app version is looked for only from
  About and must be downloaded by hand. The sidebar's update button updates agents, never a server.
- The right panel does not slide, and the composer is not glass: the toolkit blurs only under menus and dialogs.
- Word wrap applies to changes and files; code in messages always wraps.
- Commands for missing features have no effect, and their keys stay free.
- The window remembers its size and position. Maximized state is still missing.

## Known limits

- A worktree launch that the user stops shows as "Failed" in the sidebar, because the server records
  it so. The thread itself says that it was stopped.

- For a moment after connecting, a home with projects can show "What should we work on?", because
  the model cannot say whether the list has arrived.
- On a 1x display a wrapped offline message can leave an empty line below it.
