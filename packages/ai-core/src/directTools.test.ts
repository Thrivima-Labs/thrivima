/**
 * R7-D headless: the direct-editing tools through the engine on a wasm host,
 * with a rebuild that carries the server's recognition fields (the shape of
 * gc-features regen/recognize.rs output for an imported bracket).
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { holeFits, queryFaces, recognizedFeatures } from "./faceQuery";
import { planPressPull } from "./directTools";
import { allOk, wasmHost } from "./testing/wasmHost";
import type { BodyView, Document, FaceInfo, RegenView } from "./types";

const imp = "imp1";
const hole = (n: number, d: number, through = true): FaceInfo[] => [
  { ref: `face:${imp}.p0.f${n}`, type: "cylinder", area: Math.PI * d * 5, origin: [n, 0, 2.5], radius: d / 2, axis: { origin: [n, 0, 0], dir: [0, 0, 1] }, class: "hole", group: `hole${n}`, role: "bore", rec: { kind: "hole", id: `hole${n}`, diameter: d, depth: 5, through }, sweep_deg: 360, concave: true },
  ...(through ? [] : [{ ref: `face:${imp}.p0.b${n}`, type: "plane", area: (Math.PI * d * d) / 4, origin: [n, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], class: "hole", group: `hole${n}`, role: "bottom", rec: { kind: "hole", id: `hole${n}`, diameter: d, depth: 5, through } }]),
];
const fillet = (n: number, r: number): FaceInfo => ({
  ref: `face:${imp}.p0.r${n}`, type: "cylinder", area: r * 20, origin: [50, n, 9], radius: r, axis: { origin: [50, n, 10 - r], dir: [1, 0, 0] }, class: "fillet", group: `fillet${n}`, role: "face", rec: { kind: "fillet", id: `fillet${n}`, radius: r, convex: true }, sweep_deg: 90, concave: false,
});
const plane = (name: string, normal: [number, number, number], origin: [number, number, number]): FaceInfo => ({ ref: `face:${imp}.p0.${name}`, type: "plane", area: 400, origin, normal });

function bracket(): BodyView {
  return {
    id: `${imp}.p0`,
    name: "Bracket",
    faces: [plane("top", [0, 0, 1], [10, 0, 10]), plane("side", [0, 1, 0], [10, 20, 5]), plane("end", [1, 0, 0], [60, 0, 5]), ...hole(1, 3), ...hole(2, 3), ...hole(3, 3.4), ...hole(4, 5.5, false), fillet(1, 0.5), fillet(2, 0.8), fillet(3, 2)],
    // The fillet r1 rounds the edge between top and side; its ends meet `end`.
    edges: [
      { ref: `edge:${imp}.p0.r1|${imp}.p0.top` },
      { ref: `edge:${imp}.p0.r1|${imp}.p0.side` },
      { ref: `edge:${imp}.p0.end|${imp}.p0.r1` },
    ],
    volume: 12000,
  };
}

// As the server does: a Delete face takes its faces away and heals the edge between their neighbours.
const regen = (doc: Document): RegenView => {
  const ps = Object.values(doc.tabs)[0].kind as { features: Record<string, { kind: string; params: Record<string, { v: unknown }> }> };
  const gone = new Set(Object.values(ps.features).filter((f) => f.kind === "delete_face").flatMap((f) => f.params.faces.v as string[]));
  const b = bracket();
  if (gone.has(`face:${imp}.p0.r1`)) b.edges = [{ ref: `edge:${imp}.p0.side|${imp}.p0.top` }];
  return { ...allOk(doc), bodies: [{ ...b, faces: b.faces.filter((f) => !gone.has(f.ref)) }] };
};

describe("face query engine", () => {
  const bodies = [bracket()];
  it("filters by kind, size range, role and adjacency", () => {
    expect(queryFaces(bodies, { kind: "fillet", max_radius: 1 }).map((f) => f.ref)).toEqual([`face:${imp}.p0.r1`, `face:${imp}.p0.r2`]);
    expect(queryFaces(bodies, { kind: "hole", diameter: 3 }).map((f) => f.group)).toEqual(["hole1", "hole2"]);
    expect(queryFaces(bodies, { kind: "hole", through: false, role: "bottom" })).toHaveLength(1);
    expect(queryFaces(bodies, { kind: "planar", normal: "+Z" }).map((f) => f.ref)).toEqual([`face:${imp}.p0.top`, `face:${imp}.p0.b4`]);
    expect(queryFaces(bodies, { adjacent_to: `face:${imp}.p0.r1` }).map((f) => f.ref).sort()).toEqual([`face:${imp}.p0.end`, `face:${imp}.p0.side`, `face:${imp}.p0.top`]);
    expect(queryFaces(bodies, { min_area: 300, max_area: 500, kind: "planar" })).toHaveLength(3);
  });
  it("groups recognised features and says what holes fit", () => {
    const f = recognizedFeatures(bodies, { kind: "hole" });
    expect(f.map((g) => [g.id.split("/")[1], g.params.diameter, g.fits])).toEqual([
      ["hole1", 3, "M3 clearance (printed, nominal size)"],
      ["hole2", 3, "M3 clearance (printed, nominal size)"],
      ["hole3", 3.4, "M3 clearance (normal)"],
      ["hole4", 5.5, "M5 clearance (normal)"],
    ]);
    expect(f[3].faces).toHaveLength(2);
    expect(f[3].main_faces).toHaveLength(1);
    expect(holeFits(4.5)).toBe("M4 clearance (normal)");
  });
});

describe("direct editing tools", () => {
  it("recognize_features, set_hole_diameter and remove_features add tree features", async () => {
    const host = wasmHost(undefined, { regen });
    const engine = createEngine(host);
    const rec = await engine.run("recognize_features", {});
    expect(rec.ok).toBe(true);
    expect(rec.summary).toBe("2 × hole Ø3, 1 × hole Ø3.4, 1 × hole Ø5.5, 1 × fillet r0.5, 1 × fillet r0.8, 1 × fillet r2");

    const widen = await engine.run("set_hole_diameter", { min_diameter: 2.9, max_diameter: 3.1, to: 3.4 });
    expect(widen.error).toBeUndefined();
    const ps = Object.values(host.working.tabs)[0].kind;
    if (ps.type !== "part_studio") throw new Error("not a component");
    const off = Object.values(ps.features).find((f) => f.kind === "offset_face")!;
    expect(off.name).toBe("Holes Ø3 → Ø3.4");
    expect(off.params.distance).toEqual({ t: "expr", v: "-0.2 mm" });
    expect(off.params.faces).toEqual({ t: "refs", v: [`face:${imp}.p0.f1`, `face:${imp}.p0.f2`] });

    const fil = await engine.run("remove_features", { kind: "fillet", max_radius: 1 });
    expect(fil.error).toBeUndefined();
    const del = Object.values(ps.features).length ? Object.values((Object.values(host.working.tabs)[0].kind as { features: Record<string, { kind: string; params: Record<string, unknown> }> }).features).find((f) => f.kind === "delete_face")! : null;
    expect(del?.params.faces).toEqual({ t: "refs", v: [`face:${imp}.p0.r1`, `face:${imp}.p0.r2`] });
    expect(del?.params.mode).toEqual({ t: "choice", v: "heal" });
    expect(del?.params.partial).toEqual({ t: "bool", v: true });

    // Nothing is removed by accident.
    expect((await engine.run("remove_features", {})).error).toMatch(/Give ids, or kind/);
  });

  it("the generated add_ tools take the catalogue's parameters", async () => {
    const host = wasmHost(undefined, { regen });
    const engine = createEngine(host);
    for (const [tool, args] of [
      ["add_delete_face", { faces: [`face:${imp}.p0.r3`], mode: "Cap (patch the opening)" }],
      ["add_offset_face", { faces: [`face:${imp}.p0.side`], distance: 0.5 }],
      ["add_move_face", { faces: [`face:${imp}.p0.f1`, `face:${imp}.p0.f2`], direction: "x", distance: 4 }],
      ["add_replace_face", { faces: [`face:${imp}.p0.top`], target: "top", offset: 12 }],
      ["add_dome", { face: [`face:${imp}.p0.top`], height: 10, elliptical: true }],
    ] as const) {
      const r = await engine.run(tool, args);
      expect(r.error, tool).toBeUndefined();
    }
    const ps = Object.values(host.working.tabs)[0].kind as { features: Record<string, { kind: string; params: Record<string, { t: string; v: unknown }> }> };
    const by = (k: string) => Object.values(ps.features).find((f) => f.kind === k)!.params;
    expect(by("delete_face").mode.v).toBe("cap");
    expect(by("offset_face").distance.v).toBe("0.5 mm");
    expect(by("move_face").direction.v).toEqual(["axis:x"]);
    expect(by("replace_face").target.v).toEqual(["plane:top"]);
    expect(by("dome").height.v).toBe("10 mm");
    // A wrong ref kind is refused before anything is saved.
    const bad = await engine.run("add_offset_face", { faces: ["body:x"], distance: 1 });
    expect(bad.ok).toBe(false);
  });

  it("find_faces takes the new predicates and refuses bad ones", async () => {
    const host = wasmHost(undefined, { regen });
    const engine = createEngine(host);
    const r = await engine.run("find_faces", { kind: "fillet", max_radius: 1 });
    expect((r.faces as { ref: string }[]).map((f) => f.ref)).toEqual([`face:${imp}.p0.r1`, `face:${imp}.p0.r2`]);
    const bad = await engine.run("find_faces", { min_diameter: 4, max_diameter: 3 });
    expect(bad.error).toMatch(/min_diameter is larger/);
  });

  it("press_pull offsets faces, and re-fillets a straight fillet at a new radius", async () => {
    const host = wasmHost(undefined, { regen });
    const engine = createEngine(host);
    const pull = await engine.run("press_pull", { faces: [`face:${imp}.p0.side`], distance: 0.5 });
    expect(pull).toMatchObject({ ok: true, chosen: "offset_face" });
    const plan = planPressPull([bracket()], [`face:${imp}.p0.r1`], { radius: 1.5 });
    expect(plan).toMatchObject({ ok: true, chosen: "refillet" });
    if (!plan.ok) throw new Error("plan");
    expect(plan.steps.map((s) => s.kind)).toEqual(["delete_face", "fillet"]);
    expect(plan.steps[1].params.edges).toEqual([`edge:${imp}.p0.side|${imp}.p0.top`]);
    const refillet = await engine.run("press_pull", { faces: [`face:${imp}.p0.r1`], radius: 1.5 });
    expect(refillet.error).toBeUndefined();
    expect(refillet).toMatchObject({ ok: true, chosen: "refillet" });
    expect(planPressPull([bracket()], [`face:${imp}.p0.r1`], {})).toMatchObject({ ok: false, error: expect.stringMatching(/Give radius/) });
  });
});
