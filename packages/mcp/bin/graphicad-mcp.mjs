#!/usr/bin/env node
// GraphiCAD MCP server. Runs the TypeScript sources directly (Node >= 22.18
// strips types); the hook lets their extensionless relative imports resolve.
//   GC_URL=http://127.0.0.1:8080 GC_TOKEN=gcp_… node bin/graphicad-mcp.mjs
//   node bin/graphicad-mcp.mjs --list-tools
import { register } from "node:module";

register("../src/resolve-hook.mjs", import.meta.url);
const { main } = await import("../src/main.ts");
await main(process.argv.slice(2));
