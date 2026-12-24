# Plan and team contract

bloodcode reimplements T3 Code's `t3` server/CLI and desktop app in Blood. It must replace them in
place: same `~/.t3` files, same database, same flags, same wire protocol. The compatibility target is
T3 `0.1.18-nightly.20261223.6701`: database migration 181, orchestration protocol 2. Homes from migration
134 on are upgraded when the server starts. `server/schema/release/README.md` says how to follow the next release.

**The wire protocol is the seam.** The server must satisfy the official web client, and the desktop
app must work against the official server. So each side is tested against the real thing, not
against the other side's assumptions.

## References (absolute paths, read-only)

`R=/Volumes/SSD/mac-offload/workspace/personal/bloodcode/.ref`

- `$R/t3code`: original source. Contracts in `packages/contracts/src`, internals in `docs/internals`.
- `$R/blood`: Blood source, docs, `pkg/` and `apps/bterm` (a full `pkg/ui` app). Start with
  `skills/blood/SKILL.md`, then `skills/blood/references/`.
- `$R/fixtures/home`: a private copy of a real T3 home (327 threads). Copy it before writing to it.
  Its contents are personal: never quote them in code, commits, tests, logs or reports.
- `tools/oracle.sh PORT HOME`: the official server on an isolated home.
- `tools/rpc.mjs ORIGIN PAIRING_TOKEN METHOD [JSON] [--ms N]`: prints raw frames from either server.
- The official server of the target: `node server/schema/release/follow.mjs official 0.1.18-nightly.20261223.6701`
  prints the path of a checked download; `T3_OFFICIAL=PATH tools/oracle.sh PORT HOME` runs it. The status pages were
  written against 6627, which `oracle.sh` still runs by default.
- Official web client files of 6627: `/Volumes/SSD/mac-offload/.t3/runtime/versions/0.1.18-nightly.20261222.6627/client`

## What 6701 still needs

| Area | Change |
| --- | --- |
| B1 | `proofKeyThumbprint` on client sessions and the `environmentConnectHttp.ts` split; the `setProjectMcpServer` patch and the policy keys `mcpGateway` and `remote`; invalid provider instances are skipped and kept instead of the settings file being rejected |
| B2 | ~~Cleanup for `deleteOldToolCalls`, `continuation` with `resumeRunId`, `thread.background-work.settle`, `approvalBatch`, restart notes that name their run~~ |
| B3 | The Claude and Codex adapter changes; a session is opened again when its program was replaced; a rewind puts the Git index back; worktrees pruned by path and branch; `reportedPreMergeFailures` |
| B4 | `eager` MCP servers, the CommandRelay and StdioMcp changes, `childNeedsStop` without rolled-back runs, the workflow trigger query |

Strike a line when it is done. Do not claim a capability before the server does what it promises.

## Safety

1. `~/.t3` is live: the T3 server running these agents uses it. Start every shell command with
   `. tools/dev-env.sh AREA` (`b1` to `f3`). It sets `T3CODE_HOME` to an isolated home, which both
   the official T3 and ours use when `--base-dir` is missing. Never unset it, never point it or
   `--base-dir` at `~/.t3`, and never touch `~/.t3/userdata`. Your own checkout may sit under
   `~/.t3/worktrees`; working inside it is fine. For more homes, use `$T3CODE_HOME-NAME`.
2. Never run a server that executes work (ours or the official one) on a copy of the fixture. It
   could resume real threads in real checkouts. Use a fresh home; the fixture is for reads.
3. Kill only PIDs you started. Never `pkill`, `killall` or kill by name. A PID is yours only when you kept it from
   the start and the process that has it now began then: systems use numbers again, parents' numbers too, so never
   follow parent PIDs to find what to end. (On 2026-12-24 a check on Windows ended seven strangers that way.)
4. Never print or commit tokens or secrets. Real provider calls: only a trivial prompt, in a temp
   directory, on the cheapest model, a few times at most.
5. Don't push, publish, or change files outside your checkout and temp directories.
6. A check with a real provider approves only the exact command it asked for and declines every
   other request. It never runs with full access. Agents read this machine's own instructions and
   can reach its open terminals and apps: one check approved everything, and the agent typed into
   a live terminal pane. If an agent looks for terminals, sessions or apps outside the test
   folder, stop the turn.
7. `gh`, Git remotes and other tools here are signed in as a real person. Never write through them:
   no pull request, comment, review, merge, label, push, fork or issue on any real host. Read-only
   calls may touch public repositories only. Test writes against a stand-in `gh` or a local fake
   API, and local bare repositories. A test must fail closed if its stand-in is missing.
8. Nothing a person at this machine would notice: no visible windows, sound, microphone, macOS
   permission prompts, notifications, or changes to login items. Never run `launchctl` or write to
   `~/Library/LaunchAgents`. What needs one of these stays untested, and your report says so.
   Simulators and emulators are fine for M1, run through T3 Code's device tools.
9. Schedules, delegated work and agent tools start real work. Run them only on fresh homes with a
   stand-in provider; stop the server afterwards. The rules on real providers (4 and 6) still hold.
10. The user's live T3 is linked to T3 Connect. Never read, copy or use anything in
   `~/.t3/userdata/secrets`: a second server with that identity would take over the real tunnel.
   Never contact the production relay, its sign-in service or the hosted app, and never sign in.
   Tests use a local stand-in relay on a fresh home, chosen explicitly through `T3CODE_RELAY_URL`
   and the matching sign-in settings, and fail closed when those are missing. The one run against
   production is the user's, with the user present.
11. `railway` here is signed in as the user. Never run it: no project, service, variable, domain or
   deploy, and no listing of what is there. Only the lead may, and only for the throwaway project
   `homeport-test`, which the user approved on 2026-12-24; anything else needs a new yes.

## Areas

Edit only your own area. `core.blood` and `model.blood` are contracts: if one needs a change, make
the smallest additive change and list it in your report.

| Area | Owns |
|---|---|
| B1 server | `server/src/{main.blood,cli,http,rpc,auth,config}` |
| B2 orchestration | `server/src/{store,orch}`, `server/schema` |
| B3 providers | `server/src/{provider,vcs,terminal,files,pulls}` |
| B4 agent tools | `server/src/tools`: the MCP endpoint, T3's agent tools, delegated work |
| F1 client | `desktop/src/client`, `desktop/src/model` |
| F2 shell | `desktop/src/{main.blood,shell}`, `desktop/bundle` |
| F3 chat | `desktop/src/chat`, `web` |
| M1 mobile | `mobile`: the iPhone and Android apps |
| R1 relay | `relay`: the self-hosted way to reach a machine, its Railway setup |
| P1 platforms | `tools/platforms`, and small platform branches in any server area: Linux x64 and arm64, then Windows x64 |

Namespaces follow folders: `t3.orch`, `t3desktop.chat`.

**Backend entry points.** Each area exposes one function that B1 calls for every request:

`pub fn handle(tag: str, payload: str, to: t3.core.Target, out: std.sync.Sink<t3.core.Frame>, ...) -> t3.core.Reply`

It returns `.Unknown` for methods it doesn't own. An unsupported method is a typed failure or
`Unknown request tag`, never a fake success. B2 sends `ProviderCommand` to B3 and receives
`ProviderEvent`, both over channels.

**Desktop entry points.** `client` turns server traffic into `model.Data` and carries out
`model.Action`, on a worker that wakes the UI. `shell` draws the window and calls `chat.draw` for the
open thread. Views never do I/O.

## Working in Blood

- `tools/dev-env.sh` also sets `PATH` and `BLOOD_JOBS=2`. Six agents share 10 cores and 16 GB.
- Iterate with `blood test -k NAME path`, then `blood check` and `blood lint` on your area once at
  the end. Split independent slow commands and run them side by side, each with its own `--db`.
- `blood map --sig 'pkg.*'` and `blood show NAME` answer most API questions.
- Traps kill the process: use fallible operations on anything from the network, disk or a provider.
- `bsqlite` cannot open T3's database (FTS5 trigram). Use the `sqlite` package here.

## Done means

- Tests cover the behavior, with fixtures captured from the official server where one exists.
- You ran it against the real counterpart and say exactly what you saw.
- `docs/status/<area>.md` lists what works, what is missing compared with the original, and what
  you did not verify. A gap written down is fine; a hidden one is not.
