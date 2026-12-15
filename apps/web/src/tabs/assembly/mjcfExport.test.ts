import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildUrdf, meshChunks, parseXml, type LinkMesh, type UrdfInput, type XmlNode } from "./urdf";

/** `n` separate triangles in a row (part space, mm), indexed or as a soup. */
function strip(n: number, indexed: boolean): LinkMesh {
  const positions = new Float32Array(n * 9);
  for (let k = 0; k < n; k++) positions.set([k, 0, 0, k + 1, 0, 0, k, 1, 0], k * 9);
  return { name: "strip", positions, indices: indexed ? Uint32Array.from({ length: n * 3 }, (_, i) => i) : null };
}

const soup = (chunks: LinkMesh[][]) => chunks.flatMap((c) => c.flatMap((m) => {
  const out: number[] = [];
  const n = (m.indices ? m.indices.length : m.positions.length / 3);
  for (let i = 0; i < n; i++) {
    const v = m.indices ? m.indices[i] : i;
    out.push(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]);
  }
  return out;
}));

const cube = (s: number, z0: number): Float32Array => {
  const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const [a, b] = [z0, z0 + s];
  return new Float32Array([
    ...q([0, 0, a], [0, s, a], [s, s, a], [s, 0, a]), ...q([0, 0, b], [s, 0, b], [s, s, b], [0, s, b]),
    ...q([0, 0, a], [s, 0, a], [s, 0, b], [0, 0, b]), ...q([0, s, a], [0, s, b], [s, s, b], [s, s, a]),
    ...q([0, 0, a], [0, 0, b], [0, s, b], [0, s, a]), ...q([s, 0, a], [s, s, a], [s, s, b], [s, 0, b]),
  ]);
};
const I: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A body standing on a leg that hangs 100 mm below it, the knee bent 30°. */
function dog(): UrdfInput {
  return {
    robotName: "pup",
    root: "body",
    links: [
      { id: "body", name: "Body", parts: [{ name: "shell", positions: cube(50, 0), indices: null, transform: I, density: 1.24 }] },
      { id: "leg", name: "Leg", parts: [{ name: "shin", positions: cube(10, -100), indices: null, transform: I, density: 1.24 }] },
    ],
    joints: [{ id: "knee", name: "Knee", kind: "revolute", parent: "body", child: "leg", frame: { origin: [0, 0, 0], x: [1, 0, 0], z: [0, 1, 0] }, limits: { min: -90, max: 90 }, value: 30 }],
  };
}

const find = (n: XmlNode, name: string): XmlNode[] => [...(n.name === name ? [n] : []), ...n.children.flatMap((c) => find(c, name))];

describe("meshChunks", () => {
  it("splits a mesh over the limit into pieces without losing or moving a triangle", () => {
    for (const indexed of [true, false]) {
      const m = strip(25, indexed);
      const chunks = meshChunks([m], 10);
      expect(chunks.map((c) => c.reduce((t, x) => t + (x.indices ? x.indices.length : x.positions.length / 3) / 3, 0))).toEqual([10, 10, 5]);
      expect(soup(chunks)).toEqual(soup([[m]]));
    }
  });

  it("keeps small parts whole and packs them up to the limit", () => {
    const chunks = meshChunks([strip(4, false), strip(5, true), strip(3, false), strip(12, false)], 10);
    expect(chunks.map((c) => c.length)).toEqual([2, 1, 1, 1]);
  });
});

describe("MJCF export", () => {
  it("stands a floating base on the floor, writes the assembly keyframe and a scene", () => {
    const out = buildUrdf({ ...dog(), formats: { urdf: true, mjcf: true }, floatingBase: true });
    const z = unzipSync(out.zip);
    expect(Object.keys(z)).toEqual(expect.arrayContaining(["robot.xml", "scene.xml", "examples/view.py", "examples/teleop.py", "examples/joint_sweep.py", "examples/check_model.py", "examples/mj_common.py", "examples/pybullet_sliders.py"]));
    const xml = parseXml(out.mjcf!);
    expect(find(xml, "freejoint")).toHaveLength(1);
    // The lowest point (the shin's bottom, 100 mm below the body origin, swung by the knee) goes to z = 0.
    const root = find(xml, "body")[0];
    const lift = Number(root.attrs.pos!.split(" ")[2]);
    const key = find(xml, "key")[0];
    expect(key.attrs.name).toBe("assembly");
    const qpos = key.attrs.qpos!.split(" ").map(Number);
    expect(qpos).toHaveLength(8);
    expect(qpos.slice(0, 7)).toEqual([0, 0, lift, 1, 0, 0, 0]);
    expect(qpos[7]).toBeCloseTo(Math.PI / 6, 9);
    expect(key.attrs.ctrl!.split(" ").map(Number)[0]).toBeCloseTo(Math.PI / 6, 9);
    // The shin hangs 100 mm below the body origin in the assembly: the root goes up by that much.
    expect(lift).toBeCloseTo(0.1, 6);
    const scene = strFromU8(z["scene.xml"]);
    expect(scene).toContain('<include file="robot.xml"/>');
    expect(scene).toContain('name="floor"');
    const info = strFromU8(z["examples/robot_info.py"]);
    expect(info).toContain("FREE_BASE = True");
    expect(info).toMatch(/"knee": 0\.5235987/);
  });

  it("keeps a fixed base welded and still records the pose", () => {
    const out = buildUrdf({ ...dog(), formats: { urdf: false, mjcf: true } });
    const xml = parseXml(out.mjcf!);
    expect(find(xml, "freejoint")).toHaveLength(0);
    expect(find(xml, "body")[0].attrs.pos).toBeUndefined();
    expect(find(xml, "key")[0].attrs.qpos!.split(" ").map(Number)[0]).toBeCloseTo(Math.PI / 6, 9);
    expect(Object.keys(unzipSync(out.zip))).not.toContain("examples/pybullet_sliders.py");
  });

  it("draws a link over MuJoCo's face limit from lossless pieces, and the URDF from one STL", () => {
    // 210,000 triangles of 2 per square: a flat sheet.
    const n = 105_000;
    const positions = new Float32Array(n * 18);
    for (let k = 0; k < n; k++) positions.set([k, 0, 0, k + 1, 0, 0, k + 1, 1, 0, k, 0, 0, k + 1, 1, 0, k, 1, 0], k * 18);
    const input = dog();
    input.links[0].parts.push({ name: "sheet", positions, indices: null, transform: I, density: 1.24 });
    const out = buildUrdf({ ...input, formats: { urdf: true, mjcf: true } });
    const z = unzipSync(out.zip);
    // The shell (12 triangles) is a piece of its own; the sheet is cut into 200,000 + 10,000.
    const pieces = Object.keys(z).filter((p) => /^meshes\/body_part\d+\.stl$/.test(p));
    expect(pieces).toEqual(["meshes/body_part0.stl", "meshes/body_part1.stl", "meshes/body_part2.stl"]);
    const faces = (p: string) => new DataView(z[p].buffer, z[p].byteOffset).getUint32(80, true);
    expect(pieces.reduce((t, p) => t + faces(p), 0)).toBe(faces("meshes/body.stl"));
    expect(Math.max(...pieces.map(faces))).toBeLessThanOrEqual(200_000);
    const geoms = find(parseXml(out.mjcf!), "geom").filter((g) => /^body/.test(g.attrs.mesh ?? ""));
    expect(geoms.map((g) => g.attrs.mesh)).toEqual(["body_part0", "body_part1", "body_part2"]);
    expect(out.urdf).toContain('filename="meshes/body.stl"');
    expect(out.urdf).not.toContain("body_part");
  });
});
