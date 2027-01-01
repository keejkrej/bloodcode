// Exercise managed ACP agents without reaching a package registry or installing real software.
// usage: node tools/acp-registry-check.mjs BINARY PORT
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, startServer, windows } from "./test-server.mjs";

const version = "1.2.3";
const spec = "@bloodcode-fixture/offline-acp@" + version;
const npmId = "test-npm";
const uvId = "test-uv";
const binId = "test-binary";
const bin = windows ? "agent.cjs" : "agent";
const platform = (windows ? "windows" : process.platform) + "-" + (process.arch === "arm64" ? "aarch64" : "x86_64");
const shim = (target) => '@echo off\r\nnode "%~dp0' + target.replaceAll("/", "\\") + '" %*\r\n';
const source = '#!/usr/bin/env node\n' +
  'if (process.argv[2] !== "test acp" || process.argv[3] !== "" || process.env.DEMO !== "instance") process.exit(1);\n' +
  'if (process.env.PREPARED_KIND !== process.env.EXPECTED_KIND) process.exit(2);\n' +
  'require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {\n' +
  '  const {id,method}=JSON.parse(line); if(method==="initialize") console.log(JSON.stringify({jsonrpc:"2.0",id,result:{protocolVersion:1,agentInfo:{name:"demo"}}}));\n' +
  '});\n';

function fixture(tool, args) {
  const root = process.env.ACP_TEST_ROOT;
  const get = (key) => args[args.indexOf(key) + 1];
  if (tool === "curl") {
    const url = get("--url");
    if (url === "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json") {
      process.stdout.write(fs.readFileSync(path.join(root, "index.json")));
    } else if (url === "https://example.test/agent.tar.gz") {
      fs.copyFileSync(path.join(root, "agent.tar.gz"), get("--output"));
    } else process.exit(3);
    return;
  }
  const prefix = tool === "npm" ? get("--prefix") : process.env.UV_TOOL_DIR;
  if (!prefix.startsWith(path.join(root, "home", "tools") + path.sep)) process.exit(4);
  if (tool === "npm" && args[0] === "prefix") {
    console.log(prefix);
    return;
  }
  const installed = path.join(prefix, tool === "npm" && windows ? "" : "bin");
  fs.mkdirSync(installed, { recursive: true });
  if (tool === "npm") {
    if (!args.includes(spec)) process.exit(5);
    const modules = (windows ? "" : "lib/") + "node_modules/@bloodcode-fixture/offline-acp";
    const dir = path.join(prefix, modules);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@bloodcode-fixture/offline-acp", version, bin: { demo: "agent.cjs" } }));
    fs.writeFileSync(path.join(dir, "agent.cjs"), source, { mode: 0o755 });
    if (windows) fs.writeFileSync(path.join(installed, "demo.cmd"), shim(modules + "/agent.cjs"));
    else fs.symlinkSync(path.join(dir, "agent.cjs"), path.join(installed, "demo"));
  } else {
    if (args.join(" ") !== "tool install offline-agent==1.2.3" || process.env.UV_TOOL_BIN_DIR !== installed) process.exit(6);
    fs.writeFileSync(path.join(installed, bin), source, { mode: 0o755 });
  }
  fs.appendFileSync(path.join(root, "installs"), tool + "\n");
}

async function run(binary, port) {
  const { root, home } = makeRoot();
  const user = path.join(root, "user"), tools = path.join(root, "stand-ins");
  for (const dir of [user, tools]) fs.mkdirSync(dir);
  for (const tool of ["curl", "npm", "uv"]) {
    if (windows) {
      fs.writeFileSync(path.join(tools, tool + ".cmd"), shim(tool + ".cjs"));
      fs.writeFileSync(path.join(tools, tool + ".cjs"), 'process.argv.splice(2,0,"--fixture","' + tool + '");import(' + JSON.stringify(import.meta.url) + ');\n');
    } else {
      fs.writeFileSync(path.join(tools, tool), "#!/bin/sh\nexec '" + process.execPath + "' '" + import.meta.filename + "' --fixture " + tool + ' "$@"\n', { mode: 0o755 });
    }
  }
  fs.writeFileSync(path.join(root, bin), source, { mode: 0o755 });
  const archive = path.join(root, "agent.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", root, bin], { windowsHide: true });
  const sha256 = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  const launch = { args: ["test acp", ""], env: { DEMO: "registry" } };
  const publish = (sum) => fs.writeFileSync(path.join(root, "index.json"), JSON.stringify({ version: "1.0", agents: [
    { id: npmId, name: "npm test", version, distribution: { npx: { package: spec, ...launch } } },
    { id: uvId, name: "uv test", version, distribution: { uvx: { package: "offline-agent==1.2.3", ...launch } } },
    { id: binId, name: "Binary or npm", version, distribution: {
      binary: { [platform]: { cmd: "./" + bin, archive: "https://example.test/agent.tar.gz", sha256: sum, ...launch, env: { PREPARED_KIND: "binary" } } },
      npx: { package: spec, ...launch, env: { PREPARED_KIND: "npx" } },
    } },
  ] }));
  publish(sha256);
  const settings = { providerInstances: { codex: { driver: "codex", enabled: false }, claudeAgent: { driver: "claudeAgent", enabled: false } } };
  const extra = { HOME: user, USERPROFILE: user, T3CODE_HOME: path.join(root, "reference"), CODEX_HOME: path.join(user, ".codex"), CLAUDE_CONFIG_DIR: path.join(user, ".claude"),
    PATH: tools + path.delimiter + process.env.PATH, ACP_TEST_ROOT: root, SHELL: "/bin/sh", HTTPS_PROXY: "http://127.0.0.1:1", NPM_CONFIG_OFFLINE: "true", UV_OFFLINE: "true" };
  if (!windows) fs.writeFileSync(path.join(user, ".profile"), "export PATH='" + extra.PATH + "'\n");
  const server = await startServer(binary, port, { root, home, settings, extra, callTimeoutMs: 60000 });
  try {
    const search = await server.call("server.searchAcpRegistry", { query: "", limit: 512 });
    if (!search.value?.agents?.some((agent) => agent.id === npmId)) throw Error("The isolated registry stand-in did not run");
    const prepare = (agentId, distribution) => server.call("server.prepareAcpRegistryAgent", { agentId, distribution });
    const create = (instanceId, config) => {
      const environment = [{ name: "DEMO", value: "instance" }];
      if (config.agentId === binId) environment.push({ name: "EXPECTED_KIND", value: config.distribution === "npx" ? "npx" : "binary" });
      return server.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "create", instanceId,
        instance: { driver: "acpRegistry", displayName: "Example", enabled: true, config, environment } } });
    };
    for (const [agentId, kind] of [[npmId, "npx"], [uvId, "uvx"], [binId, "binary"]]) {
      // An automatic preparation can select an existing explicit installation.
      const result = await prepare(agentId, agentId === npmId ? "npx" : undefined);
      check("prepare " + kind + " in the private tools directory", result.value?.prepared && result.value?.distribution === kind, result);
      if (result.value?.prepared) {
        check("reuse prepared " + kind, (await prepare(agentId)).value?.prepared === true);
        check("add " + kind + " instance", (await create(agentId, { agentId, distribution: "auto" }))._tag === "Success");
      }
    }
    const installed = path.join(root, "installs");
    check("no duplicate package installs", fs.existsSync(installed) && fs.readFileSync(installed, "utf8") === "npm\nuv\n");
    // Leave the npm shim in place and simulate a partially removed package.
    const npmRoot = path.join(home, "tools", npmId, version);
    const folder = fs.readdirSync(npmRoot).find((name) => name.startsWith("npx-"));
    const script = path.join(npmRoot, folder, windows ? "" : "lib", "node_modules", "@bloodcode-fixture", "offline-acp", "agent.cjs");
    fs.renameSync(script, script + ".missing");
    check("prepare repairs an npm shim whose target disappeared", (await prepare(npmId)).value?.prepared === true
      && fs.readFileSync(installed, "utf8") === "npm\nuv\nnpm\n");
    for (const distribution of ["unknown", "uvx", 1]) {
      const bad = await prepare(binId, distribution);
      check("reject unavailable or invalid distribution " + distribution, bad._tag === "Failure" && JSON.stringify(bad).includes("unsupported_distribution"), bad);
    }
    // Keep an older single-distribution receipt usable when adding another package.
    const receipt = path.join(home, "tools", binId, "bloodcode-acp.json");
    const records = JSON.parse(fs.readFileSync(receipt, "utf8"));
    if (records.binary) fs.writeFileSync(receipt, JSON.stringify(records.binary));
    for (const distribution of ["binary", "npx"]) {
      const result = await prepare(binId, distribution);
      check("honor the saved " + distribution + " preference", result.value?.distribution === distribution, result);
      check("add explicit " + distribution + " instance", (await create("explicit-" + distribution, { agentId: binId, distribution }))._tag === "Success");
    }
    check("reuse a specific package alongside an automatic installation", (await prepare(binId, "npx")).value?.distribution === "npx"
      && fs.readFileSync(installed, "utf8") === "npm\nuv\nnpm\nnpm\n");
    const override = await create("override", { agentId: binId, commandPath: path.join(root, bin) });
    check("manual registry override saves", override._tag === "Success");
    publish("0".repeat(64));
    const failed = await prepare(binId);
    check("checksum failure refuses a changed download", failed._tag === "Failure" && JSON.stringify(failed).includes("checksum_mismatch"), failed);
    const list = (await server.call("server.refreshProviders", { fresh: true })).value.providers;
    for (const id of [npmId, uvId, binId, "explicit-npx", "explicit-binary", "override"]) {
      const p = list.find((provider) => provider.instanceId === id);
      check(id + " launches with registry argv, instance env and last successful install", p?.status === "ready" && p.version === version
        && p.iconUrl === "https://cdn.agentclientprotocol.com/registry/v1/latest/" + (id === "override" || id.startsWith("explicit-") ? binId : id) + ".svg", p?.message);
    }
  } finally { await server.stop(); }
  finish(root);
}

if (process.argv[2] === "--fixture") fixture(process.argv[3], process.argv.slice(4));
else await run(...process.argv.slice(2));
