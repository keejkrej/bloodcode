// Several machines in one client: the client without a window (`t3probe.main`) looks after a server
// of its own and is paired with one of ours behind a TLS proxy and with an official one. Everything
// is on loopback, on fresh homes in a temporary folder, with a stand-in for `claude`; the proxy's
// certificate is made here and only the probe trusts it. Each part takes about half a minute, and
// they can run side by side on ports of their own.
// usage: node tools/fleet-check.mjs PROBE OUR_T3 OFFICIAL_T3 FIRST_PORT home|add|tls|keychain|providers|accounts|away|connect|streams|links|renew|resume|moved|wake|account [ours|official-ours|official]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fleet, startProbe } from "./fleet-machines.mjs";
import { relay } from "./stand-in-relay.mjs";
import { check, finish, pause, running, startServer, trackChild, until } from "./test-server.mjs";
import { linkCode } from "../server/src/tools/check/far.mjs";

const [probe, ours, official, first, part, pair = "official-official"] = process.argv.slice(2);
// For `connect`: which server the link starts from, and which one it leads to.
const [via, to] = pair.split("-").map((n) => (n === "ours" ? ours : official));
const base = Number(first);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t3-fleet-${part}-`)));
const { register, environment, homeOf, repoOf, machine, certificate, proxy, parrot, tap, slow } = fleet(root, trackChild);

/** Runs the probe through its steps. `lines` is what it printed; `on` calls back at a line. */
function drive(home, port, steps, { pem, keychain, via, on = {} } = {}) {
  const child = startProbe(probe, ours, home, port, steps, root, { ...environment(home), ...(pem && { ROOT_PEM: pem }), ...(keychain && { KEYCHAIN: keychain }), ...(via && { RELAY: via }) });
  const observer = register(child);
  // A short probe can close before the periodic sample. Its first progress follows client startup.
  child.stderr.once("data", () => observer.remember());
  const run = { lines: [], child };
  let rest = "";
  child.stderr.setEncoding("utf8").on("data", (d) => {
    const parts = (rest + d).split("\n");
    rest = parts.pop();
    for (const l of parts) { run.lines.push(l); for (const [mark, act] of Object.entries(on)) if (l.endsWith(`> ${mark}`)) act(); }
  });
  run.done = new Promise((done) => child.on("exit", (code) => { run.code = code; done(run); }));
  return run;
}
const machines = (run) => run.lines.filter((l) => l.startsWith("  machine "));
const show = (run) => { fs.appendFileSync(path.join(root, "probe.log"), `${run.lines.join("\n")}\n\n`); if (run.code !== 0) console.log(run.lines.slice(-32).map((l) => l.slice(0, 300)).join("\n")); };
const refusals = (run) => run.lines.filter((l) => l.startsWith("  refused: ")).map((l) => l.slice(11));
const listed = (home) => JSON.parse(fs.readFileSync(path.join(home, "userdata/native-client-machines.json"), "utf8"));

// An explicit URL and the owner's one-use peer grant are allowed on loopback. A
// discovered loopback route for a machine picked from the UI must still be refused.
function peer(name, binary, port, label, env = {}) {
  const m = machine(name, binary, port, { environmentName: label });
  m.start = async () => {
    m.server = await startServer(binary, port, {
      root: m.home, home: m.home, settings: JSON.parse(fs.readFileSync(path.join(m.home, "userdata/settings.json"))),
      extra: { ...environment(m.home), T3CODE_NO_BROWSER: "1", BLOODCODE_NO_BROWSER: "1", ...env },
    });
  };
  m.stop = () => m.server.stop();
  m.link = async (target, url, access) => {
    const pairingCode = await linkCode(target.url, target.server.token, access);
    const result = await m.server.call("peerLinks.link", { url, access, pairingCode });
    if (result._tag !== "Success") throw new Error("Explicit local link failed for " + label);
    return true;
  };
  return m;
}

const local = homeOf("local");
const parts = {
  /** A relative app home must not be resolved twice when the backend changes directory. */
  async home() {
    const r = await drive(path.relative(root, local), base, ["count:1", "is:online", "error-free"]).done;
    show(r);
    check("desktop and backend share one absolute home", r.code === 0 &&
      fs.existsSync(path.join(local, "userdata/statev2.sqlite")) && !fs.existsSync(path.join(local, path.basename(local))));
    const other = path.join(root, ".t3");
    fs.mkdirSync(other);
    const unsafe = await drive("local/../.t3", base, ["is:online"]).done;
    check("ambiguous app homes are rejected before the server starts", unsafe.code !== 0 &&
      unsafe.lines.some((line) => line === "no client") && fs.readdirSync(other).length === 0);
  },
  /** A remote machine has a missing CLI and a signed-out CLI. Only its scan changes. */
  async providers() {
    const box = machine("providers", ours, base + 1);
    const script = path.join(root, "provider.mjs"), signed = path.join(root, "signed");
    fs.writeFileSync(script, `#!/usr/bin/env node
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) { console.log("2.1.300"); process.exit(0); }
for await (const line of createInterface({ input: process.stdin })) {
  const { request_id, request } = JSON.parse(line);
  if (request?.subtype !== "initialize") process.exit(2);
  const account = existsSync(${JSON.stringify(signed)}) ? { tokenSource: "claude.ai" } : { tokenSource: "none", apiKeySource: "none" };
  console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response: { account, commands: [], models: [] } } }));
  break;
}
`, { mode: 0o700 });
    const settings = { providerInstances: {
      codex: { driver: "codex", enabled: true, config: { binaryPath: path.join(root, "intentionally-missing") } },
      claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: script } },
    } };
    fs.writeFileSync(path.join(box.home, "userdata/settings.json"), JSON.stringify(settings));
    const wire = await tap(base + 2, base + 1);
    try {
      await box.start();
      const r = await drive(local, base, ["count:1", "is:online", "provider:codex disabled", "provider:claudeAgent ready",
        `pair:http://127.0.0.1:${base + 2} ${await box.code()}`, "job", "count:2", "on:1", "is:online",
        "provider:codex missing", "provider:claudeAgent signed-out", "wait:289", "rescan", "provider:claudeAgent ready",
        "provider:codex missing", "on:0", "provider:codex disabled", "provider:claudeAgent ready", "error-free"],
      { on: { "wait:289": () => fs.writeFileSync(signed, "yes") } }).done;
      show(r);
      check("provider installation, login and readiness belong to each machine", r.code === 0 && fs.existsSync(signed));
      check("the selected remote server receives one fresh provider scan",
        wire.calls.filter((c) => c.tag === "server.refreshProviders" && c.payload.fresh).length === 1);
    } finally { wire.close(); await box.stop(); }
  },
  /** The client changes, makes and signs in accounts of a remote machine, with stand-in programs. */
  async accounts() {
    const box = machine("accounts", ours, base + 1);
    const notes = path.join(root, "notes"), bin = {};
    fs.mkdirSync(notes);
    for (const kind of ["codex", "claude"]) {
      bin[kind] = path.join(root, `${kind}-account`);
      fs.writeFileSync(bin[kind], `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "stand-in-account.mjs")}' ${kind} '${notes}' "$@"\n`, { mode: 0o700 });
    }
    const account = (dir, file, email) => { const home = path.join(root, dir); fs.mkdirSync(home); fs.writeFileSync(path.join(home, file), JSON.stringify({ email, plan: "pro" })); return home; };
    const one = account("codex-one", "auth.json", "c1@example.com"), two = account("codex-two", "auth.json", "c2@example.com"), claude = account("claude-one", ".credentials.json", "a1@example.com");
    const fresh = path.join(root, "claude-new");
    fs.writeFileSync(path.join(box.home, "userdata/settings.json"), JSON.stringify({ providerInstances: {
      codex: { driver: "codex", enabled: true, config: { binaryPath: bin.codex, homePath: one } },
      codex_2: { driver: "codex", displayName: "Second", enabled: true, config: { binaryPath: bin.codex, homePath: two } },
      claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: bin.claude, homePath: claude } },
    } }));
    const stored = () => JSON.parse(fs.readFileSync(path.join(box.home, "userdata/settings.json"), "utf8")).providerInstances;
    const approve = path.join(notes, "approve");
    await box.start();
    try {
      const r = await drive(local, base, ["count:1", "is:online", `pair:${box.url} ${await box.code()}`, "job", "count:2", "on:1", "is:online", "look",
        "account-is:codex_2 ready <c2@example.com>", "account-is:codex_2 model=gpt-codex-two", "account-is:codex ready <c1@example.com>",
        "account-do:name codex_2 Work", "account-is:codex_2 'Work' [WO] ready", "account-do:enable codex_2 off", "account-is:codex_2 disabled", "account-do:enable codex_2 on", "account-is:codex_2 ready <c2@example.com>",
        `account-do:create claudeAgent claudeAgent_2 ${fresh} ${bin.claude}`, "account-is:claudeAgent_2 made=", "account-is:claudeAgent_2 signed-out",
        "account-do:watch claudeAgent_2", "account-is:claudeAgent_2 phase=SignPhase.Idle", "account-do:start claudeAgent_2", "account-is:claudeAgent_2 code=true", "account-do:paste claudeAgent_2 good-code", "account-is:claudeAgent_2 phase=SignPhase.Succeeded", "account-is:claudeAgent_2 ready <new-claude-new@example.com>",
        "account-do:watch codex_2", "account-is:codex_2 phase=SignPhase.Idle", "account-do:start codex_2", "account-is:codex_2 ABCD-12345 at https://", "account-do:cancel codex_2", "account-is:codex_2 phase=SignPhase.Cancelled",
        "account-do:start codex_2 apiKey", "account-is:codex_2 asks=OpenAI API key", "account-do:give codex_2 good-key", "account-is:codex_2 ready <key-codex-two@example.com>",
        "account-do:out codex_2", "account-is:codex_2 signed-out", "account-is:codex ready <c1@example.com>", "account-is:claudeAgent ready <a1@example.com>",
        "account-do:drop codex_2", "wait:800", "error-free"]).done;
      show(r);
      check("accounts of a remote machine are changed, made and signed in from the app", r.code === 0 && !fs.existsSync(approve));
      check("each in its own home", !fs.existsSync(path.join(two, "auth.json")) && fs.existsSync(path.join(one, "auth.json")) && JSON.parse(fs.readFileSync(path.join(fresh, ".credentials.json"), "utf8")).email === "new-claude-new@example.com");
      const now = stored();
      check("and its settings hold what was asked", !now.codex_2 && now.claudeAgent_2?.config.homePath === fresh && now.codex.config.homePath === one, now);
      const kept = ["good-key", "good-code"].filter((secret) => [local, box.home].some((home) => { try { execFileSync("grep", ["-rqa", secret, home]); return true; } catch { return false; } }));
      check("no key and no code is left in a home of the app or the server", kept.length === 0 && !r.lines.some((l) => /good-(key|code)/.test(l)), kept);
    } finally { await box.stop(); }
  },
  /** Adding machines, by every kind of address, and what is refused. */
  async add() {
    const box = machine("box", ours, base + 1), hub = machine("hub", official, base + 2);
    const ca = certificate("ca"), cert = certificate("leaf", "DNS:localhost,IP:127.0.0.1,IP:::1", ca), wrong = certificate("wrong", "DNS:elsewhere.example", ca);
    await Promise.all([box.start(), hub.start()]);
    const good = await proxy("127.0.0.1", base + 3, box.port, cert), bad = await proxy("127.0.0.1", base + 4, box.port, wrong), six = await proxy("::1", base + 5, box.port, cert);
    const code = await box.code(), again = await box.code(), hubCode = await hub.code();
    const unknown = await drive(local, base, ["count:1", "is:online", `pair:https://localhost:${base + 3} ${code}`, "badjob"], {}).done;
    show(unknown);
    check("a certificate nobody vouches for is refused", unknown.code === 0 && /certificate/i.test(refusals(unknown)[0] ?? ""), refusals(unknown));
    check("nothing was sent to it", good.bytes === 0, good.bytes);
    const r = await drive(local, base, [
      "count:1", "is:online", `pair:https://localhost:${base + 4} ${code}`, "badjob", "pair:http://t3.example.com ABCD", "badjob", `pair:https://localhost:${base + 3} WRONGCODE`, "badjob",
      `pair:https://localhost:${base + 3} ${code}`, "job", "count:2", "on:1", "is:online", `route:https://[::1]:${base + 5}`, "job", `route:http://127.0.0.1:${base + 1}`, "badjob",
      `route:http://127.0.0.1:${base + 2}`, "badjob", `pair:http://127.0.0.1:${base + 2} ${hubCode}`, "job", "count:3", "on:2", "is:online", "name:The hub", "wait:600", "on:1", "name:The box", "icon:laptop", "wait:600", "machines",
    ], { pem: ca.pem }).done;
    show(r);
    const why = refusals(r);
    check("the probe came to its end", r.code === 0);
    check("a certificate for another name is refused, and nothing is sent", /certificate|name/i.test(why[0] ?? "") && bad.bytes === 0, why[0]);
    check("a plain address on the internet is refused", /encrypt|https/i.test(why[1] ?? ""), why[1]);
    check("a wrong code is refused", /code/i.test(why[2] ?? ""), why[2]);
    check("an unencrypted way to a machine added over TLS is refused", /encrypted/i.test(why[3] ?? ""), why[3]);
    check("another machine's address is refused as a way to this one", why.length === 5, why[4]);
    const m = machines(r);
    check("three machines are online", m.length === 3 && m.every((l) => /\] MachineState\.Online| Online/.test(l)), m);
    check("the box has two encrypted ways, one of them over IPv6", / encrypted/.test(m[1] ?? "") && (m[1] ?? "").includes("[::1]") && (m[1]?.match(/ACTIVE/g) ?? []).length === 1, m[1]);
    check("names and icons stick", /The box \[laptop\]/.test(m[1] ?? "") && /The hub/.test(m[2] ?? ""), m);
    const files = fs.readdirSync(path.join(local, "userdata/native-client-sessions"));
    check("each session is in a private file", files.length === 2 && files.every((f) => (fs.statSync(path.join(local, "userdata/native-client-sessions", f)).mode & 0o777) === 0o600), files);
    check("no session is in the list", !/Bearer|token|eyJ/.test(JSON.stringify(listed(local))));
    // A second start needs no code; then one is forgotten, and its session with it.
    const s = await drive(local, base, ["count:3", "on:1", "is:online", "on:2", "is:online", "forget", "count:2", "wait:300"], { pem: ca.pem }).done;
    show(s);
    check("they are back after a restart, and one can be forgotten", s.code === 0 && listed(local).machines.length === 1 && fs.readdirSync(path.join(local, "userdata/native-client-sessions")).length === 1);
    // One whose session was revoked asks for a new code, and takes it.
    const mine = path.join(local, "userdata/native-client-sessions");
    fs.writeFileSync(path.join(mine, fs.readdirSync(mine)[0]), fs.readFileSync(path.join(mine, fs.readdirSync(mine)[0]), "utf8").replace(/[A-Za-z0-9]{6}"/, 'AAAAAA"'));
    const t = await drive(local, base, ["count:2", "on:1", "is:signin", `pair:https://localhost:${base + 3} ${again}`, "job", "is:online", "machines"], { pem: ca.pem }).done;
    show(t);
    check("a machine that no longer lets us in is signed in to again", t.code === 0 && machines(t).length === 2, machines(t));
    [good, bad, six].forEach((p) => p.close());
    await Promise.all([box.stop(), hub.stop()]);
  },
  /** Addresses where TLS 1.3 is not spoken: what is said about each, and that no code goes there. */
  async tls() {
    const box = machine("box", ours, base + 1);
    const ca = certificate("ca"), cert = certificate("leaf", "DNS:localhost", ca);
    await box.start();
    const old = await proxy("127.0.0.1", base + 2, box.port, cert, { maxVersion: "TLSv1.2" });
    const older = await parrot(base + 3, Buffer.from([0x15, 3, 3, 0, 2, 2, 40]));
    const plain = await parrot(base + 4, "HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    // What a server that never heard of TLS 1.3 may do: go on with TLS 1.2, unasked.
    const picks = Buffer.concat([Buffer.from([0x16, 3, 3, 0, 42, 2, 0, 0, 38, 3, 3]), Buffer.alloc(32, 7), Buffer.from([0, 0x13, 1, 0])]);
    const deaf = await parrot(base + 5, picks);
    const good = await proxy("127.0.0.1", base + 6, box.port, cert);
    const code = await box.code();
    const r = await drive(local, base, ["count:1", "is:online", ...[2, 3, 4, 5].flatMap((n) => [`pair:https://localhost:${base + n} ${code}`, "badjob"]),
      "count:1", `pair:https://localhost:${base + 6} ${code}`, "job", "count:2", "on:1", "is:online"], { pem: ca.pem }).done;
    show(r);
    const why = refusals(r);
    const protocol = /No encrypted connection could be made/;
    const version = /needs to offer TLS 1\.3/;
    check("a TLS 1.2-only server receives no application data", version.test(why[0] ?? "") && old.bytes === 0, why[0]);
    check("an ambiguous handshake failure gives an encryption error", protocol.test(why[1] ?? ""), why[1]);
    check("a plaintext HTTP port gives an encryption error", protocol.test(why[2] ?? ""), why[2]);
    check("an unsolicited TLS 1.2 handshake fails", version.test(why[3] ?? "") || protocol.test(why[3] ?? ""), why[3]);
    check("all four attempts failed before pairing and the same code still works over TLS 1.3",
      r.code === 0 && why.length === 4 && good.bytes > 0 && listed(local).machines.length === 1 &&
      [older, plain, deaf].every((p) => p.clientHello && !p.applicationData));
    [old, older, plain, deaf, good].forEach((p) => p.close());
    await box.stop();
  },
  /** Sessions kept in a stand-in for the Keychain that refuses, is locked, or fails. */
  async keychain() {
    const keychain = path.join(root, "keychain"), box = machine("box", ours, base + 1), hub = machine("hub", official, base + 2), late = machine("late", ours, base + 3);
    fs.mkdirSync(keychain);
    const set = (n) => fs.writeFileSync(path.join(keychain, "answer"), String(n));
    const asked = () => fs.readdirSync(keychain).filter((f) => f.startsWith("asked-")).flatMap((f) => { const l = fs.readFileSync(path.join(keychain, f), "utf8").trim().split("\n"); fs.rmSync(path.join(keychain, f)); return l; });
    const items = () => fs.readdirSync(keychain).filter((f) => f.startsWith("item-") && fs.statSync(path.join(keychain, f)).size > 0).length;
    const go = async (...steps) => { const r = await drive(local, base, steps, { keychain }).done; show(r); return r; };
    await Promise.all([box.start(), hub.start(), late.start()]);
    const both = ["on:1", "is:online", "on:2", "is:online"];
    let r = await go("count:1", "is:online", `pair:http://127.0.0.1:${base + 1} ${await box.code()}`, "job", `pair:http://127.0.0.1:${base + 2} ${await hub.code()}`, "job", "count:3", ...both);
    check("two sessions are kept, and none in a file", r.code === 0 && items() === 2 && !fs.existsSync(path.join(local, "userdata/native-client-sessions")), items());
    asked();
    for (const [n, name, words] of [[-128, "refused", /told not to let this app/], [-25308, "locked", /Keychain is locked/], [-25291, "broken", /error -25291/]]) {
      set(n);
      r = await go("count:3", "on:1", "is:offline", "on:2", "is:offline", "on:0", "is:online", "wait:2500", "machines", "on:2", "redial", "wait:500", "is:offline", "keychain:0", "redial", ...both);
      const m = machines(r).slice(1, 3), log = asked();
      check(`${name}: both machines say why, and neither wants a new code`, r.code === 0 && m.every((l) => words.test(l) && /Reconnect/.test(l)), m);
      // The Keychain itself is asked once for all machines, see secrets_check.m. Here: one read each at
      // the start, one for each Reconnect, and the other machine's once the second one got through.
      const by = (who) => log.filter((l) => l.startsWith("read") && l.endsWith(who)).length;
      check(`${name}: only Reconnect asks again, and once it gets through both are back`, by(" itself") === 2 && by(" user") === 3 && log.length === 5, log);
      check(`${name}: no session is lost`, items() === 2);
    }
    set(0);
    r = await go("count:3", "keychain:-128", `pair:http://127.0.0.1:${base + 3} ${await late.code()}`, "job", "count:4", "on:3", "is:online", "error", "redial", "wait:500", "is:online");
    check("a machine whose session cannot be saved works until the app quits, and that is said", r.code === 0 && r.lines.some((l) => /error: .*only until this app quits/.test(l)), r.lines.filter((l) => /error/.test(l)).slice(-1));
    set(0);
    r = await go("count:4", "on:3", "is:signin", ...both, "keychain:-128", "forget", "count:3", "error");
    check("after that it wants a code; one whose session cannot be deleted is removed, with a hint", r.code === 0 && r.lines.some((l) => /error: .*Revoke it on that machine/.test(l)), r.lines.filter((l) => /error/.test(l)).slice(-1));
    set(0);
    const before = listed(local).machines[0];
    const saved = () => fs.readFileSync(path.join(keychain, "item-" + before.id));
    const previous = saved();
    fs.writeFileSync(path.join(keychain, "hold-write"), before.id);
    r = await go("count:3", "on:1", "is:online", `pair:http://127.0.0.1:${base + 1} ${await box.code()}`, "cancel-writing", "is:online");
    check("cancelling during a Keychain write restores the previous approved pairing", r.code === 0 &&
      previous.equals(saved()) && listed(local).machines[0].device === before.device);
    set(0);
    r = await go("count:3", "on:1", "is:online", "keychain:-128", `pair:http://127.0.0.1:${base + 1} ${await box.code()}`, "job", "error", "is:online");
    check("a refused replacement works for this launch only", r.code === 0 && r.lines.some((l) => /error: .*only until this app quits/.test(l)));
    set(0);
    r = await go("count:3", "on:1", "is:signin", "machines");
    check("restarting cannot reuse the previous Keychain entry with the new roster", r.code === 0 && machines(r).some((l) => /no matching session/.test(l)), machines(r));
    await Promise.all([box.stop(), hub.stop(), late.stop()]);
  },
  /** What is shown of a machine that is off when the app starts, and what is kept for that. */
  async away() {
    const box = machine("box", ours, base + 1), hub = machine("hub", official, base + 2), secret = "PLEASE COUNT TO TWENTY-SEVEN";
    await Promise.all([box.start(), hub.start()]);
    const work = (n, dir) => [`on:${n}`, "is:online", `add:${dir}`, "wait:1500", "new", "wait:300", "model:claudeAgent/claude-haiku-4-5", `send:${secret}`, "wait:500", "idle", `rename:Kept on ${n}`, "wait:1500"];
    let r = await drive(local, base, ["count:1", "is:online", `pair:http://127.0.0.1:${base + 1} ${await box.code()}`, "job", `pair:http://127.0.0.1:${base + 2} ${await hub.code()}`, "job", "count:3", ...work(1, repoOf("a")), ...work(2, repoOf("b"))]).done;
    show(r);
    const dir = path.join(local, "userdata/native-client-lists"), kept = () => fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    check("a list is kept for each machine, for this user only", r.code === 0 && kept().length === 2 && kept().every((f) => (fs.statSync(path.join(dir, f)).mode & 0o777) === 0o600), kept());
    const all = kept().map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
    check("with the threads, and without a word of the messages", /Kept on 1/.test(all) && /Kept on 2/.test(all) && !all.includes(secret) && !/eyJ|Bearer/.test(all));
    await Promise.all([box.stop(), hub.stop()]);
    r = await drive(local, base, ["count:3", "on:1", "is:offline", "on:2", "is:offline", "machines", "open", "wait:300", "pin", "wait:300", "archive", "wait:300"]).done;
    show(r);
    const m = machines(r).slice(1);
    check("both are off, and their threads are there, marked as old", r.code === 0 && m.length === 2 && m.every((l) => /Offline/.test(l) && /threads=1 OLD/.test(l)), m);
    const last = r.lines.filter((l) => l.includes(" | 'Kept on ")).at(-1) ?? "";
    check("a change to one of them is not pretended", /archived=false pinned=false/.test(last), last);
    await box.start();
    r = await drive(local, base, ["count:3", "on:1", "is:online", "wait:500", "machines", "on:2", "forget", "count:2", "wait:500"]).done;
    show(r);
    check("the one that is back is no longer old", r.code === 0 && /threads=1$/.test(machines(r)[1] ?? ""), machines(r));
    check("the list of a removed machine is gone", kept().length === 1, kept());
    await box.stop();
  },
  /** A thread streams on one machine while another stops and comes back. */
  async streams() {
    const box = machine("box", ours, base + 1), hub = machine("hub", official, base + 2);
    await Promise.all([box.start(), hub.start()]);
    const [a, b, c] = ["here", "box", "hub"].map(repoOf);
    const say = (n, dir, text) => [`on:${n}`, "is:online", `add:${dir}`, "wait:1500", "new", "wait:300", "model:claudeAgent/claude-haiku-4-5", `send:${text}`];
    const marks = { stopped: 0 };
    const r = await drive(local, base, [
      "count:1", "is:online", `pair:${box.url} ${await box.code()}`, "job", `pair:${hub.url} ${await hub.code()}`, "job", "count:3",
      ...say(2, c, "WRITE where.txt hub"), "idle", "keep:hub", ...say(0, a, "WRITE where.txt here"), "idle", "keep:here",
      ...say(1, b, "COUNT 60"), "keep:box", "wait:500", "on:2", "is:offline", "machines", "is:online", "machines", "on:1", "idle", "send:WRITE where.txt box", "idle", "back:hub", "wait:800", "send:WRITE again.txt hub", "idle", "machines",
    ], { on: { "is:offline": async () => { await hub.stop("SIGKILL"); marks.stopped = Date.now(); await pause(1500); await hub.start(); } } }).done;
    show(r);
    check("the probe came to its end", r.code === 0);
    const at = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), "utf8").trim(); } catch { return ""; } };
    check("each message ran on its own machine", at(a, "where.txt") === "here" && at(b, "where.txt") === "box" && at(c, "where.txt") === "hub" && at(c, "again.txt") === "hub" && !at(a, "again.txt") && !at(b, "again.txt"), [a, b, c].map((d) => fs.readdirSync(d)));
    // The numbers kept coming, about ten a second, while the other machine was gone.
    const from = r.lines.findIndex((l) => l.endsWith("> is:offline")), to = r.lines.findIndex((l, i) => i > from && l.endsWith("> idle"));
    const seen = r.lines.slice(from, to < 0 ? undefined : to).map((l) => [Number(l.match(/^(\d+) ms/)?.[1]), Number(l.match(/Number (\d+)\./)?.[1])]).filter(([, n]) => n);
    let gap = 0;
    for (let i = 1; i < seen.length; i++) gap = Math.max(gap, seen[i][0] - seen[i - 1][0]);
    check(`the streaming thread never waited for the dead machine (${seen.length} updates, longest gap ${gap} ms)`, seen.length > 15 && gap < 1000, seen.slice(0, 5));
    const m = machines(r);
    check("only the stopped machine was shown as away", /Offline|Connecting/.test(m[2] ?? "") && /Online/.test(m[0] ?? "") && /Online/.test(m[1] ?? ""), m.slice(0, 3));
    check("its thread stayed in the list meanwhile", /threads=1 OLD$/.test(m[2] ?? ""), m[2]);
    await Promise.all([box.stop(), hub.stop()]);
  },
  /** An owner link can be seen and removed. An untrusted loopback route cannot recreate it. */
  async links() {
    const ca = certificate("ca"), cert = certificate("leaf", "IP:127.0.0.1", ca);
    const one = peer("one", ours, base + 1, "One", { NODE_EXTRA_CA_CERTS: ca.pem }), two = peer("two", ours, base + 2, "Two");
    await Promise.all([one.start(), two.start()]);
    const at = `https://127.0.0.1:${base + 4}`, far = await proxy("127.0.0.1", base + 4, two.port, cert);
    try {
      await one.link(two, at, "approval-required");
      const r = await drive(local, base, [
        "count:1", "is:online", `pair:${one.url} ${await one.code()}`, "job", `pair:${at} ${await two.code()}`, "job", "count:3",
        "on:2", "is:online", "on:1", "is:online", "linked:2", "machines", "unlink:2", "job", "wait:500", "machines",
        "link:2 approval-required", "badjob", "machines",
      ], { pem: ca.pem }).done;
      show(r);
      const m = machines(r), why = refusals(r);
      check("a link made with an explicit local URL is visible", /may use Two approval-required/.test(m[1] ?? ""), m[1]);
      check("unlink removes it", m[4] && !/may use/.test(m[4]), m[4]);
      check("selecting a loopback route from the machine list is refused", r.code === 0 && /is this machine/.test(why.at(-1) ?? "") && !/may use/.test(m[7] ?? ""), why);
    } finally {
      far.close();
      await Promise.all([one.stop(), two.stop()]);
    }
  },
  /** Getting into a machine through another one that is linked to it, and every way that ends. */
  async connect() {
    const ca = certificate("ca"), cert = certificate("leaf", "IP:127.0.0.1", ca);
    const one = peer("one", via, base + 1, "One", { NODE_EXTRA_CA_CERTS: ca.pem }), two = peer("two", to, base + 2, "Two");
    await Promise.all([one.start(), two.start()]);
    const at = `https://127.0.0.1:${base + 3}`, far = await proxy("127.0.0.1", base + 3, two.port, cert);
    const id = (await (await fetch(`${two.url}/.well-known/t3/environment`)).json()).environmentId;
    const make = (access) => one.link(two, at, access);
    const cut = async () => (await one.server.call("peerLinks.unlink", { environmentId: id }))._tag === "Success";
    check("the machines are ready to be linked", await make("approval-required"));
    let r = await drive(local, base, ["count:1", "is:online", `pair:${one.url} ${await one.code()}`, "job", "count:2", "on:1", "is:online", "wait:1500", "machines", `connect:${id}`, "badjob", "count:2"], { pem: ca.pem }).done;
    show(r);
    check("the link shows when it ends", new RegExp(`may use Two approval-required .* until ${String(Date.now() + 30 * 86400000).slice(0, 5)}`).test(machines(r)[1] ?? ""), machines(r)[1]);
    check("a link below full access gets nobody in, and says so", r.code === 0 && /below Full access/.test(refusals(r)[0] ?? ""), refusals(r));
    check("the link is made again with full access", await cut() && await make("full-access"));
    // The machine is there but its address does not lead there from here.
    const wrong = async () => { far.close(); const p = await proxy("127.0.0.1", base + 3, one.port, cert); return p; };
    r = await drive(local, base, ["count:2", "on:1", "is:online", "wait:1500", `connect:${id}`, "job", "count:3", "on:2", "is:online", "machines"], { pem: ca.pem }).done;
    show(r);
    check("with full access one step is enough", r.code === 0 && machines(r)[2]?.includes(at) && /ACTIVE/.test(machines(r)[2]), machines(r));
    const sessions = JSON.parse(execFileSync(to, ["auth", "session", "list", "--base-dir", two.home, "--json"], { env: environment(two.home), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    check("the machine lists the session under both names", JSON.stringify(sessions).includes("via One"));
    // The link ends; the session made through it does not.
    check("the link is taken away", await cut());
    r = await drive(local, base, ["count:3", "on:2", "is:online", "wait:800", "on:1", "is:online", "wait:1000", `connect:${id}`, "badjob", "on:2", "is:online", "forget", "count:2"], { pem: ca.pem }).done;
    show(r);
    check("a session made through a link outlives it, and without the link nobody gets in", r.code === 0 && refusals(r).length === 1, refusals(r));
    check("a third time with a link", await make("full-access"));
    // The other end is told to end it, which the first machine does not hear of.
    r = await drive(local, base, ["count:2", "on:1", "is:online", "wait:1500", "machines", "wait:8000", `connect:${id}`, "badjob", "count:2"], { pem: ca.pem, on: { "wait:8000": () => {
      const run = (...a) => execFileSync(to, ["auth", ...a, "--base-dir", two.home], { env: environment(two.home), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const all = JSON.parse(run("session", "list", "--json")), list = Array.isArray(all) ? all : all.sessions;
      for (const s of list) if (/Link|One/.test(JSON.stringify(s)) && !JSON.stringify(s).includes("via One")) run("session", "revoke", s.sessionId ?? s.id);
    } } }).done;
    show(r);
    check("a link that was ended between listing and pressing", r.code === 0 && /did not let One in/.test(refusals(r)[0] ?? ""), refusals(r));
    check("a fourth link", await cut() && await make("full-access"));
    const p = await wrong();
    r = await drive(local, base, ["count:2", "on:1", "is:online", "wait:1500", `connect:${id}`, "badjob", "count:2"], { pem: ca.pem }).done;
    show(r);
    check("another machine at that address gets no code", r.code === 0 && refusals(r).length === 1, refusals(r));
    p.close();
    await two.stop();
    r = await drive(local, base, ["count:2", "on:1", "is:online", "wait:1500", "machines", `connect:${id}`, "badjob", "count:2"], { pem: ca.pem }).done;
    show(r);
    check("a machine that is off", r.code === 0 && /cannot reach/.test(refusals(r)[0] ?? ""), refusals(r));
    await one.stop();
  },
  /** A machine's address leads nowhere any more, or its tunnel answers for it, as Cloudflare does. */
  async moved() {
    const ca = certificate("ca"), cert = certificate("leaf", "IP:127.0.0.1", ca);
    const one = peer("one", via, base + 1, "One", { NODE_EXTRA_CA_CERTS: ca.pem }), two = peer("two", to, base + 2, "Two");
    await Promise.all([one.start(), two.start()]);
    const doors = [await proxy("127.0.0.1", base + 3, one.port, cert), await proxy("127.0.0.1", base + 4, two.port, cert)];
    [one.at, two.at] = [3, 4].map((n) => `https://127.0.0.1:${base + n}`);
    await one.link(two, two.at, "full-access");
    let r = await drive(local, base, ["count:1", "is:online", `pair:${one.at} ${await one.code()}`, "job", `pair:${two.at} ${await two.code()}`, "job", "count:3", "on:2", "is:online", "on:1", "is:online", "linked:2"], { pem: ca.pem }).done;
    show(r);
    check("two machines are there, one linked to the other", r.code === 0);
    const list = path.join(local, "userdata/native-client-machines.json"), saved = JSON.parse(fs.readFileSync(list, "utf8")), two2 = saved.machines[1], dead = `https://127.0.0.1:${base + 5}`;
    Object.assign(two2, { urls: [dead], last: dead });
    fs.writeFileSync(list, JSON.stringify(saved));
    const off = await proxy("127.0.0.1", base + 5, base + 6, cert), page = http.createServer((_, res) => { res.writeHead(page.status, { "content-type": page.status === 530 ? "text/plain" : "text/html" }); res.end(page.status === 530 ? "error code: 1033" : "<html>Forbidden</html>"); });
    page.status = 530;
    await new Promise((done) => page.listen(base + 6, "127.0.0.1", done));
    r = await drive(local, base, ["count:3", "on:2", "is:offline", "machines", "wait:1002", "redial", "is:offline", "machines", "wait:11500", "is:offline", "machines", `route:${two.at}`, "job", "redial", "is:online", "machines"], { pem: ca.pem, on: { "wait:1002": () => { page.status = 403; } } }).done;
    show(r);
    const seen = machines(r).filter((l) => l.includes("machine 2 "));
    check("a tunnel whose machine is off means offline, never a new code", /Offline.*is off/.test(seen[0] ?? "") && /Offline.*is off/.test(seen[1] ?? ""), seen.slice(0, 2));
    check("a linked machine cannot redirect another machine's session", /Offline/.test(seen[2]) && !seen[2].includes(two.at), seen[2]);
    check("an address explicitly added by the user works", r.code === 0 && seen[3]?.includes(two.at) && /Online/.test(seen[3]), seen[3]);
    off.close();
    page.close();
    doors.forEach((d) => d.close());
    await Promise.all([one.stop(), two.stop()]);
  },
  /** One sign-in at the relay brings all machines, and signing out takes them away. */
  async account() {
    const ca = certificate("ca"), cert = certificate("leaf", "DNS:localhost,IP:127.0.0.1", ca);
    const all = ["One", "Two", "Three"].map((name, i) => machine(name.toLowerCase(), i === 1 ? via : to, base + 1 + i, { environmentName: name }));
    await Promise.all(all.map((m) => m.start()));
    const at = `https://localhost:${base + 9}`, r = await relay(base + 8, at), doors = [await proxy("127.0.0.1", base + 9, base + 8, cert)];
    for (const [i, m] of all.entries()) {
      doors.push(await proxy("127.0.0.1", base + 5 + i, m.port, cert));
      r.machines.push({ id: `m${i}`, environmentId: (await (await fetch(`${m.url}/.well-known/t3/environment`)).json()).environmentId, name: `Relay ${i}`, url: `https://localhost:${base + 5 + i}`, online: true, code: m.code });
    }
    const env = r.machines.map((m) => m.environmentId), files = () => fs.readdirSync(path.join(local, "userdata/native-client-sessions")), names = (run) => machines(run).map((l) => l.match(/machine \d+ (.*?) \[/)?.[1]);
    r.machines[2].online = false;
    let page, said, signedAt, run;
    const press = async (more) => { page = await until(() => run.lines.findLast((l) => l.startsWith("  page "))?.slice(7), 5000); said = await r.press(page, more); signedAt = Date.now(); };
    const go = async (steps, on = {}, home = local) => { run = drive(home, base, steps, { pem: ca.pem, via: at, on }); const done = await run.done; show(done); return done; };

    // Somebody else's page cannot finish it, a No is said, and then it works.
    let d = await go(["count:1", "is:online", "sign-in:", "page", "wait:101", "signed-out", "account", "sign-in:", "page", "wait:102", "signed-in", "count:3", "on:1", "is:online", "on:2", "is:online", "wait:103", "machines", "account", "wait:104", "count:4", "on:3", "is:online", "wait:300"], {
      "wait:101": async () => { const back = new URL(new URL(await until(() => run.lines.find((l) => l.startsWith("  page "))?.slice(7), 5000)).searchParams.get("redirect_uri")); back.search = "?code=x&state=wrong"; check("a page that is not ours gets nothing", (await fetch(back)).status === 404); await press({ deny: true }); },
      "wait:102": () => press(), "wait:103": () => { console.log(`     all there ${Date.now() - signedAt} ms after the press`); }, "wait:104": () => { r.machines[2].online = true; r.change(); },
    });
    check("a sign-in that is refused says so", d.lines.some((l) => /account .* out: You pressed No\./.test(l)));
    check("one sign-in brings all machines under their relay names, including the one that comes on later", d.code === 0 && names(d).slice(-2).sort().join() === "Relay 0,Relay 1", machines(d));
    check("the browser is told so, by a page that nobody else may use", said.status === 200 && /You are signed in/.test(said.text) && /default-src 'none'/.test(said.headers.get("content-security-policy")) && !/code=|script/.test(said.text), said.text);
    check("four sessions are kept, each in a private file, and none is in a list", files().length === 4 && files().every((f) => (fs.statSync(path.join(local, "userdata/native-client-sessions", f)).mode & 0o777) === 0o600) && !/"token"/.test(fs.readFileSync(path.join(local, "userdata/native-client-account.json"), "utf8")), files());

    // The next start needs neither the browser nor new codes. The sign-in is renewed; a machine that
    // is removed here stays away; one that leaves the account goes; one that ended the session is entered again.
    const asked = r.asked.length, file = path.join(local, "userdata/native-client-sessions/relay-account"), before = JSON.parse(fs.readFileSync(file, "utf8"));
    check("each machine session proves the device key used to sign in", before.relay === at && before.key && env.every((id) => JSON.parse(fs.readFileSync(path.join(path.dirname(file), id), "utf8")).key === before.key));
    const forgotten = listed(local).machines[1].id;
    fs.writeFileSync(file, JSON.stringify({ ...before, expiresAt: Date.now() + 1000 }));
    d = await go(["count:4", "on:1", "is:online", "on:2", "is:online", "signed-in", "wait:600", "forget", "count:3", "wait:700", "machines", `show:${forgotten}`, "count:4", "wait:105", "count:3", "wait:106", "count:4", "on:2", "is:online", "wait:300", "machines"], {
      "wait:105": () => { r.gone = r.machines.shift(); r.change(); }, "wait:106": () => { r.machines.unshift(r.gone); r.change(); },
    });
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    check("the next start needs no sign-in, and renews it", d.code === 0 && after.token !== before.token && after.key === before.key);
    check("a machine that is removed here stays away until it is asked for", d.lines.some((l) => l.startsWith(`  expected Relay ${env.indexOf(forgotten)} online=true hidden=true`)));
    check("machines that leave the account go, and come back with it", r.asked.length === asked + 2, r.asked);

    // The relay is away: the machines answer all the same. Then the session with it is ended there.
    r.down = true;
    d = await go(["count:4", "on:1", "is:online", "no-relay", "account", "wait:107", "signed-in", "wait:108", "signed-out", "account", "count:1"], { "wait:107": () => { r.down = false; }, "wait:108": () => r.signOut() });
    check("without the relay the machines are there, and it is found again", d.code === 0, d.lines.filter((l) => l.startsWith("  account")));
    check("revocation at the relay also forgets the device's machine sessions", d.lines.some((l) => /account .* out: You were signed out/.test(l)) && files().length === 0 && listed(local).machines.length === 0);

    d = await go(["count:1", "signed-out", "sign-in:", "page", "wait:109", "signed-in", "count:4", "wait:500", "sign-out", "signed-out", "count:1", "wait:800", "error-free", "account"], { "wait:109": () => press() });
    check("signing out takes the machines and all sessions away, and the relay hears it", d.code === 0 && files().length === 0 && r.left === 1, [files(), r.left]);
    d = await go(["count:1", "is:online", `pair:${all[0].url} ${await all[0].code()}`, "job", "count:2", "on:1", "is:online"]);
    const manual = listed(local).machines[0];
    if (d.code !== 0 || !manual || !all[0].endSessions()) throw new Error("Missing isolated manual session");
    d = await go(["count:2", "on:1", "is:signin", "sign-in:", "page", "wait:110", "signed-in", "count:4", "on:1", "is:online", "machines"],
      { "wait:110": () => press() });
    const owner = listed(local).machines.find((m) => m.id === manual.id);
    check("an expired pairing is restored by the owner account without reusing its routes or key",
      d.code === 0 && owner?.account && owner.device !== manual.device && owner.urls.length === 1 && owner.urls[0] === r.machines[0].url);
    r.down = true;
    d = await go(["count:4", "no-relay", "sign-out", "signed-out", "count:1", "error"]);
    check("sign-out reports an unreachable relay but clears every local grant", d.code === 0 && files().length === 0 &&
      d.lines.some((l) => l.includes("your relay could not be told")) && r.left === 1);
    r.down = false;
    d = await go(["count:1", "signed-out", "error-free"]);
    check("offline sign-out also survives restart", d.code === 0 && listed(local).machines.length === 0);
    check("no code or token was ever shown", !/"(token|code)"|token=|eyJ/.test(fs.readFileSync(path.join(root, "probe.log"), "utf8")));
    r.close();
    doors.forEach((x) => x.close());
    await Promise.all(all.map((m) => m.stop()));
  },
  /** The computer sleeps, changes its network, or has none for a while. */
  async wake() {
    const hub = machine("hub", official, base + 1), repo = repoOf("hub");
    await hub.start();
    let line = await slow(base + 2, hub.port, 5, 1000);
    const at = {}, mark = (n) => { at[n] = Date.now(); };
    const steps = [
      "count:1", "is:online", `pair:http://127.0.0.1:${base + 2} ${await hub.code()}`, "job", "count:2", "on:1", "is:online", `add:${repo}`, "wait:1500", "new", "model:claudeAgent/claude-haiku-4-5", "send:WRITE a.txt one", "idle",
      "wait:15001", "send:WRITE b.txt two", "idle", "wait:101", "wait:30001", "is:online", "wait:102", "send:WRITE c.txt three", "idle", "wait:20003", "is:offline", "wait:25004", "is:online", "wait:103",
    ];
    let run;
    const on = {
      // Asleep for 15 s, and on another network after that.
      "wait:15001": () => { line.hush(); run.child.kill("SIGSTOP"); setTimeout(() => { mark("woke"); run.child.kill("SIGCONT"); }, 15000); },
      "send:WRITE b.txt two": () => mark("sent"), "wait:101": () => mark("answered"),
      // Another network without a sleep.
      "wait:30001": () => { mark("moved"); line.hush(); }, "send:WRITE c.txt three": () => mark("sent2"), "wait:20003": () => { mark("answered2"); line.close(); },
      "wait:25004": async () => { line = await slow(base + 2, hub.port, 5, 1000); mark("back"); }, "wait:103": () => mark("online"),
    };
    run = drive(local, base, steps, { on });
    const r = await run.done;
    show(r);
    const has = (f) => fs.existsSync(path.join(repo, f));
    // The probe asks for something at once, so the time includes noticing, connecting and the answer.
    check(`after a sleep a message is answered ${at.answered - at.woke} ms after waking up`, has("b.txt") && at.answered - at.woke < 9000, at);
    check("a change of network without a sleep is noticed within 25 s, and nothing is lost", r.code === 0 && has("c.txt"), at);
    check("after half a minute without a network it is back within half a minute", r.code === 0 && at.online - at.back < 32000, at);
    line.close();
    await hub.stop();
  },
  /** What a lost connection costs: each server is asked to go on where it was, and does. */
  async resume() {
    const all = [["ours", ours], ["official", official]].map(([name, binary], i) => ({ name, m: machine(name, binary, base + 1 + i), at: base + 3 + i }));
    await Promise.all(all.map((a) => a.m.start()));
    for (const a of all) a.t = await tap(a.at, a.m.port);
    const steps = ["count:1", "is:online"], on = {};
    for (const a of all) steps.push(`pair:http://127.0.0.1:${a.at} ${await a.m.code()}`, "job");
    steps.push("count:3");
    all.forEach((a, i) => {
      const n = i + 1, mid = 2100 + n, idle = 2200 + n, over = 4300 + n;
      steps.push(`on:${n}`, "is:online", `add:${repoOf(a.name)}`, "wait:1500", "new", "wait:300", "model:claudeAgent/claude-haiku-4-5", "send:COUNT 40", "wait:1500", `wait:${mid}`, "is:online", "idle", `wait:${idle}`, "is:online", `wait:${over}`, "is:online", "wait:500");
      on[`wait:${mid}`] = on[`wait:${idle}`] = () => a.t.cut();
      on[`wait:${over}`] = async () => { await a.m.stop(); await a.m.start(); };
    });
    const r = await drive(local, base, steps, { on }).done;
    show(r);
    check("the probe came to its end", r.code === 0);
    const full = (c) => c.items.filter((i) => i.v.kind === "snapshot" && !i.v.resolvedRepositoryIdentityRoots).reduce((n, i) => n + i.size, 0);
    for (const a of all) {
      const asked = a.t.calls.filter((c) => /subscribe(Thread|Shell)$/.test(c.tag));
      if (process.env.KEEP) for (const c of asked) console.log(`     ${a.name} round ${c.round} ${c.tag} ${JSON.stringify(c.payload)} -> ${c.items.slice(0, 6).map((i) => `${i.v.kind}:${i.size}`).join(" ")} (${c.items.length})`);
      const named = asked.some((c) => c.items.some((i) => i.v.eventLogId));
      for (const what of ["Thread", "Shell"]) {
        const again = asked.filter((c) => c.tag.endsWith(what) && c.round > 1);
        check(`${a.name}: every return names its place in the ${what === "Shell" ? "list" : "thread"}, and its log when the server has named one`, again.length >= 3 && again.every((c) => c.payload.afterSequence !== undefined && Boolean(c.payload.eventLogId) === named), again.map((c) => c.payload));
        check(`${a.name}: a cut connection costs no snapshot`, again.slice(0, 2).every((c) => full(c) === 0), again.map(full));
        console.log(`     after a restart of the server: ${full(again.at(-1)) || "no"} bytes of snapshot`);
      }
    }
    all.forEach((a) => a.t.close());
    await Promise.all(all.map((a) => a.m.stop()));
  },
  /** A session that ends is renewed before it does. */
  async renew() {
    const hub = machine("hub", official, base + 1);
    await hub.start();
    const r = await drive(local, base, ["count:1", "is:online", `pair:${hub.url} ${await hub.code()}`, "job", "count:2", "on:1", "is:online"]).done;
    show(r);
    const dir = path.join(local, "userdata/native-client-sessions"), file = path.join(dir, fs.readdirSync(dir)[0]);
    const before = JSON.parse(fs.readFileSync(file, "utf8"));
    check("the official server gave a session bound to a key", r.code === 0 && before.key && before.expiresAt > Date.now() + 1800_000, Object.keys(before));
    fs.writeFileSync(file, JSON.stringify({ ...before, expiresAt: Date.now() + 60_000 }));
    const s = await drive(local, base, ["count:2", "on:1", "is:online", "wait:300"]).done;
    show(s);
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    check("it was renewed before it ended, with the same key", s.code === 0 && after.token !== before.token && after.key === before.key && after.expiresAt > Date.now() + 1800_000);
    // The server ends the socket of a session that ends, so an open one is renewed too.
    fs.writeFileSync(file, JSON.stringify({ ...after, expiresAt: Date.now() + 330_000 }));
    const t = await drive(local, base, ["count:2", "on:1", "is:online", "wait:35000", "is:online", "machines"]).done;
    show(t);
    const last = JSON.parse(fs.readFileSync(file, "utf8"));
    check("and the new one works, and is renewed while connected", t.code === 0 && last.token !== after.token && last.expiresAt > Date.now() + 1800_000);
    await hub.stop();
  },
};

await parts[part]();
// Every registered root belongs to this run. A backend can have a relative home or no path in argv.
const remaining = () => running(/.*/).map((p) => p.pid);
check("nothing is left running", await until(() => remaining().length === 0, 6000), remaining());
if (process.env.KEEP) console.log(`left to look at: ${root}`);
finish(process.env.KEEP ? path.join(root, "nothing") : root);
