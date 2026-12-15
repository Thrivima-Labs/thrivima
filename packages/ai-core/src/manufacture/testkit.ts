/** Fixtures for the manufacturing tests: sheet-metal and plate bodies, studios and assemblies, without a kernel. */
import type { AssemblyData, Instance } from "../assembly";
import type { SheetView } from "../sheetMetal";
import type { BodyView, PartStudio, RegenView, Vec3 } from "../types";
import type { ManufactureDoc, StudioSource } from "./flat";
import type { P2 } from "./geom";

const rectLoop = (x: number, y: number, w: number, h: number): { type: "line"; a: P2; b: P2 }[] => {
  const c: P2[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return c.map((p, i) => ({ type: "line", a: p, b: c[(i + 1) % 4] }));
};

/** A flat sheet-metal body: a w × h outline with round holes, at thickness t. */
export function sheetBody(id: string, name: string, w: number, h: number, t: number, holes: { x: number; y: number; r: number }[] = [], material = "aluminium_5052", bends = 0): BodyView {
  const outer = rectLoop(0, 0, w, h);
  const loops = [
    { outer: true, points: [[0, 0], [w, 0], [w, h], [0, h]] as P2[], edges: outer },
    ...holes.map((c) => ({ outer: false, points: [[c.x - c.r, c.y]] as P2[], edges: [{ type: "circle" as const, center: [c.x, c.y] as P2, radius: c.r }] })),
  ];
  const area = w * h - holes.reduce((s, c) => s + Math.PI * c.r * c.r, 0);
  const sheet = {
    thickness: t, bend_radius: t, k_factor: 0.43, base_feature: "f1", rules: { material, thickness: t, bend_radius: t, k_factor: 0.43, allowance: "k_factor", relief: "none", relief_ratio: 1, corner_relief: "none", corner_relief_size: 0, min_flange: 0, source: "test" },
    fixed_face: "face:f1.top",
    flat: { frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] }, min: [0, 0] as P2, max: [w, h] as P2, size: [w, h] as P2, area, loops, bends: Array.from({ length: bends }, (_, i) => ({ id: `B${i + 1}`, face: "", faces: [], feature: "f2", direction: "up" as const, angle: 90, radius: t, k_factor: 0.43, allowance: 3, length: h, line: [[w / 2, 0], [w / 2, h]] as [P2, P2], start: [[0, 0], [0, 0]] as [P2, P2], end: [[0, 0], [0, 0]] as [P2, P2] })) },
    checks: [],
  } as unknown as SheetView;
  return { id, name, kind: "solid", faces: [], edges: [], volume: area * t, sheet };
}

/** A plate (not sheet metal) as a closed mesh: w × h × t with an optional rectangular hole, or a disc of diameter w when round. */
export function plateBody(id: string, name: string, w: number, h: number, t: number, o: { hole?: [number, number, number, number]; round?: boolean } = {}): BodyView {
  const pos: number[] = [];
  const idx: number[] = [];
  const v = (x: number, y: number, z: number) => (pos.push(x, y, z), pos.length / 3 - 1);
  const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);
  let area = w * h;
  if (o.round) {
    const N = 32, r = w / 2;
    const top = v(r, r, t), bot = v(r, r, 0);
    const ring = (z: number) => Array.from({ length: N }, (_, i) => v(r + r * Math.cos((2 * Math.PI * i) / N), r + r * Math.sin((2 * Math.PI * i) / N), z));
    const rt = ring(t), rb = ring(0);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      idx.push(top, rt[i], rt[j]);
      idx.push(bot, rb[j], rb[i]);
      quad(rb[i], rb[j], rt[j], rt[i]);
    }
    area = Math.PI * r * r;
  } else {
    const [hx, hy, hw, hh] = o.hole ?? [0, 0, 0, 0];
    const z = (zz: number) => ({ o: [v(0, 0, zz), v(w, 0, zz), v(w, h, zz), v(0, h, zz)], i: o.hole ? [v(hx, hy, zz), v(hx + hw, hy, zz), v(hx + hw, hy + hh, zz), v(hx, hy + hh, zz)] : [] });
    const T = z(t), B = z(0);
    if (o.hole) {
      for (let k = 0; k < 4; k++) {
        const m = (k + 1) % 4;
        quad(T.o[k], T.o[m], T.i[m], T.i[k]);
        quad(B.o[m], B.o[k], B.i[k], B.i[m]);
        quad(T.i[m], T.i[k], B.i[k], B.i[m]);
      }
      area -= hw * hh;
    } else {
      quad(T.o[0], T.o[1], T.o[2], T.o[3]);
      quad(B.o[3], B.o[2], B.o[1], B.o[0]);
    }
    for (let k = 0; k < 4; k++) {
      const m = (k + 1) % 4;
      quad(B.o[k], B.o[m], T.o[m], T.o[k]);
    }
  }
  return {
    id, name, kind: "solid", volume: area * t,
    faces: [{ ref: `face:${id}.top`, type: "plane", area, normal: [0, 0, 1] as Vec3, origin: [0, 0, t] as Vec3 }, { ref: `face:${id}.bottom`, type: "plane", area, normal: [0, 0, -1] as Vec3, origin: [0, 0, 0] as Vec3 }],
    edges: [], mesh: { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) },
  };
}

/** A closed box mesh, for the print tests: minimum corner at the origin. */
export function boxBody(id: string, name: string, w: number, d: number, h: number): BodyView {
  const p = [0, 0, 0, w, 0, 0, w, d, 0, 0, d, 0, 0, 0, h, w, 0, h, w, d, h, 0, d, h];
  const q = (a: number, b: number, c: number, e: number) => [a, b, c, a, c, e];
  const indices = [...q(3, 2, 1, 0), ...q(4, 5, 6, 7), ...q(0, 1, 5, 4), ...q(1, 2, 6, 5), ...q(2, 3, 7, 6), ...q(3, 0, 4, 7)];
  return { id, name, kind: "solid", faces: [], edges: [], volume: w * d * h, mesh: { positions: Float32Array.from(p), indices: Uint32Array.from(indices) } };
}

export function studio(id: string, name: string, bodies: BodyView[], parts: Record<string, Record<string, unknown>> = {}, members?: RegenView["members"]): StudioSource {
  const ps: PartStudio = { variables: {}, features: {}, collections: { parts } };
  return { id, name, ps, regen: { bodies, features: {}, ...(members ? { members } : {}) } };
}

export function instance(id: string, name: string, tab: string, part: string): Instance {
  return { id, name, kind: "part", source: { document: "d", tab, part }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: false, suppressed: false, hidden: false };
}

export function assembly(id: string, name: string, instances: Instance[], steps: AssemblyData["explode_steps"] = {}): ManufactureDoc["assemblies"][number] {
  return { id, name, data: { instances: Object.fromEntries(instances.map((i) => [i.id, i])), connectors: {}, mates: {}, relations: {}, explode_steps: steps, groups: {}, path_drives: {} } };
}

export const doc = (studios: StudioSource[], assemblies: ManufactureDoc["assemblies"] = []): ManufactureDoc => ({ name: "Test robot", studios, assemblies });
