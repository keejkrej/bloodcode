# Agent tools and delegated work (B4)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261223.6701. Code: `server/src/tools` and
`server/src/peers`, with the engine's part in `server/src/orch/{delegated,agent_threads,links,imported}.blood`
and the called side of links in `server/src/{auth,http}/links.blood`. Everything ran on macOS (arm64), on
fresh test homes. Linux was not tried.

The server offers its agents an MCP endpoint at `/mcp`. Each provider process gets a credential of its
own when it starts, handed over in its config (Codex) or on its stdin (Claude), never in the user's own
config files. It stands for one thread and ends with the process.

## Works

| Area | How it was checked |
| --- | --- |
| The endpoint: protocol versions, sessions, cancelling, errors | `protocol.mjs`, as part of `compare.mjs`: the same requests to both servers |
| `delegate_task`, `task_status`, `task_cancel`, `orchestrator_capabilities` | `work.mjs`: a stand-in agent delegates, is asked a question, gets the result, is woken, cancels, and all of it again across a restart. `compare.mjs`: answers against the official server |
| Thread tools, `create_threads`, `send_to_user`, projects, worktrees, waiting requests | `compare.mjs`: 286 answers, every difference named in the script |
| Scheduled tasks | The same script, and `attack.mjs` for their limits |
| Pull requests, checks, watching, issues | `pulls.mjs`: both servers against the same stand-in GitHub. Answers and what is sent to GitHub are alike, each change sent once. No real host was written to |
| [Browser previews](#local-browser-previews) | The server checks use a stand-in panel. An earlier `window.mjs` run in a hidden Mac window covered opening a page, waiting, snapshots, clicks, typing, keys, scripts and closing the tab. |
| Work that a restart cuts goes on by itself, in a child here and on a linked machine, and the parent hears of it once | `work.mjs`; `errands.mjs` for linked machines; `server/schema/oracle/restart-tasks.mjs` against the official server. `docs/status/orchestration.md` describes the engine's part |
| `t3_thread_wait` holds on while cut work is about to go on, also for the minute before a prompt that no agent took is sent again | `waits.mjs`: the same answers as the official server |
| Links between machines | See their own section below |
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
- Turning off **Agent browser access** takes effect on the next call.

## Local browser previews

**Agent browser access** is off by default. A project can override the global setting.
The [server](../../server/src/tools/browser.blood) offers only operations advertised by a
connected local desktop panel for this environment. A machine link grants no browser access.

| Server tool | Additional operations |
| --- | --- |
| `preview_act` | `hover`, `select` up to 100 values, `drag` and `upload` up to 20 files. |
| `preview_dialog` | Answer a page dialog. HTTP sign-in stays with the user. |
| `preview_resize`, `preview_set_appearance` | Resize the viewport or change the tab's color scheme. |
| `preview_recording_start`, `preview_recording_stop` | Record only on request. The thread can stop its own recording on the same tab and receive a local MP4 path and metadata for a file up to 50 MiB. |

Upload only regular files the user authorized. The server checks that each file stays inside
the thread's project folder before and after resolving links.

The preview run passed 10 tests. The [socket check](../../server/src/tools/check/browser.mjs)
passed 135 assertions with stand-in agents and a stand-in panel. To repeat the socket check,
set `BLOODCODE` to an isolated server executable and run
`node browser.mjs "$BLOODCODE" 4501` from `server/src/tools/check`.

## Links between machines: what they need

Bloodcode allows local delegation during a live provider turn. The turn must belong to the current
run and attempt. A child keeps the thread's tool and skill restrictions. No account or machine link is
needed for work on the same machine.

Work on another machine requires an explicit one-way link. Signing in to Railway or discovering an
environment does not grant that access. Both servers check `linkedEnvironmentsEnabled` and the
relevant project's settings. The preference defaults to enabled, as in the desktop app. A project can
turn linking off even when the server allows it. Turning it off pauses collection of remote results.
Turning it back on resumes collection if the link is still valid. Removing a link ends the affected
waits and streams. A replacement link cannot receive replies held under the previous grant.

### Credentials

A link goes one way. The machine that calls holds the key; the machine that is called decides what
the key allows and can take it back. Two machines that use each other have two links.

- **On the calling machine**: a row in `peer_environment_links` (address list, access, end, last
  contact, last error) and the key itself in the secret `peer-link-<32 hex digits>`. The row only
  names the secret. Linking the same machine again replaces both and revokes the old key.
- **On the called machine** a dedicated link session (`mcp-client`, a bearer token) for the client
  `t3code-peer-link`. It lasts 30 days and is renewed while it is used. It opens `/mcp`,
  the thread readings under `/api/links/thread` and `POST /api/peer-link/client-pairing`, and nothing else:
  no WebSocket, no files, no settings page.
- **How the key is made**: the user creates a pairing code on the called machine that is meant for a
  link and carries the access. The calling machine registers at `/oauth/mcp/register`, trades the code
  at `/oauth/mcp/decision` and fetches the key at `/oauth/mcp/token` (PKCE, once, within 60 seconds).
  A code that signs in an app does not link, and a link's code does not sign in an app.

| Access | Scopes of the session | What agents over there may do here |
| --- | --- | --- |
| `read-only` | read | read threads and projects |
| `approval-required`, `auto-accept-edits`, `auto` | read, operate | start threads up to that mode, and change only what the same link started |
| `full-access` | read, operate, settings, source control | what an agent with full access may do here |

The calling thread can lower the effective grant on every call (`T3-Mode-Limit`). Both servers check
the tool and requested action against that grant. Below full access, `linkOrigin` marks the new thread
and its descendants, including when a limited caller uses a full-access link. Marked agents stay in
their project, cannot change the owner's threads or settings, and cannot use this machine's other links.
When a linked launch omits its mode, the project default applies up to the caller's limit. An absent
or unrecognized default requires approval even on a full-access link.
The owner may pair an app or request a new link code through a full-access link. Neither operation
is an agent tool.

### How a machine is reached

Addresses come from the user with the pairing code, or from T3 Connect's list of the user's machines.
Allowed are `https`, and `http` only to loopback and Tailscale addresses. Before the key is sent, the
address must answer `/.well-known/t3/environment` with the id the link was made for; redirects are not
followed. Several addresses are tried side by side. `https` goes through the system's `curl`, as all of this
server's encryption does (see `connect.md`); without `curl` such an address does not answer. T3 Connect is only one more `https` address: the
relay forwards the same `/mcp`, and the key is still the link's own.

Both sides must advertise `peerLinks`, `mcpModeLimitHeader` and `linkFence`. Before sending a link
code, Bloodcode also checks for `peerLinkPairingCodes`. An address suggested for another machine
must match the chosen environment ID and must not point back to this machine.

### When the other side is away or restarts

- A call fails with a sentence that names the machine. Nothing is queued for later.
- A key that was revoked or has run out is refused with 401. The link then counts as expired until the
  user links again. A late refusal for an older key cannot expire its replacement. If the calling
  server cannot save the expiry, it remembers it in memory and retries the write when it next reads
  that key. A restart before the write succeeds leaves the peer to refuse that key again.
- A stream checks its grant again before writing queued data, including its final message.
- When the machine that is called cannot check the key, because its disk is full or its database busy, ours
  answers 503. A caller takes that for a machine that is away and asks again. The official server answers
  401 there too, and work given to it then ends as failed.
- MCP sessions are lost when the other side restarts. A 404 opens a new one and the call is sent again,
  once.
- Work given to a linked machine is an ordinary thread there, so it goes on while this side is away.
  Here the task stands in the parent with `remoteChild`. A follower waits for it with `t3_thread_wait`,
  tries again after 2 seconds and then ever more slowly up to 5 minutes, and after a restart starts
  again from what is stored. The result wakes the parent exactly like that of a child here.
- A stop that did not arrive stays owed and is sent until it does.
- Only a final answer ends the task as failed: the link was forgotten, revoked or has run out, or the
  thread there is gone.

### Moving a thread

`t3_thread_handoff` only asks: it shows a card, and the user decides. The calling server packs the
commits that no remote has and the uncommitted files into one Git bundle (at most 50 MB), uploads it
with `t3_attachment_prepare_upload` and calls `t3_thread_import` there, which only links may call. The
conversation goes along (at most 2,000 messages and 4 MB of text). The thread's mode is lowered to the
link's access. What is asked and how far it got is stored before each step, so a restart goes on from
there and the same thread is never made twice.

The receiver rechecks the grant while waiting, after unpacking and when storing the thread. If the
sender loses the acknowledgement and the user links again, an authorized read of the exact destination
thread in the expected project can confirm its arrival. The new session does not take ownership or
repeat the first turn.

The receiver limits the bundle to 50 MiB and checks the snapshot before creating a worktree.
Its files may total at most 256 MiB across 100,000 paths, counting every copy of a shared blob.
For a limited link, a submodule's URL must match that path in the receiver's HEAD or local Git
configuration. Only those top-level submodules are initialized. The sender's branch cannot grant
permission to fetch from a new address.

### Files that a linked machine sent

A folder can name programs: Git hooks and filters, Claude Code's `.claude/settings.json` and `.mcp.json`,
Codex's `.codex/config.toml`. A link below full access may bring files here, by moving a thread or by
starting one on a branch, but must not start programs with them. So in such a folder:

- Claude gets `--setting-sources user`, and Codex is told that the project is untrusted. The person's own
  settings still count; the folder's settings, its project skills and Claude's `CLAUDE.md` there do not. The
  thread says so in one line.
- This server's own Git calls run no hook and no configured filter there, so files of Git LFS stay pointers.
- The rule belongs to the folder: it holds after a restart, for another link's message, and for a thread of
  yours that you start in it. It ends when you give the thread that came over the link full access.
- An agent whose launch arguments name a file by a relative path is not started there, and says why.

The server's own Git calls (checkpoints, status, diffs, making and removing worktrees for agents) run no
hooks anywhere. Hooks run for what you ask for yourself: commit, push, pull, switching a branch, a
worktree for your own thread.

**Still open:**

- A caller with full access on a full-access link may start programs in that folder.
- Hooks named in your own Git settings (`hook.<name>.command`) still run in your own checkouts.
- When you push or pull in a sent folder yourself, a relative path in your `core.sshCommand` or credential
  helper would be looked up there.
- What the agent itself runs is governed by its mode, as always. A link may also move a branch forward by
  fetching, as in the official server.

### A linked machine that lies

An answer from there is at most 16 MB. For one result at most 500 pages of a thread and 100 pieces of its
text (2 million characters) are read, in at most two minutes, and only while each answer gets further.
Cancelling the task or removing the link stops that at once. A list of projects ends after 100 pages.

## Links between machines: what is built

The comparison scripts use four pairs of fresh servers on loopback. The standalone checks below
use only Bloodcode, fresh homes and local stand-ins.

| Part | Check |
| --- | --- |
| Signing a machine in, renewing and revoking its key, and every refusal there | `blood test server/src/http`, `links.mjs` |
| Live turns, both projects' preferences, reduced grants, dedicated link codes and held replies | `permissions.mjs` |
| What a linked machine may do here, for each access, and the limits it cannot pass | `links.mjs`, compared with the official server |
| Linking, unlinking, listing and naming machines, by agents, by the app and through a card | `cards.mjs`, `peers.mjs` |
| `environmentId` on the thread, project and schedule tools | `peers.mjs` |
| Delegating to a linked machine: result, failure, questions, cancel, follow-up, restarts, a lost link | `errands.mjs` |
| Moving a thread there and back (`t3_thread_handoff`, and the app's own calls) | `moves.mjs`, also with answers lost on the way and restarts in the middle |
| Re-pairing after a lost import acknowledgement, revocation while queued and rollback during checkout | `handoff.mjs` |
| Sent files start no program: both agents, hooks, filters, a restart, another thread there | `sent.mjs`, and `blood test server/src/vcs` |
| Bounded results, concurrent streams, failed writes, temporary outages and stale refusals | `faults.mjs` |
| Addresses by `https`: certificates, IPv6, long and binary requests, a thread as it goes on | `https.mjs`, with a TLS proxy and a certificate made for it |
| Reading a thread over a link as it goes on, and pairing an app with a linked machine | `reads.mjs` |

**Where the secrets are.** The calling side keeps its key only in Bloodcode's secret store
(`peer-link-<32 hex digits>`, mode 0600). The called side stores a hash. No key, code or secret name is
in an answer, an event or a log; `links.mjs`, `peers.mjs` and `cards.mjs` search for them.

**Different from the official server:**

- Only a code made for a link can link a machine. The official server also takes an ordinary code with
  enough rights.
- At most 24 calls wait at once, and 8 of those places are kept for the agents of this machine. A linked
  machine that finds none is told to try again in a moment.
- A task over there ends as soon as its link is removed here. The official server notices after up to ten
  minutes.
- Moving takes project threads with a Git checkout. Scratch threads and task folders stay. Submodules
  must be clean, with their commit on a remote.
- A thread read over a link is sent in full. The official server can leave out what the reader already
  has; ours ignores those wishes, which the protocol allows.
- `t3_environment_read` says nothing about how busy the other machine is.

**Not verified:** a link over T3 Connect or Tailscale, a link between two real machines, and the official
app talking to our server about links.

## Different on purpose

- The limits above; the original has none on number.
- At most 24 calls wait at once. One more answers that its time is up, and a tool that needs GitHub or
  the browser says that nothing was done.
- A result wakes its parent with a turn of its own and does not steer a running one.
- Arguments that do nothing here are left out of the listed schemas.
- Pull request and issue tools appear only for a project on github.com, `preview_*` only while an app is
  connected that can do them. An agent that keeps its first tool list sees them in its next process.
- Watching is not offered to delegated threads, as in the original.
- Pushing for `pull_request_create` never runs the repository's hooks; the answer says so.
- Some failures have clearer words, for example for a provider that is missing.

## Missing

- `create_issue`, `comment_on_issue`, `set_issue_state`, `t3_thread_group`, cloning projects,
  worktree handoff, sending attachments, workflows, pull request guides and HTML previews.
- Devices, home widgets, T3 Connect and secrets were outside this work.
- Stacked and private pull requests, artifacts of a run, and hosts other than github.com.
- Schedules started by a webhook, which need T3 Connect.

## Not verified

- The [native window check](../../server/src/tools/check/window.mjs) checks whether the panel advertises
  the nine [additional preview operations](#local-browser-previews). The updated check and the
  operations themselves still need a run with the native panel.
- A completed tool call by real Codex. Its two allowed turns reached the endpoint but went for tools other
  than the one named (`t3_thread_wait`, then `delegate_task`, which was declined), so both were stopped.
- A real agent that delegates, or uses a browser, pull requests or schedules.
- Reads and writes on the real GitHub through these tools.
- `--lan`: the endpoint cannot see who calls, and relies on the host, the origin and the credential.
- Linux.

## Running the checks

For offline checks, point `BLOODCODE` to an isolated build and run each check separately from
`server/src/tools/check`. The two-machine checks also use the next port. The HTTPS check uses four
more ports and needs OpenSSL. Its loopback proxy uses TLS 1.2 on macOS for system curl compatibility.
The handoff and pull-request fixtures use local Git repositories.

```
node work.mjs "$BLOODCODE" 4441
node permissions.mjs "$BLOODCODE" 4691
node errands.mjs "$BLOODCODE" 4621 --local
node sent.mjs "$BLOODCODE" 4661
node faults.mjs "$BLOODCODE" 4671
node handoff.mjs "$BLOODCODE" 4698
node https.mjs "$BLOODCODE" 4681
node local-pulls.mjs "$BLOODCODE" 4481
```

For reference comparisons, set `T3_OFFICIAL` explicitly to an isolated reference binary.

```
blood test server/src/tools
cd server/src/tools/check           # each takes up to two minutes; give each its own port
node compare.mjs T3 [4471]          # every tool, against the official server
node attack.mjs T3 [4431]           # tries to break the rules
node work.mjs T3 [4441]             # delegated work from start to end, and a restart
node waits.mjs T3 [4651]            # waiting for work that a restart cut
node pulls.mjs T3 [4481]            # pull requests and issues, on a stand-in GitHub
node browser.mjs "$BLOODCODE" 4501 --compare  # compare schemas and rejected requests
node links.mjs T3 [4491]            # what a linked machine may do here
node peers.mjs T3; node cards.mjs T3; node errands.mjs T3; node reads.mjs T3    # pairs of servers
node sent.mjs T3; node faults.mjs T3; node https.mjs T3    # ours only: sent files, a machine that lies or fails, https
node moves.mjs T3 PORT whole        # moving threads; then the same with `broken`
node tools/agent-check.mjs T3 PORT claude tools    # from the top folder: one real turn
```

Name the official program in `T3_OFFICIAL`. All but the last use stand-in agents (`stand-in.mjs`), and no real one can start. The tool list is made by
`node server/src/tools/catalog.gen.mjs CAPTURE.json` from what the official server answers, which
`node pulls.mjs --tools CAPTURE.json` writes.
