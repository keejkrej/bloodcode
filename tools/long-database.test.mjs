// node --test tools/long-database.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { exportLongDb, longImage, threadId } from "./long-database.mjs";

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
  } finally { result.close(); }
  const changed = new DatabaseSync(src);
  try { changed.exec("UPDATE projection_projects SET scripts_json='[{}]'"); } finally { changed.close(); }
  const refused = path.join(root, "refused.sqlite");
  assert.throws(() => exportLongDb(src, refused, opts), assert.AssertionError);
  assert(!fs.existsSync(refused));
});
