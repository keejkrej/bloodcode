# Host a Bloodcode relay on Railway

One Railway account can open all your Bloodcode machines. The app signs in
through the system browser and gets the list. There is no code to carry from a
machine to a phone or desktop. The operator registers each machine's **public**
key once. The machine runs a normal Bloodcode server with the connector built in.

Bloodcode uses `~/.bloodcode`, `BLOODCODE_HOME` and port 4773. T3 Code can keep
running in its own home on its own port. Leave both homes separate. On a first
start in the default home, Bloodcode can import selected display and keyboard
preferences. Projects, chat history and credentials stay with the original app.

## Decide who can access the machines

The configured Railway user can reach every registered machine, including its
files, terminals and tools. Protect that account with two-factor authentication.
Only give people you trust with this level of access permission to change the
Railway service, image, secrets, DNS or volume.

The app and each machine use separate encrypted connections to Railway.
Railway terminates TLS and the relay handles the traffic in clear text inside
the service. Both are trusted. A compromised relay could read traffic or ask a
machine for access. Use a project with restricted membership and protect volume
backups. Keep the local server on loopback. The server dials out, so there is
no incoming port to open on any machine.

## Prepare a dedicated service

1. Create a separate Railway project, environment and service. Use **one
   replica** in one region. The relay keeps live connections and notification
   history in memory.
2. Mount a new persistent volume at `/data`. The start script uses
   `RAILWAY_VOLUME_MOUNT_PATH` by default and gives the relay user ownership of
   that directory alone. The root entrypoint requires an existing `/data`
   directory and refuses links. A restored volume must already have files
   accessible to the relay user, UID 10001. A process started as a non-root
   user can use a separate writable `RELAY_DATA`. The volume holds the relay's
   machine identity, registrations, session records and pending revocations.
3. Set `PORT=8080` and the [health check](https://docs.railway.com/deployments/healthchecks)
   path to `/-relay/health`. Connect **both** `connect.example.com` and
   `*.connect.example.com` to the same service on port 8080. Replace the
   example domain throughout this guide. Follow the
   [domain and wildcard instructions](https://docs.railway.com/networking/domains/working-with-domains)
   for the DNS and certificate records Railway shows for your zone.
4. Wait for both certificates. The dashboard uses the first hostname. Each
   machine gets its own origin under the wildcard, with a random label.
   A single generated Railway hostname cannot provide those origins.

## Register the Railway login

Create a [Railway OAuth app](https://docs.railway.com/integrations/oauth/creating-an-app)
for a confidential web server. Use the authorization code grant, a client
secret and this exact callback, with your dashboard hostname and no trailing slash.

```text
https://connect.example.com/signin/callback
```

The relay requests only [`openid`](https://docs.railway.com/integrations/oauth/scopes-and-user-consent).
It uses S256 PKCE, a nonce and a single-use browser login. It checks the ID
token's signature against Railway's published keys, issuer, client audience,
times and nonce. It then compares the signed subject with the configured owner
exactly. No email address, first visitor or workspace membership grants access.

Use the intended owner's authenticated Railway account to obtain the user ID.
For example, the following read-only query gives the `me.id` field. Keep the
actual ID out of the repository and public logs.

```sh
railway api 'query { me { id } }' --compact
```

Set the following [service variables](https://docs.railway.com/cli/variable)
in the target environment. Keep values in Railway or a secret manager.
Never put account credentials, client secrets or signing keys in build arguments,
a Docker context or a checked-in file.

| Variable | Value |
| --- | --- |
| `PORT` | `8080` |
| `RELAY_DOMAIN` | The dashboard hostname alone, such as `connect.example.com` |
| `RELAY_SIGNIN_ID` | OAuth client ID |
| `RELAY_SIGNIN_SECRET` | OAuth client secret |
| `RELAY_OWNER` | Exact Railway user ID of the sole owner |
| `RELAY_SESSION_SECRET` | A separate 32-byte random secret encoded as 64 lowercase hex characters |
| `RELAY_MACHINES` | JSON array of authorized machine public keys and names, initially `[]` |

Generate the session secret once and preserve it across upgrades. For example,
after selecting and verifying the target project, environment and service,
pipe the generated value directly to the CLI.

```sh
openssl rand -hex 32 | railway variable set RELAY_SESSION_SECRET --stdin --skip-deploys
```

Leave test variables unset. Hosted deployments have no emergency key, setup
code, alternate identity provider, manual linking form or shared machine origin.

## Register machines

Run the following on each machine in the account that will run its server.

```sh
bloodcode relay prepare --json
```

It creates a key if necessary and prints a JSON object with one field, `key`.
Only the public half leaves the machine. Use a trusted administrative connection
to collect it. Give the machine a short display name and add the public key to
`RELAY_MACHINES`. Replace the placeholder below with the 64 lowercase hex
characters from `prepare`.

```json
[{"name":"Office","key":"<machine-public-key>"}]
```

The relay imports new entries at startup, up to 100 machines in total. The
database remembers each import. **Removing an entry from the variable does
not revoke it.** Use **More → Remove** in the dashboard. A stale variable
cannot silently bring a removed key back. Use a fresh machine key for a new
registration. Rename a registered machine in the dashboard.

## Build and deploy

Use a clean checkout of the intended revision, Node 24 or newer and the
repository root as the working directory. Pick one of the following paths.

**Build in Docker.** The source image installs the pinned Blood toolchain and
builds the Linux x64 relay and the dashboard's WebAssembly client from the
locked workspace.

```sh
context=$(node relay/context.mjs source)
dockerfile=relay/Dockerfile
```

**Build locally.** With the repository's Blood toolchain, LLVM, LLD and native
build prerequisites available, build the Linux x64 server and the trusted
Open all client. The prebuilt image checks both checksums again.

```sh
relay/build.sh image
context=$(node relay/context.mjs prebuilt)
dockerfile=relay/Dockerfile.prebuilt
```

The staging command prints a new temporary directory. It applies the selected
Dockerfile's allowlist, rejects linked files and omits local configuration, compiled
caches and unrelated distribution files. Prebuilt deployments take only
`t3-relay`, `fleet.bundle` and their two matching `.sha256` files from
`relay/dist`. A checksum checks the copy,
so build from a trusted checkout. Inspect the staged files before uploading.

```sh
find "$context" -type f
docker build --platform linux/amd64 -f "$context/$dockerfile" -t bloodcode-relay "$context"
```

In Railway select Dockerfile builds and set the service's Dockerfile path
to the value of `$dockerfile` above. Use the staged directory as the upload
root. Set the three shell variables below to the target project, environment
and service identifiers before using [`railway up`](https://docs.railway.com/cli/up).

```sh
railway up "$context" --path-as-root --project "$project" --environment "$environment" --service "$service"
```

Verify the deployment and `https://connect.example.com/-relay/health`.
Remove the temporary staging directory when finished. Keep the volume for
future deployments. During an upgrade the service can be briefly offline.

### If a deployment fails

Check the health result and deployment log before joining machines. A process
that cannot bind its listener leaves registrations and sessions untouched.
Once the listener is available, startup can already have committed changes to
the volume before a health check passes. A rollback of the image alone cannot
undo a machine import, restore revoked sessions or undo a change of owner.

Reconcile the deployed image, OAuth client, pinned owner, session secret,
machine list and volume together. Restore the intended variables and verify
the actual roster. Explicitly remove any newly imported key that should no
longer have access. Sign in again after an owner or signing key change.
Restoring an older volume may revive a previously removed machine or device.
Reapply all intervening removals and revoke old sessions before resuming use.

## Connect and verify

Start each Bloodcode server if it is not already running. A foreground start
for testing looks like this.

```sh
bloodcode serve --host 127.0.0.1 --port 4773 --no-browser
```

In a second terminal under the same account and home, join the registered
machine. Use the dashboard origin with HTTPS.

```sh
bloodcode relay join https://connect.example.com --name Office --json
bloodcode relay status --json
```

Open the dashboard and choose **Login with Railway**. Confirm that the
registered machines appear. **Open** starts a tracked browser session on an
online machine. **Open all** opens the bundled Bloodcode web client on the
dashboard origin. It uses a browser key for machine access and keeps the
dashboard cookie private. Machine servers cannot supply the dashboard's
client code. In the native app, use the same dashboard origin and Railway
account. A successful sign-in lists all machines. No separate connector or
pairing service runs on them.

If the dashboard works but machine pages fail, check wildcard DNS and TLS.
If a machine cannot join, check the exact public key, the server's home,
the enabled deployment and whether the key was previously removed. If a
login fails, verify the callback, clock, client settings and exact owner ID.
Never work around a rejected login by broadening the account policy.

## Revoke access and recover

- **Devices** lists signed-in apps and browsers. Sign out a lost device or
  choose **Sign out everywhere**. Browser sessions last 30 days. Native
  access tokens last one hour and require proof of the device key. After
  90 days of inactivity a device must sign in again.
- Revocation closes affected relay access and records which machines need to
  forget grants. A disconnected machine must acknowledge that work before
  it receives new traffic. Independent local sessions have their own controls.
- `bloodcode relay leave` disconnects the local server and ends its relayed
  sessions. Use **More → Remove** as well to retire its registration. The
  relay closes existing routes and rejects new traffic immediately. The
  machine clears its pin, active relayed sessions, unused grants and their
  saved approvals when it receives the removal. A disconnected machine learns
  this on its next authenticated connection. Use **leave** locally to end
  access on that machine immediately.
- Rotating `RELAY_SESSION_SECRET`, changing the owner or client ID, or
  changing the relay origin invalidates previous app and browser sessions on
  restart. When replacing a leaked OAuth secret, rotate the session secret too.
- Losing the volume gives the replacement relay a different machine identity.
  Servers pin the original key. Restore a trusted backup or explicitly leave
  and register against the replacement after verifying it. Review registrations
  and revoke old sessions after restoring a backup.
