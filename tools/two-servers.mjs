// This server and the official one side by side, each with a home, a project and a stand-in for
// GitHub of its own, for checks that compare what the two send. Nothing leaves this machine:
// tools/stand-ins.mjs says why.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, startServer } from "./test-server.mjs";
import { standIns } from "./stand-ins.mjs";

/** Text to compare: the two write the members of an object in different orders. */
export const plain = (v) => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** How a call ended: `ok`, or why it did not. */
export const outcome = (exit) => (exit._tag === "Success" ? "ok" : JSON.stringify(exit.cause?.map?.((c) => c.error?.detail ?? c.error?._tag ?? (c.defect ? "defect" : c._tag))));

/** `world` makes the state of GitHub, `settings` the servers' first ones. Ends the check unless both servers are seen to speak to their stand-in. */
export async function twoServers(ours, theirs, port, world, settings) {
  const { root } = makeRoot();
  process.once("SIGTERM", () => process.exit(143));
  const places = await Promise.all([ours, theirs].map(async (binary, i) => {
    const own = path.join(root, `server${i}`);
    fs.mkdirSync(own);
    const place = standIns(own);
    place.reset = (edit = () => {}) => { const w = world(); edit(w); fs.writeFileSync(place.stateFile, JSON.stringify(w)); };
    place.state = () => JSON.parse(fs.readFileSync(place.stateFile, "utf8"));
    place.reset();
    await place.serve();
    const app = place.at("app");
    execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", app]);
    execFileSync("/usr/bin/git", ["-C", app, "remote", "add", "origin", "https://github.com/acme/app.git"]);
    const server = await startServer(binary, String(Number(port) + i), { root: own, home: place.at("home"), extra: place.extra, settings });
    await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "App", workspaceRoot: app });
    return { ...place, server };
  }));
  const stop = async () => {
    const [mine, official] = places.map((p) => [...new Set(p.requests().filter((r) => r.unknown).map((r) => r.unknown))]);
    check("we asked nothing the stand-in does not know", mine.length === 0, mine);
    if (official.length) console.log(`--   the official server also asked: ${official.join("; ").slice(0, 300)}`);
    await Promise.all(places.map((p) => p.server.stop()));
    finish(root);
    process.exit();
  };
  const who = await Promise.all(places.map((p) => p.server.call("pullRequests.routingIdentity", { host: "github.com" })));
  const safe = who.every((w, i) => JSON.stringify(w.value ?? "").includes("stand-in") && places[i].requests().length > 0);
  check("both servers speak to the stand-in", safe, who);
  if (!safe) await stop();
  return { places, stop };
}
