// A stand-in for the Claude API's Messages endpoint (ANTHROPIC_BASE_URL), so the remote examples run in CI
// without a key or a network: it records each request and answers with a canned stream. The first answer pauses
// (pause_turn) after an MCP tool call, the second finishes with the volume line.
import { createServer } from "node:http";

const sse = (events) => events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join("");

function answer(n) {
  const message = { id: `msg_fake_${n}`, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } };
  const events = [["message_start", { message }]];
  let i = 0;
  const block = (content_block, deltas = []) => {
    events.push(["content_block_start", { index: i, content_block }]);
    for (const delta of deltas) events.push(["content_block_delta", { index: i, delta }]);
    events.push(["content_block_stop", { index: i }]);
    i++;
  };
  if (n === 0) {
    block({ type: "mcp_tool_use", id: "mcptoolu_1", name: "create_document", server_name: "graphicad", input: { name: "Remote MCP example" } });
    block({ type: "mcp_tool_result", tool_use_id: "mcptoolu_1", is_error: false, content: [{ type: "text", text: '{"ok":true,"document":{"id":"d1"}}' }] });
    events.push(["message_delta", { delta: { stop_reason: "pause_turn", stop_sequence: null }, usage: { output_tokens: 20 } }]);
  } else {
    block({ type: "mcp_tool_use", id: "mcptoolu_2", name: "list_bodies", server_name: "graphicad", input: { document_id: "d1" } });
    block({ type: "mcp_tool_result", tool_use_id: "mcptoolu_2", is_error: false, content: [{ type: "text", text: '{"ok":true,"parts":[{"volume_mm3":18571.15}]}' }] });
    block({ type: "text", text: "" }, [{ type: "text_delta", text: "The plate is built.\nVOLUME_MM3=18571.15" }]);
    events.push(["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 40 } }]);
  }
  events.push(["message_stop", {}]);
  return sse(events);
}

export async function startFakeAnthropic() {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) {
        res.writeHead(404).end();
        return;
      }
      requests.push({ headers: req.headers, body: JSON.parse(body) });
      res.writeHead(200, { "content-type": "text/event-stream" }).end(answer(requests.length - 1));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => server.close(r)) };
}
