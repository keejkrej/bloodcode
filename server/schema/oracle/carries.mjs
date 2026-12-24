// What a run is told of other conversations, with a scripted provider: forks, side chats, merging
// back and another provider. Run by turns.mjs with its helpers.
import assert from "node:assert/strict";
import { reviewedQueue } from "./reviewed-queue.mjs";

export async function carries({ client, restart, next, quiet, ok, refused, send, read, create, voice, settled, passed }) {
  let step = 0;
  const other = { instanceId: "codex", model: "gpt-6-luna" };
  const command = (type, more) => client().call("orchestration.dispatchCommand", { type, commandId: `c-${++step}`, ...more });
  const by = { createdBy: "user", creationSource: "web" };
  const fork = (from, id, more = {}) => command("thread.fork", { ...by, sourceThreadId: from, targetThreadId: id, sourcePoint: { type: "latest_stable" }, ...more });
  const back = (from, to) => command("thread.merge_back", { ...by, sourceThreadId: from, targetThreadId: to, sourcePoint: { type: "latest_stable" } });
  const done = (id) => settled(id, (p) => p.runs.every((r) => ["completed", "failed", "interrupted"].includes(r.status) && r.checkpointId));
  /** One whole turn. Without a session name the provider goes on in the one it has. */
  const turn = async (id, text, said, { session, mark, ...more } = {}) => {
    ok(await send(id, text, more));
    const c = await next("StartTurn", { thread: id });
    const v = voice(c);
    if (session) v.started(session);
    v.message(`${id}-${++step}`, said);
    if (mark) v.say("TurnMark", { id: mark });
    v.say("TurnCompleted");
    await done(id);
    return c;
  };
  const transfer = async (id) => (await read(id)).contextTransfers[0];
  const titles = (p) => p.turnItems.filter((i) => ["handoff", "system_notice"].includes(i.type)).map((i) => i.title);

  await create("src");
  await turn("src", "first apple", "one", { session: "src-1", mark: "m1" });
  await turn("src", "second pear", "two", { mark: "m2" });

  {
    ok(await fork("src", "cut", { sourcePoint: { type: "run", runId: (await read("src")).runs[0].id } }));
    ok(await send("cut", "go on"));
    const c = await next("StartTurn", { prompt: "go on", resume: "src-1", at: "m1", fork: true });
    assert.equal((await transfer("cut")).status, "pending");
    // Claude names its copy only with its first words.
    const v = voice(c);
    v.text("cut-1", "so");
    v.started("cut-session");
    v.message("cut-1", "so on");
    v.say("TurnCompleted");
    const p = await done("cut");
    const { status, resolution } = p.contextTransfers[0];
    assert.deepEqual([status, resolution.strategy, resolution.providerThreadRef.nativeId], ["consumed", "native_fork", "cut-session"]);
    assert.deepEqual([p.providerThreads.at(-1).nativeThreadRef.nativeId, p.contextHandoffs.length, titles(p).length], ["cut-session", 0, 0]);
    assert.equal((await read("src")).providerThreads[0].nativeThreadRef.nativeId, "src-1");
    await turn("cut", "more", "yes");
    passed("a fork that goes on in a copy, cut where it was forked");
  }

  {
    ok(await fork("src", "lost"));
    ok(await send("lost", "third plum"));
    const c = await next("StartTurn", { resume: "src-1", fork: true });
    voice(c).say("ForkFailed", { text: "no such session" });
    const again = await next("StartTurn", { run: c.run, resume: null, at: null, fork: false });
    assert.match(again.prompt, /^Context handoff \(full_thread_summary\):[\s\S]*first apple[\s\S]*second pear[\s\S]*\n\nUser message:\nthird plum$/);
    const v = voice(again);
    v.started("lost-session");
    v.message("lost-1", "three");
    v.say("TurnCompleted");
    const p = await done("lost");
    assert.deepEqual([p.contextTransfers[0].status, p.contextTransfers[0].resolution.strategy], ["resolved_portable", "portable_context"]);
    assert.deepEqual(titles(p), ["Native fork failed"]);
    assert.deepEqual([p.contextHandoffs[0].delivery.status, p.contextHandoffs[0].delivery.nativeThreadId], ["inline", "lost-session"]);
    assert.equal((await turn("lost", "fourth", "four")).prompt, "fourth", "history is told once");
    passed("a copy that cannot be made: the same run starts again with the history as text");
  }

  {
    ok(await fork("src", "early"));
    ok(await send("early", "never mind"));
    const c = await next("StartTurn", { fork: true });
    ok(await command("run.interrupt", { threadId: "early", runId: c.run }));
    await next("Interrupt");
    voice(c).say("TurnInterrupted");
    await settled("early", (p) => p.runs[0].status === "interrupted");
    ok(await send("early", "do go on"));
    const d = await next("StartTurn", { thread: "early", prompt: "do go on", resume: "src-1", fork: true });
    await restart();
    const held = (await read("early")).runs[1];
    assert.deepEqual([held.id, held.status, held.queueHeld], [d.run, "queued", true], "the interrupted fork prompt waits for review");
    ok(await send("early", "really"));
    const e = await next("StartTurn", { thread: "early", prompt: "really", resume: "src-1", fork: true });
    assert.notEqual(e.run, d.run);
    voice(e).started("early-session");
    voice(e).say("TurnCompleted");
    // The original server releases the queue on the next message. Here the new
    // message makes the copy, but only an explicit review releases the old prompt.
    await settled("early", (p) => p.runs.some((r) => r.id === e.run && r.status === "completed" && r.checkpointId));
    await quiet();
    const review = await reviewedQueue(client(), "early");
    assert.deepEqual(review.expectedHeldRunIds, [d.run]);
    ok(await command("queue.resume", { threadId: "early", ...review }));
    const f = await next("StartTurn", { ...d, resume: "early-session", at: null, fork: false });
    voice(f).say("TurnCompleted");
    const finished = await done("early");
    assert.equal(finished.runs.find((r) => r.id === d.run)?.status, "completed");
    await quiet();
    passed("a fork stopped or cut off before its copy exists is made by the next message");
  }

  {
    ok(await fork("src", "side", { sideChat: true }));
    refused(await fork("side", "side-side", { sideChat: true }), /cannot start another side chat/);
    ok(await send("side", "what fruit?"));
    const c = await next("StartTurn", { resume: "src-1", fork: true });
    assert.match(c.prompt, /src[\s\S]*\n\nUser message:\nwhat fruit\?$/);
    assert.doesNotMatch(c.prompt, /Context handoff/);
    voice(c).started("side-session");
    voice(c).message("side-1", "a pear");
    voice(c).say("TurnCompleted");
    const p = await done("side");
    assert.deepEqual(titles(p), []);
    assert.equal(p.thread.lineage.sideChat, true);
    assert.equal((await turn("side", "sure?", "yes")).prompt, "sure?");
    passed("a side chat knows it is beside another thread");
  }

  {
    const c = await turn("src", "with codex", "hm", { modelSelection: other, session: "codex-1", mark: "x1" });
    assert.equal(c.resume, null);
    assert.match(c.prompt, /^Context handoff \(full_thread_summary\)[\s\S]*second pear[\s\S]*User message:\nwith codex$/);
    const claude = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };
    const d = await turn("src", "and back", "ah", { modelSelection: claude });
    assert.equal(d.resume, "src-1");
    assert.match(d.prompt, /^Context handoff \(delta_since_target_last_seen\)[\s\S]*with codex[\s\S]*User message:\nand back$/);
    assert.doesNotMatch(d.prompt, /second pear/);
    const slash = await turn("src", "/compact", "ok", { modelSelection: other });
    assert.equal(slash.prompt, "/compact", "a command goes alone");
    const e = await turn("src", "after it", "ok", { modelSelection: other });
    assert.match(e.prompt, /and back[\s\S]*User message:\nafter it$/);
    assert.deepEqual(titles(await read("src")), ["Provider handoff", "Provider handoff", "Provider handoff"]);
    passed("another provider is told what it missed, and only that");
  }

  {
    await create("base");
    await turn("base", "base one", "1", { session: "base-1", mark: "b1" });
    ok(await fork("base", "branch"));
    await turn("branch", "found a lime", "a lime!", { session: "branch-1", mark: "r1" });
    ok(await back("branch", "base"));
    ok(await back("branch", "base"));
    await quiet();
    const c = await turn("base", "what came back?", "a lime");
    assert.equal(c.resume, "base-1");
    assert.match(c.prompt, /^Context handoff \(merge_back \/ fork_delta_summary\)[\s\S]*found a lime[\s\S]*User message:\nwhat came back\?$/);
    const p = await read("base");
    assert.deepEqual(p.contextTransfers.filter((t) => t.type === "merge_back").map((t) => t.status), ["consumed"], "the newest one counts, the other is not shown");
    assert.deepEqual(titles(p), ["Merge-back context"]);
    assert.equal((await turn("base", "and now?", "same")).prompt, "and now?");
    passed("what a fork found, merged back once");
  }

  {
    const ids = async (id) => ok(await client().call("orchestration.getThreadFamily", { threadId: id })).threads.map((t) => t.id).sort();
    ok(await command("thread.delete", { threadId: "src" }));
    await next("Stop");
    await next("Stop");
    assert.deepEqual(await ids("src"), ["cut", "early", "lost"]);
    const p = await read("lost");
    assert(p.visibleTurnItems.some((v) => v.item.text === "first apple"), "a fork keeps what it inherited");
    assert.deepEqual(ok(await client().call("orchestration.getThreadLinkMetadata", { threadIds: ["cut", "src"] })), { cut: { title: "src fork", projectId: "turns" } });
    passed("a fork outlives its source");
  }
}
