# Desktop client status

Code: `desktop/src/client`, `desktop/src/model`. The API for the shell is described at the top of
`desktop/src/client/client.blood`. Checked on 2026-12-24 against our own server (`out/t3`), and on
2026-12-23 against the official one, 0.1.18-nightly.20261222.6627.

## Try it

`desktop/probe` is the client without a window. The home is a required argument.

```sh
blood build t3probe.main -o probe
./probe T3_BINARY TEST_HOME 48861 online add:/some/dir new 'send:Reply with OK' idle archive

# Several machines, on loopback and fresh homes, no model. Each about half a minute; they can run side by side.
. tools/dev-env.sh f1
node tools/fleet-check.mjs PROBE OUR_T3 OFFICIAL_T3 48860 add                    # or tls, keychain, away, connect, streams, links, renew, resume
clang -fobjc-arc -Wall -Wextra -framework Foundation desktop/src/client/secrets_check.m -o check && ./check   # no Keychain involved
node desktop/src/shell/fleet_check.mjs APP OUR_T3 OFFICIAL_T3 48866 out/fleet    # the real window; with `connect` at the end, the way through a link
STEPS=$PWD/web/steps_fleet.mjs OFFICIAL_T3=OFFICIAL_T3 web/check.sh OUR_T3 48872 out/web-fleet out/client
```

## How it fits together

`link.blood` is the connection without I/O: frames, answers and the time go in; frames, requests and news for
the screens come out. `worker.blood` runs it on the desktop with sockets and files, and the browser's page
([web.md](web.md)) with its own. Each `Link` has its own `Data`, so several can live side by side.

## Several machines

- Each machine has a `Link`, a store and, on the desktop, a thread of its own (`keeper.blood`), so a slow or dead
  one holds up nobody. `machines.blood` does the same without I/O for the browser. This computer's server comes first.
- A machine's key is the environment id its server gives. Every id the screens get is `KEY/ID` (`scope.blood`).
  On the way back the key is taken off, only for the machine it names. An action whose ids name two machines or
  one that is gone is refused. One test goes through every action there is, for equal ids on several machines.
- `fleet.blood` merges the states into one `Data` and says where an action goes. One thread is open over all
  machines. Settings belong to `Data.settings_of`, which the settings page names.
- The list is in `userdata/native-client-machines.json` in the app's home, with no secret in it. Sessions are in the
  login Keychain on macOS, elsewhere in files only the user can read, as in every check. `credential.blood` has the two kinds:
  the official server and ours tie the session to a key made here (DPoP) and we renew it before it ends; a build of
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
| A link between two official machines made, seen and removed; our own server says it cannot | Client alone |
| 20,000 threads on four machines, release build: merging 0.9 ms, a frame 3.4 ms, news 2.4 ms, a filter 0.5 ms, a palette search 8.5 ms | `speed_tests.blood`, `fleet.blood` |

`model.blood` gained `Machine`, `Route`, `Peer`, `MachineJob` and the actions about machines; `machine` on
`AddProject` and `PatchSettings`; `Data.machines`, `at`, `settings_of`, `settings_models` and `job`.

## Works, seen live through the client

| What | Seen |
| --- | --- |
| Start a server on a fresh home and pair | Online in 0.6 to 1.2 s; session file is mode 0600 |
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
`threadStop`, which our server does not have, a run is stopped with `run.interrupt`.

## Tested only with fixtures or by hand-made input

- Questions, both showing and answering. The payloads follow the original's contracts.
- `LoadOlder`: paging and merging. No live thread was long enough to have older entries.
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

## The Keychain

On macOS the sessions with other machines are one generic password in the login Keychain: "T3 Code machine sessions",
one per T3 home. One and not one per machine, because macOS asks for each item. It is read once per start. A machine's
session never goes to a file instead: when the Keychain says no, the user is told.

What macOS does: an item belongs to the app that made it, known by its code signature. Ours is signed ad hoc, which
means by the hash of the program itself (`codesign -d -r-` shows `cdhash`), so **every new build is another app to the
Keychain and the user is asked again**. The official app has a Developer ID signature, the same for all versions, and
is not asked again; it keeps one key in the Keychain and its list in a file encrypted with it. A paid Developer ID
certificate would solve it for ours too. The newer Keychain without questions needs an entitlement that an ad hoc
signature cannot have.

| What happens | What the app does |
| --- | --- |
| The user presses Deny, or closes the question | The machines are offline with the reason. Nobody is asked again until "Reconnect", which asks once and then connects all of them |
| The Keychain is locked or answers with an error | The same, with that reason. No session is lost and no new code is needed |
| A new session cannot be saved | The machine works until the app quits, and the app says so |
| A renewed session cannot be saved | It goes on, and says once that a restart may need a new code |
| A session cannot be deleted with its machine | The machine is removed; the app says to revoke the session there |
| The item holds nonsense | It counts as empty: the machines want new codes |

Checked: `secrets.m` itself against a pretended Keychain (`secrets_check.m`, linked without Apple's Security framework),
and all of the above from there up in the client, with a stand-in (`fleet-check.mjs … keychain`). **The real Keychain has
never been used**: a Keychain file of our own would be added to the user's search list, which the checks may not touch.

### The first try, by the user

1. Open the app, Settings > Environments, "Add environment", and add one machine. No question should appear: a new item
   belongs to the app that makes it. The machine is online.
2. In Keychain Access, under "login", there is one item "T3 Code machine sessions". Leave it.
3. Quit and open the app again. Still no question, and the machine comes online without a code.
4. Install a newer build and open it. macOS asks whether it may use "T3 Code machine sessions", with the login
   password. Press **Deny** first: the machine must be offline and name the reason, and no second question may come.
5. Press "Reconnect" at the machine. The question comes once more. Enter the password and press **Always Allow**, not
   "Allow": that is only for one time, and saving a renewed session would ask again. All machines come online.
6. Quit and open the same build: no question. If any step differs, note the text in Environments; an error number in it
   is Apple's, and `security error NUMBER` explains it.

While a question is open, only what needs the sessions waits; quitting should wait for the answer too (read in the code, not
tried).

## Encryption older than TLS 1.3

Only TLS 1.3 is spoken. A server with less is now named as such in "Add environment" and at the address, instead of
"No encrypted connection": when it says so, when it goes on with TLS 1.2 unasked, when it finds nothing it knows in the
offer ("may be too old"), and when the port has no encryption at all. No code is sent to any of them. Who that concerns:

- Cloudflare, and so T3 Connect's tunnels: TLS 1.3 exists on all plans, and a zone's owner can turn it off. Whether the
  one of T3 Connect has it on was not tried, because no check contacts production.
- Tailscale's https and Caddy are written in Go, which offers TLS 1.3 unless told otherwise.
- nginx has it on by default since 1.23.4, before that only if `ssl_protocols` names it, and needs OpenSSL 1.1.1.
- Windows' own (IIS) from Windows 11 and Server 2022; Windows 10 and Server 2019 cannot.
- Companies' inspecting proxies and old routers are the likely rest.

## Getting in through a link

A machine that is linked to another one with Full access can get this app a code from there. Environments lists every
machine it only knows from such links, with "Connect"; it does nothing until that is pressed, for that one machine.
`Action.ConnectMachine` has the linked machine's server ask (`peerLinks.pairClient`), which gives a code for three minutes
and the addresses it knows. The app takes the first address at which that very machine answers, and only then sends the
code. The session is the app's own from then on. "Sign in again" uses the same way when there is one. Without Full access,
with a server too old, a link that has ended or a machine that does not answer, it says which, and offers a code instead.

Links end 30 days after their last use: each use by an agent moves the end, looking at the list does not
(`renewPeerLinkSession` in the original). Environments says so five days before, and offers "Link again…". A session made
through a link does not end with it.

| Checked (`fleet-check.mjs … connect`, official 6627 to official 6627) | |
| --- | --- |
| Full access: one press, online; the far machine lists it as "… via One" | Yes, also in the real window and in the browser |
| A link below Full access | Refused with the reason, nothing sent |
| The link removed, or revoked on the far side after it was listed | "did not let One in" |
| The app restarted after the link was removed | Its session goes on |
| Another machine at the address; the machine off | Refused, no code sent |

Not checked: links that start from or lead to our own server, which has none yet. The same script takes
`ours-official`, `official-ours` or `ours-ours` for that.

## Missing compared with the original

- Machines: the account's list of T3 Connect (a machine's T3 Connect address works with a code, see
  [connect.md](connect.md) for the server's side), SSH, finding machines by itself, load balancing, and sharing pull
  requests between them. Our own server has no links between machines.
- The messages of a machine that is away: only its list is kept.
- Moving a thread from one machine to another.
- Reusing the original app's sign-in. It keeps its token only in memory and its bootstrap secret is
  new on each launch, so there is nothing to reuse. We store our own in
  `userdata/native-client-session`.
- Thread groups, goals, provider sign-in and a file browser: not in the model contract yet.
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
- Real networks, Tailscale, T3 Connect's tunnels, name lookups that hang, sleep. IPv6 only on loopback.

## Known limits

- Uploads (50 MB at most), `LoadOlder` and pairing run on the worker, so updates pause meanwhile.
- `data()` copies the whole state. The worker publishes at most every 16 ms, but a very long open
  thread is copied each time it changes.
- `Data.error` stays until the next action or `DismissError`; reconnecting does not clear it.
