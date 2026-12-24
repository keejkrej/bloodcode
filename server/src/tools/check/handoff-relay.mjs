import { createServer, request } from "node:http";

/** Stands between the two machines. Of an import of a thread in `loses` the answer gets lost, in `eats` the call. */
export async function relay(to) {
  const state = { loses: [], eats: [], seen: [] };
  const server = createServer((ask, answer) => {
    const parts = [];
    ask.on("data", (d) => parts.push(d));
    ask.on("end", () => {
      const body = Buffer.concat(parts);
      const moves = ask.url === "/mcp" && body.includes('"t3_thread_import"');
      const title = moves && JSON.parse(body).params.arguments.title;
      if (moves) state.seen.push(title);
      if (state.eats.includes(title)) { ask.socket.destroy(); return; }
      const on = request(`${to}${ask.url}`, { method: ask.method, headers: ask.headers }, (got) => {
        if (state.loses.includes(title)) { got.resume(); got.on("end", () => ask.socket.destroy()); return; }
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
