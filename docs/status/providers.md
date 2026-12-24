# Providers, git, terminals and files (B3)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261222.6627. Code: `server/src/provider`,
`server/src/vcs`, `server/src/terminal`, `server/src/files`, `server/src/http/areas.blood` and
`assets.blood`. Everything was run on macOS (arm64), on
fresh test homes. Linux was not tried.

## Works

| Area | How it was checked |
| --- | --- |
| Codex, through `codex app-server` | Replays of recorded sessions. Real turns on `gpt-6-luna` through the whole server: a command approved, one declined, a stop while a command ran, a follow-up, a follow-up after a restart, a steer, a question, an image, and going back to an earlier turn. |
| Claude Code, through its stream-json protocol | The same list, on `claude-haiku-4-5`. |
| Live output of a running command (`tail.blood`) | One real turn each through the whole server, with a command that prints six lines a second apart. Claude: 0, 3, 4, 5 and 6 lines while it ran, then all six. Codex: 0 to 5, then 6; it leaves out the first line itself, as in the official server's recording. Tests cover a split character, a file that shrinks, a fast writer, a file that never comes, and an interrupt. |
| A new title for a running session | The thread was renamed during those turns, and the title was then in the provider's own record. For Codex this was seen with the real program and a stub for its model, because the check had a mistake in the real turn: that one only shows that the title a turn starts with arrives. |
| Skills and commands of a folder (`skills.blood`, `folders.blood`) | Against the official server in a test repository with its own skills: Claude 69 commands and 17 skills, equal in names, order and every field; Codex 105 skills, the same set. The real window shows 80 entries under `/` and 15 under `$`, as with the official server. A session that starts where something changed makes clients ask again. |
| Attachments and assets | Upload, delete, message images, file previews and project icons over the real socket and HTTP, with wrong tokens, paths and ranges. Both agents named the two colours of an uploaded picture. |
| Names for threads and branches (`names.blood`) | One real call for each of title and branch with each provider. |
| Provider list | Both CLIs' version, sign-in, models, skills and (Codex) usage limits, compared field by field with the official server on the same machine. `server.getConfig`, `server.refreshProviders`, `providerStatuses` events, and `provider.auth.subscribe` / `provider.install.subscribe`, which always say idle. |
| Terminals | One script of 14 calls against both servers gave the same frames, except how output is cut into pieces. |
| Git | `vcs.*`, `git.*`, `review.*`: status and branch subscriptions, branches, worktrees, pull, commit and push, branch and commit diffs. The replies follow answers recorded from the official server. |
| Files | `filesystem.*`, `projects.*`, `workspace.*`, in the same way. Nothing outside the workspace is read or written, also not through links. |
| Shutdown | No child process is left after SIGTERM or SIGKILL, with agents, terminal programs and a stalled fetch running. SIGTERM took up to 2.6 seconds with a stalled fetch, and about 0.1 without. |

`run_workspace` runs all of this until the channel of provider commands closes. A small shell process
(`guard.blood`) waits on a pipe from the server, and ends agents, terminals and background fetches when
the server is killed.

## Running the checks

```
blood test server/src/provider        # also vcs, terminal, files
node tools/workspace-check.mjs PATH/TO/t3 PORT [TERM|KILL]    # no model is called
node tools/agent-check.mjs PATH/TO/t3 PORT [codex|claude|both] [STEP,STEP…]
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
- **Titles.** `Rename { thread_id, title }` reaches a session that runs, and `StartTurn.title` one that does not. A title the provider refused or never confirmed is sent again with the next turn.
- **Going back.** `TurnMark { native_id }` names a point to go back to, and `StartTurn.resume_at` goes back to it before the turn runs. Send `resume_at` again with each turn until one has reported a `TurnMark`: a turn that failed earlier may not have gone back. A Claude turn without any message from the assistant has no mark.
- **Whether it can.** Ask `Workspace.why_no_rewind(instance_id, native_id)` before any file changes. It gives the reason as text, or nothing when the provider can. It takes about half a second for Codex and no model call. Codex refuses threads with legacy history. A turn with `resume_at` in such a thread fails without running.
- **Names.** `Workspace.namer()` gives a `Namer`; `title` and `branch` ask a small model, `branch_from_title` none. They wait for a CLI (up to 180 and 20 seconds), so call them from a thread that may wait. `branch` does not look whether the branch exists.
- **Folders.** A setup script that links skills into a new worktree should be followed by `Registry.rescan(instance_id, cwd)`.
- **Questions Codex sends as a message** (0.180 does for some) arrive as a request with `"responseMode":"message"`, and the turn ends without waiting for the answer.

## How Claude's live output is followed

Claude Code reports a command's output only at its end, but writes it to
`claude-UID/PROJECT/SESSION/tasks/TASK.output` in its temporary folder. The thread's worker looks for that file
up to 40 times, 250 ms apart, and then reads what is new as often, at most 256 KiB at once; of a command that
prints faster, the middle is left out. There is no extra thread or process, and the file is open only while it is
read. Following ends with the command's result, the turn, the session or the server, after one last read. The
layout is Claude Code's own and may change; then only the live output is missing.

## Different on purpose

- `projects.readFile` refuses paths and links that lead out of the workspace. The original reads any file on the machine, so opening a file outside the project from a chat link fails here.
- Listings leave out links that lead outside.
- Terminals keep `T3CODE_HOME` when the server was given one, so a `t3` started in them never reaches `~/.t3` by accident. The original removes every `T3CODE_*` variable.
- Creating a pull request is refused before the commit. The original fails afterwards when it cannot.

## Missing

Providers:

- Cursor (shown as "Grok Build"), OpenCode, the retired Grok ACP provider, Antigravity, Kiro, Pi, Muse and fx. They are listed as disabled, and a turn for one fails with a message.
- Signing in to a provider, and installing or updating one, from T3 Code. Each fails with a typed error.
- T3 Code's own instructions and tools (MCP) for the agent, goals, feedback, reset credits and background compaction.
- Work Claude starts by itself after a background task ends is dropped. MCP questions are cancelled, with a notice.
- Claude's usage limits. Its models are a fixed list.
- Codex's `/goal` and `/feedback` are not listed, because this server cannot do them.
- The list Codex gives for no folder has 104 skills here and 149 on the official server. The lists for a folder, which clients show, are equal.
- Skills: a deleted worktree is not replaced by its project's folder, plugin names are compared without Unicode normalization, plugins named in Claude's `--settings` argument count for skills but not for commands, and the folder list is not sent along with the server's config.
- Names: no context from a linked GitHub issue, no new title on request or for a fork, and no other provider when usage limits are reached. The guard does not watch the CLIs that make names; after a SIGKILL of the server they end by themselves.
- A title given inside Claude with `/rename` does not become the thread's title. A command that Claude starts in the background has no live output, as in the original. Commands of its subagents are not shown at all, so they have none either.
- Usage limits refresh only when providers are checked again, not after each turn.

Git:

- In checkpoints, submodules and Git LFS are not treated specially.
- Pull requests: reading, linking and creating.
- Written commit messages. A commit without a message says "Update FILE". Commits use the real index, so a failing hook leaves files staged.
- Worktree setup scripts and their progress, sparse checkouts, automatic pulls, and the check that no agent works in a checkout before it changes.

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
- The official web client was not opened against this area. The desktop app was, for its menus and drafts.
- Linux, and projects with very many files.
