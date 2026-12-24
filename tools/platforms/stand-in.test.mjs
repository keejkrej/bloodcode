import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const stand = fileURLToPath(new URL("./stand-in.mjs", import.meta.url));

test("Codex initialization and thread replies include the fields required by the official server", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "stand-in-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const codexHome = join(cwd, "disposable codex");
  mkdirSync(codexHome);
  const input = [
    { id: 1, method: "initialize" },
    { id: 2, method: "thread/start", params: { cwd } },
    { id: 3, method: "thread/resume", params: { cwd, threadId: "resume-me" } },
  ].map((request) => JSON.stringify(request)).join("\n") + "\n";
  const run = (CODEX_HOME) => spawnSync(process.execPath, [stand, "codex", "app-server"], {
    cwd, env: { HOME: cwd, USERPROFILE: cwd, CODEX_HOME }, input, encoding: "utf8", timeout: 5000,
  });
  const result = run(codexHome);
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(replies.map((r) => r.id), [1, 2, 3]);
  const [init, started, resumed] = replies.map((r) => r.result);
  assert.equal(init.codexHome, codexHome);
  assert.equal(init.userAgent, "stand-in/0.157.0");
  assert.match(started.thread.id, /^stand-in-thread-/);
  assert.equal(resumed.thread.id, "resume-me");
  for (const reply of [started, resumed]) {
    const { thread } = reply;
    assert.equal(thread.sessionId, thread.id);
    assert.equal(thread.cwd, cwd);
    assert.equal(thread.modelProvider, "openai");
    assert.equal(reply.modelProvider, thread.modelProvider);
    assert.equal(thread.cliVersion, "0.157.0");
    assert.equal(thread.status.type, "idle");
    assert.equal(reply.approvalPolicy, "on-request");
    assert.equal(reply.approvalsReviewer, "user");
    assert.equal(reply.sandbox.type, "readOnly");
  }
  for (const home of [undefined, "", "relative"]) {
    const refused = run(home);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /CODEX_HOME/);
  }
});
