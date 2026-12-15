// E2E: motor-driven motion study on a two-joint arm, through MCP and in the app's Motion study dock panel.
//   1. Through MCP: a base, an aluminium upper arm (J1 at the origin) and forearm (J2 200 mm out), both joints
//      horizontal (axes along Y) so gravity loads them, and two fixed posts in the forearm's plane, one above and one
//      below its sweep. run_motion_study with two timed motors (the elbow starts 0.25 s after the shoulder ends, so
//      the cycle is 2 s), the shoulder rated under what it needs and the elbow well over: a dry run writes nothing;
//      the saved run flags the shoulder only and finds the forearm hitting a post. read_motion_results reads it back;
//      export_motion_csv writes the expected columns.
//   2. In the app: the Motion study panel shows the agent's study and saved results; Run again samples it, the
//      cycle time reads 2 s, the shoulder row is flagged over its rating and the elbow's is not, the peak torques
//      match the agent's within 2 %, a collision jumps to its time, playback stops mid-run for a screenshot, the CSV
//      download has the expected columns, and the run saves as a trajectory.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/motion.mjs [url] [outDir] [serverLog]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("motion: skipped in local mode (the MCP server and the part rebuilds need a GraphiCAD server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const save = () => writeFileSync(join(out, "motion-result.json"), JSON.stringify(result, null, 1));
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds a two-joint arm in a vertical plane");
const doc = (await mcp.call("create_document", { name: "Motion arm" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const base = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: base, name: "Base" }));
/** One part on plane:front offset `y` mm (sketch x → world X, sketch y → world Z, extruded 10 mm towards −Y). */
async function part(tab, y, name, material, entities) {
  const plane = y ? `feature:${(await mcp.call("add_plane", on({ tab, method: "offset", reference: ["plane:front"], offset: y, name: `y = ${y}` }))).feature.id}` : "plane:front";
  const s = await mcp.call("create_sketch", on({ tab, plane, entities: entities.map((e) => ({ ...e, fixed: true })) }));
  await mcp.call("add_extrude", on({ tab, profiles: [s.regions[0].ref], depth: 10, name }));
  await mcp.call("set_part", on({ tab, part: (await mcp.call("list_bodies", on({ tab }))).parts[0].id, name, material }));
}
const tabOf = async (name) => (await mcp.call("create_tab", on({ type: "part_studio", name }))).tab.id;
const upper = await tabOf("Upper arm"), fore = await tabOf("Forearm"), postUp = await tabOf("Post up"), postDown = await tabOf("Post down");
await part(base, 0, "Base", "Steel", [{ type: "rectangle", id: "r", center: [0, -25], width: 30, height: 60 }, { type: "circle", id: "b", center: [0, 0], diameter: 6 }]);
await part(upper, 10, "Upper arm", "Aluminium 6061", [{ type: "rectangle", id: "r", center: [100, 0], width: 220, height: 20 }, { type: "circle", id: "b0", center: [0, 0], diameter: 6 }, { type: "circle", id: "b1", center: [200, 0], diameter: 6 }]);
await part(fore, 20, "Forearm", "Aluminium 6061", [{ type: "rectangle", id: "r", center: [275, 0], width: 170, height: 20 }, { type: "circle", id: "b", center: [200, 0], diameter: 6 }]);
// Whichever way J1 turns, the forearm's sweep (radius 190 to 360 mm about J1) crosses x = 250 at z ≈ ±260.
await part(postUp, 20, "Post up", "Steel", [{ type: "rectangle", id: "r", center: [250, 200], width: 20, height: 200 }]);
await part(postDown, 20, "Post down", "Steel", [{ type: "rectangle", id: "r", center: [250, -200], width: 20, height: 200 }]);
async function bore(tab, x) {
  const faces = (await mcp.call("find_faces", on({ tab, type: "cylinder", radius: 3, limit: 20 }))).faces;
  const f = faces.find((g) => Math.abs(g.center_mm[0] - x) < 0.5);
  if (!f) throw new Error(`no Ø6 bore at x = ${x} in ${tab}: ${JSON.stringify(faces).slice(0, 600)}`);
  return f.ref;
}
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Arm assembly" }))).tab.id;
for (const ps of ["Base", "Upper arm", "Forearm", "Post up", "Post down"]) await mcp.call("insert_instance", on({ tab: asm, part_studio: ps, name: ps }));
await mcp.call("fix_instances", on({ tab: asm, instances: ["Base", "Post up", "Post down"] }));
await mcp.call("add_mate", on({ tab: asm, kind: "revolute", name: "Shoulder", as_built: true, a: { instance: "Base", ref: await bore(base, 0) }, b: { instance: "Upper arm", ref: await bore(upper, 0) } }));
await mcp.call("add_mate", on({ tab: asm, kind: "revolute", name: "Elbow", as_built: true, a: { instance: "Upper arm", ref: await bore(upper, 200) }, b: { instance: "Forearm", ref: await bore(fore, 200) } }));
const solved = await mcp.call("solve_assembly", on({ tab: asm }));
result.solve = solved.summary ?? solved.status;

step("3 MCP: run_motion_study (validation, dry run, saved), read_motion_results, export_motion_csv");
const DEF = {
  name: "Reach and fold",
  motors: [
    { name: "Shoulder motor", joint: "Shoulder", speed: 90, acceleration: 360, duration: 1, rated: 0.25 },
    { name: "Elbow motor", joint: "Elbow", speed: 120, acceleration: 600, duration: 0.75, after: "Shoulder motor", start: 0.25, direction: "negative", rated: 1 },
  ],
};
const bad = await mcp.call("run_motion_study", on({ tab: asm, definition: { ...DEF, motors: [{ ...DEF.motors[0], joint: "Wrist" }] } }), { allowFail: true });
assert(!bad.ok && /Wrist/.test(bad.error), "run_motion_study refuses a joint that is not there, naming the joints", bad.error);
const studiesIn = async () => Object.values((await head(url, session, doc)).doc.tabs[asm].kind.collections?.motion_studies ?? {});
const dry = await mcp.call("run_motion_study", on({ tab: asm, definition: DEF, dry_run: true }));
assert(dry.ok && dry.dry_run && (await studiesIn()).length === 0, "a dry run reports and writes nothing", dry.summary);
const run = await mcp.call("run_motion_study", on({ tab: asm, definition: DEF }));
result.mcp = run.results;
assert(run.ok && run.saved, "run_motion_study saves the study and its results", run.summary);
assert(Math.abs(run.results.cycle_time_s - 2) < 1e-9, "cycle time 2 s: 1 s shoulder, 0.25 s wait, 0.75 s elbow", run.results.cycle_time_s);
assert(JSON.stringify(run.results.over_rated) === JSON.stringify(["Shoulder motor"]), "only the shoulder needs more than its rating", run.results.motors.map((m) => `${m.name}: ${m.peak_torque} vs ${m.rated}`));
assert(Array.isArray(run.results.collisions) && run.results.collisions.some((c) => /Forearm/.test(c.a + c.b) && /Post/.test(c.a + c.b)), "the forearm hits a post on its way", run.results.collisions);
const read = await mcp.call("read_motion_results", on({ tab: asm, study: "Reach and fold" }));
assert(read.ok && read.stale === false && read.results.cycle_time_s === 2, "read_motion_results reads the saved run, not stale", { stale: read.stale });
const csvPath = join(out, "motion-mcp.csv");
const csv = await mcp.call("export_motion_csv", on({ tab: asm, study: "Reach and fold", path: csvPath }));
const COLUMNS = ["time_s", "Shoulder_deg", "Shoulder_deg_s", "Elbow_deg", "Elbow_deg_s", "Shoulder_motor_accel_deg_s2", "Shoulder_motor_torque_Nm", "Elbow_motor_accel_deg_s2", "Elbow_motor_torque_Nm"];
assert(csv.ok && JSON.stringify(csv.columns) === JSON.stringify(COLUMNS), "export_motion_csv writes the expected columns", csv.columns);
assert(readFileSync(csvPath, "utf8").trim().split("\n").length === 1 + 121, "121 rows: 2 s at 60 Hz, both ends");
save();

step("4 the app: the Motion study panel");
await shell.openDocument(page, url, doc);
await shell.openElementTab(page, "Arm assembly");
await page.locator(".dt-asm-canvas[data-placed='all']").waitFor({ timeout: 90000 });
await shell.palette(page, "Motion study");
const panel = page.locator(".mo-body");
await panel.waitFor({ timeout: 20000 });
await page.locator(".mo-body[data-state='saved']").waitFor({ timeout: 20000 });
assert(await panel.locator(".mo-cycle[data-cycle-time='2']").count() === 1, "the panel opens on the agent's study with its saved results");
await shot(page, "motion-saved");
await panel.getByRole("button", { name: "Run again" }).click();
await page.locator(".mo-body[data-state='done']").waitFor({ timeout: 180000 });
const cycle = Number(await panel.locator(".mo-cycle").getAttribute("data-cycle-time"));
assert(cycle === 2, "the app's cycle time is 2 s", cycle);
const rows = await panel.locator(".mo-table tbody tr").evaluateAll((trs) => trs.map((tr) => ({ name: tr.querySelector("th .ui-truncate")?.textContent?.trim(), over: tr.getAttribute("data-over-rated"), torque: Number(tr.querySelector("[data-peak-torque]")?.getAttribute("data-peak-torque")) })));
result.app = { cycle, rows };
assert(rows.find((r) => r.name === "Shoulder motor")?.over === "true", "the shoulder row is flagged over its rating", rows);
assert(rows.find((r) => r.name === "Elbow motor")?.over === "false", "the elbow row is not flagged", rows);
for (const r of rows) {
  const m = run.results.motors.find((x) => x.name === r.name);
  const mcpTorque = Number(String(m.peak_torque).split(" ")[0]);
  assert(Math.abs(Math.abs(r.torque) - Math.abs(mcpTorque)) <= 0.02 * Math.abs(mcpTorque) + 1e-4, `${r.name}: the app's peak torque matches the agent's within 2 %`, { app: r.torque, mcp: mcpTorque });
}
await panel.locator(".mo-results").scrollIntoViewIfNeeded();
await shot(page, "motion-results");
await panel.locator(".mo-table").screenshot({ path: join(out, "motion-results-table.png") });

step("5 collisions jump to their time; playback mid-run");
const clash = panel.locator(".mo-clash").first();
assert(await clash.count() === 1, "the app lists the forearm's collision too");
const at = Number(await clash.getAttribute("data-at"));
await clash.locator("button").click();
await waitUntil(async () => Math.abs(Number(await panel.locator("[data-time]").getAttribute("data-time")) - at) < 0.02, { timeout: 5000, message: "the jump to the collision" });
result.app.collision_at = at;
// A quarter of real time, so the pause lands near the collision.
await panel.getByRole("combobox", { name: "Playback speed" }).click();
await page.getByRole("option", { name: "0.25×" }).click();
await panel.getByRole("slider", { name: "Motion time" }).focus();
await page.keyboard.press("Home");
await panel.getByRole("button", { name: "Play the motion" }).click();
await waitUntil(async () => Number(await panel.locator("[data-time]").getAttribute("data-time")) > 0.4, { timeout: 10000, interval: 50, message: "playback past 0.4 s" });
await panel.getByRole("button", { name: "Pause" }).click();
const midT = Number(await panel.locator("[data-time]").getAttribute("data-time"));
assert(midT > 0.4 && midT < 1.2, "playback pauses mid-run", midT);
await shot(page, "motion-mid-run");

step("6 CSV and JSON exports; save as a trajectory");
const dl = await download(page, () => panel.getByRole("button", { name: "CSV" }).click(), "motion-app.csv");
const header = readFileSync(dl.path, "utf8").split("\n")[0].split(",");
assert(JSON.stringify(header) === JSON.stringify(COLUMNS), "the app's CSV has the expected columns", header);
const js = await download(page, () => panel.getByRole("button", { name: "JSON" }).click(), "motion-app.json");
const def = JSON.parse(readFileSync(js.path, "utf8"));
assert(def.format === "thrivima.motion_study" && def.motors.length === 2 && def.results?.cycle_time === 2, "the JSON has the study and its results", { format: def.format, motors: def.motors?.length });
await panel.getByRole("button", { name: "Save as a trajectory" }).click();
await waitUntil(async () => Object.values((await head(url, session, doc)).doc.tabs[asm].kind.collections?.trajectories ?? {}).some((t) => t.timing === "sampled" && t.source?.name === "Reach and fold"), { timeout: 10000, message: "the recorded trajectory" });
const recorded = Object.values((await head(url, session, doc)).doc.tabs[asm].kind.collections?.trajectories ?? {}).find((t) => t.timing === "sampled");
result.trajectory = { name: recorded.name, keyframes: recorded.keyframes.length };
assert(recorded.keyframes.length >= 3 && recorded.keyframes.length < 121 && Math.abs(recorded.keyframes.at(-1).at - 2) < 1e-9, "the run is saved as a sampled trajectory, thinned to the keyframes that matter", result.trajectory);
// The Trajectory panel (the existing playback and export path) opens it with the run's duration.
await shell.palette(page, "Trajectory");
const trajPanel = page.locator(".dt-trajectory");
await trajPanel.waitFor({ timeout: 10000 });
const trajTime = await trajPanel.locator(".dt-traj-time").innerText();
assert(/\/ 2\.00 s/.test(trajTime), "the Trajectory panel plays the recorded run over 2 s", trajTime);
await shot(page, "motion-trajectory");
const after = await mcp.call("read_motion_results", on({ tab: asm, study: "Reach and fold" }));
assert(after.ok && after.stale === false, "the app's run is saved where the agent reads it", { stale: after.stale, ran_at: after.ran_at });
save();
await finish(browser, result);
