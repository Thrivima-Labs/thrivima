/** Entry point: stdio transport (or Streamable HTTP with --http), configuration from the environment. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { startHttp } from "./http";
import { allowStaleWasm, loadKernel } from "./kernel";
import { Rest } from "./rest";
import { describeTool, describeTools } from "./describe";
import { createServer, INSTRUCTIONS } from "./server";
import { EVERYDAY_INSTRUCTIONS, everydayTools } from "./tiers";
import { buildTools, catalogText } from "./tools";
import { VERSION } from "./version";
import { StaleWasmError } from "./wasmStamp";

const USAGE = `graphicad-mcp: a Model Context Protocol server for GraphiCAD.

Environment:
  GC_URL     GraphiCAD server root, e.g. https://cad.example.com (default http://127.0.0.1:8080)
  GC_TOKEN   personal access token (gcp_…): in the app, Account settings › Access tokens

Options:
  --list-tools   print the tools and exit (one line each: name, access, first sentence; no token needed)
  --list-tools --schemas
                 every tool's full input schema and a one-line example call
  --describe <tool>[,<tool>…]
                 those tools' input schemas and example calls
  --catalog      print the feature kinds and exit
  --version      print the version and exit
  --tools everyday|all
                 which tools are listed (also GC_MCP_TOOLS). all (the default): every
                 tool, ~750 KB of schema that a client sends its model on every step.
                 everyday: the ~27 modelling tools in a compact form plus search_tools,
                 tool_schema and use_tool, which reach every other tool (~10x smaller)
  --allow-stale-wasm
                 start even if packages/wasm/pkg was built from an older tree
                 than this checkout (also GC_ALLOW_STALE_WASM=1); it warns
  --help

Hosted mode (gc-server runs this itself for /api/mcp; see docs/mcp.md):
  --http                serve MCP Streamable HTTP at /mcp, many sessions, each
                        authenticated by its own Bearer token (GC_TOKEN unused)
  --host <addr>         interface (default 127.0.0.1)
  --port <n>            port (default 0: a free one; printed on stdout as JSON)
  GC_MCP_KEY            shared secret every request must carry in x-gc-mcp-key`;

export { VERSION };

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq?.slice(name.length + 1);
}

export async function main(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (argv.includes("--version")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (argv.includes("--allow-stale-wasm")) allowStaleWasm();
  try {
    loadKernel();
  } catch (e) {
    if (!(e instanceof StaleWasmError)) throw e;
    // Refuse before serving anything: a stale build answers with an old feature catalogue and no error.
    process.stderr.write(`${e.message}\n`);
    process.exit(3);
  }
  const url = process.env.GC_URL ?? "http://127.0.0.1:8080";
  const listed = (flag(argv, "--tools") ?? process.env.GC_MCP_TOOLS ?? "all").toLowerCase();
  if (!["all", "everyday", "core"].includes(listed)) {
    process.stderr.write(`graphicad-mcp: --tools is "all" or "everyday", not ${JSON.stringify(listed)}.
`);
    process.exit(2);
  }
  const everyday = listed !== "all";
  if (argv.includes("--http")) {
    const port = Number(flag(argv, "--port") ?? 0);
    const h = await startHttp({ url, host: flag(argv, "--host") ?? "127.0.0.1", port: Number.isFinite(port) ? port : 0, key: process.env.GC_MCP_KEY || undefined, everyday });
    // gc-server reads this line to learn the port it proxies to.
    process.stdout.write(`${JSON.stringify({ graphicad_mcp: "listening", port: h.port, version: VERSION })}\n`);
    const stop = () => void h.close().then(() => process.exit(0));
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    // gc-server holds our stdin open: when it ends, however it ends, the pipe closes and so do we.
    if (process.env.GC_MCP_EXIT_WITH_STDIN === "1") {
      process.stdin.once("end", stop);
      process.stdin.once("close", stop);
      process.stdin.resume();
    }
    return;
  }
  const token = process.env.GC_TOKEN ?? "";
  if (argv.includes("--describe")) {
    const names = (flag(argv, "--describe") ?? "").split(",").map((n) => n.trim()).filter(Boolean);
    const tools = buildTools(new Rest({ url, token })).tools;
    const r = names.length ? describeTools(tools, names) : { ok: false as const, error: "--describe needs a tool name, e.g. --describe print_check (--list-tools lists them)." };
    if (!r.ok) {
      process.stderr.write(`graphicad-mcp: ${r.error}\n`);
      process.exit(2);
    }
    process.stdout.write(r.text);
    return;
  }
  if (argv.includes("--list-tools") && argv.includes("--schemas")) {
    const tools = buildTools(new Rest({ url, token })).tools;
    process.stdout.write(tools.map(describeTool).join("\n"));
    process.stdout.write(`\n${tools.length} tools\n`);
    return;
  }
  if (argv.includes("--list-tools")) {
    // Scripts parse this: keep the columns as they are (--schemas and --describe give the contracts).
    const tools = buildTools(new Rest({ url, token })).tools;
    for (const t of tools) process.stdout.write(`${t.name.padEnd(26)} ${t.mutates ? (t.destructive ? "destructive" : "changes   ") : "read-only "} ${t.description.split(/(?<=\.)\s/)[0]}\n`);
    process.stdout.write(`\n${tools.length} tools\n`);
    return;
  }
  if (argv.includes("--catalog")) {
    process.stdout.write(`${catalogText()}\n`);
    return;
  }
  if (!token) {
    process.stderr.write("graphicad-mcp: GC_TOKEN is not set. Create a personal access token (in the app: Account settings › Access tokens) and pass it in the MCP server's environment, with GC_URL.\n");
    process.exit(2);
  }
  const server = everyday ? createServer({ url, token }, everydayTools(buildTools(new Rest({ url, token }))), INSTRUCTIONS + EVERYDAY_INSTRUCTIONS) : createServer({ url, token });
  await server.connect(new StdioServerTransport());
  process.stderr.write(`graphicad-mcp: connected to ${url}\n`);
}
