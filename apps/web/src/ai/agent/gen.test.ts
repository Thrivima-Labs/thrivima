/**
 * "Make this bracket 40 % lighter and still safe at 50 N, printable in PETG":
 * a scripted model drives the generative-design tools through the real agent
 * loop, toolset and transaction against a fake gc-server (fetch). The study
 * is still running on the first call (progress is reported, nothing hangs),
 * the ranked list carries the numbers, apply lands in the request's single
 * undo step, and the export re-reads the STL and checks it.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runAgent } from "./loop";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { scriptedModel, type ScriptTurn } from "./scripted";
import { textOf, type ChatModel } from "./llm";

/** The scripted model, plus every tool result the loop fed back to it. */
function recording(turns: ScriptTurn[]): { model: ChatModel; results: () => Record<string, unknown>[] } {
  const inner = scriptedModel(turns);
  let last: Record<string, unknown>[] = [];
  const model: ChatModel = (req) => {
    last = req.messages.filter((m) => m.role === "tool").map((m) => {
      try {
        return JSON.parse(textOf(m.content)) as Record<string, unknown>;
      } catch {
        return { raw: textOf(m.content) };
      }
    });
    return inner(req);
  };
  return { model, results: () => last };
}

const saved: { name: string; size: number }[] = [];
vi.mock("../../tabs/exports", async (orig) => ({ ...(await orig<typeof import("../../tabs/exports")>()), download: (b: Blob, name: string) => void saved.push({ name, size: b.size }) }));

beforeAll(loadWasm);

/** A closed tetrahedron (10 mm legs) as a binary STL: 1000/6 mm³. */
function tetraStl(): Uint8Array {
  const p = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
  const tris = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
  const buf = new ArrayBuffer(84 + 50 * tris.length);
  const dv = new DataView(buf);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((v, k) => p[v].forEach((c, a) => dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, c, true))));
  return new Uint8Array(buf);
}

const VOL = 1000 / 6;
const candidate = (id: string, rank: number, mass: number, sf: number, flags: string[] = []) => ({
  id, rank, algorithm: id === "c1" ? "Parametric ribs (GA + Nelder-Mead)" : "Topology (SIMP), filter 1.5 elements", mass_g: mass, volume_mm3: id === "c1" ? VOL : 1000,
  target_mass_g: 93.2, mass_error_pct: null, safety_factor: sf, target_safety_factor: 2, safe: sf >= 2, flags, printable: flags.length === 0, rejected: false,
  watertight: true, triangles: 4, tier: sf < 2 ? 2 : flags.length ? 1 : 0, orientation: "+Z up (as modelled)", thinnest_member_mm: 2.5, overhang_pct: 3.9, solves: 30, iterations: 13,
});

function fakeServer() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let polls = 0;
  const study = (status: string, extra: Record<string, unknown> = {}) => ({
    study_id: "gs1", status, phase: status === "done" ? "done" : "Genetic search", progress: status === "done" ? 1 : 0.4, solves_used: status === "done" ? 495 : 139,
    planned_solves: 727, max_solves: 1500, elapsed_ms: 45000, material: "PETG", density_g_cm3: 1.27, source_mass_g: 155.39, target_mass_g: 93.23, target_safety_factor: 2,
    voxels: { elements: 12544, design_elements: 7662, keep_elements: 418, element_mm: 2.5 }, ...extra,
  });
  const done = () => study("done", { eval_calls: 495, wall_ms: 67600, candidates: [candidate("c1", 1, (VOL * 1.27) / 1000, 11.26), candidate("c2", 2, 18.4, 16.3, ["overhang: 491 mm² (6.8 % of the surface) steeper than 45° from vertical printed +X up, limit 5 %"]), candidate("c3", 3, 9.1, 1.4)] });
  const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url), "http://x");
    const path = u.pathname.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "POST" && path.endsWith("/gen/studies")) return json(study("planned"));
    if (method === "POST" && path.endsWith("/run")) return json(study("running"));
    if (method === "GET" && path === "/documents/d1/gen-studies/gs1") return json(++polls >= 1 ? done() : study("running"));
    if (method === "POST" && path.endsWith("/apply")) {
      return json({
        ok: true, staged: true, tab_id: "psgen1", tab_name: "Generated c1 (Parametric ribs)", feature_id: "fgen1", blob: "abc", candidate: candidate("c1", 1, (VOL * 1.27) / 1000, 11.26),
        op: { op: "batch", ops: [
          { op: "create_tab", tab: { id: "psgen1", name: "Generated c1 (Parametric ribs)", order: "z0", kind: { type: "part_studio", variables: {}, features: {} } } },
          { op: "add_feature", tab: "psgen1", feature: { id: "fgen1", name: "Generated mesh (c1)", order: "a0", kind: "mesh", params: { blob: { t: "text", v: "abc" } }, suppressed: false } },
        ] },
      });
    }
    if (method === "GET" && path.endsWith("/stl")) return new Response(tetraStl() as unknown as BodyInit, { status: 200, headers: { "content-type": "model/stl" } });
    if (method === "GET" && path.endsWith("/explain")) return json({ explanation: "c1 won: lightest safe candidate.", candidate: candidate("c1", 1, 0.21, 11.26), trace: { algorithm: "nelder-mead", iterations: 13, objective: [31.5, 31.27] } });
    return new Response(JSON.stringify({ error: { message: `no route ${method} ${path}` } }), { status: 404 });
  });
  return { fetchFn, calls };
}

describe("generative design through the agent loop", () => {
  it("40 % lighter, safe at 50 N, PETG: study → candidates → apply (one undo step) → export", async () => {
    const studio = fakeStudio();
    studio.host.genServer = () => ({ docId: "d1", branch: "main" });
    const server = fakeServer();
    vi.stubGlobal("fetch", server.fetchFn);
    try {
      const rec = recording([
          { calls: [{ name: "create_gen_study", args: { fixtures: ["face:hole1", "face:hole2"], loads: [{ faces: ["face:loadhole"], force_n: [0, 0, -50] }], keep: [{ faces: ["face:hole1", "face:hole2", "face:loadhole"], wall_mm: 3 }], material: "PETG", target_safety_factor: 2, mass_reduction_pct: 40 } }] },
          { calls: [{ name: "run_gen_study", args: { study_id: "${0.study_id}", wait_s: 1 } }] },
          { calls: [{ name: "list_gen_candidates", args: { study_id: "${0.study_id}", wait_s: 1 } }] },
          { calls: [{ name: "explain_gen_candidate", args: { study_id: "${0.study_id}", candidate: "${2.candidates.0.id}" } }] },
          { calls: [{ name: "apply_gen_candidate", args: { study_id: "${0.study_id}", candidate: "${2.candidates.0.id}" } }] },
          { calls: [{ name: "export_gen_candidate", args: { study_id: "${0.study_id}", candidate: "c1" } }] },
          { say: "Applied **c1**: 0.21 g at safety factor 11.26 (target 2), every print check passed; the STL is in your downloads." },
      ]);
      const out = await runAgent({ host: studio.host, history: [], prompt: "make this bracket 40 % lighter and still safe at 50 N, printable in PETG", model: rec.model });
      expect(out.steps.map((s) => `${s.tool}:${s.status}`)).toEqual([
        "create_gen_study:ok", "run_gen_study:ok", "list_gen_candidates:ok", "explain_gen_candidate:ok", "apply_gen_candidate:ok", "export_gen_candidate:ok",
      ]);
      const results = rec.results();
      expect(results).toHaveLength(6);
      // Planned with its numbers; the first wait answers with progress, not a hang.
      expect(results[0]).toMatchObject({ study_id: "gs1", status: "planned", planned_solves: 727, elements: 12544, target_mass_g: 93.23 });
      expect(results[1]).toMatchObject({ status: "running", progress_pct: 40, solves_used: 139 });
      expect(String(results[1].next)).toContain("list_gen_candidates");
      // Ranked list with numbers; the recommendation quotes the safety factor.
      const list = results[2].candidates as { id: string; safe: boolean; safety_factor: number }[];
      expect(list.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
      expect(String(results[2].recommendation)).toMatch(/c1 .*safety factor 11\.26 \(target 2\)/);
      // The request body the server saw.
      const created = server.calls.find((c) => c.path.endsWith("/gen/studies"))!;
      expect(created.body).toMatchObject({ material: "PETG", mass_reduction_pct: 40, target_safety_factor: 2, loads: [{ force_n: [0, 0, -50] }] });
      expect((created.body as { tab: string }).tab).toBe(studio.host.snapshot().tabId);
      // Apply was staged by the server, applied in the transaction: one history entry, one undo.
      expect(server.calls.find((c) => c.path.endsWith("/apply"))!.body).toMatchObject({ stage: true });
      const hist = studio.session.history();
      expect(hist).toHaveLength(1);
      expect(hist[0].op?.op).toBe("batch");
      const doc = studio.session.doc();
      const tab = doc.tabs.psgen1;
      expect(tab?.kind.type).toBe("part_studio");
      expect(tab?.kind.type === "part_studio" && Object.values(tab.kind.features).map((f) => f.kind)).toEqual(["mesh"]);
      studio.session.undo();
      expect(studio.session.doc().tabs.psgen1).toBeUndefined();
      // Export: downloaded, re-read, watertight, and the file weighs what the candidate said.
      expect(saved).toEqual([{ name: "gs1-c1.stl", size: 284 }]);
      expect(results[5]).toMatchObject({ downloaded: "gs1-c1.stl", triangles: 4, watertight: true, bad_edges: 0, mass_match_pct: 0 });
      expect(out.reply).toContain("safety factor 11.26");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses a design space over the element cap with the count", async () => {
    const studio = fakeStudio();
    studio.host.genServer = () => ({ docId: "d1", branch: "main" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "invalid study: design space has 1568000 elements, over the cap of 40000" } }), { status: 400 })));
    try {
      const rec = recording([{ calls: [{ name: "run_gen_study", args: { fixtures: ["face:a"], loads: [{ faces: ["face:b"], force_n: [0, 0, -50] }], element_mm: 0.5 } }] }, { say: "Too fine." }]);
      const out = await runAgent({ host: studio.host, history: [], prompt: "go", model: rec.model });
      expect(out.steps[0].status).toBe("error");
      const r = rec.results()[0] as { ok: boolean; error: string };
      expect(r.ok).toBe(false);
      expect(r.error).toContain("1568000 elements");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
