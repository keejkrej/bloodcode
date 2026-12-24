// node --test tools/long-database.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { exportLongDb, longImage, threadId } from "./long-database.mjs";
import { readyLongProvider } from "./long-home.mjs";

const work = "work", binaryPath = path.join(work, "claude");
const checking = { instanceId: "claudeAgent", driver: "claudeAgent", enabled: true, installed: false, status: "warning" };
const ready = { ...checking, installed: true, status: "ready", version: "2.1.310" };
function providerServer(refresh, binary = binaryPath, providers = [checking]) {
  const settings = { providerInstances: { claudeAgent: { config: { binaryPath: binary } } } };
  const calls = [];
  return { calls, stream(tag, payload) {
    calls.push([tag, payload]);
    const value = tag === "server.getConfig" ? { settings, providers } : refresh;
    return { tag, ended: Promise.resolve(value).then((value) => ({ _tag: "Success", value })) };
  } };
}

test("the first delegation waits for the startup probe of the configured stand-in", async () => {
  const probe = Promise.withResolvers();
  const server = providerServer(probe.promise);
  let done = false;
  const waiting = readyLongProvider(server, work).then(() => { done = true; });
  await new Promise(setImmediate);
  const startedEarly = done;
  probe.resolve({ providers: [ready] });
  await waiting;
  assert.deepEqual(server.calls, [["server.getConfig", {}], ["server.refreshProviders", {}]]);
  assert.equal(startedEarly, false);
});

test("long-thread rejects unexpected providers before refresh and requires a ready stand-in afterwards", async () => {
  for (const server of [providerServer(null, "another"), providerServer(null, binaryPath, [checking, { enabled: true }])]) {
    await assert.rejects(readyLongProvider(server, work), /expected .*stand-in/);
    assert.deepEqual(server.calls, [["server.getConfig", {}]]);
  }
  for (const p of [checking, { ...ready, version: "other" }, { ...ready, installed: false }, { ...ready, status: "error" }]) {
    await assert.rejects(readyLongProvider(providerServer({ providers: [p] }), work), /stand-in did not become ready/);
  }
});

test("the lead announces every turn, including a later turn that starts with delegation", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "long-lead-")));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  // No MCP configuration is supplied. The fake tool returns locally.
  const lead = spawn(process.execPath, [fileURLToPath(new URL("./stand-in-lead.mjs", import.meta.url)), root],
    { cwd: root, env: { LONG_THREAD_GENERATING: "1" }, timeout: 10000 });
  const exit = once(lead, "exit");
  const steps = [];
  const say = (content) => lead.stdin.write(JSON.stringify({ type: "user", message: { content } }) + "\n");
  say("SAY first");
  for await (const line of createInterface({ input: lead.stdout })) {
    const m = JSON.parse(line);
    if (m.type === "system" || m.type === "result") steps.push(m.subtype);
    if (m.type === "assistant" && m.message.content[0]?.type === "tool_use") steps.push(m.message.content[0].name);
    if (m.type === "result") {
      if (steps.length === 2) say("CALL delegate_task {}");
      else lead.stdin.end();
    }
  }
  assert.deepEqual(await exit, [0, null]);
  assert.deepEqual(steps, ["init", "success", "init", "mcp__t3-code__delegate_task", "success"]);
});

test("a synthetic export has no sessions, grants, arbitrary attachments or source scripts", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "long-export-")));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const src = path.join(root, "source.sqlite"), file = path.join(root, "result.sqlite");
  const oldRepo = path.join(root, "source"), repo = path.join(root, "copy");
  const image = longImage(), id = threadId + "-00000000-0000-0000-0000-000000000000";
  const db = new DatabaseSync(src);
  try {
    db.exec(fs.readFileSync(new URL("../server/schema/schema.sql", import.meta.url), "utf8"));
    db.prepare(`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('p','Rewrite',?,'[]','','')`).run(oldRepo);
    db.prepare(`INSERT INTO orchestration_v2_projection_threads
      (thread_id,project_id,title,default_provider,provider_instance_id,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
      VALUES(?,'p','','claudeAgent','claudeAgent','','','','',?)`).run(threadId,
      JSON.stringify({ id: threadId, projectId: "p", modelSelection: { instanceId: "claudeAgent" }, worktreePath: null }));
    db.prepare(`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
      VALUES('long-1',?,'user',0,'','',?)`).run(threadId, JSON.stringify({ createdBy: "user", text: "Turn 1: go on with the next part, and say what is left.\nWORK 1",
        attachments: [{ id, name: "shot.png", mimeType: "image/png", sizeBytes: image.length }] }));
    db.prepare(`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json)
      VALUES('item',?,1,'user_message','completed','','{}')`).run(threadId);
    db.prepare(`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json,application_event_version)
      VALUES('event','thread',?,1,'thread.created','','user','{}','{}',2)`).run(threadId);
    const provider = JSON.stringify({ providerSessionId: "s", nativeThreadRef: { nativeId: "n" }, nativeConversationHeadRef: { nativeId: "m" } });
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_threads
      (provider_thread_id,thread_id,provider,provider_session_id,status,updated_at,payload_json,provider_instance_id)
      VALUES('pt',?,'claudeAgent','s','idle','',?,'claudeAgent')`).run(threadId, provider);
    db.prepare(`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json,application_event_version)
      VALUES('provider','thread',?,2,'provider-thread.updated','','provider',?,'{}',2)`).run(threadId, provider);
    db.prepare(`INSERT INTO orchestration_v2_projection_run_attempts
      (attempt_id,thread_id,run_id,attempt_ordinal,root_node_id,provider,provider_thread_id,status,payload_json)
      VALUES('attempt',?,'run',1,'node','claudeAgent','pt','completed','{"nativeThreadId":"n"}')`).run(threadId);
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns
      (provider_turn_id,thread_id,provider_thread_id,node_id,ordinal,status,payload_json)
      VALUES('turn',?,'pt','node',1,'completed','{"nativeThreadRef":{"nativeId":"n"},"nativeTurnRef":{"nativeId":"t"}}')`).run(threadId);
    db.exec(`
      INSERT INTO auth_sessions(session_id,subject,scopes,method,issued_at,expires_at) VALUES('sample','','','','','');
      INSERT INTO auth_pairing_links(id,credential,method,scopes,subject,created_at,expires_at) VALUES('sample','synthetic','','','','','');
      INSERT INTO layout_command_approvals VALUES('p','sample','test','');
      CREATE TABLE unrelated (id);
      CREATE TRIGGER source_only AFTER INSERT ON projection_projects BEGIN INSERT INTO unrelated VALUES(1); END;
    `);
  } finally { db.close(); }
  const opts = { oldRepo, repo, turns: 1, images: true };
  assert.deepEqual(exportLongDb(src, file, opts), { turns: 1, tasks: 0, items: 1 });
  assert.deepEqual(fs.readFileSync(path.join(root, "attachments", id + ".png")), Buffer.from(image));
  const result = new DatabaseSync(file, { readOnly: true });
  try {
    for (const table of ["auth_sessions", "auth_pairing_links", "layout_command_approvals"])
      assert.equal(result.prepare("SELECT count(*) n FROM " + table).get().n, 0);
    assert.equal(result.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('source_only','unrelated')").get().n, 0);
    assert.equal(result.prepare("SELECT workspace_root FROM projection_projects").get().workspace_root, repo);
    const thread = result.prepare("SELECT provider_session_id,payload_json FROM orchestration_v2_projection_provider_threads").get();
    assert.equal(thread.provider_session_id, null);
    const payload = (table) => JSON.parse(result.prepare("SELECT payload_json FROM orchestration_v2_projection_" + table).get().payload_json);
    assert.deepEqual(payload("run_attempts"), {});
    assert.deepEqual(payload("provider_turns"), { nativeTurnRef: null });
    const replay = result.prepare("SELECT payload_json FROM orchestration_events WHERE event_id='provider'").get();
    for (const body of [thread.payload_json, replay.payload_json]) {
      const row = JSON.parse(body);
      for (const field of ["providerSessionId", "nativeThreadRef", "nativeConversationHeadRef"]) assert.equal(row[field], null);
    }
  } finally { result.close(); }
  const refused = path.join(root, "refused.sqlite");
  const changed = new DatabaseSync(src);
  try {
    changed.prepare(`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,parent_node_id,provider,origin,status,updated_at,payload_json)
      VALUES('child',?,'parent','claudeAgent','app_owned','completed','','{}')`).run(threadId);
    for (const state of ["pending", "claimed"]) {
      // Neither the JSON nor the indexed state can override the other's warning.
      for (const [column, body] of [[state, "delivered"], ["delivered", state]]) {
        changed.prepare("UPDATE orchestration_v2_projection_subagents SET completion_delivery_state=?,payload_json=?")
          .run(column, JSON.stringify({ completionDelivery: { state: body } }));
        assert.throws(() => exportLongDb(src, refused, opts), /unfinished delegated delivery/);
        assert(!fs.existsSync(refused));
      }
    }
    changed.exec("DELETE FROM orchestration_v2_projection_subagents");
    changed.prepare(`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
      VALUES('run',?,1,'claudeAgent','claudeAgent','completed','','{"delegatedCompletion":{"delivery":{"messageId":"wake"}}}')`).run(threadId);
    assert.throws(() => exportLongDb(src, refused, opts), /unfinished delegated delivery/);
    assert(!fs.existsSync(refused));
    changed.exec("DELETE FROM orchestration_v2_projection_runs; UPDATE projection_projects SET scripts_json='[{}]'");
  } finally { changed.close(); }
  assert.throws(() => exportLongDb(src, refused, opts), assert.AssertionError);
  assert(!fs.existsSync(refused));
});
