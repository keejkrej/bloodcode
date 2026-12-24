# T3 Connect, the host half (B1)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261222.6627. "The rig" is the original
relay's own code on local ports (as of 0.1.18-nightly.20261223.6701, like its clients' code), with stand-ins for the sign-in service, Cloudflare's API, its edge
and cloudflared. **Nothing here has run against production.** The last section is how to do that.

Blood's authors call its cryptography and TLS "early pre-alpha and unaudited" and advise against
using them in production. The link's keys, the signatures and every connection to the relay rest on them.

**Target: 0.1.18-nightly.20261223.6701.** Everything it changed for T3 Connect on the host is in. Its
paths, bodies and errors are those of 6627, only moved to `environmentConnectHttp.ts`. No binary of
6701 ran here: comparisons with "official" used 6627, and 6701 was read as source.

## Works on the rig

| Area | What was seen |
| --- | --- |
| In place | A home linked by the official server goes on with ours, without signing in or linking again, and back again. The same holds for a home that ours linked, and for a request to join an account that ours filed and the official server finished. Files in `userdata/secrets` have the original's names and formats. |
| One server at a time | Both servers take the home's lock, so the second does not start (exit 78). |
| A phone | The original's client library gets status, connects, exchanges its credential with a DPoP proof, opens the socket and makes RPC calls through the tunnel. |
| `t3 connect` | `login`, `link`, `publish`, `status` (text and JSON), `unlink`, `logout`, `--for`, `request status`, `request cancel`. `status` gives the official text apart from the path of the binary. Each binary unlinked a home the other had linked, and the relay forgot the machine. |
| Sign-in | By browser on port 34338 and by device code, with Ctrl+C and the change from one to the other. An expired sign-in is renewed. |
| `--for` | Approved, rejected and cancelled.The account's limit of machines is reported in the relay's words. |
| Tunnel | cloudflared is found, started, watched and restarted. Its token is in no argument, log or error. A stop took 1 to 2 seconds, also while the relay did not answer. |
| cloudflared | Downloaded once for real from GitHub. The checksum matched, and the official `t3` found the same copy. `cloud.getRelayClientStatus` and `cloud.installRelayClient` give the original's shapes. |
| Notifications | With `connect publish`, a turn that asks for approval and one that asks a question gave the same pushes as with the official server. So did finished work. |
| Private network | While linked, a server without `--host` also listens on up to four private addresses and tells clients of them (`directEndpoints`). The list was the official server's on this Mac. After an unlink the addresses closed, and sockets on them ended, within 5 seconds. |
| Device keys | The list of signed-in clients carries `proofKeyThumbprint`, the phone's own key. Revoking one session of a phone ended its other one too. |
| Device approval | In tests only: with `requireConnectDeviceApproval`, a new device waits until someone lets it in. |

### Attacks

`server/src/connect/check/attack.mjs` tries 78 cases in the relay's name to both servers:
replayed, expired, long-lived, for another machine, person, relay or purpose, signed with another
key, altered, and twelve equal ones at once. None that should fail got in, and the answers were the
official ones. `lies.mjs` brings 21 false links and link proofs, which both servers treat alike.
Links that are false are refused. A redirect from the relay is not followed. DPoP proofs are
attacked in `auth/dpop_tests.blood` and `http/bound_tests.blood`.

An unlinked server of ours opened no outside connection in 35 seconds. The macOS sandbox reported
only the provider programs it had started.

## Different on purpose

- The program says that it is unofficial in `--help`, at the start and when it asks for a sign-in.
- Of twelve equal proofs at once exactly one is accepted. The original may accept none.
- When a stopped server gives up a tunnel, ours ends the old cloudflared before it starts the next, so there is a short gap where the original overlaps them.
- `/api/hooks/…` always answers 503, because this server cannot run tasks that a webhook starts. By its source, the relay keeps such requests for up to 24 hours if the user chose that, so the official server can still take them. This was read, not run: the rig has no store for them.

## Missing

- `t3 connect mcp url`, and the sign-in for other programs that would use `/mcp` through the tunnel.
- Tasks started by webhooks, and the check of the relay's signature on a delivery.
- ML-DSA-65 keys. Blood cannot verify them, so ours never says it can. A relay that signed with nothing else would lock this server out.
- Checks of a managed policy, the history behind "always on" advice, the hint about a Tailscale exit node, and traces of requests to the relay.
- IPv6 for direct connections.

## Not verified

- Anything only production has: the real sign-in page, Cloudflare's API, edge and certificates, delivery of pushes by Apple, and the official apps. cloudflared itself was downloaded and asked for its version, but has carried no tunnel for this server.
- Enter in the browser sign-in, which would have opened a window. The background service, which the rig refuses, so `t3 up` with T3 Connect was tested with fakes only.
- The private addresses from a second device, and on Linux, where a virtual machine or cloud machine must stay closed.
- Links that stay up for days, sleep and wake, and a change of network.

## Running the checks

```
# RELAYSRC: a copy of the original source with its packages installed. Ports 48810 to 48813.
sh server/src/connect/check/setup.sh DIR RELAYSRC
server/src/connect/check/run.sh DIR HOME BINARY ARGS…     # refuses to run without the local addresses
node server/src/connect/check/attack.mjs 48812 NAME=PORT=ENVIRONMENT=USER …
node server/src/connect/check/lies.mjs NAME=PORT=TOKEN …
```

**Without `run.sh` this build talks to production**, as the official one does. A failsafe worth adding
to `tools/dev-env.sh`: set `T3CODE_RELAY_URL=https://localhost:1` unless it is set.

## Trying it against production

For the user, in person. It uses one of the free plan's three machine slots, a new home and a new
port, and leaves the T3 that runs now alone. In a new terminal that has not sourced `tools/dev-env.sh`:

```
cd /path/to/this/checkout
unset T3CODE_RELAY_URL T3CODE_CLERK_PUBLISHABLE_KEY T3CODE_HOSTED_APP_URL
export T3CODE_HOME="$HOME/t3-blood-try" T3CODE_ENVIRONMENT_MACHINE_KIND=server
mkdir -p "$T3CODE_HOME/userdata"
echo '{"environmentName":"Blood try"}' > "$T3CODE_HOME/userdata/settings.json"
~/.blood/bin/blood build server -o "$T3CODE_HOME/t3"

"$T3CODE_HOME/t3" connect link          # say yes to cloudflared, then Enter, and approve in the browser
"$T3CODE_HOME/t3" serve --port 3790 --host 127.0.0.1
```

Within a minute, `"$T3CODE_HOME/t3" connect status` in a second terminal (with the same `export`)
should say that the machine is reachable. Then open "Blood try" on the phone. It has no projects yet.
Agents started there are real and use the accounts of this Mac. For notifications, run
`"$T3CODE_HOME/t3" connect publish`, and `connect publish --disable` to end them.

To undo it, stop the server with Ctrl+C, then:

```
"$T3CODE_HOME/t3" connect logout        # must say "Revoked the relay-side environment record."
rm -rf "$HOME/t3-blood-try"
```

If `logout` could not revoke it, remove "Blood try" on the T3 Connect page of the account before
deleting the folder. Its slot is free after that. If the sign-in or the relay refuses this program
as unofficial, stop there and report it.
