# Putting bloodcode in place of the official T3

**Not the plan any more.** Since 24 December 2026 Bloodcode has a home, port and service of its own beside T3 Code (see
[PLAN.md](PLAN.md)), and nobody needs these steps. They were rehearsed with builds from before that.

For the day you replace the T3 on a machine that is linked to T3 Connect. State on 2026-12-24, for
bloodcode's target 0.1.18-nightly.20261223.6701 ("6701"). First try it beside your T3 with
`tools/try-connect.sh`. **Never let an agent do the steps below**: stopping the server ends it halfway.

## 6627 cannot open the home again

bloodcode upgrades the database when it starts for the first time, as the official 6701 does. After that an official T3 older
than 6701 refuses to start on it. It changes nothing, but it does not work either. To go back to 6627 all the same, with
the backup from step 3 below:

```
~/bloodcode/t3 service uninstall
cd ~/.t3/userdata
mkdir after-switch && mv statev2.sqlite* after-switch/
cp -p ../before-switch/userdata/statev2.sqlite* .
t3 service install
t3 connect status
```

- **Without that backup:** bloodcode keeps a copy when it is the one that upgrades a 6627 database. In place of the `cp` line:
  `cp -p statev2.migration-178.backup.sqlite statev2.sqlite`.
- **What is lost:** the threads, messages and tool calls since the copy was made. Files, commits and branches stay, and so do
  the sign-ins. `after-switch` still has the newer database, for 6701 or bloodcode.
- **Room:** bloodcode's copy is as large as the database (`ls -lh ~/.t3/userdata/statev2.sqlite`). The backup of step 3
  takes no room on a Mac, and as much as `du -sh ~/.t3/userdata` says on Linux.
- 6701 and newer need none of this.

## Read this first

- **What stays:** threads, projects, settings, the machine's name and keys, its address in T3 Connect and the sign-ins of your
  phone and other computers. Nobody signs in again. Rehearsed on test homes with a stand-in relay, for machines linked with
  `t3 connect` or `t3 up` and for machines linked in the app.
- **What was never tried:** the background service under the real launchd or systemd, and the real T3 Connect.
  The rehearsal used a stand-in for `launchctl`. The official `t3 service` commands were read, not run.
- **What is missing:** see [status/server.md](status/server.md#missing). Agents do not get your MCP servers yet, for example, and
  tasks started by webhooks do not run. If you need something from there every day, wait.
- **It deletes old records**, almost the same as the official T3 does: see [below](#what-a-started-server-deletes).
- **The risk of its cryptography:** see the top of [status/connect.md](status/connect.md).

## Which way back suits you

| | Official 6701 or newer | Old version and backup of the database |
| --- | --- | --- |
| Keeps what you did after the switch | Yes | No: threads and messages since then are gone. Files and commits stay |
| Phone and other computers | Go on as they are | Go on. A device first connected after the switch connects again by itself |
| Time | About as long as a restart | A few minutes more |
| For whom | **Everybody.** Do it this way | Only if 6701 itself troubles you, or the database is damaged |

So **bring the official T3 to 6701 first and use it for a day.** Then the upgrade of the database is done
before bloodcode comes in, both programs can take turns on it, and the way back costs nothing.
After that do not update the official T3 further: a newer one may upgrade the database again, and this bloodcode
could then not open it. For the same reason do not press **Update** for this machine in the app.

## The day before

In a terminal of your own, not one inside T3. `t3` is the official program.

```
t3 update 0.1.18-nightly.20261223.6701      # let running agents finish first
t3 --version && t3 service status
t3 connect status                           # must say that other devices can reach this machine
```

Build bloodcode, and give it the web pages of the official version, which browsers need:

```
cd /path/to/bloodcode
mkdir -p ~/bloodcode
~/.blood/bin/blood pkg fetch && ~/.blood/bin/blood build server -o ~/bloodcode/t3
cp -R ~/.t3/runtime/versions/0.1.18-nightly.20261223.6701/client ~/bloodcode/client
~/bloodcode/t3 --version
```

If your T3 runs in a terminal or in the desktop app and not as the background service, that folder may be missing:
`node server/schema/release/follow.mjs official 0.1.18-nightly.20261223.6701` prints the path of a download that has it.

## The switch

Be at the machine itself, with the phone beside you. The machine is away for a few minutes: T3 Connect gives it a
new tunnel, and the original's authors count 1 to 2 minutes until its address works again.

1. **Wait until no agent works.** Quit the desktop app if it runs on this machine. Its own server cannot share the folder
   with the service.
2. **Stop the official T3:** `t3 service uninstall`. This removes only the service. If yours runs in a terminal, press Ctrl+C there.
   `curl -s http://127.0.0.1:3773/.well-known/t3/environment` must now print nothing (use your own port).
3. **Back up.** On a Mac the copy takes no time and no space. On Linux write `cp -a` instead of `cp -cRp`.
   The copy holds your sign-ins, so keep it private.
   ```
   mkdir -m 700 ~/.t3/before-switch
   cp -cRp ~/.t3/userdata ~/.t3/before-switch/
   [ ! -f ~/.t3/service.env ] || cp -p ~/.t3/service.env ~/.t3/before-switch/
   ```
4. **Start bloodcode:**
   ```
   ~/bloodcode/t3 service install
   ~/bloodcode/t3 service status            # "installed", with a version that ends in +blood.…
   ```
   It copies itself into `~/.t3/runtime/versions` and leaves the official versions there. Port and network settings
   in `service.env` stay. If your T3 ran in a terminal, run `~/bloodcode/t3 serve` there instead.
5. **Answer macOS.** To macOS this is a new program, so it may ask whether `t3` may use folders like Documents, or an external
   disk. Agents wait until you answer. If you gave the old one Full Disk Access, give it to
   `~/.t3/runtime/launcher-blood/t3` too. It may ask again after each new build.

## Does everything still reach it?

1. `~/bloodcode/t3 connect status` must say "✓ Other devices can reach this machine". Give it three minutes.
2. **Phone:** switch Wi-Fi off, so that it really goes through T3 Connect. Open a thread and send a message.
3. **Desktop app or browser on another computer:** open the same thread and see the answer arrive.
   A desktop app on this machine reaches the service if **Settings → Environments → Local environment** is off.
4. Restart the machine once and look again.

Nobody should be asked to sign in. If you are, or the machine appears twice, go back and report it.

From now on use `~/bloodcode/t3` for commands. `t3` is still the official program. For a new build of bloodcode,
build it to the same place and run `~/bloodcode/t3 service install` again.

## Back to the official T3

**With 6701 or newer** (`t3 --version` says which you have):

```
~/bloodcode/t3 service uninstall
t3 service install
t3 connect status
```

**With an older version**, or if the database is damaged: the commands under
[6627 cannot open the home again](#6627-cannot-open-the-home-again).

Put back **only the database**, not all of `userdata`: the sign-in to T3 Connect in `secrets` may have been renewed since,
and the old one may no longer be valid.

If a machine stays unreachable after that, run `t3 connect link` to sign in again. A free account has 3
places, and a stopped machine gives its own up, so do not start a new machine during the switch.

When all is well for a week, delete `~/.t3/before-switch` and `after-switch`.

## What a started server deletes

1. The first start itself deletes nothing. At most it upgrades the database, and then it first keeps a complete copy
   beside it, `userdata/statev2.migration-NUMBER.backup.sqlite`.
2. As soon as bloodcode runs, and every hour after, it deletes the records of internal steps (such as "start this
   turn" or "save a checkpoint") that were finished more than a week ago.
3. For the first time between one minute and six hours after the start, and then every six hours, it deletes entries of the
   change log that are more than a day old, and what is left of threads you had already deleted. The messages, answers
   and tool calls of your other threads are stored apart from that log and stay.
4. Old tool calls and reasoning go only if you turn on "Delete old tool calls", which is off at first, and only while the
   database uses more than 1 GiB. Old means threads left alone for 30 days, or 2 days for delegated ones, and output from
   before a compaction.
5. All of it is in the backup of step 3, made before bloodcode first ran, and comes back with it. What you did since the
   backup is then gone.

6627 and 6701 already do the second and third. Nothing goes that 6701 would keep.

## What was rehearsed

`server/src/connect/check/takeover.sh` on the stand-in relay, on 2026-12-24. After every step the machine was
reachable, its id, keys and public name were the same, the phone went on with its first sign-in and could connect
anew, nobody had signed in, and the project was there:

- Official 6627 → bloodcode as a service → official 6701 → bloodcode → the copy bloodcode kept → 6627.
- Official 6627 → bloodcode as a service → the backup of step 3 → 6627.
- A machine linked by an app: 6627 → bloodcode as a service → 6701 → bloodcode.
- Bloodcode links → 6701 → bloodcode.
- Started as a desktop app starts its server, with a machine linked in the app: 6701 → bloodcode → 6701 → bloodcode on changing ports,
  6627 → bloodcode → the copy bloodcode kept → 6627, and both after a killed server and a killed app. A script played the app.

Not rehearsed: Linux, macOS's questions, the desktop apps themselves, days of use between the steps, and everything
under "What was never tried" above.
