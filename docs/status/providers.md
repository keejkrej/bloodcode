# Providers, git, terminals and files (B3)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261223.6701, and 6627 for
what was checked before the pull request work. Code: `server/src/provider`,
`server/src/vcs`, `server/src/terminal`, `server/src/files`, `server/src/pulls`, `server/src/http/areas.blood` and
`assets.blood`. The original checks used fresh homes on macOS (arm64).
The [ACP provider](../ACP.md) checks below ran on Windows x64 on 2027-01-01. Linux was not tried.

## Works

| Area | How it was checked |
| --- | --- |
| Codex, through `codex app-server` | Replays of recorded sessions. Real turns on `gpt-6-luna` through the whole server: a command approved, one declined, a stop while a command ran, a follow-up, a follow-up after a restart, a steer, a question, an image, and going back to an earlier turn. |
| Claude Code, through its stream-json protocol | The same list, on `claude-haiku-4-5`. |
| ACP Registry and local ACP commands | Compared the Add provider flow and settings with T3 Code source at `4a9448e1ae`. `tools/acp-check.mjs` exercises both ACP v1 and v2 preview, including browser consent, cancellation and resuming after restart. `tools/acp-registry-check.mjs` prepares binary, npm and uv distributions with offline fixtures. Also checked a real registry search and a complete turn with the installed MiniMax Code 0.9.4 CLI against a local stand-in model in a temporary home. |
| Claude Code dynamic workflows | A stand-in launches a local workflow, changes phase between replies and returns each worker's result. The check reopens the thread during the run and after a server restart. |
| A provider instance with a missing saved credential | Its initial and refreshed snapshots report `availability: "unavailable"`. A scripted executable records that neither status nor folder checks start it with a value from the shell. Automatic writers skip it, and restoring the credential allows the next probe. |
| Live output of a running command (`tail.blood`) | One real turn each through the whole server, with a command that prints six lines a second apart. Claude: 0, 3, 4, 5 and 6 lines while it ran, then all six. Codex: 0 to 5, then 6; it leaves out the first line itself, as in the official server's recording. Tests cover a split character, a file that shrinks, a fast writer, a file that never comes, and an interrupt. |
| A new title for a running session | The thread was renamed during those turns, and the title was then in the provider's own record. For Codex this was seen with the real program and a stub for its model, because the check had a mistake in the real turn: that one only shows that the title a turn starts with arrives. |
| Skills and commands of a folder (`skills.blood`, `folders.blood`) | Against the official server in a test repository with its own skills: Claude 69 commands and 17 skills, equal in names, order and every field; Codex 105 skills, the same set. The real window shows 80 entries under `/` and 15 under `$`, as with the official server. A session that starts where something changed makes clients ask again. |
| Attachments and assets | Upload, delete, message images, file previews and project icons over the real socket and HTTP, with wrong tokens, paths and ranges. Both agents named the two colours of an uploaded picture. |
| Names for threads and branches (`names.blood`) | One real call for each of title and branch with each provider. |
| Cleaning up a dictated text (`tidying.blood`, `POST /api/voice/post-process`), with the prompts, limits and dictionary of the original | Tests, and over HTTP with a stand-in for the CLI; no real model |
| Written commit messages, and titles and bodies of pull requests | A stand-in for the CLIs that write them. When the text cannot be written, the action fails before it changes anything. |
| Skills named in a message, and plain words around them | 40,008 made-up messages gave the same prompt parts as the original's code. |
| A Claude model's options | A model runs with its own usual effort when none is chosen, and gets no option that it does not have. 2,560 choices equal the original's. |
| Messages into a running turn | Each is worked on in one run that is active until its answer ends. `tools/steer-check.mjs` sends 100 of them around the begin and the end of a turn, and 24 with a Stop after them, to Claude 2.1.357/2.1.358 and Codex 0.180 with a stand-in model, and to the scripted agents of `server/src/tools/check`, whose late answers also ask, want approval and call `create_threads` |
| Idle agents | A session without a turn closes after the original's times: 2 minutes when the conversation can be resumed, 30 when it cannot. A Codex whose thread a client has open stays up to 8 minutes, unless its sign-in or its program changes. Nothing is closed while it has work that would end with it: a command or subagent in the background, a wake-up or a scheduled prompt of Claude's, or a program it started that listens on a port. `tools/idle-check.mjs` waits for the real two minutes with stand-ins: of 40 messages sent around the end, 19 went to the running process and 21 to one that resumed, and all were answered in their conversation. See "What closing an idle agent costs". |
| What a turn used (`turnTokenUsage`) | Models, tokens of turns with added messages, and what subagents used beside it. 400 made-up Claude turns give the same as the original's function. Codex's models follow its settings and reroutes, in tests. |
| Codex replaced by another version while a session runs | Seen with a copy of the real program: the session says so and the next turn starts a new one. |
| Stop, with agents that an agent started | They stop too. Replays and stand-ins only. |
| Going back also puts the Git index back | Tests on local repositories, and orchestration's check against the official server's record. |
| Forks: a new session from a point of another one | `tools/claude-fork-check.mjs` runs the real Claude program through the whole server in front of a stand-in model: a fork of the end, a fork of an earlier turn, a fork going on, the source going on, and a fork whose source session is gone, which starts from the written conversation. The source's session file did not change. Codex forks ran the same way in orchestration's own check, in all 32 cases like the official server. |
| The user's MCP servers | See [below](#the-users-mcp-servers). |
| Another provider, fresh context, `/compact` | Orchestration's check (`server/schema/driver/check.sh`), with the real Codex program and a stand-in model. |
| Pull requests and issues on GitHub | See below. |
| Provider list | Both CLIs' version, sign-in, models, skills and (Codex) usage limits, compared field by field with the official server on the same machine. `server.getConfig`, `server.refreshProviders`, `providerStatuses` events, and `provider.auth.subscribe` / `provider.install.subscribe`, which always say idle. |
| Several accounts of one provider | Each instance has a home folder, variables, sessions, models and status of its own. `tools/accounts-check.mjs` runs two of each driver with `tools/stand-in-account.mjs` against both servers. `tools/accounts-add.mjs` starts with the usual two and adds a second and a third account of Codex and of Claude with the calls the app makes, signs each in through a stand-in, runs a thread as each and removes one. |
| Updating and installing provider programs | `upkeep.blood`: the newest version from npm, an update the way the program was installed (npm, pnpm, bun, Homebrew, its own updater), an install with the maker's script, and updates by itself while no agent works, if chosen. Tested with stand-ins only: no real program was installed or updated. |
| Codex accounts beside a shared home | `shadow.blood`: `shadowHomePath` keeps the sign-ins apart and links threads, skills and settings. Which names those are, and what is asked of both homes and of Windows, is in [WINDOWS.md](../WINDOWS.md#codex-accounts-beside-a-shared-home). |
| Signing in and out, per instance | The provider's own program does it with the instance's home (`sign_in.blood`): the browser page, a device code, a pasted code or a key given straight to it. The server keeps none of them. `tools/accounts-sign-in.mjs`; no real account was used, and Windows was not tried. |
| Terminals | One script of 14 calls against both servers gave the same frames, except how output is cut into pieces. |
| Git | `vcs.*`, `git.*`, `review.*`: status and branch subscriptions, branches, worktrees, pull, commit and push, branch and commit diffs. The replies follow answers recorded from the official server. |
| Files | `filesystem.*`, `projects.*`, `workspace.*`, in the same way. Nothing outside the workspace is read or written, also not through links. |
| Shutdown | No child process is left after SIGTERM or SIGKILL, with agents, terminal programs and a stalled fetch running. SIGTERM took up to 2.6 seconds with a stalled fetch, and about 0.1 without. |

`run_workspace` runs all of this until the channel of provider commands closes. A small shell process
(`guard.blood`) waits on a pipe from the server, and ends agents, terminals and background fetches when
the server is killed.

## Pull requests and issues

`server/src/pulls` asks GitHub through the `gh` program the user has signed in, as the original does. The
token never passes through this server, so it cannot get into its logs, arguments or errors.

| Part | What works | How it was checked |
| --- | --- | --- |
| Reading | List with filters, search and pages; description, commits, comments, reviews, checks, stack, files, diffs and file contents; line counts; candidates for filters, reviewers and labels | `tools/pulls-compare.mjs` puts the same questions about public repositories to this server and the official one. The answers are equal, except where the script names a reason. |
| Threads | The pull request of a thread's branch, linked pull requests and issues, and their state in the sidebar | The same script. A link that clients could not read is refused, as in the original. |
| Creating | From a thread, with a given or written title and body, after commit and push | `tools/pulls-write-check.mjs`, with a stand-in `gh` and a local bare repository |
| Changing | Comment, reply, resolve, review, reviewers, labels, title and body, merge, automatic merge, update branch, draft and ready, close and reopen, reactions, viewed files, run checks again | The same script; running checks again in tests with a stand-in `gh`. Each is sent once, also a comment or a merge that GitHub fails on. |
| Reverting, deleting the branch, approving workflows | One pull request each, and never another repository or branch than the one shown: a branch that moved, a fork's branch and a missing permission are refused | `tools/pulls-act-compare.mjs`: the orders equal the official server's, each in front of its own stand-in |
| A whole stack | Merge up to a layer, automatic merge on and off, and rebase of every open layer. Nothing is sent unless the stack still has the commits that were shown. A merge is ordered once and then asked about, for up to 5 minutes. A rebase works in a temporary repository and never overwrites a branch that somebody moved | `tools/pulls-stack-compare.mjs`: same orders, same pushed commits, same refusals as the official server |
| Reports of checks (artifacts) | List by page or commit, and the HTML of one | The same script |
| Review guides | Codex or Claude reads a checkout of the head in a folder of its own and writes a tour, which is stored with its commit. The agent may only read. It is started only when somebody asks. Up to 4 are written at once; a newer commit replaces a run | `tools/pulls-guide-compare.mjs`: prompt, arguments, settings, stored guide and refusals equal the official server's; no process, folder or branch is left, also when the server stops. The tidying of what the model says equals the original's in 6,000 made-up cases. No real model wrote one |
| Checking out | A pull request into a worktree or the project's folder | The same script |
| Watching | A thread is told of a merge, failed or passed checks and new comments, and a push starts the watch again | `tools/pulls-watch-check.mjs`, with stand-ins for `gh` and Codex. The texts were compared with the original's code in 18,000 made-up cases without a difference. Failed pre-merge checks that CodeRabbit repeats in its comment are told once (`reportedPreMergeFailures`). |
| Issues, reading | List, search, detail, comments, candidates, linked threads, linking | `tools/pulls-compare.mjs` (`issue` alone picks these) |
| Issues, changing | Create, from a template or form or not, edit, comment, close, reopen, react, set the status of a planning board | `tools/issues-act-compare.mjs`, as above. 203 templates and forms were read as the original reads them. The original writes no titles or bodies for issues, and neither does this server |
| Web client | The official client showed the list, the summary, timeline and code of a public pull request, a thread's badge, and the issues page, without a page error | By hand, in headless Chrome |

What changes something on GitHub happens only in the call that names it. No reactor, retry or watcher does so.

**Not to flood GitHub.** Clients that want the same share one read. An answer is good for 15 to 60 seconds, and the
branches and links of threads are asked for together, 25 in one request, less often the longer nothing changes, and not while no
client is connected. A rate limit stops all automatic reads until the time GitHub names. Eight reads run at once, and two
more places are for refreshing what was answered from memory, so nothing a person clicked waits for those. Every call of `gh` has a time limit.

**For other areas.** `Pulls.call(tag, payload, out)` and `Pulls.issue_call(tag, payload)` answer the methods of
`pullRequests.*` and `issues.*`. `check_logs`, `rerun_checks`, `diff`, `check_out`, `create_pull_request` and
`set_watching` are there for the agent tools. All of them may wait for GitHub.

**`pullRequests.rerunChecks` is ours**, not the original's. It takes `projectId`, `host`, `repository`, `number` and
optionally `check`, a name; without it every failed check starts again. It answers `[{name, rerun, detail}]` and
needs the scope of `pullRequests.runAction`. `capabilities.rerunChecks` in `pullRequests.detail` is true for who may
write to the repository, and otherwise absent.

## The user's MCP servers

Claude and Codex get the MCP servers from T3 Code's settings (`config/agent_servers.blood`,
`provider/servers.blood`), chosen as the original chooses them:

- **Which:** the servers in the settings, then what the project adds, replaces or switches, then the thread's
  own switches (`toolOverrides`). They are the same for every provider instance: the original has no choice for one.
  Skills that are off, and servers of the agent's own configuration that are off, are left out in the same way.
- **Variables:** `${NAME}`, `${NAME:-default}` and `${env:NAME}` are looked up in the server's environment, then in the
  login shell, again for each session. A server that names a variable that is not set is left out.
- **Secrets** go to the agent over its standard input. During each scripted turn the check inspects arguments only
  for its own server and descendants. It must see the provider and that thread's command server. A listing failure
  fails the check. It also checks that only the secret store has the values in files under the test folder.
  If a saved environment value, HTTP header or OAuth client secret cannot be read, the whole affected server stays
  unavailable. Codex must be able to check for a server of its own by the same name and disable it. If discovery
  fails or the exclusion cannot be applied, the turn stops before opening the provider thread. Restoring the
  credential takes effect on the next new session.
  CLI exits, structured provider errors and failed text generation use fixed error descriptions. The server
  keeps known error codes and retry information, including sign-in and usage-limit failures. The stand-ins
  put dummy credentials in standard error, JSON failures and retries to check that no event repeats them.
- **A server that does not start** does not stop the turn. The provider list names it (`mcpStartupFailures`), as the
  original's does, until it works, its settings change or it is switched off. The thread also gets one notice, which the
  original does not have. It says whether the server could not be started or reached, wants a sign-in, did not answer,
  lacks a variable, or is missing a saved credential. It never repeats the agent's own error text, which can hold a secret. The agent's own servers
  appear only in the list.
- **A server that never answers** held Claude's first turn for 32 seconds and Codex's for 11. New sessions then leave it
  out for 15 minutes, and started in under two seconds. A changed configuration is tried at once.
- **Changes** reach a thread with its next turn, which gets a new process and goes on with the conversation. While the
  agent still has work in the background, the old process stays.
- **Permission:** the agent asks before it uses a tool of these servers, except in full access.
- **Folders sent over a link with less than full access** keep HTTP servers from this app's settings. They skip all
  MCP commands, including absolute executables that might load code from the working directory. Claude starts with
  strict MCP configuration. Codex must confirm that its own commands are off before opening the thread. If the
  provider cannot enforce these restrictions the turn fails with an explanation. The original allows command
  servers here. This restriction follows the checkout and its subfolders until the owner explicitly trusts it.

`tools/mcp-check.mjs` runs all of this with the real programs (Claude Code 2.1.358, Codex 0.180) behind the whole server.
The model and the MCP servers are stand-ins.

## Running the checks

```
blood test server/src/provider        # also vcs, terminal, files
node tools/workspace-check.mjs PATH/TO/t3 PORT [TERM|KILL]    # no model is called
node tools/agent-check.mjs PATH/TO/t3 PORT [codex|claude|both] [STEP,STEP…]
node tools/claude-fork-check.mjs PATH/TO/t3 PORT     # a stand-in model
node tools/claude-workflow-check.mjs PATH/TO/bloodcode PORT    # a stand-in with a local workflow journal
node tools/mcp-check.mjs PATH/TO/t3 PORT [claude|codex]    # a stand-in model; uses PORT and PORT+1; about a minute
node tools/idle-check.mjs PATH/TO/t3 PORT            # stand-ins; takes two and a half minutes
node tools/steer-check.mjs PATH/TO/t3 PORT [claude|codex|old-claude|old-codex …]    # stand-in models; uses PORT and PORT+1
node tools/pulls-write-check.mjs PATH/TO/t3 PORT     # a stand-in gh, which fails when it is missing
node tools/pulls-watch-check.mjs PATH/TO/t3 PORT     # the same
node tools/pulls-compare.mjs PATH/TO/t3 PATH/TO/OFFICIAL/t3 PORT [NAME…]    # reads public GitHub
node tools/pulls-act-compare.mjs PATH/TO/t3 PATH/TO/OFFICIAL/t3 PORT      # both servers, each with stand-ins; uses PORT and PORT+1
node tools/pulls-stack-compare.mjs PATH/TO/t3 PATH/TO/OFFICIAL/t3 PORT    # the same
node tools/pulls-guide-compare.mjs PATH/TO/t3 PATH/TO/OFFICIAL/t3 PORT    # the same
node tools/issues-act-compare.mjs PATH/TO/t3 PATH/TO/OFFICIAL/t3 PORT     # the same
node tools/github-queries.mjs                        # makes queries.blood again from the original
```

The steps are `command decline stop resume steer question image live-output`, one or two short real turns each; the
first four run without a list. The check approves only the exact command it asked for, declines the
rest, and ends a turn in which the agent reaches for anything else. That is reported as inconclusive,
with exit code 3. The agents get no custom instructions, skills, apps or MCP servers. Codex has no
switch for its global `AGENTS.md`, so it still reads that text.

`server/src/provider/tool.blood` runs a turn, asks for a name, prints the snapshots, or says whether a
conversation can go back, without the rest of the server.

## For orchestration

- **Live output.** `CommandOutput { item_id, text }` carries what a running command printed so far, at most its last 64 KiB. It replaces the earlier one and is never stored; before, Codex's output went into the event log 2.5 times a second. The finished item has the whole output, and one that was stopped has what was printed.
- **Queued messages and steers** carry their id in `StartTurn.queued_message` or `StartTurn.steer`. The user item stays pending until the agent confirms it with `MessageRead`. A successful turn can also confirm its opening prompt. A `SteerDeclined` can come after the run ends and gives the unread message a run of its own in the original order. Stop cancels outstanding input to that run and reports unconfirmed delivery.
  - A missing receipt on restart or a `MessageUnconfirmed` from the provider pauses the message in the queue with its model, files and context. A warning asks the user to check for actions already taken. This run does not continue automatically. A new message leaves the queue held, where the original server releases it. Use `queue.resume` to release all or `queued-run.start` to send just one. The scripted check in `server/schema/oracle/turns.mjs` kills and restarts the engine twice to cover both kinds of input.
  - Both release commands require the displayed thread's `snapshotSequence` and `expectedHeldRunIds` whenever the queue is paused. Include all held runs, including automatic messages, ordered by queue position (falling back to ordinal), then ordinal. If another client edits or adds a message, the server refuses the stale command. Review the refreshed queue before trying again.
  - Retrying setup retries the chosen workspace preparation alone. Any paused messages still need that same review. The launch comparison keeps the different behavior of the official server visible. Stop also reaches steers still awaiting a reply after their turn has ended.
  - Claude: a turn that ends with unread messages stays open, because Claude goes on with them by itself. That is one run. After a Stop it would do so too, so its process is ended at once and the next message resumes the conversation.
  - Codex: a message counts as read once Codex has recorded it. What it took but did not record by the turn's end is given back.
  - Older Claude versions without `command_lifecycle` keep the run open for up to five seconds after their last word. After that the process is stopped and the missing receipt is reported.
- **Titles.** `Rename { thread_id, title }` reaches a session that runs, and `StartTurn.title` one that does not. A title the provider refused or never confirmed is sent again with the next turn.
- **Going back.** `TurnMark { native_id }` names a point to go back to, and `StartTurn.resume_at` goes back to it before the turn runs. Send `resume_at` again with each turn until one has reported a `TurnMark`: a turn that failed earlier may not have gone back. A Claude turn without any message from the assistant has no mark.
- **Whether it can.** Ask `Workspace.why_no_rewind(instance_id, native_id)` before any file changes. It gives the reason as text, or nothing when the provider can. It takes about half a second for Codex and no model call. Codex refuses threads with legacy history. A turn with `resume_at` in such a thread fails without running.
- **Names.** `Workspace.namer()` gives a `Namer`; `title` and `branch` ask a small model, `branch_from_title` none. They wait for a CLI (up to 180 and 20 seconds), so call them from a thread that may wait. `branch` does not look whether the branch exists.
- **Worktrees that are gone.** `Git.restore_worktree` makes one again and `Git.forget_worktree` clears Git's memory of it. Nothing calls them yet.
- **Folders.** A setup script that links skills into a new worktree should be followed by `Registry.rescan(instance_id, cwd)`.
- **Questions Codex sends as a message** (0.180 does for some) arrive as a request with `"responseMode":"message"`, and the turn ends without waiting for the answer.

## How Claude's live output is followed

Claude Code reports a command's output only at its end, but writes it to
`claude-UID/PROJECT/SESSION/tasks/TASK.output` in its temporary folder. The thread's worker looks for that file
up to 40 times, 250 ms apart, and then reads what is new as often, at most 256 KiB at once; of a command that
prints faster, the middle is left out. There is no extra thread or process, and the file is open only while it is
read. Following ends with the command's result, the turn, the session or the server, after one last read. The
layout is Claude Code's own and may change; then only the live output is missing.

## Claude Code dynamic workflows

A successful `Workflow` launch can leave a local background task running for several turns.
Bloodcode keeps its tool call open until Claude reports the outcome. The task id links progress and
completion messages to that call. Each worker has its own subagent record on the launch turn.

Claude Code keeps the worker starts, labels, phases and results in
`projects/PROJECT/SESSION/subagents/workflows/RUN/journal.jsonl` under its configuration folder.
The provider checks the account, session and run before reading the file. It follows new records
every 750 ms, up to 1 MiB per read. For up to eight active workers per pass it also samples the
last 64 KiB of each worker's file for the most recent tool name and, for file tools, the basename.
The preview omits model text, command arguments and tool output. A worker result is limited to 64 KiB.
This file layout belongs to Claude Code. If a journal is missing or its location cannot be verified,
the workflow still has a tool call but no individual worker cards. Remote workflows have no local journal.

Opening a thread from an older release can also show workers from up to four local workflow calls in
the current snapshot. This reads the saved launch receipts and the first MiB of each matching journal,
with a combined 512 KiB limit on recovered cards. It leaves the event log unchanged. A worker with no
recorded result in a finished session appears as stopped. Reopening a thread never restarts a workflow.

## One Codex process for each thread

The official server runs all threads of an instance in one `codex app-server`; ours starts one for each. Measured
on 2026-12-24 with Codex's real program, new threads and no turn (private memory, from `top`):

| 20 threads | Codex | A small MCP server from the user's settings |
| --- | --- | --- |
| one process | 55 to 75 MB | 20 processes, 260 MB |
| 20 processes | about 505 MB | 20 processes, 260 MB |

So sharing saves about 430 MB, or 22 MB for each open thread. MCP servers cost the same, because Codex starts them
for each thread anyway. Twenty processes were ready within half a second.

It is not worth building now. An own process keeps a crash, a stop that hangs, a changed setting and the thread's
own credential away from other threads. Twenty sessions are also open only when twenty threads were used within the
last few minutes, see "Idle agents". Not measured: threads with a long history.

## What closing an idle agent costs

Time from sending a message to the first word of the answer, measured on 2026-12-24 with
`tools/agent-check.mjs PATH/TO/t3 PORT both idle`: one trivial turn each, so the model's own time is in it and varies.

| | New process | Running process | After a resume | Resume costs |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.357, Haiku | 2.1 s | 1.1 s | 2.8 s | 1.7 s |
| Codex, gpt-6-luna | 3.2 s | 1.3 s | 3.4 s | 2.2 s |

With the real Claude program in front of a stand-in model that answers at once, medians of five: 0.40 s, 0.17 s and
1.04 s. So about 0.9 s of it is Claude Code itself. These conversations had one or two turns; a long one, or one
with many MCP servers, was not measured and will take longer.

How the time counts: it begins again with everything the agent or T3 Code does. After it, a process whose program
still serves a port waits the whole time once more. A message that arrives while that is looked up keeps the process;
one that arrives while the process ends waits for the next, which resumes. A session "cannot be resumed" here when
the provider has not named it yet. The original goes by the provider, so there it is never true of Codex or Claude.

## Different on purpose

- `projects.readFile` refuses paths and links that lead out of the workspace. The original reads any file on the machine, so opening a file outside the project from a chat link fails here.
- Listings leave out links that lead outside.
- Terminals and agents get `BLOODCODE_HOME` and `BLOODCODE_THREAD_ID`, and keep the `T3CODE_*` variables the user has. The original removes every `T3CODE_*` variable.
- Creating a pull request is refused before the commit. The original fails afterwards when it cannot.

## Missing

Providers:

- MCP servers that need a sign-in (OAuth). They are named as such, but nobody can sign in from T3 Code, and the original's
  gateway that holds the sign-in is missing. A header with a token works, and a registered `oauth` client is passed on.
- Command servers start with every session, each in a process of its own. The original starts one on first use unless it is
  marked `eager`, and shares it. That mark is saved and has no effect here.
- With a `--settings` file among Claude's launch arguments, skills and own servers that are off stay on. Settings given as
  JSON are merged.
- On macOS a program of Apple's own that runs as a Codex MCP server and listens on a port keeps an idle session open, because
  its mark cannot be read.
- Threads of delegated work report failing MCP servers like any other. In the original they do not.
- Generic ACP agents use explicit **Prepare agent** updates. Terminal sign-in and sign-out still use the CLI. Importing an existing native ACP session is missing.
- For an account: `idleCompaction`.
- Goals, feedback, reset credits and background compaction. T3 Code's own tools are in `docs/status/tools.md`.
- Approvals that a background agent asks for between turns, instructions for moving work to the background, and `CLAUDE_CODE_ARTIFACT=0` for delegated threads.
- A Codex skill named in a message to a running turn runs as another turn of the same run. The original queues a run of its own. A stop before that tells it as not delivered.
- A message read late keeps its place in the chat, before the end of the reply it came into. Older Bloodcode versions recorded delivery on submission, so a restart cannot tell which of those messages the agent read.
- A custom Claude model whose name is an alias such as `opus` is not kept from meaning Claude Code's own.
- After a background task ends, Bloodcode tracks new Workflow calls in the same Claude session. Other work Claude starts by itself is dropped. MCP questions are cancelled, with a notice.
- Claude's models are a fixed list. Its usage limits come from Claude Code (`limits.blood`) and were only tried with a stand-in's answers.
- Codex's `/goal` and `/feedback` are not listed, because this server cannot do them.
- The list Codex gives for no folder has 104 skills here and 149 on the official server. The lists for a folder, which clients show, are equal.
- Skills: a deleted worktree is not replaced by its project's folder, plugin names are compared without Unicode normalization, plugins named in Claude's `--settings` argument count for skills but not for commands, and the folder list is not sent along with the server's config.
- Names: no context from a linked GitHub issue, no new title on request or for a fork, and no other provider when usage limits are reached. The guard does not watch the CLIs that make names; after a SIGKILL of the server they end by themselves.
- A title given inside Claude with `/rename` does not become the thread's title. Commands in the background or within a Claude subagent have no live output.
- After the network changed, the original closes an idle session before its next turn, so that the agent does not wait on a dead connection. This server does not.
- On Windows, and on a Linux without `ps` and `lsof`, a server that an agent started does not keep its idle session open. A background command does.
- Usage limits refresh only when providers are checked again, not after each turn.
- Usage history (`server/src/usage`) reads the transcripts of Claude and Codex only. What it read is remembered until the server ends.

Git:

- In checkpoints, submodules and Git LFS are not treated specially.
- Commits use the real index, so a failing hook leaves files staged.
- Worktree setup scripts and their progress, sparse checkouts, automatic pulls, and the check that no agent works in a checkout before it changes.

Pull requests:

- Other hosts than github.com: GitLab, Bitbucket, Azure DevOps, Forgejo and GitHub Enterprise answer with a typed failure.
- A token saved in T3 Code's settings, signing in as a GitHub app, and another account for one repository. Only the account `gh` uses now counts.
- Which files were viewed is remembered on GitHub, but not which revision of them.
- A list whose filters leave few rows is not filled up. Pull requests of repositories below a project's folder that Git tracks are not listed.
- A worktree made for a pull request does not run the project's setup script.
- A push by an agent does not run the repository's `pre-push` hook, because nobody could be asked to approve it.
- Watching: one that is waiting in a queue is not made longer by approvals, more than 1000 comments hide the newest, and an answer that is partly out of date is sent whole.

Issues:

- Forms that use YAML anchors, aliases or tags are refused.
- Linear, Jira and GitLab. For a fork only the repository it came from is listed, not its own.

Terminals: moving history from older file names, the `t3-browser` command, and closing idle ones when a thread settles.

Files:

- Assets: icons of the Mac's own apps (404), the text of documents, HTML of MCP apps, live reloading and the scroll script of HTML previews, and icons named only in a `.tsx` file.
- Uploads over 50 MB. Files are read whole into memory, also for a range.
- Attachments on answers to questions.
- `workspace.addTaskFolderRepository` and `workspace.approveLayoutCommands` fail with a typed error.
- The order of search results is our own, and differs from the original for close matches.

## Not verified

- Codex threads with real legacy history: only made-up answers were tried. All real threads here were paginated.
- Synced claude.ai plugins and marketplace folders were only checked with made-up folders where this machine has none.
- A git command a user asked for, such as a push, can outlive a server that is killed with SIGKILL. After SIGTERM it has two seconds to finish.
- No pull request, comment, review or merge was ever sent to the real GitHub: every one went to a stand-in. The first real one deserves a look.
- Private repositories, accounts with single sign-on, and a real rate limit.
- A review guide by a real model, and the push of a rebased stack with the real sign-in of `gh`. The way that sign-in reaches Git was tried with a made-up `gh` and a local server.
- Once, on a busy machine, the web client waited more than 20 seconds for a pull request. It never happened again, so the cause is not known. Since then every call has a time limit and refreshes have places of their own.
- Once in seven runs, `tools/workspace-check.mjs` waited over two minutes for Claude's skills in one folder. The cause is not known, and it did not happen in 25 more runs. The server had no child, used no processor time and ended normally, so it was not a CLI or a file that hung. Ruled out: a message lost in the queues of the standard library (1.4 million round trips), or between socket and scan (7,200 requests with quick stand-ins, 800 with answers of 1.8 MB), a stray close of a descriptor (every `close` of four runs was watched), and a hanging `ps` in the check (3,500 calls under load). What remains is a socket that closed without the check noticing. The check now fails when its socket closes, and after 90 seconds says whether the server still answers, lists its children and saves a sample of its threads.
- MCP servers with a real model, one behind a real sign-in service, and all of it on Windows, where the login shell is not
  asked for variables.
- A fork with a real model. Both programs were real, the model was not.
- Linux, and projects with very many files.
