# Bloodcode relay

See [Host a Bloodcode relay](../SELF_HOSTING.md) for deployment and recovery.
This page describes the protocol, regression checks and earlier measurements.

## Production path

A Bloodcode server opens one outbound WebSocket to the relay, proves its
registered Ed25519 key and pins the relay identity after its first successful
connection. The relay maps each authenticated machine to a separate hostname.
The public key list is imported once per key. A dashboard removal survives a
restart with an old configuration. The standalone connector and its code-based
link flow exist for local compatibility tests. Hosted machines join through
`bloodcode relay` with preauthorized keys.

The dashboard accepts only the configured Railway subject. The browser
authorization uses an independent cookie, state, nonce and S256 PKCE. The
server verifies the signed ID token against the pinned issuer, client and
published ES256 keys. The login queue has 64 slots. The three issuer requests
share a ten-second deadline and each response is limited to 128 KiB. Shutdown
discards queued sign-ins and stops before the next request. An in-progress
network call must return before shutdown completes. The dashboard's secure,
host-only session lasts 30 days.

HTTP and WebSockets to a machine share its tunnel. Each stream has a separate
flow-control window, from 64 KiB to 1 MiB, with a combined budget of 24 MiB.
Sockets take priority over file transfers. Visitor limits make stalled uploads
and unanswered requests yield before established sockets. The connector
forwards the public origin to keep a request from acquiring loopback privileges.

## Open all in a browser

The hub loads one verified, versioned web client from `RELAY_FLEET_DIR/fleet.bundle`
at startup. Both Dockerfiles set the directory to a root-owned path outside the
data volume. Only an authenticated dashboard session can load the page and its
assets at `/-relay/fleet/`. Its content security policy limits scripts to this
origin and connections to the registered machines. Connected machines never
supply assets for the dashboard.

The client sends `X-Bloodcode-Fleet: 1` on all API calls. A same-origin
`GET /-relay/fleet/machines` returns the native roster plus a session-specific
`csrf` value and `sessionExpiresAt`, the absolute expiry in Unix milliseconds.
A roster refresh does not extend the session. Clear protected content at that
time, including after a disconnected browser resumes. The following form
requests also require a matching
`X-Bloodcode-CSRF` header and the exact dashboard origin.

- `POST /-relay/fleet/machines/<id>/connect` requires `dpop_jkt` and accepts a
  pending approval `ticket`. The hub registers the grant against the browser
  session before forwarding it. The machine verifies possession of the key
  when exchanging the grant.
- `POST /-relay/fleet/sign-out` clears the cookie and revokes that browser's
  machine access. A successful response has status 204.

Machine requests omit browser credentials and use DPoP. For WebSocket upgrades,
the client offers `bloodcode.rpc.v1`, a `ticket.` prefix followed by an unpadded
base64url ticket, and a `dpop.` prefix followed by the proof. Only the protocol
name may be echoed. Secrets stay out of request URLs.

## Native API

The following paths are relative to `https://<dashboard>/-relay/app`.

| Request | Behaviour |
| --- | --- |
| `GET /about` | Protocol version |
| `GET /authorize` | Open the browser at this URL with `client_id=bloodcode`, `response_type=code`, S256 challenge, `state`, `redirect_uri`, `device` and `dpop_jkt`. |
| `POST /token` | Exchange the single-use authorization code with its verifier or renew with a token exchange and a fresh DPoP proof. |
| `GET /machines` | Return the list, revision and account. Use `?after=<revision>` to wait for changes. |
| `POST /machines/<id>/connect` | Record a grant and ask the authenticated machine for a short-lived sign-in bound to the app's public key. |
| `GET /feed` | Authenticated WebSocket for all machines. |
| `POST /sign-out` | End this device and its grants. |

The browser returns to `bloodcode://signin` or `http://127.0.0.1:<port>/back`.
This is separate from Railway's fixed `/signin/callback` on the relay.
A native sign-in never implicitly signs in its browser. The app code lasts
60 seconds. The one-hour token stays tied to a P-256 device key, and renewal
requires proof from that key and an active device within the 90-day inactivity
limit. Proofs name the HTTP method and exact HTTPS URL without query or fragment.
Protected API calls also bind the proof to the access token. The relay remembers
spent proof identifiers across restarts and refuses new ones if it cannot record
them safely.

An expired access token returns `401 expired`, including when the token
expires during a long poll. The app can renew it. A revoked or unknown
device returns `401 signed_out`. A temporary failure to sign or verify the
token returns `503 temporarily_unavailable`. Keep the credentials and retry
with a new proof.

### Notifications

Open `wss://<dashboard>/-relay/app/feed?after=<seq>` with the same authorization
headers as the API. Sign the HTTPS URL without the query. A fresh connection
gets a `hello` snapshot. A reconnect with a valid cursor gets a `hello` at that
cursor, missed events, then a current `hello`. The open-item list in the final
snapshot is authoritative. A stale cursor or a relay restart yields a fresh
snapshot. Any gap, including an event from a removed machine at the end of
a requested replay, also resets the cursor with a single current snapshot. The
last 256 events stay in memory.

```json
{"t":"hello","seq":10,"machines":[],"open":[]}
```

```json
{"t":"thread","seq":11,"machine":"<id>","thread":"<thread-id>","what":"asks","at":1700000000000}
```

Each open item is a pair of `machine` and `thread`. A thread event contains an
opaque thread ID, `asks`, `clear`, `done` or `failed`, and the Unix time in
milliseconds. Thread titles and message contents never enter the feed. A
machine may send up to 128 open items and 64 changes per batch. Only its
current authenticated tunnel can publish. The relay limits feed sockets to
two per device, sixteen overall and 8 MiB of queued output per socket. Clients
answer pings and reconnect with a renewed proof when the token expires.

### Sign-out and recovery

The hub persists device records before issuing tokens and records machine
grants before requesting credentials. Browser **Open** uses a tracked browser
ID. Revoking a device or dashboard session marks its grants ended in the same
database transaction. The hub blocks the machine until it acknowledges the
pending revocations. That rule also applies on reconnect and after a relay
restart. The server closes live streams, downloads and pending socket upgrades.
Other signed-in clients may need to reconnect.

Changing the configured owner, client, issuer, origin or session signing key
invalidates sessions and schedules their grants for removal. A machine that is
offline cannot apply a revocation until it returns. A local session established
independently of the relay remains under that machine's own controls.

## Local verification

Use isolated homes as specified in [PLAN.md](../PLAN.md), a built relay and a
matching Bloodcode server with its client files. These checks use synthetic
keys and a signed loopback identity provider. The CLI and network tests run
without production credentials, real providers or a live Railway deployment.

```sh
blood test relay/src
blood test relay/shared
node relay/check/context.mjs
node relay/check/oidc.mjs out/t3-relay
node relay/check/shutdown.mjs out/t3-relay
node relay/check/app.mjs out/t3-relay
node relay/check/provision.mjs out/t3-relay
node relay/check/feed.mjs out/t3-relay
node relay/check/browser.mjs out/t3-relay out/bloodcode
node relay/check/fleet.mjs out/t3-relay out/bloodcode
node relay/check/integrated.mjs out/t3-relay out/bloodcode
node server/src/way/check.mjs out/bloodcode out/t3-relay --feed
node relay/check/chat.mjs out/t3-relay out/bloodcode --embedded
```

- `context` checks the source and prebuilt allowlists, links, stale binaries
  and failed replacement builds in a temporary Git repository.
- `oidc` covers configuration failures, signature and claim checks, one-use
  state, browser binding, key rollover and rejection of other subjects.
- `shutdown` delays discovery and token exchange to check the shared deadline
  and stops a relay with pending sign-ins.
- `app`, `provision` and `feed` cover proof replay, key restrictions,
  removal, reconnect, event order and bounded admission.
- `browser` covers browser grants, session expiry, owner rotation and restart.
- `fleet` checks the trusted asset boundary, cross-origin restrictions, WebSocket
  protocols and four simultaneous machine sessions. Pass `relay/dist` as its
  last argument to check a real release bundle instead of the small fixture.
- `integrated` uses four real server processes with fresh homes and exercises
  grant exchange, sign-out and offline recovery. Before removing an online
  and a stopped machine, it records a real session and an unspent grant and
  supplies an approval for the test key in each isolated database. It checks
  the same rows after removal, including after a reconnect with a stale list.
  The server's `--feed` check exercises real notification transitions with a
  stand-in provider.
- `chat --embedded` verifies 50 MB each way alongside a streamed answer,
  reconnect, process restart, payload integrity and revocation during a
  download. The additional `relay/check.sh` cases include the local compatibility
  connector, traffic pressure, protocol validation and simulated network delay.

## Measurements and limits

Three local Apple silicon development runs on 2026-12-24 used the embedded
connector, an isolated server and a synthetic provider. All three completed
both 50 MB transfers intact and resumed after restarting the relay.

| Run | Upload | Download | Answer age, median / worst alone | Answer age during transfers | Reconnect after restart |
| --- | --- | --- | --- | --- | --- |
| 1 | 864 ms | 720 ms | 201 / 413 ms | 205 / 412 ms | 544 ms |
| 2 | 491 ms | 633 ms | 197 / 407 ms | 205 / 407 ms | 456 ms |
| 3 | 663 ms | 1570 ms | 194 / 405 ms | 219 / 429 ms | 657 ms |

These are local timing samples from development builds before the native TLS
integration. They do not predict production performance. Earlier intermittent
post-upload failure and one-to-two-second delays did not recur in those runs.
Their cause remains unconfirmed.

Earlier tests on a different deployment used the standalone connector and
shared-host test flow. Revision `257a947` achieved 12–15 Mbit/s and a later
run with `5b206d1` achieved 7 Mbit/s up and 10 Mbit/s down. The local
`far.mjs` simulation used a 37 Mbit/s upload, 54 Mbit/s download and 35 ms to
the edge. In those historical runs, jitter reduced throughput and 0.1% packet
loss yielded 6–19 Mbit/s. These observations cannot establish the cause of the
remote results. The old `online.mjs` harness assumes a local-test authentication
mode and is unsuitable for an owner-only deployment.

The current relay trusts the hosting service and TLS edge. It has no
machine-to-app end-to-end encryption, multi-user access control or persistent
notification history. A signed local test cannot validate a real login,
the selected domain's certificate or the production network.
