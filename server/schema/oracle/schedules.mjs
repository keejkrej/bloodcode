// Compares when we run a task next with the original's code, on random schedules in many time zones.
// usage: node schedules.mjs DRIVER DB_FILE REFERENCE_DIR WORK_DIR [ROUNDS] [SEED]
// REFERENCE_DIR is the original's repository. WORK_DIR must hold the `effect` package it uses:
// `npm install --ignore-scripts effect@4.2.0` there first.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [driver, file, reference, work, rounds = "3000", seed = "1"] = process.argv.slice(2);
const source = readFileSync(join(reference, "apps/server/src/scheduledTasks/Schedule.ts"), "utf8");
const imported = /import \{\s*MIN_SCHEDULED_TASK_INTERVAL_MS,[\s\S]*?from "@t3tools\/contracts\/scheduledTask";/;
if (!imported.test(source)) throw new Error("the original's Schedule.ts has changed");
const copy = resolve(work, "Schedule.ts");
mkdirSync(work, { recursive: true });
writeFileSync(copy, source.replace(imported, "const MIN_SCHEDULED_TASK_INTERVAL_MS = 60_000;\ntype ScheduledTaskSchedule = any;"));
const original = await import(pathToFileURL(copy).href);
writeFileSync(resolve(work, "date.ts"), 'export * from "effect/DateTime";');
const DateTime = await import(pathToFileURL(resolve(work, "date.ts")).href);

let state = Number(seed) >>> 0;
const random = (n) => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const pick = (list) => list[random(list.length)];
// Zones whose rules changed lately differ between the tables of Node and of the system.
const zones = ["Europe/Berlin", "America/New_York", "America/Nuuk", "America/Los_Angeles", "Asia/Kolkata", "Asia/Tokyo", "Australia/Lord_Howe", "Pacific/Auckland", "Pacific/Kiritimati", "Africa/Casablanca", "America/Sao_Paulo", "America/Santiago", "Asia/Beirut", "UTC", "Pacific/Chatham"];
const iso = (ms) => new Date(ms).toISOString();
const begin = Date.parse("2025-01-01T00:00:00Z");
const minute = 60_000;

// Half of the moments lie around a change of the zone's clock.
const changes = (zone) => {
  const offset = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms;
  };
  const out = [];
  for (let d = 0; d < 900; d++) {
    let low = begin + d * 86_400_000, high = low + 86_400_000;
    if (offset(low) === offset(high)) continue;
    const before = offset(low);
    while (high - low > minute) {
      const mid = low + Math.floor((high - low) / 2 / minute) * minute;
      if (offset(mid) === before) low = mid; else high = mid;
    }
    out.push(high);
  }
  return out;
};
const clock = () => `${random(4) ? String(random(5)).padStart(2, "0") : random(24)}:${String(pick([0, 1, 15, 30, 45, 59])).padStart(2, "0")}`;
const schedule = (near) => {
  const kind = random(8);
  if (kind === 0) return { type: "interval", everyMs: pick([1, 59_999, 60_000, 61_001, 3_600_000, 86_400_000, 8.64e15, 9e15]) };
  if (kind === 1) return { type: "once", runAt: pick([iso(near + (random(5) - 2) * minute), iso(near).replace("Z", "+00:00"), iso(near).replace(/T.*/, "T01:30:00-05:00")]) };
  if (kind === 2) return { type: "webhook", signature: null };
  return { type: "fixed_time", timeOfDay: clock(), ...(random(2) ? { weekdays: Array.from({ length: random(9) }, () => random(7)) } : {}) };
};

let asked = 0, wrong = 0;
await Promise.all(zones.map(async (zone) => {
  const child = spawn(driver, [file], { env: { ...process.env, TZ: zone }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const turns = changes(zone);
  const cases = Array.from({ length: Number(rounds) }, () => {
    const near = turns.length && random(2) ? pick(turns) + (random(4 * 1440) - 2 * 1440) * minute + pick([0, 1, -1]) : begin + random(900 * 1440) * minute;
    const s = schedule(near);
    return { schedule: s, other: random(3) ? schedule(near) : { ...s }, from: near, due: near + pick([-1, 1]) * random(3 * 1440) * minute, tz: zone };
  });
  child.stdin.end(cases.map((input) => `${JSON.stringify({ method: "SCHEDULE", input })}\n`).join(""));
  // The service that asks turns a moment no date can hold into none.
  const at = (value) => (value === null || !(DateTime.toEpochMillis(value) <= 8.64e15) ? null : DateTime.toEpochMillis(value));
  const safe = (work) => { try { return at(work()); } catch { return null; } };
  for (const c of cases) {
    const now = DateTime.makeZonedUnsafe(c.from, { timeZone: zone });
    const due = DateTime.makeUnsafe(c.due);
    const want = [
      safe(() => original.nextScheduledRunAt(c.schedule, now)), safe(() => original.nextScheduledRunAt(c.schedule, now, due)),
      safe(() => original.currentFixedTimeSlot(c.schedule, now)), safe(() => original.rezonedFixedTimeSlot(c.schedule, due, now)),
      original.isMissedFixedTimeRun(c.schedule, due, now), original.isSameSchedule(c.schedule, c.other), zone,
    ];
    const got = JSON.parse((await lines.next()).value).output;
    asked += 1;
    if (JSON.stringify(got) === JSON.stringify(want)) continue;
    wrong += 1;
    if (wrong <= 10) console.log(zone, JSON.stringify(c), "\n  original", JSON.stringify(want), "\n  ours    ", JSON.stringify(got));
  }
}));
console.log(`${asked} questions in ${zones.length} time zones, ${wrong} answered differently`);
process.exitCode = wrong === 0 ? 0 : 1;
