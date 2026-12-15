// E2E (R7-C): weldments and design tables built only through MCP open in the app exactly as the agent left them.
//   1. Through MCP (e2e/lib/weld.mjs): a 2020 printer frame (12 members trimmed, 4 gussets, 4 end caps) with its
//      cut list; a welded SHS table (mitred apron, legs trimmed up to it, a coped stretcher, fillet welds, the cut
//      list on a drawing); a bracket with a five-row design table, checked row by row and round-tripped through CSV.
//   2. In the app: each document opens without changing anything; the feature tree has the agent's features with
//      no errors, the parts list has every member and plate, and the bracket shows each configuration's volume.
// @e2e-modes: server
// Usage: node e2e/weld-mcp.mjs [url] [outDir] [serverLog]
import { args, assert, finish, launch, onRegenerate, regenBodies, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import * as weld from "./lib/weld.mjs";

const { url } = args();
if (!(await shell.serverMode(url))) {
  console.log("weld-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
// The Component's own rebuilds (not previews), by configuration: total part volume.
const rebuilt = {};
const seenBodies = new Map();
await onRegenerate(page, (json, req) => {
  const body = JSON.parse(req.postData() ?? "{}");
  const bodies = regenBodies(json, seenBodies);
  if (body.preview || body.rollback) return;
  rebuilt[body.configuration ?? "Default"] = bodies.reduce((n, b) => n + (b.mass?.volume ?? 0), 0);
});


step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const check = (cond, name, detail) => assert(cond, name, detail);

step("2 MCP builds the printer frame, the welded table and the bracket's design table");
let t0 = Date.now();
result.printer = await weld.printerFrame(mcp, check);
result.printer.mcp = { calls: mcp.stats.calls, ms: Date.now() - t0 };
let c0 = mcp.stats.calls;
t0 = Date.now();
result.table = await weld.weldedTable(mcp, check);
result.table.mcp = { calls: mcp.stats.calls - c0, ms: Date.now() - t0 };
c0 = mcp.stats.calls;
t0 = Date.now();
result.bracket = await weld.bracket(mcp, check);
result.bracket.mcp = { calls: mcp.stats.calls - c0, ms: Date.now() - t0 };
delete result.printer.csv;
delete result.bracket.csv;

step("3 the app opens each as the agent left it");
async function openStudio(doc, expectParts) {
  const before = await head(url, session, doc);
  await shell.openDocument(page, url, doc);
  const rows = await ps.bodies(page, { atLeast: expectParts, timeout: 120000 });
  await ps.waitIdle(page, { timeout: 120000 });
  const status = await ps.status(page);
  const tree = await ps.treeFeatures(page);
  await page.waitForTimeout(2000);
  const after = await head(url, session, doc);
  assert(after.seq === before.seq, "opening the agent's document changes nothing", { before: before.seq, after: after.seq });
  return { parts: rows.length, status, tree };
}
const printer = await openStudio(result.printer.doc, 20);
assert(printer.parts === 20, "the printer frame's 12 members, 4 gussets and 4 caps are parts in the app", printer);
assert(!/error/i.test(printer.status), "no feature errors in the printer frame", printer.status);
for (const f of ["Uprights", "Rails", "Rails to uprights", "Bracket 1", "Caps"]) assert(printer.tree.some((t) => t.startsWith(f)), `tree has ${f}`, printer.tree);
await shot(page, "weld-mcp-printer");
result.printer.app = printer;

const table = await openStudio(result.table.doc, 10);
assert(!/error/i.test(table.status), "no feature errors in the welded table", table.status);
for (const f of ["Apron", "Legs", "Legs to apron", "Stretcher", "Cope stretcher", "Welds"]) assert(table.tree.some((t) => t.startsWith(f)), `tree has ${f}`, table.tree);
await shot(page, "weld-mcp-table");
result.table.app = table;

const bracket = await openStudio(result.bracket.doc, 1);
assert(!/error/i.test(bracket.status), "no feature errors in the bracket", bracket.status);
// Each configuration in the app: the shown-configuration picker, then the parts list's volume.
const want = { XS: 2400 * 3 - 100, S: 2400 * 4 - 150, M: 2400 * 5 - 200, L: 2400 * 6 - 300, XL: 2400 * 8 };
for (const name of Object.keys(want)) {
  const picker = page.getByRole("combobox", { name: /Active configuration/ }).first();
  await picker.click();
  await page.getByRole("option", { name: `Configuration: ${name}`, exact: true }).click();
  await waitUntil(async () => rebuilt[name] != null, { timeout: 60000, message: `${name} rebuilt in the app` });
  await ps.waitIdle(page, { timeout: 60000 });
  assert(Math.abs(rebuilt[name] - want[name]) < 1e-6, `the app rebuilds ${name} with the volume the agent checked`, { app: rebuilt[name], want: want[name] });
}
result.bracket.app = { ...bracket, volumes: Object.fromEntries(Object.keys(want).map((k) => [k, rebuilt[k]])) };
await shot(page, "weld-mcp-bracket");
await mcp.close();
await finish(browser, result);
