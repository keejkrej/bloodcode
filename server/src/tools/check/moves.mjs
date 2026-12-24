// Moves of a thread to a linked machine: asked for by its agent or begun by its user, with its Git
// work and its history; every refusal; an answer that gets lost; and a link with less access.
// usage: node moves.mjs T3 [PORT]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { comparePairs } from "./pairs.mjs";
import { mcp } from "./mcp.mjs";
import { check, pause, until } from "../../../../tools/test-server.mjs";

const env = { ...process.env, GIT_AUTHOR_NAME: "Check", GIT_AUTHOR_EMAIL: "check@example.com", GIT_COMMITTER_NAME: "Check", GIT_COMMITTER_EMAIL: "check@example.com", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "false" };
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim();

/** Both sides have the same commit, and a remote of one address that leads to a folder on each. */
const prepare = (place) => {
  git(place.repo, "commit", "--amend", "-qm", "first", "--reset-author", "--date=2026-01-01T00:00:00Z");
  const bare = join(place.root, "origin.git");
  git(place.root, "clone", "-q", "--bare", place.repo, bare);
  git(place.repo, "config", `url.${bare}.insteadOf`, "https://gitlab.invalid/o/kitchen.git");
  git(place.repo, "remote", "add", "origin", "https://gitlab.invalid/o/kitchen.git");
  git(place.repo, "fetch", "-q", "origin");
  git(place.repo, "remote", "set-head", "origin", "-a");
  mkdirSync(join(place.root, "wt"));
  return {};
};

/** Stands between the two machines. `loses`: swallows the answer to this many imports; `eats`: the calls. */
async function relay(to) {
  const state = { loses: 0, eats: 0, seen: [] };
  const server = createServer((ask, answer) => {
    const parts = [];
    ask.on("data", (d) => parts.push(d));
    ask.on("end", () => {
      const body = Buffer.concat(parts);
      const moves = ask.url === "/mcp" && body.includes('"t3_thread_import"');
      if (moves) state.seen.push(JSON.parse(body).params.arguments);
      if (moves && state.eats > 0) { state.eats -= 1; ask.socket.destroy(); return; }
      const on = request(`${to}${ask.url}`, { method: ask.method, headers: ask.headers }, (got) => {
        if (moves && state.loses > 0) { state.loses -= 1; got.resume(); got.on("end", () => ask.socket.destroy()); return; }
        answer.writeHead(got.statusCode, got.headers);
        got.pipe(answer);
      });
      on.on("error", () => ask.socket.destroy());
      on.end(body);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return Object.assign(state, { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } });
}

const said = (e) => (e._tag === "Success" ? { value: e.value ?? null } : (e.cause?.map((c) => [c._tag, c.error?._tag, c.error?.reason, c.error?.message ?? c.defect]) ?? e));
// The name of a move, its files and its times differ from run to run.
const tidy = (x) => JSON.parse(JSON.stringify(x ?? null).replace(/[0-9a-f]{40}/g, "COMMIT").replace(/(andoffId":"|:handoff[^"]*?:|request:|failed:|handoff-)[0-9a-f]{32}/g, "$1MOVE").replace(/thread:import:[0-9a-f]{32}/g, "thread:import:ID").replace(/t3code\/moved\/[0-9a-f]{8}/g, "t3code/moved/MOVE"));

await comparePairs("moves", "4561", async ({ name, near, keep: note, a, b, here, there, it, me, linked }) => {
  const keep = (key, value) => { note(key, tidy(value)); return value; };
  const worktree = (branch) => { const path = join(a.root, "wt", branch); git(a.repo, "worktree", "add", "-q", "-b", branch, path, "origin/HEAD"); return { worktreePath: path, branch }; };
  const move = (threadId, more = {}) => a.rpc("threadHandoff.start", { threadId, environmentId: it, ...more });
  const state = async (threadId) => (await a.read(threadId)).thread.handoff ?? null;
  const ended = (threadId, ms = 20_000) => until(async () => { const s = await state(threadId); return s && ["departed", "failed"].includes(s.state) && s; }, ms);
  const cards = async (threadId) => (await a.read(threadId)).turnItems.filter((i) => i.type === "handoff_request");
  const card = async (threadId) => (await cards(threadId)).at(-1)?.id;
  const card_of = ({ ordinal, runId, nodeId, providerThreadId, providerTurnId, id, ...rest }) => rest;
  const idle = async (threadId, more) => { await a.create(threadId, "codex", more); await a.say(threadId, "SAY fresh bread"); await a.settled(threadId, (p) => p.runs.at(-1)?.status === "completed" && !p.messages.some((m) => m.streaming)); };
  /** What arrived there: the thread, its history and its checkout. */
  const arrived = async (moved, test = (p) => p.runs.at(-1)?.status === "completed") => {
    const p = await b.settled(moved.threadId, test);
    const { id, worktreePath, activeProviderThreadId, ...thread } = p.thread;
    const dir = worktreePath && (git(worktreePath, "rev-parse", "--show-toplevel"), worktreePath);
    return { thread: { ...Object.fromEntries(Object.entries(thread).filter(([k, v]) => v !== null && !k.startsWith("settled"))) }, folder: dir?.split("/").slice(-2), messages: p.messages.map((m) => [m.role, m.text, m.createdBy, m.creationSource, m.linkedSender?.title, m.runId !== null]), rows: p.turnItems.filter((i) => i.type !== "checkpoint").map((i) => [i.type, i.inputIntent, i.text, i.status]),
      status: dir && git(dir, "status", "--porcelain=v1"), log: dir && git(dir, "log", "--format=%s", "-5"), head: dir && git(dir, "rev-parse", "HEAD"), names: dir && git(dir, "ls-files"), prompt: b.prompts().filter((q) => q.prompt.includes(`thread \\"${thread.title}\\"`) || q.prompt.includes(`thread "${thread.title}"`)).map((q) => q.prompt) };
  };

  await idle("bakes", worktree("oven"));
  const oven = join(a.root, "wt", "oven");
  writeFileSync(join(oven, "crust.txt"), "crisp\n");
  git(oven, "add", "crust.txt");
  git(oven, "commit", "-qm", "A crust");
  writeFileSync(join(oven, "a.txt"), "changed\n");
  writeFileSync(join(oven, "staged.txt"), "staged\n");
  git(oven, "add", "staged.txt");
  writeFileSync(join(oven, "loose.txt"), "loose\n");

  keep("no links", said(await a.rpc("threadHandoff.options", { threadId: "bakes" })));
  keep("not linked", said(await move("bakes")));
  keep("no such thread", [said(await move("nope")), said(await a.rpc("threadHandoff.options", { threadId: "nope" })), said(await a.rpc("threadHandoff.cancel", { threadId: "nope" })), said(await a.rpc("threadHandoff.adopt", { threadId: "nope" }))]);
  const wire = await relay(there);
  // The history a thread brings along is part of its first prompt there, with every step in it.
  for (const held of ["end-asks", "small"]) b.go(held);
  try {
    await linked("full-access", wire.url);
    keep("options", said(await a.rpc("threadHandoff.options", { threadId: "bakes" })));
    keep("nothing to cancel", said(await a.rpc("threadHandoff.cancel", { threadId: "bakes" })));
    keep("not from elsewhere", said(await a.rpc("threadHandoff.adopt", { threadId: "bakes" })));

    const whole = async () => {
      const before = git(oven, "status", "--porcelain=v1");
      const moved = keep("moved", said(await move("bakes"))).value;
      if (!moved) return;
      const got = keep("arrived", await arrived(moved));
      check(`${name}: the work is all there`, got.status?.includes("a.txt") && got.status.includes("staged.txt") && got.status.includes("loose.txt") && got.log.startsWith("A crust") && got.head === git(oven, "rev-parse", "HEAD"), JSON.stringify(got).slice(0, 600));
      check(`${name}: the work here stays as it was`, git(oven, "status", "--porcelain=v1") === before && !git(oven, "for-each-ref").includes("handoff"));
      keep("moved twice", said(await move("bakes")));
      keep("nothing begins here any more", said(await a.rpc("orchestration.dispatchCommand", { type: "message.dispatch", commandId: "late", threadId: "bakes", messageId: "late", text: "x", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } })));
      // The same import again finds the thread.
      check(`${name}: one import`, wire.seen.filter((s) => s.title === "bakes").length === 1);
    };
    const asks = async () => {
      const { call } = await a.agent("asks", "codex", worktree("asks"));
      keep("asked", await call("t3_thread_handoff", {}));
      const first = await card("asks");
      keep("asked for that machine", await call("t3_thread_handoff", { environmentId: it, continuationPrompt: "SAY carried on" }).then((r) => ({ ...r, label: typeof r.label, message: r.message?.replace(r.label, "LABEL") })));
      keep("the first is closed", said(await move("asks", { turnItemId: first })));
      keep("declined", said(await a.rpc("threadHandoff.cancel", { threadId: "asks", turnItemId: await card("asks") })));
      keep("declined twice", said(await a.rpc("threadHandoff.cancel", { threadId: "asks", turnItemId: await card("asks") })));
      keep("while it runs", said(await move("asks")));
      await call("t3_thread_handoff", { environmentId: it, continuationPrompt: "SAY carried on" });
      const yes = await card("asks");
      const waits = keep("accepted", said(await move("asks", { turnItemId: yes })));
      check(`${name}: it waits for its turn`, waits.value?.state === "pending", JSON.stringify(waits));
      keep("asked once more", await call("t3_thread_handoff", {}));
      keep("called off", said(await a.rpc("threadHandoff.cancel", { threadId: "asks", handoffId: waits.value?.handoffId })));
      keep("state after that", await state("asks"));
      await call("t3_thread_handoff", { environmentId: it, continuationPrompt: "SAY carried on" });
      keep("accepted again", said(await move("asks", { turnItemId: await card("asks") })));
      a.go("end-asks");
      const moved = keep("moved at the end of its turn", await ended("asks"));
      keep("cards", (await cards("asks")).map(card_of));
      if (moved?.threadId) keep("carried on", await arrived(moved));
    };
    const changes = async () => {
      const { call } = await a.agent("changes", "codex", worktree("changes"));
      await call("t3_thread_handoff", { environmentId: it });
      await move("changes", { turnItemId: await card("changes") });
      await pause(20);
      await a.command("changes", "message.dispatch", { messageId: "wait", text: "SAY rather here", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "queue_after_active" } });
      a.go("end-changes");
      const p = await a.settled("changes", (q) => q.runs.length === 2 && q.runs[1].status === "completed");
      keep("a message keeps it here", [p.thread.handoff ?? null, p.messages.filter((m) => m.role === "user").map((m) => m.text)]);
    };
    // The remote there has not got what the one here has.
    const lacks = async () => {
      const { call } = await a.agent("lacks", "codex", worktree("lacks"));
      const dir = join(a.root, "wt", "lacks");
      writeFileSync(join(dir, "b.txt"), "b\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "Only on this remote");
      git(dir, "push", "-q", "origin", "lacks");
      await call("t3_thread_handoff", { environmentId: it });
      await move("lacks", { turnItemId: await card("lacks") });
      a.go("end-lacks");
      const failed = keep("it cannot arrive", await ended("lacks"));
      const p = await a.settled("lacks", (q) => q.runs.length === 2 && q.runs[1].status === "completed");
      keep("its user reads that it failed", p.turnItems.filter((i) => i.type === "notification").map(({ source, outcome, summary }) => [source, outcome, summary]));
      keep("its agent hears why", a.prompts().filter((q) => q.prompt.includes("the move failed")).map((q) => q.prompt));
      keep("the card says why", (await cards("lacks")).map(card_of));
      keep("nothing was left there", [git(b.repo, "worktree", "list").split("\n").filter((l) => l.includes("lacks")), git(b.repo, "branch", "--list", "lacks")]);
      keep("put away", said(await a.rpc("threadHandoff.cancel", { threadId: "lacks", handoffId: failed?.handoffId })));
      keep("state once put away", await state("lacks"));
    };
    const root = async () => {
      await a.create("bare", "codex");
      keep("another project", said(await move("bare", { projectId: "nope" })));
      keep("said here", said(await a.rpc("threadHandoff.cancel", { threadId: "bare" })));
      const moved = keep("a thread that said nothing", said(await move("bare", { projectId: "p" }))).value;
      if (moved) keep("it arrived", await arrived(moved));
    };
    await Promise.all([whole(), asks(), changes(), lacks(), root()]);

    // Its answer gets lost twice, and both know of one thread in the end. The original looks again every half minute.
    await idle("lost", worktree("lost"));
    wire.loses = 2;
    keep("nobody knows", said(await move("lost")));
    check(`${name}: it goes on moving`, (await state("lost"))?.state === "departing");
    const late = keep("found in the end", await ended("lost", 40_000));
    if (late?.threadId) keep("only once", [(await b.read(late.threadId)).messages.length, git(b.repo, "worktree", "list").split("\n").filter((l) => l.includes("lost")).length]);

    // The calls get lost, and the other machine forgets the files when it restarts.
    await idle("again", worktree("again"));
    wire.eats = 2;
    keep("nobody knows of the second", said(await move("again")));
    await Promise.all([b.restart(), a.restart()]);
    const again = keep("sent anew", await ended("again", 60_000));
    if (again?.threadId) keep("with its files", await arrived(again));

    // With less access the thread runs there within that.
    keep("linked again to read", said(await linked("read-only")));
    keep("options of a link that only reads", said(await a.rpc("threadHandoff.options", { threadId: "lacks" })));
    keep("over a link that only reads", said(await move("lacks", { projectId: "p" })));
    keep("linked again to edit", said(await linked("auto-accept-edits")));
    await idle("small", worktree("small"));
    await a.command("small", "message.dispatch", { messageId: "small-2", text: "HOLD small", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
    const { servers } = await a.given("small");
    await mcp(servers["t3-code"]).call("t3_thread_handoff", { environmentId: it, continuationPrompt: "HOLD far" });
    await move("small", { turnItemId: await card("small") });
    a.go("small");
    const small = keep("over a limited link", await ended("small"));
    if (small?.threadId) {
      const p = await b.settled(small.threadId, (q) => q.runs.at(-1)?.status === "running");
      const { sessionId, ...origin } = p.thread.linkOrigin ?? {};
      keep("its limits", [p.thread.runtimeMode, origin]);
      const agent = mcp((await b.given(small.threadId)).servers["t3-code"]);
      keep("it cannot move on", await agent.call("t3_thread_handoff", {}));
      keep("adopted", said(await b.rpc("threadHandoff.adopt", { threadId: small.threadId })));
      keep("adopted twice", said(await b.rpc("threadHandoff.adopt", { threadId: small.threadId })));
      keep("then it may", await agent.call("t3_thread_handoff", {}));
      b.go("far");
    }
  } finally { wire.close(); }
}, { prepare });
