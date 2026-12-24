# Desktop client status

Code: `desktop/src/client`, `desktop/src/model`. The API for the shell is described at the top of
`desktop/src/client/client.blood`. Checked on 2026-12-24 against our own server (`out/t3`), and on
2026-12-23 against the official one, 0.1.18-nightly.20261222.6627.

## Try it

`desktop/probe` is the client without a window. The home is a required argument.

```sh
blood build t3probe.main -o probe
./probe T3_BINARY TEST_HOME 48861 online add:/some/dir new 'send:Reply with OK' idle archive
```

## How it fits together

`link.blood` is the connection without I/O: frames, answers and the time go in; frames, requests and news for
the screens come out. `worker.blood` runs it on the desktop with sockets and files, and the browser's page
([web.md](web.md)) with its own. Each `Link` has its own `Data`, so several can live side by side.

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
- `Options.remote`: never tried live.
- Restart limits, slow starts and the exit codes for a refused home (76, 77, 78).

## Missing compared with the original

- Remote servers over TLS or by host name. Only `http://` with an IPv4 address or `localhost` is
  dialed. A remote session is not saved, so its pairing token works once per launch.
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

## Known limits

- Uploads (50 MB at most), `LoadOlder` and pairing run on the worker, so updates pause meanwhile.
- `data()` copies the whole state. The worker publishes at most every 16 ms, but a very long open
  thread is copied each time it changes.
- `Data.error` stays until the next action or `DismissError`; reconnecting does not clear it.
- The shell list is reloaded in full on each reconnect, because this server version gives no
  resume point for it.
