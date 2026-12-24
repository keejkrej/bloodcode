// Checks terminals, files, attachments, git and the provider list of a server over its real socket, then stops
// the server and looks for processes it left behind.
//
//   node tools/workspace-check.mjs PATH/TO/t3 PORT [TERM|KILL]
//
// It makes its own home and repository in a temporary folder and removes them at the end. Provider
// CLIs are started to read their version and account, but no turn runs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { check, finish, makeRoot, pause, running, startServer, twoColours, until, windows } from "./test-server.mjs";

const [binary, port, signal = "TERM"] = process.argv.slice(2);
const place = makeRoot();
const { root, repo } = place;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
// Distinct for each port, so that two runs side by side do not see each other's programs.
const nap = (n) => `9${port}${n}`;
const sleeper = (n) => running(windows ? new RegExp(`\\bping(\\.exe)?"? +-n ${nap(n)} `, "i") : new RegExp(`^sleep ${nap(n)}$`)).length > 0;
// The plainest shell of the system: on Windows PowerShell would run the user's profile and keep what is typed in the user's history.
if (windows) process.env.BLOODCODE_TERMINAL_SHELL ??= process.env.T3CODE_TERMINAL_SHELL ??= "cmd";
const words = windows
  ? { answer: "for /f %i in ('set /a 6*7') do @echo made-%i", size: "mode con", folder: "echo [%cd%]", sleep: (n) => `ping -n ${nap(n)} 127.0.0.1`, behind: (n) => `start /b ping -n ${nap(n)} 127.0.0.1` }
  : { answer: "echo made-$((6*7))", size: "stty size", folder: "echo \"[$(pwd -P)]\"", sleep: (n) => `sleep ${nap(n)}`, behind: (n) => `sleep ${nap(n)} &` };
/** A link that leads out of the repository. Files need a special right for that on Windows, folders do not. */
const link = (where) => {
  if (windows) fs.symlinkSync(path.join(root, "outside"), path.join(repo, where), "junction");
  else fs.symlinkSync(path.join(root, "outside"), path.join(repo, where));
};

fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
const secret = path.join(root, "outside", "secret.txt");
fs.mkdirSync(path.dirname(secret));
fs.writeFileSync(secret, "outside\n");
if (!windows) fs.symlinkSync(secret, path.join(repo, "link.txt"));
link("linked");
git("add", "a.txt");
git("-c", "user.name=Check", "-c", "user.email=check@example.invalid", "commit", "-qm", "first");

const server = await startServer(binary, port, place);
const { call, stream } = server;
const reason = (exit) => exit.cause?.[0]?.error ?? exit.cause?.[0]?.defect;
// Only a registered project may be written to.
const project = await call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: repo });
check("the repository becomes a project", project._tag === "Success", project);

// Providers
const config = (await call("server.getConfig")).value;
check("server.getConfig lists providers", config.providers.some((p) => p.driver === "codex") && config.providers.some((p) => p.driver === "claudeAgent"), config.providers);
const refreshed = (await call("server.refreshProviders", {})).value.providers;
console.log("     " + refreshed.map((p) => `${p.instanceId} ${p.status} ${p.version ?? "-"} (${p.models.length} models)`).join(", "));
check("server.refreshProviders reports versions", refreshed.some((p) => p.version), refreshed);
const skill = (name) => {
  fs.mkdirSync(path.join(repo, ".claude/skills", name), { recursive: true });
  fs.writeFileSync(path.join(repo, ".claude/skills", name, "SKILL.md"), "---\ndescription: Use when: checking\n---\n");
};
skill("check-skill");
for (const { instanceId } of refreshed.filter((p) => p.status === "ready")) {
  const of = (await call("server.refreshProviders", { instanceId, cwd: repo, workspaceSnapshotsOnDemand: true })).value.providers;
  const [folder] = of[0]?.workspaceSnapshots ?? [];
  console.log(`     ${instanceId} in the repository: ${folder?.slashCommands.length} commands, ${folder?.skills.length} skills`);
  const found = folder?.skills.find((s) => s.name === "check-skill");
  const right = instanceId !== "claudeAgent" || (found?.scope === "project" && found.description === "Use when: checking");
  check(`${instanceId} answers for one folder${instanceId === "claudeAgent" ? ", with the skill it adds" : ""}`, of.length === 1 && folder?.cwd === repo && right, of);
}
fs.rmSync(path.join(repo, ".claude"), { recursive: true });

// Terminals
const at = { threadId: "t", terminalId: "one" };
const typed = (data, terminalId = "one") => call("terminal.write", { ...at, terminalId, data });
const opened = await call("terminal.open", { ...at, cwd: repo, cols: 80, rows: 24 });
check("terminal.open runs a shell", opened.value?.status === "running" && opened.value.pid > 0, opened);
const view = stream("terminal.attach", { ...at, cols: 80, rows: 24 });
const screen = () => view.got.map((v) => v.data ?? v.snapshot?.history ?? "").join("");
await typed(`${words.answer}\r`);
check("typed input runs and its output arrives", await until(() => screen().includes("made-42")), screen());
await call("terminal.resize", { ...at, cols: 101, rows: 33 });
await typed(`${words.size}\r`);
check("terminal.resize reaches the shell", await until(() => (windows ? /\b33\b[^]*\b101\b/ : /33 101/).test(screen())), screen());
await typed(`${words.folder}\r`);
const plain = () => screen().replace(/\x1b\[[0-9;?]*[A-Za-z]|[\r\n]/g, "");
check("the shell starts in the asked folder", await until(() => plain().includes(`[${repo}]`)), screen());
await typed(`${words.sleep(1)}\r`);
check("a program runs in the terminal", await until(() => sleeper(1)));
await call("terminal.close", { ...at, deleteHistory: true });
check("terminal.close ends the shell and its program", await until(() => !sleeper(1)));

// Files
const file = { cwd: repo, relativePath: "notes/new.txt" };
const wrote = await call("projects.writeFile", { ...file, contents: "hello\n" });
check("projects.writeFile creates a file", wrote._tag === "Success" && fs.readFileSync(path.join(repo, file.relativePath), "utf8") === "hello\n", wrote);
const read = await call("projects.readFile", file);
check("projects.readFile returns it", read.value?.contents === "hello\n", read);
for (const relativePath of ["../outside/secret.txt", secret, "linked/secret.txt", ...(windows ? ["..\\outside\\secret.txt", "a.txt:hidden"] : ["link.txt"])]) {
  const name = relativePath.replace(root, "ROOT");
  const seen = await call("projects.readFile", { cwd: repo, relativePath });
  check(`reading ${name} is refused`, seen._tag === "Failure" && reason(seen)._tag === "ProjectReadFileError", seen);
  const put = await call("projects.writeFile", { cwd: repo, relativePath, contents: "x" });
  check(`writing ${name} is refused`, put._tag === "Failure" && fs.readFileSync(secret, "utf8") === "outside\n", put);
}

// Attachments and assets. These addresses need no session, so what they are signed for must hold.
const { ask, upload } = server;
const flag = twoColours([255, 0, 0], [0, 0, 255]);
const picture = await upload("image", "flag.png", "image/png", flag);
const assetUrl = async (resource) => {
  const exit = await call("assets.createUrl", { resource });
  return exit.value ?? { error: reason(exit) };
};
const shown = await assetUrl({ _tag: "attachment", attachmentId: picture.id });
const image = await ask("GET", shown.relativeUrl);
check("an uploaded picture comes back", image.status === 200 && image.headers["content-type"] === "image/png" && image.body.equals(flag) && shown.imageDimensions?.width === 64, { shown, ...image.headers });
check("a client that has it gets 304", (await ask("GET", shown.relativeUrl, { headers: { "if-none-match": image.headers.etag } })).status === 304);
const big = Buffer.alloc(5_000_000, "0123456789");
const film = await upload("file", "film.mp4", "video/mp4", big);
const playing = await assetUrl({ _tag: "attachment", attachmentId: film.id, mimeType: "video/mp4" });
const part = await ask("GET", playing.relativeUrl, { headers: { range: "bytes=4999990-" } });
check("a file over 1 MB is stored, and a part of it can be asked for", part.status === 206 && part.body.toString() === "0123456789" && part.headers["content-range"] === "bytes 4999990-4999999/5000000", part.headers);
const slot = (await call("attachments.createUploadUrl", { type: "file", name: "x.txt", mimeType: "text/plain", sizeBytes: 3 })).value;
check("a body of another size is refused", (await ask("POST", slot.relativeUrl, { body: Buffer.from("four") })).status === 400);
check("an altered upload address is refused", (await ask("POST", `${slot.relativeUrl.slice(0, -2)}xx`, { body: Buffer.from("abc") })).status === 404);
const huge = (await call("attachments.createUploadUrl", { type: "file", name: "x.bin", mimeType: "a/b", sizeBytes: 60_000_000 })).value;
check("more than 50 MB is refused", (await ask("POST", huge.relativeUrl, { body: Buffer.alloc(60_000_000) }).catch((e) => ({ status: 413, e }))).status === 413);
await call("attachments.delete", { attachmentId: picture.id });
check("a picture that was taken back is gone", (await ask("GET", shown.relativeUrl)).status === 404);

fs.mkdirSync(path.join(repo, "site/js"), { recursive: true });
fs.writeFileSync(path.join(repo, "site/index.html"), "<script src=js/a.js></script>");
fs.writeFileSync(path.join(repo, "site/js/a.js"), "1");
fs.writeFileSync(path.join(repo, "site/.env"), "KEY=1");
fs.writeFileSync(path.join(repo, "outer.js"), "outer");
link("site/js/up");
const site = await assetUrl({ _tag: "draft-workspace-file", cwd: repo, path: "site/index.html" });
const folder = site.relativeUrl.replace(/index\.html$/, "");
const page = await ask("GET", site.relativeUrl);
check("a page opens in a sandbox", page.status === 200 && /^sandbox /.test(page.headers["content-security-policy"]), page.headers);
check("its script loads", (await ask("GET", `${folder}js/a.js`)).body.toString() === "1");
// A server with a web client answers an address it does not know with the client's page.
const front = await ask("GET", "/");
for (const away of ["../outer.js", "%2e%2e/outer.js", "..%2Fouter.js", "js/..%2F..%2Fouter.js", "js/up/secret.txt", ".env", "%2Fetc%2Fhosts", "js/a.js%00", "",
  // These name the same files to Windows.
  "..%5Couter.js", "js%5C..%5C..%5Couter.js", ".env.", ".env%20", ".env%3A%3A$DATA", "js/a.js%3A%3A$DATA", "C%3A%5CWindows%5Cwin.ini"]) {
  const seen = await ask("GET", folder + away);
  check(`its address does not lead to ${JSON.stringify(away)}`, (front.status === 200 && seen.body.equals(front.body)) || (seen.status !== 200 && !/outer|outside|KEY/.test(seen.body)), { status: seen.status, body: String(seen.body) });
}
for (const [what, resource] of [
  ["a file outside", { _tag: "draft-workspace-file", cwd: repo, path: "../outside/secret.txt" }],
  ["the server's own database", { _tag: "draft-workspace-file", cwd: repo, path: path.join(place.home, "userdata/statev2.sqlite") }],
  ["an attachment that is a path", { _tag: "attachment", attachmentId: "../userdata/statev2" }],
]) check(`no address is made for ${what}`, (await assetUrl(resource)).error?._tag?.startsWith("Asset"), resource);
fs.writeFileSync(path.join(repo, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
const icon = await assetUrl({ _tag: "project-favicon", cwd: repo });
check("a project's icon is found", icon.sourcePath === "favicon.svg" && (await ask("GET", icon.relativeUrl)).headers["content-type"] === "image/svg+xml", icon);

// Git
const watch = stream("subscribeVcsStatus", { cwd: repo });
const first = await until(() => watch.got[0]);
const listed = first?.local?.workingTree?.files?.map((f) => f.path) ?? [];
check("subscribeVcsStatus sends the changes", first?.local?.refName === "main" && listed.includes("notes/"), first);
const status = await call("vcs.refreshStatus", { cwd: repo });
check("vcs.refreshStatus agrees", status.value?.refName === "main" && status.value.hasWorkingTreeChanges, status);
git("switch", "-qc", "other");
check("a switch made outside is noticed", await until(() => watch.got.some((v) => v.local?.refName === "other")), watch.got);
watch.stop();
await watch.ended;
const count = watch.got.length;
git("switch", "-q", "main");
await pause(1500);
check("a dropped subscription goes quiet", watch.got.length === count, watch.got.slice(count));

// Stopping, with programs running and a fetch that never gets an answer
// Windows resets the connection of a program that is ended.
const silent = net.createServer((socket) => socket.on("error", () => {})).listen(0, "127.0.0.1");
await new Promise((done) => silent.on("listening", done));
const stalled = path.join(root, "stalled");
execFileSync("git", ["clone", "-q", repo, stalled]);
execFileSync("git", ["-C", stalled, "remote", "set-url", "origin", `git://127.0.0.1:${silent.address().port}/x`]);
stream("subscribeVcsStatus", { cwd: stalled });
check("a fetch waits for its server", await until(() => server.family().some((p) => / fetch /.test(p.command))));
for (const [n, line] of [["two", `${words.sleep(2)}\r`], ["three", `${words.behind(3)}\r`]]) {
  await call("terminal.open", { ...at, terminalId: n, cwd: repo, cols: 80, rows: 24 });
  await typed(line, n);
}
check("programs run in two terminals", await until(() => sleeper(2) && sleeper(3)));
await server.stop(signal);
finish(place.root);
