// E2E (R7-D): direct editing and feature recognition through MCP only, then the same document in the app.
//   1. Through MCP: import the SO-101 STS3215 servo and recognise its holes; import the printed Rotation_Pitch
//      bracket, widen every M3 clearance hole (Ø3.2) to Ø3.4 and offset its largest mounting face by 0.5 mm;
//      import the printed wrist motor holder and delete its cosmetic fillets under 1 mm; dome a Ø40 disc by 10.
//      Every result is checked against hand-calculated volumes.
//   2. In the app: each Component opens with the agent's features in the tree, none failing, and the rebuild the
//      app gets has the volumes the agent saw. The Recognised features panel lists the holes the agent resized.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/direct-mcp.mjs [url] [outDir]
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("direct-mcp: skipped in local mode (the MCP server and the exact kernel need a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
// The SO-101 reference STEP files: testdata/step/so101, under the SO-ARM100 project's licence (LICENSE-SO-ARM100).
const STEP_DIR = process.env.SO101_STEP_DIR ?? fileURLToPath(new URL("../../../testdata/step/so101", import.meta.url));
if (!existsSync(join(STEP_DIR, "STS3215_03a.step"))) {
  console.log(`direct-mcp: skipped (no SO-101 STEP files in ${STEP_DIR}; set SO101_STEP_DIR)`);
  process.exit(0);
}
const result = { timings: {} };
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const t0 = Date.now();
const doc = (await mcp.call("create_document", { name: "Direct edit (MCP)" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const volume = async (tab) => (await mcp.call("list_bodies", on({ tab }))).parts.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);
const statuses = async (tab) => (await mcp.call("list_features", on({ tab }))).features;
const near = (a, b, tol) => Math.abs(a - b) <= tol;

step("2 STS3215: holes recognised on an import");
const servo = await mcp.call("import_file", on({ path: join(STEP_DIR, "STS3215_03a.step"), mode: "part" }));
const servoTab = servo.part_studios[0];
const servoRec = await mcp.call("recognize_features", on({ tab: servoTab, kind: "hole" }));
result.servo = servoRec.summary;
assert(servoRec.features.length >= 8, "STS3215: recognize_features finds its holes", servoRec.summary);
assert(servoRec.features.every((h) => h.params.diameter > 0 && h.params.depth > 0), "every hole has a diameter and a depth", servoRec.features.slice(0, 3));

step("3 Rotation_Pitch bracket: widen the M3 clearance holes, offset a mounting face");
const bracket = await mcp.call("import_file", on({ path: join(STEP_DIR, "Rotation_Pitch_SO101.step"), mode: "part" }));
const brTab = bracket.part_studios[0];
const m3 = await mcp.call("recognize_features", on({ tab: brTab, kind: "hole", min_diameter: 3.15, max_diameter: 3.25 }));
assert(m3.features.length >= 4 && m3.features.every((h) => /M3 clearance/.test(h.fits ?? "")), "the bracket's Ø3.2 holes are M3 clearance holes", m3.features.map((h) => [h.params.diameter, h.fits]));
const v0 = await volume(brTab);
const widen = await mcp.call("set_hole_diameter", on({ tab: brTab, min_diameter: 3.15, max_diameter: 3.25, to: 3.4 }));
const v1 = await volume(brTab);
// Each bore grows from r 1.6 to 1.7 over its depth (open bores count the part that is there).
// The ring between r 1.6 and 1.7 over each bore's depth: a Ø3.4 hole is void out to r 1.7 all round, open side included.
const expectRemoved = m3.features.reduce((s, h) => s + Math.PI * (1.7 ** 2 - 1.6 ** 2) * h.params.depth, 0);
result.widen = { holes: m3.features.length, v0, v1, removed: v0 - v1, expected: expectRemoved, chosen: widen.chosen };
// Bores broken open by a slot lose less: between the ring over the closed part and the full ring.
const openRemoved = m3.features.reduce((s, h) => s + Math.PI * (1.7 ** 2 - 1.6 ** 2) * h.params.depth * (1 - (h.params.open_deg ?? 0) / 360), 0);
result.widen.expected_open = openRemoved;
assert(v0 - v1 > openRemoved - 0.01 && v0 - v1 < expectRemoved + 0.01, "widening removes the ring between Ø3.2 and Ø3.4 over each bore (π(1.7² − 1.6²)·depth, less where a bore is open)", result.widen);
const after = await mcp.call("recognize_features", on({ tab: brTab, kind: "hole", min_diameter: 3.35, max_diameter: 3.45 }));
assert(after.features.length === m3.features.length, "the same holes are now recognised as Ø3.4", after.summary);
const mount = (await mcp.call("find_faces", on({ tab: brTab, kind: "planar", sort: "area", limit: 1 }))).faces[0];
const off = await mcp.call("add_offset_face", on({ tab: brTab, faces: [mount.ref], distance: 0.5, name: "Mounting face +0.5" }));
const v2 = await volume(brTab);
result.offset = { face: mount.ref, area: mount.area_mm2, added: v2 - v1, status: off.feature?.status, message: off.feature?.message };
// Neighbours extend square to the face on a printed bracket: about area × 0.5 (fillets round the edge add a little).
assert(["ok", "warning"].includes(off.feature?.status) && v2 > v1 && near(v2 - v1, mount.area_mm2 * 0.5, mount.area_mm2 * 0.5 * 0.1), "offsetting the mounting face by 0.5 mm adds about area × 0.5", result.offset);

step("4 wrist motor holder: delete the cosmetic fillets under 1 mm");
const holder = await mcp.call("import_file", on({ path: join(STEP_DIR, "Motor_holder_SO101_Wrist.step"), mode: "part" }));
const hoTab = holder.part_studios[0];
const small = await mcp.call("find_faces", on({ tab: hoTab, kind: "fillet", max_radius: 0.99, limit: 200 }));
assert(small.faces.length > 0, "find_faces kind fillet max_radius finds the small fillets", small.faces.length);
const hv0 = await volume(hoTab);
const rm = await mcp.call("remove_features", on({ tab: hoTab, kind: "fillet", max_radius: 0.99, partial: true }));
const hv1 = await volume(hoTab);
const left = await mcp.call("find_faces", on({ tab: hoTab, kind: "fillet", max_radius: 0.99, limit: 200 }), { allowFail: true });
result.fillets = { found: small.faces.length, removed_groups: rm.removed?.length, left: left.faces?.length ?? null, dv: hv1 - hv0, warnings: rm.features };
assert((left.faces?.length ?? 0) < small.faces.length, "Delete face (heal) removes the small fillets that can heal", result.fillets);
const kept = rm.features?.[0]?.message ?? "";
assert(!left.faces?.length || left.faces.every((f) => kept.includes(f.ref)), "the fillets that cannot heal are named in the feature's warning", { kept, left: left.faces?.map((f) => f.ref) });
// Rounds give material back when they heal and fillets in inside corners take it away: either way only a sliver.
assert(Math.abs(hv1 - hv0) < 5, "healing sub-millimetre fillets changes the volume by a sliver", result.fillets);

step("5 a showcase plate: dome and move face, exact");
const disc = await mcp.call("create_tab", on({ type: "part_studio", name: "Dome" }));
const dTab = disc.tab.id;
const sk = await mcp.call("create_sketch", on({ tab: dTab, plane: "plane:top", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 40, fixed: true }] }));
await mcp.call("add_extrude", on({ tab: dTab, profiles: [sk.regions[0].ref], depth: 5, name: "Disc" }));
const top = (await mcp.call("find_faces", on({ tab: dTab, facing: "+Z", type: "plane", limit: 1 }))).faces[0].ref;
await mcp.call("add_dome", on({ tab: dTab, face: [top], height: 10, name: "Dome 10" }));
const dv = await volume(dTab);
const expectDome = Math.PI * 400 * 5 + (Math.PI * 10 * (3 * 400 + 100)) / 6;
result.dome = { volume: dv, expected: expectDome };
assert(near(dv, expectDome, 0.01), "dome height 10 on Ø40: disc + πh(3a² + h²)/6", result.dome);
const side = (await mcp.call("find_faces", on({ tab: dTab, type: "cylinder", limit: 1 }))).faces[0].ref;
await mcp.call("add_offset_face", on({ tab: dTab, faces: [side], distance: 1, name: "Rim +1" }), { allowFail: true });
const pp = await mcp.call("press_pull", on({ tab: dTab, faces: [(await mcp.call("find_faces", on({ tab: dTab, facing: "-Z", type: "plane", limit: 1 }))).faces[0].ref], distance: 2 }));
result.pressPull = { chosen: pp.chosen };
assert(pp.chosen === "offset_face", "press_pull on a flat face chooses Offset face", pp);
result.timings.mcp_s = Math.round((Date.now() - t0) / 100) / 10;
result.mcp_calls = mcp.stats.calls;

step("6 the app opens it as the agent left it");
const agentStatus = {};
for (const [name, tab] of [["bracket", brTab], ["holder", hoTab], ["dome", dTab]]) agentStatus[name] = await statuses(tab);
await shell.openDocument(page, url, doc);
const tabsShown = await shell.elementTabs(page);
result.tabs = tabsShown;
for (const [name, tab, expectFeature] of [["bracket", brTab, "Holes Ø3.2 → Ø3.4"], ["holder", hoTab, "Delete"], ["dome", dTab, "Dome 10"]]) {
  const studio = (await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs[tab];
  await shell.openElementTab(page, studio.name);
  await page.locator(".ps-tree").waitFor({ timeout: 30000 });
  await waitUntil(async () => (await page.locator(".ps-feat").count()) >= agentStatus[name].length, { timeout: 60000, message: `${name}: the feature tree` });
  const rows = await page.locator(".ps-feat").evaluateAll((els) => els.map((e) => ({ name: e.querySelector(".ps-feat-name")?.textContent?.trim(), error: e.classList.contains("has-error") })));
  assert(rows.some((r) => r.name?.startsWith(expectFeature)), `${name}: the tree shows the agent's ${expectFeature}`, rows);
  assert(rows.every((r) => !r.error), `${name}: no feature fails in the app`, rows);
  const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: tab });
  const appVolume = (regen.bodies ?? []).reduce((s, b) => s + (b.mass?.volume ?? 0), 0);
  const agentVolume = await volume(tab);
  assert(near(appVolume, agentVolume, 0.01 + agentVolume * 1e-6), `${name}: the app rebuilds the agent's volume`, { appVolume, agentVolume });
  await shot(page, `direct-mcp-${name}`);
}
step("7 Recognised features panel lists the resized holes");
const brName = (await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs[brTab].name;
await shell.openElementTab(page, brName);
await page.locator(".ps-tree").waitFor({ timeout: 30000 });
await shell.palette(page, "Recognised features");
const panel = page.locator(".ps-r7-recognized");
await panel.waitFor({ timeout: 15000 });
await waitUntil(async () => (await panel.locator(".ps-r7-row-label").count()) > 0, { timeout: 60000, message: "the recognised features after the rebuild" });
const labels = await panel.locator(".ps-r7-row-label").allTextContents();
result.panel = labels;
assert(labels.some((l) => /Hole Ø3\.4/.test(l)), "the panel lists the Ø3.4 holes", labels);
await shot(page, "direct-mcp-recognized");

writeFileSync(join(out, "direct-mcp.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
