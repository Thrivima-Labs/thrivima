#!/usr/bin/env node
// Example 1: CAD as code through the local GraphiCAD MCP server. No language model: a plain script drives the
// same tools an agent would, over stdio, with the official MCP SDK client, and checks the results by hand.
//
// It builds two parts in a new document and reads their volumes back:
//   1. a Ø40 × 5 mm disc with a 10 mm dome on top (R7 direct editing), checked against πr²t + πh(3r² + h²)/6;
//   2. a 120 × 80 mm sheet-metal lid, 1.5 mm thick, with 15 mm edge flanges (R7 sheet metal), checked by its flat size.
//
// Needs: Node 20.10+, `npm install @modelcontextprotocol/sdk @graphicad/mcp` (or run it from this folder after
// `npm install`), and a GraphiCAD server with a personal access token. No API key.
//
//   GC_URL=https://cad.example.com GC_TOKEN=gcp_… node local-build.mjs
//   node local-build.mjs --dry-run      # starts the MCP server and checks the tools this script uses; no server needed
//
// GRAPHICAD_MCP_COMMAND overrides how the server starts (default: `npx graphicad-mcp`), e.g.
// "node /path/to/graphicad/packages/mcp/bin/graphicad-mcp.mjs" in a checkout of the repository.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dryRun = process.argv.includes("--dry-run");
const url = process.env.GC_URL ?? "http://127.0.0.1:8080";
const token = process.env.GC_TOKEN ?? (dryRun ? "gcp_dry_run" : "");
if (!token) {
  console.error("Set GC_TOKEN to a personal access token (in the app: Account settings › Personal access tokens) and GC_URL to your server.");
  process.exit(2);
}

const [command, ...args] = (process.env.GRAPHICAD_MCP_COMMAND ?? "npx graphicad-mcp").split(/\s+/).filter(Boolean);
const transport = new StdioClientTransport({ command, args, env: { ...process.env, GC_URL: url, GC_TOKEN: token }, stderr: "inherit" });
const client = new Client({ name: "graphicad-example-local", version: "1.0.0" });
await client.connect(transport);

/** Calls a tool and returns its JSON result; a failed call stops the script with the server's explanation. */
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const data = JSON.parse(text);
  if (r.isError || data.ok === false) throw new Error(`${name} failed: ${data.error ?? text}`);
  return data;
}

const USED = ["create_document", "create_tab", "create_sketch", "add_extrude", "find_faces", "add_dome", "add_sheet_metal", "add_flange", "sheet_metal_info", "list_bodies"];
const { tools } = await client.listTools();
const missing = USED.filter((n) => !tools.some((t) => t.name === n));
if (missing.length) throw new Error(`This MCP server has no ${missing.join(", ")}: update @graphicad/mcp.`);

if (dryRun) {
  console.log(JSON.stringify({ dry_run: true, tools: tools.length, uses: USED }, null, 1));
  await client.close();
  process.exit(0);
}

const t0 = Date.now();
const doc = (await call("create_document", { name: `MCP example ${new Date().toISOString().slice(0, 16)}` })).document.id;
const on = (tab, a) => ({ document_id: doc, tab, ...a });
const volume = async (tab) => (await call("list_bodies", on(tab, {}))).parts.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);

// 1. Disc with a dome. find_faces names the face to dome; nothing is clicked or guessed.
const dome = (await call("create_tab", { document_id: doc, type: "part_studio", name: "Domed disc" })).tab.id;
const disc = await call("create_sketch", on(dome, { plane: "plane:top", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 40, fixed: true }] }));
await call("add_extrude", on(dome, { profiles: [disc.regions[0].ref], depth: 5, name: "Disc" }));
const top = (await call("find_faces", on(dome, { facing: "+Z", type: "plane", limit: 1 }))).faces[0].ref;
await call("add_dome", on(dome, { face: [top], height: 10, name: "Dome" }));
const domeVolume = await volume(dome);
const domeExpected = Math.PI * 20 ** 2 * 5 + (Math.PI * 10 * (3 * 20 ** 2 + 10 ** 2)) / 6;

// 2. Sheet-metal lid: a base flange from a rectangle, then flanges on its outer edges.
const lid = (await call("create_tab", { document_id: doc, type: "part_studio", name: "Lid" })).tab.id;
const rect = await call("create_sketch", on(lid, { plane: "plane:top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 120, height: 80, fixed: true }] }));
const base = await call("add_sheet_metal", on(lid, { profiles: [rect.regions[0].ref], thickness: 1.5, bend_radius: 1.5, name: "Lid base" }));
await call("add_flange", on(lid, { edges: [`face:${base.feature.id}.end`], length: 15, name: "Flanges" }));
const sheet = (await call("sheet_metal_info", on(lid, {}))).parts[0];
const lidVolume = await volume(lid);

const result = {
  document: doc,
  seconds: +((Date.now() - t0) / 1000).toFixed(1),
  dome: { volume_mm3: +domeVolume.toFixed(3), expected_mm3: +domeExpected.toFixed(3), error_pct: +((100 * Math.abs(domeVolume - domeExpected)) / domeExpected).toFixed(4) },
  lid: { volume_mm3: +lidVolume.toFixed(3), bends: sheet.bends.length, flat_mm: sheet.flat.size_mm.map((v) => +v.toFixed(3)), thickness_mm: sheet.rules.thickness_mm },
};
console.log(JSON.stringify(result, null, 1));
await client.close();
if (result.dome.error_pct > 1 || result.lid.bends !== 4) {
  console.error("Unexpected geometry: see the numbers above.");
  process.exit(1);
}
