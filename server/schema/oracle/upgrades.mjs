// Brings invented old databases up to date with the official migrations and with ours, and compares
// everything in them; then kills ours at many moments and looks at what is left.
// usage: node upgrades.mjs DRIVER WORK_DIR [FROM,FROM…] [KILLS]. FROM is a migration, or the release that makes the old
// database. The release is the one in server/src/store/release.blood.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { migrator, source } from "../release/source.mjs";

const [driver, work, starts = "134,162,180,0.1.17-nightly.20261215.6275,0.1.18-nightly.20261222.6627", kills = "30"] = process.argv.slice(2);
const release = /RELEASE: str = "([^"]+)"/.exec(readFileSync(new URL("../../src/store/release.blood", import.meta.url), "utf8"))[1];
const official = await migrator(source(release));
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
let failed = 0;
const check = (ok, text) => { console.log(`${ok ? "ok  " : "FAIL"} ${text}`); if (!ok) failed++; };

const TEXTS = ["plain words", "", "see \\_\\_init\\_\\_.py [a\\_b](x/a_b)", "部署到生产环境 部署", "がんばって検索します", "[Assistant quote](t3-citation://v1/e/t/m?text=quoted+words&start=0&end=5&prefix=&suffix=&comment=why%3F) and",
  "    code \\_ kept\nprose \\_ read", "&#91;x&#93;", "Ultrathink: \r\n\u000b\u000c go", "/compact", "\r\u000b\u000c/compact ", "it’s ‘so’", "résumé", "한글 텍스트", "C:\\logs[old]\\.t3 \\[x\\]", "KLM ^M^K^L text"];

/** Rows for every table: some shapes the migrations look for, and one plain row each for the rest. */
function fill(file, messages) {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all().map((t) => t.name)
    .filter((n) => !n.startsWith("sqlite_") && !n.includes("_search") && n !== "effect_sql_migrations");
  let skipped = 0;
  const put = (table, values) => {
    const columns = db.prepare(`SELECT name, type, "notnull" AS must, dflt_value AS def FROM pragma_table_info('${table}')`).all();
    const row = columns.map((c) => values[c.name] !== undefined ? values[c.name] : !c.must || c.def !== null ? undefined
      : /INT/.test(c.type) ? 1 : c.name.endsWith("_json") ? "{}" : c.name.endsWith("_at") ? "2026-12-16T00:00:00.000Z" : `${c.name}-${values.n ?? 0}`);
    const used = columns.filter((_, i) => row[i] !== undefined);
    try {
      db.prepare(`INSERT INTO "${table}" (${used.map((c) => c.name)}) VALUES (${used.map(() => "?")})`).run(...row.filter((v) => v !== undefined));
    } catch { skipped++; }
  };
  db.exec("BEGIN");
  for (const table of tables) for (let n = 0; n < 3; n++) put(table, { n });
  const P = "orchestration_v2_projection_";
  const kinds = [{}, { lineage: { relationshipToParent: "subagent", rootThreadId: "thread-0" } }, { lineage: { sideChat: true } }, { settledOverride: "settled", settledAt: "2026-12-10" },
    { group: { id: "g1" } }, { handoff: { state: "departed" } }, { pullRequest: { number: 7 } }, { delegatedFrom: { environmentId: "e", threadId: "t" } }];
  kinds.forEach((payload, n) => put(`${P}threads`, { n, thread_id: `thread-${n}`, project_id: `p-${n % 2}`, archived_at: n === 3 ? "2026-12-11" : undefined, deleted_at: n === 6 ? "2026-12-12" : undefined, payload_json: JSON.stringify(payload) }));
  for (let n = 0; n < messages; n++) {
    const text = TEXTS[n % TEXTS.length] + (n >= TEXTS.length * 8 ? ` ${n} ${"lorem ipsum ".repeat(n % 40)}` : "");
    put(`${P}messages`, { n, message_id: `message-${n}`, thread_id: `thread-${Math.floor(n / TEXTS.length) % 9}`, role: n % 3 ? "assistant" : "user", streaming: n % 11 === 10 ? 1 : 0, run_id: `run-${n % 20}`,
      payload_json: n % 97 === 96 ? JSON.stringify({ text: null }) : JSON.stringify({ text, ...(n % 5 === 0 ? { createdBy: "agent" } : {}) }), search_text: n % 13 === 12 ? "stale text" : undefined });
  }
  // Gaps in the row numbers the search index goes by.
  db.exec(`DELETE FROM ${P}messages WHERE rowid % 17 = 3`);
  for (let n = 0; n < 60; n++) {
    put(`${P}turn_items`, { n, turn_item_id: `item-${n}`, thread_id: `thread-${n % 9}`, ordinal: (n - 5) * 1_000_003, type: n % 2 ? "dynamic_tool" : "command_execution", updated_at: n % 3 ? "2026-12-16" : "2026-12-01",
      payload_json: JSON.stringify({ toolName: n % 4 === 1 ? "mcp__t3-code__t3_widget_set" : "other", output: {} }) });
    put(`${P}runs`, { n, run_id: `run-${n}`, thread_id: `thread-${n % 9}`, ordinal: n, status: ["completed", "running", "rolled_back"][n % 3], payload_json: JSON.stringify({ userMessageId: `message-${n}`, freshContext: n % 2 === 0 }) });
    put(`${P}context_handoffs`, { n, context_handoff_id: `handoff-${n}`, thread_id: `thread-${n % 9}`, payload_json: JSON.stringify({ delivery: { status: "injected" }, updatedAt: "2026-12-16" }) });
  }
  db.exec("COMMIT; PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE)");
  const count = tables.filter((t) => db.prepare(`SELECT 1 FROM "${t}" LIMIT 1`).get()).length;
  db.close();
  return `${count} of ${tables.length} tables with rows, ${skipped} rows refused by a constraint`;
}

/** Every object, row and indexed word of a database, by name. */
function contents(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  const out = new Map();
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_schema").all();
  for (const o of objects) out.set(`${o.type} ${o.name}`, o.sql ?? "");
  const virtual = objects.filter((o) => /^CREATE VIRTUAL/i.test(o.sql ?? "")).map((o) => o.name);
  for (const { type, name } of objects) {
    if (type !== "table" || virtual.some((v) => name === v || name.startsWith(`${v}_`))) continue;
    const hash = createHash("sha256");
    const what = name === "effect_sql_migrations" ? "migration_id, name" : "*";
    const keyed = /WITHOUT ROWID/i.test(out.get(`table ${name}`));
    let n = 0;
    for (const row of db.prepare(`SELECT ${keyed ? "" : "rowid AS rowid_, "}${what} FROM "${name}"${keyed ? "" : " ORDER BY rowid"}`).iterate()) { hash.update(JSON.stringify(row)); n++; }
    out.set(`rows of ${name}`, `${n} ${hash.digest("hex")}`);
  }
  for (const name of virtual) {
    db.exec(`CREATE VIRTUAL TABLE temp.words USING fts5vocab(main, ${name}, 'instance')`);
    const hash = createHash("sha256");
    let n = 0;
    for (const row of db.prepare("SELECT term, doc, col, offset FROM temp.words ORDER BY 2, 4, 1").iterate()) { hash.update(JSON.stringify(row)); n++; }
    out.set(`words of ${name}`, `${n} ${hash.digest("hex")}`);
    db.exec("DROP TABLE temp.words");
  }
  const fine = db.prepare("PRAGMA integrity_check").all();
  out.set("integrity", JSON.stringify(fine));
  db.close();
  return out;
}
const differences = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
const home = (name) => { const dir = join(work, name); rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, "userdata"), { recursive: true }); return { dir, db: join(dir, "userdata/statev2.sqlite") }; };

for (const from of starts.split(",").filter(Boolean)) {
  const maker = /^\d+$/.test(from) ? official : await migrator(source(from));
  const start = maker === official ? Number(from) : maker.head;
  const [old, theirs, ours] = [`old-${start}`, `theirs-${start}`, `ours-${start}`].map(home);
  await maker.migrate(old.db, start);
  const filled = fill(old.db, 1500);
  for (const to of [theirs, ours]) copyFileSync(old.db, to.db);
  await official.migrate(theirs.db);
  const run = spawnSync(driver, ["upgrade", ours.dir], { encoding: "utf8" });
  const [was, a, b] = [old, theirs, ours].map((h) => contents(h.db));
  const wrong = run.status === 0 ? differences(a, b) : [run.stderr];
  check(wrong.length === 0, `from ${start}${maker === official ? "" : ` (${from})`}: ${filled}; ${a.size} things compared${wrong.length ? `, DIFFERENT: ${wrong.join("; ")}` : ""}`);
  const copy = join(ours.dir, `userdata/statev2.migration-${start}.backup.sqlite`);
  check(existsSync(copy) && differences(was, contents(copy)).length === 0, `from ${start}: the copy holds the old database`);
  await official.migrate(ours.db);
  check(differences(a, contents(ours.db)).length === 0, `from ${start}: the official migrations find nothing left to do`);
}

// Killed at any moment, the database is the old one or the new one, for both servers.
if (Number(kills) > 0) {
  const old = home("old-big");
  await official.migrate(old.db, 147);
  fill(old.db, 8_000);
  const was = contents(old.db);
  const whole = home("whole");
  copyFileSync(old.db, whole.db);
  const began = Date.now();
  spawnSync(driver, ["upgrade", whole.dir]);
  const took = Date.now() - began;
  const now = contents(whole.db);
  const left = { old: 0, new: 0 };
  let bad = 0, halves = 0;
  for (let n = 0; n < Number(kills); n++) {
    const at = home("killed");
    copyFileSync(old.db, at.db);
    const child = spawn(driver, ["upgrade", at.dir], { stdio: "ignore" });
    const over = new Promise((done) => child.on("exit", done));
    await Promise.race([sleep(1.3 * took * (n + 0.5) / Number(kills)), over]);
    child.kill("SIGKILL");
    await over;
    if (readdirSync(join(at.dir, "userdata")).some((f) => f.endsWith(".partial"))) halves++;
    // Read through a copy, as opening it would already clean it up.
    const seen = home("seen");
    for (const end of ["", "-wal"]) if (existsSync(at.db + end)) copyFileSync(at.db + end, seen.db + end);
    const found = contents(seen.db);
    const state = differences(found, was).length === 0 ? "old" : differences(found, now).length === 0 ? "new" : "";
    if (state) left[state]++; else bad++;
    // One half goes on with ours, the other with the official migrations.
    if (n % 2) await official.migrate(at.db); else spawnSync(driver, ["upgrade", at.dir]);
    if (differences(contents(at.db), now).length) bad++;
    if (readdirSync(join(at.dir, "userdata")).some((f) => f.endsWith(".partial")) && n % 2 === 0) bad++;
  }
  check(bad === 0, `killed ${kills} times within ${took} ms (${Math.round(statSync(old.db).size / 1e6)} MB): ${left.old} times the old database was left, ${left.new} times the new one, ${halves} times an unfinished copy; every next start finished the work`);
}
process.exitCode = failed ? 1 : 0;
