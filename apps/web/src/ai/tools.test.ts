import { describe, expect, it } from "vitest";
import type { Op, PartStudio } from "../doc/types";
import { SQUARE_REGION_ID } from "./primitives";
import { runTool, type StudioApi } from "./tools";
import type { StudioSnapshot } from "./context";

function emptyPs(): PartStudio {
  return { variables: {}, features: {} };
}

function api(init?: Partial<StudioApi> & { snap?: Partial<StudioSnapshot> }): { handle: StudioApi; ops: Op[] } {
  const ops: Op[] = [];
  let n = 0;
  const snap: StudioSnapshot = {
    tabId: "t1",
    tabName: "Component 1",
    units: "mm",
    features: [],
    ps: emptyPs(),
    result: { bodies: [], features: {}, planes: {} },
    selection: [],
    names: { feature: () => undefined, order: () => -1 },
    ...init?.snap,
  };
  const handle: StudioApi = {
    apply: (op) => { ops.push(op); return true; },
    waitIdle: async () => {},
    snapshot: () => snap,
    nextId: () => `f${++n}`,
    nextName: (label) => `${label} 1`,
    orderAfter: () => "z",
    orderKeys: (count) => Array.from({ length: count }, (_, i) => `k${i}`),
    readOnly: false,
    ...init,
  };
  return { handle, ops };
}

describe("create_box", () => {
  it("commits a square sketch, a blind extrude, and an optional chamfer as one batch", async () => {
    const { handle, ops } = api();
    const out = JSON.parse(await runTool(handle, "create_box", JSON.stringify({ size_mm: 20, chamfer_mm: 1 })));
    expect(out.ok).toBe(true);
    expect(ops).toHaveLength(1);
    const batch = ops[0] as { op: string; ops: { feature: { kind: string; params: Record<string, { v: unknown }> } }[] };
    expect(batch.op).toBe("batch");
    expect(batch.ops.map((o) => o.feature.kind)).toEqual(["sketch", "extrude", "chamfer"]);
    expect(batch.ops[1].feature.params.profiles.v).toEqual([`region:f1:${SQUARE_REGION_ID}`]);
    expect(batch.ops[1].feature.params.depth.v).toBe("20 mm");
    expect((batch.ops[2].feature.params.edges.v as string[]).some((r) => r.startsWith("face:f2."))).toBe(true);
  });
});

describe("chamfer", () => {
  it("uses the body's faces when nothing is selected", async () => {
    const { handle, ops } = api({
      snap: {
        result: {
          bodies: [{
            id: "b1",
            kind: "solid",
            positions: new Float32Array(),
            indices: new Uint32Array(),
            faceInfo: [
              { ref: "face:ex.end", start: 0, count: 3, type: "plane" },
              { ref: "face:ex.start", start: 3, count: 3, type: "plane" },
            ],
            edges: [{ ref: "edge:ex.end|ex.side.l1", points: new Float32Array() }],
          }],
          features: {},
          planes: {},
        },
      },
    });
    const out = JSON.parse(await runTool(handle, "chamfer", JSON.stringify({ distance_mm: 1.5 })));
    expect(out.ok).toBe(true);
    const add = ops[0] as unknown as { op: string; feature: { kind: string; params: { edges: { v: string[] }; distance: { v: string } } } };
    expect(add.feature.kind).toBe("chamfer");
    expect(add.feature.params.distance.v).toBe("1.5 mm");
    expect(add.feature.params.edges.v).toEqual(["face:ex.end", "face:ex.start"]);
  });

  it("refuses to edit a view-only document", async () => {
    const { handle, ops } = api({ readOnly: true });
    const out = JSON.parse(await runTool(handle, "create_box", "{}"));
    expect(out.ok).toBe(false);
    expect(ops).toEqual([]);
  });
});

describe("create_cutout", () => {
  it("sketches a rectangle on the selected face and extrudes it as a remove", async () => {
    const { handle, ops } = api({
      snap: { selection: ["face:ex.end"] },
    });
    const out = JSON.parse(await runTool(handle, "create_cutout", JSON.stringify({
      width_mm: 16, height_mm: 13.5, name: "Ethernet Port",
    })));
    expect(out.ok).toBe(true);
    const batch = ops[0] as unknown as { op: string; ops: { feature: { kind: string; name: string; params: Record<string, { v: unknown }> } }[] };
    expect(batch.op).toBe("batch");
    expect(batch.ops.map((o) => o.feature.kind)).toEqual(["sketch", "extrude"]);
    expect(batch.ops[0].feature.params.plane.v).toEqual(["face:ex.end"]);
    expect(batch.ops[1].feature.name).toBe("Ethernet Port");
    expect(batch.ops[1].feature.params.operation.v).toBe("remove");
    expect(batch.ops[1].feature.params.end.v).toBe("through_all");
  });

  it("refuses non-positive sizes", async () => {
    const { handle, ops } = api({ snap: { selection: ["face:ex.end"] } });
    const out = JSON.parse(await runTool(handle, "create_cutout", JSON.stringify({ width_mm: 0, height_mm: 10 })));
    expect(out.ok).toBe(false);
    expect(ops).toEqual([]);
  });
});

describe("extrude_profile", () => {
  it("sketches a triangle on Top and extrudes it with draft", async () => {
    const { handle, ops } = api();
    const out = JSON.parse(await runTool(handle, "extrude_profile", JSON.stringify({
      points: [[-20, -40], [20, -40], [0, 40]],
      depth_mm: 18,
      draft_deg: 9,
      name: "Hull",
    })));
    expect(out.ok).toBe(true);
    const batch = ops[0] as unknown as { op: string; ops: { feature: { kind: string; name: string; params: Record<string, { v: unknown }> } }[] };
    expect(batch.ops.map((o) => o.feature.kind)).toEqual(["sketch", "extrude"]);
    expect(batch.ops[0].feature.params.plane.v).toEqual(["plane:top"]);
    expect(batch.ops[1].feature.name).toBe("Hull");
    expect(batch.ops[1].feature.params.draft.v).toBe("9 deg");
    expect(batch.ops[1].feature.params.profiles.v).toEqual(["region:f1:l1+l2+l3"]);
  });

  it("refuses a collinear or too-short outline", async () => {
    const { handle, ops } = api();
    const out = JSON.parse(await runTool(handle, "extrude_profile", JSON.stringify({
      points: [[0, 0], [10, 0], [20, 0]],
      depth_mm: 10,
    })));
    expect(out.ok).toBe(false);
    expect(ops).toEqual([]);
  });
});

describe("add_feature sketch", () => {
  it("refuses an empty or invented geometry payload", async () => {
    const { handle, ops } = api();
    const empty = JSON.parse(await runTool(handle, "add_feature", JSON.stringify({ kind: "sketch", params: { plane: ["plane:top"] } })));
    expect(empty.ok).toBe(false);
    expect(empty.error).toMatch(/extrude_profile/);
    const invented = JSON.parse(await runTool(handle, "add_feature", JSON.stringify({
      kind: "sketch",
      params: { plane: ["face:x"], geometry: { vertices: [[0, 0], [16, 0]] } },
    })));
    expect(invented.ok).toBe(false);
    expect(ops).toEqual([]);
  });

  it("refuses the unimplemented Draft feature before applying", async () => {
    const { handle, ops } = api();
    const out = JSON.parse(await runTool(handle, "add_feature", JSON.stringify({
      kind: "draft",
      params: { faces: ["face:x"], angle: 5 },
    })));
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/draft_deg/);
    expect(ops).toEqual([]);
  });
});

describe("create_hole", () => {
  it("sketches a point on the selected face and adds a Hole feature", async () => {
    const { handle, ops } = api({
      snap: { selection: ["face:ex.end"] },
    });
    const out = JSON.parse(await runTool(handle, "create_hole", JSON.stringify({ size: "M5", end: "through_all" })));
    expect(out.ok).toBe(true);
    const batch = ops[0] as unknown as { op: string; ops: { feature: { kind: string; params: Record<string, { t: string; v: unknown }> } }[] };
    expect(batch.op).toBe("batch");
    expect(batch.ops.map((o) => o.feature.kind)).toEqual(["sketch", "hole"]);
    expect(batch.ops[0].feature.params.plane.v).toEqual(["face:ex.end"]);
    expect(batch.ops[1].feature.params.points.v).toEqual(["spoint:f1:h"]);
    expect(batch.ops[1].feature.params.size.v).toBe("M5");
    expect(batch.ops[1].feature.params.type.v).toBe("clearance");
    expect(batch.ops[1].feature.params.end.v).toBe("through_all");
  });
});

describe("set_part_properties fixed", () => {
  it("fixes and unfixes a part through its entry", async () => {
    const { handle, ops } = api();
    expect(JSON.parse(await runTool(handle, "set_part_properties", JSON.stringify({ body_id: "body:b1", fixed: true }))).ok).toBe(true);
    expect(ops[0]).toEqual({ op: "set_entry", tab: "t1", collection: "parts", id: "b1", value: { fixed: true } });
    await runTool(handle, "set_part_properties", JSON.stringify({ body_id: "b1", fixed: false }));
    expect(ops[1]).toMatchObject({ id: "b1", value: null });
  });
});
