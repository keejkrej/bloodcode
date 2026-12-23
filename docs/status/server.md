# Server, auth, config and CLI (B1)

State on 2026-12-23. "Official" is `t3` 0.1.18-nightly.20261222.6627. Everything below marked as
working was run on macOS (arm64), on fresh test homes. Linux was not tried.

## Works

| Area | What was checked against the official server |
| --- | --- |
| HTTP | `/`, SPA routes, assets and missing files give the same status, size and content type. The client comes from `T3CODE_CLIENT_DIR`, or `client/` beside the binary. |
| Web client | The official client loads, pairs, connects and subscribes in headless Chrome. It then waits at "Still connecting", because `orchestration.subscribeShell` belongs to the orchestration area. With a temporary canned answer for that one call it reached the welcome page. |
| Socket | Effect RPC with numeric and string ids, the Ack window, frame parts, heartbeat, interrupts. |
| RPC | `server.probe`, `getConfig`, `getSettings`, `updateSettings`, `upsertKeybinding`, `removeKeybinding`, `subscribeServerConfig`, `subscribeServerLifecycle`, `subscribeAuthAccess`, `reportClientActivity`, `setTelemetryTier` (refused as locked off). Edits to `settings.json` and `keybindings.json` by hand reach clients within a second or so. |
| Auth | 26 requests with valid, missing, forged, expired, revoked, reused and under-scoped credentials get the official statuses and bodies. `tools/auth-probe.mjs` captures them, and `web_tests.blood` replays them. |
| Shared sessions | One home was used by the official server, then ours, then the official one again. Sessions issued by each worked on the other, and one revoked by ours stayed revoked. The database passed `integrity_check`. |
| Home | Ownership lock in both directions (exit 78). A database that is not at migration 178 is refused and left byte for byte the same (exit 76). |
| Desktop | `--bootstrap-fd` with `mode: desktop`: sign-in with the app's token, and exit within about a second of the launcher going away. Tried with a script that plays the app, not with the app itself. |
| CLI | `t3 [path]`, `start`, `serve`, `pair`, `auth …`, `status`, `doctor` (inspect), `project add/remove/rename` (needs a running server), `--help`, `--version`. Output was compared line by line with the official CLI on one home. |

`--base-dir` wins over `T3CODE_HOME`, then the desktop app's home, then `~/.t3`. `pair` without
`--base-dir` inside a linked git worktree looks in that worktree's `.t3`, as the original does.

## Different on purpose

- A blank `--base-dir ""` counts as left out. The original takes it as `~/.t3`.
- `pair`, `status` and `doctor` do not suggest `t3 up`, `t3 connect`, `--tailscale` or `--fix`, which this build lacks.
- `project add` prints its error alone, without the original's stack trace.
- Invalid payloads for settings and keybindings are typed failures. The original dies with a defect.
- Unknown `/api/…` paths answer 404. The original serves the web client's page.
- Telemetry is reported as locked off. Browser traces are accepted and dropped.

## Missing

Each of these is refused with a message or an error, except where noted.

- DPoP, T3 Connect, MCP sign-in, and pairing codes for agents or linked environments. A key-bound credential is always refused.
- `--lan`, `--tailscale`, `--tailscale-serve`, `--dev-url`, `--log-websocket-events`, `--auto-bootstrap-project-from-cwd`. `T3CODE_LAN` and `T3CODE_TAILSCALE_SERVE` only print a warning.
- IPv6 listeners.
- `project` commands without a running server, and against our own server until `/api/projects` exists. `project add` does not look for nested repositories by itself, and says nothing about it.
- `doctor --fix`. `status` refuses to describe an installed background service or a T3 Connect link.
- All other commands (`up`, `connect`, `service`, `update`, `thread`, …).
- Settings that store secrets or change provider instances, and migrations of settings from old versions.
- Compression of static files, and client addresses in the session list when listening beyond loopback.
- The read from `--bootstrap-fd` has no time limit.
- `usage-host-id`, telemetry and model manifest files are not created in a new home.

## Not verified

- The real desktop and mobile apps, Linux, and long runs under load.
- The `fixtures/home` database. Only homes made for these tests were used.

## For the areas that plug in

- `server/src/rpc/areas.blood` offers RPC calls to each area's `handle`, and `server/src/http/areas.blood` does the same for `/api/…`.
- A handler that streams also gets the tag `t3.core.CANCEL` when a client drops a request or leaves.
- After load the client still asks for `orchestration.subscribeShell`, `/api/orchestration/shell`, `subscribeProjectClones`, `server.refreshProviders`, `provider.install.subscribe`, `provider.auth.subscribe` and `preview.reportProfiles`.

## Running the checks

```
blood test server && blood test wire
T3=/path/to/t3 node tools/auth-probe.mjs ORIGIN HOME     # diff the output of two servers
node server/src/cli/help.gen.mjs /path/to/official/t3    # after an update of the official CLI
```
