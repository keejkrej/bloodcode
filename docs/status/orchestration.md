# Orchestration: projects, threads and runs (B2)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261223.6701 (migration 181). Code: `server/src/orch` (one
namespace, `t3.orch`), its place in the server (`server/src/rpc/areas.blood`,
`server/src/http/areas.blood`, `server/src/cli/serve.blood`) and the checks in `server/schema`.

Real Claude and Codex turns run through this server. The providers themselves are described in
`providers.md`.

## Works

| What | How it was checked |
| --- | --- |
| Reads: `subscribeShell`, `subscribeThread`, `getThreadProjection`, `getArchivedShellSnapshot`, `getOlderSettledThreads`, `getTurnItem`, `getThreadTitles`, `searchThreads`; HTTP `/api/orchestration/shell`, `/threads/:id`, `/threads/:id/bounded`, `/api/projects` | 147 recorded official answers on one database: 145 equal. The other two are the order of equally good search matches, and that a stream for a missing thread fails at once. |
| Pages of long threads with `acceptBoundedSnapshot`, `acceptHistoryGap`, HTTP `/bounded` and `/history` with `throughEntryId`, `throughStart` and `view=conversation` | On 16 synthetic histories, 302 of 305 recorded official answers agree. The three differences involve missing inherited cursor rows, explained below. An earlier check on a copy of a real database followed all 29,461 rows of 327 threads once. |
| Pruned messages for `subscribeThread`, `getThreadProjection` and HTTP `/bounded` | In a run with sixty 320 KiB replies, only the last large reply came with the opening. The next page ended with reply 59. Tests cover live output, queued prompts and multiple sends. |
| Writes: `dispatchCommand`, `launchThread`, `projects.mutate`, `/api/projects/mutate` | The same 44 commands on an empty database gave 44 equal answers, 44 equal events, and equal receipts, effects and projects. |
| Waiting messages: `queued-run.edit`, `.reorder`, `.start`, `.cancel`, `queued-message.promote-to-steer`; `subscribeCommandOutput` | 43 commands and 9 parts of a command's output against the official server's record: 0 differ. F3's `work_check.sh` passed once in the real window. |
| Runs: follow-ups, queue, steering, replacing a turn, stop, approvals, questions (also those answered by a message), failures, a dead provider, a killed server, deletion while running, opening threads while events come | Fourteen scenarios with a scripted provider, through the engine. |
| Checkpoints around each run, `getTurnDiff`, `getFullThreadDiff`, `checkpoint.rollback` | Nine scenarios in Git repositories, compared with the official server's. A refused rewind changes no file. For real, once with Claude and once with Codex: told two words, went back to the first, the agent knew only that one and the files were back. |
| Launches in a new worktree: `preparing`, setup scripts, branch names, stopping and retrying a launch | `launches.mjs` against both servers in the same repository. What differs is listed below. |
| Titles for new threads, and `regenerateTitle` | `titles.mjs` with a stand-in for `codex`: 17 equal prompts, and equal titles, events, effects and receipts, but for one event named below. No real model was asked. |
| Forks, side chats, `thread.merge_back`, another provider in a thread, `getThreadFamily`, `getThreadLinkMetadata`, a message with `freshContext` | `forks.mjs` against both servers with the real Codex 0.180 program and a stand-in model. The model was asked the same: 12, 9 and 11 of its prompts, also after `/compact`; where the history goes to a new session (2 of the first 12) the content is the same but its form differs, see Missing. Families, links and transfers are equal. 2,000 made-up histories came out as the same handoff text. The official web client in headless Chrome showed the same on both. |
| Tasks that run by themselves: all `scheduledTasks.*` calls, time zones and daylight saving, "run now", new thread, same thread or fresh session, queueing or joining a turn, gate commands, runs missed or cut short while the server was off | `schedules.mjs`: 120,000 questions about the next run in 15 time zones, 0 differ. `tasks.mjs` against both servers with a stand-in model: the same runs, prompts, threads, rows and receipts, also after a restart with 16 tasks that were due, late, missed or cut short. Differences are listed below. In the official web client's settings page I made a task from a template, ran it and changed it, on both servers. |
| Threads that settle by themselves: after some days, when a linked pull request is done, delegated threads, and silent scheduled runs | `settles.mjs` ages 19 threads while the server is off: the same 11 settled at the same times. Silent scheduled runs have no check of their own. |
| A project's action for settled threads (`runOnSettle`, `settle_script.blood`): once per worktree, after its last open thread, also after a restart; terminals marked `stopOnSettle` and idle ones close | Tests with real shells |
| Worktrees go by the clean-up rules (`server/src/cleanup`), all off at first. Never one with changes, untracked files, an unfinished merge, a lock, a nested repository, an open terminal or a session. The branch stays, and the thread gets its folder back | Tests with real repositories and a stand-in for `gh`; no real home was cleaned |
| `worktreeSubmodules`, `defaultAutoPull` (fast-forward only, in a clean checkout of the default branch), `sourceControl.cloneRepository`, `projectClone.start/cancel/retry` and `subscribeProjectClones` | The same |
| Thread groups: `thread.group.set`, new threads, forks | `settles.mjs groups`: 14 commands, the resulting threads and events are equal. |
| Older databases: a home from migration 134 on is brought to 181 when the server starts, with a copy beside it and in one transaction. How, and how to go back: `server/schema/release/README.md` | `upgrades.mjs`, with made-up databases from 134, 162 and 180 and from the code of two releases (147 and 178): schema, rows and migration list equal the official ones. Kills at 120 random moments left the old or the new database, and the next start finished. `upgrade-homes.mjs`: six test homes of the official 6627, brought up by both servers and then swapped, gave the same 177 answers. Going back: the real 6627, started on the copy ours keeps after ours had changed a thread, said the same as before (three homes, 57 answers), and no other file had changed. Two servers starting at once: one upgrades, the other refuses. |
| Following a release: `server/schema/release/follow.mjs` shows new migrations, tables, calls and fields, and records a new version | Used for 6627 to 6701. |
| Old history is cleared at the official pace: events older than a day, effects older than a week, what deleted threads left, free pages. With `deleteOldToolCalls` on and more than 1 GiB in use, also the finished tool calls and reasoning of threads left alone for 30 days (2 for delegated ones), and output from before a compaction | `tidy.mjs` runs the original's own code beside ours on made-up homes (nine seeds) and on a copy of a large real database: 0 rows differ, 64,492 deleted. The setting is read again during the work; missing, unreadable or turned off, nothing goes. An upgrade deletes nothing by itself. |
| Going on after a run that was cut: `continuation` with `resumeRunId` | `continues.mjs` against 6701: 0 answers differ. |
| Going on by itself after a restart (`continueThreadsAfterServerUpdate`, on unless turned off, also per project): a turn the restart cut, a thread that waited for background work, a message no provider took up, and delegated tasks with the thread that waits for them. Not: a turn someone stopped, a settled thread, one with an open question. Each cut run once, also when the server is killed again at once; after three crashes in a row it stays interrupted | `restarts.mjs` (ended, killed, killed twice, killed in a loop) and `restart-tasks.mjs` against 6701: 0 differences but the two below. |
| Stop and `run.interrupt`: a person's Stop (`holdQueue`) also ends the tasks below, watches and the wait for a limit; an interrupt ends only the turn | The same scripts, and B4's `work.mjs`. |
| `forceStopThread` | `force-stop.mjs`, with an agent that is suspended: 14 answers, 0 differences. |
| Work that outlives its run: Stop ends it, a restart or a closed session names it in the next prompt | `background.mjs` against 6701, with a restart in between: equal answers, and the model was told the same. |
| News of several checks of one watched pull request joins the message that waits (`approvalBatch`) | A unit test only. |
| Going back and forth: 6627, ours, 6701, ours on one home, each time stopped in the middle of a turn, with queued messages, an open question and a task that came due | `switches.mjs`. At each stop the other server takes over a copy and is told the same: 96 answers and all prompts compared, 0 unexplained differences. The script names the four known ones. |
| A long life: 330 threads, 1.09 GB, ten minutes of turns without a pause (1,931, none failed), and an hour of about four a minute (232, none failed) | `life.mjs`, a stand-in for Codex. Without a pause: 51 to 61 MB once running, 97 at most; the write-ahead log stayed under 7 MB; sending took 8 to 10 ms, opening 26, searching 26 to 40 (medians; the worst opening took 1.7 s, on a busy machine). In the slow hour memory stayed at 33 to 36 MB after the first minutes, open files at 43, and agents nobody needed were closed. |
| Places in the event log (`eventLogId`): a cursor goes on only in the run of the server that gave it, or one that kept the log | Through the engine, across a restart. |
| Official web client | Headless Chrome, with a throwaway build that has a scripted agent: sign in, open the project, send a message, watch the text arrive, approve a command, stop a turn, reload. Not repeated since the first round. |
| Official CLI | `project add` and `project rename` against our server. |
| Same home, both servers | Projects and threads written by one were listed equally by the other, in both directions. |

Commands that work: those above, `message.dispatch`, `run.interrupt`, `runtime-request.respond`, and
for threads `create`, `delete`, `visit`, `archive`, `unarchive`, `settle`, `unsettle`, `snooze`,
`unsnooze`, `auto-settle.set`, `pin`, `unpin`, `pin.reorder`, `active.reorder`, `tag.set`,
`mark-unread`, `group.set`, `fork`, `merge_back`, `auto-settle`, `metadata.update`, `runtime-mode.set`, `interaction-mode.set`, `model-selection.set`.
Any other command fails with a typed error and writes nothing.

Speed: on the copy of a large real database an opening took 7 ms (worst 211 ms) and an older page
6 ms (worst 55 ms). A write takes 0.4 ms, also while a thread of 8,000 items is being opened.

## Reading a busy conversation

- A local opening seeks up to 502 visible item headers. A normal local history page
  reads at most 1,001 headers before its cursor. Named jumps, older cursors without an ordinal
  and inherited history still need the full list of visible headers. An agent selecting ten rows
  by position fetches their bodies only after choosing the rows.
- Stored bodies are read newest first in batches of at most 1 MiB, or one larger item at a time.
  The page limit counts bytes after trimming tool output. One row always fits so the cursor
  advances. The opening aims for 1 MiB of items, an older page 2 MiB and a jump 8 MiB.
  Required records, request cards and messages can take the response over these amounts.
  A whole projection or transcript deliberately reads the full history.
- Clients that render `visibleTurnItems` can set `acceptPrunedOffWindowMessages` on a bounded
  thread subscription or projection request, or use `/bounded?pruneOffWindowMessages=1`.
  Desktop, WASM and Android request this through the shared client. The opening keeps
  referenced messages, live and queued inputs, streaming output and the latest completed
  replies for the newest run, active runs and pending background work. Additional messages
  kept solely for checkpoints share 256 KiB, newest first. Other clients still get all the
  messages of the newest and active runs.
- The pruned opening includes tasks whose cards it shows, tasks still at work and tasks with
  deliveries outstanding. A separate 256 KiB allowance controls previews of their prompts,
  progress and results. Long previews end with a truncation notice. The links, status and
  control fields are kept. Loading older cards also loads their task records, counted against
  that page's byte limit. A whole projection still includes every task in full.
- A reconnect with the right event log replays at most 128 events. SQLite checks the total
  payload and metadata sizes against a 1,000,000-byte limit each before reading the contents.
  An over-limit replay returns a snapshot honoring the client's window settings.

A loopback check on 2026-12-24 used 500 scripted turns, 60 completed delegated tasks and
18,398 items in the lead thread. With message pruning on, five openings took 27.4 ms at the
median. The 19 history requests took 372 ms in total and 17.4 ms at the median. A 16-event
replay took 4 ms and a stale-log reopen 29 ms. Opening during work took 40 ms and included
all four pending user inputs. Each of six subscribers saw the same 2,535 busy-turn events in
order. All 12 sends persisted with their original text and the queued runs finished. The median
send took 16.8 ms for the five short turns and 6.5 ms for the six requests during work.

Server resident memory sampled 27.1 MiB at rest, 68.8 MiB after reading and 89.3 MiB after work.
These samples do not measure peak usage. Timings depend on host load, content and transport.
This check used a scripted local provider. A comparable official-server timing run did not
complete, so the numbers describe only this server.

A separate synthetic check added 48 completed task results and 12 checkpointed replies of
320 KiB each. Before limiting those extras, the pruned opening returned 20.0 MB in 94 ms.
With the limits it returned 1.30 MB in 14 ms, including one task and one reply. The opening
and 12 older pages showed all 60 added items exactly once. The older pages had all 47 older
task results in full. `window_messages_tests.blood` exercises a smaller version of this case.

### Cursor recovery

The item id wins while it is visible. A local cursor also carries the item's ordinal. For a
missing inherited item we search its own section of the fork, using its recorded source position
or the remaining source row. New inherited cursors also carry an optional source ordinal
(`io`) in case both records disappear. It is omitted if it would exceed the 4,096-character
cursor limit. The older fields stay usable on their own. An old inherited cursor whose source
position and item are both gone can only fall back to its original position. If the preceding
history changed as well, that legacy position can skip or repeat rows.

In three comparison cases the test substitutes an unknown id for a real inherited anchor.
The recorded official fallback uses a position relative to a shorter opening and loses 241
older rows per case. We retain the position in the full inherited history. A separate check
removes both the real anchor and the preceding row in a fork of a fork and checks the remaining
ids in order.

### Running the synthetic check

Source `tools/dev-env.sh b2` and use one build job with a private build database. With a local
server binary, two free loopback ports and an unused folder, run

```sh
node tools/long-thread.mjs "$binary" "$port1" "$folder" 500 16000 60
PRUNE=1 node tools/long-measure.mjs "$binary" "$port2" "$folder" 6
```

The generator uses a fresh Git project and scripted provider. The measurement rebuilds a
new home from selected synthetic tables and generated test images. It leaves out settings,
credentials, sessions, grants, schedules, the effect outbox and source scripts. It clears
native provider resume references from the projection and events, and rejects pending or
claimed delegated deliveries even on completed tasks. Only supply folders made by this
generator. `KEEP` names a new file for the same filtered export.
`WHOLE=1` adds a full download after the usual memory samples. The check compares every
displayed id to stored order, tests reconnects, and waits for queued sends before comparing
live events from all subscribers at the same sequence. Subscriptions share a socket.

For a shorter check with sixty 320 KiB replies in a single turn, use
`BURST=1 node tools/long-thread.mjs "$binary" "$port1" "$folder" 3 12 0` with a new folder.
The exported items have stable ids `burst-01` through `burst-60` for the desktop probe.
With `PRUNE=1` this opened in 13.1 ms at the median with a 1,025 KiB response. Ten pages
completed the history. Reconnecting 16 events behind took a new snapshot because the replay
was too large. Reconnecting 14 events behind replayed just those events. The exporter has
a separate test in `node --test tools/long-database.test.mjs`.

## How it fits together

- One engine thread owns every write. A command's events, projections, receipt and effects are one
  transaction; subscribers hear of it afterwards, in sequence.
- Everything slow happens elsewhere: Git around runs (`chores.blood`), launches and titles
  (`prepare.blood`). They send their results to the engine.
- Other calls only read, on their own connection and thread. A subscription reads its snapshot
  there too. The engine then sends it, followed by what was stored since, and the live events.
- A thread opens on its newest turns (`opening.blood`) with the records those refer to
  (`window.blood`). Older rows come in pages without holes (`history.blood`).
- Before the server listens, `recovery.blood` settles what a dead process left. It replays nothing.
  A normal stop does the same at its end, so any server finds the threads settled: open questions
  stay open, queued messages wait for the user.
- `upkeep.blood` clears old history on a thread and connection of its own, in small transactions
  with rests between them. The longest took 135 ms on 1 GB.

## Different on purpose

- When a Git hook makes a launch fail after Git made the worktree, ours removes the worktree and
  its branch again. The original leaves them. Neither removes one that was there before.
- A launch cut off by shutdown ends `interrupted`, so it can be retried. The original's is `cancelled`.
- A title that comes too late, after a rename by hand, writes nothing. The original stores an event
  that changes nothing.
- Pages are never folded: the original can leave out finished work (`deferWork`, `deferTurns`,
  `view=work`) and send repeated text or ids once. Clients only permit this, so they show the same.

- Invalid input to a schedule is refused with a readable error; the original calls it a defect.
- A schedule that cannot be read is left out of the list; the original then shows no list at all.
- After a restart, a thread whose folder is gone is left alone, with a line in the log. The original
  starts a run that fails, and tries again after 60 and 180 seconds.
- A task's question waits as a message of its own in its parent. The original adds it to the running
  turn, where a restart loses it.
- An agent that does not answer a stop is ended after 10 seconds. Clients offer force stop only for one
  that hangs longer, so they rarely show it. The answer is always `released`.

Two servers never share a home: both refuse to start while the other holds `server-owner.sqlite`,
also ours and the official one. A task's run is claimed in its row before the message goes out.

## For the provider area

- An `item_id` must never repeat for one driver. It becomes part of the stored id, so a repeated one
  moves the old item into the new turn.
- Steering is a `StartTurn` with `steer` that names the run already active. If the turn ends before the
  agent read it, `SteerDeclined` gives the message back and it gets a run of its own.
- Text is stored every 400 ms. The original waits for the end of a paragraph.
- What a running command prints comes as `CommandOutput` and is kept in memory only, for the last 64 commands.
- A new title goes to the provider as `Rename`, and with each `StartTurn`.

## Missing

Rewind and checkpoints:

- Threads that changed provider: their checkpoints in between are refused as targets. Other drivers
  than Claude and Codex cannot go back, nor can a turn from before this was recorded.
- A run makes a missing worktree again on its branch, a rewind does not. Tracked repositories and task folders are not restored.
- Files that a pull brought in count as the turn's own.
- After several baselines that took too long, the original skips them. Ours keeps trying.

Waiting messages:

- Command output comes as whole replacements. Widths of rare Unicode characters are simplified.
- A waiting message that names a skill joins the turn when steered. `/goal` is an ordinary message.
- Steering into a turn of another provider instance is refused.
- An automatic start does not wait for a usage limit to end, nor check that the project allows the instance.

Launches:

- Several repositories, task folders, sparse checkouts and links to an origin.
- The percentage of a checkout and the progress of submodules, and the commands of a worktree layout.
- Setup scripts under Nushell and PowerShell. A Scratch folder per thread.
- Closing a thread's terminals when it is archived.
- A server that is killed can leave a worktree without its thread, as the original can.

Titles: links in earlier answers stay as written in what the model reads, and a linked pull request
or issue is not looked up.

Forks and other providers in a thread:

- The history a new session gets always stands in the prompt; the original can hand it to Codex
  apart from it. What it holds is the same.
- Without a token count from the provider, room for the history is worked out as if nothing was used.
- Two provider instances that share a home folder count as separate.
- A conversation is used again even after another provider compacted the thread past it.
- When the source has no mark to fork from, the history goes as text without saying why.
- `modelSwitchSince` is not written. Only `$` begins the name of a skill. Limits on dispatch modes
  are not checked for forks.

Schedules:

- Tasks started by a webhook. They are kept and shown as not runnable here; their URL is not shown.
- Tasks that need a worktree of several repositories, or another driver than Claude or Codex, are shown as not runnable.
- A run that waits for a usage limit is not followed into the run that goes on later.
- A message that joined a turn counts as read at once. The original waits up to 30 seconds for the provider to say so.
- A fresh session ends the thread's old provider process, with commands still running in it. The original keeps a busy one.
- A fresh run of a task waits behind its own held run; the original lets it pass.
- Tasks do not follow a thread to another project, nor to another environment.

Settling:

- A running terminal does not hold a thread open.
- The pull request of a branch that no link names is not looked up. With "keep threads with pull
  requests" on, a thread with a branch therefore never settles by age.
- In a stack of pull requests only the thread's own ones count.

Other threads and runs:

- Going on by itself after a provider's process ended unexpectedly while the server ran.
- Threads for a provider's own subagents. They appear only as items in the parent.
- Goals, output schemas, guest messages, idle compaction, and feedback with an approval.
- Files attached to answers, text copies of attachments, and removing attachments with their thread.
- `/compact` in an empty thread is accepted; the original refuses it.
- Commands for issues, tool overrides and limits.

New in 6701 and not done here:

- The tool `t3_thread_force_stop`, which the original offers only to agents outside T3 Code.
- `thread.background-work.settle` is no gap: no client sends it. The original's own provider sessions
  do, and ours ends that work itself when the session closes.

Reads:

- `subscribePromptSuggestion`, `getWorktreeThreadIds`, `getNativeChildWork`.
- `detach` on `/history`: a jump far back brings every row on the way, up to 4,000, not only those around the target.
- `fields` and `subagentId` of `getThreadProjection`.
- Text arrives as whole records, not deltas. A size limit on transcripts.
- A history cursor whose row was removed by the original's step cleanup gives the rest of that run again.
- Transcripts still in the old v1 tables.
- Search ranks more simply.

Projects:

- Default settings and scripts of a project given with `projects.mutate` are not written to `settings.json`.
- A clone's path checks for containers and WSL. A server that was started again forgets its clones: their projects stay, with an empty folder that can be cloned into again. When it was killed, which no program can prepare for, git may go on for a while, and what it fetched stays in `.cloning` in that folder. Nothing removes that but the user. The same holds for what could not be removed when a clone ended: neither a retry nor the removal of the project touches it, and the message about the clone says where it is. Files that somebody puts into the folder git itself clones into (`.cloning/repo`) while it still fetches are lost when the fetch fails, because git empties that folder.

## Not verified

- Titles by a real model through this server. Mobile apps. Linux. A server that runs for longer than an hour.
- Forks, schedules and fresh sessions with a real model. The checks used the real Codex program with a
  stand-in model, and Claude only through the scripted provider.

## Running the checks

```sh
. tools/dev-env.sh b2
blood test server
server/schema/driver/check.sh WORK_DIR         # reads, writes, turns, forks, rewinds, queue: about a minute
```

These need a server on a fresh home, and compare best with a second, official one:

- `launches.mjs`: worktrees and setup scripts. Its `base` part may ask Codex for a name.
- `titles.mjs`: titles, with a stand-in for `codex`.
- `long.py` makes a database of long threads from the recorded `reads.sqlite`; `paging.mjs` reads
  them page by page, and `compare-paging.py` compares two such records.
- `forks.mjs`, `tasks.mjs`, `settles.mjs`: forks, schedules, and settling with groups. Each writes the
  settings of its home and starts `stand-in.mjs`, a model that costs nothing. Two of their parts need
  the server stopped and started in between; the head of each file says how.
- `schedules.mjs`: when a schedule runs next, compared with the original's own code. It needs no server.
- `tidy.mjs`: clearing old history, with the driver and the original's code. It needs no server.
- `continues.mjs`, `background.mjs`: going on after a cut run, and work that outlives its run.
- `switches.mjs`: servers of three releases take turns on one home, about a minute. It starts them itself.
- `restarts.mjs`, `restart-tasks.mjs`, `force-stop.mjs`: what goes on after a restart, the same with
  delegated tasks, and an agent that hangs. They start both servers through `sides.mjs`.
- `life.mjs`: minutes or hours of turns on a home that `long.py` made, with memory, log and times.
  `PAUSE=30` makes it slow.
- `web-client.mjs`: the official web client in headless Chrome.
- `rewind-real.mjs`: two short turns and a question with a real provider. Only when needed.

- `upgrades.mjs`, `upgrade-homes.mjs`, `search-text.mjs`: older databases, see `server/schema/release/README.md`.

`T3_OFFICIAL` names the official program that `tools/oracle.sh` starts, when it is not the installed one.

Record new fixtures with `scenario.mjs` and `capture.mjs` against an official server on a fresh
home, then `sanitize.py`.
