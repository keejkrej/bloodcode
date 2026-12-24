# Relay (R1)

State on 2026-12-24. `relay/` holds one program, `t3-relay`: `serve` is the relay with its dashboard,
the other commands are the connector on each machine. `docs/SELF_HOSTING.md` is the guide for the
person who runs it. The checks contact no Railway service, sign-in or relay. A throwaway trial ran on
Railway on this day, with commit 257a947 and its shared free name.

**An experiment, being finished.** The owner uses T3 Connect and has this built for fun, but complete and
tested. Open before a real machine is linked: the reviewer has to confirm the fixes for what the review of
257a947 found, and they have to run on Railway.

"Official" is `t3` 0.1.18-nightly.20261222.6627.

## How it works

- The connector dials out over one `wss` connection and proves its Ed25519 key. The relay finds the
  machine by the `Host` header and passes HTTP and WebSockets through as numbered streams.
- **Takeover:** a new connection with the same key replaces the old one, whose streams end. Another
  key never gets a machine's address.
- The connector keeps the relay's key from the first link and refuses a relay with another one.
- Every stream has its own window (64 KiB to 1 MiB, all of them from 24 MiB). A visitor who stops
  reading stops only their own stream. A window doubles when a stream uses it up within half a second.
- Sockets go before files. The receiver of a file says by its own clock when the bytes came, so the sender
  knows how long they queue on the way there and slows down before messages have to wait.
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
- **Strangers get little.** A connection that has not proved its key may have 64 KB waiting for it, ten
  seconds, and one answer to a ping at a time. There are 40 places for those, where the oldest makes room,
  and 8 for codes that wait. A linked machine needs neither.
- A machine takes 480 visitors and the relay 800. When it is full, the address with the most of them
  gives one up. The rest of 1000 connections stays for the dashboard and for machines that return.
- What follows an upgrade waits in the relay until the server agreed, and is dropped when it refuses.
- The connector serves a port only after a T3 server answered there, because the note of a server that
  crashed can name a port that another program has by now.
- Limits count the last address that the platform names, read from the head as it came. Visitors without
  one count as a single visitor.
- SQLite on the volume holds the owner, machines, keys, hashed sessions and activity.

## Checked

`relay/check.sh [T3_RELAY [T3 [OFFICIAL_T3]]]` runs everything below on loopback, with fresh homes, a
stand-in sign-in service and a stand-in provider. All of it passed together on macOS arm64, beside 58
unit tests (`blood test 'relay.*' relay`).

| Check | What it shows |
|---|---|
| `path` | Link, pair, open a thread, stream, send, with our `t3` and the official one. |
| `chat` | 50 MB up and down while an answer streams, then the connector and the relay cut. Clients come back and nothing is lost. Both servers. |
| `window` | Two official servers in one window of headless Chrome, through the dashboard's buttons. |
| `attacks` | Wrong state, replayed code, wrong user, stolen link code, a machine that imitates another, a page of a machine that uses the dashboard, smuggled requests, slow heads, forged and repeated asks, a relay with a changed key, `/mcp` unchanged, no secret in a log. |
| `key` | Signing in with the key: wrong and short keys, keys in an address or from another page, floods, a changed key, both ways and back, one shared name, and the key in no log, file or page. |
| `service` | Install, update and remove the background service, with a stand-in `launchctl`. |
| `homes` | Two T3 homes with a connector each, our `t3` and the official one: each code works only at its own. |
| `programs` | The line that the dashboard gives to paste, from the download to the running service. Strangers get no byte. |
| `shared` | One machine without a domain of one's own. |
| `load` | The first table below. |
| `far` | The second one. |

| Release build, 4 machines, 20 clients, 80 sockets | |
|---|---|
| One message there and back | 0.3 ms, against 0.06 ms straight |
| 80 sockets at once | 3 to 5 ms |
| 25 Mbit/s line with 30 ms | 34 to 39 ms; 88 to 158 ms while files go both ways at 18 to 24 Mbit/s |
| Beside 40 visitors who stop reading 500 MB each | 1 to 4 ms |
| Memory of the relay | 8 MB empty, 10 MB in use, 54 MB at most |
| Memory of a connector | 6 MB |
| Processor at rest | not measurable |

| A home's line of 37 Mbit/s up and 54 down, 35 ms to the relay | before | now |
|---|---|---|
| One download, two at once (line: 37) | 15, 21 Mbit/s | 35, 35 Mbit/s |
| One upload (line: 37) | 8 Mbit/s | 35 Mbit/s |
| A message there and back, 149 ms alone | 148 to 160 ms | 208 beside a download, 371 beside an upload |

"Before" is 257a947. On Railway the same relay gave 12 to 15 Mbit/s and 20 for two, so the stand-in for the
line is close. "Now" has not run there.

**On Railway** (257a947, one machine, Amsterdam): signing in with the key, linking, chats, terminals, and 50 MB
both ways worked. Killing the connector or `t3`, and a new deployment, were recovered from, and sessions were
kept. The edge names the visitor's real address and cannot be talked out of it. `relay/check/online.mjs`
repeats this against a relay that is deployed.

**On Linux arm64** (Ubuntu 24.04, a03816c): relay and connector ran, dynamic and static, with everything in
`check.sh` that needs no official server. They recovered from `kill -9` of the connector, the relay and `t3`.

## Not run

- **Linux x64:** the relay ran on Railway, the connector nowhere.
- **Docker:** neither image was built here, because Docker was not running. That counts also for the programs in
  `Dockerfile.prebuilt`, which changed after the trial.
- **Windows:** the connector builds and links for x64 on a Mac. It never ran. The list below is for the first try.
- **Folders with an odd name on Linux:** refused by a rule that is tested alone, not with systemd.
- **Background services:** the real `launchctl`, `systemctl` and `schtasks` were never called.
- **Phone and desktop app:** their links and QR code follow the official source. No app opened one.
- **Railway's configuration** evaluates with Railway's npm package. No plan was made from it.

Only a deployment can show whether Railway's builder can compile the relay. Only one with a domain can show
which DNS records Railway makes for a domain bought there, whether that domain counts toward the two of the
Hobby plan, and how two names behave.

## First try on Windows

Use a fresh T3 home and a connector folder of its own, never the T3 in use, and a throwaway relay. The rules
at the top of `docs/WINDOWS.md` hold. `t3-relay.exe` is one file: `relay/build.sh windows-x64` on a Mac.

1. `t3-relay.exe status --home D:\try\link` says that nothing is linked and leaves no folder.
2. Start `t3.exe serve --port 3999 --base-dir D:\try\home`. Then `t3-relay.exe link https://... --home D:\try\link
   --base-dir D:\try\home`, and approve it. It must find Windows' certificates and say `Online at`.
3. `status` names the home, the port and the full path of that `t3.exe`. With the official T3, whose server may
   run as `node.exe`, it may only say `t3`. Then `--t3` has to name its `t3.exe`, since a `.cmd` cannot be started.
4. In the dashboard: Open, a chat, a terminal, a 50 MB download, the list of devices, signing one out.
5. A second `run` says that a connector runs already. Ctrl+C ends the first within a second.
6. **After the user's yes, because it adds a task that starts at logon:** `service` shows the task, `service install`
   adds it. No window may appear. Killing `t3-relay.exe` has it back within a minute, and `log.txt` in the
   folder tells what it said. After Remove in the dashboard it must not come back: the task disables itself.
   `unlink` deletes the task and the folder.

## Signing a device out

- In T3 Code's own settings a session's open sockets end with it, in our server and the official one.
- The command line (`t3 auth session revoke`) only writes it down. The running server refuses the token
  from then on, but an open socket lasts until it reconnects. So after a sign-out in the dashboard the
  connector ends every open socket that came through the relay. The others return by themselves.
- Sign out everywhere ends sessions with the dashboard. It does not touch sign-ins with a machine.

## Missing

- Notifications, a second factor, several users, and webhooks.
- Counts of running and waiting threads in the list. The connector would need a standing sign-in to T3 Code or
  would have to read its database. It has neither now, and a number is not worth either.
- TLS that ends on the machine, so that the relay could not read traffic. See below.
- With `approve on`, open sessions stay open, and the name of a waiting device comes from the relay.
- Links between machines (`/mcp`) pass through, and the official server takes them. Our `t3` refuses `/mcp`
  under any name but a local one (`server/src/tools/endpoint.blood`), so they do not reach it yet.

## What TLS that ends on the machine would cost

Not worth building for this relay:

- **It cannot run behind Railway's own names and certificates.** Railway's edge ends TLS and passes on plain HTTP.
  Its TCP proxy passes bytes through, but on a port of its choice, which would be part of every address. A
  relay that sorts connections by name on port 443 needs a server of one's own.
- Each machine would need a certificate for its name, a program that renews it, and TLS in the connector. The
  relay would lose what it does with requests now: naming the visitor's address, limits, the page for a machine
  that is away, and holding requests while a machine returns.
- **It helps less than it seems.** Whoever controls the relay and the domain can get a certificate for the same
  name and read along. It would only keep out someone who reads the relay's memory but changes nothing.

Who does not want to trust the host can use Tailscale or a server of their own. The relay runs on any Docker host.
