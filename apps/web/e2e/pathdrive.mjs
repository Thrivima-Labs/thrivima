// E2E for path drives (conveyor belts, chains on rails), built over MCP and checked in the app.
//   1. Conveyor: a frame, two Ø40 drums on revolutes 300 mm apart and a box. create_path_drive makes the belt
//      (2 mm thick, so r = 21 mm), attach_to_path rests the box on the top run, set_joints turns the driving drum
//      at ω = 30°/s for t = 2 s, and the box must move v·t = ω·r·t along the belt; the tail drum turns with it.
//   2. Chain: a 44T chainring and an 11T cassette cog (library sprockets by tooth count) on revolutes and an 11T
//      jockey wheel as the tensioner. The link count is ceil(length / 12.7) made even, and the cog turns 4× the ring.
//   3. In the app: the Mates list shows both drives like groups; the conveyor's panel shows its length and belt
//      speed, and typing a belt travel there runs the belt and carries the box; screenshots of both.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/pathdrive.mjs [url] [outDir] [serverLog]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
if (!(await shell.serverMode(url))) {
  // The MCP server works on server documents; local mode has no server to give it a token.
  console.log("pathdrive: skipped in local mode (the MCP server needs a GraphiCAD server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 parts: a frame, a drum and a box");
const doc = (await mcp.call("create_document", { name: "Conveyor and chain" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const frameTab = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: frameTab, name: "Frame" }));
async function extrude(tab, entity, depth) {
  const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", entities: [{ fixed: true, id: "s", ...entity }] }));
  await mcp.call("add_extrude", on({ tab, profiles: [sk.regions[0].ref], depth }));
}
// A strip under the belt's bottom run, clear of the drums and the sprockets.
await extrude(frameTab, { type: "rectangle", center: [200, -120], width: 520, height: 20 }, 5);
const drumTab = (await mcp.call("create_tab", on({ type: "part_studio", name: "Drum" }))).tab.id;
await extrude(drumTab, { type: "circle", center: [0, 0], diameter: 40 }, 30);
const boxTab = (await mcp.call("create_tab", on({ type: "part_studio", name: "Box" }))).tab.id;
await extrude(boxTab, { type: "rectangle", center: [0, 0], width: 30, height: 30 }, 20);

step("3 conveyor: two drums on revolutes, the belt, a box on it");
const conv = (await mcp.call("create_tab", on({ type: "assembly", name: "Conveyor" }))).tab.id;
const put = async (tab, ps, name, position, fixed) => (await mcp.call("insert_instance", on({ tab, part_studio: ps, name, position, ...(fixed != null ? { fixed } : {}) }))).instance;
await put(conv, "Frame", "Frame", [0, 0, 0], true);
await put(conv, "Drum", "Drive drum", [0, 0, 0], false);
await put(conv, "Drum", "Tail drum", [300, 0, 0], false);
await put(conv, "Box", "Box", [120, 90, 0], false);
const revolute = (tab, name, frameAt, inst) => mcp.call("add_mate", on({ tab, kind: "revolute", name, a: { instance: "Frame", origin: frameAt, z_axis: [0, 0, 1] }, b: { instance: inst, origin: [0, 0, 0], z_axis: [0, 0, 1] } }));
await revolute(conv, "J1", [0, 0, 0], "Drive drum");
await revolute(conv, "J2", [300, 0, 0], "Tail drum");
const made = await mcp.call("create_path_drive", on({
  tab: conv, kind: "belt", name: "Infeed belt", width: 30, thickness: 2, tread: "ribbed", cleats: { spacing: 80, height: 6 },
  nodes: [{ instance: "Drive drum" }, { instance: "Tail drum" }],
}));
const belt = made.drive;
const r = belt.belt_speed.driving_radius_mm;
assert(Math.abs(r - 21) < 1e-6, "driving radius = drum rim 20 + half the 2 mm belt", r);
const wantLength = 2 * 300 + 2 * Math.PI * r;
assert(Math.abs(belt.length_mm - wantLength) < 1e-3, "belt length = 2·300 + 2π·21", { got: belt.length_mm, want: wantLength });
assert(belt.nodes[1].ratio === 1, "the tail drum turns with the drive drum (equal radii)", belt.nodes);
// The top run starts after the tail drum's half turn and runs back towards the drive drum (−x).
const topMid = 300 + Math.PI * r + 150;
const att = await mcp.call("attach_to_path", on({ tab: conv, instances: ["Box"], at_mm: topMid, offset: [0, 0, 0] }));
const boxPos = async () => (await mcp.call("get_assembly", on({ tab: conv }))).instances.find((i) => i.name === "Box").position_mm;
const p0 = await boxPos();
// Resting on the belt: the belt's centre line at r, its top 1 mm above, the 30 mm box's middle 15 mm above that.
assert(Math.abs(p0[0] - 150) < 1e-3 && Math.abs(p0[1] - (r + 1 + 15)) < 1e-3, "the box sits on the top run, half way", { p0, placed: att.placed });

step("4 drive the conveyor: ω = 30°/s for 2 s");
const omegaDeg = 30, t = 2;
const vt = ((omegaDeg * Math.PI) / 180) * r * t;
await mcp.call("set_joints", on({ tab: conv, joints: { J1: omegaDeg * t } }));
const p1 = await boxPos();
const travel = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
result.conveyor = { r_mm: r, omega_deg_s: omegaDeg, t_s: t, expected_mm: +vt.toFixed(4), measured_mm: +travel.toFixed(4), dx_mm: +(p1[0] - p0[0]).toFixed(4), length_mm: belt.length_mm };
assert(Math.abs(travel - vt) < 0.01, `the box moved v·t = ${vt.toFixed(3)} mm`, result.conveyor);
assert(p1[0] < p0[0] && Math.abs(p1[1] - p0[1]) < 1e-6, "along the top run, towards the drive drum", { p0, p1 });
const joints = Object.fromEntries((await mcp.call("list_poses", on({ tab: conv }))).joints.map((j) => [j.name, j.value]));
assert(Math.abs(joints.J2 - 60) < 1e-4, "the tail drum turned 60° with it", joints);
const read = (await mcp.call("read_path_length", on({ tab: conv }))).drives[0];
assert(Math.abs(read.phase_mm - vt) < 0.01, "the belt's phase advanced by v·t", read.phase_mm);
const ph = await mcp.call("set_phase", on({ tab: conv, advance_mm: 10 }));
const p2 = await boxPos();
assert(Math.abs(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) - 10) < 0.01, "set_phase advances the box 10 mm", { ph: ph.travel_mm, p1, p2 });

step("5 chain: 44T chainring, 11T cog, 11T jockey as tensioner");
const bike = (await mcp.call("create_tab", on({ type: "assembly", name: "Bike" }))).tab.id;
await put(bike, "Frame", "Frame", [0, 0, 0], true);
const lib = async (config, position) => (await mcp.call("insert_standard_part", on({ tab: bike, family: "chain-sprocket", config, position })));
const ringIns = await lib("chainring 44T", [0, 0, 0]);
const cogIns = await lib("cog 11T", [420, 0, 0]);
const jockeyIns = await lib("jockey 11T", [330, -75, 0]);
const nameOfIns = (x) => x.instances?.[0]?.name ?? x.instance?.name;
const [ring, cog, jockey] = [nameOfIns(ringIns), nameOfIns(cogIns), nameOfIns(jockeyIns)];
assert(ring && cog && jockey, "library sprockets by tooth count", { ring, cog, jockey });
await revolute(bike, "Crank", [0, 0, 0], ring);
await revolute(bike, "Hub", [420, 0, 0], cog);
const chain = (await mcp.call("create_path_drive", on({ tab: bike, kind: "chain", name: "Drivetrain", nodes: [{ instance: ring }, { instance: cog }, { instance: jockey }], tensioner: jockey }))).drive;
const evenCeil = (len) => {
  const n = Math.ceil(len / 12.7 - 1e-7);
  return n % 2 ? n + 1 : n;
};
result.chain = { links: chain.links, path_length_mm: chain.path_length_mm, length_mm: chain.length_mm, slack_mm: chain.slack_mm, tensioner_travel_mm: chain.tensioner_travel_mm, cog_ratio: chain.nodes[1].ratio, warnings: chain.warnings ?? [] };
assert(chain.links === evenCeil(chain.path_length_mm) && chain.links % 2 === 0, "links = ceil(path / 12.7), made even", result.chain);
assert(Math.abs(chain.length_mm - chain.links * 12.7) < 1e-3, "the tensioner closes the chain at whole links", result.chain);
assert(chain.nodes[1].ratio === 4, "the 11T cog follows the 44T ring 44/11 = 4×", chain.nodes);
assert(chain.nodes[2].kind === "tensioner" || chain.nodes[2].tensioner, "the jockey wheel is the tensioner", chain.nodes[2]);
await mcp.call("set_joints", on({ tab: bike, joints: { Crank: 15 } }));
const bj = Object.fromEntries((await mcp.call("list_poses", on({ tab: bike }))).joints.map((j) => [j.name, j.value]));
result.chain.hub_after_15deg_crank = bj.Hub;
assert(Math.abs(bj.Hub - 60) < 1e-4, "15° on the crank turns the hub 60°", bj);
const bom = await mcp.call("get_bom", on({})).catch(() => null);
if (bom) result.bom_rows = (bom.rows ?? bom.lines ?? []).map((x) => x.name ?? x.Name).filter((n) => /belt|chain/i.test(String(n)));

step("6 the app: both drives in the Mates list, the conveyor's panel, run from the panel");
await shell.openDocument(page, url, doc);
await shell.openElementTab(page, "Conveyor");
await page.locator(".dt-asm-canvas[data-placed='all']").waitFor({ timeout: 90000 });
await page.getByRole("tab", { name: /^Mates/ }).click();
const row = page.locator('[data-path-drive] .dt-row-main').first();
await row.waitFor({ timeout: 20000 });
await row.click();
const panel = page.locator("[data-path-panel]");
await panel.waitFor({ timeout: 10000 });
const shownLength = Number(await panel.locator("[data-path-length]").getAttribute("data-path-length"));
assert(Math.abs(shownLength - belt.length_mm) < 1e-3, "the panel shows the belt's length", shownLength);
await page.locator(".dt-path-twisty").first().click();
await page.locator("[data-path-item]").first().waitFor({ timeout: 5000 });
await page.waitForTimeout(1500);
await shot(page, "pathdrive-01-conveyor");
const before = await boxPos();
const travelBox = panel.locator('input[aria-label="Belt travel (mm)"]');
await travelBox.fill("20");
await travelBox.press("Enter");
await waitUntil(async () => {
  const q = await boxPos();
  return Math.abs(Math.hypot(q[0] - before[0], q[1] - before[1]) - 20) < 0.05;
}, { timeout: 15000, message: "the box to ride 20 mm on the belt run from the panel" });
result.ui_run = { before, after: await boxPos() };
await page.waitForTimeout(800);
await shot(page, "pathdrive-02-conveyor-run");

await shell.openElementTab(page, "Bike");
await page.locator(".dt-asm-canvas[data-placed='all']").waitFor({ timeout: 90000 });
await page.getByRole("tab", { name: /^Mates/ }).click();
const crow = page.locator('[data-path-drive] .dt-row-main').first();
await crow.waitFor({ timeout: 20000 });
await crow.click();
const cpanel = page.locator("[data-path-panel]");
await cpanel.waitFor({ timeout: 10000 });
const shownLinks = Number(await cpanel.locator("[data-path-links]").getAttribute("data-path-links"));
assert(shownLinks === chain.links, "the panel shows the chain's links", shownLinks);
await page.waitForTimeout(1500);
await shot(page, "pathdrive-03-chain");

await mcp.close();
console.log(JSON.stringify(result, null, 2));
await finish(browser, result);
