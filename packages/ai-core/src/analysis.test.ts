/**
 * R7-F: the analysis and PMI tools headless through the document engine.
 * gc-core (wasm) applies the ops; the server's kernel is a stand-in that
 * answers like gc-features (regen/analysis.rs, regen/pmi.rs) and records
 * what it was asked, so these tests are about the tools' rules: arguments,
 * shorthands, refusals that save nothing, one op per change. The numbers
 * themselves are proven in gc-features' tests and the MCP live run.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import { buildPmiItem, parseTolerance, pmiItemsOf, type PmiItem } from "./pmi";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op } from "./types";

const FACES = new Set(["face:ex.start", "face:ex.end", "face:ex.side.l1", "face:ex.side.l2", "face:ex.side.l4", "face:h1.side.c1"]);

function testDoc(): Document {
  return {
    id: "d1", name: "Bracket", units: "mm",
    tabs: { ps: { id: "ps", name: "Bracket", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } },
  };
}

interface Host extends DocHost {
  working: Document;
  ops: Op[];
  asked: Record<string, unknown>[];
  files: Record<string, Uint8Array>;
}

/** Answers as the server would for the refs in FACES. */
function evaluate(items: Record<string, PmiItem>) {
  const letters = Object.values(items).filter((i) => i.type === "datum").map((i) => i.letter);
  return Object.entries(items).map(([id, it]) => {
    const bad = [...(it.refs ?? []), ...(it.refs2 ?? [])].find((r) => !FACES.has(r));
    if (bad) return { id, type: it.type, status: "error", message: `${bad} no longer exists; pick the face again` };
    if (it.type === "dimension" && it.dim === "diameter" && it.refs?.[0] !== "face:h1.side.c1") return { id, type: it.type, status: "error", message: "a diameter needs a round face" };
    const missing = (it.frames ?? []).flatMap((f) => f.datums ?? []).filter((d) => !letters.includes(d.letter)).map((d) => `datum ${d.letter} is not defined`);
    return { id, type: it.type, status: missing.length ? "warning" : "ok", text: "t", ...(it.type === "dimension" ? { measured: 60 } : {}), ...(missing.length ? { warnings: missing } : {}), position: [0, 0, 0] };
  });
}

function host(): Host {
  let n = 0;
  const h: Host = {
    working: testDoc(),
    ops: [],
    asked: [],
    files: {},
    doc: () => h.working,
    async apply(op) {
      h.working = docApply(h.working, op);
      h.ops.push(op);
      return { ok: true };
    },
    regenTab: async () => null,
    orderKeyBetween: () => "V",
    newId: (p) => `${p}${++n}`,
    async analyze(req) {
      h.asked.push(req);
      if (req.kind === "draft") return { ok: true, kind: "draft", summary: { requires_draft: 1 }, needs_draft: ["face:ex.side.l1"], bodies: [{ id: "ex", faces: [], mesh: { positions: "AAAA" } }] };
      if (req.kind === "continuity") return { ok: true, kind: "continuity", class: "G1", edge: req.edge };
      if (req.kind === "verify_geometry") {
        return {
          ok: true,
          kind: "verify_geometry",
          all_valid: true,
          bodies: [
            {
              body_id: "ex",
              name: "Part 1",
              valid: true,
              is_watertight: true,
              betti: [1, 1, 0],
              volume_mm3: 24000,
              area_mm2: 6800,
              max_edge_tol_mm: 1e-7,
              max_vertex_tol_mm: 1e-7,
              open_edges: 0,
              non_manifold_edges: 0,
              checker_issues: [],
              warnings: [],
            },
          ],
        };
      }
      if (req.kind === "raycast")
        return {
          ok: true,
          kind: "raycast",
          body_count: 1,
          rays: [{ index: 0, origin: [0, 0, -5], direction: [0, 0, 1], hit_count: 1, nearest: { body_id: "ex", face: "face:ex.start", t_mm: 5, point: [0, 0, 0], normal: [0, 0, -1], uv: [0, 0] }, hits: [{ body_id: "ex", face: "face:ex.start", t_mm: 5, point: [0, 0, 0], normal: [0, 0, -1], uv: [0, 0] }] }],
        };
      if (req.kind === "section_area")
        return req.sweep
          ? { ok: true, kind: "section_area", steps: 3, summary: { min_area_mm2: 200, max_area_mm2: 200, mean_area_mm2: 200 }, stations: [{ step: 0, total_area_mm2: 200 }] }
          : { ok: true, kind: "section_area", total_area_mm2: 200, bodies: [{ id: "ex", name: "Part 1", area_mm2: 200 }] };
      if (req.kind === "boundary_normals")
        return {
          ok: true,
          kind: "boundary_normals",
          tolerance_mm: req.tolerance_mm ?? 0.001,
          points: [{ index: 0, point: [10, 10, 30], on_boundary: true, is_crease: true, distance_mm: 0, normals: [[1, 0, 0], [0, 0, 1]], faces: ["face:ex.side.l1", "face:ex.end"], bodies: ["ex"] }],
        };
      if (req.kind === "exact_interference")
        return {
          ok: true,
          kind: "exact_interference",
          summary: { pairs_checked: 1, overlapping: 1, touching: 0, separate: 0, total_overlap_volume_mm3: 125, min_clearance_gap_mm: 0 },
          pairs: [{ body_a: { id: "a", name: "A" }, body_b: { id: "b", name: "B" }, status: "overlapping", overlap_volume_mm3: 125, clearance_gap_mm: 0 }],
        };
      return { ok: true, kind: req.kind, bodies: [] };
    },
    async pmiRequest(req) {
      h.asked.push(req);
      const items = (req.items as Record<string, PmiItem> | undefined) ?? pmiItemsOf(h.working.tabs[String(req.tab)]);
      if (req.action === "evaluate") return { ok: true, items: evaluate(items) };
      if (req.action === "propose")
        return { ok: true, part: "ex", proposals: [
          { item: { type: "datum", letter: "A", refs: ["face:ex.start"] }, reason: "datum A" },
          { item: { type: "dimension", dim: "linear", refs: ["face:ex.side.l4"], refs2: ["face:ex.side.l2"], tolerance: { type: "symmetric", value: 0.1 } }, reason: "overall size 60" },
        ] };
      if (req.action === "export") return { ok: true, schema: "AP242", file_base64: btoa("ISO-10303-21;"), roundtrip: { ok: true, dimensions: 1, tolerances: 1, datums: ["A"] }, skipped: [] };
      throw new Error("unknown");
    },
    async exportFile() {
      return new TextEncoder().encode("ISO-10303-21; AP214");
    },
    writeFile(path, bytes) {
      h.files[path] = bytes;
      return `/abs/${path}`;
    },
  };
  return h;
}

function tools(h: Host) {
  const all = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, all.find((t) => t.name === name)!, args);
}

beforeAll(() => loadWasm());

describe("analysis tools", () => {
  it("send the request to the server and leave the overlay mesh out of the answer", async () => {
    const h = host();
    const call = tools(h);
    const r = await call("draft_analysis", { direction: "plane:top", min_angle_deg: 1 });
    expect(r.ok).toBe(true);
    expect(r.needs_draft).toEqual(["face:ex.side.l1"]);
    expect((r.bodies as Record<string, unknown>[])[0].mesh).toBeUndefined();
    expect(h.asked[0]).toEqual({ tab: "ps", kind: "draft", direction: "plane:top", min_angle_deg: 1 });
    expect(h.ops).toHaveLength(0);
    const c = await call("edge_continuity", { edge: "edge:a|b" });
    expect(c.class).toBe("G1");
    // Schema errors name the argument.
    const bad = await call("draft_analysis", { min_angel_deg: 1 });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toContain("min_angle_deg");
    expect((await call("deviation_analysis", { part: "a" })).ok).toBe(false);
  });

  it("routes verify_geometry with optional bodies filter and returns health + Betti report", async () => {
    const h = host();
    const call = tools(h);
    const r = await call("verify_geometry", { bodies: ["ex"] });
    expect(r.ok).toBe(true);
    expect(r.all_valid).toBe(true);
    expect(h.asked.at(-1)).toEqual({ tab: "ps", kind: "verify_geometry", bodies: ["ex"] });
    const bodies = r.bodies as Record<string, unknown>[];
    expect(bodies[0]).toMatchObject({
      body_id: "ex",
      valid: true,
      is_watertight: true,
      betti: [1, 1, 0],
      open_edges: 0,
      non_manifold_edges: 0,
    });
    expect(h.ops).toHaveLength(0);
    // Rejects bad schema arguments.
    const bad = await call("verify_geometry", { bodies: [123] });
    expect(bad.ok).toBe(false);
  });

  it("say what is missing without a kernel", async () => {
    const h = host();
    delete h.analyze;
    delete h.pmiRequest;
    const call = tools(h);
    const r = await call("curvature_analysis", {});
    expect(r).toMatchObject({ ok: false });
    expect(String(r.error)).toContain("Thrivima server");
    expect((await call("add_pmi", { type: "datum", refs: "face:ex.start" })).ok).toBe(false);
    expect(h.ops).toHaveLength(0);
  });

  it("supports exact B-Rep query tools: raycast_part, section_area, boundary_normals, exact_interference", async () => {
    const h = host();
    const call = tools(h);

    const rc = await call("raycast_part", { rays: [{ origin: [0, 0, -5], direction: [0, 0, 1] }], bodies: ["ex"] });
    expect(rc.ok).toBe(true);
    expect(rc.kind).toBe("raycast");
    expect(h.asked[0]).toEqual({ tab: "ps", kind: "raycast", rays: [{ origin: [0, 0, -5], direction: [0, 0, 1] }], bodies: ["ex"] });
    expect((await call("raycast_part", { rays: [] })).ok).toBe(false);

    const sa = await call("section_area", { origin: [0, 0, 10], normal: [0, 0, 1] });
    expect(sa).toMatchObject({ ok: true, kind: "section_area", total_area_mm2: 200 });
    const saSweep = await call("section_area", { origin: [0, 0, 0], normal: [0, 0, 1], sweep: { end_origin: [0, 0, 20], steps: 3 } });
    expect(saSweep).toMatchObject({ ok: true, kind: "section_area", steps: 3 });
    expect((await call("section_area", { origin: [0, 0, 0] })).ok).toBe(false);

    const bn = await call("boundary_normals", { points: [[10, 10, 30]], tolerance_mm: 0.01 });
    expect(bn).toMatchObject({ ok: true, kind: "boundary_normals", tolerance_mm: 0.01 });
    expect((bn.points as { is_crease: boolean }[])[0].is_crease).toBe(true);
    expect((await call("boundary_normals", { points: [] })).ok).toBe(false);

    const ei = await call("exact_interference", { body_a: "a", body_b: "b" });
    expect(ei).toMatchObject({ ok: true, kind: "exact_interference", summary: { overlapping: 1, total_overlap_volume_mm3: 125 } });
    const eiAll = await call("exact_interference", {});
    expect(eiAll.ok).toBe(true);
    expect(h.ops).toHaveLength(0);
  });
});

describe("PMI tools", () => {
  it("add a datum scheme, a toleranced size and a position frame as one op each", async () => {
    const h = host();
    const call = tools(h);
    expect((await call("add_pmi", { type: "datum", refs: "face:ex.start" })).ok).toBe(true);
    expect((await call("add_pmi", { type: "datum", refs: ["face:ex.side.l4"] })).ok).toBe(true);
    const items = () => Object.values(pmiItemsOf(h.working.tabs.ps));
    expect(items().map((i) => i.letter)).toEqual(["A", "B"]);
    const dup = await call("add_pmi", { type: "datum", letter: "A", refs: "face:ex.end" });
    expect(dup.ok).toBe(false);
    const size = await call("add_pmi", { type: "dimension", dim: "linear", refs: "face:ex.side.l4", refs2: "face:ex.side.l2", tolerance: "±0.1" });
    expect(size).toMatchObject({ ok: true, measured: 60 });
    const pos = await call("add_pmi", { type: "gdt", refs: ["face:h1.side.c1"], symbol: "position", tolerance: 0.1, diameter_zone: true, material_modifier: "mmc", datums: "A|B|C" });
    expect(pos.ok).toBe(true);
    // Datum C is not defined yet: saved, with the warning.
    expect(pos.warnings).toEqual(["datum C is not defined"]);
    const stored = pmiItemsOf(h.working.tabs.ps)[String(pos.id)];
    expect(stored.frames).toEqual([{ symbol: "position", tolerance: 0.1, diameter_zone: true, material_modifier: "mmc", datums: [{ letter: "A" }, { letter: "B" }, { letter: "C" }] }]);
    expect(h.ops.every((o) => o.op === "set_entry")).toBe(true);
    expect(h.ops).toHaveLength(4);
  });

  it("refuse what the model cannot carry, saving nothing", async () => {
    const h = host();
    const call = tools(h);
    const r = await call("add_pmi", { type: "dimension", dim: "diameter", refs: "face:ex.end" });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("round face");
    const gone = await call("add_pmi", { type: "datum", refs: "face:nope" });
    expect(String(gone.error)).toContain("face:nope");
    const form = await call("add_pmi", { type: "gdt", refs: "face:ex.end", symbol: "flatness", tolerance: 0.05, datums: ["A"] });
    expect(String(form.error)).toContain("form tolerance");
    expect(h.ops).toHaveLength(0);
  });

  it("edit, list, delete and capture views", async () => {
    const h = host();
    const call = tools(h);
    const a = await call("add_pmi", { type: "dimension", dim: "linear", refs: "face:ex.side.l4", refs2: "face:ex.side.l2", tolerance: 0.1 });
    const id = String(a.id);
    const e = await call("edit_pmi", { id, tolerance: "+0.2/-0.1", precision: 1 });
    expect(e.ok).toBe(true);
    expect(pmiItemsOf(h.working.tabs.ps)[id].tolerance).toEqual({ type: "deviation", upper: 0.2, lower: -0.1 });
    expect((await call("edit_pmi", { id, tolerance: null })).ok).toBe(true);
    expect(pmiItemsOf(h.working.tabs.ps)[id].tolerance).toBeUndefined();
    const l = await call("list_pmi", {});
    expect((l.items as unknown[]).length).toBe(1);
    const v = await call("capture_pmi_view", { name: "Front", direction: "front" });
    expect(v).toMatchObject({ ok: true, view: { name: "Front", direction: [0, -1, 0], items: [id] } });
    expect((await call("delete_pmi", { ids: id })).ok).toBe(false);
    expect((await call("delete_pmi", { ids: id, confirmed: true })).ok).toBe(true);
    expect(Object.keys(pmiItemsOf(h.working.tabs.ps))).toEqual([]);
  });

  it("auto_pmi proposes for review and applies picked proposals as one change", async () => {
    const h = host();
    const call = tools(h);
    const p = await call("auto_pmi", {});
    expect((p.proposals as unknown[]).length).toBe(2);
    expect(h.ops).toHaveLength(0);
    const r = await call("auto_pmi", { apply: [1] });
    expect(r.ok).toBe(true);
    expect(h.ops).toHaveLength(1);
    expect(Object.values(pmiItemsOf(h.working.tabs.ps))[0].dim).toBe("linear");
    expect((await call("auto_pmi", { apply: [5] })).ok).toBe(false);
  });

  it("export_step writes AP242 with the round trip, or AP214 without PMI", async () => {
    const h = host();
    const call = tools(h);
    const plain = await call("export_step", { path: "a.step" });
    expect(plain).toMatchObject({ ok: true, schema: "AP214", pmi: false });
    await call("add_pmi", { type: "datum", refs: "face:ex.start" });
    const r = await call("export_step", { path: "b.step" });
    expect(r).toMatchObject({ ok: true, schema: "AP242", pmi: true, roundtrip: { ok: true } });
    expect(r.file_base64).toBeUndefined();
    expect(new TextDecoder().decode(h.files["b.step"])).toBe("ISO-10303-21;");
    expect((await call("export_step", { path: "c.step", ap: 214, pmi: true })).ok).toBe(false);
    expect((await call("export_step", {})).error).toMatch(/path/);
  });

  it("export_step attaches the file where files cannot be written (the hosted endpoint)", async () => {
    const h = host();
    h.inlineFiles = () => true;
    delete h.writeFile;
    const call = tools(h);
    const plain = await call("export_step", {});
    expect(plain).toMatchObject({ ok: true, schema: "AP214", file: { name: `${h.working.tabs.ps.name}.step`, media_type: "model/step" }, note: expect.stringMatching(/attached/) });
    expect(atob((plain.file as { data: string }).data)).toBe("ISO-10303-21; AP214");
    await call("add_pmi", { type: "datum", refs: "face:ex.start" });
    // A path given anyway writes nothing: the hosted endpoint has no disk of the caller's.
    const r = await call("export_step", { path: "/tmp/x.step" });
    expect(r).toMatchObject({ ok: true, schema: "AP242", pmi: true, roundtrip: { ok: true } });
    expect(r.path).toBeUndefined();
    expect(atob((r.file as { data: string }).data)).toBe("ISO-10303-21;");
    h.exportFile = async () => new Uint8Array(21 * 1024 * 1024);
    expect((await call("export_step", { pmi: false })).error).toMatch(/Export menu/);
  });
});

describe("buildPmiItem", () => {
  it("reads the shorthands people write", () => {
    expect(parseTolerance("±0.05").tolerance).toEqual({ type: "symmetric", value: 0.05 });
    expect(parseTolerance("+0.012/-0").tolerance).toEqual({ type: "deviation", upper: 0.012, lower: -0 });
    expect(parseTolerance("H7").tolerance).toEqual({ type: "fit", fit: "H7" });
    expect(parseTolerance({ plus: 0.1, minus: 0.2 }).tolerance).toEqual({ type: "deviation", upper: 0.1, lower: -0.2 });
    expect(parseTolerance("wide").error).toBeTruthy();
    const g = buildPmiItem({ type: "gdt", refs: "face:x", frames: [{ symbol: "perpendicularity", tolerance: "⌀0.05", datums: ["A(M)"] }] });
    expect(g.item?.frames?.[0]).toEqual({ symbol: "perpendicularity", tolerance: 0.05, diameter_zone: true, datums: [{ letter: "A", modifier: "mmc" }] });
    expect(buildPmiItem({ type: "datum", letter: "O", refs: "face:x" }).error).toContain("not I, O or Q");
    expect(buildPmiItem({ type: "note" }).error).toContain("text");
    expect(buildPmiItem({ type: "surface_finish", refs: "face:x", ra: 1.6 }).item).toEqual({ type: "surface_finish", refs: ["face:x"], ra: 1.6 });
  });
});
