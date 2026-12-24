# Agent tools and delegated work (B4)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261222.6627. Code: `server/src/tools`, with
the engine's part in `server/src/orch/delegated.blood` and `agent_threads.blood`. Everything ran on
macOS (arm64), on fresh test homes. Linux was not tried.

The server offers its agents an MCP endpoint at `/mcp`. Each provider process gets a credential of its
own when it starts, handed over in its config (Codex) or on its stdin (Claude), never in the user's own
config files. It stands for one thread and ends with the process.

## Works

| Area | How it was checked |
| --- | --- |
| The endpoint: protocol versions, sessions, cancelling, errors | `protocol.mjs`, as part of `compare.mjs`: the same requests to both servers |
| `delegate_task`, `task_status`, `task_cancel`, `orchestrator_capabilities` | `work.mjs`: a stand-in agent delegates, is asked a question, gets the result, is woken, cancels, and all of it again across a restart. `compare.mjs`: answers against the official server |
| Thread tools, `create_threads`, `send_to_user`, projects, worktrees, waiting requests | `compare.mjs`: 247 answers, every difference named in the script |
| Scheduled tasks | The same script, and `attack.mjs` for their limits |
| Pull requests, checks, watching, issues | `pulls.mjs`: both servers against the same stand-in GitHub. Answers and what is sent to GitHub are alike, each change sent once. No real host was written to |
| The app's browser (`preview_*`) | `browser.mjs`: a stand-in app over the real socket. `window.mjs`: an agent of our server in the real panel of our app, in a hidden window: open, wait, snapshot, click, type, keys, script, close |
| T3 Code's instructions for the agent | Compared with the official ones; a test checks that they name only listed tools |
| Real Claude Code | Two turns on `claude-haiku-4-5`: it found `t3_project_list`, called it and named the project |
| Real Codex | It loads all 38 tools offered in such a thread (asked through its app-server, without a model). See "Not verified" |

## Security

`attack.mjs` tries to break each of these, and unit tests repeat most.

- The endpoint refuses other origins, hosts that are not loopback, and unknown, ended or idle
  credentials. A session belongs to the credential that opened it.
- Reading needs the caller's thread. Changing needs a caller whose turn is running, and a target whose
  permissions are no wider than the caller's. The engine checks again in the transaction that changes it.
- A child, a new thread or a schedule never gets wider permissions than who asked for it.
- An agent cannot answer approvals at all, nor questions in its own thread. It cannot send `/logout`,
  nor set a script that decides whether a schedule runs.
- Changing projects, and running a schedule at once, need a thread with full access.
- Limits: children three deep, 16 open tasks for a thread, 32 for a whole family.
- The browser is offered only while the user's switch for it is on, and turning it off counts at once.

## Different on purpose

- The limits above; the original has none on number.
- At most 12 calls wait at once. A 13th wait answers that its time is up, and a tool that needs GitHub or
  the browser says that nothing was done.
- A result wakes its parent with a turn of its own and does not steer a running one.
- Work that ran when the server stopped is reported as interrupted. It does not go on by itself.
- Arguments that do nothing here are left out of the listed schemas.
- Pull request and issue tools appear only for a project on github.com, `preview_*` only while an app is
  connected that can do them. An agent that keeps its first tool list sees them in its next process.
- Watching is not offered to delegated threads, as in the original.
- Pushing for `pull_request_create` never runs the repository's hooks; the answer says so.
- Some failures have clearer words, for example for a provider that is missing.

## Missing

- Tools: `create_issue`, `comment_on_issue`, `set_issue_state`; `t3_thread_group`; cloning projects,
  worktree handoff, attachments, workflows; pull request guides; previews of HTML; in the browser hover, select, drag,
  upload, dialogs, resizing, appearance and recordings. Also what the task left out: devices, home
  widgets, T3 Connect, other machines, secrets.
- Stacked and private pull requests, artifacts of a run, and hosts other than github.com.
- Schedules started by a webhook, which need T3 Connect.
- Going on with work after a restart (needs the orchestration part).

## Not verified

- A completed tool call by real Codex. Its two allowed turns reached the endpoint but went for tools other
  than the one named (`t3_thread_wait`, then `delegate_task`, which was declined), so both were stopped.
- A real agent that delegates, or uses a browser, pull requests or schedules.
- Reads and writes on the real GitHub through these tools.
- `--lan`: the endpoint cannot see who calls, and relies on the host, the origin and the credential.
- Linux.

## Running the checks

```
blood test server/src/tools
cd server/src/tools/check           # each takes up to two minutes; give each its own port
node compare.mjs T3 [4471]          # every tool, against the official server
node attack.mjs T3 [4431]           # tries to break the rules
node work.mjs T3 [4441]             # delegated work from start to end, and a restart
node pulls.mjs T3 [4481]            # pull requests and issues, on a stand-in GitHub
node browser.mjs T3 [4501]          # the browser tools, with a stand-in app
node window.mjs T3 APP [4521]       # the same with the real app, in a hidden window (Mac)
node tools/agent-check.mjs T3 PORT claude tools    # from the top folder: one real turn
```

All but the last use stand-in agents (`stand-in.mjs`), and no real one can start. The tool list is made by
`node server/src/tools/catalog.gen.mjs CAPTURE.json` from what the official server answers, which
`node pulls.mjs --tools CAPTURE.json` writes.
