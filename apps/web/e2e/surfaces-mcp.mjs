// E2E (R7-A): an AI agent models a computer-mouse shell with surfaces only through MCP, and the app opens it as built.
//   1. Through MCP: side walls as a boundary surface between two rounded outlines; a top through three splines;
//      a mutual trim keeping a wall point and a top point; surface_info's open loop filled flat; a knit into a
//      solid; a 2 mm shell open underneath and a 3 mm round along the top seam. Each step reads the tool's
//      report (pieces, loops, closed/solid) the way an agent would, and a too-large offset comes back with the
//      largest distance that works.
//   2. In the app: the same feature tree, every feature OK, one solid part with the agent's volume, the surface
//      tools in the Surface menu, and the Trim dialog listing the pieces the agent kept.
// @e2e-modes: server
// Usage: node e2e/surfaces-mcp.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { mouseSketches } from "./lib/mouse.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("surfaces-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const t0 = Date.now();

step("2 MCP: sketches, then walls between the two outlines");
const doc = (await mcp.call("create_document", { name: "Agent mouse" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const catalog = await mcp.call("get_feature_catalog", { kind: "trim" });
assert(catalog.parameters.keep.enum.includes("points") && catalog.parameters.points.type === "array", "the catalogue describes trim's keep options and pick points", catalog.parameters.keep);
const { low, high, walls: wallCurves, top: sections } = await mouseSketches(mcp, on);
assert(low.curves?.length === 8 && high.curves?.length === 8, "create_sketch lists the outline's curves (4 lines, 4 arcs)", low.curves);
const walls = await mcp.call("add_boundary_surface", on({ name: "Walls", direction1: wallCurves }));
// Only the first sketch's curves: one section is not enough, and the error says what is needed.
const one = await mcp.call("add_boundary_surface", on({ direction1: low.curves.map((c) => c.ref) }), { allowFail: true });
assert(one.ok === false && /two or more sections/.test(one.error), "one section is refused with what to add", one.error);
assert(walls.feature.status === "ok" && walls.feature.report?.mode === "loft" && walls.feature.report?.sections === 2, "the walls are one surface between two sections", walls.feature);
const wallsId = walls.feature.id;

step("3 MCP: a top through the three splines");
const top = await mcp.call("add_boundary_surface", on({ name: "Top", direction1: sections }));
assert(top.feature.status === "ok", "the top is built", top.feature);
const topId = top.feature.id;
let info = await mcp.call("surface_info", on());
assert(info.surfaces.length === 2 && info.surfaces.every((s) => !s.closed), "surface_info lists the two open surfaces", info.surfaces.map((s) => [s.name, s.closed, s.free_edges]));

step("4 MCP: trim them against each other, keeping a low wall point and the top's middle");
const trim = await mcp.call("add_trim", on({ name: "Trim", surfaces: [`body:${wallsId}`, `body:${topId}`], tool_type: "mutual", keep: "points", points: [[0, -32, 1], [0, 0, 45]] }));
result.mcpTrimReport = trim.feature.report;
const pieces = trim.feature.report?.pieces ?? [];
assert(pieces.length === 4 && pieces.filter((p) => p.kept).length === 2, "the report lists four pieces, two kept", pieces);
result.trimPieces = pieces.map((p) => ({ surface: p.surface, area: p.area_mm2, kept: p.kept }));
info = await mcp.call("surface_info", on());
const shellSurf = info.surfaces[0];
assert(info.surfaces.length === 1 && shellSurf.open_loops.length === 1 && shellSurf.open_loops[0].closed, "after the trim one surface is left, open in one closed loop (the bottom)", shellSurf);
const free = await mcp.call("find_edges", on({ body: shellSurf.id, free: true }));
assert(free.edges.length === shellSurf.open_loops[0].edges.length && free.edges.every((e) => Math.abs(e.start_mm[2]) < 1e-3), "find_edges free: true gives the same open edges, all on the floor", free.edges.length);

step("5 MCP: fill the bottom, knit into a solid");
const fill = await mcp.call("add_fill", on({ name: "Base", edges: shellSurf.open_loops[0].edges, continuity: "contact" }));
assert(fill.feature.report?.deviation_mm === 0, "a flat loop in contact fills with an exact plane", fill.feature.report);
const badKnit = await mcp.call("add_knit", on({ surfaces: [`body:${shellSurf.id}`], solid: true }), { allowFail: true });
assert(badKnit.ok === true ? /still open/.test(badKnit.feature?.message ?? "") : /open/.test(badKnit.error ?? ""), "knitting without the base says the knit is open", badKnit.feature ?? badKnit.error);
if (badKnit.ok) await mcp.call("delete_feature", on({ features: [badKnit.feature.id], confirmed: true }));
const knit = await mcp.call("add_knit", on({ name: "Knit", surfaces: [`body:${shellSurf.id}`, `body:${fill.feature.id}`], solid: true }));
assert(knit.feature.report?.closed === true && knit.feature.report?.solid === true, "the knit closes and makes a solid", knit.feature.report);
let parts = (await mcp.call("list_bodies", on())).parts;
assert(parts.length === 1 && parts[0].kind === "solid" && parts[0].volume_mm3 > 100000, "one solid part", parts);
result.solidVolume = parts[0].volume_mm3;

step("6 MCP: an offset past the curvature is refused with the fix");
const tooFar = await mcp.call("add_offset_surface", on({ surfaces: [`face:${topId}.surf.0`], distance: -400 }), { allowFail: true });
assert(tooFar.ok === false && /(radius|self-intersect|smaller)/.test(tooFar.error), "a 400 mm offset of the top is refused and says why", tooFar.error);

step("7 MCP: round the top seam, shell 2 mm open underneath");
// Round first: a shell keeps a constant wall only where the skin is smooth (a sharp seam is refused).
const fil = await mcp.call("add_fillet", on({ name: "Seam round", edges: [`face:${topId}.surf.0`], radius: 3 }));
assert(fil.feature.status === "ok", "the seam round rebuilds", fil.feature);
const sh = await mcp.call("add_shell", on({ name: "Shell", faces: [`face:${fill.feature.id}.patch`], thickness: 2 }));
assert(sh.feature.status === "ok", "the shell rebuilds", sh.feature);
parts = (await mcp.call("list_bodies", on())).parts;
result.mcp = { calls: mcp.stats.calls, seconds: +((Date.now() - t0) / 1000).toFixed(1), volume_mm3: parts[0].volume_mm3 };
assert(parts.length === 1 && parts[0].volume_mm3 > 20000 && parts[0].volume_mm3 < result.solidVolume * 0.4, "one hollow part", parts);
const tree = (await mcp.call("list_features", on())).features;
result.tree = tree.map((f) => `${f.name}:${f.status}`);
assert(tree.every((f) => f.status === "ok"), "every feature rebuilds", result.tree);

step("8 the app opens the agent's mouse as built");
await shell.openDocument(page, url, doc);
await shell.waitLive(page).catch(() => {});
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
const names = await ps.treeFeatures(page);
for (const f of tree) assert(names.includes(f.name), `the tree shows ${f.name}`, names);
assert(/Up to date|No errors|ok/i.test(await ps.status(page)) || !/error/i.test(await ps.status(page)), "the status bar has no errors", await ps.status(page));
const studio = Object.values((await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio");
const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: studio.id });
const appVolume = regen.bodies[0]?.mass?.volume;
assert(regen.bodies.length === 1 && Math.abs(appVolume - result.mcp.volume_mm3) < 1e-3 * result.mcp.volume_mm3, "the app's rebuild has the agent's volume", { app: appVolume, mcp: result.mcp.volume_mm3 });
await page.locator(".ps-viewport, canvas").first().waitFor();
await shot(page, "surf-mcp-mouse");

step("9 the Trim dialog lists the pieces the agent kept");
await ps.editFeature(page, "Trim");
const rows = page.locator(".ps-r7s-list li");
await waitUntil(async () => (await rows.count()) === 4, { timeout: 30000, message: "the four trim pieces in the dialog" });
const checked = await page.locator(".ps-r7s-list [role=checkbox][aria-checked=true], .ps-r7s-list input[type=checkbox]:checked").count();
assert(checked === 2, "two pieces are ticked, as the agent kept them", checked);
await shot(page, "surf-mcp-trim-dialog");
await ps.dialogCancel(page);

writeFileSync(join(out, "surfaces-mcp.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
