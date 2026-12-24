"""Fills a database with made-up long threads, for paging tests. No thread has work left to do.
usage: long.py FROM.sqlite OUT.sqlite [THREADS]   (FROM is the recorded reads.sqlite)
With THREADS it makes that many threads the size of a real home's instead: 90 items each on average, 6 KB an item."""
import json, os, random, sqlite3, subprocess, sys

source, out = sys.argv[1:3]
crowd = int(sys.argv[3]) if len(sys.argv) > 3 else 0
subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "empty.py"), source, out], check=True)
db = sqlite3.connect(out)
db.execute("ATTACH ? AS old", (source,))
for (table,) in db.execute("SELECT name FROM old.sqlite_schema WHERE type = 'table' AND name LIKE '%project%' AND name NOT LIKE '%projection_%' OR name = 'orchestration_v2_projection_projects'").fetchall():
    db.execute(f'INSERT OR IGNORE INTO "{table}" SELECT * FROM old."{table}"')
db.execute("INSERT INTO orchestration_events SELECT * FROM old.orchestration_events WHERE aggregate_kind = 'project'")
old_thread = json.loads(db.execute("SELECT payload_json FROM old.orchestration_v2_projection_threads WHERE thread_id = 'a-thread-1'").fetchone()[0])
db.commit()
db.execute("DETACH old")
rand = random.Random(7)
second = [0]
MODEL = {"instanceId": "claudeAgent", "model": "claude-haiku-5-5"}


def now():
    second[0] += 1
    s = second[0]
    return f"2026-11-{1 + s // 86400:02}T{s // 3600 % 24:02}:{s // 60 % 60:02}:{s % 60:02}.000Z"


def put(table, **row):
    names = ", ".join(row)
    db.execute(f"INSERT INTO orchestration_v2_projection_{table} ({names}) VALUES ({', '.join('?' * len(row))})", list(row.values()))


def text(size):
    words = "alpha beta gamma delta epsilon zeta eta theta iota kappa".split()
    return " ".join(rand.choice(words) for _ in range(min(size, 9000) // 4 + 1))[:min(size, 9000)] * (size // 9000 or 1)


class Thread:
    def __init__(self, name, fork=None):
        self.id, self.runs, self.items, self.run = name, 0, 0, None
        at = now()
        thread = dict(old_thread, id=name, title=name, createdAt=at, updatedAt=at, activeProviderThreadId=None, lastVisitedAt=None,
                      branch=None, settledOverride="settled", settledAt=at, lineage={"parentThreadId": None, "relationshipToParent": None, "rootThreadId": name})
        kept = None
        if fork:
            thread["forkedFrom"] = {"type": "run", "threadId": fork[0].id, "runId": fork[1]}
            thread["lineage"] = {"parentThreadId": fork[0].id, "relationshipToParent": "fork", "rootThreadId": fork[0].id}
            kept = json.dumps(fork[2])
        put("threads", thread_id=name, project_id=thread["projectId"], title=name, default_provider="claudeAgent", runtime_mode="full-access",
            interaction_mode="default", active_provider_thread_id=None, created_at=at, updated_at=at, archived_at=None, deleted_at=None,
            payload_json=json.dumps(thread, separators=(",", ":")), provider_instance_id="claudeAgent", fork_run_ids_json=kept)
        db.execute("INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,"
                   " actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, 1, 'thread.created', ?, ?, 'client', ?, '{}', 2)",
                   (f"event:{name}", name, at, f"make:{name}", json.dumps(thread, separators=(",", ":"))))

    def begin(self, status="completed", started=True, attempt="completed"):
        self.runs += 1
        self.run, self.node = f"run:{self.id}:{self.runs}", f"node:{self.id}:{self.runs}"
        self.message = f"message:{self.id}:{self.runs}"
        at = now()
        run = {"id": self.run, "threadId": self.id, "ordinal": self.runs, "providerInstanceId": "claudeAgent", "modelSelection": MODEL,
               "providerThreadId": None, "userMessageId": self.message, "rootNodeId": self.node, "activeAttemptId": f"attempt:{self.run}",
               "status": status, "queuePosition": None, "requestedAt": at, "startedAt": at if started else None, "completedAt": at,
               "checkpointId": None, "contextHandoffId": None}
        put("runs", run_id=self.run, thread_id=self.id, ordinal=self.runs, provider="claudeAgent", provider_thread_id=None, status=status,
            requested_at=at, completed_at=at, payload_json=json.dumps(run, separators=(",", ":")), provider_instance_id="claudeAgent")
        if not started: return
        node = {"id": self.node, "threadId": self.id, "runId": self.run, "parentNodeId": None, "rootNodeId": self.node, "kind": "root_turn",
                "status": "completed", "countsForRun": True, "providerThreadId": None, "providerTurnId": None, "nativeItemRef": None,
                "runtimeRequestId": None, "checkpointScopeId": None, "startedAt": at, "completedAt": at}
        put("nodes", node_id=self.node, thread_id=self.id, run_id=self.run, parent_node_id=None, root_node_id=self.node, kind="root_turn",
            status="completed", started_at=at, completed_at=at, payload_json=json.dumps(node, separators=(",", ":")))
        tried = {"id": f"attempt:{self.run}", "runId": self.run, "attemptOrdinal": 1, "rootNodeId": self.node,
                 "providerInstanceId": "claudeAgent", "providerThreadId": f"native:{self.id}", "providerTurnId": None, "reason": "initial",
                 "status": attempt, "startedAt": at, "completedAt": at}
        put("run_attempts", attempt_id=f"attempt:{self.run}", thread_id=self.id, run_id=self.run, attempt_ordinal=1, root_node_id=self.node,
            provider="claudeAgent", provider_thread_id=f"native:{self.id}", status=attempt, payload_json=json.dumps(tried, separators=(",", ":")),
            provider_instance_id="claudeAgent")

    def item(self, kind, status="completed", **body):
        self.items += 1
        at = now()
        ordinal = self.runs * 1000000 + self.items
        db.execute("INSERT INTO orchestration_v2_turn_item_positions VALUES (?, ?, ?)", (self.id, f"item:{self.id}:{self.items}", ordinal))
        item = f"item:{self.id}:{self.items}"
        base = {"id": item, "threadId": self.id, "runId": self.run, "nodeId": self.node, "providerThreadId": None, "providerTurnId": None,
                "nativeItemRef": None, "parentItemId": None, "ordinal": ordinal, "status": status, "title": None, "startedAt": at,
                "completedAt": at, "updatedAt": at}
        if kind == "user_message": base |= {"createdBy": body.pop("by"), "creationSource": "web"}
        put("turn_items", turn_item_id=item, thread_id=self.id, run_id=self.run, node_id=self.node, ordinal=ordinal, type=kind, status=status,
            updated_at=at, payload_json=json.dumps(base | {"type": kind} | body, separators=(",", ":"), ensure_ascii=False))
        return item

    def said(self, role, message, words, by="user"):
        at = now()
        row = {"createdBy": by, "creationSource": "web" if role == "user" else "provider", "id": message, "threadId": self.id, "runId": self.run,
               "nodeId": self.node, "role": role, "text": words, "attachments": [], "streaming": False, "createdAt": at, "updatedAt": at}
        put("messages", message_id=message, thread_id=self.id, run_id=self.run, node_id=self.node, role=role, streaming=0, created_at=at,
            updated_at=at, payload_json=json.dumps(row, separators=(",", ":"), ensure_ascii=False))

    def ask(self, words="", by="user", intent="turn_start", message=None):
        message = message or self.message
        words = words or f"Question {self.runs}: {text(40)}"
        self.said("user", message, words, by)
        self.item("user_message", by=by, messageId=message, inputIntent=intent, text=words, attachments=[])

    def reply(self, size=80):
        message = f"reply:{self.id}:{self.items}"
        words = text(size)
        self.said("assistant", message, words, "agent")
        self.item("assistant_message", messageId=message, text=words, streaming=False)

    def work(self, count):
        for i in range(count):
            kind = rand.choice(["command_execution", "reasoning", "file_change", "command_execution"])
            if kind == "command_execution": self.item(kind, input=f"echo {i}", output=text(rand.choice([0, 30, 900])), exitCode=0)
            elif kind == "reasoning": self.item(kind, text=text(60), streaming=False)
            else: self.item(kind, fileName=f"src/file{i}.ts", additions=2, deletions=1, diffStr="@@ -1 +1 @@")

    def notice(self):
        self.said("user", self.message, "Background task finished", "agent")
        self.item("notification", source={"kind": "background_command"}, outcome="completed", summary="Background task finished", detail="done")

    def plan(self, kind, status):
        plan = f"plan:{self.id}:{self.items}"
        steps = [{"id": "step", "text": "one", "status": "completed"}]
        body = {"id": plan, "threadId": self.id, "runId": self.run, "nodeId": self.node, "kind": kind, "status": status}
        body |= {"markdown": "# Plan\n" + text(50)} if kind == "proposed_plan" else {"steps": steps, "explanation": "why"}
        put("plans", plan_id=plan, thread_id=self.id, run_id=self.run, node_id=self.node, kind=kind, status=status, payload_json=json.dumps(body, separators=(",", ":")))
        if kind == "proposed_plan": self.item(kind, planId=plan, markdown=body["markdown"], streaming=False)
        else: self.item(kind, planId=plan, steps=steps, explanation="why")

    def question(self):
        request, at = f"request:{self.id}", now()
        body = {"id": request, "nodeId": self.node, "providerTurnId": None, "nativeRequestRef": None, "kind": "user_input", "status": "pending",
                "responseCapability": {"type": "message"}, "createdAt": at, "resolvedAt": None}
        put("runtime_requests", runtime_request_id=request, thread_id=self.id, node_id=self.node, kind="user_input", status="pending", created_at=at,
            resolved_at=None, payload_json=json.dumps(body, separators=(",", ":")))
        choice = {"label": "a", "description": "b"}
        self.item("user_input_request", "waiting", requestId=request, questions=[{"id": "q", "header": "h", "question": "which?", "options": [choice], "multiSelect": False}])

    def handoff(self, status):
        handoff, at = f"handoff:{self.id}:{self.items}", now()
        body = {"id": handoff, "threadId": self.id, "targetRunId": self.run, "fromProviderThreadIds": ["native:x"], "toProviderThreadId": f"native:{self.id}",
                "coveredRunOrdinals": {"from": 1, "to": max(1, self.runs - 1)}, "strategy": "full_thread_summary", "status": status, "summaryMessageId": None,
                "summaryText": text(300), "createdByProviderInstanceId": "codex", "createdAt": at, "updatedAt": at}
        put("context_handoffs", context_handoff_id=handoff, thread_id=self.id, target_run_id=self.run, to_provider_thread_id=f"native:{self.id}",
            strategy="full_thread_summary", status=status, updated_at=at, payload_json=json.dumps(body, separators=(",", ":")))
        self.item("handoff", contextHandoffId=handoff, fromProviderThreadIds=["native:x"], toProviderThreadId=f"native:{self.id}",
                  fromProviderInstanceIds=["codex"], toProviderInstanceId="claudeAgent", strategy="full_thread_summary", summary=text(300))

    def helper(self):
        helper, at = f"helper:{self.id}:{self.items}", now()
        body = {"id": helper, "threadId": self.id, "runId": self.run, "parentNodeId": self.node, "origin": "provider_native", "createdBy": "agent",
                "driver": "claudeAgent", "providerInstanceId": "claudeAgent", "providerThreadId": None, "childThreadId": None,
                "nativeTaskRef": None, "prompt": text(30), "title": "Look", "model": None, "modelSelection": MODEL, "status": "completed",
                "result": text(100), "startedAt": at, "completedAt": at, "updatedAt": at}
        put("subagents", subagent_id=helper, thread_id=self.id, run_id=self.run, parent_node_id=self.node, provider="claudeAgent", origin="provider_native",
            status="completed", started_at=at, completed_at=at, updated_at=at, payload_json=json.dumps(body, separators=(",", ":")), driver="claudeAgent",
            provider_instance_id="claudeAgent")
        self.item("subagent", subagentId=helper, origin="provider_native", driver="claudeAgent", providerInstanceId="claudeAgent", childThreadId=None,
                  prompt=body["prompt"], result=body["result"])


def make_crowd():
    for n in range(crowd):
        t = Thread(f"made-{n}")
        # A few threads hold most of the work.
        for _ in range(1 + n % 3 if n % 12 else 12):
            t.begin(); t.ask()
            for _ in range(rand.choice([8, 20, 45]) if n % 12 else 80):
                kind = rand.choice(["command_execution"] * 5 + ["dynamic_tool", "dynamic_tool", "reasoning", "file_change"])
                if kind == "command_execution": t.item(kind, input="run " + text(60), output=text(rand.choice([200, 3000, 20000])), exitCode=0)
                elif kind == "dynamic_tool": t.item(kind, toolName="look", input={"path": text(40)}, output=text(rand.choice([300, 15000])))
                elif kind == "reasoning": t.item(kind, text=text(700), streaming=False)
                else: t.item(kind, fileName="src/a.ts", additions=2, deletions=1, diffStr=text(2500))
            t.reply(2000)


if crowd:
    make_crowd()
    db.execute("INSERT INTO orchestration_v2_projection_metadata (projection_name, schema_version, last_sequence, updated_at) VALUES ('thread-projections', 1, (SELECT MAX(sequence) FROM orchestration_events), ?)"
               " ON CONFLICT (projection_name) DO UPDATE SET last_sequence = excluded.last_sequence", (now(),))
    db.commit()
    db.close()
    sys.exit()

few = Thread("few")
for _ in range(3): few.begin(); few.ask(); few.work(4); few.reply()
many = Thread("many")
for n in range(60): many.begin(); many.ask(); many.work(n % 14); many.reply(); n % 9 == 4 and many.helper()
bare = Thread("one-long-turn")
bare.begin(); bare.ask(); bare.reply(); bare.begin(); bare.ask(); bare.work(1300); bare.reply()
heavy = Thread("heavy")
for _ in range(30): heavy.begin(); heavy.ask(); heavy.reply(70_000); heavy.reply(130_000)
huge = Thread("huge-row")
huge.begin(); huge.ask(); huge.reply(9_000); huge.reply(2_400_000); huge.reply(100)
steps = Thread("agents-only")
for _ in range(110): steps.begin(); steps.ask(by="agent"); steps.work(1); steps.reply()
wake = Thread("wakes")
wake.begin(); wake.ask()
for _ in range(400): wake.begin(); wake.notice(); wake.reply()
near = Thread("wake-in-turn")
near.begin(); near.ask(); near.work(560); near.begin(); near.notice(); near.work(560)
steer = Thread("steered")
steer.begin(); steer.ask(); steer.work(200)
for n in range(5): steer.ask(intent="steer", message=f"steer:{n}"); steer.work(120)
steer.reply()
asks = Thread("asks")
for n in range(30):
    asks.begin(); asks.ask()
    if n == 4: asks.question()
    if n % 8 == 2: asks.handoff("superseded" if n < 24 else "failed")
    if n == 9: asks.handoff("ready")
    asks.work(20); asks.reply()
odd = Thread("odd")
for n in range(45):
    if n % 11 == 3: odd.begin("rolled_back"); odd.ask(); odd.work(5); odd.reply(); continue
    if n % 11 == 7: odd.begin("cancelled", started=False, attempt="cancelled"); odd.ask(intent="queued_turn"); continue
    stopped = n % 10 == 6
    odd.begin("interrupted" if stopped else "completed", attempt="superseded" if n == 26 else "completed")
    odd.ask(intent="queued_turn" if n % 5 == 0 else "turn_start")
    if stopped: odd.item("run_interrupt_request", message="Stopped by user")
    odd.work(170 if n in (16, 36) else 12)
    if n % 6 == 1: odd.plan("todo_list", "completed")
    if n % 6 == 2: odd.plan("proposed_plan", "superseded" if n % 4 else "active")
    if stopped: odd.item("run_interrupt_result", status="interrupted", message="Stopped by user")
    odd.reply()
taken = [f"run:many:{n}" for n in range(1, 41)]
fork = Thread("fork", (many, "run:many:40", taken))
for _ in range(3): fork.begin(); fork.ask(); fork.work(6); fork.reply()
forked_long = Thread("fork-in-long-work", (many, "run:many:40", taken))
forked_long.begin(); forked_long.ask(by="agent"); forked_long.work(120)
forked_short = Thread("fork-in-short-work", (many, "run:many:40", taken))
forked_short.begin(); forked_short.ask(by="agent"); forked_short.work(20)
forked_many = Thread("fork-with-many-turns", (many, "run:many:40", taken))
for _ in range(14): forked_many.begin(); forked_many.ask(); forked_many.work(3); forked_many.reply()
again = Thread("fork-of-fork", (fork, "run:fork:2", ["run:fork:1", "run:fork:2"]))
again.begin(); again.ask(); again.reply()
db.commit()
db.execute("PRAGMA journal_mode = wal")
print(db.execute("SELECT count(*), sum(length(payload_json)) FROM orchestration_v2_projection_turn_items").fetchone())
