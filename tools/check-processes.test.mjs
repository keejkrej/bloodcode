import assert from "node:assert/strict";
import test from "node:test";
import { observeArguments } from "./check-processes.mjs";

const server = {
  pid: 70,
  family: (rows) => rows.filter((p) => p.parent === "70" || (p.parent === "71" && rows.some((q) => q.pid === "71" && q.parent === "70"))),
};
const root = "70 " + process.pid;
const tree = root + "\n71 70\n72 71\n988 1\n";
const args = root + " server\n71 70 provider\n72 71 node /test/stub.mjs good\n";
const good = [{ pid: 72 }];
const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
const observe = (read, started = good) => observeArguments(server, started, "/test/stub.mjs", ["token-value", "header-value"], read);
const sample = (commands = args, started = good) => observe((_, flags) => ok(flags.includes("-p") ? commands : tree), started);

test("arguments are only requested for the test server tree, including the provider and its own live stub", () => {
  const calls = [];
  assert.equal(observe((program, flags, options) => {
    calls.push([program, ...flags]);
    assert.ok(options.timeout > 0);
    return ok(flags.includes("-p") ? args : tree);
  }), "observed");
  assert.deepEqual(calls, [
    ["ps", "-axo", "pid=,ppid="],
    ["ps", "-ww", "-p", "70,71,72", "-o", "pid=,ppid=,command="],
  ]);
});

test("empty, malformed, incomplete or failed listings never count, even with usable stdout", () => {
  for (const fail of [
    () => ok(""), () => ok(" \n"), () => ok("malformed"), () => ok(args + args),
    () => ({ ...ok(args), status: 1 }), () => ({ ...ok(args), stderr: "token-value" }),
    () => ({ ...ok(args), error: new Error("header-value") }), () => { throw new Error("token-value"); },
  ]) {
    assert.equal(observe(fail), "process listing failed");
    assert.equal(observe((_, flags) => flags.includes("-p") ? fail() : ok(tree)), "process listing failed");
  }
  assert.equal(observe(() => ok("988 1\n")), "server missing");
  assert.equal(sample(args.replace("72 71", "72 988")), "server tree changed");
  assert.equal(sample(args + "988 1 unrelated\n"), "server tree changed");
  assert.equal(sample(args.split("\n").slice(1).join("\n")), "server tree changed");
  assert.equal(sample(args.replace("71 70 provider\n", "")), "provider or command server missing");
  assert.equal(sample(args.replace("stub.mjs", "other.mjs")), "provider or command server missing");
  assert.equal(sample(args, [{ pid: 100 }]), "provider or command server missing");
  assert.equal(sample(args, []), "provider or command server missing");
});

test("reports secrets in the server, provider or command process without returning any arguments", () => {
  for (const command of ["server", "provider", "good"]) {
    for (const value of ["token-value", "header-value"]) {
      assert.equal(sample(args.replace(command, command + " " + "x".repeat(9000) + value)), "secret present");
    }
  }
});
