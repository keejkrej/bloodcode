# Your own relay

`t3-relay` lets you reach T3 Code on your own computers from anywhere, through a small service that
you host. You sign in with a secret key, see all your machines on one page, and open any of them in a
browser or in the phone app. It works with the official T3 Code and with the one in this repository.

**It is an experiment: no independent security review has been done, so do not deploy it yet.**
What is open is in [status/relay.md](status/relay.md).

It is unofficial. T3 and Railway neither make nor run it, and the page has its own name, Homeport.

```
phone, browser, desktop  ──https──▶  Railway  ──▶  relay  ◀──wss──  connector  ──▶  t3
                                                   (you host it)    (on each machine, dials out)
```

A machine opens no port. The connector dials out and passes requests to `127.0.0.1` only.

## Who you have to trust

Read this first. TLS ends at Railway and in the relay, so **both can read and change everything that
passes**: chats, code, terminals, and the tokens your devices sign in with. Whoever controls your
Railway account or this service can use every machine that is linked to it, just as you can.

- **Whoever has the key has every machine.** There is no second factor and no account behind it. Keep
  it in a password manager, and type it only on the dashboard's own page.
- Protect the Railway account with two-factor sign-in. It can read the key and replace the relay.
- Requests that come through the relay never count as local ones, so pairing, sessions and
  permissions stay with `t3` on the machine.
- The relay stores a salted hash of the key, the names and public keys of the machines, hashes of
  dashboard sessions, and a short activity list with the address of a wrong try. It stores and logs no tokens and no traffic.
- `t3-relay approve on` on a machine makes every new device wait. Its page shows a number, and it
  comes in only after someone runs `t3-relay allow NUMBER` there. This stops a stranger who gets into your dashboard. It does not stop whoever controls the
  service itself, because they can read a token that is already in use.
- A page of one machine can set cookies for the whole domain and so disturb the others, but it cannot
  read theirs or the dashboard's. Link only machines you trust.
- The TLS library is Blood's own. It speaks TLS 1.3 only, and nobody has audited it.

TLS that ends on your computer would hide the traffic from someone who only looks on. It is not built, and
whoever controls the relay and the domain could still get a certificate of their own.
`docs/status/relay.md` says what it would cost.

## What it costs

Measured on 24 December 2026 on an Apple Silicon Mac, with four machines and twenty clients that
hold 80 connections: 10 MB of memory and no measurable processor time at rest, and 55 MB at most
under heavy load. Railway's prices on that day (docs.railway.com/pricing/plans):

| | Price | This relay, a month |
|---|---|---|
| Memory | $10 per GB | $0.10 to $0.55 |
| Processor | $20 per vCPU | cents |
| Volume | $0.15 per GB | cents |
| Traffic out | $0.05 per GB | $0.50 for 10 GB |

That is about **$1 to $2 of usage, inside the $5 of the Hobby plan**, so expect to pay $5. A download
from a machine and an upload to one both count as traffic out. Set a usage limit in the workspace's
settings. The domain costs extra. Don't count on the free plan.

## Set it up

You need a domain, a Railway account on the Hobby plan, and this repository. The examples use
`connect.example.com`; put your own name there. Nothing here happens by itself: every step is yours.

**1. Create the project.** Put your name into `domain` in `relay/.railway/railway.ts`. Install the
Railway command line, then run this in the repository's root:

```sh
railway login
railway init --name homeport
cd relay
npm install --no-save railway     # only to read railway.ts
railway config plan               # should show one service, one volume and two domains
railway config apply
```

You can do the same by hand in Railway's dashboard: an empty service with a volume at `/data`, the
health check `/-relay/health`, one replica, Serverless off, the two domains on port 8080, and the
variable from step 3. `RAILWAY_DOCKERFILE_PATH=relay/Dockerfile` then names the Dockerfile, and `RELAY_DOMAIN` your name.

**2. Point the domain at it.** Railway shows the records for `connect.example.com` and
`*.connect.example.com` when you add them:

| Record | Name | For |
|---|---|---|
| CNAME | `connect` | the dashboard |
| CNAME | `*.connect` | the machines |
| CNAME | `_acme-challenge.connect` | the certificate for the machines; never through a proxy |
| TXT | as shown, one for each domain | proof that the domain is yours |

If you bought the domain through Railway, look at its DNS records first. Some or all may be there
already; add only what is missing. The Hobby plan allows two custom domains for a service, and this
uses exactly two. If Railway refuses the second, see [Without a wildcard](#without-a-wildcard).

**3. Make the key** and save it in your password manager:

```sh
openssl rand -hex 32
```

In Railway, add it to the service as the variable `RELAY_KEY` and seal it. The relay refuses a key of
fewer than 32 characters. Don't invent one: guessing is slowed down, but only chance makes a key safe.
`relay/.railway/railway.ts` sets `RELAY_DOMAIN` and `PORT`, and Railway sets the rest.

**4. Deploy** from the repository's root:

```sh
cd ..
railway up --service relay
```

The build compiles the relay and takes several minutes. You can also build on your computer and send
only the programs. **The dashboard then offers the connector to you**, for each system that you built. First
change `dockerfilePath` in `railway.ts` to `Dockerfile.prebuilt` and apply it, then:

```sh
relay/build.sh image
railway up relay --service relay --path-as-root --no-gitignore
```

**5. Sign in.** Open `https://connect.example.com` and enter the key. A browser stays signed in for 30
days. If someone floods the page with wrong keys, a new browser may have to wait some seconds; one that
signed in before does not.

### Sign in with Railway instead

Then your Railway account opens the dashboard, with its two-factor sign-in, and no key exists that
could leak. The relay allows one way in at a time and does not start with both.

1. In Railway: workspace settings, Developer, New OAuth App. Type: Web. Redirect address:
   `https://connect.example.com/signin/callback`. It asks for the scope `openid` only, so it learns who
   you are and can change nothing. Copy the secret at once, because Railway shows it one time.
2. Set these variables instead of `RELAY_KEY`, and change the lines in `railway.ts`:

   | Variable | Value |
   |---|---|
   | `RELAY_SIGNIN_ID` | the app's client ID |
   | `RELAY_SIGNIN_SECRET` | the app's secret |
   | `RELAY_SETUP_CODE` | a long random text: `openssl rand -hex 16` |

3. Sign in and enter the setup code. You are the owner now, and everyone else is refused. The code does
   not work again.

Changing from one way to the other signs everyone out of the dashboard. Machines stay linked. Going to
the key also forgets the owner's account, so going back takes the setup code again.

## Add a machine

The connector is one program. It runs beside the official T3 Code, changes none of its files, and
leaves T3 Connect and links between your machines as they are, so you can move one machine at a time.

**If the dashboard has the button "Get the connector"**, press it and paste the line for your system into a
terminal on the machine. It fetches the program, compares its checksum, links the machine and starts the
service. It works for 15 minutes. Only you get such a line, and without it nobody can download anything. The
checksum shows that the file arrived whole. It comes from the same relay, so it does not prove who built it.

Otherwise build it with `relay/build.sh mac`, `linux-x64` or `linux-arm64`, and copy the result to the
machine. Then, there:

```sh
./t3-relay link https://connect.example.com --service
```

It shows a code and a key. Open the page it names, enter the code, compare the key, and add the
machine. From then on it runs in the background and returns after a restart or a lost network.

- `--name NAME` sets the name in the list. The address is made from the first name and stays.
- `--base-dir DIR` says which T3 home to serve, if it is not the usual one. `t3-relay status` shows the
  home, the server and the program that it found. `--t3 PROGRAM` names another `t3` for its questions.
- **Two T3 Codes on one computer** need a connector folder each. Every command for the second one names
  its folder, and its background service gets a name of its own:
  `t3-relay link https://connect.example.com --home ~/.t3-relay-second --base-dir ~/.t3-second --service`
- `--approve` has every new device wait for you at that machine.
- Without `--service`, `t3-relay run` keeps it connected from a terminal.

`t3-relay status` shows whether it is connected. `t3-relay service` prints the file and the commands
behind the background service without running them:

| System | Service | Runs |
|---|---|---|
| macOS | `~/Library/LaunchAgents/homeport.t3-relay.plist` | while you are logged in |
| Linux | `~/.config/systemd/user/t3-relay.service` | while you are logged in; always after `loginctl enable-linger` |
| Windows | the scheduled task `homeport.t3-relay` | while you are logged in |

Everything else is in `~/.t3-relay`. `t3-relay unlink` stops the service and deletes both.

**Windows is not ready.** `relay/build.sh windows-x64` builds the connector, but it has never run there.
Until it has, reach that machine through T3 Connect or Tailscale.

## Use it

- **Browser:** press Open. You are signed in at once.
- **Phone:** press Phone app on the phone itself, or scan the code from another screen. Do this once
  for each machine.
- **Desktop app:** the same link works, or add the machine's address there and pair as usual.
- **All machines in one window:** choose the machine that shows the window, open it, then press Add
  to the window for each other machine. Its web client then lists the threads of all of them. You do
  this once in each browser. **That machine's page keeps the keys to all the others**, so whoever
  controls it can use them all. Choose the one you trust most.

Links between machines (`/mcp`) pass through unchanged if you make them with these addresses. The
ones you made with other addresses stay as they are.

## Limits

- Railway ends a plain request after 15 minutes, or after 5 without data, and an upload must finish
  in 5. That matters only for big files on slow lines: 50 MB needs about 1.5 Mbit/s. Chats and
  terminals use WebSockets, which have no such limit, and clients reconnect by themselves.
- One address may hold 256 connections, and one machine serves 480 visitors at once. When it is full, the
  address with the most gives one up. An upload that sends nothing for a minute ends. Sign-ins and codes are limited to a few dozen a minute.
- When the relay itself is full, it cuts requests without an answer first, never an open WebSocket. Your linked
  machines have places that strangers cannot take, up to 4 for each key.
- **Two addresses can hold all 8 places for linking a machine**, for ten minutes at a time. Then `t3-relay link` says that
  too many codes wait; try again later. Machines that are linked already do not notice.
- With `approve on`, one browser or address can have 5 devices waiting at a time. More are refused until one of them was let in or
  ten minutes have passed.
- Files leave a little of the line unused so that messages stay quick: a file alone gets about nine tenths of it, and a
  message beside files takes 0.1 to 0.2 seconds longer. On a line that loses packets files are much slower.
- **There must be exactly one relay.** `railway scale REGION=1` adds a copy beside the one in another region.
  To move it, name both in one command: `railway scale OLD=0 NEW=1`. A second relay on the same volume waits
  ten seconds, says so in its log and does not start.
- Every request takes the way to the relay's region and back, once for you and once for the machine.
- When the relay restarts, open connections end and return within seconds. Nothing else is lost.
- There are no notifications: the phone app gets those from T3's own service.

## Look after it

- **Update the relay:** step 4 again. Machines, sessions and keys are on the volume.
- **Update a connector:** run `./t3-relay service install` with the new program.
- **A lost device:** press Sign out everywhere under Activity. Then open each machine in the dashboard,
  press Show devices, and sign the device out there. That ends its connections through the relay at once.
  A device that reaches the machine directly, in your own network, stays connected until it reconnects.
  T3 Code's own settings, under Connections, end both at once.
- **A lost machine:** press Remove. Its key is worthless at once, and `t3-relay link` makes a new one.
- **Replace a machine's key:** `t3-relay unlink`, remove it in the dashboard, then link it again.
- **Replace the key:** change `RELAY_KEY`. When the relay starts again, everyone is signed out of the
  dashboard and the old key is worthless. Phones and browsers that opened a machine keep their own
  sign-in there; end those under Show devices.
- **Replace the sign-in app's secret:** make a new one and change `RELAY_SIGNIN_SECRET`.
- **What Sign out everywhere does not do:** it ends the dashboard's sessions only. Whoever opened a machine
  before has a sign-in with that machine, and it goes on: open connections stay, and a code that was handed
  out still works for its 5 minutes. A page of the machine can also make itself further sign-ins.
  So look at Show devices on every machine too, once at once and once after 5 minutes.
- **If you think someone got in:** change the key first, which signs everyone out of the dashboard. If
  you sign in with Railway, change that password, then press Sign out everywhere under Activity. Then
  remove machines you don't know. On each machine look at `t3 auth session list`, and end what you don't know with
  `t3 auth session revoke ID`.
- **The volume was lost:** the relay then has a new identity, and connectors refuse it by design.
  Sign in again (with Railway: also the setup code), and run `t3-relay unlink` and `link` on each machine.
- **Take it down:** `t3-relay unlink` on each machine, then delete the Railway project, the DNS
  records and the OAuth app if you made one.

## Without a wildcard

Without `RELAY_DOMAIN` the relay uses the free name that Railway gives the service. There is room for
**one machine**, which gets that name, and the dashboard is at `/-relay/home`. The first visit leads
there. **Use this only to try it, with a key that you use nowhere else and a machine that holds nothing
you would miss.** The relay starts like this only if you set `RELAY_SHARE_NAME=yes`.

The machine's pages and the dashboard share one origin. The relay keeps them from framing the dashboard,
from holding on to its window, and from registering a service worker that stands before it. What remains:
a page from the machine can use the dashboard while you are signed in, it can imitate the sign-in page at
the very same address, and a password manager may offer it the key.

From the repository's root:

```sh
railway login
railway init --name homeport-trial
railway add --service relay                      # also links this folder to it
railway volume add --mount-path /data
railway variable set PORT=8080 RAILWAY_DOCKERFILE_PATH=relay/Dockerfile RELAY_SHARE_NAME=yes
openssl rand -hex 32                             # save this in your password manager
railway variable set RELAY_KEY --stdin           # paste it, then press return and Ctrl-D
railway domain --port 8080                       # before the first deployment; prints the name
railway up
```

- Don't set `RELAY_DOMAIN`, and don't use `relay/.railway/railway.ts` here: that file is for a domain of
  your own.
- The relay reads the free name when it starts. If you make or change the name later, deploy again.
- Optional, in the service's settings: the health check `/-relay/health`. Leave Serverless off.
- If the build fails, use the prebuilt program of step 4, with
  `railway variable set RAILWAY_DOCKERFILE_PATH=Dockerfile.prebuilt` in place of the change to the file.
- Then add the machine with `./t3-relay link https://NAME` and the name from above. Leave `--service` out,
  so that ending the command ends the connection.
- When you are done: `t3-relay unlink` on the machine, sign out the devices you added there
  (`t3 auth session list`), and delete the project.

With Railway's sign-in, the redirect address is `https://NAME/-relay/home/signin/callback`.

## Without Railway

**Any Linux host with Docker.** It needs the same domain records, pointing at the host, a proxy that
ends TLS and has a wildcard certificate. Nothing of Railway is needed if you sign in with the key.

```sh
docker build -f relay/Dockerfile -t t3-relay .
docker run -d --restart unless-stopped -p 127.0.0.1:8080:8080 -v relay-data:/data -e RELAY_DATA=/data \
  -e RELAY_ADDRESS_HEADER=x-forwarded-for --env-file relay.env t3-relay
```

`relay.env` holds `RELAY_DOMAIN` and `RELAY_KEY`, and only you may read it. The proxy must pass WebSockets, keep `Host`, and
put the visitor's address last in `X-Forwarded-For`. Leave `RELAY_ADDRESS_HEADER` out if it does not:
visitors could otherwise choose their address.

**Tailscale.** If all your devices can run it, this is simpler and safer: `tailscale serve` gives each
machine an https address that only your devices reach, and nobody in between can read the traffic.
You lose the page with all machines and access from devices without Tailscale.
