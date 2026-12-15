// E2E (R5-D): the SO-101 robot arm from STEP to URDF, through the UI as a
// robotics builder would do it:
//   1. Import SO101_Assembly.step (266 instances, 122 folders).
//   2. Group into links: review the proposal (7 links) and accept it.
//   3. Six joints with limits: right-click each servo horn, "Add joint on its
//      axis", click the servo it turns on, name it, set its limits, Done.
//   4. Drive every joint from the Joints panel (limits clamp), save three
//      named poses and play through them.
//   5. Interference over the whole arm.
//   6. Export URDF and check the zip (links, joints, limits, meshes).
// R6-B adds the robot workspace:
//   7. A joint's zero set at a pose (nothing moves) and a calibration offset.
//   8. Materials: a link in PLA at 30 % infill, the servos as bought parts of 55 g.
//   9. Drag the gripper with IK: the joints follow within their limits.
//  10. The reach envelope.
//  11. A 3-keyframe trajectory under a speed limit: played, collision-checked, exported as CSV and JSON.
//  12. URDF and MJCF with hulls and decimated meshes, read back: FK within 0.1 mm of the assembly at 5 random poses.
//  13. Ignored interference pairs survive a reload.
//  14. Assembly STEP export keeps the product structure.
// Also checks the Instances list at scale (windowed rows, folders, repeats,
// filter), the dock tabs (F21), the BOM's hardware lines (F30), and records
// clicks and seconds per stage, plus the arm in three poses in both themes.
// @e2e-modes: server
// @e2e-timeout: 1500
// Usage: node e2e/so101.mjs [url] [outDir] [serverLog]
// The STEP file is testdata/step/SO101_Assembly.step, or $SO101_STEP.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const STEP = process.env.SO101_STEP ?? join(here, "../../../testdata/step/SO101_Assembly.step");
const { url, out } = args();
const result = { stages: {}, timings: {} };

if (!(await shell.serverMode(url))) {
  console.log("so101: skipped in local mode (importing STEP needs the Thrivima server)");
  process.exit(0);
}
if (!existsSync(STEP)) {
  console.log(`so101: skipped, ${STEP} is missing (set SO101_STEP to the SO-101 assembly STEP file)`);
  process.exit(0);
}

// Importing 20 MB of STEP and driving 266 instances under a software GL takes longer than the usual 5 minutes.
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "1500000";
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

// Clicks and keystrokes per stage, counted the way a user would make them.
let clicks = 0;
let stageStart = Date.now();
const stage = (name) => {
  step(name);
  stageStart = Date.now();
  clicks = 0;
};
const endStage = (name, extra = {}) => {
  result.stages[name] = { clicks, seconds: Math.round((Date.now() - stageStart) / 100) / 10, ...extra };
  writeFileSync(join(out, "so101-result.json"), JSON.stringify(result, null, 1));
};
const click = async (loc, opts) => {
  clicks++;
  await loc.click(opts);
};

const canvas = () => page.locator(".dt-asm-canvas");
const statusText = () => page.locator(".dt-assembly .ui-statusbar, .dt-assembly footer").last().innerText().catch(() => "");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\（）]/g, "\\$&");
const row = (name) => page.locator(".dt-instances [data-instance]").filter({ has: page.locator(".dt-row-main", { hasText: new RegExp(`^\\s*${esc(name)}\\s*$`) }) }).first();
const filterBox = () => page.getByRole("textbox", { name: "Filter instances" });
const dockTab = (name) => page.getByRole("tab", { name: new RegExp(`^${name}`) });
const placedBoxes = () => page.locator(".dt-instances [data-instance]").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.instance, e.dataset.box])));

// Shared by the stages below.
const joint = (n) => page.locator(`.dt-joint`).filter({ has: page.locator(".dt-joint-name", { hasText: new RegExp(`^${n}$`) }) }).first();
const setJoint = async (n, v) => {
  const input = joint(n).locator("input");
  await input.fill(String(v));
  await input.press("Enter");
  clicks += 2;
  await page.waitForTimeout(400);
  return Number(await joint(n).getAttribute("data-value"));
};
const ip = page.locator(".dt-interference");

// SO101_DOC=<so101-doc.json from an earlier run> resumes at stage 7 on that run's document (imported, linked, jointed,
// with its poses and ignored pairs), so the robot-workspace stages can be rerun without the 10-minute import.
const RESUME = process.env.SO101_DOC ? JSON.parse(readFileSync(process.env.SO101_DOC, "utf8")) : null;
if (RESUME) {
  stage("resume on an earlier run's document");
  await page.goto(`${url}#/`);
  await page.evaluate(() => localStorage.setItem("graphicad.onboarded", "1"));
  await page.reload();
  await shell.signIn(page, RESUME.email, RESUME.password);
  await page.goto(RESUME.docUrl);
  await waitUntil(async () => (await canvas().getAttribute("data-placed").catch(() => null)) === "all", { timeout: 600000, interval: 500, message: "every instance placed in the view" });
  result.clashesAtHome = RESUME.clashesAtHome ?? null;
  endStage("resume");
} else {
// ---------------------------------------------------------------- 1. import
stage("1 import SO101_Assembly.step");
const who = await shell.register(page, url);
// The dashboard's Import button and the file chooser: two clicks; the chooser itself is the browser's.
clicks += 2;
await page.locator('input[type="file"]').first().setInputFiles({ name: "SO101_Assembly.step", mimeType: "application/octet-stream", buffer: readFileSync(STEP) });
const dlg = page.getByRole("dialog", { name: /Import file/ });
await dlg.getByRole("button", { name: /^Import$/ }).waitFor({ timeout: 300000 });
await click(dlg.getByRole("button", { name: /^Import$/ }));
await dlg.waitFor({ state: "detached", timeout: 600000 });
await waitUntil(async () => (await canvas().getAttribute("data-placed").catch(() => null)) === "all", { timeout: 600000, interval: 500, message: "every instance placed in the view" });
const rows0 = Number(await page.locator(".dt-instances ul[data-rows]").getAttribute("data-rows"));
const rendered0 = await page.locator(".dt-instances [data-row-key]").count();
result.list = { rows: rows0, rendered: rendered0 };
assert(/266/.test(await page.locator(".dt-instances .ui-panel-header").innerText()), "1: the Instances panel counts 266 instances");
assert(rows0 < 80, "F21: folders start closed and copies collapse, so 266 instances list in a few rows", rows0);
const repeat = await page.locator(".dt-instances [data-repeat]").evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
assert(repeat.some((t) => /Pan Head Screw .*×45/.test(t)), "F21: the 45 M3 screws are one repeat row ×45", repeat);
result.timings.solveMsImported = Number(await canvas().getAttribute("data-solve-ms"));
result.statusImported = await statusText();
await shot(page, "so101-01-imported");
endStage("1 import");

// ---------------------------------------------------------------- F21: the list and dock at scale
stage("F21 list, filter and dock tabs");
await click(filterBox());
await filterBox().fill("SG-ZIJI");
await page.waitForTimeout(300);
const filtered = await page.locator(".dt-instances [data-instance]").count();
assert(filtered === 6, "F21: typing filters the list (6 servo cases), opening their folders", filtered);
await click(page.locator(".dt-instances [data-instance]").first());
await click(page.locator(".dt-instances [data-instance]").nth(3), { modifiers: ["Shift"] });
const ranged = await page.locator(".dt-instances [data-instance].is-selected").count();
assert(ranged === 4, "F21: shift-click selects a range", ranged);
await click(page.locator(".dt-instances [data-instance]").nth(5), { modifiers: ["Control"] });
assert((await page.locator(".dt-instances [data-instance].is-selected").count()) === 5, "F21: ctrl-click adds one");
await filterBox().fill("");
await page.keyboard.press("Escape");
for (const t of ["Mates", "Joints", "Explode"]) {
  await click(dockTab(t));
  const h = await page.locator(".dt-asm-tabs [role=tabpanel]:not([hidden])").boundingBox();
  assert(h && h.height >= 120, `F21: the ${t} tab is reachable and at least 120 px high`, h);
}
await click(dockTab("Mates"));
endStage("F21 list");

// ---------------------------------------------------------------- 2. rigid groups
stage("2 group into links");
await click(page.getByRole("button", { name: "Group into links" }).first());
const review = page.locator(".dt-links-review");
await review.locator(".dt-link-row").first().waitFor({ timeout: 300000 });
const links = await review.locator(".dt-link-row").evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
result.links = links;
result.timings.contactMs = Number(await canvas().getAttribute("data-contact-ms"));
assert(links.length === 7, "2: Group into links proposes 7 links for the SO-101", links);
for (const n of ["Base_SO101", "Rotation_Pitch_SO101", "Upper_arm_SO101", "Under_arm_SO101", "Wrist_Roll_Pitch_SO100", "Wrist_Roll_Follower_SO101", "Moving_Jaw_SO101"]) {
  assert(links.some((l) => l.startsWith(n)), `2: a link named after ${n}`, links);
}
await shot(page, "so101-02-links-review");
await click(review.getByRole("button", { name: "Done" }));
await review.waitFor({ state: "detached" });
await waitUntil(async () => /36 DOF/.test(await statusText()), { timeout: 10000, message: "36 DOF once grouped" });
result.statusGrouped = await statusText();
assert(/7 bodies/.test(result.statusGrouped), "2: the solver sees 7 bodies", result.statusGrouped);
result.timings.solveMsGrouped = Number(await canvas().getAttribute("data-solve-ms"));
await shot(page, "so101-03-links");
endStage("2 group");

// ---------------------------------------------------------------- 3. joints
const JOINTS = [
  { name: "shoulder_pan", horn: "金属舵盘（驱动）", servo: "SG-ZIJI_15", min: -110, max: 110 },
  { name: "shoulder_lift", horn: "金属舵盘（驱动） (2)", servo: "SG-ZIJI_15 (2)", min: -100, max: 100 },
  { name: "elbow_flex", horn: "金属舵盘（驱动） (3)", servo: "SG-ZIJI_15 (3)", min: -96, max: 96 },
  { name: "wrist_flex", horn: "金属舵盘（驱动） (4)", servo: "SG-ZIJI_15 (4)", min: -95, max: 95 },
  { name: "wrist_roll", horn: "金属舵盘（驱动） (5)", servo: "SG-ZIJI_15 (5)", min: -157, max: 162 },
  { name: "gripper", horn: "金属舵盘（驱动） (6)", servo: "SG-ZIJI_15 (6)", min: -10, max: 100 },
];
stage("3 six joints with limits");
const boxesBefore = await placedBoxes();
const perJoint = [];
for (const [k, j] of JOINTS.entries()) {
  const c0 = clicks, t0 = Date.now();
  await filterBox().fill("驱动");
  await row(j.horn).click({ button: "right" });
  clicks++;
  await click(page.getByRole("menuitem", { name: "Add joint on its axis" }));
  const mate = page.locator(".dt-mate-dialog");
  await mate.waitFor();
  await filterBox().fill(j.servo.replace(/ \(\d\)$/, ""));
  await click(row(j.servo));
  await mate.getByRole("textbox", { name: "Mate name" }).fill(j.name);
  clicks++;
  await click(mate.getByRole("checkbox", { name: /Limits/ }));
  const [mn, mx] = await mate.locator(".dt-mate-limit-fields input").all();
  await mn.fill(String(j.min));
  await mx.fill(String(j.max));
  clicks += 2;
  await page.waitForTimeout(200);
  if (k === 0) await shot(page, "so101-04-joint-dialog");
  await click(mate.getByRole("button", { name: "Done" }));
  await mate.waitFor({ state: "detached" });
  await waitUntil(async () => new RegExp(`${36 - 5 * (k + 1)} DOF`).test(await statusText()), { timeout: 10000, message: `${36 - 5 * (k + 1)} DOF after ${j.name}` });
  perJoint.push({ joint: j.name, clicks: clicks - c0, seconds: (Date.now() - t0) / 1000 });
}
await filterBox().fill("");
const boxesAfter = await placedBoxes();
const moved = Object.keys(boxesBefore).filter((id) => boxesBefore[id] && boxesAfter[id] && boxesBefore[id] !== boxesAfter[id]);
assert(moved.length === 0, "3: as-built joints keep every part where it was", moved.slice(0, 5));
result.statusJointed = await statusText();
assert(/6 DOF/.test(result.statusJointed), "3: the arm has 6 DOF", result.statusJointed);
result.perJoint = perJoint;
endStage("3 joints", { perJoint });
// The document as the joints left it, for looking at it afterwards by hand.
writeFileSync(join(out, "so101-doc.json"), JSON.stringify({ email: who.email, password: who.password, docUrl: page.url() }));
if (process.env.SO101_STOP_AFTER === "joints") await finish(browser, result);

// F27: a link's own DOF (1: its joint) beside the DOF it has through the chain (the jaw rides on all six joints).
await filterBox().fill("Moving_Jaw");
const jawDof = await row("Moving_Jaw_SO101").locator(".dt-dof").evaluate((e) => ({ own: e.dataset.dof, chain: e.dataset.chainDof, text: e.textContent }));
result.jawDof = jawDof;
assert(jawDof.own === "1" && Number(jawDof.chain) >= 5, "F27: the jaw shows 1 DOF of its own; what it has through the chain (5 or 6, by pose) is in the tooltip", jawDof);
await filterBox().fill("");
// F26: mate labels can be hidden: only the selected mate's then.
await page.keyboard.press("Escape");
await shell.palette(page, "selected mate's labels");
await page.waitForTimeout(400);
// The mates drawing their triads and labels (data-mate-triads): the labels themselves only reach the DOM on the next frame.
const labels1 = Number(await canvas().getAttribute("data-mate-triads"));
await shell.palette(page, "Show every mate's labels");
await page.waitForTimeout(400);
const labels0 = Number(await canvas().getAttribute("data-mate-triads"));
result.mateLabels = { all: labels0, selectedOnly: labels1 };
assert(labels0 >= 6 && labels1 <= 1, "F26: mate labels show for every mate, or only for the selected one", result.mateLabels);

// ---------------------------------------------------------------- 4. drive, limits and poses
stage("4 drive the joints, save poses");
await click(dockTab("Joints"));
assert((await page.locator(".dt-joint").count()) === 6, "4: the Joints panel lists 6 joints");
const range = await joint("shoulder_pan").locator(".dt-joint-range").innerText();
assert(/−110° to 110°/.test(range), "F23: the joint shows its limits", range);
const over = await setJoint("shoulder_pan", 200);
assert(Math.abs(over - 110) < 0.6, "F23: driving past the limit stops at the limit", over);
const poseShots = [];
const savePose = async (name) => {
  await click(page.getByRole("button", { name: "Save pose" }));
  const field = page.getByRole("textbox", { name: "Pose name" });
  await field.waitFor();
  await field.fill(name);
  await field.press("Enter");
  clicks++;
};
await setJoint("shoulder_pan", 0);
await savePose("Home");
await shot(page, "so101-05-pose-home");
// Ready: reaching forward (the STEP file's pose, Home, is the arm folded down).
for (const [n, v] of [["shoulder_pan", 30], ["shoulder_lift", 40], ["elbow_flex", -50], ["wrist_flex", 30], ["wrist_roll", 90], ["gripper", 40]]) {
  const got = await setJoint(n, v);
  assert(Math.abs(got - v) < 1, `4: ${n} drives to ${v}°`, got);
}
await savePose("Ready");
poseShots.push("ready");
// Upright: standing up.
for (const [n, v] of [["shoulder_pan", -45], ["shoulder_lift", 60], ["elbow_flex", -70], ["wrist_flex", -50], ["wrist_roll", 0], ["gripper", 0]]) await setJoint(n, v);
await savePose("Upright");
const poses = await page.locator(".dt-pose").allInnerTexts();
assert(poses.length === 3 && /Home/.test(poses[0]) && /Ready/.test(poses[1]) && /Upright/.test(poses[2]), "4: three named poses are saved in the document", poses);
await click(page.locator(".dt-pose").filter({ hasText: "Home" }).getByRole("button").first());
await waitUntil(async () => Math.abs(Number(await joint("elbow_flex").getAttribute("data-value"))) < 1, { timeout: 90000, message: "Go to Home" });
const t0Play = Date.now();
await click(page.getByRole("button", { name: "Play all" }));
await page.getByRole("button", { name: "Stop" }).waitFor({ timeout: 10000 }).catch(() => {});
await waitUntil(async () => (await page.getByRole("button", { name: "Play all" }).count()) > 0, { timeout: 180000, message: "Play all to finish" });
result.timings.playAllS = (Date.now() - t0Play) / 1000;
assert(Math.abs(Number(await joint("elbow_flex").getAttribute("data-value")) + 70) < 1.5, "4: Play all ends on the last pose (Upright)", await joint("elbow_flex").getAttribute("data-value"));
endStage("4 drive");

// Three poses, both themes: the arm as a user would show it.
for (const theme of ["dark", "light"]) {
  await shell.chooseTheme(page, theme);
  for (const pose of ["Home", "Ready", "Upright"]) {
    await page.locator(".dt-pose").filter({ hasText: pose }).getByRole("button").first().click();
    await page.waitForTimeout(2600);
    await page.keyboard.press("f").catch(() => {});
    await page.waitForTimeout(500);
    await shot(page, `so101-pose-${pose.toLowerCase()}-${theme}`);
  }
}
await shell.chooseTheme(page, "dark");

// ---------------------------------------------------------------- 5. interference
stage("5 interference");
// At Home (the pose of the STEP file) the only overlaps are inside the servos, modelled that way: set them aside, then
// check the Ready pose for what driving the joints made clash.
await page.keyboard.press("Escape");
await page.locator(".dt-pose").filter({ hasText: "Home" }).getByRole("button").first().click();
await page.waitForTimeout(2600);
await click(page.getByRole("button", { name: "Interference" }).first());
await ip.waitFor();
const clashResult = async () => {
  await waitUntil(async () => (await ip.locator(".dt-clash-list, .dt-clash-none").count()) > 0 && !(await ip.getByText(/^Checking/).count()), { timeout: 300000, message: "the interference result" });
  return ip.locator(".dt-clash").allInnerTexts();
};
const atHome = await clashResult();
result.clashesAtHome = atHome.length;
writeFileSync(join(out, "so101-doc.json"), JSON.stringify({ email: who.email, password: who.password, docUrl: page.url(), clashesAtHome: atHome.length }));
result.timings.interferenceHome = await ip.locator(".dt-links-note").last().innerText();
await shot(page, "so101-06-interference-home");
if (atHome.length) await click(ip.getByRole("button", { name: /^Ignore these/ }));
await click(page.locator(".dt-pose").filter({ hasText: "Ready" }).getByRole("button").first());
await page.waitForTimeout(2600);
await click(ip.getByRole("button", { name: "Check again" }));
await page.waitForTimeout(300);
const clashes = await clashResult();
result.clashes = clashes.slice(0, 10);
result.timings.interference = await ip.locator(".dt-links-note").last().innerText();
if (clashes.length) {
  await click(ip.locator(".dt-clash .dt-row-main").first());
  await page.waitForTimeout(800);
  const v = await canvas().getAttribute("data-highlights");
  assert(/select:body:/.test(v ?? "") && /select-2:body:/.test(v ?? ""), "F24: clicking a clash highlights its pair", v);
}
await shot(page, "so101-06-interference");
await click(ip.getByRole("button", { name: "Done" }));
endStage("5 interference", { clashes: clashes.length });

// ---------------------------------------------------------------- 6. URDF
stage("6 export URDF");
await click(page.getByRole("button", { name: /^Export/ }).first());
await click(page.getByRole("menuitem", { name: /URDF/ }));
const ud = page.locator(".dt-urdf");
await ud.waitFor();
await ud.getByRole("button", { name: /^Download/ }).waitFor({ timeout: 120000 });
result.urdfDialog = await ud.innerText();
assert(/structural check/.test(result.urdfDialog), "6: the URDF passes the structural check", result.urdfDialog);
await shot(page, "so101-07-urdf");
const { path: zipPath } = await download(page, () => click(ud.getByRole("button", { name: /^Download/ })), "so101_robot.zip", { timeout: 120000 });
const files = unzipSync(readFileSync(zipPath));
const urdf = strFromU8(files["robot.urdf"]);
writeFileSync(join(out, "robot.urdf"), urdf);
const jointsX = [...urdf.matchAll(/<joint name="([^"]+)" type="([^"]+)"/g)].map((m) => [m[1], m[2]]);
const linksX = [...urdf.matchAll(/<link name="([^"]+)"/g)].map((m) => m[1]);
const meshes = Object.keys(files).filter((f) => f.startsWith("meshes/"));
result.urdf = { links: linksX, joints: jointsX, meshes: meshes.length, bytes: readFileSync(zipPath).length };
assert(linksX.length === 7 && meshes.length === 7, "6: 7 links, one mesh each", result.urdf);
assert(JOINTS.every((j) => jointsX.some(([n, t]) => n === j.name && t === "revolute")), "6: the six named revolute joints", jointsX);
assert(/<limit lower="-1.9198[0-9]*" upper="1.9198/.test(urdf), "6: shoulder_pan's limits in radians (±110°)", urdf.match(/<limit[^>]*>/)?.[0]);
await click(ud.getByRole("button", { name: "Done" }));
endStage("6 urdf");

}
// ---------------------------------------------------------------- 7. joint zeros and calibration (R6-B)
stage("7 joint zeros and calibration");
await click(dockTab("Joints"));
await click(page.locator(".dt-pose").filter({ hasText: "Home" }).getByRole("button").first());
await waitUntil(async () => Math.abs(Number(await joint("elbow_flex").getAttribute("data-value"))) < 1, { timeout: 90000, message: "Go to Home" });
// Lift the shoulder 12° and make that its zero: nothing moves, the joint reads 0, Ready still goes where it went.
await setJoint("shoulder_lift", 12);
const boxesZ0 = await placedBoxes();
const readyBefore = await page.locator(".dt-pose").filter({ hasText: "Ready" }).getAttribute("data-pose-id");
await click(joint("shoulder_lift").getByRole("button", { name: /^Zero and calibration of shoulder_lift/ }));
const zp = page.locator(".dt-zero");
await zp.waitFor();
await shot(page, "so101-10-zero-popover");
await click(zp.getByRole("button", { name: "Set this pose as zero" }));
await waitUntil(async () => Math.abs(Number(await joint("shoulder_lift").getAttribute("data-value"))) < 0.05, { timeout: 15000, message: "shoulder_lift reads 0 at its new zero" });
const boxesZ1 = await placedBoxes();
const movedZ = Object.keys(boxesZ0).filter((id) => boxesZ0[id] && boxesZ1[id] && boxesZ0[id] !== boxesZ1[id]);
assert(movedZ.length === 0, "7: setting a zero moves nothing", movedZ.slice(0, 5));
assert(/−100° to 100°/.test(await joint("shoulder_lift").locator(".dt-joint-range").innerText()), "7: the limits keep their numbers around the new zero");
// Calibration: what the real servo reads at this zero, kept on the joint and added to exported trajectories.
await click(joint("shoulder_pan").getByRole("button", { name: /^Zero and calibration of shoulder_pan/ }));
const cal = page.getByRole("textbox", { name: "Calibration offset of shoulder_pan" }).or(page.getByLabel("Calibration offset of shoulder_pan")).first();
await cal.fill("2");
await cal.press("Enter");
await page.keyboard.press("Escape");
await waitUntil(async () => (await joint("shoulder_pan").getAttribute("data-calibration")) === "2", { timeout: 10000, message: "shoulder_pan keeps its calibration offset" });
result.zeros = { readyPose: readyBefore, lift: await joint("shoulder_lift").getAttribute("data-value"), panCalibration: 2 };
endStage("7 zeros");

// ---------------------------------------------------------------- 8. materials on parts and links
stage("8 materials");
await click(dockTab("Mates"));
const linkRow = page.locator(".dt-group-row").filter({ hasText: "Upper_arm_SO101" }).first();
await linkRow.click({ button: "right" });
clicks++;
await click(page.getByRole("menuitem", { name: "Set material of the link…" }));
const mp = page.locator(".dt-material");
await mp.waitFor();
await click(mp.getByRole("combobox", { name: "Material" }));
await click(page.getByRole("option", { name: "PLA", exact: true }));
await mp.getByLabel("Infill").fill("30");
clicks++;
await shot(page, "so101-11-material-link");
await click(mp.getByRole("button", { name: /^Apply to/ }));
await waitUntil(async () => /PLA 30 %/.test(await mp.locator("tbody").innerText()), { timeout: 15000, message: "the link's parts are PLA at 30 % infill" });
await click(mp.getByRole("button", { name: "Done" }));
// The six servos are bought parts of 55 g.
await filterBox().fill("SG-ZIJI");
await page.waitForTimeout(300);
// Grouped into links, the filtered list shows each servo under its link: ctrl-click the six servo rows.
await click(page.locator(".dt-instances [data-instance] .dt-row-main").first());
for (let k = 1; k < 6; k++) await click(page.locator(".dt-instances [data-instance] .dt-row-main").nth(k), { modifiers: ["Control"] });
await page.locator(".dt-instances [data-instance].is-selected").first().click({ button: "right" });
clicks++;
await click(page.getByRole("menuitem", { name: /^Set material of 6 parts/ }));
await mp.waitFor();
await click(mp.getByRole("combobox", { name: "Material" }));
await click(page.getByRole("option", { name: /Bought part/ }));
await mp.getByLabel("Mass of each part").fill("55");
clicks++;
await click(mp.getByRole("button", { name: /^Apply to/ }));
await waitUntil(async () => /55(\.0)? g/.test(await mp.locator("tbody").innerText()), { timeout: 15000, message: "the servos weigh 55 g each" });
result.materials = await mp.locator("tbody").innerText();
await click(mp.getByRole("button", { name: "Done" }));
await filterBox().fill("");
await page.keyboard.press("Escape");
endStage("8 materials");

// ---------------------------------------------------------------- 9. drag the gripper with IK
stage("9 IK drag");
await click(dockTab("Joints"));
await click(page.locator(".dt-pose").filter({ hasText: "Ready" }).getByRole("button").first());
await page.waitForTimeout(2600);
await click(page.getByRole("button", { name: "Drag tool" }).first());
await waitUntil(async () => !!(await canvas().getAttribute("data-tool-screen")), { timeout: 10000, message: "the tool on screen" });
const jointValues = async () => Object.fromEntries(await page.locator(".dt-joint").evaluateAll((els) => els.map((e) => [e.querySelector(".dt-joint-name").textContent, Number(e.dataset.value)])));
const before = await jointValues();
const toolAt0 = (await canvas().getAttribute("data-tool-at")).split(",").map(Number);
const [sx, sy] = (await canvas().getAttribute("data-tool-screen")).split(",").map(Number);
const cb = await canvas().boundingBox();
await page.mouse.move(cb.x + sx, cb.y + sy);
await page.mouse.down();
clicks++;
for (let k = 1; k <= 8; k++) {
  await page.mouse.move(cb.x + sx - 9 * k, cb.y + sy - 6 * k);
  await page.waitForTimeout(150);
  if (k === 5) await shot(page, "so101-12-ik-drag-dark");
}
const midStatus = await statusText();
await page.mouse.up();
await page.waitForTimeout(800);
const after = await jointValues();
const ikError = Number(await canvas().getAttribute("data-ik-error"));
const toolAt1 = (await canvas().getAttribute("data-tool-at")).split(",").map(Number);
result.ik = { before, after, ikError, midStatus, toolMovedMm: Math.hypot(...toolAt1.map((v, k) => v - toolAt0[k])) };
assert(Object.keys(after).some((n) => Math.abs(after[n] - before[n]) > 0.5), "9: dragging the gripper turns the joints", result.ik);
assert(ikError < 1, "9: the gripper reaches the dragged-to target (IK within 1 mm)", result.ik);
assert(Math.abs(after.gripper - before.gripper) < 0.01, "9: the gripper's own joint is left alone", result.ik);
for (const [n, lim] of Object.entries({ shoulder_pan: 110, shoulder_lift: 100, elbow_flex: 96, wrist_flex: 95 })) assert(Math.abs(after[n]) <= lim + 0.01, `9: ${n} stays within its limits`, after[n]);
assert(result.ik.toolMovedMm > 5, "9: the tool moved", result.ik);
// The same in the light theme, for the screenshot.
await shell.chooseTheme(page, "light");
await page.waitForTimeout(500);
const [lx, ly] = (await canvas().getAttribute("data-tool-screen")).split(",").map(Number);
await page.mouse.move(cb.x + lx, cb.y + ly);
await page.mouse.down();
for (let k = 1; k <= 5; k++) {
  await page.mouse.move(cb.x + lx + 7 * k, cb.y + ly + 4 * k);
  await page.waitForTimeout(150);
}
await shot(page, "so101-12-ik-drag-light");
await page.mouse.up();
await shell.chooseTheme(page, "dark");
await page.keyboard.press("Escape");
endStage("9 ik");

// ---------------------------------------------------------------- 10. reach envelope
stage("10 reach envelope");
await click(page.getByRole("button", { name: "Reach" }).first());
await waitUntil(async () => /Reach of .*: \d+ mm/.test(await page.locator(".dt-assembly .ui-statusbar").innerText()), { timeout: 30000, message: "the reach envelope" });
result.reach = (await page.locator(".dt-assembly .ui-statusbar").innerText()).match(/Reach of [^\n]*/)?.[0];
await page.keyboard.press("f");
await page.waitForTimeout(800);
await shot(page, "so101-13-reach-dark");
await shell.chooseTheme(page, "light");
await page.waitForTimeout(800);
await shot(page, "so101-13-reach-light");
await shell.chooseTheme(page, "dark");
await click(page.getByRole("button", { name: "Reach" }).first());
endStage("10 reach");

// ---------------------------------------------------------------- 11. a three-keyframe trajectory, checked and exported
stage("11 trajectory");
await click(page.getByRole("button", { name: "Trajectory" }).first());
const tp = page.locator(".dt-trajectory");
await tp.waitFor();
await click(page.locator(".dt-pose").filter({ hasText: "Home" }).getByRole("button").first());
await page.waitForTimeout(2600);
await waitUntil(async () => (await tp.getByRole("button", { name: /New trajectory/ }).count()) + (await tp.locator(".dt-keyframe").count()) > 0, { timeout: 10000, message: "the trajectory panel's content" });
await page.waitForTimeout(500);
if (!(await tp.locator(".dt-keyframe").count())) await click(tp.getByRole("button", { name: /New trajectory/ }));
else {
  // A resumed document keeps the last run's trajectory: start it over from Home.
  while (await tp.locator(".dt-keyframe").count()) await tp.locator(".dt-keyframe").first().getByRole("button", { name: /^Delete keyframe/ }).click();
  await click(tp.getByRole("button", { name: "Add current pose" }));
}
await click(page.locator(".dt-pose").filter({ hasText: "Ready" }).getByRole("button").first());
await page.waitForTimeout(2600);
await click(tp.getByRole("button", { name: "Add current pose" }));
await click(tp.getByRole("combobox", { name: "Add a saved pose" }));
await click(page.getByRole("option", { name: "Upright" }));
await waitUntil(async () => (await tp.locator(".dt-keyframe").count()) === 3, { timeout: 10000, message: "three keyframes" });
const speed = tp.getByLabel("Speed limit");
await speed.fill("90");
// Tab commits the field; Enter would also press the panel's Done (FloatingPanel: Enter means Done).
await speed.press("Tab");
clicks++;
const times = await tp.locator(".dt-keyframe .dt-meta").allInnerTexts();
result.trajectory = { keyframes: times };
await click(tp.getByRole("button", { name: "Play the trajectory" }));
await waitUntil(async () => (await tp.getByRole("button", { name: "Play the trajectory" }).count()) > 0, { timeout: 180000, message: "the trajectory to finish playing" });
const tEnd = await tp.locator(".dt-traj-time").getAttribute("data-time");
result.trajectory.played = tEnd;
assert(Math.abs(Number(await joint("elbow_flex").getAttribute("data-value")) + 70) < 1.5, "11: the trajectory ends on its last keyframe (Upright)", await joint("elbow_flex").getAttribute("data-value"));
await shot(page, "so101-14-trajectory-dark");
await shell.chooseTheme(page, "light");
await page.waitForTimeout(500);
await shot(page, "so101-14-trajectory-light");
await shell.chooseTheme(page, "dark");
await click(tp.getByRole("button", { name: "Check collisions" }));
await waitUntil(async () => (await tp.locator(".dt-clash-list, .dt-clash-none").count()) > 0, { timeout: 600000, interval: 1000, message: "the collision check along the trajectory" });
result.trajectory.collisions = await tp.locator(".dt-clash-list, .dt-clash-none").first().innerText();
await shot(page, "so101-15-trajectory-collisions");
const csv = await download(page, () => click(tp.getByRole("button", { name: "CSV" })), "so101_trajectory.csv");
const csvText = readFileSync(csv.path, "utf8").trim().split("\n");
assert(csvText[0] === "time_s,shoulder_pan_deg,shoulder_lift_deg,elbow_flex_deg,wrist_flex_deg,wrist_roll_deg,gripper_deg" || /^time_s,(\w+_deg,){5}\w+_deg$/.test(csvText[0]), "11: the CSV names every joint in degrees", csvText[0]);
const json = await download(page, () => click(tp.getByRole("button", { name: "JSON" })), "so101_trajectory.json");
const traj = JSON.parse(readFileSync(json.path, "utf8"));
assert(traj.joint_names.length === 6 && traj.points.length === csvText.length - 1, "11: the JSON trajectory has the same frames as the CSV", { names: traj.joint_names, points: traj.points.length, rows: csvText.length - 1 });
const peak = Math.max(...traj.points.flatMap((p) => p.velocities.map((v) => Math.abs(v)))) * 180 / Math.PI;
result.trajectory.frames = traj.points.length;
result.trajectory.peakDegPerS = Math.round(peak * 10) / 10;
assert(peak <= 90.5, "11: no joint goes faster than the 90°/s speed limit", peak);
await click(tp.getByRole("button", { name: "Done" }));
endStage("11 trajectory");

// ---------------------------------------------------------------- 12. URDF and MJCF, read back and checked against the assembly
stage("12 robot export round trip");
await click(page.getByRole("button", { name: /^Export/ }).first());
await click(page.getByRole("menuitem", { name: /MJCF/ }));
const rd = page.locator(".dt-urdf");
await rd.waitFor();
await click(rd.getByRole("radio", { name: "Both" }));
await click(rd.getByRole("combobox", { name: "Collision geometry" }));
await click(page.getByRole("option", { name: "Convex hulls" }));
await click(rd.getByRole("combobox", { name: "Visual mesh detail" }));
await click(page.getByRole("option", { name: /^Medium/ }));
await waitUntil(async () => (await rd.locator(".dt-roundtrip").getAttribute("data-mjcf-mm")) != null, { timeout: 300000, interval: 500, message: "the round-trip check" });
const rt = { urdfMm: Number(await rd.locator(".dt-roundtrip").getAttribute("data-urdf-mm")), mjcfMm: Number(await rd.locator(".dt-roundtrip").getAttribute("data-mjcf-mm")), text: await rd.locator(".dt-roundtrip").innerText() };
result.roundTrip = rt;
assert(rt.urdfMm < 0.1 && rt.mjcfMm < 0.1, "12: read back, URDF and MJCF move like the assembly within 0.1 mm at 5 random poses", rt);
result.massesG = await rd.locator("tbody tr").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.urdfLink, Number(e.dataset.massG)])));
await shot(page, "so101-16-robot-export");
const { path: zip2 } = await download(page, () => click(rd.getByRole("button", { name: /^Download/ })), "so101_robot_both.zip", { timeout: 120000 });
const files2 = unzipSync(readFileSync(zip2));
const names2 = Object.keys(files2);
result.robotZip = { files: names2.length, hulls: names2.filter((n) => /_hull\d+\.stl$/.test(n)).length, bytes: readFileSync(zip2).length };
assert(names2.includes("robot.urdf") && names2.includes("robot.xml") && result.robotZip.hulls >= 7, "12: the zip has the URDF, the MJCF and convex hulls", result.robotZip);
writeFileSync(join(out, "robot.xml"), strFromU8(files2["robot.xml"]));
await click(rd.getByRole("button", { name: "Done" }));
endStage("12 round trip");

// ---------------------------------------------------------------- 13. ignored interference pairs stay in the document
stage("13 ignored pairs persist");
await page.reload();
await waitUntil(async () => (await canvas().getAttribute("data-placed").catch(() => null)) === "all", { timeout: 600000, interval: 500, message: "the arm placed again" });
await click(page.getByRole("button", { name: "Interference" }).first());
await ip.waitFor();
await waitUntil(async () => (await ip.locator(".dt-clash-list, .dt-clash-none").count()) > 0 && !(await ip.getByText(/^Checking/).count()), { timeout: 300000, message: "the interference result after reload" });
const showIgnored = await ip.getByRole("button", { name: /^Show \d+ ignored/ }).innerText().catch(() => "");
result.ignoredAfterReload = showIgnored;
assert(result.clashesAtHome == null ? Number(showIgnored.match(/\d+/)?.[0] ?? 0) > 0 : Number(showIgnored.match(/\d+/)?.[0] ?? 0) === result.clashesAtHome, "13: the pairs set aside are still set aside after a reload", { showIgnored, atHome: result.clashesAtHome });
await click(ip.getByRole("button", { name: "Done" }));
endStage("13 ignores");

// ---------------------------------------------------------------- 14. assembly STEP with its product structure
stage("14 assembly STEP");
const stepFile = await shell.headerExport(page, /STEP \(assembly\)/, "so101_assembly.step");
const stepText = readFileSync(stepFile.path, "latin1");
const nauo = (stepText.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE/g) ?? []).length;
const products = (stepText.match(/=\s*PRODUCT\s*\(/g) ?? []).length;
result.step = { bytes: stepFile.bytes, placements: nauo, products };
assert(nauo >= 266, "14: every instance is placed in the STEP product structure", result.step);
assert(products < nauo, "14: repeated parts share one product", result.step);
endStage("14 step");

// ---------------------------------------------------------------- F25: a belt relation from pulley teeth
stage("F25 belt relation");
await click(page.getByRole("button", { name: "Relation" }).first());
const rel = page.getByRole("dialog", { name: "Add relation" });
await rel.waitFor();
await click(rel.getByRole("combobox").first());
await click(page.getByRole("option", { name: "Belt or chain" }));
const combos = rel.getByRole("combobox");
await click(combos.nth(1));
await click(page.getByRole("option", { name: "shoulder_pan" }));
await click(combos.nth(2));
await click(page.getByRole("option", { name: "wrist_roll" }));
await rel.getByRole("spinbutton", { name: /Driver teeth/ }).or(rel.getByLabel("Driver teeth")).first().fill("20");
await rel.getByRole("spinbutton", { name: /Driven teeth/ }).or(rel.getByLabel("Driven teeth")).first().fill("40");
await shot(page, "so101-09-belt");
await click(rel.getByRole("button", { name: "Add relation" }));
await click(dockTab("Mates"));
const relRow = await page.locator(".dt-relation").first().innerText();
assert(/Belt or chain relation/.test(relRow) && /20:40 teeth/.test(relRow), "F25: the belt relation lists its pulleys", relRow);
await click(dockTab("Joints"));
const roll0 = Number(await joint("wrist_roll").getAttribute("data-value"));
const pan0 = Number(await joint("shoulder_pan").getAttribute("data-value"));
await setJoint("shoulder_pan", pan0 + 20);
await page.waitForTimeout(400);
const roll1 = Number(await joint("wrist_roll").getAttribute("data-value"));
result.belt = { pan0, roll0, roll1 };
assert(Math.abs(roll1 - roll0 - 10) < 1, "F25: 20:40 teeth turn the driven joint half as far, the same way", result.belt);
await page.keyboard.press("Control+z");
await page.keyboard.press("Control+z");
endStage("F25 belt");

// ---------------------------------------------------------------- F30: hardware in the BOM
stage("F30 hardware in the BOM");
await shell.addTab(page, "Bill of materials");
await page.locator(".bom-table").waitFor({ timeout: 30000 });
const hw = await page.locator(".bom-table tbody tr").filter({ hasText: /M3 × 6 pan head screw/ }).first().innerText().catch(() => "");
assert(/Hardware/.test(hw) && /\b45\b/.test(hw), "F30: the M3 × 6 screws are one hardware line of 45", hw);
await shot(page, "so101-08-bom");
endStage("F30 bom");

writeFileSync(join(out, "so101-result.json"), JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
await finish(browser, result);
