import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ASK_PRESETS, buildViewContext, CONTEXT_LIMITS, kindOfRef, labelRef, presetMessage, rebuildProfile, type ViewContextInput } from "./viewContext";
import { encodePng, renderView } from "./viewRender";

const input: ViewContextInput = {
  tab: { kind: "part_studio", name: "Bracket" },
  document: "NEMA 17 mount",
  picked: [
    { ref: "face:ex1.end", label: "End face of Extrude 1" },
    { ref: "edge:ex1.end|fi1.f0", label: "Edge of Fillet 1 · 40.00 mm" },
    { ref: "feature:fi1", label: "Fillet 1" },
    { ref: "instance:i3", label: "Motor <1>" },
  ],
  variables: [{ name: "wall", expr: "3 mm" }, { name: "w", expr: "wall * 10", value: "30 mm" }],
  features: [
    { name: "Sketch 1", kind: "sketch", suppressed: false, status: "ok", ms: 1.2 },
    { name: "Extrude 1", kind: "extrude", suppressed: false, status: "ok", ms: 40 },
    { name: "Fillet 1", kind: "fillet", suppressed: false, status: "warning", message: "one edge skipped", ms: 120 },
    { name: "Chamfer 1", kind: "chamfer", suppressed: true, status: "ok" },
  ],
  units: "mm",
  camera: { position: [100.123456, -100, 80], target: [0, 0, 0], up: [0, 0, 1], projection: "perspective" },
  lastMessage: { tone: "danger", title: "Fillet 1 failed", description: "radius too large" },
  counts: { bodies: 1, faces: 18, triangles: 2400 },
};

describe("kindOfRef", () => {
  it("names each ref kind the way the context does", () => {
    expect(["face:a", "edge:b", "vertex:c", "feature:d", "instance:e", "sline:s:l", "spoint:s:p", "region:s:r", "body:b1", "plane:top", "mate:m", "ctx:x"].map(kindOfRef)).toEqual([
      "face", "edge", "vertex", "feature", "instance", "sketch", "sketch", "sketch", "part", "plane", "mate", "other",
    ]);
  });
});

describe("buildViewContext", () => {
  const c = buildViewContext(input, { preset: "explain", capturedAt: "2026-11-16T10:00:00Z" });
  const p = c.payload as Record<string, any>;
  it("carries the picked refs with labels and kinds, the tab, variables, the tree, units, camera and the last message", () => {
    expect(p.picked).toEqual([
      { ref: "face:ex1.end", label: "End face of Extrude 1", kind: "face" },
      { ref: "edge:ex1.end|fi1.f0", label: "Edge of Fillet 1 · 40.00 mm", kind: "edge" },
      { ref: "feature:fi1", label: "Fillet 1", kind: "feature" },
      { ref: "instance:i3", label: "Motor <1>", kind: "instance" },
    ]);
    expect(p.tab).toEqual({ kind: "part_studio", name: "Bracket" });
    expect(p.document).toBe("NEMA 17 mount");
    expect(p.units).toBe("mm");
    expect(p.variables).toEqual([{ name: "wall", expr: "3 mm" }, { name: "w", expr: "wall * 10", value: "30 mm" }]);
    expect(p.features.map((f: any) => f.name)).toEqual(["Sketch 1", "Extrude 1", "Fillet 1", "Chamfer 1"]);
    expect(p.features[2]).toEqual({ name: "Fillet 1", kind: "fillet", status: "warning", message: "one edge skipped" });
    expect(p.features[3]).toEqual({ name: "Chamfer 1", kind: "chamfer", suppressed: true });
    expect(p.camera).toEqual({ position: [100.12, -100, 80], target: [0, 0, 0], up: [0, 0, 1], projection: "perspective" });
    expect(p.last_message).toEqual({ tone: "danger", title: "Fillet 1 failed", description: "radius too large" });
    expect(p.question).toBe("explain");
    expect(p.captured_at).toBe("2026-11-16T10:00:00Z");
  });
  it("leaves the rebuild profile out unless asked", () => {
    expect(p.rebuild_profile).toBeUndefined();
    expect((buildViewContext(input, { perf: true }).payload as any).rebuild_profile.slowest[0].name).toBe("Fillet 1");
  });
  it("wraps the JSON in model_context tags and estimates its tokens", () => {
    expect(c.text.startsWith("<model_context>\n{")).toBe(true);
    expect(c.text.endsWith("}\n</model_context>")).toBe(true);
    expect(JSON.parse(c.text.slice("<model_context>\n".length, -"\n</model_context>".length))).toEqual(c.payload);
    expect(c.tokens).toBe(Math.ceil(c.text.length / 4));
  });
  it("caps long lists and says how many were left out", () => {
    const many = { ...input, features: Array.from({ length: 400 }, (_, i) => ({ name: `F${i}`, kind: "extrude", suppressed: false })) };
    const q = buildViewContext(many).payload as any;
    expect(q.features).toHaveLength(CONTEXT_LIMITS.features);
    expect(q.features_more).toBe(400 - CONTEXT_LIMITS.features);
  });
  it("works with nothing picked and no camera (MCP before a view exists)", () => {
    const q = buildViewContext({ ...input, picked: [], camera: null, lastMessage: null }).payload as any;
    expect(q.picked).toEqual([]);
    expect(q.camera).toBeNull();
    expect(q.last_message).toBeUndefined();
  });
});

describe("rebuildProfile", () => {
  it("lists the slowest ten timed features with their share, and the model's size", () => {
    const feats = Array.from({ length: 14 }, (_, i) => ({ name: `F${i}`, kind: "extrude", suppressed: false, ms: i + 1 }));
    const r = rebuildProfile({ features: feats, counts: { bodies: 2, faces: 40 }, solveMs: 12.345, totalMs: 130 });
    expect(r.slowest.map((s) => s.name)).toEqual(["F13", "F12", "F11", "F10", "F9", "F8", "F7", "F6", "F5", "F4"]);
    expect(r.slowest[0]).toEqual({ name: "F13", kind: "extrude", ms: 14, share: Math.round((14 / 105) * 1000) / 1000 });
    expect(r).toMatchObject({ total_ms: 130, features_timed: 14, bodies: 2, faces: 40, assembly_solve_ms: 12.35 });
  });
  it("ignores suppressed and untimed features, and sums when no total is given", () => {
    const r = rebuildProfile({ features: input.features });
    expect(r.features_timed).toBe(3);
    expect(r.total_ms).toBeCloseTo(161.2);
    expect(r.bodies).toBeNull();
  });
});

describe("presets", () => {
  it("are the four the menu offers", () => {
    expect(ASK_PRESETS.map((p) => p.label)).toEqual(["Explain this", "Improve this", "Why is this slow", "Suggest DFM fixes"]);
  });
  it("name what was picked after the question", () => {
    expect(presetMessage("dfm", [{ label: "End face of Extrude 1" }])).toMatch(/^Suggest design-for-manufacturing fixes.*\nAbout: End face of Extrude 1$/s);
    expect(presetMessage("slow", [])).not.toMatch(/About/);
  });
});

describe("renderView and encodePng (MCP's headless capture)", () => {
  // A 10 mm cube: 8 corners, 12 triangles.
  const P = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10];
  const I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  it("draws the model filling the frame, with the pose it used", () => {
    const r = renderView([{ positions: P, indices: I }], { width: 200, height: 150, view: "iso" });
    expect(r.covered).toBeGreaterThan(200 * 150 * 0.15);
    expect(r.camera.target).toEqual([5, 5, 5]);
    expect(r.camera.projection).toBe("orthographic");
    // The corner is background, the centre is model.
    expect([...r.rgba.subarray(0, 3)]).toEqual([246, 247, 249]);
    expect([...r.rgba.subarray((75 * 200 + 100) * 4, (75 * 200 + 100) * 4 + 3)]).not.toEqual([246, 247, 249]);
  });
  it("draws a highlighted mesh in the selection colour", () => {
    const r = renderView([{ positions: P, indices: I, highlight: true }], { width: 64, height: 64, view: "top" });
    const k = (32 * 64 + 32) * 4;
    expect(r.rgba[k]).toBeGreaterThan(r.rgba[k + 2]);
  });
  it("writes a valid PNG whose pixels round-trip", () => {
    const r = renderView([{ positions: P, indices: I }], { width: 32, height: 24 });
    const png = encodePng(r.rgba, r.width, r.height, (b) => new Uint8Array(deflateSync(b)));
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(png.buffer);
    expect(dv.getUint32(16)).toBe(32);
    expect(dv.getUint32(20)).toBe(24);
    const idatLen = dv.getUint32(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLen));
    expect(raw.length).toBe((32 * 4 + 1) * 24);
    expect([...raw.subarray(1 + 5 * 4, 1 + 5 * 4 + 4)]).toEqual([...r.rgba.subarray(5 * 4, 5 * 4 + 4)]);
  });
});

describe("labelRef (MCP's labels)", () => {
  const names = { feature: (id: string) => ({ ex1: "Extrude 1", fi1: "Fillet 1", sk1: "Sketch 1" })[id], body: (id: string) => (id === "b1" ? "Bracket" : undefined) };
  it("names faces, edges, features, parts, sketches and planes", () => {
    expect(labelRef("face:ex1.end", names)).toBe("End face of Extrude 1");
    expect(labelRef("face:ex1.side3", names)).toBe("Face of Extrude 1");
    expect(labelRef("edge:ex1.end|fi1.f0", names)).toBe("Edge of Fillet 1");
    expect(labelRef("feature:fi1", names)).toBe("Fillet 1");
    expect(labelRef("body:b1", names)).toBe("Bracket");
    expect(labelRef("sline:sk1:l2", names)).toBe("Sketch 1 · line");
    expect(labelRef("plane:top", names)).toBe("Top plane");
    expect(labelRef("face:gone.end", names)).toBe("Face");
  });
});

describe("buildViewContext with the geometry digest", () => {
  // The L-bracket's tree (tools/render-shots.mjs) and a brief digest as inspect_geometry returns it.
  const names: [string, string][] = [["Base sketch", "sketch"], ["Base", "extrude"], ["Upright sketch", "sketch"], ["Upright", "extrude"], ["Bore sketch", "sketch"], ["Bore", "extrude"], ["Upright holes", "sketch"], ["Hole 1", "hole"], ["Base holes", "sketch"], ["Hole 2", "hole"], ["Inside fillet", "fillet"], ["Corner fillets", "fillet"]];
  const input: ViewContextInput = {
    tab: { kind: "part_studio", name: "Bracket" },
    document: "Bracket",
    picked: [{ ref: "face:ex1.end", label: "End face of Base" }],
    variables: [],
    features: names.map(([name, kind], i) => ({ name, kind, suppressed: false, status: i === 11 ? ("warning" as const) : ("ok" as const), ...(i === 11 ? { message: "skipped 2 of 4 edges" } : {}), ms: 3 })),
    units: "mm",
    camera: { position: [120.5, -98.25, 110], target: [0, 0, 20], up: [0, 0, 1], projection: "orthographic" },
    counts: { bodies: 1, faces: 38 },
  };
  const digest = { ok: true, u: "mm,g", bbox: [60, 40, 50], vol: 30210.4, mass: 81.568, faces: 38, thin: [4, [20, 14, 26], "f7"], minR: [2.75, [-20, -6, 0], "f15"], holes: [{ d: 5.5, n: 2, thru: 1 }, { d: 4.5, n: 2, thru: 1 }, { d: 16, n: 1, thru: 1 }], sym: ["x=0"], valid: { bad: 0, nm: 0, open: 0 }, tree: names.map((n) => n[0]), L: { f7: "front y14 60×44", f15: "hole Ø5.5 thru (-20,-6)" }, upto: 31, tokens_est: 113 };

  it("carries the digest and drops the long forms it covers", () => {
    const ctx = buildViewContext({ ...input, digest }, { perf: true });
    const p = ctx.payload;
    expect(p.geometry).toMatchObject({ u: "mm,g", vol: 30210.4, thin: [4, [20, 14, 26], "f7"], L: digest.L });
    expect(p.geometry).not.toHaveProperty("tokens_est");
    expect(p.geometry).not.toHaveProperty("tree");
    expect(p).not.toHaveProperty("units");
    expect(p.features).toEqual([...names.slice(0, 11).map((n) => n[0]), "Corner fillets?"]);
    expect(p.picked).toEqual([{ ref: "face:ex1.end", label: "End face of Base" }]);
    expect(p.feature_errors).toEqual({ "Corner fillets": "skipped 2 of 4 edges" });
    expect((p.rebuild_profile as { faces: number | null }).faces).toBeNull();
  });

  it("is smaller than the context without it, geometry included", () => {
    const before = buildViewContext(input, { preset: "explain", capturedAt: "2026-11-28T10:00:00.000Z" });
    // The app sends no picture with the digest, so no camera pose either (PartStudio askAbout).
    const after = buildViewContext({ ...input, digest, camera: null }, { preset: "explain", capturedAt: "2026-11-28T10:00:00.000Z" });
    console.log(`view context: ${before.text.length} chars (${before.tokens} tokens) without the digest, ${after.text.length} (${after.tokens}) with it`);
    expect(after.text.length).toBeLessThan(before.text.length * 0.92);
    expect(after.payload).not.toHaveProperty("camera");
    // With a picture (the camera button), the camera stays.
    expect(buildViewContext({ ...input, digest }).payload).toHaveProperty("camera");
  });

  it("is unchanged without a digest, or with a failed one", () => {
    const plain = buildViewContext(input);
    expect(buildViewContext({ ...input, digest: { ok: false, error: "no kernel" } }).text).toBe(plain.text);
    expect(plain.payload.units).toBe("mm");
  });
});
