# Plan and team contract

Read the [source build and usage guide](../README.md) first. These rules apply to development and
verification. Prepare source and documentation for public `main`. Keep private builds, machine
details, personal information, credentials and machine-specific paths out of files and commits.

## Product direction

Bloodcode is an unofficial server, CLI and desktop app in Blood. It runs alongside T3 Code.
The old in-place switch and T3 Connect experiments are historical. Never install over T3 Code,
reuse its database, take over its service or redirect its command or links.

- [Identity](../wire/src/identity.blood) defines the app, `bloodcode` command, `~/.bloodcode`
  home, `BLOODCODE_HOME`, port 4773, service names, cookies and link scheme. `--base-dir` wins
  over the environment. Bloodcode must ignore `T3CODE_HOME`, which may point to a live account.
- [First start](../server/src/config/copy.blood) may read regular `settings.json`,
  `client-settings.json` and `keybindings.json` files from the usual T3 Code settings directory
  once for a fresh default home. Rebuild only allowlisted display preferences, built-in theme
  choices and validated navigation or appearance shortcuts. Skip custom homes and existing
  settings. Never import threads, projects, links, credentials, permissions, executable paths,
  provider definitions, scripts or MCP servers. Default to supervised threads. Browser control
  and preview exposure require an explicit choice.
- The desktop can run a local server or control a remote one. Each machine that runs work needs
  its own Bloodcode server and separately installed providers. Android is being staged as a client.
- For remote access, each server's [built-in connector](../server/src/way) dials out to the owner's
  relay. The operator configures a single Railway owner and registers machine public keys in advance.
  **Login with Railway** discovers these machines without asking anyone to transfer codes. Keep
  T3 Connect disabled. Test the [owner flow](../tools/desktop-relay.mjs) with local stand-ins.
- App connections and trust between servers are distinct. Seeing two machines in an app must
  never authorize an agent on one to work on the other. Such access requires a separate,
  directional grant. Report unsupported operations honestly.

## Comparisons with T3 Code

Use protocol and schema comparisons to test behavior on synthetic data. They establish only the
cases tested. The [schema reference](../server/src/store/release.blood) tracks
`0.1.18-nightly.20261223.6701`, migration 181, with upgrade fixtures back to 134.
[Orchestration protocol 2](../server/src/rpc/live.blood) is the current comparison target.
Some older [status reports](status) use build 6627. Record the versions actually compared.

- Keep reference checkouts read-only. In the T3 Code source, see `packages/contracts/src` and
  `docs/internals`. In Blood, see `skills/blood`, `pkg` and `apps/bterm`.
- See [following a release](../server/schema/release/README.md) for comparing schemas and
  obtaining a checked reference executable. Point `T3_OFFICIAL` explicitly at that executable
  when using [the oracle](../tools/oracle.sh) with a free test port and a fresh isolated home.
  Use client files from the same reference build. Keep raw [RPC frames](../tools/rpc.mjs) private.
- Check the server against the reference client and the desktop against the reference server
  where isolation permits. Test Bloodcode's own features against its own components.

### Open comparisons for build 6701

| Area | Remaining work |
| --- | --- |
| B1 | Managed policies, including `mcpGateway` and `remote`. Refuse startup when a policy is present, including in the Windows registry, until enforcement is implemented. |
| B2 | Call `Git.restore_worktree` and `Git.forget_worktree` when a thread's worktree is gone. |
| B4 | Check `eager` MCP servers, CommandRelay and StdioMcp changes, `childNeedsStop` excluding rolled-back runs, and the workflow trigger query. |

Remove an item once the behavior is verified. Advertise a capability only when it works.

## Safety

1. **Isolate every shell.** On macOS and Linux, export `BLOODCODE_HOMES` pointing to a private
   temporary directory and start each shell command with `. tools/dev-env.sh AREA` from the root.
   Use your own lowercase area name. [The script](../tools/dev-env.sh) sets `BLOODCODE_HOME`
   and `T3CODE_HOME` to separate test homes. On Windows follow the [isolation rules](WINDOWS.md)
   and set both variables to separate fresh directories. Never unset them or point either
   variable or `--base-dir` at a live home. For more homes use `$BLOODCODE_HOME-NAME`.
   A checkout under `~/.t3/worktrees` is fine. Never touch live `~/.t3/userdata`, including
   its secrets. Test the import only with a synthetic user directory.
2. Use fresh homes with invented data. Never start a server on a copy of a real home or a
   private fixture. It could resume work in real checkouts. Private fixtures are read-only.
   Never quote their contents in code, commits, logs, tests or reports.
3. Stop only processes you started and tracked from launch. Verify their identity and start
   time before signalling them. PIDs can be reused. Never follow parent PIDs to decide what
   to stop. Never use `pkill`, `killall` or terminate by name.
4. Keep tokens, pairing links and secrets out of output, logs and commits. Capture or suppress
   startup output that contains credentials. Use stand-in providers by default. Any explicitly
   authorized real provider check is limited to a few trivial prompts in a temporary directory
   on the cheapest model.
5. Keep changes in the assigned checkout and temporary directories. Do not push, publish,
   deploy, install software or change a live service as part of development checks.
6. In an authorized real provider check, approve only the exact command requested and decline
   everything else. Never grant full access. Stop the turn if an agent looks for terminals,
   sessions or apps outside the test directory.
7. Treat `gh`, Git remotes and other signed-in tools as live accounts. No writes to real hosts,
   including pull requests, comments, reviews, merges, labels, pushes, forks or issues. Limit
   read-only calls to public repositories. Test writes with a stand-in `gh`, a local fake API
   and local bare repositories. Fail closed if a stand-in is missing.
8. Keep checks invisible and silent. Avoid visible windows, sound, microphone access, OS
   permission prompts, notifications and changes to login items. Never run `launchctl` or write
   to `~/Library/LaunchAgents`. Use T3 Code's device tools for permitted simulator or emulator
   work. Record checks that require a real service manager or user interaction as unverified.
9. Schedules, delegated work and agent tools can start real work. Run these checks only in fresh
   homes with stand-in providers. Stop the test server afterwards.
10. Never contact production relays, sign-in services or hosted apps during tests. Never sign in
    to a real account. Use explicit loopback relay and sign-in fixtures. For legacy Connect tests
    set `T3CODE_RELAY_URL` and the matching sign-in settings to the stand-ins. Fail closed if
    any fixture is missing. Leave live acceptance checks to the owner.
11. Do not run the Railway CLI or inspect, create or change hosted resources. This plan grants
    no deployment or publication authority. A past trial grants no ongoing permission. Any live
    action needs explicit user authorization for that action and target in the current task.

## Areas

Edit only your own area. For shared contracts such as `core.blood` and `model.blood`, make the
smallest additive change needed and list it in your report.

| Area | Owns |
| --- | --- |
| B1 server | `server/src/{main.blood,cli,http,rpc,auth,config}` |
| B2 orchestration | `server/src/{store,orch}`, `server/schema` |
| B3 providers | `server/src/{provider,vcs,terminal,files,pulls}` |
| B4 agent tools | `server/src/tools` for MCP, agent tools and delegated work |
| F1 client | `desktop/src/client`, `desktop/src/model` |
| F2 shell | `desktop/src/{main.blood,shell}`, `desktop/bundle` |
| F3 chat | `desktop/src/chat`, `web` |
| M1 mobile | `mobile` for the phone clients |
| R1 relay | `relay` and its Railway configuration |
| P1 platforms | `tools/platforms` and small server changes for Linux x64 and arm64 and Windows x64 |

Namespaces follow folders, for example `t3.orch` and `t3desktop.chat`.

**Backend entry points.** [RPC dispatch](../server/src/rpc/areas.blood) passes each area its
request. The handler returns `.Unknown` for methods it does not own. Unsupported methods must
give a typed failure or `Unknown request tag`. B2 sends `ProviderCommand` to B3 and receives
`ProviderEvent` over channels.

**Desktop entry points.** `client` turns server traffic into `model.Data` and carries out
`model.Action` on a worker that wakes the UI. `shell` draws the window and calls `chat.draw`
for the open thread. Views never do I/O.

## Working in Blood

- The development script sets `PATH` and defaults `BLOOD_JOBS` to 2. Follow the
  [native build prerequisites](../transport/README.md) before compiling or testing.
- Iterate with `blood test -k NAME path`, then run `blood check` and `blood lint` on the
  changed area. Give concurrent commands separate stores with `--db`.
- `blood map --sig 'pkg.*'` and `blood show NAME` answer most API questions.
- Traps kill the process. Use fallible operations for network, disk and provider input.
- Use this workspace's `sqlite` package for the FTS5 trigram database.

## Done means

- Tests cover the behavior with synthetic data and reference fixtures where available.
- Report exactly what ran, against which builds, and what remains unverified. Isolation takes
  precedence over running a comparison.
- Keep the relevant [component report](status) current with working features, known gaps
  and checks that still need a user or a different platform.
