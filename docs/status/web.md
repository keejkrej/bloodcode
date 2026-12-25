# Web client status

Code: `web`. The desktop's own screens, store and connection, compiled to WebAssembly and served by `t3`
from `client/`. Checked on 2026-12-25 against our own server in headless Chrome.

## Try it

```sh
. tools/dev-env.sh f3
web/build out/client                                     # about 10 s when little changed, else up to a minute
web/check.sh /ABSOLUTE/t3 48912 out/web-shots out/client # about 30 s; pictures in out/web-shots
desktop/bundle                                           # puts it beside the bundled t3; then leave out/client away
```

`web/build` needs lld and llvm 22 from Homebrew; on Linux `wasm-ld`, `llc` and `llvm-nm` on the PATH (21 works), and the check
uses `google-chrome` or what `CHROME` names. `t3` serves the `client/` beside it, or `T3CODE_CLIENT_DIR`.
`STEPS=/ABSOLUTE/file.mjs web/check.sh …` runs other steps than `web/steps.mjs`.

## How it fits together

- The page stands in for the window system. The functions that `ui.WindowHost` calls (`blood_ui_*`) are
  written in JavaScript in `page/host.js`, so the desktop's `Runner`, update and drawing run unchanged.
- `page/paint.js` draws on a 2D canvas. Fonts are the system's. Icons and logos arrive as
  strokes and triangles from `desktop/src/icons`; `page/icons.js` only stands in for a system symbol nobody expects.
- `client/link.blood` in the desktop is the connection without any I/O: the desktop's worker and the page
  both feed it and carry out what it asks for. `shell/loop.blood` is the same for the window's loop.
- `src/main.blood` runs one turn when the page has news, and never waits. `src/page.blood` has the calls to
  the page. Everything that happened comes through one inbox.
- `page/server.js` signs in and holds the socket. The session is a cookie that scripts cannot read. The
  pairing code is taken out of the address at once and is never stored, shown or sent in an address.
- Elements over the canvas, not visible, tell screen readers about controls. The check presses those.
- `web/wasm-ld` works around the linker leaving a function address of `ui` at zero, which stopped the program.

## Works

All of this is in `web/check.sh`, on a real server with a stand-in for `claude`. Forks, side chats and agents
are in `web/steps_family.mjs` and `web/steps_agents.mjs`, see [forks-and-agents.md](forks-and-agents.md), pull
requests in `web/steps_pulls.mjs` and `steps_pull_writes.mjs`, see [pull-requests.md](pull-requests.md), and scheduled tasks (also `web/steps_task_due.mjs`) in
`web/steps_tasks.mjs`, see [scheduled-tasks.md](scheduled-tasks.md). The settings window is in `web/steps_settings.mjs`, its keybindings in `web/steps_keys.mjs`. Each run has a home of its own, so all of
them can run at once on different ports. Steps may export `prepare({ root, home, agent })`,
which gives the server its folder, environment and settings, and
`machines({ t3, port, home })`, which starts more machines beside it.

- Pairing by link; the code leaves the address. A reload stays signed in, with the same thread open.
- A link to another machine, `/pair?host=…&label=…#token=…` (`web/steps_offer.mjs`, ports as for `steps_fleet.mjs`,
  21 s): the page asks, with the machine's address and the link's name for it. Before the press nothing goes there; Cancel
  has the focus. The code goes only to that machine's `/oauth/token` and is in no address, history entry, storage or
  text of the page. What "Add environment" refuses is refused with the same reason. A browser that this
  server does not know pairs with it first. A code in the query (`?token=`) is not used: it has been sent
  to this page's server already. When `host` is this page's own server, the link works like its own.
- The browser's own Back and Forward lead through the threads, new threads and pages that were open, also after a
  reload. The address stays as it is; the place is in the history entry. On a Mac, Cmd+[ and Cmd+] stay with the
  browser and do the same. Settings is no such place, and the page of all machines has none.
- A reload while a new thread is being written opens that one again, with its text.
- Adding a project, a new thread, typing without a click, sending, the answer arriving.
- An approval with the exact command (nothing runs before it), and a question with choices.
- The model's options, down to what each turn got in the server's database (`web/steps_options.mjs`, 20 s).
  A model chosen while an earlier message still waits stays chosen when that message starts and brings the thread
  back to its own model.
- The changes of a turn, a terminal, a dropped picture that reaches the agent.
- The server going away and coming back; a message written meanwhile is still there and can be sent.
- 760 by 620, and a phone's 390 by 844, where the threads slide in over the chat.
- No page errors, no request to another address, no code or token in an address, no icon without a drawing.
- The browser may keep the program, scripts and styles for good; their names carry a hash.

Seen by hand in the same browser: a wrong pairing code, typing a code, settings, appearance and own themes,
keybindings, palette, model menu, light look.

| Size | Bytes | Compressed |
| --- | --- | --- |
| `app.wasm` | 14,342,474 | 5,158,331 |
| Scripts | 74,033 | 26,749 |

## Not checked

- Safari, Firefox, a real phone and its keyboard, input methods for Chinese or Japanese, VoiceOver.
- A server over https, or through a proxy or tunnel.
- Speed was not measured in the browser. A very long thread was not opened there.

## Missing

- Choosing a folder in a dialog, Finder, full screen, the browser panel and voice. A path is typed instead.
- Importing and exporting themes, and themes the server publishes. Own themes stay in this browser.
- Some keys, such as Cmd+W and Cmd+T, stay with the browser. The page of the keybindings says so.
- The text of a conversation is not told to screen readers, and the browser's own search does not find it.
  The desktop does not tell it either.
- No service worker, notifications or installing as an app.

## Wanted from the server

- `X-Content-Type-Options: nosniff` on the client's files, as `/api/assets` already has it.
- The policy in the page's `<meta>` tag (`web/page/index.html`) as a header too, joined to
  `frame-ancestors 'none'`. Only for our own client: the official one needs a wider policy.

## Several machines

The page's own server comes first; others are added in Settings > Environments, as on the desktop
([client.md](client.md)). `client/machines.blood` decides, `page/machines.js` keeps the sessions:

| Session with | Where it is | How long |
| --- | --- | --- |
| The page's own server | A cookie no script can read | 30 days |
| A machine that ties sessions to a key (the official server and ours) | IndexedDB, with a WebCrypto key that cannot be exported: a copy of the database file or of the token is of no use alone | Renewed as long as the page is used once in 30 days |
| A machine with plain sessions (a build of ours from before 24 December 2026) | `sessionStorage` | Until the tab is closed; the machine's row says so |

What a machine showed last is kept too, so that its threads are there, marked as old, when it is off as the page loads: the
names of its projects, threads and branches and their folders, and no message. It is in IndexedDB beside the session
(`t3code-threads`), only for a machine whose session is kept there, and goes when the machine is removed. Other sites
cannot read it. **Anyone who uses this browser profile can read these names**, also while the machine is off: they are not
encrypted. On a shared computer use a private window, or remove the machine afterwards. Nothing is kept of the page's own
server, because without it there is no page.

- A script running in the page could still use a session while the page is open. So the page's policy allows no
  script but our own files. `connect-src` had to be widened to `https: wss: http: ws:`.
- A page cannot set headers on a socket, so the ticket, which works once, and the proof travel in the address.
- A page over https reaches only https machines. A page over http also reaches http machines, by IP number or
  `localhost` only: a name says nothing about where it leads, and a page cannot look it up.
- A nearer address is not looked for while another one works.
- The machine has to allow other origins on `/api` and `/oauth`; both servers do.
- `web/steps_fleet.mjs` checks this with one of our servers behind a TLS proxy and an official one.
- `web/steps_connect.mjs` links two official ones from the page, removes the second, connects to it again through the
  link with one press, and then loads the page while it is off.
- These two and `web/steps_offer.mjs` need the official server (`OFFICIAL_T3`). On 2026-12-25 none could be started, and
  they ran with ours in its place. For that a door before ours had to allow a page from elsewhere to ask for link
  codes, which ours refuses, and `steps_connect.mjs` needed a `.local` name for the machine, because ours does not
  take an address of this computer for another machine. With the official server they are to be run again.

Not checked: Safari and Firefox (keys in IndexedDB, `navigator.locks`).

## Known limits

- This compiler's unoptimized WebAssembly is refused by browsers, so `web/build` always optimizes.
- After a program error the page stops and has to be loaded again.
