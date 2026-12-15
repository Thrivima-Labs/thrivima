// @e2e-modes: server
// @e2e-timeout: 600
// E2E: mass properties as a first-class result.
//   1. Through MCP: a Component with a 10 × 20 × 30 mm aluminium box (2.70 g/cm³: 16.2 g, centre (5, 10, 15)), and
//      an assembly of two of them, the second turned 90° about Z and moved 100 mm along X.
//   2. Component: the Mass properties panel's mass and centre match the closed form within 0.5 %; the inertia,
//      principal moments and stability rows are there; the CG marker is drawn, turns off and on again; a density typed
//      in the panel changes the mass (and is put back).
//   3. Assembly: the panel weighs both instances in assembly coordinates (32.4 g at (47.5, 7.5, 15)), each 50 %, and the
//      stability row gives the tip-over angle atan(7.5 / 15) = 26.57° on the -Y edge; the CG marker is drawn.
//   4. MCP `mass_properties` returns the same numbers as the assembly panel.
// Screenshots: the CG marker with the expanded panel, in the Component and in the Assembly.
// Usage: node e2e/massprops.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
if (!(await shell.serverMode(url))) {
  console.log("massprops: skipped in local mode (mass properties need the server's kernel)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const within = (got, want, rel = 0.005, abs = 1e-6) => Math.abs(got - want) <= Math.max(Math.abs(want) * rel, abs);
const railButton = (name) => page.locator(".ui-dock-rail-btn").and(page.getByRole("button", { name, exact: true }));
const panel = () => page.getByRole("region", { name: "Mass properties", exact: true });
const marker = () => page.locator(".cg-marker");

/** The panel's numbers, from the data attributes next to the formatted text. */
async function readPanel() {
  const p = panel();
  const mass = Number(await p.locator("[data-mass-g]").getAttribute("data-mass-g"));
  const com = (await p.locator("[data-com-mm]").getAttribute("data-com-mm")).split(",").map(Number);
  const stab = p.locator("[data-tip-angle]");
  const tip = (await stab.count()) ? Number(await stab.getAttribute("data-tip-angle")) : null;
  const margin = (await stab.count()) ? Number(await stab.getAttribute("data-margin-mm")) : null;
  return { mass, com, tip, margin };
}
async function waitMass(want, label) {
  await waitUntil(async () => {
    const v = await panel().locator("[data-mass-g]").getAttribute("data-mass-g").catch(() => "");
    return v !== "" && v != null && within(Number(v), want);
  }, { timeout: 30000, message: `${label}: the panel's mass to reach ${want} g` });
}

step("1 register, token, MCP builds the box and the assembly");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Mass check" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const ps = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: ps, name: "Chassis" }));
const sk = await mcp.call("create_sketch", on({ tab: ps, plane: "plane:top", entities: [{ type: "rectangle", id: "r", center: [5, 10], width: 10, height: 20, fixed: true }] }));
await mcp.call("add_extrude", on({ tab: ps, profiles: [sk.regions[0].ref], depth: 30, name: "Block" }));
const part = (await mcp.call("list_bodies", on({ tab: ps }))).parts[0];
assert(within(part.volume_mm3, 6000, 1e-6), "the box is 10 × 20 × 30 mm", part);
await mcp.call("set_part", on({ tab: ps, part: part.id, name: "Block", material: "Aluminium 6061" }));
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Robot" }))).tab.id;
await mcp.call("insert_instance", on({ tab: asm, part_studio: ps, name: "Left" }));
await mcp.call("insert_instance", on({ tab: asm, part_studio: ps, name: "Right", position: [100, 0, 0], rotate: [{ axis: "z", deg: 90 }], fixed: true }));

step("2 Component: the panel matches the analytic box");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await shell.openElementTab(page, "Chassis");
await railButton("Mass properties").click();
await panel().waitFor();
await waitMass(16.2, "Component");
const pv = await readPanel();
result.partStudio = pv;
assert(within(pv.mass, 16.2), "Component mass is 16.2 g within 0.5 %", pv);
assert([5, 10, 15].every((c, k) => within(pv.com[k], c)), "Component centre of mass is (5, 10, 15) within 0.5 %", pv.com);
for (const label of ["Inertia tensor", "Principal moments and axes"]) assert(await panel().getByRole("table", { name: label }).isVisible(), `the panel shows the ${label.toLowerCase()}`);
assert(pv.tip != null && within(pv.tip, (Math.atan(5 / 15) * 180) / Math.PI), "the box standing on its 10 × 20 base tips at atan(5/15)", pv);

step("2b the CG marker: drawn, off, on");
await marker().first().waitFor({ timeout: 10000 });
const drawnAt = (await marker().first().getAttribute("data-com")).split(",").map(Number);
assert([5, 10, 15].every((c, k) => within(drawnAt[k], c)), "the CG marker is drawn at the centre of mass", drawnAt);
const toggle = panel().getByRole("switch", { name: /Show centre of gravity/ });
await toggle.click();
await waitUntil(async () => (await marker().count()) === 0, { message: "the CG marker to go" });
await toggle.click();
await marker().first().waitFor({ timeout: 10000 });
assert(await marker().first().isVisible(), "the CG marker comes back");
await page.waitForTimeout(400);
await shot(page, "massprops-partstudio-marker-panel");

step("2c a density typed in the panel changes the mass");
const density = panel().getByRole("spinbutton", { name: "Density of Block" });
await density.fill("7.85");
await density.press("Enter");
await waitMass(6000 * 7.85e-3, "steel density");
await density.fill("2.7");
await density.press("Enter");
await waitMass(16.2, "back to aluminium");
result.densityEdit = "7.85 → 47.1 g → 2.7 → 16.2 g";

step("3 Assembly: two instances, one turned, and the stability row");
await shell.openElementTab(page, "Robot");
await railButton("Mass properties").click();
await panel().waitFor();
await waitMass(32.4, "Assembly");
const av = await readPanel();
result.assembly = av;
assert(within(av.mass, 32.4), "assembly mass is 2 × 16.2 g", av);
assert([47.5, 7.5, 15].every((c, k) => within(av.com[k], c)), "assembly centre of mass is (47.5, 7.5, 15) in assembly coordinates", av.com);
const shares = await panel().locator("tr[data-part] td:last-child").allInnerTexts();
assert(shares.length === 2 && shares.every((s) => s.trim() === "50.0"), "each instance is 50 % of the mass", shares);
assert(av.tip != null && within(av.tip, (Math.atan(7.5 / 15) * 180) / Math.PI) && within(av.margin, 7.5), "stability: 7.5 mm margin, tips at 26.57°", av);
assert(await panel().getByRole("status").filter({ hasText: "Tips over at" }).isVisible(), "the stability row reads in words");
await marker().first().waitFor({ timeout: 10000 });
const asmAt = (await marker().first().getAttribute("data-com")).split(",").map(Number);
assert([47.5, 7.5, 15].every((c, k) => within(asmAt[k], c)), "the assembly's CG marker is drawn at its centre of mass", asmAt);
await page.waitForTimeout(400);
await shot(page, "massprops-assembly-marker-panel");
await panel().getByRole("table", { name: "Mass properties by instance" }).scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
await shot(page, "massprops-assembly-stability-shares");

step("4 MCP mass_properties gives the panel's numbers");
const viaMcp = await mcp.call("mass_properties", on({ tab: "Robot" }));
result.mcp = { mass_g: viaMcp.mass_g, com_mm: viaMcp.com_mm, tip: viaMcp.stability?.tip_angle_deg };
assert(within(viaMcp.mass_g, av.mass, 1e-5) && viaMcp.com_mm.every((c, k) => within(c, av.com[k], 1e-5)), "MCP and the panel agree", { mcp: result.mcp, panel: av });
assert(within(viaMcp.stability.tip_angle_deg, av.tip, 1e-4), "MCP's tip-over angle is the panel's", viaMcp.stability);

await mcp.close();
await finish(browser, result);
