import { describe, expect, it } from "vitest";
import { IDENT, applyM, mulM, rotationM, type Document, type M16, type Op, type Sketch } from "@graphicad/ai-core";
import { ADAPTIVE_REFS_COLLECTION } from "@graphicad/ai-core/src/configurator";
import {
  assemblyAdaptiveMcpTools,
  computeRelativeMatrix,
  invertMatrix4,
  type AdaptiveAssemblyHost,
  type Projected2DItem,
} from "./assemblyAdaptiveTools";

function translateM(tx: number, ty: number, tz: number): M16 {
  return [1, 0, 0, tx, 0, 1, 0, ty, 0, 0, 1, tz, 0, 0, 0, 1];
}

function makeAdaptiveHost(initialDoc: Document) {
  const doc = structuredClone(initialDoc);
  let seq = 0;

  const applyOne = (o: Op) => {
    if (o.op === "batch") {
      for (const c of o.ops) applyOne(c);
      return;
    }
    if (o.op === "add_feature") {
      const t = doc.tabs[o.tab];
      if (t && t.kind.type === "part_studio") t.kind.features[o.feature.id] = o.feature;
      return;
    }
    if (o.op === "set_param") {
      const t = doc.tabs[o.tab];
      if (t && t.kind.type === "part_studio") {
        const f = t.kind.features[o.feature];
        if (f) {
          if (o.value === null) delete f.params[o.key];
          else f.params[o.key] = o.value;
        }
      }
      return;
    }
    if (o.op === "set_entry") {
      const t = doc.tabs[o.tab];
      if (t && "collections" in t.kind) {
        t.kind.collections ??= {};
        t.kind.collections[o.collection] ??= {};
        if (o.value === null) delete t.kind.collections[o.collection][o.id];
        else t.kind.collections[o.collection][o.id] = o.value;
      }
    }
  };

  const host: AdaptiveAssemblyHost = {
    async loadDocument(_id, branch) {
      return { doc: structuredClone(doc), branch: branch ?? "main", role: "editor" };
    },
    async applyOp(_id, _branch, op) {
      applyOne(op);
      return { ok: true, seq: ++seq };
    },
    newId: (prefix) => `${prefix}_${++seq}`,
    orderKeyBetween: (a) => (a ? `${a}1` : "V"),
  };

  return { host, doc };
}

function sampleDoc(srcTransform: M16, tgtTransform: M16): Document {
  return {
    id: "doc_asm",
    name: "Adaptive Test",
    tabs: {
      ps_src: {
        id: "ps_src",
        name: "Motor Mount",
        order: "V",
        kind: { type: "part_studio", variables: {}, features: {} },
      },
      ps_tgt: {
        id: "ps_tgt",
        name: "Chassis Plate",
        order: "W",
        kind: { type: "part_studio", variables: {}, features: {} },
      },
      asm1: {
        id: "asm1",
        name: "Main Assembly",
        order: "X",
        kind: {
          type: "assembly",
          collections: {
            instances: {
              inst_src: {
                id: "inst_src",
                name: "Motor Mount 1",
                kind: "part",
                source: { document: "doc_asm", tab: "ps_src", part: "b1" },
                transform: srcTransform,
                fixed: true,
                suppressed: false,
                hidden: false,
              },
              inst_tgt: {
                id: "inst_tgt",
                name: "Chassis Plate 1",
                kind: "part",
                source: { document: "doc_asm", tab: "ps_tgt", part: "b1" },
                transform: tgtTransform,
                fixed: false,
                suppressed: false,
                hidden: false,
              },
            },
          },
        },
      },
    },
  };
}

describe("assemblyAdaptiveMcpTools", () => {
  it("computes exact 4x4 matrix inverse and M_rel = inv(T_target) * T_source", () => {
    const tSrc = mulM(translateM(100, 50, 20), rotationM([0, 0, 1], 90));
    const tTgt = mulM(translateM(30, 10, 5), rotationM([0, 0, 1], 0));

    const invTgt = invertMatrix4(tTgt);
    const prod = mulM(invTgt, tTgt);
    for (let i = 0; i < 16; i++) {
      expect(prod[i]).toBeCloseTo(IDENT[i], 9);
    }

    const mRel = computeRelativeMatrix(tSrc, tTgt);
    // Source local point (10, 0, 0) rotated +90° around Z -> (0, 10, 0) + (100, 50, 20) = (100, 60, 20) in world
    // In target frame at (30, 10, 5): (70, 50, 15)
    const pt = applyM(mRel, [10, 0, 0]);
    expect(pt[0]).toBeCloseTo(70, 6);
    expect(pt[1]).toBeCloseTo(50, 6);
    expect(pt[2]).toBeCloseTo(15, 6);
  });

  it("projects circles and points onto target sketch plane and updates associatively after instance moves", async () => {
    const tSrc = mulM(translateM(50, 20, 10), rotationM([0, 0, 1], 90));
    const tTgt = translateM(10, 5, 0);
    const { host, doc } = makeAdaptiveHost(sampleDoc(tSrc, tTgt));
    const tools = assemblyAdaptiveMcpTools(host);
    const projectTool = tools.find((t) => t.name === "project_assembly_reference")!;
    const updateTool = tools.find((t) => t.name === "update_adaptive_references")!;

    const res = await projectTool.run({
      document_id: "doc_asm",
      assembly_tab: "asm1",
      source_instance: "inst_src",
      target_instance: "inst_tgt",
      plane: "plane:top",
      points_or_circles: [
        { id: "bolt1", type: "circle", center: [10, 0, 0], radius: 3.2, normal: [0, 0, 1] },
        { id: "pin1", type: "point", position: [0, 0, 0] },
      ],
    });

    expect(res.ok).toBe(true);
    const projected = res.projected as Projected2DItem[];
    // bolt1 local (10,0,0) -> rotZ(90) -> (0,10,0) -> world (50,30,10) -> target (40,25,10)
    expect(projected[0].at).toEqual([40, 25]);
    expect(projected[0].radius).toBe(3.2);
    expect(projected[0].plane_offset_mm).toBe(10);
    // pin1 local (0,0,0) -> world (50,20,10) -> target (40,15,10)
    expect(projected[1].at).toEqual([40, 15]);

    // Link stored in assembly collections["adaptive_refs"]
    const asmKind = doc.tabs.asm1.kind;
    expect(asmKind.type === "assembly" && Object.keys(asmKind.collections[ADAPTIVE_REFS_COLLECTION] ?? {}).length).toBe(1);

    // Target sketch created in ps_tgt
    const sketchId = String(res.target_sketch_feature);
    const tgtKind = doc.tabs.ps_tgt.kind;
    expect(tgtKind.type === "part_studio" && Boolean(tgtKind.features[sketchId])).toBe(true);

    // Calling update without moving reports unchanged
    const noChange = await updateTool.run({ document_id: "doc_asm", assembly_tab: "asm1" });
    expect(noChange.ok).toBe(true);
    expect(noChange.unchanged).toEqual([res.link_id]);
    expect(noChange.updated).toEqual([]);

    // Move source instance by +25 in X, -10 in Y
    if (asmKind.type === "assembly") {
      const instSrc = asmKind.collections.instances.inst_src as { transform: M16 };
      instSrc.transform = mulM(translateM(75, 10, 10), rotationM([0, 0, 1], 90));
    }

    const updatedRes = await updateTool.run({ document_id: "doc_asm", assembly_tab: "asm1" });
    expect(updatedRes.ok).toBe(true);
    const updatedList = updatedRes.updated as Array<{ link_id: string; projected: Projected2DItem[] }>;
    expect(updatedList).toHaveLength(1);
    // bolt1 world (75, 20, 10) -> target (65, 15, 10)
    expect(updatedList[0].projected[0].at).toEqual([65, 15]);
    // pin1 world (75, 10, 10) -> target (65, 5, 10)
    expect(updatedList[0].projected[1].at).toEqual([65, 5]);

    // Verify target sketch geometry was updated in place
    if (tgtKind.type === "part_studio") {
      const geom = tgtKind.features[sketchId].params.geometry;
      expect(geom.t).toBe("json");
      if (geom.t === "json") {
        const sk = geom.v as Sketch;
        const pBolt = sk.points.find((p) => p.id === "ac_bolt1_c");
        expect(pBolt?.x).toBe(65);
        expect(pBolt?.y).toBe(15);
      }
    }
  });
});
