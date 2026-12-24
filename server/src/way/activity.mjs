// Called by check.mjs --feed on an empty test server. No agents or real accounts are run.
import { DatabaseSync } from "node:sqlite";
import { Browser, check, Device, root, until } from "../../../relay/check/stand.mjs";
import { feed, signInDevice } from "../../../relay/check/notifications.mjs";
import path from "node:path";

export async function activity(r, file) {
  const expected = path.join(root, "owner", ".bloodcode", "userdata", "statev2.sqlite");
  if (file !== expected || r.origin !== "http://connect.localhost:" + r.port) throw new Error("Expected an isolated local server");
  const device = await signInDevice(new Device(r, "Phone"), new Browser("198.51.100.15"));
  const stream = await feed(device);
  if (!check("the phone opens its feed", stream.status === 101)) return;
  const { frames, socket } = stream;
  const hello = await until(() => frames.find((f) => f.t === "hello" && f.machines?.length === 1));
  if (!check("one machine is available", !!hello)) { socket.destroy(); return; }
  const machine = hello.machines[0].id;
  const db = new DatabaseSync(file);
  const thread = "notification:test";
  const title = "hidden-activity-test-title";
  let version = 0;
  let cursor = hello.seq;
  const now = () => new Date().toISOString();
  const tick = (kind) => db.prepare(
    "INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, ?, ?, ?, 'user', '{}', '{}', 2)",
  ).run("event-" + ++version, thread, version, kind, now());
  const next = async (what) => {
    const event = await until(() => frames.find((f) => f.t === "thread" && f.seq > cursor && f.what === what && f.thread === thread));
    if (event) cursor = event.seq;
    check("notification " + what, event?.machine === machine && event.at > 0);
  };
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const at = now();
    const meta = { id: thread, projectId: "test", title, createdAt: at };
    db.prepare(
      "INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json) VALUES (?, 'test', ?, 'stand-in', 'default', 'default', ?, ?, ?)",
    ).run(thread, title, at, at, JSON.stringify(meta));
    db.prepare(
      "INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json) VALUES ('ask', ?, 'test', 'user_input', 'pending', ?, ?)",
    ).run(thread, at, JSON.stringify({ id: "ask", kind: "user_input", createdAt: at }));
    tick("runtime-request.updated");
    await next("asks");
    check("the open snapshot includes the pending question", !!await until(() => frames.some((f) => f.open?.some((q) => q.thread === thread && q.machine === machine))));
    db.prepare("DELETE FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ?").run(thread);
    tick("runtime-request.updated");
    await next("clear");
    for (const [ordinal, status, what] of [[1, "completed", "done"], [2, "failed", "failed"]]) {
      db.prepare(
        "INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json) VALUES (?, ?, ?, 'stand-in', ?, ?, ?, '{}')",
      ).run("run-" + ordinal, thread, ordinal, status, at, now());
      tick("run.updated");
      await next(what);
    }
    db.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?").run(JSON.stringify({ ...meta, lastVisitedAt: now() }), thread);
    tick("thread.visit-recorded");
    await next("clear");
    check("the feed omits local thread titles", !JSON.stringify(frames).includes(title));
  } finally {
    db.close();
    socket.destroy();
  }
}
