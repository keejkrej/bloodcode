# Server, auth, config and CLI (B1)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261222.6627. Everything below marked as
working was run on macOS (arm64), on fresh test homes. What was run on Linux is in `docs/PLATFORMS.md`; what was run on Windows in `docs/WINDOWS.md`, and no real `launchctl` or `systemctl` was called.

## Works

| Area | What was checked against the official server |
| --- | --- |
| HTTP | `/`, SPA routes, assets and missing files give the same status, size and content type. The client comes from `T3CODE_CLIENT_DIR`, or `client/` beside the binary. |
| Static files | The media types, `Cache-Control`, validators, 304s and `Vary` of 27 paths and 28 variations of a request are the official server's, apart from the differences below. gzip and deflate are offered. All 1108 files of the official client came back intact in both. |
| Web client | The official client loads, pairs, connects and reaches the home page in headless Chrome. See `orchestration.md` for what it shows there. |
| Socket | Effect RPC with numeric and string ids, the Ack window, frame parts, heartbeat, interrupts. |
| RPC | `server.probe`, `getConfig`, `getSettings`, `updateSettings`, `upsertKeybinding`, `removeKeybinding`, `subscribeServerConfig`, `subscribeServerLifecycle`, `subscribeAuthAccess`, `reportClientActivity`, `setTelemetryTier` (refused as locked off). Edits to `settings.json` and `keybindings.json` by hand reach clients within a second or so. |
| Provider instances | `updateSettings` creates, changes and removes Codex and Claude instances, by `providerInstanceMutation` as the official client sends it and by a whole map in `patch` as our desktop does. Settings file, secret files (name, mode 0600, content) and replies were the official server's in 11 of 15 calls. In the other four ours refuses with a typed failure that says why: a create over an existing instance (the official one refuses without a reason), two badly named inputs (it dies with a defect) and a kept value that does not exist (below). Each server then read and changed the home the other had written. Secret values showed up in no reply, subscription, log or other file. |
| MCP servers in settings | `mcpServers`, `setProjectMcpServer`, `removeProjectMcpServer` and whole project overrides. The same changes on the official 6627 and ours left the same settings, secret files (names, contents, mode 0600) and removals. 6627 has no `setProjectMcpServer`; that one follows the source of 6701 and has our tests only. |
| Settings file with errors | Entries under impossible instance names are skipped, logged, named by `doctor` and kept on every write (6701). A file that cannot be read is served as the original's careful values, such as approval for every new device, and never overwritten: checked on both servers. |
| Auth | 26 requests with valid, missing, forged, expired, revoked, reused and under-scoped credentials get the official statuses and bodies. `tools/auth-probe.mjs` captures them, and `web_tests.blood` replays them. |
| Shared sessions | One home was used by the official server, then ours, then the official one again. Sessions issued by each worked on the other, and one revoked by ours stayed revoked. The database passed `integrity_check`. |
| Home | Ownership lock in both directions (exit 78). An older database, from migration 134 on, is upgraded at the start with a copy beside it. A newer one is refused and left byte for byte the same (exit 76). |
| Desktop | `--bootstrap-fd` with `mode: desktop`: sign-in with the app's token, and exit within about a second of the launcher going away. Tried with a script that plays the app, not with the app itself. |
| `--lan` | `serve --lan`, `up --lan` and `T3CODE_LAN` listen on all IPv4 addresses, close connections from outside private networks, and print the address and pairing link the official CLI picks. The runtime record, the sign-in policy and a 401 without a login are the same. The default stays loopback. |
| Service | `t3 service install`, `uninstall`, `restart`, `status` and `t3 up`. Run end to end on macOS as a made-up user in a temporary folder, with a fake `launchctl`: install, start, pair, stop, a server that dies, a home another server holds, reinstall, uninstall. The commands recorded were in the original's order, and `plutil` accepts the plist. |
| `t3 update` | Says which build runs and how to build a newer one, exits with 1, and downloads nothing. |
| Web client's files | Sent with `nosniff`, a page also with `frame-ancestors 'none'`. A folder marked `.t3-web-client` is ours: the policy in its page's `<meta>` tag is sent as a header too, so change it there only. The official client's page keeps the short policy. `web/check.sh` passes. |
| CLI | `t3 [path]`, `start`, `serve`, `pair`, `auth …`, `status`, `doctor` (inspect), `project add/remove/rename` (needs a running server), `--help`, `--version`. Output was compared line by line with the official CLI on one home. |

`--base-dir` wins over `BLOODCODE_HOME`, then the desktop app's home, then `~/.bloodcode`. `T3CODE_HOME` is never read.
All of the program's names are in `wire/src/identity.blood`. `pair` without
`--base-dir` inside a linked git worktree looks in that worktree's `.bloodcode`.

## Different on purpose

- A blank `--base-dir ""` counts as left out. The original takes it as `~/.t3`.
- `pair`, `status` and `doctor` do not suggest `--tailscale` or `--fix`, which this build lacks.
- `t3 up` sets up the service, pairing and T3 Connect. Where the original goes on to Tailscale, it says that this build lacks it and changes nothing.
- `service install` copies this binary and its `client/` to `runtime/versions/<version>+blood.<hash>` and its launcher to `runtime/launcher-blood`. It never touches the official versions there.
- Our unit has the original's name, because only one of the two can serve a home, and the mark `T3CODE_SERVICE_BUILD=bloodcode`. A unit without the mark is described, never replaced, restarted or removed.
- Under our launcher the server listens on loopback unless `service.env` or `up --lan` says otherwise. The launcher gives a stopping server 15 seconds.
- An instance of another driver is kept as it is, and a change to one is refused. A variable that takes its value from a secret provider can be kept but not added.
- A variable sent as "value kept" that has no saved value is refused. The original saves it without a value.
- A file that keeps its name across builds has the time it was replaced in its `ETag`. The original's has only size and modification time, which a build can keep. Only files that `client/.vite/manifest.json` lists and that carry a hash are kept for good, as in the original.
- Unknown `/.well-known/…` paths answer 404.
- A request's head may have 2000 fields and 32 KiB; above that the answer is 431. The original's limit is 16 KiB. The server uses its own copy of Blood's `http` for this, see `vendor/httpd/ORIGIN.md`.
- `project add` prints its error alone, without the original's stack trace.
- Invalid payloads for settings and keybindings are typed failures. The original dies with a defect.
- Unknown `/api/…` paths answer 404. The original serves the web client's page.
- Telemetry is reported as locked off. Browser traces are accepted and dropped.

## Missing

Each of these is refused with a message or an error, except where noted.

- MCP sign-in, and pairing codes for agents or linked environments. For T3 Connect see `connect.md`.
- `--tailscale`, `--tailscale-serve`, `--dev-url`, `--log-websocket-events`, `--auto-bootstrap-project-from-cwd`. `T3CODE_TAILSCALE_SERVE` only prints a warning.
- IPv6 listeners.
- Running the self-hosted relay's connector inside the server. It is optional: `t3-relay` runs beside
  the server and needs none of this. `Setup.relay_key` is what an inner connector would send as
  `X-T3-Relay`; nothing sets it, so a request to the API, `/ws` or `/mcp` with that header gets 400.
  The web client's files do not look at it. Tested in unit tests only.
- `project` commands without a running server. `project add` does not look for nested repositories by itself, and says nothing about it.
- New in 0.1.18-nightly.20261223.6701 and not here: `policy sign`, `thread settle` and `unsettle`, `thread send --fresh`,
  and the check before an update that the running launcher can roll back safely.
- Managed policies. When an administrator's policy file or macOS configuration profile exists, `serve`, `up`,
  `pair`, `service install`, `connect link` and the other commands that start or open the server refuse with exit
  code 77, whatever the policy says. So `limits.mcpGateway`, `remote` and every other key are not carried out.
  On Windows a policy from Group Policy or Intune (registry key `HKLM\SOFTWARE\Policies\T3Tools\T3Code`) is looked
  for with `RegOpenKeyExW`, and a registry that cannot be read counts as one with a policy. Run on Windows without that
  key, and refused there by a build that looked for a key that exists. Not run with a real policy.
- `eager` of an MCP server is saved but has no effect: Claude and Codex start every server with the session. See `providers.md`.
- A provider instance under an impossible name is left out of the settings, but still stands in the list of
  providers: `parse_instances` in `server/src/provider/instance.blood` reads the file by itself.
- `doctor --fix`. The repair also prunes the event log and rebuilds the message search, whose rules belong to `server/src/orch`.
- `t3 thread`, which the original runs over its MCP orchestrator. Other commands that `t3 --help` lists and this page does not are refused too.
- `service protect` on Linux (`docs/WINDOWS.md` lists what is missing on Windows, where the service has not run yet). Updating a service from a client.
- zstd and br. Clients that prefer them get gzip, about 7% larger than zstd for the main script.
- New credentials other than those of provider instances and MCP servers are refused.
- Migrations of settings from old versions, and client addresses in the session list when listening beyond loopback.
- The read from `--bootstrap-fd` has no time limit.
- `usage-host-id`, telemetry and model manifest files are not created in a new home.

## Not verified

- The refusal under a managed policy with a policy at its real place, which needs an administrator. Tests use a file elsewhere.
- The real desktop and mobile apps, Windows, and runs of hours under load.
- The service with a real `launchctl` or `systemctl`: that launchd starts it at login and again after a crash, that a restart from inside the service survives, and that `up` replaces a running one. The systemd unit is only compared as text in tests.
- `--lan` from a second device. The check that closes public addresses is tested on its own, not with a real public caller.
- A provider that runs with an instance's saved secret.
- The `fixtures/home` database. Only homes made for these tests were used.

## For the areas that plug in

- `server/src/rpc/areas.blood` offers RPC calls to each area's `handle`, and `server/src/http/areas.blood` does the same for `/api/…`.
- A handler that streams also gets the tag `t3.core.CANCEL` when a client drops a request or leaves.
- After load the client still asks for `subscribeProjectClones`, `server.refreshProviders`, `provider.install.subscribe`, `provider.auth.subscribe` and `preview.reportProfiles`.
- `t3-relay` runs beside the server and relies on: `pid`, `port` and `serverVersion` in
  `userdata/server-runtime.json`; `credential` in what `t3 auth pairing create --json --ttl 5m
  --label X --base-dir DIR` prints; and requests that arrive from 127.0.0.1 with the public name as
  Host and `X-Forwarded-For/-Host/-Proto`, which are listed under the forwarded address, IPv4 or IPv6.

## Running the checks

```
blood test server && blood test wire     # no test calls the real launchctl or systemctl
T3=/path/to/t3 node tools/auth-probe.mjs ORIGIN HOME     # diff the output of two servers
node server/src/cli/help.gen.mjs /path/to/official/t3    # after an update of the official CLI
```
