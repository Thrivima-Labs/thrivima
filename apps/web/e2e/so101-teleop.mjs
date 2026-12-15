// E2E (R7-J): SO-101 leader → follower teleoperation through the UI.
//   0. Setup through MCP (lib/so101Build.mjs): both arms from the official part files, and matching "Rest" and
//      "Ready" poses on each.
//   1. The UI path for the leader-only parts, timed and counted: Insert from file… (trigger, servo), then "Add joint on
//      its axis" on the trigger, as so101.mjs does on the servo horns.
//   2. Pair from the leader's Teleop tab; off says why; on again.
//   3. Each leader joint moved with its slider, once with the IK drag: the follower moves beside the leader, and every
//      follower joint = clamp(gain × leader + offset) within 1e-6.
//   4. Calibrate "offset at a matching pose" and "two matching poses" in the dialog; each is one undo.
//   5. A clamp: an offset pushes wrist_flex past 95°; the row and the view say so.
//   6. Record while driving, then play the recording in the follower's Trajectory.
//   7. The same leader values through the UI and through drive_leader give the same follower within 1e-6.
//   8. Screenshots: both arms at three poses, the Teleop panel, the calibration dialog and the clamp, both themes,
//      1440 and 1024 wide.
// @e2e-modes: server
// @e2e-timeout: 1500
// Usage: node e2e/so101-teleop.mjs [url] [outDir] [serverLog]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { axeScan } from "./lib/axe.mjs";
import { buildSo101, FOLLOWER_TAB, LEADER_TAB, partsPresent, SO101_DIR } from "./lib/so101Build.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  // The arms come from STEP files, which only a server imports. Teleop itself runs in the browser (local mode pairs
  // any two local assemblies the same way); this script needs the SO-101.
  console.log("so101-teleop: skipped in local mode (importing the SO-101's STEP files needs the Thrivima server)");
  process.exit(0);
}
if (!partsPresent()) {
  console.log("so101-teleop: skipped, the SO-101 part files are missing (testdata/step/so101)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "1500000";
const result = { stages: {} };
const save = () => writeFileSync(join(out, "so101-teleop-result.json"), JSON.stringify(result, null, 1));
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const canvas = page.locator(".dt-asm-canvas");
const NAMES = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"];
const parse = (s) => Object.fromEntries((s ?? "").split(";").filter(Boolean).map((kv) => { const [k, v] = kv.split("="); return [k, Number(v)]; }));
const readTeleop = async () => ({
  leader: parse(await canvas.getAttribute("data-teleop-leader")),
  follower: parse(await canvas.getAttribute("data-teleop-follower")),
  target: parse(await canvas.getAttribute("data-teleop-target")),
  clamped: (await canvas.getAttribute("data-teleop-clamped")) ?? "",
});
const panel = page.locator(".dt-teleop");
const mapping = async () => Object.fromEntries(await panel.locator(".dt-teleop-row").evaluateAll((els) => els.map((e) => [e.dataset.leaderJoint, { gain: Number(e.dataset.gain), offset: Number(e.dataset.offset), invert: e.dataset.invert === "1", clamped: e.dataset.clamped ?? null }])));
/** follower = clamp(gain × leader + offset): the worst error over every joint, given the follower's limits. */
const LIMITS = { shoulder_pan: [-110, 110], shoulder_lift: [-100, 100], elbow_flex: [-96.83, 96.83], wrist_flex: [-95, 95], wrist_roll: [-157.21, 162.79], gripper: [-10, 100] };
const formulaError = (t, m) => Math.max(...NAMES.map((n) => {
  const g = m[n].invert ? -m[n].gain : m[n].gain;
  const want = Math.min(LIMITS[n][1], Math.max(LIMITS[n][0], g * t.leader[n] + m[n].offset));
  return Math.max(Math.abs(t.target[n] - want), Math.abs(t.follower[n] - want));
}));
let clicks = 0;
let t0 = Date.now();
const stage = (name) => {
  step(name);
  t0 = Date.now();
  clicks = 0;
};
const endStage = (name, extra = {}) => {
  result.stages[name] = { clicks, seconds: Math.round((Date.now() - t0) / 100) / 10, ...extra };
  save();
};
const click = async (loc, opts) => {
  clicks++;
  await loc.click(opts);
};
const dockTab = (name) => page.getByRole("tab", { name: new RegExp(`^${name}`) });
const joint = (n) => page.locator(".dt-joint").filter({ has: page.locator(".dt-joint-name", { hasText: new RegExp(`^${n}$`) }) }).first();
const row = (n) => page.locator(".dt-instances [data-instance]").filter({ has: page.locator(".dt-row-main", { hasText: new RegExp(`^\\s*${n}\\s*$`) }) }).first();
const placed = () => waitUntil(async () => (await canvas.getAttribute("data-placed").catch(() => null)) === "all", { timeout: 300000, interval: 500, message: "every instance placed" });

// ---------------------------------------------------------------- 0. setup through MCP
stage("0 setup: both arms through MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const built = await buildSo101(mcp);
const doc = built.doc;
const on = (a = {}) => ({ document_id: doc, ...a });
const ready = { shoulder_pan: 20, shoulder_lift: -30, elbow_flex: 30, wrist_flex: 10, wrist_roll: 30 };
for (const [tab, grip] of [[built.tabs.leader, 45], [built.tabs.follower, -10]]) {
  await mcp.call("save_pose", on({ tab, name: "Rest" }));
  await mcp.call("save_pose", on({ tab, name: "Ready", joints: { ...ready, gripper: grip } }));
}
// A second document for the UI import path: one empty assembly.
const doc2 = (await mcp.call("create_document", { name: "SO-101 leader parts (UI)", template: "blank" })).document.id;
await mcp.call("create_tab", { document_id: doc2, type: "assembly", name: "Leader gripper" });
endStage("0 setup", { mcpCalls: built.calls, mcpSeconds: built.seconds });

// ---------------------------------------------------------------- 1. the UI path for the leader-only parts
stage("1 UI: import the leader's trigger and servo, then its joint");
await shell.openDocument(page, url, doc2);
await shell.openElementTab(page, "Leader gripper");
for (const file of ["STS3215_03a.step", "Trigger_SO101.step"]) {
  await click(page.getByRole("button", { name: "Insert", exact: true }).first());
  await click(page.locator(".dt-insert").getByRole("button", { name: /Insert from file/ }));
  const ins = page.getByRole("dialog", { name: /Insert from file/ });
  await ins.waitFor();
  clicks++;
  await ins.locator('input[type="file"]').setInputFiles(join(SO101_DIR, file));
  await ins.getByRole("button", { name: /^Insert$/ }).waitFor({ timeout: 120000 });
  await click(ins.getByRole("button", { name: /^Insert$/ }));
  await ins.waitFor({ state: "detached", timeout: 120000 });
}
await placed();
const importSeconds = Math.round((Date.now() - t0) / 100) / 10;
const importClicks = clicks;
await row("Trigger_SO101").click({ button: "right" });
clicks++;
const axisItem = page.getByRole("menuitem", { name: "Add joint on its axis" });
const hasAxis = (await axisItem.count()) > 0;
assert(hasAxis, "1: the trigger offers \"Add joint on its axis\" (its pivot bore)");
if (hasAxis) {
  await click(axisItem);
  const mate = page.locator(".dt-mate-dialog");
  await mate.waitFor();
  await click(row("STS3215_03a"));
  await mate.getByRole("textbox", { name: "Mate name" }).fill("gripper");
  clicks++;
  await click(mate.getByRole("checkbox", { name: /Limits/ }));
  const [mn, mx] = await mate.locator(".dt-mate-limit-fields input").all();
  await mn.fill("0");
  await mx.fill("45");
  clicks += 2;
  await shot(page, "so101-teleop-01-ui-trigger-joint");
  await click(mate.getByRole("button", { name: "Done" }));
  await mate.waitFor({ state: "detached" });
  await dockTab("Joints").click();
  await waitUntil(async () => (await page.locator(".dt-joint").count()) === 1, { timeout: 15000, message: "the trigger's joint" });
  assert(/0° to 45°/.test(await joint("gripper").locator(".dt-joint-range").innerText()), "1: the trigger's joint has its 0…45° limits");
  // Which axis the menu took: the trigger's file has its pivot on its own Z axis (the leader URDF's trigger_link).
  const asm = (await mcp.call("get_assembly", { document_id: doc2, tab: "Leader gripper" }));
  const c = asm.connectors.find((x) => x.instance === "Trigger_SO101");
  result.uiTriggerAxis = { origin: c?.origin, z_axis: c?.z_axis, fromPivot_mm: c ? Math.round(Math.hypot(c.origin[0], c.origin[1]) * 100) / 100 : null };
}
endStage("1 UI leader parts", { importClicks, importSeconds, mcpEquivalent: "import_file ×2, insert_instance ×2, add_mate + edit_mate: 6 calls" });
await page.keyboard.press("Escape");

// ---------------------------------------------------------------- 2. pair
stage("2 pair from the leader's Teleop tab");
await shell.openDocument(page, url, doc);
await shell.waitElementTabs(page, (t) => t.some((x) => /SO-101 Leader/.test(x)), { timeout: 60000 });
await shell.openElementTab(page, LEADER_TAB);
await placed();
await click(dockTab("Teleop"));
await click(page.getByRole("button", { name: "Pair as leader" }));
await panel.and(page.locator("[data-pairing]")).waitFor({ timeout: 30000 });
await waitUntil(async () => (await canvas.getAttribute("data-teleop")) === "following", { timeout: 60000, message: "the follower beside the leader" });
assert((await panel.getAttribute("data-role")) === "leader" && (await panel.getAttribute("data-enabled")) === "on", "2: paired, following, from the leader");
const m0 = await mapping();
assert(Math.abs(m0.gripper.gain - 110 / 45) < 1e-9 && Math.abs(m0.gripper.offset + 10) < 1e-9 && NAMES.slice(0, 5).every((n) => m0[n].gain === 1 && m0[n].offset === 0), "2: the UI's default mapping is the tool's (by name; the trigger's range onto the jaw's)", m0);
await click(panel.getByRole("switch", { name: "Follow" }));
await waitUntil(async () => (await canvas.getAttribute("data-teleop")) === "blocked", { timeout: 10000, message: "following off" });
const why = await panel.locator(".dt-teleop-status").innerText();
assert(/The pairing is off: turn it on to drive SO-101 Follower/.test(why), "2: off, the panel says why", why);
assert((await page.locator(".dt-teleop-label.is-follower").innerText()) === "Follower (not following)", "2: and the view's label does");
await shot(page, "so101-teleop-02-off");
// WCAG 2.2 AA on the Teleop panel (axe), with its status line showing.
const ax = await axeScan(page, "teleop-panel", { include: [".dt-teleop"] });
result.axe = ax.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
assert(!ax.violations.length, "2: the Teleop panel has no WCAG 2.2 AA violations (axe)", result.axe);
await click(panel.getByRole("switch", { name: "Follow" }));
await waitUntil(async () => (await canvas.getAttribute("data-teleop")) === "following", { timeout: 10000, message: "following on" });
endStage("2 pair");

// ---------------------------------------------------------------- 3. sliders and the IK drag
stage("3 move each leader joint with its slider");
await click(dockTab("Joints"));
const perJoint = [];
let worst = 0;
for (const [k, n] of NAMES.entries()) {
  const before = await readTeleop();
  const thumb = joint(n).getByRole("slider");
  await thumb.focus();
  const bb = await thumb.boundingBox();
  // Towards the middle of its range: the gripper starts at its 0° stop.
  const dx = k % 2 && n !== "gripper" ? -28 : 28;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  clicks++;
  for (let s = 1; s <= 7; s++) {
    await page.mouse.move(bb.x + bb.width / 2 + (dx * s) / 7, bb.y + bb.height / 2);
    await page.waitForTimeout(60);
  }
  const mid = await readTeleop();
  if (k === 1) await shot(page, "so101-teleop-03-slider-drag");
  await page.mouse.up();
  await page.waitForTimeout(500);
  const after = await readTeleop();
  const err = Math.max(formulaError(mid, m0), formulaError(after, m0));
  worst = Math.max(worst, err);
  perJoint.push({ joint: n, leaderFrom: before.leader[n], leaderTo: after.leader[n], followerFrom: before.follower[n], followerTo: after.follower[n], formulaError: err });
  assert(Math.abs(after.leader[n] - before.leader[n]) > 1, `3: the slider moved the leader's ${n}`, perJoint.at(-1));
  assert(Math.abs(after.follower[n] - before.follower[n]) > 1 || after.clamped.includes(n), `3: the follower's ${n} moved with it`, perJoint.at(-1));
}
result.sliders = perJoint;
assert(worst < 1e-6, "3: during and after every slider drag, follower = clamp(gain × leader + offset) within 1e-6", worst);
endStage("3 sliders", { worstFormulaError: worst });

stage("3b drag the leader with IK");
await click(page.getByRole("button", { name: "Drag tool" }).first());
await waitUntil(async () => !!(await canvas.getAttribute("data-tool-screen")), { timeout: 10000, message: "the tool on screen" });
const ikBefore = await readTeleop();
const [sx, sy] = (await canvas.getAttribute("data-tool-screen")).split(",").map(Number);
const cb = await canvas.boundingBox();
await page.mouse.move(cb.x + sx, cb.y + sy);
await page.mouse.down();
clicks++;
for (let s = 1; s <= 8; s++) {
  await page.mouse.move(cb.x + sx - 6 * s, cb.y + sy - 5 * s);
  await page.waitForTimeout(120);
}
const ikMid = await readTeleop();
await shot(page, "so101-teleop-04-ik-drag");
await page.mouse.up();
await page.waitForTimeout(800);
const ikAfter = await readTeleop();
await click(page.getByRole("button", { name: "Drag tool" }).first());
const ikMoved = NAMES.filter((n) => Math.abs(ikAfter.leader[n] - ikBefore.leader[n]) > 0.5);
result.ik = { moved: ikMoved, before: ikBefore.leader, after: ikAfter.leader, follower: ikAfter.follower, formulaError: Math.max(formulaError(ikMid, m0), formulaError(ikAfter, m0)) };
assert(ikMoved.length >= 2, "3b: the IK drag turns the leader's joints", result.ik);
assert(ikMoved.every((n) => Math.abs(ikAfter.follower[n] - ikBefore.follower[n]) > 0.5), "3b: the follower's joints follow", result.ik);
assert(result.ik.formulaError < 1e-6, "3b: follower = clamp(gain × leader + offset) during and after the IK drag", result.ik.formulaError);
endStage("3b ik");

// ---------------------------------------------------------------- 4. calibration in the dialog, each one undo
stage("4 calibrate in the dialog");
await click(dockTab("Teleop"));
const dialog = page.getByRole("dialog", { name: "Calibrate teleoperation" });
const calibrate = async (method) => {
  await click(panel.getByRole("button", { name: "Calibrate…" }));
  await dialog.waitFor();
  if (method) await click(dialog.getByRole("radio", { name: new RegExp(method) }));
};
for (const theme of ["dark", "light"]) {
  await shell.chooseTheme(page, theme).catch(() => {});
  await calibrate(null);
  await page.waitForTimeout(400);
  await shot(page, `so101-teleop-05-calibrate-dialog-${theme}-1440`);
  if (theme === "light") break;
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
}
await shell.chooseTheme(page, "dark").catch(() => {});
// The dialog's defaults: offset at a matching pose, each arm's "Rest".
assert(/Rest/.test(await dialog.getByRole("combobox", { name: "Matching pose: leader pose" }).innerText()) && /Rest/.test(await dialog.getByRole("combobox", { name: "Matching pose: follower pose" }).innerText()), "4: offset at a matching pose starts from both arms' Rest");
const preview = await dialog.locator("tbody tr[data-joint=gripper]").evaluate((e) => ({ gain: Number(e.dataset.gain), offset: Number(e.dataset.offset) }));
assert(Math.abs(preview.offset - 90) < 1e-6, "4: the preview shows the gripper's new offset before it applies (jaw 90° at rest, trigger 0°)", preview);
await click(dialog.getByRole("button", { name: "Apply" }));
await dialog.waitFor({ state: "detached" });
await waitUntil(async () => Math.abs((await mapping()).gripper.offset - 90) < 1e-6, { timeout: 10000, message: "the offset applied" });
assert((await panel.locator(".dt-teleop-prov").getAttribute("data-method")) === "offset_at_pose", "4: the provenance says offset at a matching pose");
await page.keyboard.press("Control+z");
await waitUntil(async () => Math.abs((await mapping()).gripper.offset + 10) < 1e-6, { timeout: 10000, message: "undo of the calibration" });
assert((await panel.locator(".dt-teleop-prov").getAttribute("data-method")) === "default", "4: one Undo takes the whole calibration back");
await calibrate("Two matching poses");
await click(dialog.getByRole("combobox", { name: "Pose B: leader pose" }));
await click(page.getByRole("option", { name: "Ready" }));
await click(dialog.getByRole("combobox", { name: "Pose B: follower pose" }));
await click(page.getByRole("option", { name: "Ready" }));
await shot(page, "so101-teleop-05-calibrate-two-point");
await click(dialog.getByRole("button", { name: "Apply" }));
await dialog.waitFor({ state: "detached" });
const m2 = await mapping();
result.twoPoint = m2;
assert(m2.gripper.invert && Math.abs(m2.gripper.gain - 100 / 45) < 1e-6 && Math.abs(m2.gripper.offset - 90) < 1e-6, "4: two matching poses: the trigger squeezed closes the jaw (inverted, gain 100/45, offset 90)", m2.gripper);
assert(NAMES.slice(0, 5).every((n) => Math.abs(m2[n].gain - 1) < 1e-9 && Math.abs(m2[n].offset) < 1e-6), "4: the arm joints stay 1:1", m2);
await page.keyboard.press("Control+z");
await waitUntil(async () => !(await mapping()).gripper.invert, { timeout: 10000, message: "undo of two-point" });
await page.keyboard.press("Control+Shift+z");
await waitUntil(async () => (await mapping()).gripper.invert, { timeout: 10000, message: "redo of two-point" });
const mCal = await mapping();
endStage("4 calibrate");

// ---------------------------------------------------------------- 5. a clamp
stage("5 a clamp");
/**
 * Containers the test's own scrolling moved (Playwright scrolls clipped ancestors to reach a control in the 1024
 * overlay dock; Tab and the mouse wheel do not): put back, and say which, so a screenshot shows the page a user sees.
 */
const unscroll = async () => {
  const moved = await page.evaluate(() => [...document.querySelectorAll("*")].filter((e) => e.scrollTop > 0 && getComputedStyle(e).overflowY === "hidden").map((e) => {
    const r = { cls: String(e.className).slice(0, 60), top: e.scrollTop };
    e.scrollTop = 0;
    return r;
  }));
  if (moved.length) (result.unscrolled ??= []).push(...moved);
};
/** At 1024 the dock is an overlay that closes on Esc: open it (on the Teleop tab) before using the panel. */
const openDock = async () => {
  const show = page.getByRole("button", { name: "Show Instances and mates" });
  if ((await show.count()) && (await show.getAttribute("aria-expanded")) === "false") await click(show);
  if (!(await panel.count())) await click(dockTab("Teleop"));
  await panel.first().waitFor({ timeout: 10000 });
};
const closeDock = async () => {
  const show = page.getByRole("button", { name: "Show Instances and mates" });
  if ((await show.count()) && (await show.getAttribute("aria-expanded")) === "true") await click(show);
};
const field = async (label, v) => {
  await openDock();
  const f = panel.getByRole("textbox", { name: label }).or(panel.getByLabel(label)).first();
  // Focus scrolls only the dock's own list, as a keyboard user's Tab does.
  await f.focus();
  await f.fill(String(v));
  await f.press("Tab");
  clicks += 2;
  await page.waitForTimeout(500);
};
await field("Offset of wrist_flex", 10);
await field("Leader wrist_flex", 90);
await waitUntil(async () => (await mapping()).wrist_flex.clamped === "max", { timeout: 10000, message: "wrist_flex clamped" });
const tc = await readTeleop();
result.clamp = { leader: tc.leader.wrist_flex, target: tc.target.wrist_flex, follower: tc.follower.wrist_flex, clamped: tc.clamped };
assert(tc.clamped === "wrist_flex" && Math.abs(tc.follower.wrist_flex - 95) < 1e-6, "5: 90 + 10 is past 95°: the follower stops at 95 and the row and view say so", result.clamp);
const badge = panel.locator(".dt-teleop-row[data-leader-joint=wrist_flex] .dt-teleop-clamp");
assert((await badge.innerText()).trim() === "At max", "5: the row's badge says At max");
await panel.getByLabel("Offset of wrist_flex").first().focus();
for (const theme of ["dark", "light"]) {
  await shell.chooseTheme(page, theme).catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, `so101-teleop-06-clamp-${theme}-1440`);
}
await shell.chooseTheme(page, "dark").catch(() => {});
await field("Offset of wrist_flex", 0);
await field("Leader wrist_flex", 0);
endStage("5 clamp");

// ---------------------------------------------------------------- 6. record, then play in the follower
stage("6 record and play");
await click(panel.getByRole("button", { name: "Record" }));
const recorded = [
  ["Leader shoulder_pan", 25], ["Leader elbow_flex", 40], ["Leader gripper", 30], ["Leader wrist_roll", -45], ["Leader shoulder_lift", -50],
];
for (const [label, v] of recorded) await field(label, v);
const lastRec = await readTeleop();
await click(panel.getByRole("button", { name: /^Stop/ }));
await panel.locator("[data-recorded]").waitFor({ timeout: 10000 });
result.recording = await panel.locator("[data-recorded]").innerText();
assert(/Saved Teleop recording 1 in SO-101 Follower/.test(result.recording), "6: the recording is saved as a trajectory of the follower", result.recording);
await shell.openElementTab(page, FOLLOWER_TAB);
await placed();
await click(page.getByRole("button", { name: "Trajectory" }).first());
const tp = page.locator(".dt-trajectory");
await tp.waitFor();
await waitUntil(async () => (await tp.locator(".dt-keyframe").count()) >= 3, { timeout: 15000, message: "the recorded keyframes" });
result.recordedKeyframes = await tp.locator(".dt-keyframe").count();
await click(tp.getByRole("button", { name: "Play the trajectory" }));
await waitUntil(async () => (await tp.getByRole("button", { name: "Play the trajectory" }).count()) > 0, { timeout: 180000, message: "the recording to play" });
await shot(page, "so101-teleop-07-recording-played");
// The recording exports like any trajectory (LeRobot's CSV of joint positions per frame).
const csv = await download(page, () => click(tp.getByRole("button", { name: "CSV" })), "teleop_recording.csv");
const csvRows = readFileSync(csv.path, "utf8").trim().split("\n");
result.recordingCsv = { header: csvRows[0], rows: csvRows.length - 1 };
assert(/^time_s,(\w+_deg,){5}\w+_deg$/.test(csvRows[0]) && csvRows.length > 10, "6: the recording exports as CSV, one row per frame", result.recordingCsv);
await tp.getByRole("button", { name: "Done" }).click();
await click(dockTab("Joints"));
const played = Object.fromEntries(await page.locator(".dt-joint").evaluateAll((els) => els.map((e) => [e.querySelector(".dt-joint-name").textContent, Number(e.dataset.value)])));
result.played = { follower: played, recordedLast: lastRec.follower };
assert(NAMES.every((n) => Math.abs(played[n] - lastRec.follower[n]) < 0.06), "6: played to its end, the follower is where the recording ended", result.played);
endStage("6 record", { keyframes: result.recordedKeyframes });

// ---------------------------------------------------------------- 7. UI and MCP agree
stage("7 the same leader values through the UI and through drive_leader");
await shell.openElementTab(page, LEADER_TAB);
await placed();
await click(dockTab("Teleop"));
const SAME = { shoulder_pan: -35, shoulder_lift: -25, elbow_flex: 55, wrist_flex: -40, wrist_roll: 75, gripper: 12 };
for (const [n, v] of Object.entries(SAME)) await field(`Leader ${n}`, v);
await page.waitForTimeout(1500);
const ui = await readTeleop();
// What the UI committed for the follower (the leader's commit carries it), read back from the server.
let committed = null;
await waitUntil(async () => {
  const lp = await mcp.call("list_poses", on({ tab: built.tabs.follower }));
  committed = Object.fromEntries(lp.joints.map((j) => [j.name, j.value]));
  return NAMES.every((n) => Math.abs(committed[n] - ui.follower[n]) < 1e-5);
}, { timeout: 30000, message: "the follower's pose saved with the leader's" }).catch(() => {});
const viaMcp = await mcp.call("drive_leader", on({ joints: SAME }));
result.uiVsMcp = { ui: ui.follower, committed, mcp: viaMcp.follower, diff: Math.max(...NAMES.map((n) => Math.abs(ui.follower[n] - viaMcp.follower[n]))) };
assert(result.uiVsMcp.diff < 1e-6, "7: the follower the UI drives and the one drive_leader returns agree within 1e-6", result.uiVsMcp);
assert(NAMES.every((n) => Math.abs(committed[n] - viaMcp.follower[n]) < 1e-5), "7: the follower's pose committed with the leader's is drive_leader's (list_poses rounds to 1e-6)", result.uiVsMcp);
endStage("7 ui vs mcp");

// ---------------------------------------------------------------- 8. screenshots: three poses, both themes, two widths
stage("8 screenshots");
const POSES = {
  reach: { shoulder_pan: 30, shoulder_lift: -40, elbow_flex: 40, wrist_flex: 20, wrist_roll: 45, gripper: 20 },
  up: { shoulder_pan: -45, shoulder_lift: 0, elbow_flex: 0, wrist_flex: -30, wrist_roll: -60, gripper: 45 },
  side: { shoulder_pan: 70, shoulder_lift: -60, elbow_flex: 70, wrist_flex: 50, wrist_roll: 120, gripper: 0 },
};
for (const width of [1440, 1024]) {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
  await page.waitForTimeout(600);
  for (const [pose, values] of Object.entries(POSES)) {
    for (const [n, v] of Object.entries(values)) await field(`Leader ${n}`, v);
    // At 1024 the arms get the whole view; at 1440 the Teleop panel stays beside them.
    if (width === 1024) await closeDock();
    await canvas.click({ position: { x: 20, y: 20 } }).catch(() => {});
    await page.keyboard.press("Shift+Digit7");
    await page.waitForTimeout(600);
    await page.keyboard.press("f");
    await page.waitForTimeout(1200);
    const t = await readTeleop();
    assert(formulaError(t, { ...mCal }) < 1e-6, `8: ${pose} at ${width}: the follower mirrors the leader`, t);
    for (const theme of ["dark", "light"]) {
      await shell.chooseTheme(page, theme).catch(() => {});
      await page.waitForTimeout(700);
      await unscroll();
      await shot(page, `so101-teleop-pose-${pose}-${theme}-${width}`);
    }
    await shell.chooseTheme(page, "dark").catch(() => {});
  }
  if (width === 1024) {
    for (const theme of ["dark", "light"]) {
      await shell.chooseTheme(page, theme).catch(() => {});
      await openDock();
      await click(panel.getByRole("button", { name: "Calibrate…" }));
      await dialog.waitFor();
      await page.waitForTimeout(500);
      await unscroll();
      await shot(page, `so101-teleop-05-calibrate-dialog-${theme}-1024`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "detached" });
    }
    await shell.chooseTheme(page, "dark").catch(() => {});
    await field("Offset of wrist_flex", 10);
    await field("Leader wrist_flex", 90);
    for (const theme of ["dark", "light"]) {
      await shell.chooseTheme(page, theme).catch(() => {});
      await page.waitForTimeout(500);
      await unscroll();
      await shot(page, `so101-teleop-06-clamp-${theme}-1024`);
    }
    await shell.chooseTheme(page, "dark").catch(() => {});
  }
}
endStage("8 screenshots");
save();
await mcp.close();
await finish(browser, result);
