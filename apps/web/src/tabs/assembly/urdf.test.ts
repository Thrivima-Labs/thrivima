import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { M16 } from "./model";
import { buildUrdf, matrixFromRpy, parseXml, rpyFromMatrix, urdfJointAxes, urdfLinkPoses, urdfName, validateUrdf, type UrdfInput, type UrdfJoint, type UrdfPart, type V3 } from "./urdf";

/** An axis-aligned box (part space, mm) as a face-by-face triangle soup, outward facing. */
function box(sx: number, sy: number, sz: number): Float32Array {
  const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  return new Float32Array([
    ...q([0, 0, 0], [0, sy, 0], [sx, sy, 0], [sx, 0, 0]),
    ...q([0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz]),
    ...q([0, 0, 0], [sx, 0, 0], [sx, 0, sz], [0, 0, sz]),
    ...q([0, sy, 0], [0, sy, sz], [sx, sy, sz], [sx, sy, 0]),
    ...q([0, 0, 0], [0, 0, sz], [0, sy, sz], [0, sy, 0]),
    ...q([sx, 0, 0], [sx, sy, 0], [sx, sy, sz], [sx, 0, sz]),
  ]);
}

const mul = (a: readonly number[], b: readonly number[]): M16 => {
  const o: number[] = [];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o.push(a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c]);
  return o;
};
const inv = (m: M16): M16 => {
  const t = [m[3], m[7], m[11]];
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  return [r[0], r[1], r[2], -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]), r[3], r[4], r[5], -(r[3] * t[0] + r[4] * t[1] + r[5] * t[2]), r[6], r[7], r[8], -(r[6] * t[0] + r[7] * t[1] + r[8] * t[2]), 0, 0, 0, 1];
};
const apply = (m: readonly number[], p: readonly number[]): V3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as V3;
/** Rotation of `deg` about a unit axis through `at` (mm), row-major. */
function turn(axis: V3, deg: number, at: V3 = [0, 0, 0]): M16 {
  const [x, y, z] = axis;
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  const R = [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
  const Ra = [0, 1, 2].map((i) => R[i * 3] * at[0] + R[i * 3 + 1] * at[1] + R[i * 3 + 2] * at[2]);
  return [R[0], R[1], R[2], at[0] - Ra[0], R[3], R[4], R[5], at[1] - Ra[1], R[6], R[7], R[8], at[2] - Ra[2], 0, 0, 0, 1];
}
const shift = (t: V3): M16 => [1, 0, 0, t[0], 0, 1, 0, t[1], 0, 0, 1, t[2], 0, 0, 0, 1];
const rotV = (m: M16, v: V3): V3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as V3;
const close3 = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.every((v, k) => Math.abs(v - b[k]) <= eps);

const part = (name: string, size: V3, transform: M16, density: number | null = 1.24): UrdfPart => ({ name, positions: box(...size), indices: null, transform, density });

/** STL triangle corners (metres, link frame) from a binary STL. */
function stlCorners(data: Uint8Array): V3[] {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = dv.getUint32(80, true);
  const out: V3[] = [];
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
    const o = 84 + t * 50 + 12 + k * 12;
    out.push([dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]);
  }
  return out;
}

/**
 * A three-link arm at a bent pose: a base, an upper arm turning about the
 * vertical axis at (0, 0, 40) and a forearm turning about a tilted axis at
 * the arm's tip. The parts are placed as the assembly holds them after the
 * joints moved by `v1` and `v2` degrees from their zero.
 */
function arm(v1: number, v2: number, opts: { reverse2?: boolean } = {}): UrdfInput {
  const j1At: V3 = [0, 0, 40];
  const pose1 = turn([0, 0, 1], v1, j1At);
  // Joint 2's frame at zero, on the upper arm: axis tilted in the xz plane.
  const z2 = [Math.SQRT1_2, 0, Math.SQRT1_2] as V3, x2 = [Math.SQRT1_2, 0, -Math.SQRT1_2] as V3, o2 = [0, 0, 140] as V3;
  const f2 = { origin: apply(pose1, o2), x: rotV(pose1, x2), z: rotV(pose1, z2) };
  const pose2 = mul(turn(f2.z, v2, f2.origin), pose1);
  const j2: UrdfJoint = {
    id: "j2", name: "Elbow", kind: "revolute", parent: "upper", child: "fore", frame: f2, limits: { min: -90, max: 90 }, value: v2,
  };
  if (opts.reverse2) {
    // The same hinge mated from the forearm's side: connector A is the
    // forearm's (where B was), and both connectors are flipped (half a turn
    // about x) so the value still runs the same way: B = A'·Rz(v2).
    j2.parent = "fore";
    j2.child = "upper";
    j2.frame = { origin: f2.origin, x: rotV(turn(f2.z, v2, f2.origin), f2.x), z: [-f2.z[0], -f2.z[1], -f2.z[2]] };
  }
  return {
    robotName: "Test Arm",
    root: "base",
    links: [
      { id: "base", name: "Base", parts: [part("plate", [60, 60, 40], shift([-30, -30, 0]), 2.7)] },
      { id: "upper", name: "Upper arm", parts: [part("bar", [20, 20, 100], mul(pose1, shift([-10, -10, 40])))] },
      { id: "fore", name: "Forearm", parts: [part("bar", [10, 10, 80], mul(pose2, shift([-5, -5, 140])))] },
    ],
    joints: [
      { id: "j1", name: "Shoulder pan", kind: "revolute", parent: "base", child: "upper", frame: { origin: apply(pose1, j1At), x: rotV(pose1, [1, 0, 0]), z: [0, 0, 1] }, limits: { min: -120, max: 120 }, value: v1 },
      j2,
    ],
  };
}

const rad = (d: number) => (d * Math.PI) / 180;

/** Every exported mesh, placed by forward kinematics at `q`, must land on its assembly position. */
function expectMeshesAt(input: UrdfInput, q: Record<string, number>) {
  const out = buildUrdf(input);
  const poses = urdfLinkPoses(out.urdf, q);
  for (const l of input.links) {
    const name = urdfName(l.name, "link");
    const file = out.files.find((f) => f.path === `meshes/${name}.stl`)!;
    const corners = stlCorners(file.data);
    const expected: V3[] = [];
    for (const p of l.parts) for (let i = 0; i < p.positions.length; i += 3) expected.push(apply(p.transform, [p.positions[i], p.positions[i + 1], p.positions[i + 2]]).map((v) => v / 1000) as V3);
    expect(corners.length).toBe(expected.length);
    corners.forEach((c, k) => expect(close3(apply(poses[name], c), expected[k], 1e-6)).toBe(true));
  }
  return out;
}

describe("buildUrdf", () => {
  it("writes a valid URDF whose joint axes are the mates' axes at zero", () => {
    const input = arm(0, 0);
    const out = buildUrdf(input);
    expect(validateUrdf(out.urdf, out.files.map((f) => f.path))).toEqual([]);
    expect(out.warnings).toEqual([]);
    const axes = urdfJointAxes(out.urdf);
    expect(Object.keys(axes)).toEqual(["shoulder_pan", "elbow"]);
    expect(close3(axes.shoulder_pan.axis, [0, 0, 1])).toBe(true);
    expect(close3(axes.shoulder_pan.origin, [0, 0, 0.04])).toBe(true);
    expect(close3(axes.elbow.axis, [Math.SQRT1_2, 0, Math.SQRT1_2])).toBe(true);
    expect(close3(axes.elbow.origin, [0, 0, 0.14])).toBe(true);
    expect(out.urdf).toContain('<limit lower="-2.0943951" upper="2.0943951" effort="10" velocity="10"/>');
    expectMeshesAt(input, {});
  });

  it("puts q = 0 at the mates' zero and reproduces the current pose at q = value", () => {
    const input = arm(35, -50);
    const out = expectMeshesAt(input, { shoulder_pan: rad(35), elbow: rad(-50) });
    // At zero the joints sit where the unbent arm has them.
    const zero = urdfJointAxes(out.urdf);
    expect(close3(zero.elbow.axis, [Math.SQRT1_2, 0, Math.SQRT1_2])).toBe(true);
    expect(close3(zero.elbow.origin, [0, 0, 0.14])).toBe(true);
    // At the current values they sit on the given frames.
    const now = urdfJointAxes(out.urdf, { shoulder_pan: rad(35), elbow: rad(-50) });
    const f2 = input.joints[1].frame;
    expect(close3(now.elbow.axis, f2.z)).toBe(true);
    expect(close3(now.elbow.origin, f2.origin.map((v) => v / 1000))).toBe(true);
  });

  it("reverses a joint whose connector A is on the child, keeping the direction of motion", () => {
    // Root at the forearm: the shoulder and the elbow both point the other way.
    const fwd = arm(20, 30);
    const rev: UrdfInput = { ...arm(20, 30), root: "fore" };
    const a = buildUrdf(fwd), b = buildUrdf(rev);
    expect(validateUrdf(b.urdf, b.files.map((f) => f.path))).toEqual([]);
    expect(b.urdf).toContain('<parent link="forearm"/>');
    expect(b.urdf).toContain("turned half a turn about x");
    // The XML keeps 9 significant digits, hence 1e-7. Link frames differ between the two (each link's frame is its parent
    // joint's), so compare how the bodies move: a body's motion from the
    // assembly pose is pose(q) · pose(q_now)⁻¹.
    const now = { shoulder_pan: rad(20), elbow: rad(30) };
    const na = urdfLinkPoses(a.urdf, now), nb = urdfLinkPoses(b.urdf, now);
    for (const q of [now, { shoulder_pan: rad(-70), elbow: rad(55) }, { shoulder_pan: rad(5), elbow: rad(-80) }]) {
      const pa = urdfLinkPoses(a.urdf, q), pb = urdfLinkPoses(b.urdf, q);
      const motion = (p: Record<string, M16>, n: Record<string, M16>, l: string) => mul(p[l], inv(n[l]));
      for (const [x, y] of [["base", "upper_arm"], ["upper_arm", "forearm"], ["base", "forearm"]]) {
        const ra = mul(inv(motion(pa, na, x)), motion(pa, na, y)), rb = mul(inv(motion(pb, nb, x)), motion(pb, nb, y));
        expect(ra.map((v, k) => Math.abs(v - rb[k])).every((d) => d < 1e-7), `${x} → ${y} at ${JSON.stringify(q)}: ${ra.map((v) => v.toFixed(4))} vs ${rb.map((v) => v.toFixed(4))}`).toBe(true);
      }
    }
    expectMeshesAt(rev, { shoulder_pan: rad(20), elbow: rad(30) });
  });

  it("orients a joint given from the child's side", () => {
    const input = arm(10, 25, { reverse2: true });
    const out = expectMeshesAt(input, { shoulder_pan: rad(10), elbow: rad(25) });
    expect(validateUrdf(out.urdf)).toEqual([]);
    expect(out.urdf.match(/<parent link="upper_arm"\/>/g)?.length).toBe(1);
    // It is the same robot as the one mated from the arm's side.
    const same = buildUrdf(arm(10, 25)).urdf;
    for (const q of [{}, { shoulder_pan: rad(10), elbow: rad(25) }] as Record<string, number>[]) {
      const a = urdfJointAxes(out.urdf, q), b = urdfJointAxes(same, q);
      expect(close3(a.elbow.axis, b.elbow.axis, 1e-9) && close3(a.elbow.origin, b.elbow.origin, 1e-9)).toBe(true);
    }
  });

  it("computes link masses in the link frame and flags unknown densities", () => {
    const input = arm(0, 0);
    input.links[2].parts[0].density = null;
    const out = buildUrdf(input);
    const base = out.links.find((l) => l.id === "base")!;
    expect(base.massKg).toBeCloseTo(0.3888, 9); // 144 cm³ × 2.7 g/cm³
    expect(base.densityFlagged).toBe(false);
    expect(base.openMesh).toBe(false);
    expect(base.triangles).toBe(12);
    const fore = out.links.find((l) => l.id === "fore")!;
    expect(fore.densityFlagged).toBe(true);
    expect(fore.massKg).toBeCloseTo(8 * 1.24 / 1000, 9);
    expect(out.warnings.some((w) => w.includes("forearm/bar"))).toBe(true);
    expect(out.urdf).toContain("forearm/bar");
    // The forearm's frame is the elbow's frame: its COM lies on the axis... 40 mm along the bar from the joint.
    const doc = parseXml(out.urdf);
    const link = doc.children.find((c) => c.name === "link" && c.attrs.name === "base")!;
    const com = link.children.find((c) => c.name === "inertial")!.children.find((c) => c.name === "origin")!.attrs.xyz.split(" ").map(Number);
    expect(close3(com, [0, 0, 0.02])).toBe(true);
    const inertia = link.children.find((c) => c.name === "inertial")!.children.find((c) => c.name === "inertia")!.attrs;
    const m = 0.3888;
    expect(Number(inertia.ixx)).toBeCloseTo((m / 12) * (0.06 ** 2 + 0.04 ** 2), 9);
    expect(Number(inertia.izz)).toBeCloseTo((m / 12) * (0.06 ** 2 + 0.06 ** 2), 9);
  });

  it("guards empty links with a tiny mass", () => {
    const input = arm(0, 0);
    input.links.push({ id: "tip", name: "Tool frame", parts: [] });
    input.joints.push({ id: "j3", name: "tool", kind: "fastened", parent: "fore", child: "tip", frame: { origin: [0, 0, 220], x: [1, 0, 0], z: [0, 0, 1] } });
    const out = buildUrdf(input);
    expect(validateUrdf(out.urdf, out.files.map((f) => f.path))).toEqual([]);
    const tip = out.links.find((l) => l.id === "tip")!;
    expect(tip.degenerate).toBe(true);
    expect(tip.massKg).toBeGreaterThan(0);
    expect(out.urdf).toContain('<joint name="tool" type="fixed">');
    expect(out.files.some((f) => f.path === "meshes/tool_frame.stl")).toBe(false);
  });

  it("maps joint kinds and drops what a tree cannot hold", () => {
    const input = arm(0, 0);
    input.joints[0].limits = { min: -90 };
    input.links.push(
      { id: "slide", name: "Slide", parts: [part("s", [5, 5, 5], shift([100, 0, 0]))] },
      { id: "spin", name: "Spin", parts: [part("s", [5, 5, 5], shift([0, 100, 0]))] },
      { id: "lost", name: "Lost", parts: [part("s", [5, 5, 5], shift([0, -100, 0]))] },
    );
    const frame = { origin: [0, 0, 0] as V3, x: [1, 0, 0] as V3, z: [1, 0, 0] as V3 };
    input.joints.push(
      { id: "s", name: "Slide", kind: "slider", parent: "base", child: "slide", frame },
      { id: "c", name: "Spin", kind: "cylindrical", parent: "base", child: "spin", frame, limits: { min: 0, max: 180 } },
      { id: "loop", name: "Loop", kind: "revolute", parent: "fore", child: "base", frame },
      { id: "self", name: "Self", kind: "fastened", parent: "base", child: "base", frame },
    );
    const out = buildUrdf(input);
    expect(validateUrdf(out.urdf, out.files.map((f) => f.path))).toEqual([]);
    expect(out.urdf).toContain('<joint name="shoulder_pan" type="continuous">');
    expect(out.urdf).toContain('<joint name="slide" type="prismatic">');
    expect(out.urdf).toContain('<limit lower="-1" upper="1" effort="100" velocity="0.5"/>');
    expect(out.urdf).toContain('<joint name="spin" type="revolute">');
    expect(out.urdf).not.toContain('name="loop"');
    expect(out.urdf).not.toContain('name="lost"');
    const w = out.warnings.join("\n");
    for (const s of ["only one limit", "±1 m", "slide is dropped", "kinematic loop", "to itself", '"Lost" is not connected']) expect(w).toContain(s);
    // A slider's axis is along x in the frame given; in the URDF it is z of the child frame.
    expect(close3(urdfJointAxes(out.urdf).slide.axis, [1, 0, 0])).toBe(true);
  });

  it("makes names URDF-safe and unique", () => {
    expect(urdfName("Shoulder Pan", "joint")).toBe("shoulder_pan");
    expect(urdfName("1st <link> & \"more\"", "link")).toBe("link_1st_link_more");
    expect(urdfName("Gelenk ä", "joint")).toBe("gelenk_a");
    expect(urdfName("***", "joint")).toBe("joint");
    const input = arm(0, 0);
    input.links[1].name = "Base";
    input.joints[1].name = "Shoulder-pan";
    const out = buildUrdf(input);
    expect(out.urdf).toContain('<link name="base_2">');
    expect(out.urdf).toContain('<joint name="shoulder_pan_2"');
    expect(validateUrdf(out.urdf)).toEqual([]);
  });

  it("zips the URDF, one STL per link and the URDF examples", () => {
    const out = buildUrdf(arm(0, 0));
    const z = unzipSync(out.zip);
    expect(Object.keys(z).sort()).toEqual([
      "examples/README.md", "examples/pybullet_sliders.py", "examples/robot_info.py", "meshes/base.stl", "meshes/forearm.stl", "meshes/upper_arm.stl", "robot.urdf",
    ]);
    expect(strFromU8(z["robot.urdf"])).toBe(out.urdf);
    expect(z["meshes/base.stl"].length).toBe(84 + 12 * 50);
    expect(out.urdf).toContain('<mesh filename="meshes/base.stl"/>');
  });
});

describe("rpy", () => {
  it("round-trips rotations through rpy, including gimbal lock", () => {
    const cases: V3[] = [[0, 0, 0], [0.3, -0.4, 2.9], [-3, 1.2, -0.7], [1, Math.PI / 2, 0.4], [0.2, -Math.PI / 2, -2], [Math.PI, 0, Math.PI]];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let k = 0; k < 50; k++) cases.push([rnd() * Math.PI, (rnd() * Math.PI) / 2, rnd() * Math.PI]);
    for (const c of cases) {
      const m = matrixFromRpy(c);
      const back = matrixFromRpy(rpyFromMatrix(m));
      expect(close3(back.slice(0, 3), m.slice(0, 3), 1e-9) && close3(back.slice(4, 7), m.slice(4, 7), 1e-9) && close3(back.slice(8, 11), m.slice(8, 11), 1e-9)).toBe(true);
    }
  });

  it("stays exact next to gimbal lock, with rounding noise in the frame (a mate frame tilted 90°)", () => {
    // Pitch a hair off ±90° and 1e-10 of noise in every element, as composed mate frames have: roll and yaw
    // are then ill-conditioned on their own, but the rpy must still give back this rotation.
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let k = 0; k < 200; k++) {
      const off = [1e-9, 1e-8, 3e-8, 1e-7, 1e-6][k % 5] * (k % 2 ? 1 : -1);
      const pitch = (k % 4 < 2 ? 1 : -1) * Math.PI / 2 + off;
      const m = matrixFromRpy([rnd() * Math.PI, pitch, rnd() * Math.PI]).map((v, i) => (i % 4 === 3 || i >= 12 ? v : v + rnd() * 1e-10));
      const back = matrixFromRpy(rpyFromMatrix(m));
      const err = Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => Math.abs(back[i] - m[i])));
      expect(err).toBeLessThan(1e-8);
    }
  });

  it("uses URDF's fixed-axis convention (yaw applied last)", () => {
    // roll 90° then yaw 90°: the y axis goes to z, then stays; x goes to y.
    const m = matrixFromRpy([Math.PI / 2, 0, Math.PI / 2]);
    expect(close3(rotV(m, [1, 0, 0]), [0, 1, 0])).toBe(true);
    expect(close3(rotV(m, [0, 1, 0]), [0, 0, 1])).toBe(true);
  });
});

describe("validateUrdf", () => {
  const link = (n: string, extra = "") => `<link name="${n}">${extra}</link>`;
  const joint = (n: string, p: string, c: string, body = '<axis xyz="0 0 1"/><limit lower="-1" upper="1" effort="1" velocity="1"/>', type = "revolute") =>
    `<joint name="${n}" type="${type}"><parent link="${p}"/><child link="${c}"/>${body}</joint>`;
  const robot = (...xs: string[]) => `<?xml version="1.0"?>\n<!-- c -->\n<robot name="r">${xs.join("")}</robot>`;

  it("accepts a minimal robot", () => {
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b")))).toEqual([]);
  });

  it("reports malformed XML", () => {
    expect(validateUrdf("<robot name='r'><link name='a'></robot>")[0]).toMatch(/not well-formed/);
    expect(validateUrdf("<robot name=r/>")[0]).toMatch(/not quoted/);
    expect(validateUrdf('<robot name="a" name="b"/>')[0]).toMatch(/duplicate/);
    expect(validateUrdf('<robot name="r"/><robot name="s"/>')[0]).toMatch(/second root/);
  });

  it("reports tree errors", () => {
    expect(validateUrdf(robot(link("a"), link("b")))).toEqual([expect.stringMatching(/2 root links/)]);
    expect(validateUrdf(robot(link("a"), link("b"), link("c"), joint("j", "a", "b"), joint("k", "c", "b"))).join()).toMatch(/more than one joint/);
    expect(validateUrdf(robot(link("a"), link("b"), link("c"), joint("j", "a", "b"), joint("k", "c", "b"), joint("l", "b", "c"))).join()).toMatch(/more than one joint/);
    expect(validateUrdf(robot(link("a"), link("b"), link("c"), joint("j", "a", "b"), joint("k", "c", "b"), joint("l", "b", "c"))).join()).not.toMatch(/^$/);
    expect(validateUrdf(robot(link("a"), link("b"), link("c"), joint("j", "a", "b"), joint("l", "b", "c"), joint("m", "c", "b"))).join()).toMatch(/more than one joint/);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "b", "a"), joint("k", "a", "b"))).join()).toMatch(/cycle/);
    expect(validateUrdf(robot(link("a"), joint("j", "a", "x"))).join()).toMatch(/"x" does not exist/);
  });

  it("reports joint errors", () => {
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", '<axis xyz="0 0 1"/>'))).join()).toMatch(/needs a <limit>/);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", '<axis xyz="0 0 1"/><limit lower="1" upper="-1" effort="1" velocity="1"/>'))).join()).toMatch(/above the upper/);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", '<axis xyz="0 0 1"/><limit lower="-1" upper="1" velocity="1"/>'))).join()).toMatch(/effort/);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", '<axis xyz="0 0 0"/><limit lower="-1" upper="1" effort="1" velocity="1"/>'))).join()).toMatch(/axis/);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", "", "hinge"))).join()).toMatch(/unknown type/);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", '<axis xyz="0 0 0"/>', "fixed")))).toEqual([]);
    expect(validateUrdf(robot(link("a"), link("b"), joint("j", "a", "b", "<axis/>", "continuous")))).toEqual([]);
  });

  it("reports mass, inertia and mesh errors", () => {
    const inertial = (m: string, i: string) => `<inertial><mass value="${m}"/><inertia ${i}/></inertial>`;
    const ok = 'ixx="1" ixy="0" ixz="0" iyy="1" iyz="0" izz="1"';
    expect(validateUrdf(robot(link("a", inertial("1", ok))))).toEqual([]);
    expect(validateUrdf(robot(link("a", inertial("0", ok)))).join()).toMatch(/mass must be positive/);
    expect(validateUrdf(robot(link("a", inertial("1", 'ixx="1" ixy="0" ixz="0" iyy="1" iyz="0" izz="3"')))).join()).toMatch(/triangle/);
    expect(validateUrdf(robot(link("a", inertial("1", 'ixx="0" ixy="0" ixz="0" iyy="0" iyz="0" izz="0"')))).join()).toMatch(/positive definite/);
    const mesh = '<visual><geometry><mesh filename="meshes/a.stl"/></geometry></visual>';
    expect(validateUrdf(robot(link("a", mesh)), ["meshes/a.stl"])).toEqual([]);
    expect(validateUrdf(robot(link("a", mesh)), []).join()).toMatch(/not in the package/);
  });
});
