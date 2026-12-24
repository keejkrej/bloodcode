// Reads threads of a linked machine, as clients do through their own server and as that server does
// at the other one: streams, history, single items, refusals, and a link that ends meanwhile.
// usage: node reads.mjs T3 [PORT]
import { comparePairs } from "./pairs.mjs";
import { linkCode, signIn } from "./far.mjs";
import { check, pause, until } from "../../../../tools/test-server.mjs";

const said = (e) => (e._tag === "Success" ? { value: e.value ?? null } : (e.cause?.map((c) => [c._tag, c.error?._tag, c.error?.reason, c.error?.label, c.error?.message ?? c.defect]) ?? e));
const texts = (item) => item?.projection?.messages?.map((m) => [m.role, m.text]);

await comparePairs("reads", "4621", async ({ name, keep, a, b, there, it, linked }) => {
  const read = (threadId, more = {}) => a.server.stream("peerLinks.subscribeThread", { environmentId: it, threadId, ...more });
  const first = async (stream, ms = 10_000) => (await until(() => stream.got.length > 0, ms)) && stream.got[0];
  const failed = async (stream, ms = 10_000) => said(await Promise.race([stream.ended, pause(ms).then(() => ({ still: "open" }))]));
  const say = async (id, text) => { await b.say(id, text); await b.settled(id, (p) => p.runs.at(-1)?.status === "completed" && p.messages.some((m) => m.text === text) && !p.messages.some((m) => m.streaming)); };

  await b.create("talk");
  await say("talk", "SAY fresh bread");
  keep("not linked", [await failed(read("talk")), said(await a.rpc("peerLinks.threadHistoryPage", { environmentId: it, threadId: "talk", cursor: "x" })), said(await a.rpc("peerLinks.threadItem", { environmentId: it, threadId: "talk", itemId: "x" }))]);
  await linked("read-only");

  const live = read("talk", { ifSnapshotMatches: null });
  const opening = await first(live);
  keep("opening", [opening.kind, texts(opening), /^[0-9a-f]{64}$/.test(opening.snapshotHash), opening.projection?.thread?.title]);
  await say("talk", "SAY butter on top");
  keep("it goes on", !!(await until(() => JSON.stringify(live.got).includes("butter on top"), 10_000)));
  await pause(500);
  live.stop();
  const plain = read("talk");
  keep("without a hash", [(await first(plain)).kind, "snapshotHash" in (await first(plain))]);
  plain.stop();
  const again = read("talk", { ifSnapshotMatches: null });
  const { snapshotHash } = await first(again);
  again.stop();
  const same = read("talk", { ifSnapshotMatches: snapshotHash });
  keep("nothing new", await first(same));
  same.stop();
  const other = read("talk", { ifSnapshotMatches: "0".repeat(64) });
  keep("another hash", [(await first(other)).kind, (await first(other)).snapshotHash === snapshotHash]);

  keep("no such thread", await failed(read("nope")));
  const item = (await b.read("talk")).turnItems.find((i) => i.type === "assistant_message");
  const got = await a.rpc("peerLinks.threadItem", { environmentId: it, threadId: "talk", itemId: item.id });
  keep("an item", [got._tag, got.value?.item?.type, got.value?.item?.text, got.value?.item?.id === item.id]);
  keep("no such item", said(await a.rpc("peerLinks.threadItem", { environmentId: it, threadId: "talk", itemId: "nope" })));
  keep("a wrong cursor", said(await a.rpc("peerLinks.threadHistoryPage", { environmentId: it, threadId: "talk", cursor: "nope" })));
  keep("another machine", await failed(a.server.stream("peerLinks.subscribeThread", { environmentId: "elsewhere", threadId: "talk" })));

  // A long thread has turns before its snapshot.
  await b.create("long");
  for (let i = 0; i < 12; i += 1) await say("long", `SAY loaf ${i}`);
  const whole = read("long");
  const { historyCursor, projection } = await first(whole);
  whole.stop();
  keep("it has more", [typeof historyCursor, projection.messages.length]);
  if (historyCursor) {
    const page = await a.rpc("peerLinks.threadHistoryPage", { environmentId: it, threadId: "long", cursor: historyCursor });
    keep("older turns", [page._tag, JSON.stringify(page.value).match(/SAY loaf \d+/g)?.filter((t, i, all) => all.indexOf(t) === i).sort(), Object.keys(page.value ?? {}).filter((k) => k !== "idTable").sort()]);
  }

  // What the other machine itself says.
  const token = await signIn(there, await linkCode(there, b.server.token, "read-only"), "read-only", "Reader");
  const ask = async (path, headers = { authorization: `Bearer ${token}` }) => {
    const stop = new AbortController();
    const answer = await fetch(`${there}/api/links/thread/${path}`, { headers, signal: stop.signal });
    const kind = answer.headers.get("content-type");
    const out = [answer.status, kind, answer.headers.get("cache-control"), answer.headers.get("x-accel-buffering"), answer.headers.get("t3-link-expires-at") !== null];
    if (kind?.startsWith("text/event-stream")) {
      const piece = new TextDecoder().decode((await answer.body.getReader().read()).value);
      out.push(piece.slice(0, 24));
    } else {
      const body = await answer.text();
      out.push(answer.ok ? "" : body);
    }
    stop.abort();
    return out;
  };
  for (const route of ["stream", "history", "item"]) {
    keep(`${route}: from a page`, await ask(`${route}?thread=talk`, { origin: there, authorization: `Bearer ${token}` }));
    keep(`${route}: without a key`, await ask(`${route}?thread=talk`, {}));
    keep(`${route}: with a wrong key`, await ask(`${route}?thread=talk`, { authorization: `Bearer ${token}x` }));
    keep(`${route}: with the owner's key`, await ask(`${route}?thread=talk`, { authorization: `Bearer ${b.server.token}` }));
    keep(`${route}: no thread`, await ask(route));
    keep(`${route}: unknown thread`, await ask(`${route}?thread=nope`));
    keep(`${route}: only the thread`, await ask(`${route}?thread=talk`));
  }
  keep("item: whole", await ask(`item?thread=talk&item=${encodeURIComponent(item.id)}`));

  // The link ends there while it is read.
  const held = read("talk");
  await first(held);
  const { clients } = await (await fetch(`${there}/api/auth/clients`, { headers: { authorization: `Bearer ${b.server.token}` } })).json().catch(() => ({})) ?? {};
  const access = b.server.stream("subscribeAuthAccess");
  await until(() => access.got.length, 5000);
  const mine = access.got[0].payload.clientSessions.filter((c) => c.client?.label?.startsWith("T3 Code"));
  access.stop();
  for (const c of clients ?? mine) if (!c.current) await fetch(`${there}/api/auth/clients/revoke`, { method: "POST", headers: { authorization: `Bearer ${b.server.token}`, "content-type": "application/json" }, body: JSON.stringify({ sessionId: c.sessionId }) });
  keep("revoked meanwhile", await failed(held, 36_000));
  keep("and afterwards", [await failed(read("talk")), said(await a.rpc("peerLinks.threadHistoryPage", { environmentId: it, threadId: "talk", cursor: "x" }))]);
  check(`${name}: another reader ended too`, (await failed(other, 36_000)) !== undefined);
});
