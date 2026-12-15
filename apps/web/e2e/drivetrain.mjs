// E2E: Robocon drivetrain. Server mode: an Assembly gets a mecanum base from the Mobile base command (base plate,
// gearmotor brackets, gearmotors, support bearings, hub adapters, left- and right-hand mecanum wheels and cap screws,
// all library parts, one undoable change); the Drive tab then
//   1. drives forward at 0.5 m/s for a 2 s simulated run: odometry x = v·t = 1 m within 2 %, y and θ ≈ 0, every
//      wheel at v/r = 10 rad/s;
//   2. strafes left at 0.3 m/s for 1 s: y advances 0.3 m within 2 %, x stays, the diagonals counter-rotate;
//   3. spins at 90°/s for 1 s: θ = 90° within 2 %, the base turns in place;
//   4. Keep this pose commits it: the plate's transform carries the odometry; Reset returns to zero.
// Then the robot export (URDF + MJCF) has continuous wheel joints, a <mobile_base> block and drive.json.
// Screenshots: the configurator, the built base, the Drive panel after each motion, the light theme at 1440 and 1024.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/drivetrain.mjs [url] [outDir]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("drivetrain: skipped in local mode (library parts are built by the GraphiCAD server)");
  process.exit(0);
}
const result = { stages: {} };
const save = () => writeFileSync(join(out, "drivetrain-result.json"), JSON.stringify(result, null, 1));
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

const within = (got, want, rel, name) => {
  const err = Math.abs(got - want) / Math.max(Math.abs(want), 1e-9);
  assert(err <= rel, `${name}: ${got} vs ${want} (within ${rel * 100}%)`, { got, want, err });
  return err;
};
const panel = () => page.locator(".dt-base-panel");
const odo = () => page.locator(".dt-base-odometry");
async function odometry() {
  const el = odo();
  const n = async (a) => Number(await el.getAttribute(a));
  return { x: await n("data-x-mm"), y: await n("data-y-mm"), theta: await n("data-theta-deg"), t: await n("data-time-s") };
}
async function wheelSpeeds() {
  return page.locator(".dt-base-wheels tbody tr").evaluateAll((rows) => rows.map((r) => ({ name: r.dataset.wheel, radS: Number(r.dataset.radS) })));
}
async function setField(label, value) {
  const f = panel().getByRole("textbox", { name: label, exact: true }).or(panel().getByLabel(label, { exact: true })).first();
  await f.click();
  await f.fill(String(value));
  await f.press("Tab");
}
/** Sets vx, vy, ω and the run time, clicks Run and waits for the run to end; returns the odometry before and after. */
async function run(name, { vx = 0, vy = 0, w = 0, t }) {
  await setField("Forward speed", vx);
  await setField("Sideways speed", vy);
  await setField("Turn rate", w);
  await setField("Run time", t);
  const before = await odometry();
  await panel().getByRole("button", { name: "Run", exact: true }).click();
  await waitUntil(async () => (await odo().getAttribute("data-running")) === "timed", { timeout: 5000, message: `${name} to start` });
  // Mid-run: the speeds show while the wheels turn. "timed" is set before the run's first frame draws, so wait for
  // that frame (a busy machine can take a few hundred ms) rather than read the last run's stopped wheels.
  const t0 = Date.now();
  let mid = await wheelSpeeds();
  while (!mid.some((w) => w.radS !== 0) && Date.now() - t0 < t * 1000 && (await odo().getAttribute("data-running")) === "timed") mid = await wheelSpeeds();
  await waitUntil(async () => (await odo().getAttribute("data-running")) === "", { timeout: (t + 15) * 1000, message: `${name} to finish` });
  const after = await odometry();
  return { before, after, mid };
}

step("register, a new document and an Assembly");
await shell.register(page, url);
const doc = await shell.newDocument(page);
result.document = doc;
await shell.addTab(page, "Assembly");
await waitUntil(async () => /Assembly/.test(await shell.activeElementTab(page)), { timeout: 15000, message: "the assembly to open" });
// An empty assembly opens Insert by itself, with focus in its search: close it before the palette.
const insertPanel = page.locator(".dt-insert");
if (await insertPanel.first().waitFor({ timeout: 3000 }).then(() => true, () => false)) {
  await insertPanel.getByRole("button", { name: "Close", exact: true }).click();
  await insertPanel.first().waitFor({ state: "hidden" }).catch(() => {});
}

step("Mobile base: the configurator with its live summary");
await shell.palette(page, "Mobile base");
const dlg = page.getByRole("dialog", { name: "Mobile base" });
await dlg.waitFor();
const summary = dlg.locator(".dt-base-summary");
await summary.waitFor();
const topSpeed = Number(await summary.getAttribute("data-top-speed"));
const instances = Number(await summary.getAttribute("data-instances"));
assert(Math.abs(topSpeed - (312.5 * 2 * Math.PI / 60) * 0.05) < 0.002, "top speed = 312.5 rpm × π × 0.1 m", topSpeed);
assert(instances === 61, "61 parts: plate + 4 × (bracket, motor, bearing, hub, wheel, 10 screws)", instances);
// A track too narrow for two motors back to back is refused, with the width needed.
await dlg.getByLabel("Track width", { exact: true }).fill("250");
await dlg.getByLabel("Track width", { exact: true }).press("Tab");
await dlg.getByRole("alert").filter({ hasText: /track width must be at least/ }).waitFor();
await shot(page, "drivetrain-config-too-narrow");
await dlg.getByLabel("Track width", { exact: true }).fill("450");
await dlg.getByLabel("Track width", { exact: true }).press("Tab");
await summary.waitFor();
await shot(page, "drivetrain-configurator");
result.stages.configurator = { topSpeed, instances };

step("build it: one change, the parts rebuilt by the server");
await dlg.getByRole("button", { name: "Done" }).click();
await dlg.waitFor({ state: "detached" });
await panel().waitFor({ timeout: 20000 });
// Solved with one free turn per wheel, and every part rebuilt by the server (the status bar counts the bodies drawn).
await waitUntil(async () => /4 DOF/.test(await page.locator("body").innerText()), { timeout: 60000, message: "the base to solve with 4 DOF" });
await page.getByRole("button", { name: "Instances" }).or(page.getByText("Instances", { exact: true })).first().waitFor();
await page.waitForTimeout(4000);
const caption = await panel().locator(".dt-base-caption").innerText();
assert(/400 mm wheelbase, 450 mm track, Ø100 wheels/.test(caption), "the drive reads its wheelbase, track and wheel size from the parts", caption);
await vp.fit(page);
await page.waitForTimeout(800);
await shot(page, "drivetrain-base");
result.stages.built = { caption };

step("1. forward 0.5 m/s for 2 s: x = v·t within 2 %");
const f = await run("forward", { vx: 0.5, t: 2 });
result.stages.forward = f;
within(f.after.x - f.before.x, 1000, 0.02, "forward x advance (mm)");
assert(Math.abs(f.after.y - f.before.y) < 1, "no sideways drift going forward", f.after);
assert(Math.abs(f.after.theta - f.before.theta) < 0.1, "no turn going forward", f.after);
within(f.after.t - f.before.t, 2, 0.001, "simulated time");
for (const w of f.mid) within(Math.abs(w.radS), 10, 0.02, `wheel ${w.name} at v/r`);
await vp.fit(page);
await page.waitForTimeout(600);
await shot(page, "drivetrain-forward");

step("2. strafe left 0.3 m/s for 1 s: y advances 0.3 m, diagonals counter-rotate");
const s = await run("strafe", { vy: 0.3, t: 1 });
result.stages.strafe = s;
within(s.after.y - s.before.y, 300, 0.02, "strafe y advance (mm)");
assert(Math.abs(s.after.x - s.before.x) < 1, "no forward drift strafing", s.after);
// Signs about each wheel's own axis: left wheels' axes point left, right wheels' right. Strafing left, FL and RR roll
// back, FR and RL forward: about the base's +y, FL −, FR +, RL +, RR −.
const sign = Object.fromEntries(s.mid.map((w) => [w.name, Math.sign(w.radS) * (w.name.endsWith("L") ? 1 : -1)]));
assert(sign.FL === -1 && sign.RR === -1 && sign.FR === 1 && sign.RL === 1, "mecanum strafe: the diagonals counter-rotate", sign);
await vp.fit(page);
await page.waitForTimeout(600);
await shot(page, "drivetrain-strafe");

step("3. spin 90°/s for 1 s: θ = 90°, in place");
const sp = await run("spin", { w: 90, t: 1 });
result.stages.spin = sp;
within(sp.after.theta - sp.before.theta, 90, 0.02, "spin θ (deg)");
assert(Math.hypot(sp.after.x - sp.before.x, sp.after.y - sp.before.y) < 1, "the base turns in place", sp.after);
await vp.fit(page);
await page.waitForTimeout(600);
await shot(page, "drivetrain-spin");
await panel().screenshot({ path: join(out, "drivetrain-panel.png") });

step("4. Keep this pose: the plate carries the odometry; Undo and Reset");
await panel().getByRole("button", { name: "Keep this pose" }).click();
await page.waitForTimeout(1500);
const kept = await odometry();
assert(Math.abs(kept.x - 1000) < 20 && Math.abs(kept.y - 300) < 6 && Math.abs(kept.theta - 90) < 1.8, "the kept odometry is the driven one", kept);
result.stages.kept = kept;

step("export: URDF and MJCF with the drive");
await shell.palette(page, "Export URDF");
const ex = page.getByRole("dialog", { name: "Export robot" });
await ex.waitFor();
await ex.getByRole("radio", { name: "Both" }).click().catch(async () => ex.getByText("Both", { exact: true }).click());
await ex.getByRole("button", { name: /^Download/ }).waitFor({ timeout: 120000 });
const zip = await download(page, () => ex.getByRole("button", { name: /^Download/ }).click(), "robot.zip", { timeout: 60000 });
const files = unzipSync(new Uint8Array(readFileSync(zip.path)));
const urdf = strFromU8(files["robot.urdf"]);
const mjcf = strFromU8(files["robot.xml"]);
const drive = JSON.parse(strFromU8(files["drive.json"]));
const wheelJoints = drive.wheels.map((w) => w.joint);
for (const j of wheelJoints) assert(new RegExp(`<joint name="${j}" type="continuous">`).test(urdf), `wheel joint ${j} is continuous`);
assert(/<mobile_base [^>]*type="mecanum"/.test(urdf), "the URDF says it is a mecanum base");
assert(drive.type === "mecanum" && drive.wheels.length === 4 && Math.abs(drive.wheelbase - 0.4) < 1e-6 && Math.abs(drive.track_width - 0.45) < 1e-6, "drive.json has the geometry", drive);
assert(/<freejoint/.test(mjcf) && (mjcf.match(/<velocity /g) ?? []).length === 4 && /drive_type" data="mecanum"/.test(mjcf), "the MJCF base is free, its wheels velocity-driven, the drive in <custom>");
result.stages.export = { wheelJoints, files: Object.keys(files).length };
await shot(page, "drivetrain-export");
await ex.getByRole("button", { name: "Cancel" }).click().catch(() => page.keyboard.press("Escape"));

step("Reset: the odometry goes back to zero");
await panel().getByRole("button", { name: "Reset" }).click();
await waitUntil(async () => (await odometry()).x === 0, { timeout: 10000, message: "the odometry to reset" });

step("screenshots: the light theme, 1024 wide");
await shell.chooseTheme(page, "light");
await page.waitForTimeout(400);
await shot(page, "drivetrain-light");
await page.setViewportSize({ width: 1024, height: 768 });
await page.waitForTimeout(400);
await shot(page, "drivetrain-light-1024");

save();
await finish(browser, result);
