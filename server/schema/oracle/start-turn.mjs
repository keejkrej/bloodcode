// Sends one message and prints the exit. usage: node start-turn.mjs ORIGIN TOKEN_FILE THREAD_ID ID PROMPT
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, threadId, id, text] = process.argv.slice(2);
const client = await connect(origin, await bearer(origin, tokenFile));
console.log(JSON.stringify(await client.call("orchestration.dispatchCommand", {
  type: "message.dispatch", commandId: id, threadId, messageId: `${id}-message`, text,
  attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
  modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" },
})));
client.close();
