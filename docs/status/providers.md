# Providers, git, terminals and files (B3)

State on 2026-12-23. "Official" is `t3` 0.1.18-nightly.20261222.6627. Code: `server/src/provider`,
`server/src/vcs`, `server/src/terminal`, `server/src/files`. Everything was run on macOS (arm64), on
fresh test homes. Linux was not tried.

## Works

| Area | How it was checked |
| --- | --- |
| Codex, through `codex app-server` | Replays of recorded sessions. Real turns on `gpt-6-luna` through the whole server: a command approved, one declined, a stop while a command ran, a follow-up, and a follow-up after a restart. |
| Claude Code, through its stream-json protocol | The same list, on `claude-haiku-4-5`. |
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
node tools/agent-check.mjs PATH/TO/t3 PORT [codex|claude]     # four short real turns per provider
```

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
- Claude's usage limits. Its models are a fixed list. Some skills of Codex plugins and five Claude slash commands are not listed.
- Usage limits refresh only when providers are checked again, not after each turn.

Git:

- **Turn diffs, full-thread diffs and rewind do not reach clients.** `checkpoint.blood` captures, restores and compares checkpoints on hidden refs, with tests, but orchestration records no checkpoints and does not answer `orchestration.getTurnDiff` or `getFullThreadDiff`. Submodules and Git LFS are not treated specially.
- Pull requests: reading, linking and creating.
- Written commit messages and branch names. A commit without a message says "Update FILE". Commits use the real index, so a failing hook leaves files staged.
- Worktree setup scripts and their progress, sparse checkouts, automatic pulls, and the check that no agent works in a checkout before it changes.

Terminals: moving history from older file names, the `t3-browser` command, and closing idle ones when a thread settles.

Files:

- **Attachments and assets** (`attachments.*`, `assets.*`, `/api/attachments/…`, `/api/assets/…`). Images, file previews and project icons do not load, and nothing can be uploaded.
- `workspace.addTaskFolderRepository` and `workspace.approveLayoutCommands` fail with a typed error.
- The order of search results is our own, and differs from the original for close matches.

## Not verified

- Steering a running turn, and questions from an agent, were only checked with recorded or scripted providers. Images in messages were not checked at all.
- A git command a user asked for, such as a push, can outlive a server that is killed with SIGKILL. After SIGTERM it has two seconds to finish.
- The official web client and the desktop app were not opened against this area.
- Linux, and projects with very many files.
