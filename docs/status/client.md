# Desktop client status

The desktop shell uses the API in `desktop/src/client/client.blood` and the types in
`desktop/src/model`. The checks below use isolated homes for Bloodcode and the official
T3 server (0.1.18-nightly.20261222.6627).

## Try it

`desktop/probe` is the client without a window. Use an isolated test home and
stand-in providers. On Apple silicon, stage OpenSSL using `tools/platforms/openssl.sh mac`
before the first build.

```sh
. tools/dev-env.sh f1
blood build t3probe.main -o probe
./probe BLOODCODE TEST_HOME 48861 online

# Several machines, on loopback and fresh homes, no model. Each about half a minute; they can run side by side.
. tools/dev-env.sh f1
node tools/fleet-check.mjs PROBE OUR_T3 OFFICIAL_T3 48860 add                    # or tls, home, keychain, providers, accounts, away, connect, streams, links, renew, resume, moved, account
node tools/fleet-check.mjs PROBE OUR_T3 OFFICIAL_T3 48860 links ours-ours       # also connect and moved between two Bloodcode servers
node tools/desktop-relay.mjs PROBE BLOODCODE RELAY                              # optionally append a synthetic long-thread fixture
clang -fobjc-arc -Wall -Wextra -framework Foundation desktop/src/client/secrets_check.m -o check && ./check   # no Keychain involved
node desktop/src/shell/fleet_check.mjs APP OUR_T3 OFFICIAL_T3 48866 out/fleet    # the real window; with `connect` at the end, the way through a link
STEPS=$PWD/web/steps_fleet.mjs OFFICIAL_T3=OFFICIAL_T3 web/check.sh OUR_T3 48872 out/web-fleet out/client
```

## How it fits together

`link.blood` is the connection without I/O: frames, answers and the time go in; frames, requests and news for
the screens come out. `worker.blood` runs it on the desktop with sockets and files, and the browser's page
([web.md](web.md)) with its own. Each `Link` has its own `Data`, so several can live side by side.

## Signing in

The desktop accepts an HTTPS relay origin from the bundle or the sign-in dialog. It opens
`/-relay/app/authorize` in the system browser and listens for one callback at
`http://127.0.0.1:PORT/back`. The state, PKCE verifier and device proof belong to this
attempt. The desktop ignores callbacks with repeated parameters or both a code and an
error, leaving the original sign-in pending. The browser handles Railway sign-in.
The desktop exchanges the resulting code for a DPoP session at `/-relay/app/token`.

The desktop follows `/-relay/app/machines` and asks `/-relay/app/machines/ID/connect` for
each new online machine. The machine must answer on its own subdomain of this relay,
match the listed environment id and bind its session to the login's device key. The user
sees the registered machine name and never needs to type a pairing code. Removing a
machine hides it here until the user asks for it again.

On each account connection the first subscription asks only for server configuration.
The authenticated snapshot must name the expected environment before the client can
subscribe to threads and terminals or send pending work. A conflicting or missing ID
closes the connection. Queued HTTP work belongs to that connection and cannot start
after a reconnect, even when the new connection uses the same credentials.
A dashboard rename updates the machine even while it is online.

The keeper processes sign-outs before it saves credentials. It rejects replies from
cancelled attempts, older sign-ins and outdated machine lists. The public thumbprint in
`userdata/native-client-account.json` must match the key in the stored credential and
the relay address must match as well. A restart can reconnect existing machines while
the relay's list is unavailable. Local sign-out and remote revocation remove the account
and its machines. This computer and separately paired machines remain.

An expired manual pairing with a machine in the account can be recovered automatically.
The relay must grant a fresh session before its address replaces the manual routes.
An active or temporarily unreachable manual session keeps its original routes. On sign-out
the app renews the device's access token before asking the relay to revoke the device.
Quitting gives the sign-out request up to six seconds to finish. If the relay is unreachable,
the app still removes local access and advises signing the device out in the dashboard.

`tools/desktop-relay.mjs` runs the desktop probe, four real Bloodcode servers and a
relay with a local signed Railway identity fixture and a loopback TLS proxy. It checks
one browser login, encrypted routes, restart, dashboard revocation, sign-out during a
delayed credential write and a signed-out restart. An expired test token followed by
sign-out and immediate quit must remove the device and revoke all four server sessions.
The relay's legacy test-link mode is disabled. The check also verifies that attaching to a
local CLI server twice only creates one device session.
All four test servers have the same local name. The check verifies their distinct
dashboard names and renames one while the desktop stays connected.
Only the probe has a special loopback DNS provider, enabled alongside the test CA.
The Keychain in this check is a temporary stand-in.

## Several machines

- Each machine has a `Link`, a store and, on the desktop, a thread of its own (`keeper.blood`), so a slow or dead
  one holds up nobody. `machines.blood` does the same without I/O for the browser. The desktop puts this computer
  first. An ordinary server page keeps its own server first. **Open all** on the relay dashboard has no local server.
- A machine's key is the environment id its server gives. Every id the screens get is `KEY/ID` (`scope.blood`).
  On the way back the key is taken off, only for the machine it names. An action whose ids name two machines or
  one that is gone is refused. One test goes through every action there is, for equal ids on several machines.
- `fleet.blood` merges the states into one `Data` and says where an action goes. One thread is open over all
  machines. Settings belong to `Data.settings_of`, which the settings page names.
- The list is in `userdata/native-client-machines.json` in the app's home, with no secret in it. Sessions are in the
  login Keychain on macOS and in private files on other desktop platforms. `credential.blood` has the two kinds of session.
  The official server and ours tie the session to a key made here (DPoP) and we renew it before it ends. A build of
  ours from before 24 December 2026 gives a plain one for 30 days, and then asks for a new code.
- `https` and `wss` check the certificate and the name against the system's roots. Plain `http` goes only to this
  computer, private networks and Tailscale's range, and is shown as not encrypted. A session made over an
  encrypted connection never goes out over a plain one.
- A machine may have several addresses. They are tried nearest first, each has to answer with the same environment
  id before the session is sent, and a nearer one is taken again once it answers.
- Agents get the browser panel, and the page of a local server is offered, only for this computer's own machine.

| What | Seen |
| --- | --- |
| Add ours over TLS with a code, the official one by link; two addresses, one of them IPv6; rename, icon, remove; back after a restart without a code | Client alone; adding and removing also in the real window and the browser |
| Refused with a reason: a certificate nobody trusts, plain http on the internet, a wrong code, another machine's address, an unencrypted way to a machine added over TLS | Client alone; the wrong code and the name without TLS in the browser |
| A session that was ended elsewhere: "Sign in again", and a new code brings it back | Client alone, browser |
| A session with the official server is renewed with the same key | Client alone |
| One machine killed while a thread counts on another: the count never waits, only that machine is offline, its threads stay in the list, it returns by itself | Client alone, real window, browser |
| A cut connection, idle or in the middle of a turn, and a server that restarts: the list and the open thread go on without a snapshot, on ours, on 6627 (which names no log) and on 6701 | Client alone, read off the wire |
| The same message to three machines runs in the right folder on each | Client alone, real window, browser |
| Create a peer link with an explicit loopback address and a dedicated link code, see it in the client and remove it. A discovered loopback address is refused. | Bloodcode servers and the desktop probe, `links ours-ours` |
| 20,000 threads on four machines, release build: merging 0.9 ms, a frame 3.4 ms, news 2.4 ms, a filter 0.5 ms, a palette search 8.5 ms | `speed_tests.blood`, `fleet.blood` |

`model.blood` gained `Machine`, `Route`, `Peer`, `MachineJob` and the actions about machines; `machine` on
`AddProject` and `PatchSettings`; `Data.machines`, `at`, `settings_of`, `settings_models` and `job`.

### Open all in the browser

The dashboard opens the account's machines together. A registered machine appears in
`Data.expected` before its first connection. Once connected it has a slot in
`Data.machines` and keeps its thread list when it goes offline. The map and project
picker use the machine's ID to avoid duplicate rows as it joins.

A machine waiting for approval offers **Check again**. If the roster adds a new origin
outside the current page's allowed addresses, the page asks the user to reload the
dashboard. It stays open so an unsent draft remains available.

The dashboard link takes the user back to machine management. Settings → Environments
offers sign-out for the browser session. Pairing codes, alternate addresses and links
between machines stay out of this view. An ordinary server page keeps its pairing controls.

## Long threads over a slow connection

Use the synthetic fixture generator in a fresh temporary directory. `copyLongHome` checks
the fixture, exports only conversation data into a new database and supplies a fresh
repository and stand-in provider. It does not import provider executables, settings,
sessions, workflows or tasks that could run. The probe receives the pairing credential
through a pipe. These commands use the default 100 ms round trip and 10 Mbit/s.

```sh
. tools/dev-env.sh f1
node tools/long-thread.mjs BLOODCODE 48871 FOLDER 500 17000 60
node tools/long-check.mjs PROBE BLOODCODE BLOODCODE 48872 FOLDER open
node tools/long-check.mjs PROBE BLOODCODE BLOODCODE 48872 FOLDER work
node tools/long-check.mjs PROBE BLOODCODE BLOODCODE 48872 FOLDER files
node tools/desktop-relay.mjs PROBE BLOODCODE RELAY FOLDER
```

`open` measures the first window and follows the older-page cursors to the start.
`work` steers and interrupts the stand-in, answers an approval and question and sends
another message after loading history. `files` exercises downloads during a conversation.
The last command checks a download through the signed-in desktop and local TLS relay.
Both download checks compare a 60 MiB synthetic file by SHA-256 before and after transfer.
The separate `burst` check expects a generated run of 60 large synthetic replies named
`burst-01` through `burst-60`. It compares the final reply and each history entry against
the original text by length and digest. The client opts into pruning off-screen message
bodies for the first window while retaining the history cursor.

On one 500-turn fixture with 60 completed delegated tasks the desktop probe opened
289 entries in 554 ms, transferring 1,252 KiB. It read all 17,778 entries in 19 more
pages in 22.9 seconds. Results vary with the contents and host load.

## Works, seen live through the client

| What | Seen |
| --- | --- |
| Start a server on a fresh home and pair | Online in 0.6 to 1.2 s. The file-based test vault uses mode 0600. |
| Attach to a server already running on the home | Online in under 0.3 s; closing the client left that server running |
| Two clients starting at once on one fresh home | One server; both online |
| Saved session unreadable | Pairs again by itself, both as owner and attached |
| Our server killed (`kill -9`) | Restarted, online again after about 1.3 s, open thread and list current |
| Someone else's server killed | The client started its own on the same home, online after about 1 s |
| The client killed (`kill -9`) | Its server exited too; nothing was left behind |
| Close | Server stopped, about 1 s |
| Missing `t3` program | `Offline` with the reason |
| Add project, new thread, choose model, send, answer arrives | Yes, on `claude-haiku-4-5` |
| Send with an image | Uploaded and accepted; the answer came |
| Rename, pin, archive, unarchive, settle, delete, runtime mode, interaction mode | Yes; rename, pin and unarchive also seen again after a restart |
| Interrupt | "Stopped by user", thread idle |
| Settings patch | Saved by the server; an invalid one shows the server's reason |
| Failures | Bad JSON, a folder that does not exist, an action while offline: all in `Data.error` |
| Idle cost | About 0 % CPU while connected |

## Added for the app, seen live in its window

| What | Calls | Seen |
| --- | --- | --- |
| Terminals (`terminals.blood`) | `terminal.open`, `attach`, `write`, `resize`, `clear`, `close`, `subscribeTerminalMetadata` | Input in order, resize reaches the shell, output intact and not doubled after a reconnect, no shell left |
| Left-out output (`details.blood`) | `orchestration.subscribeCommandOutput` while it runs, `orchestration.getTurnItem` for the rest | Live command output and the full text afterwards; diffs only in tests |
| Queue (`queue.blood`) | Queue, steer, edit, remove, reorder | All of them, and the next message starting by itself |
| Commands and skills (`menus.blood`) | `server.refreshProviders` for the thread's folder; asked again after 5 minutes | 80 commands and skills, 15 of them skills |
| Files (`menus.blood`) | `projects.searchEntries`, one at a time, in the worktree or else the project | The file is found, best match first |
| Worktree launches (`place.blood`) | `vcs.listRefs`, `orchestration.launchThread`, `subscribeWorktreeSetup`, `worktreeSetup.cancel`, `prepared-run.retry` | Launch, stages, stop, failure, retry |
| Rewind (`rewind.blood`) | `checkpoint.rollback` with and without `restoreFiles` | Both, and a refusal |
| Changes (`past.blood`) | `orchestration.getTurnDiff`, `orchestration.getFullThreadDiff` | One turn and the whole thread |
| Title, snooze, unread (`actions.blood`) | `orchestration.dispatchCommand` | All of them |
| Pictures (`pictures.blood`) | `assets.createUrl`, then copied to a temp folder | A sent picture comes back |
| Approvals | | Approve; decline only through the checks' guard |

`model.blood` gained for this:

- Terminals: `Terminal`, `TerminalView`, `TerminalEvent`, `TerminalNews`, `Data.terminals`,
  `Data.terminals_from`, `Thread.worktree`; actions `WatchTerminals`, `WriteTerminal`, `ClearTerminal`,
  `CloseTerminal`.
- Output: `Entry.detail`, `Detail`; action `ShowDetail`.
- Queue: `Queued`, `Turn`, `SendMode`, `Data.queue`, `Data.turn`, `Send.mode`; actions `SendQueued`,
  `EditQueued`, `RemoveQueued`, `MoveQueued`.
- Menus: `Offer`, `Found`, `FoundFile`, `Data.offers`, `Data.offering`, `Data.found`; actions
  `ListOffers`, `FindFiles`.
- Launches: `Place`, `Thread.place`, `Branch`, `Branches`, `Stage`, `Phase`, `Setup`, `Data.branches`,
  `Data.setup`; actions `SetPlace`, `ListBranches`, `StopSetup`, `RetrySetup`.
- Rewind: `RewindPoint`, `Rewound`, `Data.rewinds`, `Data.rewound`; action `Rewind`.
- Changes: `ChangedFile`, `TurnChanges`, `TurnDiff`, `Data.turns`, `Data.last_turn`, `Data.diff`; action `ShowDiff`.
- Thread's menu: `Thread.snoozed_until_ms`, `can_snooze`, `has_result`, `renaming`, `FOREVER_MS`; actions
  `Retitle`, `Snooze`, `MarkUnread`.
- Pictures: `Body.User.pictures`, `Picture`, `Data.pictures`; action `FetchPicture`.
- Drafts: `Thread.unsent`; action `ResumeThread`. `NewThread` opens the project's unsent thread again,
  as the original does, instead of replacing it.

New threads take their permissions from `defaultRuntimeMode`, or from the project's own override. When
that cannot be read they are supervised. Until 2026-12-24 they always had full access.

Two capabilities of the server are read. Without `commandOutputStreaming` there is no live output. Without
`threadStop` a run is stopped with `run.interrupt`.

## Tested only with fixtures or by hand-made input

- Questions, both showing and answering. The payloads follow the original's contracts.
- Items other than user, assistant, reasoning, command and notice: file changes and their diffs, tools, plans,
  errors and the rest follow the contracts.
- Sending while offline: messages wait and go out on reconnect.
- Restart limits, slow starts and the exit codes for a refused home (76, 77, 78).

## A machine that is away

The list of each other machine is kept in `userdata/native-client-lists/ID` in the app's home, mode 0600: its
projects, threads and archived threads, in the server's own words. It is written when the list first arrives, at most
every 30 seconds while it changes, and when the connection ends; it goes with the machine. When the app starts, the
threads are there at once, marked as old ("Threads as of 3h ago"), and nothing that would change them can be pressed.
The machine's first answer replaces all of it. 20,000 threads take 5.7 MB, 7.5 ms to write and 17 ms to read.

No message text is kept. The official app does keep it (each opened thread in full, up to 4 MB, and more), so
offline it can show a thread that ours only lists.

The browser's page keeps the same list ([web.md](web.md)). `machines.blood` decides when: it asks its host to keep one
(`KeepThreads`) and to hand it back at the start (`Recall`). Because a page is closed without a word, the time in it is
also renewed every 10 minutes. Not done: the phone keeps no list.

When a connection breaks while a thread is open, nothing in it looks as if it worked: Approve, Decline, the other
answers, the options of a question and Stop turn grey ("Not connected"), as the original does with its send button. The
keys for them, and Return in the composer, say "Not connected: message not sent"; the text stays where it is. Seen in the
browser for sending; the buttons in tests and in the picture `fleet-offline`.

## The client on Windows

`model/ground.blood` says what differs by system, and tests pass the system in. The client's wake is a loopback socket pair
there (`client/wake.blood`), and `shell/wake_win.c` tells the window's loop when it is readable, because the toolkit cannot
watch a socket on Windows. The app holds the server's bootstrap pipe open and closes it to end the server; see
`docs/WINDOWS.md`. `--client-test` goes the whole way once with a stand-in for Claude, on any system. It sends nothing
unless the only provider the server found is that stand-in.

Neither the app nor the server can open a file or folder in an editor, on any system.

## The Keychain

The macOS desktop keeps the relay and machine credentials in one generic password
called “Bloodcode machine sessions” in the user's login Keychain. Each Bloodcode home
has a separate item. Its entries hold tokens and software P-256 private keys. The bridge
loads the item into process memory and updates it only after a successful Keychain write.
It does not provide non-exportable hardware keys.

The macOS desktop keeps the bootstrap credential for its bundled server in memory.
When attaching to an independently running CLI server, it keeps a separate local
session in the same Keychain item. Other desktop platforms and the file-based test
vault keep their local session in `userdata/native-client-session`.

Each saved route belongs to a specific proof key or bearer fingerprint. The desktop
drops earlier unbound routes on restart and requires a fresh pairing for those
manually added machines. A failed replacement cannot combine a previous Keychain
item with newly saved routes. Before replacing a manual session the keeper atomically
clears the old credential binding on disk. A blocked Keychain write leaves the job pending.
Cancellation during the write restores the previous approved pairing when possible.
If the keeper cannot read the previous session safely, it stops before changing the binding.

Ad-hoc signatures can cause macOS to prompt for access again after an update. A denial
or a locked Keychain stops automatic retries. The user can retry with Reconnect or sign
in again. If a new session cannot be saved, it works in memory until the app quits and
the app displays a warning. A deletion failure also gives a warning and explains how
to revoke access. A damaged item is left intact.

`secrets_check.m` uses a dictionary in place of Apple's Security framework. It checks
storage across restarts, isolation across homes, denial, locking, failed writes,
malformed data and removal. `fleet-check.mjs … keychain` exercises the desktop client
against a stand-in. These checks do not touch the user's Keychain. Real macOS prompts
and updates across ad-hoc builds remain untested.

## Encryption older than TLS 1.3

The native client requires TLS 1.3. When the peer explicitly rejects that version, the client tells the user to check
the server's TLS settings. Ambiguous handshake failures and plain HTTP ports get a general encryption error asking the
user to check the address and port. The `tls` fleet check verifies that no application data reaches these endpoints and
that the same one-use code still works at a correctly configured server.

- Cloudflare, and so T3 Connect's tunnels: TLS 1.3 exists on all plans, and a zone's owner can turn it off. Whether the
  one of T3 Connect has it on was not tried, because no check contacts production.
- Tailscale's https and Caddy are written in Go, which offers TLS 1.3 unless told otherwise.
- nginx has it on by default since 1.23.4, before that only if `ssl_protocols` names it, and needs OpenSSL 1.1.1.
- Windows' own (IIS) from Windows 11 and Server 2022; Windows 10 and Server 2019 cannot.
- Companies' inspecting proxies and old routers are the likely rest.

## Adding a machine by hand

Settings > Environments > "Add environment", once for each machine, or once for the Mac mini and then "Connect" at the
others, which appear in the list by themselves.

- **From the official app or the phone:** Settings > Sharing & access, choose the machine, "New pairing link", route
  "T3 Connect". The link has the address and the code in it: paste it whole. It lasts 5 minutes and works once.
- **At the machine:** `t3 auth pairing create --ttl 7d --label "MacBook" --json` prints a code as "credential", and
  `t3 mcp url --json` the T3 Connect address, to be entered without "/mcp". A code works once. Without `--ttl` it lasts
  5 minutes; there is no upper limit. It gives the rights a client of T3 Connect gets, everything but changing T3 Connect.
- The session is tied to a key made in the app, lasts an hour and is renewed by itself. It ends 30 days after the last
  renewal, or when it is revoked there.
- "Connect" needs a link with Full access that was used in the last 30 days. The official 6627 and 6701 can do it at
  both ends.

## When an address, a network or a machine changes

- **The T3 Connect address of a machine stays.** Its name is made from the account and the machine's id, so it is the same
  after a restart, and after unlinking and linking again. Only another account or a new `userdata/environment-id` changes
  it (read in the original's source; seen with the stand-in relay, [connect.md](connect.md)).
- While a machine is off the tunnel answers for it (530, "error code: 1033", or a page of its own with 403). That means
  "offline, try again" here, never that the session ended.
- A lost connection is tried again at once, then with growing pauses of up to 30 s, and at once when the user turns to
  the window or presses "Reconnect". Until 2026-12-24 the pause grew to 5 minutes, as in the original, but nothing cut
  it short as there.
- After a sleep every connection has 4 s to show that it still works. After a change of network without a sleep the
  dead one is noticed within 20 s.
- A machine's public environment id alone cannot authorize a new address. The client
  retries approved addresses and accepts new routes from the user or the authenticated
  relay for its own machines. Links reported by other machines cannot redirect a saved session.
- After a Keychain or network wait, the desktop rechecks the approved address and the
  current session before sending credentials. Queued HTTP requests also require a live
  connection to the same machine at the same address.

## Files and links of another machine

- `t3-thread://…` links and copied links of the official app open the thread, on whichever machine it is.
- "Save a copy…" on a file of another machine copies it here in the background, of any size, and says how far it is.
  Pictures open in the user's app for them.
- Pictures, uploads, older entries and downloads each run on a thread of their own, at most four per machine at once,
  so the conversation goes on meanwhile.

## Getting in through a link

A machine that is linked to another one with Full access can get this app a code from there. Environments lists every
machine it only knows from such links, with "Add environment"; it does nothing until that is pressed, for that one machine.
`Action.ConnectMachine` has the linked machine's server ask (`peerLinks.pairClient`), which gives a code for three minutes
and the addresses it knows. The app takes the first address at which that very machine answers, and only then sends the
code. The session is the app's own from then on. "Sign in again" uses the same way when there is one. Without Full access,
with a server too old, a link that has ended or a machine that does not answer, it says which, and offers a code instead.

Links end 30 days after their last use: each use by an agent moves the end, looking at the list does not
(`renewPeerLinkSession` in the original). Environments says so five days before, and offers "Link again…". A session made
through a link does not end with it.

The desktop reports a successful unlink only when both machines confirm it.
If the other machine is offline or the reply omits confirmation, the app warns
that the session may still need to be revoked on the other machine.

| Checked (`fleet-check.mjs … connect`, official 6627 to official 6627) | |
| --- | --- |
| Full access: one press, online; the far machine lists it as "… via One" | Yes, also in the real window and in the browser |
| A link below Full access | Refused with the reason, nothing sent |
| The link removed, or revoked on the far side after it was listed | "did not let One in" |
| The app restarted after the link was removed | Its session goes on |
| Another machine at the address; the machine off | Refused, no code sent |

Links that start from or lead to our own server are checked with `ours-official`, `official-ours` or `ours-ours`; they
need the server's part (B4), which is not in this branch.

## Provider accounts

`Data.accounts` and `Action.Account` carry what Settings → Providers shows and changes, always for the machine
in `Data.settings_of`. `model/accounts.blood` reads the instances out of the settings; `Data.face(id, instance)` names
an instance wherever a model or provider shows, with its two letters when its driver has several. `Data.models` has
the models of every enabled account in the order the user gave them, `hidden` and `starred` included.

## Missing compared with the original

- Importing a T3 Connect account, SSH discovery, load balancing and sharing pull requests
  between machines. The Bloodcode relay has its own machine list.
- The messages of a machine that is away: only its list is kept.
- Moving a thread from one machine to another.
- Reusing the original app's sign-in. Each desktop has its own home and bootstrap secret.
- Thread groups, `/goal` as more than a message, and a file browser. A server's groups are kept
  as they are.
- WebSocket and HTTP compression: opening a long thread takes about five times the bytes of the official client.
- What is missing for pull requests and scheduled tasks is in [pull-requests.md](pull-requests.md) and
  [scheduled-tasks.md](scheduled-tasks.md).
- Terminals: an attach that failed is tried again only on reconnect, and very long pastes go in one write.
- With several provider sessions in a thread, the last one alive is taken as the current one.
- What is missing for forks, side chats and agents is in [forks-and-agents.md](forks-and-agents.md).
- Visits are marked for whichever thread is open, even when the window is in the background.
- A message that fails to send stays as an entry with a "Not sent" notice. It does not return to
  the composer and there is no retry action.
- WSL, Tailscale and telemetry fields of the desktop bootstrap are not sent.

## Not checked for several machines

- The real Keychain, see above.
- Real networks, Tailscale, the real T3 Connect, name lookups that hang, a real sleep. IPv6 only on loopback.

## Known limits

- Uploads hold the file in memory, 50 MB at most.
- `data()` copies the whole state. The worker publishes at most every 16 ms, but a very long open
  thread is copied each time it changes.
- `Data.error` stays until the next action or `DismissError`; reconnecting does not clear it.
