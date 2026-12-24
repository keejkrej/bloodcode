# T3 Connect, the host half (B1)

State on 2026-12-24. "Official" is `t3` 0.1.18-nightly.20261222.6627 or 0.1.18-nightly.20261223.6701, as named. "The rig" is the original
relay's own code on local ports (as of 0.1.18-nightly.20261223.6701, like its clients' code), with stand-ins for the sign-in service, Cloudflare's API, its edge
and cloudflared. **Nothing here has run against production.** The last section is how to do that.

## What you trust when you use this

Blood's authors call its cryptography "early pre-alpha and unaudited" and advise against using it for
real work. Nobody knows of a hole in it, and our own tests found none, but no expert has searched for one.
This is what somebody could do if a part of it were broken.

**T3 Connect**

| If this were broken | Somebody could | They would need |
| --- | --- | --- |
| The secure connection to T3 Connect and its sign-in (TLS) | Pose as T3 Connect while you sign in, link the machine **or start the server**. They would get into your T3 account, and could let themselves in to this machine and run commands on it later | To sit between you and the internet at that moment: a hostile Wi-Fi, a hacked router, your provider |
| The same, while the server just runs | Read the titles of your projects and threads if notifications are on, take the machine off T3 Connect, and get into your account when the sign-in is renewed. New keys of T3 Connect are only believed then if an old one signed them, so this alone does not open the machine | The same |
| How it reads what the other side sends | Make the program run their code, with your rights | The same, or T3 Connect itself being hacked |
| The check of T3 Connect's signature | Sign in to this machine and run commands | The machine's address at T3 Connect. No place in your network |
| The signature that marks your sessions | The same. **This one also counts without T3 Connect**, for anyone who can reach the server | To reach the server |
| The check that a request comes from your phone | Use a sign-in they stole, on another device | The stolen sign-in |

Not affected: what your phone or the official desktop app sends and receives. cloudflared carries that with its own, widely used encryption.
As with the official T3, Cloudflare could read it.

**Your own relay** (`t3-relay`, see [relay.md](relay.md))

| If this were broken | Somebody could | They would need |
| --- | --- | --- |
| The secure connection from your machine to the relay (TLS) | **Read and change everything**: chats, code, terminals, sign-ins. So they could use the machine as you do. The signatures at the start do not prevent it, because they could be passed on. This is more than with T3 Connect, since no cloudflared is in between | To sit between the machine and Railway, at any time |
| The relay's and the machine's signatures | Link a machine in the place of yours, or, together with the first point, pose as your relay | To reach the relay |
| The check of your key and of the dashboard's cookie | Open the dashboard, and from there every machine | The relay's address |

Railway ends the connections of your phone and browser with its own encryption, and can read them.

**Our desktop app.** When it connects to a machine by an `https` address, all of that runs over Blood's TLS too: broken, it could be read and
changed by somebody in between. The official apps do not have this.

**Downloads.** The program fetches one program by itself: cloudflared, once, from GitHub. Its checksum is in our source.
To slip in another one, somebody would have to break the connection *and* the checksum (SHA-256), or change our source.
Everything else comes by other programs: agents by their own installers, repositories by `git`, the official T3 for our tests by Node.

**Can the risk be lowered?** Yes. How is under [What using the system's libraries would cost](#what-using-the-systems-libraries-would-cost).

| | What it takes away | What it costs |
| --- | --- | --- |
| **T3 Connect through the system's `curl`** (recommended, not decided, not built) | The first three lines of the first table, except that our program still reads T3 Connect's answers | About 200 lines, tested with the 74 dishonest servers we have. On Linux `curl` must be installed |
| Link OpenSSL into the program | Everything above, in all three programs | About 400 lines, 4 MB, and a new version from us whenever OpenSSL fixes a hole. The only real way for the relay and the desktop app: they need connections that stay open, this Mac's `curl` has no WebSockets, and its `openssl` cannot check whose certificate it sees |
| Keep T3 Connect's first key (not built) | The danger at each start of the server. Linking stays as it is | About 50 lines. If T3 Connect ever changed its key without signing the new one with the old, the machine would be away until you run `t3 connect link`. The original does not do this |
| Do nothing, but be careful | The most dangerous moments | Nothing. **Link, sign in and restart the server at home, not on a foreign network** |

What was tested, and each function by name, is under [Cryptography](#cryptography).

**Target: 0.1.18-nightly.20261223.6701.** Everything it changed for T3 Connect on the host is in. Its
paths, bodies and errors are those of 6627, only moved to `environmentConnectHttp.ts`. Taking over a
home, the attacks and the start of a trial ran against the official program of 6701 too; the rest was compared with 6627.

## Works on the rig

| Area | What was seen |
| --- | --- |
| In place | A home linked by the official server goes on with ours, without signing in or linking again, and back again. The same holds for a home that ours linked, and for a request to join an account that ours filed and the official server finished. Files in `userdata/secrets` have the original's names and formats. |
| In place, with the database's upgrade | `takeover.sh`, all as wanted: 6627 (links) → ours → 6701 → ours → 6701, and ours (links) → 6701 → ours. Each time the machine kept its id, keys and public name, the phone went on with its old sign-in and could connect anew, nobody signed in, and the project was there. **6627 cannot come back after ours or 6701**: it refuses the upgraded database (migration 181, it knows 178), unless the copy from before is put back, which worked too. The same with ours as a background service (stand-in for `launchctl`), and for a machine linked by an app. How to do it on a real machine: [SWITCH.md](../SWITCH.md). |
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
key, altered, and twelve equal ones at once. None that should fail got in, and the answers were those of
the official 6627 and 6701. `lies.mjs` brings 21 false links and link proofs, which both servers treat alike.
Links that are false are refused. A redirect from the relay is not followed. DPoP proofs are
attacked in `auth/dpop_tests.blood` and `http/bound_tests.blood`.

An unlinked server of ours opened no outside connection in 35 seconds. The macOS sandbox reported
only the provider programs it had started.

## Cryptography

### What rests on Blood's TLS

This server is only ever a TLS client. All of it goes through `http.Client` in `server/src/connect`.

| Connection | We send | We receive |
| --- | --- | --- |
| Sign-in service, `t3 connect login` and renewal | Sign-in code with its PKCE verifier, or device code; refresh token | Access and refresh token. The ID token is read for a name to show and its signature is not checked |
| Relay, linking | Access token, signed proof | **The relay's public key**, the link's credential, cloudflared's tunnel token |
| Relay, `--for` | Signed proof, email address, machine name | The same as linking, once approved |
| Relay, upkeep and unlinking | Link credential or access token | Tunnel settings, and sometimes a new tunnel token |
| Relay, notifications (only with `connect publish`) | Link credential, signed proof, project and thread titles, status | Nothing secret |
| Cloudflare's DNS service and this machine's public address, when a check fails or is due | The public name | Nothing secret |
| GitHub, once, for cloudflared | Nothing secret | The program, whose SHA-256 is fixed in our source |

**If this TLS let somebody on the network pass for the relay while linking**, they could hand us their own
key and so sign themselves in later with the right to run commands here. They would also get the account's
access token. A machine linked with `t3 connect` or `t3 up` gives its tunnel back at a clean stop and links again at the next
start, and it takes the key from that answer without comparing it with the last one, as the original does.
So this holds for every start, not only the first. While the server runs, new keys count only when a known one signed them.

### What Blood's TLS does not carry

- **The traffic of phones and other clients.** cloudflared's own TLS (Go's) carries it to Cloudflare:
  sign-ins, messages, files and terminals. Cloudflare decrypts it at its edge, with the official server too.
  Between cloudflared and this server it is plain HTTP on 127.0.0.1.
- **Direct connections on a private network.** They are plain HTTP, with the official server too. On a
  tailnet, Tailscale encrypts them. On a LAN nobody does.

### Signatures and hashes

| What | Algorithm | Function | If it were wrong |
| --- | --- | --- | --- |
| We verify the relay's requests to sign a phone in or report health, and its lists of new keys | Ed25519 | `std.crypto.ed25519_verify_bytes` | Accepting a forgery lets anyone who knows the tunnel's name sign in |
| We verify the proof a phone sends with each request that has no ticket (DPoP) | ECDSA P-256 | `tls.ecdsa_verify` | A stolen token would work without the phone's key |
| We sign proofs to the relay and our answers to it | Ed25519 | `std.crypto.ed25519_sign_slice` | A leaked key lets others pass for this machine at the relay |
| We make the machine's key | Ed25519 | `std.crypto.ed25519_public_slice`, random bytes from the system | As above |
| We sign our own sessions and tickets, also without T3 Connect | HMAC-SHA-256 | `std.crypto.hmac_sha256` | Forged sessions |
| Hashes of keys, tokens and cloudflared | SHA-256 | `std.crypto.sha256` | |

### Tested

Every failure refused. None fell back to a weaker way, and no redirect was followed.

- **TLS, `check/tls/main.go`, 74 runs of the real `t3`.** 31 dishonest servers and 6 honest ones, each
  once as the relay and once as the sign-in service. In 27 cases the server must not even see the request
  with the token, and saw none:
  - Certificate: another host's name, a name that only begins alike, unfit wildcards, the name only as
    subject, the address instead of the name, expired, not yet valid, self-signed, an unknown authority with
    a trusted one's name, signed by a certificate that is no authority, a missing or expired intermediate, an
    authority for other names only, for clients only, an unknown critical extension, one changed bit, RSA with
    1024 bits, a good certificate without its key.
  - Downgrade: TLS 1.2 at most, TLS 1.0, no TLS, and somebody between who removes the client's offer of
    TLS 1.3. This client speaks nothing but 1.3.
  - Changed bytes in the handshake.
  - In the other 4 the server is genuine, sees the request, and its answer must not count: changed bytes in
    it, one that breaks off, and redirects to plain HTTP and to another server.
  - `NODE_TLS_REJECT_UNAUTHORIZED=0`, which switches Node's checks off, was set all along and does nothing.
  - So that a refusal means something, a client that checks nothing gets in wherever a certificate or
    version is the only fault.
- **Signatures, unit tests.** 300 keys and signatures equal OpenSSL's, and 24 of OpenSSL's P-256 signatures
  hold. Each single changed bit of an Ed25519 signature, key and message and of a P-256 signature is refused, as is each
  changed character of a token, the wrong key, `none`, `HS256` made with the public key, other algorithms,
  another kind of token, small-order keys, the second form of an Ed25519 signature, and wrong times, issuers and audiences.
- **Signatures, on a running server**: see [Attacks](#attacks).

Not tested: whether signing takes the same time for every key, faults in memory safety under hostile
input (nothing was fuzzed), and any of this on Linux, where only the build was made. Revoked certificates are not noticed.
Tests like these find mistakes in what a client accepts. They are no audit.

### What using the system's libraries would cost

`http.Client` is already one small interface: a replacement is one new layer, named in 6 places, and the
53 functions that use it stay as they are. Signatures would be 4 functions. Nothing of this is built.

| Way | Covers | Work | Price |
| --- | --- | --- | --- |
| A. Leave it | | None | The risk above |
| B. Run the system's `curl` for the requests | All of the TLS table | One layer of about 200 lines. `check/tls` then tests it as it is | A process for each request. macOS has `/usr/bin/curl`; on Linux it must be installed, or T3 Connect must refuse. Tokens go in on standard input, not as arguments. Fixes come with the system |
| C. Link OpenSSL into `t3` | TLS and all 4 signature functions, alike on all systems | About 250 lines of C and 150 of Blood, and OpenSSL built for each target (musl x64 and arm64, macOS, Windows) | About 4 MB on macOS (measured; `t3` is 10.8 MB). We must follow OpenSSL's security releases and ship a new `t3` for each. C code that handles network data |
| D. macOS's frameworks | macOS only | NSURLSession in Objective-C for TLS, and Swift for Ed25519 | The Security framework has no public Ed25519, only CryptoKit, which is Swift only, and Blood builds C and Objective-C. Linux would need B or C as well, so two ways to test |

Seen here: this Mac's `curl` made a TLS 1.3 connection with the token on standard input, but its build
refuses the option `--tlsv1.3`, so a minimum version can only be asked for as 1.2.

**Recommended: B.** It takes the tokens and the relay's key off the unaudited TLS for little code. The
signatures stay on Blood; they are small, fixed in format, and compared with OpenSSL above. C is
right if those must go too.

## Different on purpose

- `connect unlink` and `logout` say so when T3 Connect has no record of the machine. The original says nothing.
- The program says that it is unofficial in `--help`, at the start and when it asks for a sign-in.
- Of twelve equal proofs at once exactly one is accepted. The original may accept none.
- When a stopped server gives up a tunnel, ours ends the old cloudflared before it starts the next, so there is a short gap where the original overlaps them.
- `/api/hooks/…` always answers 503, because this server cannot run tasks that a webhook starts. By its source, the relay keeps such requests for up to 24 hours if the user chose that, so the official server can still take them. This was read, not run: the rig has no store for them.

## Missing

- `t3 connect mcp url`. It would print an address where other programs sign in to `/mcp` themselves. Our server has no
  such sign-in: `/mcp` takes only its own agents, by a local name. The address would be of no use, so the command is refused.
  First needed: the OAuth sign-in for `/mcp` (area B4).
- Tasks started by webhooks, and the check of the relay's signature on a delivery. Needed together: making such a task
  and showing its address, running it with what came in, accepting each delivery once, and the relay's signature.
- T3 Connect on Windows. The server says that cloudflared is not supported there, so nothing half works. Needed, on a
  Windows machine: the two downloads with the original's checksums, `cloudflared.exe` and `;` in `PATH`, no file mode, and above all
  how to recognise a cloudflared that a crashed server left (`ledger.blood` uses `ps` and `/proc`). Two on one tunnel would share its visitors.
- ML-DSA-65 keys. Blood cannot verify them, so ours never says it can. A relay that signed with nothing else would lock this server out.
- Checks of a managed policy, the history behind "always on" advice, the hint about a Tailscale exit node, and traces of requests to the relay.
- IPv6 for direct connections.

## Not verified

- T3 Connect on Linux. The static builds for x64 and arm64 contain it and were made here, but not run with it. They look for
  the system's certificate authorities in the usual places, `/etc/ssl/certs/ca-certificates.crt` among them.
- Anything only production has: the real sign-in page, Cloudflare's API, edge and certificates, delivery of pushes by Apple, and the official apps. cloudflared itself was downloaded and asked for its version, but has carried no tunnel for this server.
- Enter in the browser sign-in, which would have opened a window. The background service, which the rig refuses, so `t3 up` with T3 Connect was tested with fakes only.
- The private addresses from a second device, and on Linux, where a virtual machine or cloud machine must stay closed.
- Links that stay up for days, sleep and wake, and a change of network.

## Running the checks

```
# RELAYSRC: a copy of the original source with its packages installed. Ports 48810 to 48813.
sh server/src/connect/check/setup.sh DIR RELAYSRC
server/src/connect/check/run.sh DIR HOME BINARY ARGS…     # refuses to run without the local addresses
# HOME must be new. The first program links, each later one takes over, the last one unlinks.
# Its first lines tell how to include a service, a link made by an app and a database put back.
server/src/connect/check/takeover.sh DIR RELAYSRC HOME PORT NAME=BINARY NAME=BINARY …
node server/src/connect/check/attack.mjs 48812 NAME=PORT=ENVIRONMENT=USER …
node server/src/connect/check/lies.mjs NAME=PORT=TOKEN …
# WORK must not exist, and the rig's account must have no machine. About three minutes.
server/src/connect/check/try.exp DIR RELAYSRC WORK OFFICIAL_BINARY OUR_BINARY
# Needs Go, and HOME linked and signed in through run.sh. About 20 s.
go run server/src/connect/check/tls/main.go DIR server/src/connect/check/run.sh HOME BINARY
```

**Without `run.sh` this build talks to production**, as the official one does. `tools/dev-env.sh` sets
`T3CODE_RELAY_URL=https://localhost:1` as a failsafe.

## Trying it against production

For the user, in person: `tools/try-connect.sh` in a terminal of your own, and `tools/try-connect.sh undo`
afterwards. It asks before it begins and explains each step.

- It uses its own folder `~/t3-blood-try`, port 3790 on this machine only, its own sign-in and its own machine,
  "Blood try". It asks the T3 you use only whether it still answers (`--live PORT` if that is not on 3773).
- **It needs a free place in the account.** A free account has 3, and a T3 that stops or restarts gives its
  place up for that time. On a full account the script ends the trial at once, so that it cannot
  take the place of a machine that restarts.
- `undo` tells T3 Connect to forget the machine and asks a second time to be sure. Only when the answer is that it has no
  record of it, or you say that you removed it in the app, is the folder deleted.
- It refuses to run without a terminal, for an agent, for root, on a folder it did not make, on a port that is taken.

`server/src/connect/check/try.exp` plays the person on the rig, next to a linked official 6701 that was asked
twice a second and never missed an answer: a sign-in that fails, Ctrl+C during the sign-in and later, a closed
terminal, a killed script, a server left over, a relay that fails during `undo`, `undo` without the sign-in, while
it runs, and twice, work in the folder, a full account. Not run by anybody: the build step and the browser
sign-in inside the script, and the relay's real names (on the rig they are in no DNS).
