/**
 * auto_program and recognize_holes (ai-core cam.ts) on the real gc-cam kernel
 * (the Node WASM build the MCP server runs): a 60 × 40 × 8 plate with four
 * ⌀3.4 holes and a ⌀10 bore, meshed by Manifold. The program is kept as one
 * batch op, then generated and simulated; running it again replaces its own
 * operations and keeps the user's.
 */
import { describe, expect, it } from "vitest";
import { camTools, planHoles, type CamHost, type Document, type Op } from "@graphicad/ai-core";
import { camKernel } from "./camKernel";

interface Mesh { positions: Float32Array; indices: Uint32Array }
type ManifoldTop = { setup(): void; Manifold: { cube(size: number[], center?: boolean): M; cylinder(h: number, r: number, r2: number, seg: number, center?: boolean): M } };
type M = { subtract(o: M): M; translate(v: number[]): M; getMesh(): { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number } };

async function plate(): Promise<Mesh> {
  const mod = (await import("manifold-3d")).default as unknown as () => Promise<ManifoldTop>;
  const w = await mod();
  w.setup();
  let p = w.Manifold.cube([60, 40, 8]);
  for (const [x, y] of [[8, 8], [52, 8], [52, 32], [8, 32]]) p = p.subtract(w.Manifold.cylinder(20, 1.7, 1.7, 48).translate([x, y, -5]));
  p = p.subtract(w.Manifold.cylinder(20, 5, 5, 64).translate([30, 20, -5]));
  const m = p.getMesh();
  const n = m.vertProperties.length / m.numProp;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) positions[3 * i + k] = m.vertProperties[i * m.numProp + k];
  return { positions, indices: m.triVerts };
}

function host(mesh: Mesh) {
  let doc: Document = {
    id: "d", name: "Plate", tabs: { ps: { id: "ps", name: "Component 1", order: "a", kind: { type: "part_studio", features: {}, variables: {} } as never } },
  } as Document;
  const applied: Op[] = [];
  const apply1 = (d: Document, op: Op): Document => {
    const o = op as unknown as Record<string, any>;
    if (o.op === "batch") return o.ops.reduce(apply1, d);
    if (o.op === "create_tab") return { ...d, tabs: { ...d.tabs, [o.tab.id]: o.tab } };
    if (o.op === "set_entry") {
      const t = d.tabs[o.tab] as any;
      const c = { ...(t.kind.collections ?? {}) };
      const coll = { ...(c[o.collection] ?? {}) };
      if (o.value == null) delete coll[o.id];
      else coll[o.id] = o.value;
      c[o.collection] = coll;
      return { ...d, tabs: { ...d.tabs, [o.tab]: { ...t, kind: { ...t.kind, collections: c } } } };
    }
    throw new Error(`unexpected op ${o.op}`);
  };
  let n = 0;
  let key = 0;
  const h: CamHost = {
    doc: () => doc,
    async apply(op) {
      applied.push(op);
      doc = apply1(doc, op);
      return { ok: true };
    },
    orderKeyBetween: (a) => `k${String(++key).padStart(4, "0")}${a ? "" : ""}`,
    newId: (p) => `${p}${++n}`,
    async regenTab() {
      return {
        bodies: [{
          id: "b1", name: "Plate", kind: "solid", volume: 60 * 40 * 8, edges: [],
          faces: [{ ref: "face:top", type: "plane", area: 2400, normal: [0, 0, 1], origin: [30, 20, 8] }, { ref: "face:bottom", type: "plane", area: 2400, normal: [0, 0, -1], origin: [30, 20, 0] }],
          mesh: { positions: mesh.positions, indices: mesh.indices },
        }],
        features: {},
      } as never;
    },
    cam: camKernel,
  };
  return { h, applied, doc: () => doc };
}

describe("auto_program on gc-cam", () => {
  it("plans holes: drills where one fits, a helical bore where none does", () => {
    const lib = { "std-drill-34": { name: "Ø3.4 drill", number: 11, kind: "drill" as const, diameter: 3.4 }, "std-flat-6": { name: "Ø6 flat", number: 1, kind: "flat" as const, diameter: 6 } };
    const plan = planHoles([
      { center: [1, 1], diameter: 3.4, top: 0, floor: null }, { center: [5, 1], diameter: 3.4, top: 0, floor: null },
      { center: [9, 9], diameter: 10, top: 0, floor: -4 }, { center: [0, 9], diameter: 1.2, top: 0, floor: null },
    ], { setups: {}, tools: {}, operations: {}, posts: {} }, lib);
    expect(plan.map((p) => [p.diameter, p.count, p.method, p.tool ?? null])).toEqual([[1.2, 1, "none", null], [3.4, 2, "drill", "std-drill-34"], [10, 1, "bore", "std-flat-6"]]);
    expect(plan[2]).toMatchObject({ through: false, depth: 4 });
  });

  it("programs the plate in one step, simulates it, and replaces only its own operations", { timeout: 120000 }, async () => {
    const { h, applied, doc } = host(await plate());
    const tools = Object.fromEntries(camTools(h).map((t) => [t.name, t]));
    const holes = (await tools.auto_program.run({ part_tab: "Component 1", material: "aluminium-6061", chamfer: 0.5 })) as Record<string, any>;
    expect(holes.ok).toBe(true);
    // create_setup's op, then the program as one batch.
    expect(applied).toHaveLength(2);
    expect((applied[1] as { op: string }).op).toBe("batch");
    const names = holes.operations.map((o: { name: string }) => o.name);
    expect(names).toEqual(["Auto: Face", "Auto: Rough", "Auto: Finish profile", "Auto: Spot drill", "Auto: Drill ⌀3.4", "Auto: Bore ⌀10", "Auto: Chamfer 0.5 mm"]);
    expect(holes.holes).toEqual([{ diameter: 3.4, count: 4, method: "drill", tool: "std-drill-34", through: true }, { diameter: 10, count: 1, method: "bore", tool: "std-flat-6", through: true }]);
    expect(holes.cycle_time).not.toBe("0 s");
    expect(holes.deviation).not.toBeNull();

    // The user adds an operation; running auto_program again keeps it and replaces the rest.
    const camTab = Object.values(doc().tabs).find((t) => t.kind.type === "cam")!;
    await tools.add_cam_operation.run({ tab: camTab.id, kind: "contour", tool: "std-flat-3", name: "My engrave", geometry: [{ type: "silhouette" }] });
    const again = (await tools.auto_program.run({ tab: camTab.id, finish: false })) as Record<string, any>;
    expect(again.ok).toBe(true);
    const ops = Object.values(((doc().tabs[camTab.id].kind as unknown as { collections: Record<string, Record<string, { name: string }>> }).collections.operations));
    expect(ops.map((o) => o.name).sort()).toEqual(["Auto: Bore ⌀10", "Auto: Drill ⌀3.4", "Auto: Face", "Auto: Rough", "Auto: Spot drill", "My engrave"]);

    const rec = (await tools.recognize_holes.run({ tab: camTab.id })) as Record<string, any>;
    expect(rec.summary).toBe("5 hole(s) in 2 size(s)");
  });
});
