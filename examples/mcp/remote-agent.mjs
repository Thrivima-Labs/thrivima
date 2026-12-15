#!/usr/bin/env node
// Example 2: Claude builds a part through GraphiCAD's hosted MCP endpoint, with the Claude API's MCP connector.
// Nothing runs locally but this script: Anthropic's API connects to <GC_URL>/api/mcp with your personal access
// token and Claude calls the GraphiCAD tools there, as you.
//
// NEEDS AN API KEY: ANTHROPIC_API_KEY (or an `ant auth login` profile). Never commit it.
// The GraphiCAD server must be reachable from the internet over HTTPS (Anthropic's servers make the MCP
// connection), with the MCP endpoint on (the default; gc-server --disable-mcp turns it off).
//
//   npm install @anthropic-ai/sdk
//   GC_URL=https://cad.example.com GC_TOKEN=gcp_… ANTHROPIC_API_KEY=sk-ant-… node remote-agent.mjs ["your request"]
//   node remote-agent.mjs --dry-run     # print the request (token redacted) without calling the API
//   node remote-agent.mjs --all-tools   # offer every GraphiCAD tool instead of the modelling subset below
import Anthropic from "@anthropic-ai/sdk";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const allTools = argv.includes("--all-tools");
const ask =
  argv.find((a) => !a.startsWith("--")) ??
  "Create a GraphiCAD document named 'Remote MCP example' and model a 60 x 40 x 8 mm mounting plate in its Component, with a 5 mm through hole 6 mm in from each corner and 3 mm fillets on the four vertical outer edges. Then read the part's volume with list_bodies and end your answer with one line: VOLUME_MM3=<the volume>.";

const gcUrl = (process.env.GC_URL ?? "").replace(/\/+$/, "");
const token = process.env.GC_TOKEN ?? "";
if (!dryRun && (!gcUrl || !token)) {
  console.error("Set GC_URL (your GraphiCAD server, https://…) and GC_TOKEN (a personal access token: Account settings › Personal access tokens).");
  process.exit(2);
}

// The tools a modelling task needs. Offering ~20 of the ~190 keeps every request smaller and cheaper;
// --all-tools offers them all (assemblies, drawings, CAM, version control…).
const MODELLING = ["list_documents", "create_document", "get_document", "get_feature_catalog", "create_sketch", "edit_sketch", "add_extrude", "add_revolve", "add_hole", "add_fillet", "add_chamfer", "add_shell", "add_linear_pattern", "add_mirror", "edit_feature", "set_variable", "list_features", "list_bodies", "find_faces", "find_edges", "measure"];

/** @type {Anthropic.Beta.Messages.MessageStreamParams} */
const request = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  thinking: { type: "adaptive" },
  output_config: { effort: "high" },
  // The MCP connector, plus server-side refusal fallback (a declined request is retried on a fallback model).
  betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
  fallbacks: "default",
  system:
    "You build CAD models in GraphiCAD through its MCP tools. Lengths are millimetres. Never guess face or edge references: find them with find_faces or find_edges. If a tool call fails, read its error, fix the arguments and try again.",
  mcp_servers: [{ type: "url", name: "graphicad", url: `${gcUrl || "https://cad.example.com"}/api/mcp`, authorization_token: token || "gcp_…" }],
  tools: [
    allTools
      ? { type: "mcp_toolset", mcp_server_name: "graphicad" }
      : { type: "mcp_toolset", mcp_server_name: "graphicad", default_config: { enabled: false }, configs: Object.fromEntries(MODELLING.map((n) => [n, { enabled: true }])) },
  ],
  messages: [{ role: "user", content: ask }],
};

if (dryRun) {
  const shown = structuredClone(request);
  shown.mcp_servers[0].authorization_token = "<GC_TOKEN, redacted>";
  console.log(JSON.stringify(shown, null, 1));
  process.exit(0);
}

const client = new Anthropic();
const short = (v, n = 160) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

let message;
// A long agentic turn can pause (pause_turn): send the conversation back as it is and it carries on.
for (let turn = 0; turn < 10; turn++) {
  try {
    message = await client.beta.messages.stream(request).finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) console.error("The Anthropic API key was refused: set ANTHROPIC_API_KEY.");
    else if (e instanceof Anthropic.RateLimitError) console.error("Rate limited by the Anthropic API: try again shortly.");
    else if (e instanceof Anthropic.BadRequestError) console.error(`The API refused the request: ${e.message}`);
    else if (e instanceof Anthropic.APIError) console.error(`Anthropic API error ${e.status}: ${e.message}`);
    else throw e;
    process.exit(1);
  }
  for (const block of message.content) {
    if (block.type === "mcp_tool_use") console.log(`→ ${block.name} ${short(block.input)}`);
    else if (block.type === "mcp_tool_result") console.log(`  ${block.is_error ? "✗" : "✓"} ${short(typeof block.content === "string" ? block.content : block.content.map((c) => c.text).join(""))}`);
  }
  request.messages.push({ role: "assistant", content: message.content });
  if (message.stop_reason !== "pause_turn") break;
}

if (message.stop_reason === "refusal") {
  console.error(`Declined (${message.stop_details?.category ?? "no category"}): ${message.stop_details?.explanation ?? ""}`);
  process.exit(1);
}
const text = message.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
console.log(`\n${text}`);
const volume = /VOLUME_MM3\s*=\s*([\d.]+)/.exec(text)?.[1];
console.log(JSON.stringify({ stop_reason: message.stop_reason, volume_mm3: volume ? Number(volume) : null, usage: message.usage }));
