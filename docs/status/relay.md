# Relay (R1)

State on 2026-12-24. `relay/` holds one program, `t3-relay`: `serve` is the relay with its dashboard,
the other commands are the connector on each machine. `docs/SELF_HOSTING.md` is the guide for the
person who runs it. Nothing was deployed, and no Railway service, sign-in or relay was contacted.

**An experiment, being finished.** The owner uses T3 Connect and has this built for fun, but complete and
tested. Open before a real machine is linked: the independent security review, a run on Linux and on
Railway, and why `load` once lost an upload (`Error: aborted ... ECONNRESET`, 1 of 5 runs on a busy Mac).

"Official" is `t3` 0.1.18-nightly.20261222.6627.

## How it works

- The connector dials out over one `wss` connection and proves its Ed25519 key. The relay finds the
  machine by the `Host` header and passes HTTP and WebSockets through as numbered streams.
- **Takeover:** a new connection with the same key replaces the old one, whose streams end. Another
  key never gets a machine's address.
- The connector keeps the relay's key from the first link and refuses a relay with another one.
- Every stream has its own window (64 KiB to 1 MiB, all of them from 24 MiB). A visitor who stops
  reading stops only their own stream. Sockets go before files, and files slow down when delay grows.
- Requests reach `t3` with the public `Host` and forwarding headers, so they never count as local.
- The dashboard asks a machine for a one-time code only after a button is pressed. The ask is signed,
  numbered and good for once. The code is in the body of that answer, which nothing stores, and
  after the `#` of the address. It is in no log or header.
- The dashboard is HTML from the relay, with htmx 2 from the relay itself. Sign-in, the list and Open
  work without script. Its session cookie belongs to its own origin.
- **All machines in one window** uses the web client's own `/pair?host=...` page. The machine that
  shows the window holds the tokens for the others, and the page says so by name.
- **Two ways in, one at a time:** a secret key (`RELAY_KEY`) or an account with the sign-in service. The
  relay keeps only a hash of the key, and a salted one beside the sessions. When that differs at the
  start, or the way in changed, every session ends. With a key the owner's account is forgotten too.
- Wrong keys are limited to 40 a minute from one address and 20 in ten seconds from all together. A
  browser that signed in before carries a signed mark and has its own small allowance, so a flood
  cannot keep its owner out.
- Limits count the last address that the platform names, read from the head as it came. Visitors without
  one count as a single visitor.
- SQLite on the volume holds the owner, machines, keys, hashed sessions and activity.

## Checked

`relay/check.sh [T3_RELAY [T3 [OFFICIAL_T3]]]` runs everything below on loopback, with fresh homes, a
stand-in sign-in service and a stand-in provider. All of it passed together on macOS arm64, beside 37
unit tests (`blood test 'relay.*' relay`).

| Check | What it shows |
|---|---|
| `path` | Link, pair, open a thread, stream, send, with our `t3` and the official one. |
| `chat` | 50 MB up and down while an answer streams, then the connector and the relay cut. Clients come back and nothing is lost. Both servers. |
| `window` | Two official servers in one window of headless Chrome, through the dashboard's buttons. |
| `attacks` | Wrong state, replayed code, wrong user, stolen link code, a machine that imitates another, a page of a machine that uses the dashboard, smuggled requests, slow heads, forged and repeated asks, a relay with a changed key, `/mcp` unchanged, no secret in a log. |
| `key` | Signing in with the key: wrong and short keys, keys in an address or from another page, floods, a changed key, both ways and back, one shared name, and the key in no log, file or page. |
| `service` | Install, update and remove the background service, with a stand-in `launchctl`. |
| `shared` | One machine without a domain of one's own. |
| `load` | The table below. |

| Release build, 4 machines, 20 clients, 80 sockets | |
|---|---|
| One message there and back | 0.3 ms, against 0.06 ms straight |
| 80 sockets at once | 3 to 5 ms |
| 25 Mbit/s line with 30 ms | 33 to 37 ms; 67 to 100 ms while files go both ways |
| Beside 40 visitors who stop reading 500 MB each | 1 to 4 ms |
| Memory of the relay | 8 MB empty, 10 MB in use, 54 MB at most |
| Memory of a connector | 6 MB |
| Processor at rest | not measurable |

## Not run

- **Linux:** relay and connector build as static programs for x86-64 and arm64, but there was no
  Linux here to run them on. The Docker image was never built, because Docker was not running.
- **Windows:** the code compiles for x64. It was not linked or run, and `build.sh` has no target for it.
- **Background services:** the real `launchctl`, `systemctl` and `schtasks` were never called.
- **Phone and desktop app:** their links and QR code follow the official source. No app opened one.
- **Railway's configuration** evaluates with Railway's npm package. No plan was made from it.

Only a deployment can show: whether Railway replaces an `X-Real-IP` that a visitor sends (the limits
for each address depend on it), which DNS records it makes for a domain bought there and whether that
domain counts toward the two of the Hobby plan, whether its builder can compile the relay, and how
its edge treats bursts and long connections.

## Missing

- Counts of running and waiting threads in the list.
- Notifications, a second factor, several users, and webhooks.
- Connectors to download from the dashboard. They are built here and copied by hand.
- TLS that ends on the machine, so that the relay could not read traffic.
- With `approve on`, open sessions stay open, and the name of a waiting device comes from the relay.
