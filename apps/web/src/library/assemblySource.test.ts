import { describe, expect, it } from "vitest";
import type { RegenBody } from "../partstudio/regen";
import { insertSources, type AssemblyInsertContext } from "../tabs/assembly/insertSources";
import type { Document } from "../doc/types";
import { holeAt, selectedPulleys } from "./assemblySource";
import { BELT_LOCAL_REASON, LINKED_LOCAL_REASON, setLibraryHost } from "./bus";

/** A cylinder of radius r along Z at the origin, as a mesh whose normals point in (a hole) or out (a pin). */
function cylinderBody(r: number, inward: boolean): RegenBody {
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  const n = 12;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    for (const z of [0, 5]) {
      pos.push(r * Math.cos(a), r * Math.sin(a), z);
      nrm.push((inward ? -1 : 1) * Math.cos(a), (inward ? -1 : 1) * Math.sin(a), 0);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(2 * i, 2 * j, 2 * i + 1, 2 * j, 2 * j + 1, 2 * i + 1);
  }
  return {
    id: "b", name: "Plate", kind: "solid", positions: new Float32Array(pos), normals: new Float32Array(nrm), indices: new Uint32Array(idx),
    faceInfo: [{ ref: "face:h.hole.p1.wall0", start: 0, count: idx.length, type: "cylinder", radius: r, axis: { origin: [0, 0, 0], dir: [0, 0, 1] } }],
  } as RegenBody;
}

function ctxWith(body: RegenBody, holes: NonNullable<ReturnType<AssemblyInsertContext["geometry"]>>["holes"] = [], readOnly: string | null = null): AssemblyInsertContext {
  return {
    docId: "d", tabId: "asm", readOnlyReason: readOnly, instances: () => [], geometry: () => ({ body, holes }), featureName: (_, f) => f,
    placement: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], selection: () => [], commit: () => true,
  };
}

const hit = { instance: "i1", ref: "i1/face:h.hole.p1.wall0", point: [1.7, 0, 2] as [number, number, number] };

describe("the library's assembly insert source", () => {
  it("registers Standard parts… with the assembly", () => {
    const src = insertSources().find((s) => s.id === "library");
    expect(src?.label).toBe("Standard parts…");
    expect(src?.reason?.(ctxWith(cylinderBody(1.7, true), [], "View only"))).toBe("View only");
  });

  it("offers a screw on a metric hole's wall, sized by its Hole feature or its diameter", () => {
    expect(holeAt(ctxWith(cylinderBody(1.7, true)), hit)).toEqual({ size: "M3" });
    expect(holeAt(ctxWith(cylinderBody(1.25, true)), hit)).toEqual({ size: "M3" });
    const reported = [{ feature: "h", point: [0, 0, 5] as [number, number, number], axis: [0, 0, -1] as [number, number, number], standard: "iso", size: "M5", kind: "clearance", callout: "", spec: { diameter: 3.4 } }];
    expect(holeAt(ctxWith(cylinderBody(1.7, true), reported), hit)).toEqual({ size: "M5" });
    const src = insertSources().find((s) => s.id === "library")!;
    expect(src.menuItems!(ctxWith(cylinderBody(1.7, true)), hit).map((m) => ("label" in m ? m.label : ""))).toEqual(["Insert M3 screw in this hole…"]);
  });

  it("offers nothing on pins, odd sizes, or view-only assemblies", () => {
    expect(holeAt(ctxWith(cylinderBody(1.7, false)), hit)).toBeNull();
    expect(holeAt(ctxWith(cylinderBody(11, true)), hit)).toBeNull();
    const src = insertSources().find((s) => s.id === "library")!;
    expect(src.menuItems!(ctxWith(cylinderBody(1.7, true), [], "View only"), hit)).toEqual([]);
  });
});

describe("belts and linked parts as insert sources", () => {
  const pulleyTab = (id: string, teeth: string) => ({
    id, name: "GT2 pulley", order: "X",
    kind: { type: "part_studio", variables: { teeth: "20", hub_l: "7 mm", flange_t: "1 mm", tooth_w: "7 mm" }, configurations: { [`${teeth}T`]: { teeth } }, features: {}, collections: { library: { meta: { family: "gt2-pulley", variant: "pulley", version: 1, designation: "", description: "" } } } },
  });
  const doc = { id: "d", name: "D", tabs: { p: pulleyTab("p", "20"), q: pulleyTab("q", "60"), ps: { id: "ps", name: "Plate", order: "Y", kind: { type: "part_studio", variables: {}, features: {} } } } } as unknown as Document;
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const insts = [
    { id: "a", name: "Pulley A", kind: "part", source: { document: "d", tab: "p", part: "f", configuration: "20T" }, transform: I, fixed: false, suppressed: false, hidden: false },
    { id: "b", name: "Pulley B", kind: "part", source: { document: "d", tab: "q", part: "f", configuration: "60T" }, transform: [1, 0, 0, 80, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: false, suppressed: false, hidden: false },
    { id: "c", name: "Plate", kind: "part", source: { document: "d", tab: "ps", part: "f" }, transform: I, fixed: false, suppressed: false, hidden: false },
    { id: "l", name: "Linked", kind: "part", source: { document: "lib", tab: "t", part: "f", version: "v1", document_name: "Library" }, transform: I, fixed: false, suppressed: false, hidden: false },
  ] as AssemblyInsertContext["instances"] extends () => infer R ? R : never;
  const ctx = (selection: string[]): AssemblyInsertContext => ({ ...ctxWith(cylinderBody(1, true)), instances: () => insts, selection: () => selection });

  it("takes exactly two selected GT2 pulleys, and says why otherwise", () => {
    const ok = selectedPulleys(doc, ctx(["a", "b"]));
    expect("pulleys" in ok && ok.pulleys.map((p) => p.teeth)).toEqual([20, 60]);
    expect(selectedPulleys(doc, ctx([]))).toEqual({ reason: expect.stringMatching(/^Select two GT2 pulleys/) });
    expect(selectedPulleys(doc, ctx(["a", "b", "c"]))).toEqual({ reason: expect.stringMatching(/3 parts are selected/) });
    expect(selectedPulleys(doc, ctx(["a", "c"]))).toEqual({ reason: expect.stringMatching(/must be GT2 pulleys/) });
  });

  it("is off in local mode with the reason, and on a pulley face offers the belt", () => {
    const belt = insertSources().find((s) => s.id === "belt")!;
    const linked = insertSources().find((s) => s.id === "linked")!;
    setLibraryHost({ doc: () => doc, server: false });
    expect(belt.reason!(ctx(["a", "b"]))).toBe(BELT_LOCAL_REASON);
    expect(linked.reason!(ctx([]))).toBe(LINKED_LOCAL_REASON);
    setLibraryHost({ doc: () => doc, server: true });
    expect(belt.reason!(ctx(["a", "b"]))).toBeNull();
    expect(linked.reason!(ctx([]))).toBeNull();
    const items = belt.menuItems!(ctx(["a", "b"]), { ...hit, instance: "a" });
    expect(items.map((m) => ("label" in m ? m.label : ""))).toEqual(["Add a belt round these pulleys…"]);
    expect(belt.menuItems!(ctx(["a", "b"]), { ...hit, instance: "c" })).toEqual([]);
    expect(linked.menuItems!(ctx([]), { ...hit, instance: "l" }).map((m) => ("label" in m ? m.label : ""))).toEqual(["Version of “Library”…"]);
    expect(linked.menuItems!(ctx([]), { ...hit, instance: "c" })).toEqual([]);
    setLibraryHost(null);
  });
});
