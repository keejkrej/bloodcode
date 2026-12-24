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
