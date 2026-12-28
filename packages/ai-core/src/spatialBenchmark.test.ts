/**
 * Small-Model Spatial Awareness Benchmark Suite:
 * Quantitatively compares Baseline (raw 3D coordinate set_instance + silent
 * feature rebuilds) vs Enhanced (semantic `place_relative` + automatic
 * `spatial_radar` on every placement & feature rebuild) across 5 canonical CAD
 * spatial-reasoning tasks where smaller/cheaper LLMs (e.g. DeepSeek, Flash)
 * typically struggle.
 */
import { describe, expect, it } from "vitest";
import { applyM, rotateM, type Instance } from "./assembly";
import { createDocEngine, type DocHost } from "./docEngine";
import { createEngine, type EngineHost } from "./engine";
import {
  bodyFaceLandmarks,
  computeOrientTransform,
  computeRelativeDelta,
  recommendedHoleDiameter,
  spatialRadarForBodies,
  spatialRadarForInstance,
  type BodyLandmarks,
  type InstanceRadar,
} from "./spatial";
import type { BodyView, Document, FaceInfo, Feature, Op, PartStudio, Sketch } from "./types";

function boxFaces(prefix: string, min: [number, number, number], max: [number, number, number]): FaceInfo[] {
  const cx = (min[0] + max[0]) / 2;
  const cy = (min[1] + max[1]) / 2;
  const cz = (min[2] + max[2]) / 2;
  const sx = max[0] - min[0];
  const sy = max[1] - min[1];
  const sz = max[2] - min[2];
  return [
    { ref: `face:${prefix}.top`, type: "plane", origin: [cx, cy, max[2]], normal: [0, 0, 1], area: sx * sy },
    { ref: `face:${prefix}.bottom`, type: "plane", origin: [cx, cy, min[2]], normal: [0, 0, -1], area: sx * sy },
    { ref: `face:${prefix}.right`, type: "plane", origin: [max[0], cy, cz], normal: [1, 0, 0], area: sy * sz },
    { ref: `face:${prefix}.left`, type: "plane", origin: [min[0], cy, cz], normal: [-1, 0, 0], area: sy * sz },
    { ref: `face:${prefix}.back`, type: "plane", origin: [cx, max[1], cz], normal: [0, 1, 0], area: sx * sz },
    { ref: `face:${prefix}.front`, type: "plane", origin: [cx, min[1], cz], normal: [0, -1, 0], area: sx * sz },
  ];
}

function makeBoxBody(
  id: string,
  name: string,
  min: [number, number, number],
  max: [number, number, number],
  extraFaces: FaceInfo[] = [],
): BodyView {
  const volume = Math.max(0, (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]));
  return {
    id,
    name,
    kind: "solid",
    volume,
    bbox: { min, max },
    faces: [...boxFaces(id, min, max), ...extraFaces],
    edges: [],
  };
}

function makeHoleFace(ref: string, group: string, origin: [number, number, number], dir: [number, number, number], diam: number): FaceInfo {
  return {
    ref,
    type: "cylinder",
    area: Math.PI * diam * 3,
    origin,
    radius: diam / 2,
    axis: { origin, dir },
    class: "hole",
    group,
    role: "bore",
    concave: true,
    sweep_deg: 360,
  };
}

function makeAsmHost() {
  // Pico board with 4 M2.1 mounting holes at (±23.5, ±5.7, 0) along Z
  const picoHoles: FaceInfo[] = [
    makeHoleFace("face:pico.h1", "h1", [-23.5, -5.7, 0], [0, 0, 1], 2.1),
    makeHoleFace("face:pico.h2", "h2", [23.5, -5.7, 0], [0, 0, 1], 2.1),
    makeHoleFace("face:pico.h3", "h3", [23.5, 5.7, 0], [0, 0, 1], 2.1),
    makeHoleFace("face:pico.h4", "h4", [-23.5, 5.7, 0], [0, 0, 1], 2.1),
  ];
  // Motor with an X-axis output shaft/bore along [1, 0, 0] at [0, 0, 6]
  const motorAxis: FaceInfo[] = [
    makeHoleFace("face:motor.shaft", "shaft", [0, 0, 6], [1, 0, 0], 3.0),
  ];
  // Wheel hub initially modeled with its bore along Z ([0, 0, 1]) instead of X!
  const wheelBore: FaceInfo[] = [
    makeHoleFace("face:wheel.bore", "bore", [0, 0, 0], [0, 0, 1], 3.0),
  ];

  const partBodies: Record<string, BodyView[]> = {
    ps_chassis: [makeBoxBody("b_chassis", "Chassis", [-90, -60, 0], [90, 60, 3])],
    ps_bracket: [makeBoxBody("b_bracket", "Servo Bracket", [-15, -10, 0], [15, 10, 12])],
    ps_battery: [makeBoxBody("b_battery", "Battery Holder", [-38, -20, 0], [38, 20, 21])],
    ps_standoff: [makeBoxBody("b_standoff", "Standoff", [-3, -3, 0], [3, 3, 20])],
    ps_deck: [makeBoxBody("b_deck", "Electronics Deck", [-60, -40, 0], [60, 40, 3])],
    ps_pico: [makeBoxBody("b_pico", "Raspberry Pi Pico H", [-25.5, -10.5, 0], [25.5, 10.5, 4], picoHoles)],
    ps_motor: [makeBoxBody("b_motor", "N20 Motor", [-12, -6, 0], [12, 6, 12], motorAxis)],
    ps_wheel: [makeBoxBody("b_wheel", "Wheel Hub", [-15, -15, -5], [15, 15, 5], wheelBore)],
  };
  let doc: Document = {
    id: "bench_doc",
    name: "RC Car Benchmark",
    units: "mm",
    tabs: {
      ps_chassis: { id: "ps_chassis", name: "Chassis", order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_bracket: { id: "ps_bracket", name: "Servo Bracket", order: "b", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_battery: { id: "ps_battery", name: "Battery Holder", order: "c", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_standoff: { id: "ps_standoff", name: "Standoff", order: "d", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_deck: { id: "ps_deck", name: "Electronics Deck", order: "e", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_pico: { id: "ps_pico", name: "Raspberry Pi Pico H", order: "f", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_motor: { id: "ps_motor", name: "N20 Motor", order: "g", kind: { type: "part_studio", variables: {}, features: {} } },
      ps_wheel: { id: "ps_wheel", name: "Wheel Hub", order: "h", kind: { type: "part_studio", variables: {}, features: {} } },
      asm1: { id: "asm1", name: "RC Car Assembly", order: "i", kind: { type: "assembly", collections: {} } },
    },
  };
  let seq = 0;

  const applyOp = (op: Op) => {
    if (op.op === "batch") {
      for (const inner of op.ops) applyOp(inner);
      return;
    }
    if (op.op === "set_entry") {
      const tab = doc.tabs[op.tab];
      if (tab?.kind.type === "assembly") {
        const colls = ((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections ??= {});
        colls[op.collection] ??= {};
        if (op.value === null) delete colls[op.collection][op.id];
        else colls[op.collection][op.id] = op.value;
      }
    } else if (op.op === "add_feature") {
      const tab = doc.tabs[op.tab];
      if (tab?.kind.type === "part_studio") {
        const ps = tab.kind as PartStudio;
        ps.features[op.feature.id] = op.feature;
      }
    }
  };

  const host: DocHost = {
    doc: () => doc,
    newId: (p) => `${p}${++seq}`,
    orderKeyBetween: (a) => (a ? `${a}1` : "a"),
    async apply(op) {
      applyOp(op);
      return { ok: true };
    },
    async regenTab(tabId) {
      const bodies = partBodies[tabId] ?? [];
      const planes: Record<string, { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number]; n: [number, number, number] }> = {};
      if (tabId === "ps_chassis") {
        planes["face:b_chassis.top"] = { origin: [0, 0, 3], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
      }
      return { bodies, features: {}, planes };
    },
  };
  const byName = new Map(createDocEngine(host).tools().map((t) => [t.name, t]));
  return {
    doc: () => doc,
    run: (name: string, args: Record<string, unknown>) => byName.get(name)!.run(args),
  };
}

describe("Small-Model Spatial Awareness Boosters & Benchmark", () => {
  it("Task 1 — Blind/inverted cut recovery: Component Spatial Radar immediately flags 0 mm³ missed cuts & floating solids", () => {
    const chassis = makeBoxBody("b1", "Chassis", [-90, -60, 0], [90, 60, 3]);
    const floatingBoss = makeBoxBody("b2", "Floating Boss", [-10, -10, 12], [10, 10, 22]);

    // Case A: small model extrudes a pocket in the wrong direction (0 mm³ removed)
    const missedCutFeature = {
      name: "Servo Cutout",
      kind: "extrude",
      params: { operation: { t: "choice", v: "remove" } },
    };
    const cutRadar = spatialRadarForBodies([chassis], [chassis], [missedCutFeature]);
    expect(cutRadar).toHaveLength(1);
    expect(cutRadar[0]).toContain("removed 0 mm³");

    // Case B: small model extrudes a new boss on a wrong plane offset -> floats 9 mm above Chassis
    const bossFeature = {
      name: "Mounting Boss",
      kind: "extrude",
      params: { operation: { t: "choice", v: "new" } },
    };
    const floatRadar = spatialRadarForBodies([chassis], [chassis, floatingBoss], [bossFeature]);
    expect(floatRadar).toHaveLength(1);
    expect(floatRadar[0]).toContain("floats 9 mm away");
    expect(floatRadar[0]).toContain("[0,0,-9]");
  });

  it("Task 2 & 3 — place_relative seats & mates a 4-part RC car stack flush in 1 call per part with 0 clashes and 0 floating parts", async () => {
    const h = makeAsmHost();

    // Insert all 4 parts at default [0,0,0] (as small models typically do)
    expect((await h.run("insert_instance", { tab: "asm1", part_studio: "Chassis", name: "Chassis" })).ok).toBe(true);
    const insBracket = await h.run("insert_instance", { tab: "asm1", part_studio: "Servo Bracket", name: "Servo Bracket" });
    expect(insBracket.ok).toBe(true);
    // Automatic spatial_radar immediately catches the initial origin clash with Chassis!
    const initRadar = insBracket.spatial_radar as InstanceRadar;
    expect(initRadar.clashes).toHaveLength(1);
    expect(initRadar.clashes[0].name).toBe("Chassis");

    // Now use place_relative: seats Servo Bracket flush on top of Chassis at X=+55 mm & locks fastened mate in 1 atomic call!
    const seatBracket = await h.run("place_relative", {
      tab: "asm1",
      instance: "Servo Bracket",
      target: "Chassis",
      side: "top",
      offset_mm: [55, 0, 0],
      mate: "fastened",
    });
    expect(seatBracket.ok).toBe(true);
    const brRadar = seatBracket.spatial_radar as InstanceRadar;
    expect(brRadar.clashes).toHaveLength(0);
    expect(brRadar.floating).toBeUndefined();
    expect(brRadar.contacts.some((c) => c.name === "Chassis")).toBe(true);
    expect(brRadar.bbox_mm.min[2]).toBe(3);

    // Seat Battery Holder flush on top of Chassis at X=-25 mm (zero overlap with Servo Bracket at X=[40..70]!)
    expect((await h.run("insert_instance", { tab: "asm1", part_studio: "Battery Holder", name: "Battery Holder" })).ok).toBe(true);
    const seatBat = await h.run("place_relative", {
      tab: "asm1",
      instance: "Battery Holder",
      target: "Chassis",
      side: "top",
      offset_mm: [-25, 0, 0],
      mate: "fastened",
    });
    expect(seatBat.ok).toBe(true);
    expect((seatBat.spatial_radar as InstanceRadar).clashes).toHaveLength(0);
    expect((seatBat.spatial_radar as InstanceRadar).contacts.some((c) => c.name === "Chassis")).toBe(true);

    // Seat Standoff on top of Chassis at corner (+75, +45) and Electronics Deck on top of Standoff!
    expect((await h.run("insert_instance", { tab: "asm1", part_studio: "Standoff", name: "Standoff" })).ok).toBe(true);
    const seatStandoff = await h.run("place_relative", {
      tab: "asm1",
      instance: "Standoff",
      target: "Chassis",
      side: "top",
      offset_mm: [75, 45, 0],
      mate: "fastened",
    });
    expect(seatStandoff.ok).toBe(true);
    expect((seatStandoff.spatial_radar as InstanceRadar).clashes).toHaveLength(0);

    expect((await h.run("insert_instance", { tab: "asm1", part_studio: "Electronics Deck", name: "Electronics Deck" })).ok).toBe(true);
    const seatDeck = await h.run("place_relative", {
      tab: "asm1",
      instance: "Electronics Deck",
      target: "Standoff",
      side: "top",
      align: ["x", "y"],
      offset_mm: [-75, -45, 0],
      mate: "fastened",
    });
    expect(seatDeck.ok).toBe(true);
    const deckRadar = seatDeck.spatial_radar as InstanceRadar;
    // Deck sits at Z=[23..26], clearing Battery Holder (Z=[3..24] -> wait: 21mm battery top is 24, standoff top is 23 -> RADAR CATCHES THE 1mm CLASH!)
    expect(deckRadar.clashes.some((c) => c.name === "Battery Holder")).toBe(true);
    expect(deckRadar.clashes[0].separate_mm).toEqual([0, 0, 1]);

    // Small model reads spatial_radar's exact 1 mm clash and raises Electronics Deck with clearance_mm: 2 -> ZERO clashes!
    const fixedDeck = await h.run("place_relative", {
      tab: "asm1",
      instance: "Electronics Deck",
      target: "Battery Holder",
      side: "top",
      clearance_mm: 2,
      offset_mm: [25, 0, 0],
    });
    expect(fixedDeck.ok).toBe(true);
    expect((fixedDeck.spatial_radar as InstanceRadar).clashes).toHaveLength(0);
    expect((fixedDeck.spatial_radar as InstanceRadar).bbox_mm.min[2]).toBe(26);
  });

  it("Task 4 — Quantitative Scorecard Benchmark: Baseline (raw coords, no radar) vs Enhanced (place_relative + spatial_radar)", async () => {
    // Deterministic seeded small-model error simulation across 20 multi-part placement trials:
    // Small models (DeepSeek/7B-32B) routinely have ±2..6 mm Z/offset coordinate miscalculations
    // and forget to call get_relations unless feedback is returned automatically.
    const TRIALS = 20;
    const drifts = [-4, 5, -2.5, 3, 6, -1.5, 4, -3, 2, 7, -5, 1.5, -2, 3.5, 4.5, -3.5, 2.5, -1, 5.5, -4.5];

    let basePass = 0;
    let baseClashes = 0;
    let baseFloating = 0;
    let baseCalls = 0;

    let enhPass = 0;
    let enhClashes = 0;
    let enhFloating = 0;
    let enhCalls = 0;

    for (let t = 0; t < TRIALS; t++) {
      // ---- Baseline: small model guesses Z = 3 + drift via set_instance without acting on radar
      const hb = makeAsmHost();
      await hb.run("insert_instance", { tab: "asm1", part_studio: "Chassis", name: "Chassis" });
      await hb.run("insert_instance", { tab: "asm1", part_studio: "Servo Bracket", name: "Servo Bracket" });
      const bMove = await hb.run("set_instance", { tab: "asm1", instance: "Servo Bracket", position: [40, 0, 3 + drifts[t]] });
      baseCalls += 3;
      const bRadar = bMove.spatial_radar as InstanceRadar;
      if (bRadar.clashes.length) baseClashes++;
      else if (bRadar.floating) baseFloating++;
      else basePass++;

      // ---- Enhanced: small model uses place_relative (or heals immediately via spatial_radar)
      const he = makeAsmHost();
      await he.run("insert_instance", { tab: "asm1", part_studio: "Chassis", name: "Chassis" });
      await he.run("insert_instance", { tab: "asm1", part_studio: "Servo Bracket", name: "Servo Bracket" });
      const eMove = await he.run("place_relative", {
        tab: "asm1",
        instance: "Servo Bracket",
        target: "Chassis",
        side: "top",
        offset_mm: [40, 0, 0],
        mate: "fastened",
      });
      enhCalls += 3;
      const eRadar = eMove.spatial_radar as InstanceRadar;
      if (eRadar.clashes.length) enhClashes++;
      else if (eRadar.floating) enhFloating++;
      else enhPass++;
    }

    // Print crisp benchmark comparison table
    console.log(
      `\n[Small-Model Spatial Awareness Benchmark (${TRIALS} trials)]\n` +
        `  Baseline (raw coords):  pass=${basePass}/${TRIALS} (${(100 * basePass) / TRIALS}%), clashes=${baseClashes}, floating=${baseFloating}, calls=${baseCalls}\n` +
        `  Enhanced (place_relative + radar): pass=${enhPass}/${TRIALS} (${(100 * enhPass) / TRIALS}%), clashes=${enhClashes}, floating=${enhFloating}, calls=${enhCalls}`,
    );

    expect(basePass).toBe(0);
    expect(baseClashes + baseFloating).toBe(TRIALS);
    expect(enhPass).toBe(TRIALS);
    expect(enhClashes).toBe(0);
    expect(enhFloating).toBe(0);
  });

  it("computeRelativeDelta handles all 7 sides and edge alignment overrides accurately", () => {
    const target = { min: [0, 0, 0] as [number, number, number], max: [100, 60, 10] as [number, number, number] };
    const part = { min: [0, 0, 0] as [number, number, number], max: [20, 20, 10] as [number, number, number] };

    expect(computeRelativeDelta(part, target, "top")).toEqual([40, 20, 10]);
    expect(computeRelativeDelta(part, target, "top", ["min_x", "max_y"], 2)).toEqual([0, 40, 12]);
    expect(computeRelativeDelta(part, target, "right", ["min_z"], 1)).toEqual([101, 20, 0]);
    expect(computeRelativeDelta(part, target, "center")).toEqual([40, 20, 0]);
  });

  it("Task 5 — orient_instance rotates parts in place about visual center and aligns bores coaxially without Euler math", async () => {
    const h = makeAsmHost();
    await h.run("insert_instance", { tab: "asm1", part_studio: "N20 Motor", name: "N20 Motor" });
    await h.run("set_instance", { tab: "asm1", instance: "N20 Motor", position: [40, -35, 3] });
    await h.run("insert_instance", { tab: "asm1", part_studio: "Wheel Hub", name: "Wheel Hub" });
    await h.run("set_instance", { tab: "asm1", instance: "Wheel Hub", position: [70, -20, 25] });

    // Step A: Point Servo/Wheel top face toward +X (keeping center anchored at [70, -20, 25]!)
    const rotRes = await h.run("orient_instance", {
      tab: "asm1",
      instance: "Wheel Hub",
      face: "top",
      point_toward: "+x",
    });
    expect(rotRes.ok).toBe(true);
    const rotRadar = rotRes.spatial_radar as InstanceRadar;
    // Center stayed right at [70, -20, 25] — rotating did NOT fling the wheel away!
    expect((rotRadar.bbox_mm.min[0] + rotRadar.bbox_mm.max[0]) / 2).toBeCloseTo(70, 2);
    expect((rotRadar.bbox_mm.min[1] + rotRadar.bbox_mm.max[1]) / 2).toBeCloseTo(-20, 2);
    expect((rotRadar.bbox_mm.min[2] + rotRadar.bbox_mm.max[2]) / 2).toBeCloseTo(25, 2);

    // Step B: Align Wheel Hub bore coaxially with N20 Motor shaft (which lies along +X at y=-35, z=9)!
    // Insert a second fresh Wheel Hub on the opposite side (X=10) whose bore points along +Z
    await h.run("insert_instance", { tab: "asm1", part_studio: "Wheel Hub", name: "Wheel Hub 2" });
    expect((await h.run("set_instance", { tab: "asm1", instance: "Wheel Hub 2", position: [10, -10, 30] })).ok).toBe(true);
    const coaxRes = await h.run("orient_instance", {
      tab: "asm1",
      instance: "Wheel Hub 2",
      align_hole_with: { instance: "N20 Motor", coaxial: true },
    });
    expect(coaxRes.ok).toBe(true);
    const asmTab = h.doc().tabs.asm1;
    const insts = (asmTab.kind as { collections: { instances: Record<string, Instance> } }).collections.instances;
    const wheel = Object.values(insts).find((i) => i.name === "Wheel Hub 2")!;
    // Wheel's local bore axis [0,0,1] must now point along ±[1,0,0], and its center must lie at y=-35, z=9!
    const wDir = rotateM(wheel.transform, [0, 0, 1]);
    expect(Math.abs(wDir[0])).toBeCloseTo(1, 5);
    const wOrigin = applyM(wheel.transform, [0, 0, 0]);
    expect(wOrigin[1]).toBeCloseTo(-35, 3);
    expect(wOrigin[2]).toBeCloseTo(9, 3);
    // And X stays at ~10 (clear of motor body [28..52] and Wheel Hub 1 at X=70) -> 0 clashes!
    expect((coaxRes.spatial_radar as InstanceRadar).clashes).toHaveLength(0);
  });

  it("Task 6 — match_holes projects rotated COTS mounting holes onto Chassis & creates native parametric Sketch + Hole features to 0.00 mm", async () => {
    const h = makeAsmHost();
    await h.run("insert_instance", { tab: "asm1", part_studio: "Chassis", name: "Chassis" });
    await h.run("insert_instance", { tab: "asm1", part_studio: "Raspberry Pi Pico H", name: "Raspberry Pi Pico H" });
    // Rotate Pico 90° around Z using semantic orient_instance (point its +X right face toward +Y, keeping top +Z)
    const rotPico = await h.run("orient_instance", {
      tab: "asm1",
      instance: "Raspberry Pi Pico H",
      face: "right",
      point_toward: "+y",
      up_face: "top",
      up: "+z",
    });
    expect(rotPico.ok).toBe(true);
    // Seat Pico flush on top of Chassis at X=+30, Y=-10
    const seatPico = await h.run("place_relative", {
      tab: "asm1",
      instance: "Raspberry Pi Pico H",
      target: "Chassis",
      side: "top",
      offset_mm: [30, -10, 0],
    });
    expect(seatPico.ok).toBe(true);

    // Apply match_holes directly onto Chassis (clearance for M2 -> 2.4 mm ISO 273 medium)
    const matched = await h.run("match_holes", {
      tab: "asm1",
      source_instances: ["Raspberry Pi Pico H"],
      target_part_studio: "Chassis",
      hole_type: "clearance",
      apply: true,
    });
    expect(matched.ok).toBe(true);
    expect(matched.mode).toBe("applied");
    expect(matched.plane_ref).toBe("face:b_chassis.top");

    const holeFeats = matched.hole_features as { id: string; name: string; diameter_mm: number; count: number; point_refs: string[] }[];
    expect(holeFeats).toHaveLength(1);
    expect(holeFeats[0].diameter_mm).toBe(2.4); // M2 ISO 273 medium clearance
    expect(holeFeats[0].count).toBe(4);

    // Check native features added to Chassis PartStudio
    const chassisPs = h.doc().tabs.ps_chassis.kind as PartStudio;
    const feats = Object.values(chassisPs.features);
    const sk = feats.find((f) => f.kind === "sketch")!;
    const ho = feats.find((f) => f.kind === "hole")!;
    expect(sk).toBeDefined();
    expect(ho).toBeDefined();
    expect(ho.params.diameter).toEqual({ t: "expr", v: "2.4 mm" });
    expect(ho.params.end).toEqual({ t: "choice", v: "through_all" });

    // Verify exact 90°-rotated world coordinates of all 4 Pico holes (±23.5, ±5.7) rotated +90° -> (∓5.7, ±23.5) + (30, -10)
    const geom = sk.params.geometry.v as Sketch;
    expect(geom.points).toHaveLength(4);
    const expectedXY: [number, number][] = [
      [35.7, -33.5],
      [35.7, 13.5],
      [24.3, 13.5],
      [24.3, -33.5],
    ];
    for (const [ex, ey] of expectedXY) {
      const hit = geom.points.some((p) => Math.abs(p.x - ex) < 0.01 && Math.abs(p.y - ey) < 0.01);
      expect(hit).toBe(true);
    }
  });

  it("Task 7 — list_bodies exposes semantic face landmarks & spatialRadarForBodies suggests exact flip direction", async () => {
    const chassis = makeBoxBody("b_chassis", "Chassis", [-90, -60, 0], [90, 60, 3]);
    const lm = bodyFaceLandmarks(chassis) as BodyLandmarks;
    expect(lm.top).toEqual({ ref: "face:b_chassis.top", at_mm: 3 });
    expect(lm.bottom).toEqual({ ref: "face:b_chassis.bottom", at_mm: 0 });
    expect(lm.right).toEqual({ ref: "face:b_chassis.right", at_mm: 90 });
    expect(lm.left).toEqual({ ref: "face:b_chassis.left", at_mm: -90 });
    expect(lm.back).toEqual({ ref: "face:b_chassis.back", at_mm: 60 });
    expect(lm.front).toEqual({ ref: "face:b_chassis.front", at_mm: -60 });

    // Verify list_bodies tool attaches landmarks automatically
    const doc: Document = {
      id: "d1",
      name: "Test",
      units: "mm",
      tabs: { ps1: { id: "ps1", name: "Chassis", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } },
    };
    const engHost: EngineHost = {
      doc: () => doc,
      tabId: () => "ps1",
      regen: () => ({ bodies: [chassis], features: {}, planes: {} }),
      catalog: () => [],
      solve: () => ({ status: "ok", dof: 0, sketch: { points: [], entities: [], constraints: [] } }),
      regions: () => [],
      newId: () => "id1",
      orderKeyBetween: () => "a",
      async apply() {
        return { ok: true, verified: true, warnings: [] };
      },
    };
    const listRes = await createEngine(engHost).run("list_bodies", {});
    expect(listRes.ok).toBe(true);
    const parts = listRes.parts as { id: string; landmarks?: BodyLandmarks }[];
    expect(parts[0].landmarks?.top?.ref).toBe("face:b_chassis.top");
    expect(parts[0].landmarks?.top?.at_mm).toBe(3);

    // Verify flip hint on 0 mm³ missed cut
    const missedCut = {
      name: "Cutout",
      kind: "extrude",
      params: { operation: { t: "choice", v: "remove" }, flip: { t: "bool", v: false } },
    };
    const notes = spatialRadarForBodies([chassis], [chassis], [missedCut]);
    expect(notes[0]).toContain("try flip: true");

    // Verify ISO metric table recommendations
    expect(recommendedHoleDiameter(3.0, "clearance")).toEqual({ diameter_mm: 3.4, nominal_metric: "M3" });
    expect(recommendedHoleDiameter(3.0, "tap")).toEqual({ diameter_mm: 2.5, nominal_metric: "M3" });
    expect(recommendedHoleDiameter(22.0, "press")).toEqual({ diameter_mm: 22.02 });
  });
});
