// Gives threads their titles with a stand-in for the Codex program, and writes down what came of it
// and what the model was asked, to compare the official server with ours. No real model is called.
// usage: node titles.mjs ORIGIN TOKEN_FILE HOME_DIR WORK_DIR OUT_FILE    (PAIRING: a pairing token)
// The server's home must be fresh. This script writes its settings.json.
import { chmodSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, homeDir, work, out] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const root = realpathSync(work);
const home = realpathSync(homeDir);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => {
  if (exit._tag !== "Success") throw new Error(JSON.stringify(exit));
  return exit.value;
};

// The words SLOW, FAIL and REFUSE in a message, and TITLE=…, say what the stand-in does.
const asked = join(root, "asked");
mkdirSync(asked);
mkdirSync(join(root, "project"));
const codex = join(root, "codex");
writeFileSync(codex, `#!/bin/sh
case "$*" in
  *'mcp list'*) echo '[]'; exit 0;;
  *--output-last-message*) ;;
  *--version*) echo 'codex-cli 0.140.0'; exit 0;;
  *) exit 1;;
esac
in=$(mktemp ${asked}/XXXXXXXX); cat > "$in"
while [ $# -gt 0 ]; do [ "$1" = --output-last-message ] && to=$2; shift; done
if grep -q SLOW "$in"; then sleep 3; fi
if grep -q FAIL "$in"; then printf 'first line\\nThe model is not there.\\n' >&2; exit 3; fi
if grep -q REFUSE "$in"; then echo 'unexpected status 401 Unauthorized' >&2; exit 3; fi
printf '{"title":"%s","needsRefinement":false}' "$(sed -n 's/.*TITLE=\\([A-Za-z_]*\\).*/\\1/p' "$in" | tail -1 | tr _ ' ')" > "$to"
`);
chmodSync(codex, 0o755);
writeFileSync(join(home, "userdata/settings.json"), JSON.stringify({
  providerInstances: {
    codex: { driver: "codex", enabled: true, config: { binaryPath: codex } },
    claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: "/nowhere/claude" } },
  },
  textGenerationModelSelection: { instanceId: "codex", model: "gpt-6-luna" },
}));
await wait(3000);
ok(await client.call("projects.mutate", { commandId: "p", projectId: "p", type: "project.create", title: "Kitchen", workspaceRoot: join(root, "project") }));

const model = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };
const db = () => new DatabaseSync(join(home, "userdata/statev2.sqlite"), { timeout: 5000 });
const rows = (sql, ...args) => {
  const d = db();
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};
const command = (type, id, name, more = {}) => client.call("orchestration.dispatchCommand", { type, commandId: name, threadId: id, ...more });
const create = async (id, title) => ok(await command("thread.create", id, `new-${id}`, { createdBy: "user", creationSource: "web", projectId: "p", title, modelSelection: model, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null }));
const say = (id, text, more = {}, name = `say-${id}`) => command("message.dispatch", id, name, { messageId: name, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, ...more });
const again = (id, name = `again-${id}`) => command("thread.metadata.update", id, name, { regenerateTitle: true });
const rename = (id, title) => command("thread.metadata.update", id, `rename-${id}-${title}`, { title });
const project = async (id) => ok(await client.call("orchestration.getThreadProjection", { threadId: id }));
/** Waits until no title is on its way. */
const settled = async (id) => {
  for (let i = 0; i < 300; i++) {
    const p = await project(id);
    const owed = rows("SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id = ? AND effect_type = 'thread-title.generate' AND status IN ('pending', 'running')", id);
    if (!p.thread.titleRegeneration && owed.length === 0) return p;
    await wait(100);
  }
  throw new Error(`${id} still waits for a title`);
};
/** Puts words into a thread that no agent said. */
const insert = (id, messages) => {
  const d = db();
  const like = d.prepare("SELECT * FROM orchestration_v2_projection_messages WHERE thread_id = ? LIMIT 1").get(id);
  messages.forEach(([role, text, more = {}], i) => {
    const at = `2099-01-01T00:00:${String(i).padStart(2, "0")}.000Z`;
    const row = { ...like, message_id: `${id}-extra-${i}`, role, created_at: at, updated_at: at };
    row.payload_json = JSON.stringify({ ...JSON.parse(like.payload_json), id: row.message_id, role, text, createdAt: at, updatedAt: at, ...more });
    const names = Object.keys(row);
    d.prepare(`INSERT INTO orchestration_v2_projection_messages (${names.join()}) VALUES (${names.map(() => "?").join()})`).run(...Object.values(row));
  });
  d.close();
};

const jobs = {
  async first() {
    await create("first", "New thread");
    await say("first", "Please make the tea timer ring TITLE=Tea_timer_ring", { titleSeed: "Please make the tea timer ring" });
    await settled("first");
    ok(await again("first"));
    await settled("first");
    insert("first", [
      ["assistant", "It rings now."], ["user", "And the oven one too " + "x".repeat(3000)], ["system", "hidden"],
      ["assistant", "Both ring.\n" + "é😀".repeat(1500)], ["user", "/compact"], ["user", "a notice", { createdBy: "agent", creationSource: "server" }],
      ["user", "Thanks, TITLE=Kitchen_timers"], ["assistant", "z".repeat(5000)], ["assistant", "Done."],
    ]);
    ok(await again("first", "again-more"));
    await settled("first");
  },
  async named() {
    await create("named", "My own name");
    await say("named", "Work on this TITLE=No", { titleSeed: "Work on this" });
    await settled("named");
  },
  async numbered() {
    await create("numbered", "Claude thread 12");
    await say("numbered", "Count the spoons TITLE=Spoon_count", { titleSeed: "Count the spoons" });
    await settled("numbered");
  },
  async unseeded() {
    await create("unseeded", "New thread");
    await say("unseeded", "No title please TITLE=No");
    await settled("unseeded");
  },
  async renamed() {
    await create("renamed", "New thread");
    await say("renamed", "SLOW work TITLE=Too_late", { titleSeed: "SLOW work" });
    await wait(1500);
    ok(await rename("renamed", "Mine"));
    await wait(3500);
    await settled("renamed");
    ok(await again("renamed"));
    await settled("renamed");
  },
  async twice() {
    await create("twice", "New thread");
    await say("twice", "SLOW work TITLE=Once", { titleSeed: "SLOW work" });
    await wait(1000);
    ok(await again("twice"));
    await settled("twice");
  },
  async fails() {
    await create("fails", "New thread");
    await say("fails", "This will FAIL", { titleSeed: "This will" });
    await settled("fails");
    ok(await again("fails"));
    await settled("fails");
  },
  async refused() {
    await create("refused", "New thread");
    await say("refused", "They REFUSE this", { titleSeed: "They" });
    await settled("refused");
  },
  async compact() {
    await create("compact", "New thread");
    await say("compact", "/compact", { titleSeed: "/compact" }, "compact-1");
    await wait(1000);
    await say("compact", "Now the subject TITLE=Subject_found", {}, "compact-2");
    await settled("compact");
  },
  async empty() {
    await create("empty", "New thread");
    ok(await again("empty"));
    await settled("empty");
  },
  async launched() {
    ok(await client.call("orchestration.launchThread", { commandId: "launch", threadId: "launched", projectId: "p", title: "Bake a cake for", generateTitle: true, modelSelection: model, runtimeMode: "approval-required", interactionMode: "default",
      workspaceStrategy: { type: "root" }, initialMessage: { messageId: "m-launched", text: "Bake a cake for tomorrow TITLE=Cake_for_tomorrow", attachments: [] }, creationSource: "web" }));
    await settled("launched");
  },
  async forked() {
    await create("source", "Bread baking");
    await say("source", "How do I bake bread TITLE=Bread");
    await create("forked", "Bread baking (fork)");
    const run = (await project("source")).runs[0].id;
    const d = db();
    d.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.forkedFrom', json(?)) WHERE thread_id = 'forked'").run(JSON.stringify({ type: "run", threadId: "source", runId: run }));
    d.close();
    await say("forked", "Now without yeast TITLE=Bread_without_yeast", { titleSeed: "Now without yeast" });
    await settled("forked");
    ok(await again("forked"));
    await settled("forked");
  },
};
await Promise.all(Object.values(jobs).map((job) => job()));

const found = {};
for (const id of [...Object.keys(jobs), "source"]) {
  const p = await project(id);
  const pick = ({ title, titleRenamed, titleRegeneration, lastTitleRegeneration }) => ({ title, titleRenamed, titleRegeneration, lastTitleRegeneration });
  found[id] = {
    thread: pick(p.thread),
    events: rows("SELECT event_type, command_id, payload_json FROM orchestration_events WHERE stream_id = ? AND event_type LIKE 'thread.%' ORDER BY sequence", id).map((e) => ({ type: e.event_type, command: e.command_id, ...pick(JSON.parse(e.payload_json)) })),
    effects: rows("SELECT effect_id, status, payload_json FROM orchestration_v2_effect_outbox WHERE thread_id = ? AND effect_type LIKE '%title%' ORDER BY rowid", id),
    receipts: rows("SELECT command_id, status, error, command_type FROM orchestration_command_receipts WHERE aggregate_id = ? AND command_id LIKE '%title%' ORDER BY rowid", id),
  };
}
found.asked = readdirSync(asked).map((f) => readFileSync(join(asked, f), "utf8")).sort();
writeFileSync(out, JSON.stringify(found, null, 1).replaceAll(root, "WORK").replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z/g, "TIME") + "\n");
console.log(`${found.asked.length} questions, ${Object.values(found).map((f) => f.thread?.title).filter(Boolean).join(" | ")}`);
client.close();
process.exit(0);
