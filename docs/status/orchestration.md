# Orchestration: projects, threads and runs (B2)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261222.6627. Code: `server/src/orch` (one
namespace, `t3.orch`), its place in the server (`server/src/rpc/areas.blood`,
`server/src/http/areas.blood`, `server/src/cli/serve.blood`) and the checks in `server/schema`.

Real Claude and Codex turns run through this server. The providers themselves are described in
`providers.md`.

## Works

| What | How it was checked |
| --- | --- |
| Reads: `subscribeShell`, `subscribeThread`, `getThreadProjection`, `getArchivedShellSnapshot`, `getOlderSettledThreads`, `getTurnItem`, `getThreadTitles`, `searchThreads`; HTTP `/api/orchestration/shell`, `/threads/:id`, `/threads/:id/bounded`, `/api/projects` | 147 recorded official answers on one database: 145 equal. The other two are the order of equally good search matches, and that a stream for a missing thread fails at once. |
| Pages of long threads: `acceptBoundedSnapshot`, `acceptHistoryGap`, HTTP `/bounded` and `/history` with `throughEntryId`, `throughStart` and `view=conversation` | 305 answers about 16 made-up threads, next to the official server on the same database: 302 equal. The other three follow a cursor whose inherited row is gone; there the official page leaves out about 240 rows and ours does not. On a copy of a real database, following the pages of 327 threads gave all 29,461 rows once. |
| Writes: `dispatchCommand`, `launchThread`, `projects.mutate`, `/api/projects/mutate` | The same 44 commands on an empty database gave 44 equal answers, 44 equal events, and equal receipts, effects and projects. |
| Waiting messages: `queued-run.edit`, `.reorder`, `.start`, `.cancel`, `queued-message.promote-to-steer`; `subscribeCommandOutput` | 43 commands and 9 parts of a command's output against the official server's record: 0 differ. F3's `work_check.sh` passed once in the real window. |
| Runs: follow-ups, queue, steering, replacing a turn, stop, approvals, questions (also those answered by a message), failures, a dead provider, a killed server, deletion while running, opening threads while events come | Twelve scenarios with a scripted provider, through the engine. |
| Checkpoints around each run, `getTurnDiff`, `getFullThreadDiff`, `checkpoint.rollback` | Nine scenarios in Git repositories, compared with the official server's. A refused rewind changes no file. For real, once with Claude and once with Codex: told two words, went back to the first, the agent knew only that one and the files were back. |
| Launches in a new worktree: `preparing`, setup scripts, branch names, stopping and retrying a launch | `launches.mjs` against both servers in the same repository. What differs is listed below. |
| Titles for new threads, and `regenerateTitle` | `titles.mjs` with a stand-in for `codex`: 17 equal prompts, and equal titles, events, effects and receipts, but for one event named below. No real model was asked. |
| Official web client | Headless Chrome, with a throwaway build that has a scripted agent: sign in, open the project, send a message, watch the text arrive, approve a command, stop a turn, reload. Not repeated since the first round. |
| Official CLI | `project add` and `project rename` against our server. |
| Same home, both servers | Projects and threads written by one were listed equally by the other, in both directions. |

Commands that work: those above, `message.dispatch`, `run.interrupt`, `runtime-request.respond`, and
for threads `create`, `delete`, `visit`, `archive`, `unarchive`, `settle`, `unsettle`, `snooze`,
`unsnooze`, `auto-settle.set`, `pin`, `unpin`, `pin.reorder`, `active.reorder`, `tag.set`,
`mark-unread`, `metadata.update`, `runtime-mode.set`, `interaction-mode.set`, `model-selection.set`.
Any other command fails with a typed error and writes nothing.

Speed: on the copy of a large real database an opening took 7 ms (worst 211 ms) and an older page
6 ms (worst 55 ms). A write takes 0.4 ms, also while a thread of 8,000 items is being opened.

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

## Different on purpose

- When a Git hook makes a launch fail after Git made the worktree, ours removes the worktree and
  its branch again. The original leaves them. Neither removes one that was there before.
- A launch cut off by shutdown ends `interrupted`, so it can be retried. The original's is `cancelled`.
- A title that comes too late, after a rename by hand, writes nothing. The original stores an event
  that changes nothing.
- Pages are never folded: the original can leave out finished work (`deferWork`, `deferTurns`,
  `view=work`) and send repeated text or ids once. Clients only permit this, so they show the same.

## For the provider area

- An `item_id` must never repeat for one driver. It becomes part of the stored id, so a repeated one
  moves the old item into the new turn.
- Steering is a `StartTurn` that names the run already active. If that turn ends first, the message
  stays recorded under the ended run. It counts as taken at once.
- Text is stored every 400 ms. The original waits for the end of a paragraph.
- The live output of a Claude command needs the adapter to follow the task's output file
  (`ClaudeAdapter.ts:14164`). Until then it appears when the item is stored.
- A new title is not passed on to a running provider session (`apply-thread-title` is only recorded).

## Missing

Rewind and checkpoints:

- Threads that changed provider: their checkpoints in between are refused as targets. Other drivers
  than Claude and Codex cannot go back, nor can a turn from before this was recorded.
- A missing worktree is not made again. Submodules, tracked repositories and task folders are not restored.
- Files that a pull brought in count as the turn's own.
- After several baselines that took too long, the original skips them. Ours keeps trying.

Waiting messages:

- Command output comes as whole replacements. Widths of rare Unicode characters are simplified.
- A waiting message that names a skill joins the turn when steered. `/goal` is an ordinary message.
- Steering into a turn of another provider instance is refused.
- An automatic start does not wait for a usage limit to end, nor check that the project allows the instance.

Launches:

- Several repositories, task folders, sparse checkouts and links to an origin.
- The percentage of a checkout and the progress of submodules.
- Setup scripts under Nushell and PowerShell. The `group` of a launch. A Scratch folder per thread.
- Closing a thread's terminals when it is archived.
- A server that is killed can leave a worktree without its thread, as the original can.

Titles: links in earlier answers stay as written in what the model reads, and a linked pull request
or issue is not looked up.

Other threads and runs:

- Automatic settling, settle scripts, forks, merge-back, and scheduled or delegated work.
- Resending or continuing work after a restart, and the note about background work it stopped.
- Threads for a provider's own subagents. They appear only as items in the parent.
- Handing the context over when a thread changes provider.
- Goals, output schemas, guest messages, idle compaction, and feedback with an approval.
- Files attached to answers, text copies of attachments, and removing attachments with their thread.
- `/compact` in an empty thread is accepted; the original refuses it.
- Commands for groups, issues, pull requests, tool overrides and limits.

Reads:

- `subscribePromptSuggestion`, `getWorktreeThreadIds`, `getThreadFamily`, `getThreadLinkMetadata`, `getNativeChildWork`.
- `detach` on `/history`: a jump far back brings every row on the way, up to 4,000, not only those around the target.
- `fields` and `subagentId` of `getThreadProjection`.
- `eventLogId` cursors always get a new snapshot, and text arrives as whole records, not deltas.
- `If-None-Match` for bounded snapshots, and a size limit on transcripts.
- Transcripts still in the old v1 tables.
- Search ranks more simply, and messages written here leave the columns `search_text` and `cjk_bigrams` empty.

Projects:

- `repositoryIdentity` is always null. Default settings and scripts of a project are not written to `settings.json`.
- Clone progress, and path checks for containers and WSL.

## Not verified

- Titles by a real model through this server. Mobile apps. Linux. Long runs under load.
- The official server starting on a home where our server left work pending.

## Running the checks

```sh
. tools/dev-env.sh b2
blood test server
server/schema/driver/check.sh WORK_DIR         # reads, writes, turns, rewinds, queue: about a minute
```

These need a server on a fresh home, and compare best with a second, official one:

- `launches.mjs`: worktrees and setup scripts. Its `base` part may ask Codex for a name.
- `titles.mjs`: titles, with a stand-in for `codex`.
- `long.py` makes a database of long threads from the recorded `reads.sqlite`; `paging.mjs` reads
  them page by page, and `compare-paging.py` compares two such records.
- `web-client.mjs`: the official web client in headless Chrome.
- `rewind-real.mjs`: two short turns and a question with a real provider. Only when needed.

Record new fixtures with `scenario.mjs` and `capture.mjs` against an official server on a fresh
home, then `sanitize.py`.
