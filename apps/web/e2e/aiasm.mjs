// E2E (R6-E): what an AI agent builds through MCP opens in the app exactly as the agent left it.
//   1. Through MCP: a three-link arm modelled in place (sketches with point alignment and zero distances, a length
//      variable), two as-built revolute joints with limits, smart fasteners in the base, "Group into links",
//      joints set exactly with the others held, named poses, BOM and URDF.
//   2. In the app: the assembly opens without rewriting anything (no new ops, poses identical), the Joints panel
//      shows the agent's values, the BOM tab lists the agent's rows, Export URDF finds the agent's links and joints.
//   3. Through MCP only: the arm is made longer; the connectors follow, the solve moves the tip, nothing overlaps,
//      and the app again opens it unchanged.
// @e2e-modes: server
// Usage: node e2e/aiasm.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  // The MCP server works on server documents; local mode has no server to give it a token.
  console.log("aiasm: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds the arm");
const doc = (await mcp.call("create_document", { name: "Agent arm" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
await mcp.call("set_document_variable", on({ name: "arm_len", value: "60 mm" }));
const base = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: base, name: "Base" }));
const arm = (await mcp.call("create_tab", on({ type: "part_studio", name: "Arm" }))).tab.id;
const tip = (await mcp.call("create_tab", on({ type: "part_studio", name: "Tip" }))).tab.id;
// Base: an 80 × 50 × 10 plate, the J1 bore at x = 20 and four M3 clearance holes.
const corner = [[-30, -18], [-30, 18], [0, -18], [0, 18]];
let sk = await mcp.call("create_sketch", on({ tab: base, plane: "plane:top", entities: [
  { type: "rectangle", id: "plate", center: [0, 0], width: 80, height: 50, fixed: true },
  { type: "circle", id: "bore", center: [20, 0], diameter: 6, fixed: true },
  ...corner.map((c, i) => ({ type: "circle", id: `m${i}`, center: c, diameter: 3.4, fixed: true })),
] }));
await mcp.call("add_extrude", on({ tab: base, profiles: [sk.regions[0].ref], depth: 10, name: "Plate" }));
await mcp.call("set_part", on({ tab: base, part: (await mcp.call("list_bodies", on({ tab: base }))).parts[0].id, name: "Base", material: "PLA" }));
/** A link on a plane at height z: a bar with a bore at x = 20 (fixed) and, arm_len further along +X, another. */
async function link(tab, z, name, { near, far }) {
  const plane = (await mcp.call("add_plane", on({ tab, method: "offset", reference: ["plane:top"], offset: z, name: `z = ${z}` }))).feature.id;
  const ents = [{ type: "point", id: "e", at: [20, 0], fixed: true, construction: true }];
  const cons = [];
  if (near) ents.push({ type: "circle", id: "near", center: [20, 0], diameter: 6, fixed: true });
  if (far) {
    ents.push({ type: "circle", id: "far", center: [80, 0], diameter: 6 });
    // The far bore follows arm_len: level with the J1 axis (a point alignment) at arm_len along X.
    cons.push({ type: "horizontal", a: "far.center", b: "e" }, { type: "horizontal_distance", a: "e", b: "far.center", value: "arm_len" });
  }
  if (near && far) {
    // The bar grows with the arm: its width is an expression with a bare number in it (read in mm).
    ents.push({ type: "rectangle", id: "bar", corner: [10, -10], width: "arm_len + 20", height: 20 });
    cons.push({ type: "fix", point: "bar.bottom_left", at: [10, -10] });
  } else {
    ents.push({ type: "rectangle", id: "bar", center: [80, 0], width: 40, height: 20 });
    cons.push({ type: "coincident", a: "bar.center", b: "far.center" });
  }
  const s = await mcp.call("create_sketch", on({ tab, plane: `feature:${plane}`, entities: ents, constraints: cons }));
  assert(s.solve?.status === "fully_defined", `${name} sketch fully defined (point alignment, "arm_len + 20")`, s.solve);
  await mcp.call("add_extrude", on({ tab, profiles: [s.regions[0].ref], depth: 10, name: "Bar" }));
  await mcp.call("set_part", on({ tab, part: (await mcp.call("list_bodies", on({ tab }))).parts[0].id, name, material: "PLA" }));
}
await link(arm, 10, "Arm", { near: true, far: true });
await link(tip, 20, "Tip", { far: true });
const bore = async (tab, x) => (await mcp.call("find_faces", on({ tab, type: "cylinder", radius: 3, limit: 20 }))).faces.find((f) => Math.abs(f.center_mm[0] - x) < 0.5).ref;
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Arm assembly" }))).tab.id;
for (const ps of ["Base", "Arm", "Tip"]) {
  const r = await mcp.call("insert_instance", on({ tab: asm, part_studio: ps, name: ps }));
  assert(r.instance.position_mm.every((v) => v === 0), `${ps} inserted where it is modelled (R5F-05)`, r.instance.position_mm);
}
const j1 = await mcp.call("add_mate", on({ tab: asm, kind: "revolute", name: "J1", as_built: true, a: { instance: "Base", ref: await bore(base, 20) }, b: { instance: "Arm", ref: await bore(arm, 20) }, limits: { min: -120, max: 120 } }));
const j2 = await mcp.call("add_mate", on({ tab: asm, kind: "revolute", name: "J2", as_built: true, a: { instance: "Arm", ref: await bore(arm, 80) }, b: { instance: "Tip", ref: await bore(tip, 80) }, limits: { min: -150, max: 150 } }));
assert(!j1.moved && !j2.moved, "as-built joints move nothing", { j1: j1.moved, j2: j2.moved });
const sug = await mcp.call("suggest_fasteners", on({ tab: asm, instances: ["Base"] }));
// The M3 holes; the Ø6 joint bore would take an M5 through the arm and weld the joint shut.
const holes = sug.holes.filter((h) => /M3×/.test(h.screw ?? "")).map((h) => h.hole);
assert(holes.length === 4, "smart fasteners find the base's four M3 holes", sug.holes);
const fast = await mcp.call("insert_fasteners", on({ tab: asm, holes }));
result.fasteners = { screws: fast.screws, nuts: fast.nuts, summary: fast.summary };
const links = await mcp.call("group_into_links", on({ tab: asm, apply: true }));
result.links = { links: links.links.map((l) => `${l.name}: ${l.parts}`), loose: links.loose };
// A joint keeps Base, Arm and Tip apart; the screws and nuts join the base (the arm and tip are links of their own).
assert(links.links.length === 1 && links.links[0].parts === 9 && links.links[0].hardware === 8, "Group into links: the base takes its 8 screws and nuts", links);
assert(JSON.stringify(links.loose) === JSON.stringify(["Arm", "Tip"]), "the joints keep the arm and the tip apart", links.loose);
const set = await mcp.call("set_joints", on({ tab: asm, joints: { J1: 100, J2: -135 } }));
assert(set.worst_error < 1e-6, "set_joints lands exactly, a 135° move in one call", set);
await mcp.call("save_pose", on({ tab: asm, name: "Reach" }));
await mcp.call("drive_mate", on({ tab: asm, mate: "J1", value: 30 }));
const poses = await mcp.call("list_poses", on({ tab: asm }));
const mcpJoints = Object.fromEntries(poses.joints.map((j) => [j.name, j.value]));
assert(mcpJoints.J1 === 30 && mcpJoints.J2 === -135, "drive_mate holds the other joint exactly", mcpJoints);
await mcp.call("create_bom", on({ assembly: asm, name: "BOM" }));
const bom = await mcp.call("get_bom", on({ tab: "BOM" }));
const urdf = await mcp.call("export_urdf", on({ tab: asm, path: join(out, "arm-urdf.zip") }));
result.mcp = { joints: mcpJoints, bom: bom.rows.map((r) => `${r.qty} × ${r.name} [${r.type}${r.purchased ? ", purchased" : ""}]`), urdf: urdf.summary };
assert(urdf.links.length === 3 && urdf.joints.filter((j) => j.type === "revolute").length === 2, "export_urdf: 3 links, 2 revolute joints, hardware merged", urdf);

step("3 the app opens it as the agent left it");
const before = await head(url, session, doc);
const asmOf = (h) => Object.values(h.doc.tabs).find((t) => t.name === "Arm assembly").kind.collections;
await shell.openDocument(page, url, doc);
await shell.openElementTab(page, "Arm assembly");
await page.locator(".dt-asm-canvas[data-placed='all']").waitFor({ timeout: 60000 });
await page.getByRole("tab", { name: /^Joints/ }).click();
const shown = async () => Object.fromEntries(await page.locator(".dt-joint[data-joint]").evaluateAll((els) => els.map((e) => [e.querySelector(".dt-joint-name")?.textContent?.trim(), Number(e.dataset.value)])));
await waitUntil(async () => Object.keys(await shown()).length === 2, { timeout: 20000, message: "the Joints panel" });
// Give the app time to write back anything it disagrees with (connectors it re-resolves, poses its solve moves).
await page.waitForTimeout(4000);
const appJoints = await shown();
const after = await head(url, session, doc);
result.app = { joints: appJoints, seq_before: before.seq, seq_after: after.seq };
assert(after.seq === before.seq, "opening the agent's assembly changes nothing (no connector or pose rewritten)", { before: before.seq, after: after.seq });
assert(JSON.stringify(asmOf(after).instances) === JSON.stringify(asmOf(before).instances), "every instance pose identical (pose diff 0)");
assert(Math.abs(appJoints.J1 - 30) < 0.006 && Math.abs(appJoints.J2 + 135) < 0.006, "the Joints panel shows the agent's values", appJoints);
await shot(page, "aiasm-app-joints");
await shell.palette(page, "Export URDF");
const dlg = page.getByRole("dialog", { name: /Export robot|URDF/ });
await dlg.locator(".dt-links-note").filter({ hasText: /links, \d+ joints/ }).waitFor({ timeout: 60000 });
const counts = await dlg.locator(".dt-links-note").filter({ hasText: /links, \d+ joints/ }).innerText();
result.app.urdf = counts.trim();
assert(counts.includes(`${urdf.links.length} links, ${urdf.joints.length} joints`), "the app's URDF export has the agent's links and joints", { app: counts, mcp: urdf.summary });
await shot(page, "aiasm-app-urdf");
await page.keyboard.press("Escape");
await shell.openElementTab(page, "BOM");
const table = page.locator("table").filter({ has: page.locator("th", { hasText: "Qty" }) }).first();
await table.waitFor({ timeout: 20000 });
await waitUntil(async () => (await table.locator("tbody tr").count()) >= bom.rows.length, { timeout: 20000, message: "the BOM rows" });
const appRows = await table.evaluate((t) => {
  const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent.trim());
  return [...t.querySelectorAll("tbody tr")].map((tr) => Object.fromEntries([...tr.children].map((td, i) => [heads[i], td.textContent.trim()])));
});
// The Name cell starts with its glyph's words for screen readers ("Hardware: ").
for (const r of appRows) if (r.Name) r.Name = r.Name.replace(/^(Hardware|Part): /, "");
result.app.bom = appRows.map((r) => `${r.Qty} × ${r.Name} [${r.Type}]`);
for (const r of bom.rows) {
  const hit = appRows.find((a) => a.Name === r.name);
  assert(hit && Number(hit.Qty) === r.qty && hit.Type === r.type, `BOM row ${r.name}: ${r.qty} × ${r.type} in both`, { mcp: r, app: hit });
}
assert(appRows.filter((r) => r.Name).length === bom.rows.length, "the same number of BOM rows", { app: appRows.length, mcp: bom.rows.length });
await shot(page, "aiasm-app-bom");

step("4 a design change through MCP only");
await mcp.call("set_document_variable", on({ name: "arm_len", value: "80 mm" }));
const stale = await mcp.call("check_connectors", on({ tab: asm }));
assert(stale.stale.length >= 2, "check_connectors sees the far bore's connectors are stale", stale);
const solved = await mcp.call("solve_assembly", on({ tab: asm }));
assert(solved.followed_design_change?.instances_moved?.includes("Tip"), "the tip follows the longer arm", solved.followed_design_change);
const fresh = await mcp.call("check_connectors", on({ tab: asm }));
assert(fresh.stale.length === 0 && fresh.lost.length === 0, "every connector on its geometry again", fresh);
const clash = await mcp.call("check_interference", on({ tab: asm, hardware: "exclude" }));
assert(clash.interferences.length === 0, "nothing overlaps after the change", clash.interferences);
const poses2 = Object.fromEntries((await mcp.call("list_poses", on({ tab: asm }))).joints.map((j) => [j.name, j.value]));
assert(Math.abs(poses2.J1 - 30) < 1e-6 && Math.abs(poses2.J2 + 135) < 1e-6, "the joint values survive the change", poses2);
const before2 = await head(url, session, doc);
await page.reload();
await shell.openElementTab(page, "Arm assembly");
await page.locator(".dt-asm-canvas[data-placed='all']").waitFor({ timeout: 60000 });
await page.waitForTimeout(4000);
const after2 = await head(url, session, doc);
assert(after2.seq === before2.seq, "the app agrees with the followed connectors (nothing rewritten)", { before: before2.seq, after: after2.seq });
await shot(page, "aiasm-app-longer");
result.mcp_calls = mcp.stats;
writeFileSync(join(out, "aiasm-result.json"), JSON.stringify(result, null, 1));
await mcp.close();
await finish(browser, result);
