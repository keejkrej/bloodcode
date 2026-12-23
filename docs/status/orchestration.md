# Orchestration: projects, threads and runs (B2)

State on 2026-12-23. "Official" is `t3` 0.1.18-nightly.20261222.6627. Code: `server/src/orch` (one
namespace, `t3.orch`), its place in the server (`server/src/rpc/areas.blood`,
`server/src/http/areas.blood`, `server/src/cli/serve.blood`) and the checks in `server/schema`.

**This server cannot run agents yet.** Orchestration hands turns to `run_providers` in
`rpc/areas.blood`, which fails each one with "This server cannot run agents yet." until the
provider area fills it in. Everything below about running turns was checked with scripted providers.

## Works

| What | How it was checked |
| --- | --- |
| Reads: `subscribeShell`, `subscribeThread`, `getThreadProjection`, `getArchivedShellSnapshot`, `getOlderSettledThreads`, `getTurnItem`, `getThreadTitles`, `searchThreads`; HTTP `/api/orchestration/shell`, `/threads/:id`, `/threads/:id/bounded`, `/api/projects` | 147 recorded official answers on one database: 145 equal. The other two are the order of equally good search matches, and that a stream for a missing thread fails at once. |
| Writes: `dispatchCommand`, `launchThread` (in the project's own checkout), `projects.mutate`, `/api/projects/mutate` | The same 44 commands on an empty database gave 44 equal answers, 44 equal events, and equal receipts, effects and projects. |
| Runs: follow-ups, queue, steering, replacing a turn, stop, approvals, questions, failures, a dead provider, a killed server, deletion while running | Nine scenarios with a scripted provider, through the engine. |
| Official web client | Headless Chrome, with a throwaway build that has a scripted agent: sign in, open the project, send a message from the composer, watch the text arrive, approve a command, stop a turn and send the next message, reload. With the real build: home page, thread list, and transcripts written by the official server. |
| Official CLI | `project add` and `project rename` against our server. |
| Same home, both servers | Projects written by ours survived our restart, the official server then listed them equally, and ours opened that home again afterwards. On another home with 18 threads the official server listed the same threads in the same order. It rewrote two of them, only to mark sessions left over from our run as stopped, as ours does too. |

Commands that work: `message.dispatch`, `run.interrupt`, `runtime-request.respond`, and for threads
`create`, `delete`, `visit`, `archive`, `unarchive`, `settle`, `unsettle`, `snooze`, `unsnooze`,
`auto-settle.set`, `pin`, `unpin`, `pin.reorder`, `active.reorder`, `tag.set`, `mark-unread`,
`metadata.update`, `runtime-mode.set`, `interaction-mode.set`, `model-selection.set`. Any other
command fails with a typed error and writes nothing.

Speed on a copy of a large real database: thread list 116 ms (16 ms trimmed), archived list 13 ms,
search 11 ms, three thread snapshots 65 to 261 ms.

## How it fits together

- One engine thread owns every write. A command's events, projections, receipt and effects are one
  transaction; subscribers hear of it afterwards, in sequence.
- Other calls only read, on their own connection and thread. HTTP uses three workers, outside the
  server's shared lock. `Orchestration.ask` is how they hand a write to the engine and wait for it.
- A snapshot sends what its visible items refer to, the original's rule (`window.blood`).
- Before the server listens, `recovery.blood` settles what a dead process left. It replays nothing.

## For the provider area

- Replace `run_providers` and `provider_statuses` in `rpc/areas.blood`.
- An `item_id` must never repeat for one driver. It becomes part of the stored id, so a repeated one
  moves the old item into the new turn.
- Steering is a `StartTurn` that names the run already active. If that turn ends first, the message
  stays recorded under the ended run.
- Text is stored every 400 ms. The original waits for the end of a paragraph.

## Missing

Threads and runs:

- New worktrees at launch, the `preparing` state, setup scripts, and settle scripts.
- Checkpoints, diffs and rewind. `checkpointId` is always null.
- Generated titles, automatic settling, forks, merge-back, and scheduled or delegated work.
- Resending or continuing work after a restart, and the note about background work it stopped.
- Threads for a provider's own subagents. They appear only as items in the parent.
- Handing the context over when a thread changes provider.
- Goals, output schemas, guest messages, idle compaction, and feedback with an approval.
- Files attached to answers, text copies of attachments, and removing attachments with their thread.
- Commands to release, reorder or send queued messages, and those for groups, issues, pull requests, tool overrides and limits.

Reads:

- `subscribePromptSuggestion`, `getWorktreeThreadIds`, `getThreadFamily`, `getThreadLinkMetadata`, `getNativeChildWork`, `subscribeCommandOutput`, and HTTP `/history`.
- Paging. Every snapshot has the whole thread. `deferWork`, `compactTurnItems` and similar options are ignored, and so are `fields` and `subagentId`.
- Resuming a stream. `eventLogId` cursors always get a new snapshot, and text arrives as whole records, not deltas.
- `If-None-Match` for bounded snapshots, and a size limit on transcripts.
- The full output of a truncated command, and transcripts still in the old v1 tables.
- Search ranks more simply, and messages written here leave the columns `search_text` and `cjk_bigrams` empty.

Projects:

- `repositoryIdentity` is always null. Default settings and scripts of a project are not written to `settings.json`.
- Clone progress, and path checks for containers and WSL.

A large thread's snapshot holds up the engine while a subscription opens, about 260 ms at worst above.

## Not verified

- Real providers through this server. Desktop and mobile apps. Linux. Long runs under load.
- The official server starting on a home where our server left work pending.
- Whether Codex, or any driver other than Claude, stores the same rows: the fixtures are Claude's.

## Running the checks

```sh
. tools/dev-env.sh b2
blood test server
server/schema/driver/check.sh WORK_DIR         # reads, writes and turns, about a minute
node server/schema/oracle/web-client.mjs ORIGIN PAIRING_TOKEN_FILE OUT_DIR "type=Hello" key=Enter wait=3000
```

Record new fixtures with `scenario.mjs` and `capture.mjs` against an official server on a fresh
home, then `sanitize.py`.
