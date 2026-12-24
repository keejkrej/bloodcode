// A small MCP client over HTTP, for the checks beside this file.

/** Talks MCP to `server`, which is what an agent was given: a url and headers. */
export function mcp(server, more = {}) {
  let ids = 0;
  let session;
  const raw = async (body, headers = {}, method = "POST") => {
    const answer = await fetch(server.url, {
      method,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(server.http_headers ?? server.headers), ...(session && { "mcp-session-id": session }), ...more, ...headers },
      ...(method === "POST" && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await answer.text();
    const data = /^[[{]/.test(text) ? text : text.match(/^data: (.*)$/m)?.[1];
    return { status: answer.status, headers: Object.fromEntries(answer.headers), text, json: data === undefined ? undefined : JSON.parse(data) };
  };
  /** Opens a session the way clients of 2025-06-18 do. */
  const open = async () => {
    session = undefined;
    const said = await raw({ jsonrpc: "2.0", id: ++ids, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lab", version: "1" } } });
    session = said.headers["mcp-session-id"];
    await raw({ jsonrpc: "2.0", method: "notifications/initialized" });
    return said;
  };
  const ask = async (method, params = {}) => {
    if (!session) await open();
    const said = await raw({ jsonrpc: "2.0", id: ++ids, method, params });
    return said.json ?? { error: { code: said.status, message: said.text } };
  };
  return {
    raw,
    open,
    ask,
    /** A tool's answer: `structuredContent`, or `{ failed: text }`. */
    async call(name, input = {}) {
      const said = await ask("tools/call", { name, arguments: input });
      if (said.error) return { refused: said.error.message, code: said.error.code };
      const { structuredContent, isError, content } = said.result;
      return isError ? { failed: content[0].text, structured: structuredContent } : (structuredContent ?? content);
    },
  };
}
