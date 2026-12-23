# Desktop client status

Code: `desktop/src/client`, `desktop/src/model`. The API for the shell is described at the top of
`desktop/src/client/client.blood`. Checked on 2026-12-23 against the official server
0.1.18-nightly.20261222.6627.

## Try it

`desktop/probe` is the client without a window. The home is a required argument.

```sh
blood build t3probe.main -o probe
./probe T3_BINARY TEST_HOME 48861 online add:/some/dir new 'send:Reply with OK' idle archive
```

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

## Tested only with fixtures or by hand-made input

- Approvals and questions, both showing and answering. The payloads follow the original's contracts;
  no live request was raised, because that needs more than a trivial prompt.
- `LoadOlder`: paging and merging. No live thread was long enough to have older entries.
- Items other than user, assistant, reasoning, command and notice: file changes, tools, plans,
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
- Command and tool output the server leaves out of the stream (`getTurnItem`). Those entries say
  "The server holds this output."; workspace preparation shows up this way.
- New threads run in the project root. There is no worktree or branch choice in `model.Action`.
- Snooze, thread groups, goals, forks, queued-message editing, provider sign-in, terminals, files
  and git: not in the model contract yet.
- Subagent threads are hidden from the list, not nested.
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
