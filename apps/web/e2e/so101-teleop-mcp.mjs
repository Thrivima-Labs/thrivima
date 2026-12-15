// E2E (R7-J): the SO-101 leader and follower, and leader → follower teleoperation, only through MCP, then opened in
// the app.
//   1. Build (lib/so101Build.mjs): import_file for each official SO-ARM100 part file (testdata/step/so101, pinned in
//      MANIFEST.json), then insert_instance, create_rigid_group, add_mate (as built) and edit_mate for both arms.
//   2. Check the follower against SO101_Assembly.step (7 links, joint axes within 0.1 mm and 0.1°, bounding box within
//      0.5 mm) and the leader against its URDF and the STEP's horn axes; no interference beyond the set-aside pairs.
//   3. create_teleop_pairing, calibrate_teleop (offset at a matching pose, then two matching poses), a mapping offset
//      that makes a clamp; drive_leader through 5 poses: each follower joint = clamp(gain × leader + offset) within
//      1e-6, clamps reported; record_teleop records the 5 frames as a follower trajectory.
//   4. In the app: both tabs, the pairing, and the joint values the agent left (the follower drawn beside the leader
//      reads the same values the tool returned).
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/so101-teleop-mcp.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import { buildSo101, FOLLOWER_TAB, LEADER_TAB, partsPresent, placements } from "./lib/so101Build.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("so101-teleop-mcp: skipped in local mode (the MCP server and STEP import need a Thrivima server)");
  process.exit(0);
}
if (!partsPresent()) {
  console.log("so101-teleop-mcp: skipped, the SO-101 part files are missing (testdata/step/so101)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = {};
const save = () => writeFileSync(join(out, "so101-teleop-mcp-result.json"), JSON.stringify(result, null, 1));
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 build both arms through MCP");
const built = await buildSo101(mcp, { log: (s, d) => s === "import" || console.log(`  ${s}`, JSON.stringify(d).slice(0, 160)) });
result.build = { calls: built.calls, seconds: built.seconds, parts: Object.keys(built.studios).length };
const doc = built.doc;
const on = (a = {}) => ({ document_id: doc, ...a });
const L = built.tabs.leader, F = built.tabs.follower;
assert(Object.keys(built.studios).length === 15, "15 part files imported, one Component each", Object.keys(built.studios));

// ---------------------------------------------------------------- 2. the arms against their references
step("2b check the arms against the references");
const P = placements();
const ref = P.reference;
const headDoc = (await head(url, session, doc)).doc;
const mulApply = (t, p) => [0, 1, 2].map((r) => t[r * 4] * p[0] + t[r * 4 + 1] * p[1] + t[r * 4 + 2] * p[2] + t[r * 4 + 3]);
const mulRot = (t, v) => [0, 1, 2].map((r) => t[r * 4] * v[0] + t[r * 4 + 1] * v[1] + t[r * 4 + 2] * v[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const norm = (a) => Math.hypot(...a);
const deg = (r) => (r * 180) / Math.PI;
const studioBox = {};
for (const [file, tab] of Object.entries(built.studios)) studioBox[tab] = (await mcp.call("list_bodies", on({ tab }))).parts[0].bbox_mm;
async function armCheck(arm, tabId) {
  const c = headDoc.tabs[tabId].kind.collections;
  const inst = c.instances, conns = c.connectors, mates = Object.values(c.mates);
  // Joint axes: each mate's connector A in the world against the STEP's horn axis, as lines.
  const axes = P[arm].joints.map((j) => {
    const m = mates.find((x) => x.name === j.name);
    const ca = conns[m.a];
    const t = inst[ca.instance].transform;
    const o = mulApply(t, ca.origin), z = mulRot(t, ca.z_axis);
    const h = ref.horn_axes.find((x) => x.joint === j.name);
    const ang = deg(Math.acos(Math.min(1, Math.abs(dot(z, h.out)) / norm(z) / norm(h.out))));
    const d = sub(o, h.origin);
    const off = norm(sub(d, h.out.map((v) => v * dot(d, h.out))));
    // The connector is on the STS3215's own horn axis (x 12.5, y 0 in the servo's file).
    const onServo = Math.hypot(ca.origin[0] - 12.5, ca.origin[1]) < 1e-4;
    return { joint: j.name, axis_deg: Math.round(ang * 1e6) / 1e6, line_mm: Math.round(off * 1e6) / 1e6, on_servo_horn: onServo, sign: dot(z, h.out) < 0 ? "into the servo (LeRobot URDF)" : "out of the servo" };
  });
  // Bounding box: each part's box in its own frame, placed (the same measure as the reference's).
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of Object.values(inst)) {
    const b = studioBox[i.source.tab];
    for (let k = 0; k < 8; k++) {
      const p = mulApply(i.transform, [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]]);
      for (let n = 0; n < 3; n++) (lo[n] = Math.min(lo[n], p[n])), (hi[n] = Math.max(hi[n], p[n]));
    }
  }
  const boxDiff = (r) => Math.max(...[0, 1, 2].flatMap((n) => [Math.abs(lo[n] - r.min[n]), Math.abs(hi[n] - r.max[n])]));
  const urdf = await mcp.call("export_urdf", on({ tab: tabId, path: join(out, `so101-${arm}.zip`) }));
  const clash = await mcp.call("check_interference", on({ tab: tabId }));
  const ignored = Object.keys(c.interference_ignores ?? {}).length;
  return {
    links: urdf.links.length, joints: urdf.joints.filter((j) => j.type === "revolute").map((j) => j.name),
    axes, max_axis_deg: Math.max(...axes.map((a) => a.axis_deg)), max_line_mm: Math.max(...axes.map((a) => a.line_mm)),
    bbox: { min: lo.map((v) => Math.round(v * 1000) / 1000), max: hi.map((v) => Math.round(v * 1000) / 1000) },
    bbox_diff_mm: Math.round(boxDiff(ref.bbox_without_cables) * 1e4) / 1e4, bbox_diff_with_cables_mm: Math.round(boxDiff(ref.bbox) * 1e4) / 1e4,
    interference: clash.interferences, ignored_pairs: ignored,
  };
}
result.follower = await armCheck("follower", F);
result.leader = await armCheck("leader", L);
save();
const fo = result.follower, le = result.leader;
assert(fo.links === ref.links && le.links === 7, "7 links on each arm, as SO101_Assembly.step groups into", { follower: fo.links, leader: le.links });
const names = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"];
assert(names.every((n) => fo.joints.includes(n)) && names.every((n) => le.joints.includes(n)), "six revolute joints named as LeRobot names them, on both arms", { follower: fo.joints, leader: le.joints });
assert(fo.max_axis_deg < 0.1 && fo.max_line_mm < 0.1, "follower: every joint axis within 0.1 mm and 0.1° of the STEP's horn axis", fo.axes);
assert(fo.axes.every((a) => a.on_servo_horn), "each joint sits on its STS3215's own horn axis", fo.axes);
assert(fo.bbox_diff_mm < 0.5, "follower: bounding box within 0.5 mm of SO101_Assembly.step's (its cable bundles aside)", { ours: fo.bbox, ref: ref.bbox_without_cables, diff: fo.bbox_diff_mm });
assert(le.max_axis_deg < 0.1 && le.max_line_mm < 0.1, "leader: the arm joints and the trigger on the same horn axes", le.axes);
assert(!fo.interference.length && !le.interference.length, "no interference at the zero pose beyond the set-aside horn seats", { follower: fo.interference, leader: le.interference });
result.leaderUrdfResiduals = P.checks.filter((c) => /URDF/.test(c.check));

// ---------------------------------------------------------------- 3. pairing, calibration, driving
step("3 pair and calibrate");
const tc0 = mcp.stats.calls, tt0 = Date.now();
const err = await mcp.call("drive_leader", on({ joints: { shoulder_pan: 1 } }), { allowFail: true });
assert(/no teleoperation pairing yet.*create_teleop_pairing/.test(err.error), "before pairing, drive_leader says how to pair", err.error);
const pair = await mcp.call("create_teleop_pairing", on({ leader: LEADER_TAB, follower: FOLLOWER_TAB }));
result.defaultMapping = pair.pairing.mapping;
const grip = pair.pairing.mapping.find((m) => m.leader_joint === "gripper");
assert(Math.abs(grip.gain - 110 / 45) < 1e-9 && Math.abs(grip.offset + 10) < 1e-9, "the trigger's 0…45° maps onto the jaw's −10…100° by default", grip);
assert(pair.pairing.mapping.filter((m) => m.leader_joint !== "gripper").every((m) => m.gain === 1 && m.offset === 0 && m.leader_joint === m.follower_joint), "the arm joints map by name, gain 1, offset 0");
// Both arms at rest (the STEP's pose), then a second matching pose: the leader's trigger squeezed, the jaw closed.
await mcp.call("save_pose", on({ tab: L, name: "Rest" }));
await mcp.call("save_pose", on({ tab: F, name: "Rest" }));
const ready = { shoulder_pan: 20, shoulder_lift: -30, elbow_flex: 30, wrist_flex: 10, wrist_roll: 30 };
await mcp.call("save_pose", on({ tab: L, name: "Ready", joints: { ...ready, gripper: 45 } }));
await mcp.call("save_pose", on({ tab: F, name: "Ready", joints: { ...ready, gripper: -10 } }));
const unk = await mcp.call("calibrate_teleop", on({ method: "offset_at_pose", joints: ["elbow"] }), { allowFail: true });
assert(/no joint "elbow"/.test(unk.error), "an unknown joint is named, with the joints there are", unk.error);
const c1 = await mcp.call("calibrate_teleop", on({ method: "offset_at_pose", leader_pose: "Rest", follower_pose: "Rest", joints: names.slice(0, 5) }));
assert(c1.pairing.calibration.method === "offset_at_pose" && c1.pairing.calibration.poses[0].leader_pose === "Rest", "offset at a matching pose, with its provenance", c1.pairing.calibration);
assert(c1.pairing.mapping.filter((m) => m.leader_joint !== "gripper").every((m) => Math.abs(m.offset) < 1e-6), "the two arms read the same at rest: offsets 0", c1.pairing.mapping);
const c2 = await mcp.call("calibrate_teleop", on({ method: "two_point", poses: [{ leader: "Rest", follower: "Rest" }, { leader: "Ready", follower: "Ready" }] }));
const g2 = c2.pairing.mapping.find((m) => m.leader_joint === "gripper");
result.calibrated = c2.pairing;
assert(g2.invert === true && Math.abs(g2.gain - 100 / 45) < 1e-6 && Math.abs(g2.offset - 90) < 1e-6, "two points: squeezing the trigger closes the jaw (inverted, gain 100/45 from 90°)", g2);
assert(c2.pairing.mapping.filter((m) => m.leader_joint !== "gripper").every((m) => Math.abs(m.gain - 1) < 1e-9 && !m.invert && Math.abs(m.offset) < 1e-6), "two points: the arm joints stay 1:1", c2.pairing.mapping);
// An offset on wrist_flex that pushes the follower past its 95° limit at the leader's 90°.
await mcp.call("set_teleop_mapping", on({ joints: [{ leader_joint: "wrist_flex", offset: 10 }] }));

step("3b drive the leader through 5 poses");
const POSES = [
  { name: "rest", joints: { shoulder_pan: 0, shoulder_lift: -90, elbow_flex: 90, wrist_flex: 0, wrist_roll: 2.8, gripper: 0 } },
  { name: "reach", joints: { shoulder_pan: 30, shoulder_lift: -40, elbow_flex: 40, wrist_flex: 20, wrist_roll: 45, gripper: 20 } },
  { name: "up", joints: { shoulder_pan: -45, shoulder_lift: 0, elbow_flex: 0, wrist_flex: -30, wrist_roll: -60, gripper: 45 } },
  { name: "side", joints: { shoulder_pan: 90, shoulder_lift: -60, elbow_flex: 70, wrist_flex: 50, wrist_roll: 120, gripper: 10 } },
  { name: "clamp", joints: { shoulder_pan: -100, shoulder_lift: -20, elbow_flex: 30, wrist_flex: 90, wrist_roll: 0, gripper: 30 } },
];
const drives = [];
let worst = 0;
for (const [k, pose] of POSES.entries()) {
  const d = await mcp.call("drive_leader", on({ joints: pose.joints, apply: true }));
  for (const r of d.follow) {
    const raw = (r.invert ? -r.gain : r.gain) * r.leader + r.offset;
    // raw is gain × leader + offset; the target is raw, or the limit it was clamped to; the follower reaches the target.
    worst = Math.max(worst, Math.abs(r.raw - raw), Math.abs(r.value - r.target), r.clamped ? 0 : Math.abs(r.target - raw));
  }
  drives.push({ pose: pose.name, leader: d.leader, follower: d.follower, clamps: d.clamps, max_follow_error: d.max_follow_error });
  for (const [n, v] of Object.entries(pose.joints)) assert(Math.abs(d.leader[n] - v) < 1e-6, `pose ${k + 1}: the leader's ${n} reaches ${v}`, d.leader[n]);
}
result.drives = drives;
result.formulaWorst = worst;
save();
assert(worst < 1e-6, "every follower joint = gain × leader + offset (clamped) within 1e-6 over the 5 poses", worst);
const clampPose = drives[4];
assert(clampPose.clamps.length === 1 && clampPose.clamps[0].joint === "wrist_flex" && clampPose.clamps[0].got === 95 && Math.abs(clampPose.clamps[0].wanted - 100) < 1e-6, "pose 5: wrist_flex wants 100°, is clamped at 95°, and the result says so", clampPose.clamps);
assert(drives.slice(0, 4).every((d) => !d.clamps.length), "poses 1–4: nothing clamped");
assert(Math.abs(drives[2].follower.gripper - (-10)) < 1e-6 && Math.abs(drives[0].follower.gripper - 90) < 1e-6, "the trigger squeezed closes the jaw (−10°), released opens it (90°)", drives.map((d) => d.follower.gripper));

step("3c record the sequence");
const rec = await mcp.call("record_teleop", on({ frames: POSES.map((p) => ({ joints: p.joints, hold: 0.5 })), name: "Five poses", speed: 90 }));
assert(rec.trajectory.keyframes === 5 && rec.trajectory.tab === FOLLOWER_TAB, "five frames saved as a trajectory of the follower", rec.trajectory);
assert(rec.frames.every((f, k) => Object.entries(f.follower).every(([n, v]) => Math.abs(v - drives[k].follower[n]) < 1e-6)), "the recorded follower values are the driven ones", rec.frames.map((f) => f.follower));
const state = await mcp.call("get_teleop_state", on({}));
result.state = { status: state.status, joints: state.joints };
assert(state.status === "following", "the pairing is following", state.status);
// The last drive left both arms in pose 5; the state's per-joint target equals the follower's value (or its clamp).
assert(state.joints.every((j) => Math.abs(j.target - j.follower) < 1e-6), "the follower is where the leader puts it", state.joints);
result.teleopMcp = { calls: mcp.stats.calls - tc0, seconds: Math.round((Date.now() - tt0) / 100) / 10 };
save();

// ---------------------------------------------------------------- 4. the app
step("4 the document in the app");
await shell.openDocument(page, url, doc);
const tabs = await shell.waitElementTabs(page, (t) => t.some((x) => /SO-101 Follower/.test(x)), { timeout: 60000, message: "the document's tabs" });
assert(tabs.some((t) => /SO-101 Leader/.test(t)) && tabs.some((t) => /SO-101 Follower/.test(t)), "both assemblies are tabs", tabs);
const canvas = page.locator(".dt-asm-canvas");
await shell.openElementTab(page, LEADER_TAB);
await waitUntil(async () => (await canvas.getAttribute("data-placed").catch(() => null)) === "all", { timeout: 300000, interval: 500, message: "the leader placed" });
await waitUntil(async () => (await canvas.getAttribute("data-teleop").catch(() => null)) === "following", { timeout: 60000, message: "the follower drawn beside the leader" });
const parse = (s) => Object.fromEntries((s ?? "").split(";").filter(Boolean).map((kv) => { const [k, v] = kv.split("="); return [k, Number(v)]; }));
const appFollower = parse(await canvas.getAttribute("data-teleop-follower"));
const appLeader = parse(await canvas.getAttribute("data-teleop-leader"));
const last = drives[4];
result.app = { leader: appLeader, follower: appFollower };
assert(names.every((n) => Math.abs(appLeader[n] - last.leader[n]) < 1e-6), "the app's leader is where drive_leader left it", { app: appLeader, mcp: last.leader });
assert(names.every((n) => Math.abs(appFollower[n] - last.follower[n]) < 1e-6), "the app's follower (driven live from the leader) reads what drive_leader returned, within 1e-6", { app: appFollower, mcp: last.follower });
assert((await canvas.getAttribute("data-teleop-clamped")) === "wrist_flex", "the app shows the same clamp", await canvas.getAttribute("data-teleop-clamped"));
await page.getByRole("tab", { name: "Teleop" }).click();
const panel = page.locator(".dt-teleop[data-pairing]");
await panel.waitFor({ timeout: 30000 });
assert((await panel.getAttribute("data-enabled")) === "on" && (await panel.getAttribute("data-role")) === "leader", "the Teleop panel shows the agent's pairing, on, from the leader");
const rows = await panel.locator(".dt-teleop-row").evaluateAll((els) => els.map((e) => ({ joint: e.dataset.leaderJoint, gain: Number(e.dataset.gain), offset: Number(e.dataset.offset), invert: e.dataset.invert === "1", clamped: e.dataset.clamped ?? null })));
result.app.rows = rows;
const mapped = Object.fromEntries(result.calibrated.mapping.map((m) => [m.leader_joint, m]));
assert(rows.length === 6 && rows.every((r) => Math.abs(r.gain - mapped[r.joint].gain) < 1e-9 && Math.abs(r.offset - (r.joint === "wrist_flex" ? 10 : mapped[r.joint].offset)) < 1e-9 && r.invert === !!mapped[r.joint].invert), "the panel's gains, offsets and inverts are the agent's", rows);
assert(rows.find((r) => r.joint === "wrist_flex").clamped === "max", "the clamp shows on wrist_flex");
await page.keyboard.press("f");
await page.waitForTimeout(1200);
await shot(page, "so101-teleop-mcp-leader-dark");
await shell.chooseTheme(page, "light");
await page.waitForTimeout(800);
await shot(page, "so101-teleop-mcp-leader-light");
await shell.chooseTheme(page, "dark");
// The follower tab: its joints are where the agent left them, and the recording is its trajectory.
await shell.openElementTab(page, FOLLOWER_TAB);
await waitUntil(async () => (await canvas.getAttribute("data-placed").catch(() => null)) === "all", { timeout: 300000, interval: 500, message: "the follower placed" });
await page.getByRole("tab", { name: /^Joints/ }).click();
const fj = Object.fromEntries(await page.locator(".dt-joint").evaluateAll((els) => els.map((e) => [e.querySelector(".dt-joint-name").textContent, Number(e.dataset.value)])));
result.app.followerTab = fj;
assert(names.every((n) => Math.abs(fj[n] - last.follower[n]) < 0.006), "the follower tab's joints read what drive_leader returned", { app: fj, mcp: last.follower });
await page.getByRole("button", { name: "Trajectory" }).first().click();
const tp = page.locator(".dt-trajectory");
await tp.waitFor();
await waitUntil(async () => (await tp.locator(".dt-keyframe").count()) === 5, { timeout: 15000, message: "the recorded trajectory's 5 keyframes" });
await shot(page, "so101-teleop-mcp-follower-trajectory");
await tp.getByRole("button", { name: "Done" }).click();
save();
await mcp.close();
await finish(browser, result);
