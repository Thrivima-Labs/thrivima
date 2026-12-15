import { describe, expect, it } from "vitest";
import { planPartDelete } from "./partDelete";
import type { Feature, ParamValue } from "./types";

const refs = (...v: string[]): ParamValue => ({ t: "refs", v });
let n = 0;
const feat = (id: string, kind: string, params: Record<string, ParamValue> = {}, suppressed = false): Feature => ({ id, name: id.toUpperCase(), order: String(n++).padStart(3, "0"), kind, params, suppressed });
const body = (id: string, faces: string[], edges: string[] = []) => ({ id, faces: faces.map((ref) => ({ ref })), edges: edges.map((ref) => ({ ref })) });

/**
 * Base: sk1 → ex1 (part ex1), fillet fi1 on it.
 * Lid: sk2 on ex1's top → ex2 (part ex2), boss sk3 → ex3 adds to ex2.
 */
function model() {
  const features = [
    feat("sk1", "sketch", { plane: refs("plane:top") }),
    feat("ex1", "extrude", { regions: refs("region:sk1:r0") }),
    feat("fi1", "fillet", { edges: refs("edge:ex1.end|ex1.side.0") }),
    feat("sk2", "sketch", { plane: refs("face:ex1.end") }),
    feat("ex2", "extrude", { regions: refs("region:sk2:r0") }),
    feat("sk3", "sketch", { plane: refs("face:ex2.end") }),
    feat("ex3", "extrude", { regions: refs("region:sk3:r0") }),
  ];
  const bodies = [
    body("ex1", ["face:ex1.end", "face:ex1.start", "face:ex1.side.0", "face:fi1.f0"], ["edge:ex1.end|fi1.f0"]),
    body("ex2", ["face:ex2.end", "face:ex2.start", "face:ex2.side.0", "face:ex3.end", "face:ex3.side.0"]),
  ];
  return { features, bodies };
}

describe("planPartDelete", () => {
  it("deletes the features that made, shaped and only served the part", () => {
    const { features, bodies } = model();
    const plan = planPartDelete(features, bodies, ["ex2"]);
    expect(plan.refused).toBeNull();
    expect(plan.features).toEqual(["sk2", "ex2", "sk3", "ex3"]);
    expect(plan.trims).toEqual([]);
    expect(plan.broken).toEqual([]);
  });

  it("keeps what another part is built on, and reports what will need fixing", () => {
    const { features, bodies } = model();
    // Deleting the base: the lid's sketch sits on the base's top face.
    const plan = planPartDelete(features, bodies, ["ex1"]);
    expect(plan.refused).toBeNull();
    expect(plan.features).toEqual(["sk1", "ex1", "fi1"]);
    expect(plan.broken).toEqual(["sk2"]);
  });

  it("deletes both parts' whole history when both go", () => {
    const { features, bodies } = model();
    expect(planPartDelete(features, bodies, ["ex1", "ex2"]).features).toEqual(["sk1", "ex1", "fi1", "sk2", "ex2", "sk3", "ex3"]);
  });

  it("keeps a sketch another part's feature still uses", () => {
    const features = [
      feat("sk1", "sketch", { plane: refs("plane:top") }),
      feat("ex1", "extrude", { regions: refs("region:sk1:r0") }),
      feat("ex2", "extrude", { regions: refs("region:sk1:r1") }),
    ];
    const bodies = [body("ex1", ["face:ex1.end"]), body("ex2", ["face:ex2.end"])];
    const plan = planPartDelete(features, bodies, ["ex2"]);
    expect(plan.features).toEqual(["ex2"]);
  });

  it("keeps a cut through two parts and a move of two, dropping their refs to the deleted one", () => {
    const features = [
      feat("a", "extrude"),
      feat("b", "extrude"),
      feat("cut", "extrude", { regions: refs("region:skc:r0") }),
      feat("mv", "transform", { bodies: refs("body:a", "body:b") }),
      feat("mvb", "transform", { bodies: refs("body:b") }),
    ];
    const bodies = [body("a", ["face:a.end", "face:cut.side.0"]), body("b", ["face:b.end", "face:cut.side.1"])];
    const plan = planPartDelete(features, bodies, ["b"]);
    expect(plan.refused).toBeNull();
    expect(plan.features).toEqual(["b", "mvb"]);
    expect(plan.trims).toEqual([{ feature: "mv", key: "bodies", refs: ["body:a"] }]);
    expect(plan.broken).toEqual([]);
  });

  it("refuses when the creating feature made other parts too", () => {
    const features = [feat("imp", "import"), feat("pat", "linear_pattern")];
    const bodies = [body("imp.1", ["face:imp.1.f0"]), body("imp.2", ["face:imp.2.f0"])];
    const plan = planPartDelete(features, bodies, ["imp.2"], (id) => (id === "imp" ? "Import 1" : id));
    expect(plan.features).toEqual([]);
    expect(plan.refused).toMatch(/Import 1 made imp\.2 together with part imp\.1/);
    // All of them together is fine.
    expect(planPartDelete(features, bodies, ["imp.1", "imp.2"]).features).toEqual(["imp"]);
  });

  it("leaves suppressed features alone and refuses unknown parts", () => {
    const features = [feat("ex1", "extrude"), feat("fi1", "fillet", { edges: refs("edge:ex1.end|ex1.side") }, true)];
    const bodies = [body("ex1", ["face:ex1.end", "face:ex1.side"])];
    expect(planPartDelete(features, bodies, ["ex1"]).features).toEqual(["ex1"]);
    expect(planPartDelete(features, bodies, ["nope"]).refused).toMatch(/No part nope/);
  });
});

describe("delete_part", () => {
  it("deletes a part's history as one undoable step, after the user agreed", async () => {
    const { createEngine } = await import("./engine");
    const { docApply, emptyDoc, wasmHost } = await import("./testing/wasmHost");
    const d = emptyDoc();
    const ps = Object.values(d.tabs)[0].kind as import("./types").PartStudio;
    const { features, bodies } = model();
    ps.features = Object.fromEntries(features.map((f) => [f.id, f]));
    const regen = () => ({ bodies: bodies.map((b, i) => ({ ...b, name: i ? "Lid" : "Base", faces: b.faces.map((f) => ({ ...f, type: "plane" })) })), features: {} });
    const host = wasmHost(d, { regen });
    const e = createEngine(host);
    expect(await e.run("delete_part", { parts: ["Lid"] })).toMatchObject({ ok: false, needs_confirmation: true });
    host.destructiveOk = true;
    expect(await e.run("delete_part", { parts: ["Nope"] })).toMatchObject({ ok: false, error: expect.stringMatching(/No part "?Nope/) });
    const before = host.working;
    const r = await e.run("delete_part", { parts: ["body:ex2"] });
    expect(r).toMatchObject({ ok: true, deleted_features: [{ id: "sk2" }, { id: "ex2" }, { id: "sk3" }, { id: "ex3" }] });
    expect(host.ops).toHaveLength(1);
    const left = Object.keys((Object.values(host.working.tabs)[0].kind as import("./types").PartStudio).features).sort();
    expect(left).toEqual(["ex1", "fi1", "sk1"]);
    const r2 = JSON.parse((await import("@graphicad/wasm")).doc_apply(JSON.stringify(before), JSON.stringify(host.ops[0])));
    expect(docApply(r2.doc, r2.inverse).tabs).toEqual(before.tabs);
  });
});
