// E2E: a cam in the app. MCP builds a frame, a cam plate (an eccentric circle, R 20 mm, e 5 mm, in the sketch
// "Cam profile") and a follower arm on a slider through the cam's axis; in the app the cam is added from the
// Relation dialog (Cam, the profile sketch, Slides), the Joints panel shows its stroke, and the driver is turned
// through a full revolution from the panel. At 8 angles the arm's saved position (its transform) and the panel's
// readout are checked against r(θ) − r(0), r(θ) = e·cosθ + √(R² − e²·sin²θ); the mechanism is pictured at 0° and 180°.
// @e2e-modes: server
// Usage: node e2e/camjoint.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("camjoint: skipped in local mode (MCP builds the parts on a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const R = 20, E = 5;
const r = (deg) => {
  const t = (deg * Math.PI) / 180;
  return E * Math.cos(t) + Math.sqrt(R * R - E * E * Math.sin(t) ** 2);
};
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register; MCP builds the frame, the cam plate and the follower arm");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Cam in the app" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
for (const name of ["Cam plate", "Follower arm", "Frame"]) await mcp.call("create_tab", on({ type: "part_studio", name }));
const part = async (tab, sketch, entities, depth, name) => {
  const s = await mcp.call("create_sketch", on({ tab, plane: "plane:top", name: sketch, entities }));
  await mcp.call("add_extrude", on({ tab, profiles: [s.regions[0].ref], depth, name }));
};
await part("Cam plate", "Cam profile", [{ type: "circle", id: "p", center: [E, 0], radius: R, fixed: true }], 6, "Plate");
await part("Follower arm", "Arm outline", [{ type: "rectangle", id: "a", corner: [25, -3], width: 55, height: 6, fixed: true }], 6, "Arm");
await part("Frame", "Base outline", [{ type: "rectangle", id: "b", center: [20, 0], width: 120, height: 80, fixed: true }], 4, "Base");
const A = (a = {}) => on({ tab: "Mechanism", ...a });
await mcp.call("create_tab", on({ type: "assembly", name: "Mechanism" }));
await mcp.call("insert_instance", A({ part_studio: "Frame", name: "Frame", position: [0, 0, -10] }));
await mcp.call("insert_instance", A({ part_studio: "Cam plate", name: "Cam plate", fixed: false }));
await mcp.call("insert_instance", A({ part_studio: "Follower arm", name: "Follower arm", fixed: false }));
const zf = { origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0], world: true };
const xf = { origin: [0, 0, 3], z_axis: [1, 0, 0], x_axis: [0, 0, 1], world: true };
await mcp.call("add_mate", A({ kind: "revolute", name: "Cam shaft", a: { instance: "Frame", ...zf }, b: { instance: "Cam plate", ...zf } }));
await mcp.call("add_mate", A({ kind: "slider", name: "Arm slide", a: { instance: "Frame", ...xf }, b: { instance: "Follower arm", ...xf } }));

step("2 the app: Relation › Cam with the profile sketch");
await shell.openDocument(page, url, doc);
await shell.openElementTab(page, "Mechanism");
await page.locator(".dt-asm-canvas[data-placed='all']").waitFor({ timeout: 60000 });
await page.getByRole("button", { name: /^Relation/ }).first().click();
const pop = page.getByRole("dialog", { name: "Add relation" });
await pop.waitFor();
const choose = async (label, option) => {
  await pop.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};
await choose("Relation", "Cam");
await choose("Turns the cam (revolute)", "Cam shaft");
await choose("Follower's joint", "Arm slide");
await choose("Profile", "Cam profile");
await shot(page, "camjoint-1-dialog");
await pop.getByRole("button", { name: "Add cam" }).click();
const asmOf = async () => Object.values((await head(url, session, doc)).doc.tabs).find((t) => t.name === "Mechanism").kind.collections;
await waitUntil(async () => Object.values((await asmOf()).relations ?? {}).some((x) => x.kind.type === "cam"), { timeout: 20000, message: "the cam relation to be saved" });
const rel = Object.values((await asmOf()).relations).find((x) => x.kind.type === "cam");
result.relation = { name: rel.name, step: rel.kind.step, samples: rel.kind.radii.length, tip: rel.kind.tip, source: rel.kind.source };
assert(rel.kind.radii.length === 360 && rel.kind.step === 1, "the profile became a 1° radius table", result.relation);

step("3 the Joints panel: the cam's stroke, and a full turn of the driver");
await page.getByRole("tab", { name: /^Joints/ }).first().click();
const camRow = page.locator(".dt-cam").first();
await camRow.waitFor({ timeout: 20000 });
await waitUntil(async () => (await camRow.getAttribute("data-stroke")) === "10", { timeout: 20000, message: "the cam's stroke readout" });
result.readout = (await camRow.innerText()).trim();
assert(result.readout.includes("Stroke 10 mm"), "the panel shows the stroke in mm", result.readout);
const driver = page.getByRole("spinbutton", { name: "Cam shaft angle" });
const armX = async () => (Object.values((await asmOf()).instances).find((i) => i.name === "Follower arm").transform[3]);
await shot(page, "camjoint-2-at-0deg");
const rows = [];
// The panel spans an unlimited revolute as −180°…180°: the second half-turn is −135°, −90°, −45°, 0°.
for (const th of [45, 90, 135, 180, 225, 270, 315, 360]) {
  const typed = th > 180 ? th - 360 : th;
  await driver.fill(String(typed));
  await driver.press("Enter");
  // The pose is saved on commit: the arm's x in its saved transform is the slide's value.
  const want = r(th) - r(0);
  await waitUntil(async () => Math.abs((await armX()) - want) < 0.05, { timeout: 20000, message: `the arm to move at ${th}°` });
  const saved = await armX();
  const shown = Number(await camRow.getAttribute("data-follower"));
  rows.push({ angle: th, typed, analytic_mm: +want.toFixed(4), saved_mm: +saved.toFixed(4), error_mm: +Math.abs(saved - want).toExponential(2), panel_mm: shown });
  if (th === 180) await shot(page, "camjoint-3-at-180deg");
}
result.rows = rows;
const worst = Math.max(...rows.map((x) => x.error_mm));
assert(worst < 0.01, "the follower matches r(θ) − r(0) within 0.01 mm at 8 angles", rows);
assert(rows.every((x) => Math.abs(x.panel_mm - x.analytic_mm) < 0.006), "the panel's follower readout matches (2 decimals)", rows);

step("4 Find usable range from the joint's menu (the other joints free)");
await page.locator(".dt-joint[data-joint]").filter({ hasText: "Cam shaft" }).click({ button: "right", position: { x: 60, y: 10 } });
await page.getByRole("menuitem", { name: "Find usable range" }).click();
const toastText = page.locator("[role=status], [role=alert], .ui-toast").filter({ hasText: "usable range" }).last();
await toastText.waitFor({ timeout: 30000 });
result.usable_range = (await toastText.innerText()).replace(/\s+/g, " ").trim();
assert(/Usable -?\d/.test(result.usable_range), "the joint's usable range is reported in degrees", result.usable_range);

step("5 Joint as built: two instances, one menu entry, one undo step");
const mates = async () => Object.keys((await asmOf()).mates ?? {}).length;
const before = await mates();
const armPose = JSON.stringify(Object.values((await asmOf()).instances).find((i) => i.name === "Follower arm").transform);
await page.getByText("Frame", { exact: true }).first().click();
await page.getByText("Cam plate", { exact: true }).first().click({ modifiers: ["Control"] });
await page.getByText("Cam plate", { exact: true }).first().click({ button: "right" });
await page.getByRole("menuitem", { name: "Joint as built" }).hover();
await page.getByRole("menuitem", { name: "Fastened where they are" }).click();
await waitUntil(async () => (await mates()) === before + 1, { timeout: 15000, message: "the as-built joint to be saved" });
const armAfter = JSON.stringify(Object.values((await asmOf()).instances).find((i) => i.name === "Follower arm").transform);
assert(armAfter === armPose, "nothing moved when the joint was made as built");
await shot(page, "camjoint-4-as-built");
await page.keyboard.press("Control+z");
await waitUntil(async () => (await mates()) === before, { timeout: 15000, message: "one Undo to take the joint back" });
result.as_built = { mates_before: before, after: before + 1, after_undo: await mates() };

step("6 MCP reads the same cam");
const ins = await mcp.call("inspect_cam", A({ cam: rel.name, at: 90 }));
result.inspect = { stroke: ins.stroke, at: ins.at };
assert(ins.stroke === "10 mm", "inspect_cam: stroke 10 mm", ins.stroke);
writeFileSync(join(out, "camjoint.json"), JSON.stringify(result, null, 2));
await mcp.close?.();
await finish(browser, result);
