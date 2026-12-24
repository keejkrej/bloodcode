# Following an official release

One release at a time is what our server speaks: its database, its calls, its settings. That release
is recorded in `server/src/store/release.blood`, which `follow.mjs` writes. Nothing else names the
version in code.

Set `T3_RELEASES` to a folder that stays; about 60 MB of source go there per release.

1. **Look.** `node follow.mjs compare OLD NEW` lists new migrations and what each runs, changed tables,
   indexes and triggers, new and removed RPCs, every changed line of the contracts, and the server
   files that changed most. `NEEDS CODE` marks a migration that reads rows and computes something.
2. **Record.** `node follow.mjs record NEW` rewrites `../schema.sql`, `../steps.sql` and
   `release.blood`. It exits 1 while a migration needs code that `server/src/store/steps.blood` lacks:
   write it there and give its number an arm in `finish_step`.
3. **Settings.** Start the official server on a fresh home (below), save the answer of
   `server.getSettings` and the `keybindings.json` it wrote, and run
   `node server/src/config/defaults.gen.mjs SETTINGS.json KEYBINDINGS.json`.
4. **Behaviour.** The database being right does not mean the server is. Read the changed contract
   lines and server files. Claim a new capability only once we do what it promises.
5. **Check**, all in `../oracle`, all with invented data:

| Script | What it proves |
| --- | --- |
| `upgrades.mjs DRIVER WORK 134,162,…` | Old databases, filled with made-up rows, become the same with our steps as with the official ones. Then it kills ours at many moments: the old or the new database must be left, never something between. FROM may also be a release, whose own code then makes the database. |
| `search-text.mjs DRIVER` | The search columns follow the official rules, on made-up texts. |
| `upgrade-homes.mjs T3 OFFICIAL WORK PORT HOME…` | Both servers bring real test homes up to date, swap them, and say the same about every thread. |
| `../driver/check.sh WORK` | The recorded answers still hold on an upgraded database. |

`DRIVER` comes from `../driver/build.sh WORK FILE`.

## The official server to compare with

`node follow.mjs official VERSION` downloads the published program, checks its checksum and prints its
path. Nothing is installed. `T3_OFFICIAL=THAT_PATH tools/oracle.sh PORT HOME` runs it on a home of
its own. Never on `~/.t3`, nor on a copy of a real home.

## What an upgrade does

Only a server that starts upgrades, while it holds the home's ownership lock. Other commands refuse an
older database (exit 76) and leave it alone; so does everything with a newer one.

- Before the first change it writes `userdata/statev2.migration-N.backup.sqlite`, where N is the
  migration the database was at, and says so. The copies of the last two upgrades stay.
- All steps run in one transaction. After a crash or a kill the old database is still there, and the
  next start does it again.
- It reaches back to migration 134. Older homes, and databases whose migrations have other names
  than the official ones, are refused with advice to start the official T3 once.

**Going back** to an older T3: stop the server, move `statev2.sqlite`, `statev2.sqlite-wal` and
`statev2.sqlite-shm` aside, and copy the backup to `statev2.sqlite`. Work done since is not in it.
`upgrade-homes.mjs` with `T3_BEFORE` does exactly this with the older release.

## What a started server deletes

For someone who switches from 6627, whose own server already does the second and third:

1. The first start changes the shape of the database and deletes none of its content; just before, it
   writes a complete copy beside it, `userdata/statev2.migration-178.backup.sqlite`.
2. As soon as it runs, and every hour after, it deletes the records of internal steps (such as "start
   this turn" or "save a checkpoint") that were finished more than a week ago.
3. For the first time between one minute and six hours after the start, and then every six hours, it
   deletes entries of the change log that are more than a day old, and what is left of threads you had
   already deleted; the messages, answers and tool calls of your other threads are stored apart from
   that log and stay.
4. Old tool calls and reasoning (threads left alone for 30 days, delegated ones for 2, and output from
   before a compaction) go only if you turn on "delete old tool calls", which is off at first, and only
   while the database uses more than 1 GiB.
5. To get everything back, stop the server, move `statev2.sqlite`, `statev2.sqlite-wal` and
   `statev2.sqlite-shm` out of `userdata`, copy the backup to `statev2.sqlite` and start the old T3;
   what you did since is not in it, and the backup stays until the second upgrade after this one.

Nothing goes that 6701 would keep (`tidy.mjs`). The backups are ours alone: the original makes none.
