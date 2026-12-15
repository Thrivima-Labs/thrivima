// Where each SO-101 part goes, for the leader and follower assemblies (R7-J).
//
// The part STEP files (testdata/step/so101/) carry no placement. This works it out from two sources, both from
// TheRobotStudio/SO-ARM100 at the commit pinned in testdata/step/so101/MANIFEST.json:
//   - the follower's assembly STEP (testdata/step/SO101_Assembly.step), read through the server's import analysis:
//     every shared and follower part sits where that file puts it (the part files share its products' frames, which
//     is checked here, bounding box against bounding box), and each STS3215 servo is put on its servo's horn axis;
//   - the leader URDF (so101_leader_new_calib.urdf): there is no leader assembly STEP, so the leader-only parts (the
//     handle, the trigger, the leader wrist roll) go where the URDF puts their meshes in the gripper link, with the
//     gripper link found from the follower's wrist roll, and the trigger's joint moved onto the gripper servo's horn
//     axis as measured in the STEP (the URDF's joint is off it by the residual reported).
// Joints sit on the STEP's horn axes, pointing the way LeRobot's URDF turns them, and read what the URDF reads at the
// STEP's pose (its "new_calib" zero), so the limits are the URDF's. Nothing here runs code from the downloaded files.
//
// Usage: node tools/so101-placements.mjs <analysis.json> [out.json]
//   analysis.json: the JSON of POST /api/documents/{id}/blobs/{hash}/analyze for SO101_Assembly.step and each part
//   file, keyed by file name (apps/web/e2e/lib/so101Build.mjs `analyzeAll` writes it).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(root, "testdata/step/so101");

// ------------------------------------------------------------------ 4×4 row-major matrices
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};
const inv = (m) => {
  // Rigid: the inverse is the transposed rotation and the turned-back translation.
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
};
const apply = (m, p) => [0, 1, 2].map((r) => m[r * 4] * p[0] + m[r * 4 + 1] * p[1] + m[r * 4 + 2] * p[2] + m[r * 4 + 3]);
const col = (m, c) => [m[c], m[4 + c], m[8 + c]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(...a);
const unit = (a) => a.map((v) => v / norm(a));
const deg = (r) => (r * 180) / Math.PI;
const rpy = ([r, p, y]) => {
  const [cr, sr, cp, sp, cy, sy] = [Math.cos(r), Math.sin(r), Math.cos(p), Math.sin(p), Math.cos(y), Math.sin(y)];
  // URDF: R = Rz(yaw)·Ry(pitch)·Rx(roll).
  return [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr, sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr, -sp, cp * sr, cp * cr];
};
const urdfT = (xyz, r) => {
  const R = rpy(r);
  return [R[0], R[1], R[2], xyz[0] * 1000, R[3], R[4], R[5], xyz[1] * 1000, R[6], R[7], R[8], xyz[2] * 1000, 0, 0, 0, 1];
};
/** The rotation about `axis` (unit) by `a` radians, about the origin. */
const axisAngle = (axis, a) => {
  const [x, y, z] = axis;
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0, t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0, t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0, 0, 0, 0, 1];
};
const angleBetween = (a, b) => deg(Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))));
const rotDiff = (a, b) => {
  const tr = a[0] * b[0] + a[4] * b[4] + a[8] * b[8] + a[1] * b[1] + a[5] * b[5] + a[9] * b[9] + a[2] * b[2] + a[6] * b[6] + a[10] * b[10];
  return deg(Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))));
};
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const round = (m) => m.map(r6);

// ------------------------------------------------------------------ URDF (plain text, parsed, never run)
function readUrdf(file) {
  const xml = readFileSync(file, "utf8");
  const attr = (s, k) => s.match(new RegExp(`\\b${k}="([^"]*)"`))?.[1];
  const nums = (s) => (s ?? "0 0 0").trim().split(/\s+/).map(Number);
  const links = {};
  for (const m of xml.matchAll(/<link\s+name="([^"]+)"\s*>([\s\S]*?)<\/link>/g)) {
    links[m[1]] = [...m[2].matchAll(/<visual[\s\S]*?<\/visual>/g)].map((v) => {
      const o = v[0].match(/<origin[^>]*>/)?.[0] ?? "";
      return { mesh: attr(v[0].match(/<mesh[^>]*>/)?.[0] ?? "", "filename").split("/").pop(), T: urdfT(nums(attr(o, "xyz")), nums(attr(o, "rpy"))) };
    });
  }
  const joints = {};
  for (const m of xml.matchAll(/<joint\s+name="([^"]+)"\s+type="([^"]+)"\s*>([\s\S]*?)<\/joint>/g)) {
    const body = m[3];
    const o = body.match(/<origin[^>]*>/)?.[0] ?? "";
    const lim = body.match(/<limit[^>]*>/)?.[0];
    joints[m[1]] = {
      type: m[2],
      parent: attr(body.match(/<parent[^>]*>/)[0], "link"),
      child: attr(body.match(/<child[^>]*>/)[0], "link"),
      T: urdfT(nums(attr(o, "xyz")), nums(attr(o, "rpy"))),
      limit: lim ? [Number(attr(lim, "lower")), Number(attr(lim, "upper"))] : null,
    };
  }
  return { links, joints };
}

// ------------------------------------------------------------------ the reference assembly
const [analysisFile, outFile = join(DIR, "placements.json")] = process.argv.slice(2);
if (!analysisFile) {
  console.error("usage: node tools/so101-placements.mjs <analysis.json> [out.json]");
  process.exit(2);
}
const analyses = JSON.parse(readFileSync(analysisFile, "utf8"));
const A = analyses["SO101_Assembly.step"];
const products = Object.fromEntries(A.products.map((p) => [p.id, p]));
const instances = Object.fromEntries(A.instances.map((i) => [i.path, i]));
const worldOf = (path) => {
  const parts = path.split("/");
  let W = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let k = 1; k <= parts.length; k++) {
    const i = instances[parts.slice(0, k).join("/")];
    if (i) W = mul(W, i.transform);
  }
  return W;
};
/** The one solid placed under the top-level instance whose name starts with `prefix`: its world pose and product. */
function refPart(prefix) {
  const top = A.instances.find((i) => i.path.split("/").length === 2 && i.name.startsWith(prefix));
  if (!top) throw new Error(`SO101_Assembly.step has no instance ${prefix}`);
  const leaf = A.leaves.find((l) => (l.path === top.path || l.path.startsWith(`${top.path}/`)) && products[l.product].bbox);
  return { name: top.name, path: leaf.path, T: leaf.transform, product: products[leaf.product] };
}
const sameBox = (a, b) => Math.max(...[0, 1].flatMap((k) => [0, 1, 2].map((i) => Math.abs(a[k][i] - b[k][i]))));

// The part files and the STEP's instances they are (a file's frame is its product's frame: checked below).
const FILES = {
  "Base_SO101.step": { ref: "Base_SO101", link: "base_link", urdf: "base_so101_v2.stl" },
  "Base_motor_holder_SO101.step": { ref: "Base_08p", link: "base_link", urdf: "base_motor_holder_so101_v1.stl" },
  "WaveShare_Mounting_Plate_SO101.step": { ref: "WaveShare_Mounting_Plate_SO101", link: "base_link" },
  "Rotation_Pitch_SO101.step": { ref: "Rotation_Pitch_SO101", link: "shoulder_link", urdf: "rotation_pitch_so101_v1.stl" },
  "Motor_holder_SO101_Base.step": { ref: "Motor_holder_SO101_Base", link: "shoulder_link", urdf: "motor_holder_so101_base_v1.stl" },
  "Upper_arm_SO101.step": { ref: "Upper_arm_SO101", link: "upper_arm_link", urdf: "upper_arm_so101_v1.stl" },
  "Under_arm_SO101.step": { ref: "Under_arm_SO101", link: "lower_arm_link", urdf: "under_arm_so101_v1.stl" },
  "Motor_holder_SO101_Wrist.step": { ref: "Motor_holder_SO101_Wrist", link: "lower_arm_link", urdf: "motor_holder_so101_wrist_v1.stl" },
  "Wrist_Roll_Pitch_SO101.step": { ref: "Wrist_Roll_Pitch_SO100", link: "wrist_link", urdf: "wrist_roll_pitch_so101_v2.stl" },
  "Wrist_Roll_Follower_SO101.step": { ref: "Wrist_Roll_Follower_SO101", link: "gripper_link", urdf: "wrist_roll_follower_so101_v1.stl", arm: "follower" },
  "Moving_Jaw_SO101.step": { ref: "Moving_Jaw_SO101", link: "moving_jaw_link", urdf: "moving_jaw_so101_v1.stl", arm: "follower" },
};
const checks = [];
const placed = {};
for (const [file, f] of Object.entries(FILES)) {
  const r = refPart(f.ref);
  const own = analyses[file]?.products.find((p) => p.kind !== "assembly" && p.bbox);
  if (own) {
    const d = sameBox(own.bbox, r.product.bbox);
    checks.push({ check: `${file} is ${r.name} (bounding box in its own frame)`, mm: r6(d) });
    if (d > 0.01) throw new Error(`${file} does not match ${r.name} in SO101_Assembly.step (${d} mm)`);
  }
  placed[file] = { ...f, T: r.T, from: `SO101_Assembly.step ${r.path} (${r.name})` };
}

// The six servos: the STEP's "ST3215 Servo" sub-assemblies, in chain order, with their horn axes. The servo frame has
// the driving horn's top face at its origin and the horn turning about its +Y (out of the servo).
const servoPaths = A.instances.filter((i) => i.name.startsWith("ST3215 Servo")).sort((a, b) => Number(a.name.split(":").pop()) - Number(b.name.split(":").pop())).map((i) => i.path);
if (servoPaths.length !== 6) throw new Error(`expected 6 servos, found ${servoPaths.length}`);
// STS3215_03a.step's own frame (measured with find_faces): horn axis x = 12.5, y = 0 along +Z, the horn's top face
// at z = 18.7, the case 45.4 long in X and 24.8 wide in Y. Its X, Z and −Y are the STEP servo's X (shifted 12.5),
// Y (shifted 18.7) and Z: the horn faces and axes coincide.
const STS_IN_SERVO = [1, 0, 0, -12.5, 0, 0, 1, -18.7, 0, -1, 0, 0, 0, 0, 0, 1];
const JOINTS = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"];
const SERVO_LINK = ["base_link", "shoulder_link", "upper_arm_link", "lower_arm_link", "wrist_link", "gripper_link"];
const servos = servoPaths.map((p, k) => {
  const W = worldOf(p);
  return { joint: JOINTS[k], link: SERVO_LINK[k], T: mul(W, STS_IN_SERVO), horn: { origin: apply(W, [0, 0, 0]), out: unit(col(W, 1)) }, from: `SO101_Assembly.step ${p} (${instances[p].name}) · STS3215 frame` };
});

// ------------------------------------------------------------------ links and joints through the URDFs
const F = readUrdf(join(DIR, "so101_new_calib.urdf"));
const L = readUrdf(join(DIR, "so101_leader_new_calib.urdf"));
/** Each URDF link's world frame at the STEP's pose, from the first reference part in it. */
const linkWorld = {};
for (const [ln, vis] of Object.entries(F.links)) {
  const ests = vis.flatMap((v) => {
    const file = Object.keys(placed).find((k) => placed[k].urdf === v.mesh);
    return file ? [{ file, W: mul(placed[file].T, inv(v.T)) }] : [];
  });
  if (!ests.length) continue;
  linkWorld[ln] = ests[0].W;
  for (const e of ests.slice(1)) checks.push({ check: `URDF ${ln}: ${e.file} agrees with ${ests[0].file}`, mm: r6(norm(sub(col(e.W, 3), col(ests[0].W, 3)))), deg: r6(rotDiff(e.W, ests[0].W)) });
}
const linkOrigin = (W) => [W[3], W[7], W[11]];

/** A joint on servo k's horn axis: z into the servo (LeRobot's URDF turns that way), x as the URDF has it. */
function jointOn(k, urdfJ, parentW, childW) {
  const s = servos[k];
  const z = s.horn.out.map((v) => -v);
  const J = mul(parentW, urdfJ.T);
  const zu = col(J, 2);
  if (dot(zu, z) < 0.99) throw new Error(`${s.joint}: the URDF axis is ${angleBetween(zu, z).toFixed(2)}° from the STEP's horn axis`);
  const xu = col(J, 0);
  const x = unit(sub(xu, z.map((v) => v * dot(xu, z))));
  // The URDF's reading at the STEP's pose: the child link's turn about the joint from the URDF's zero.
  let reading = 0;
  if (childW) {
    const xc = col(mul(inv(J), childW), 0);
    reading = deg(Math.atan2(xc[1], xc[0]));
  }
  // How far the URDF's joint is from the horn axis the STEP has.
  const o = linkOrigin(J);
  const off = sub(o, s.horn.origin);
  const fromLine = norm(sub(off, z.map((v) => v * dot(off, z))));
  return {
    name: s.joint,
    origin: s.horn.origin.map(r6),
    z_axis: z.map(r6),
    x_axis: x.map(r6),
    reading_deg: Math.round(reading * 10) / 10,
    limits_deg: urdfJ.limit.map((v) => Math.round(deg(v) * 100) / 100),
    urdf_residual: { axis_deg: r6(angleBetween(zu, z)), line_mm: r6(fromLine) },
  };
}
const followerJoints = JOINTS.map((n, k) => {
  const j = F.joints[n];
  return jointOn(k, j, linkWorld[j.parent], linkWorld[j.child]);
});

// The leader: the follower's links up to the wrist, then its own gripper link (the leader wrist roll and the handle)
// and the trigger on the gripper servo.
const gripperW = linkWorld.gripper_link;
const leaderVis = (link, mesh) => L.links[link].find((v) => v.mesh === mesh).T;
const leaderPlaced = {
  "Wrist_Roll_SO101.step": { link: "gripper_link", T: mul(gripperW, leaderVis("gripper_link", "Wrist_Roll_SO101.stl")), from: "so101_leader_new_calib.urdf gripper_link visual, the gripper link found from the follower's wrist roll in SO101_Assembly.step" },
  "Handle_SO101.step": { link: "gripper_link", T: mul(gripperW, leaderVis("gripper_link", "Handle_SO101.stl")), from: "so101_leader_new_calib.urdf gripper_link visual" },
};
// The trigger's joint frame: the URDF's (at 0), turned and moved onto the gripper servo's horn axis from the STEP.
const Jl = mul(gripperW, L.joints.gripper.T);
const trig = jointOn(5, L.joints.gripper, gripperW, null);
const zL = col(Jl, 2);
const turn = cross(zL, trig.z_axis);
const turnAngle = Math.asin(Math.min(1, norm(turn)));
const R = norm(turn) > 1e-12 ? axisAngle(unit(turn), turnAngle) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const o0 = linkOrigin(Jl);
const toLine = sub(o0, trig.origin);
const onLine = trig.origin.map((v, i) => v + trig.z_axis[i] * dot(toLine, trig.z_axis));
let Jc = mul(R, [...Jl.slice(0, 3), 0, ...Jl.slice(4, 7), 0, ...Jl.slice(8, 11), 0, 0, 0, 0, 1]);
Jc = [Jc[0], Jc[1], Jc[2], onLine[0], Jc[4], Jc[5], Jc[6], onLine[1], Jc[8], Jc[9], Jc[10], onLine[2], 0, 0, 0, 1];
leaderPlaced["Trigger_SO101.step"] = { link: "trigger_link", T: mul(Jc, leaderVis("trigger_link", "Trigger_SO101.stl")), from: "so101_leader_new_calib.urdf trigger_link visual at the gripper joint's zero, the joint moved onto the gripper servo's horn axis" };
const leaderJoints = [...followerJoints.slice(0, 5), { ...trig, x_axis: col(Jc, 0).map(r6), reading_deg: 0, limits_deg: L.joints.gripper.limit.map((v) => Math.round(deg(v) * 100) / 100) }];
checks.push({ check: "leader trigger joint: URDF axis to the STEP's horn axis", deg: trig.urdf_residual.axis_deg, mm: trig.urdf_residual.line_mm });
for (const j of followerJoints) checks.push({ check: `follower ${j.name}: URDF joint to the STEP's horn axis`, deg: j.urdf_residual.axis_deg, mm: j.urdf_residual.line_mm });

// ------------------------------------------------------------------ out
const SHARED = ["Base_SO101.step", "Base_motor_holder_SO101.step", "WaveShare_Mounting_Plate_SO101.step", "Rotation_Pitch_SO101.step", "Motor_holder_SO101_Base.step", "Upper_arm_SO101.step", "Under_arm_SO101.step", "Motor_holder_SO101_Wrist.step", "Wrist_Roll_Pitch_SO101.step"];
const LINKS = {
  base_link: "base", shoulder_link: "shoulder", upper_arm_link: "upper_arm", lower_arm_link: "lower_arm", wrist_link: "wrist", gripper_link: "gripper", moving_jaw_link: "jaw", trigger_link: "trigger",
};
const part = (file, p, name) => ({ name: name ?? file.replace(/\.step$/, ""), file, link: LINKS[p.link], transform: round(p.T), from: p.from });
const servoParts = servos.map((s) => ({ name: `STS3215 ${s.joint}`, file: "STS3215_03a.step", link: LINKS[s.link], transform: round(s.T), from: s.from }));
const arm = (specific, joints, parentOf, childOf) => ({
  parts: [...SHARED.map((f) => part(f, placed[f])), ...specific, ...servoParts],
  links: [...new Set([...SHARED.map((f) => LINKS[placed[f].link]), ...specific.map((p) => p.link), ...servoParts.map((p) => p.link)])],
  joints: joints.map((j, k) => ({ ...j, parent: `STS3215 ${JOINTS[k]}`, child: childOf[k], parent_link: LINKS[SERVO_LINK[k]], child_link: parentOf[k] })),
});
const follower = arm(
  [part("Wrist_Roll_Follower_SO101.step", placed["Wrist_Roll_Follower_SO101.step"]), part("Moving_Jaw_SO101.step", placed["Moving_Jaw_SO101.step"])],
  followerJoints,
  ["shoulder", "upper_arm", "lower_arm", "wrist", "gripper", "jaw"],
  ["Rotation_Pitch_SO101", "Upper_arm_SO101", "Under_arm_SO101", "Wrist_Roll_Pitch_SO101", "Wrist_Roll_Follower_SO101", "Moving_Jaw_SO101"],
);
const leader = arm(
  ["Wrist_Roll_SO101.step", "Handle_SO101.step", "Trigger_SO101.step"].map((f) => part(f, leaderPlaced[f])),
  leaderJoints,
  ["shoulder", "upper_arm", "lower_arm", "wrist", "gripper", "trigger"],
  ["Rotation_Pitch_SO101", "Upper_arm_SO101", "Under_arm_SO101", "Wrist_Roll_Pitch_SO101", "Wrist_Roll_SO101", "Trigger_SO101"],
);
// The reference the follower is checked against: the STEP's bounding box (with and without its cable bundles,
// "Component1…7", which no part file has) and its horn axes.
const box = (pred) => {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const l of A.leaves) {
    const p = products[l.product];
    if (!p.bbox || !pred(l, p)) continue;
    for (const c of [0, 1, 2, 3, 4, 5, 6, 7]) {
      const q = apply(l.transform, [p.bbox[c & 1][0], p.bbox[(c >> 1) & 1][1], p.bbox[(c >> 2) & 1][2]]);
      for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], q[i])), (hi[i] = Math.max(hi[i], q[i]));
    }
  }
  return { min: lo.map(r6), max: hi.map(r6) };
};
const cable = (l) => /^Component\d/.test(instances[l.path.split("/").slice(0, 2).join("/")]?.name ?? "");
const out = {
  about: "Generated by tools/so101-placements.mjs from SO101_Assembly.step and the SO-ARM100 URDFs (testdata/step/so101/MANIFEST.json). Transforms are row-major 4×4, mm.",
  reference: {
    file: "testdata/step/SO101_Assembly.step",
    links: 7,
    bbox: box(() => true),
    bbox_without_cables: box((l) => !cable(l)),
    horn_axes: servos.map((s) => ({ joint: s.joint, origin: s.horn.origin.map(r6), out: s.horn.out.map(r6) })),
  },
  checks,
  follower,
  leader,
};
writeFileSync(outFile, `${JSON.stringify(out, null, 1)}\n`);
console.log(`wrote ${outFile}`);
for (const c of checks) console.log(`  ${c.check}: ${c.mm != null ? `${c.mm} mm` : ""}${c.deg != null ? ` ${c.deg}°` : ""}`);
console.log("  follower readings:", followerJoints.map((j) => `${j.name} ${j.reading_deg}° [${j.limits_deg}]`).join(", "));
