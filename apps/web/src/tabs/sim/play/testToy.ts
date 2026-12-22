/** A push toy for the tests: four wheels, a gear turned by the front axle, and a wing that a crank and rod flap. */
import type { AssemblyData, M16, SimPartMesh } from "@graphicad/ai-core";

const at = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

function box(x: number, y: number, z: number): SimPartMesh {
  const positions = [-1, 1].flatMap((k) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([i, j]) => [(i * x) / 2, (j * y) / 2, (k * z) / 2]));
  return {
    positions,
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
    density: 1.24,
    box: { min: [-x / 2, -y / 2, -z / 2], max: [x / 2, y / 2, z / 2] },
  };
}

/** A disc about Y. */
function disc(radius: number, width: number, n = 48): SimPartMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const y of [-width / 2, width / 2]) {
    for (let i = 0; i < n; i++) positions.push(radius * Math.cos((2 * Math.PI * i) / n), y, radius * Math.sin((2 * Math.PI * i) / n));
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + i, j, n + j, n + i);
    if (i > 1) indices.push(0, i, i - 1, n, n + i - 1, n + i);
  }
  return { positions, indices, density: 1.24, box: { min: [-radius, -width / 2, -radius], max: [radius, width / 2, radius] } };
}

export function pushToy(): { assembly: AssemblyData; meshes: Map<string, SimPartMesh> } {
  const assembly: AssemblyData = { instances: {}, connectors: {}, mates: {}, relations: {}, groups: {}, explode_steps: {}, path_drives: {} };
  const meshes = new Map<string, SimPartMesh>();
  const place: Record<string, [number, number, number]> = {};
  const part = (id: string, name: string, pos: [number, number, number], mesh: SimPartMesh) => {
    place[id] = pos;
    assembly.instances[id] = { id, name, source: { document: "d", tab: "ps", part: id }, transform: at(...pos), fixed: false, suppressed: false, hidden: false } as AssemblyData["instances"][string];
    meshes.set(id, { ...mesh, name });
  };
  const hinge = (id: string, name: string, a: string, b: string, p: [number, number, number]) => {
    for (const [side, inst] of [["a", a], ["b", b]] as const) {
      const o = place[inst];
      assembly.connectors[`${id}_${side}`] = { id: `${id}_${side}`, instance: inst, origin: [p[0] - o[0], p[1] - o[1], p[2] - o[2]], x_axis: [1, 0, 0], z_axis: [0, 1, 0] };
    }
    assembly.mates[id] = { id, name, kind: "revolute", a: `${id}_a`, b: `${id}_b`, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false };
  };
  part("chassis", "Chassis", [0, 0, 45], box(160, 60, 30));
  part("front", "Front axle", [55, 0, 25], disc(25, 86));
  part("back", "Back axle", [-55, 0, 25], disc(25, 86));
  hinge("m_front", "Front axle", "chassis", "front", [55, 0, 25]);
  hinge("m_back", "Back axle", "chassis", "back", [-55, 0, 25]);
  part("gear", "Gear", [0, 0, 50], disc(10, 6));
  part("pinion", "Pinion", [20, 0, 50], disc(5, 6));
  hinge("m_gear", "Gear", "chassis", "gear", [0, 0, 50]);
  hinge("m_pinion", "Pinion", "chassis", "pinion", [20, 0, 50]);
  part("wing", "Wing", [12, 50, 70], box(30, 4, 4));
  part("rod", "Rod", [44, 48, 47.5], box(4, 3, 50));
  hinge("m_wing", "Wing", "chassis", "wing", [0, 50, 70]);
  hinge("m_crank", "Crank pin", "front", "rod", [63, 48, 25]);
  hinge("m_rod", "Rod end", "rod", "wing", [25, 48, 70]);
  const gear = (id: string, a: string, b: string, ratio: number) => {
    assembly.relations[id] = { id, name: id, kind: { type: "gear", ratio }, mate_a: a, mate_b: b, reverse: true, suppressed: false } as AssemblyData["relations"][string];
  };
  gear("r1", "m_front", "m_gear", 0.5);
  gear("r2", "m_gear", "m_pinion", 2);
  return { assembly, meshes };
}
