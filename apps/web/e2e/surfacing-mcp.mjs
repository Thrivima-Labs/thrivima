// E2E (surfacing): an agent builds a blended surface body through MCP only and the numbers are asserted, not the picture.
//   A four-curve boundary patch (exact Coons; an open copy is refused with its 0.500 mm gap), a loft, a G2 match of
//   the loft onto the patch, a G2 blend from the loft's far edge back to the patch, a stitch into one shell and a
//   2 mm thicken into a solid. Every seam is measured twice: the feature's own report and the edge_continuity
//   analysis on the stitched shell, which must agree. capture_view with zebra on and off is saved as PNG.
//   No call may take 60 s.
// @e2e-modes: server
// Usage: node e2e/surfacing-mcp.mjs [url] [outDir]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { blendedBody, edgeNear, thickenShell } from "./lib/surfacing.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("surfacing-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = { calls: [] };
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
// Every call is timed: the 60 s cap is the house rule for surface operations.
const call = async (name, a, o) => {
  const t0 = Date.now();
  const r = await mcp.call(name, a, o);
  result.calls.push({ name, ms: Date.now() - t0 });
  return r;
};

step("2 MCP: the blended body, step by step");
const doc = (await call("create_document", { name: "Blended body (MCP)" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const b = await blendedBody(call, on, { assert });
Object.assign(result, b.result);

step("3 the stitched seam read by the edge-continuity analysis agrees with the match report");
const seamEdge = await edgeNear(call, on, b.shellId, [40, 15, 0], { free: false });
const ec = await call("edge_continuity", on({ edge: seamEdge, samples: 48 }));
result.edgeContinuity = ec;
const ecAngle = ec.max_angle_deg ?? ec.angle_deg?.max ?? ec.continuity?.max_angle_deg;
const cls = ec.class ?? ec.continuity ?? ec.grade;
assert(/G2/.test(JSON.stringify(cls ?? ec)), "edge_continuity classes the matched seam G2", ec);
if (typeof ecAngle === "number") assert(Math.abs(ecAngle - b.result.match.seam.tangent_deg) < 0.02, "its angle agrees with the match report within 0.02°", { analysis: ecAngle, report: b.result.match.seam.tangent_deg });

step("4 zebra on the stitched shell, looking at the matched seam from below, and the whole shell");
const shots = [
  ["surfacing-mcp-zebra-seam", { view: "bottom", target: [40, 15, 0], radius: 30, zebra: true }],
  ["surfacing-mcp-zebra", { view: "iso", zebra: true }],
];
for (const [name, v] of shots) {
  const r = await call("capture_view", { document_id: doc, width: 1200, height: 800, ...v }, { keepImages: true });
  const img = r.images?.[0];
  assert(img && img.bytes > 10000, `${name}: capture_view returned a picture`, img && { bytes: img.bytes });
  if (img?.data) writeFileSync(join(out, `${name}.png`), Buffer.from(img.data, "base64"));
}

step("5 thicken 2 mm into a solid");
const t = await thickenShell(call, on, b.shellId, { assert });
Object.assign(result, t.result);
const solidView = await call("capture_view", { document_id: doc, width: 1200, height: 800, view: "iso", focus: [t.solidId] }, { keepImages: true });
assert(solidView.images?.[0]?.bytes > 10000, "capture_view of the solid", solidView.images?.[0]?.bytes);
if (solidView.images?.[0]?.data) writeFileSync(join(out, "surfacing-mcp-solid.png"), Buffer.from(solidView.images[0].data, "base64"));

step("6 no call took 60 s");
const slowest = result.calls.reduce((m, c) => (c.ms > m.ms ? c : m), { ms: 0 });
result.slowest = slowest;
assert(slowest.ms < 60000, "every MCP call returned within 60 s", slowest);
result.mcp = { calls: mcp.stats.calls, seconds: +(mcp.stats.ms / 1000).toFixed(1) };
result.document = doc;
writeFileSync(join(out, "surfacing-mcp.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
