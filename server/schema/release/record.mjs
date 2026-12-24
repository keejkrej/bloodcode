// What each official migration does, as SQL. A migration that reads rows cannot be written down
// like that: it is marked, and server/src/store/steps.blood must hold its counterpart.
import { DatabaseSync, StatementSync } from "node:sqlite";

let seen;
for (const verb of ["all", "get", "run", "iterate"]) {
  const original = StatementSync.prototype[verb];
  StatementSync.prototype[verb] = function (...params) {
    seen?.push({ sql: this.sourceSQL, params });
    return original.apply(this, params);
  };
}
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  seen?.push({ sql, params: [] });
  return exec.call(this, sql);
};

const OWN = /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\b|effect_sql_migrations/i;
const READS = /^\s*(SELECT|WITH)\b/i;
const OF_SCHEMA = /\b(pragma_\w+|sqlite_master|sqlite_schema)\b/i;

/** Runs `migrate` and returns its statements, and which of them read or were given values. */
export async function recorded(migrate) {
  seen = [];
  try {
    await migrate();
  } finally {
    var taken = seen;
    seen = undefined;
  }
  const own = taken.filter(({ sql }) => !OWN.test(sql));
  return {
    // SQLite keeps the blanks at the end of a definition, so they stay.
    statements: own.filter(({ sql }) => !READS.test(sql)).map(({ sql }) => sql.trimStart()),
    needsCode: own.filter(({ sql, params }) => !OF_SCHEMA.test(sql) && (READS.test(sql) || params.length > 0)).map(({ sql }) => sql.trim()),
  };
}

const quoted = (v) => v === null ? "NULL" : typeof v === "number" || typeof v === "bigint" ? `${v}` : `'${String(v).replaceAll("'", "''")}'`;

/** Everything in a database this release just created, as a script that creates it again. */
export function dumped(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid").all();
    const virtual = all.filter((o) => /^CREATE VIRTUAL/i.test(o.sql)).map((o) => o.name);
    const kept = all.filter((o) => !o.name.startsWith("sqlite_") && !virtual.some((v) => o.name.startsWith(`${v}_`) && o.type === "table"));
    const out = kept.map((o) => o.sql);
    for (const { name } of kept.filter((o) => o.type === "table" && !virtual.includes(o.name))) {
      const columns = db.prepare(`SELECT name FROM pragma_table_info('${name}')`).all().map((c) => c.name)
        .filter((c) => name !== "effect_sql_migrations" || c !== "created_at");
      for (const row of db.prepare(`SELECT ${columns.join(", ")} FROM "${name}"`).all())
        out.push(`INSERT INTO ${name}(${columns.join(",")}) VALUES(${columns.map((c) => quoted(row[c])).join(",")})`);
    }
    return out;
  } finally {
    db.close();
  }
}

/** The names and text of a database's tables, indexes and triggers. */
export function shape(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return new Map(db.prepare("SELECT type, name, sql FROM sqlite_schema").all().map((o) => [`${o.type} ${o.name}`, o.sql ?? ""]));
  } finally {
    db.close();
  }
}
