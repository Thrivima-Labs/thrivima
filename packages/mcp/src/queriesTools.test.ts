/**
 * End-to-end tests for the exact B-Rep query MCP tools (`raycast_part`,
 * `section_area`, `boundary_normals`, `exact_interference`) and the kernel
 * bug reproducer tool (`capture_kernel_repro`), including discovery through
 * `everydayTools` / `search_tools`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer, type MockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer, INSTRUCTIONS } from "./server";
import { EVERYDAY_INSTRUCTIONS, everydayTools, SEARCH_TOOL } from "./tiers";
import { buildTools, type McpTools } from "./tools";

let mock: MockServer;
let all: McpTools;
let client: Client;
let docId: string;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, unknown> & { ok: boolean; isError: boolean };
}

beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  all = buildTools(new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch }));
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, everydayTools(all), INSTRUCTIONS + EVERYDAY_INSTRUCTIONS);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "queries-test", version: "1" });
  await client.connect(b);
  docId = ((await call("create_document", { name: "ExactQueries" })).document as { id: string }).id;
  await call("set_variables", { document_id: docId, variables: { w: 40, d: 20, h: 15 } });
  const sk = await call("create_sketch", {
    document_id: docId,
    plane: "plane:top",
    name: "BaseSketch",
    entities: [{ type: "rectangle", id: "r1", center: [0, 0], width: "w", height: "d", fixed: true }],
  });
  expect(sk.ok).toBe(true);
  const ex = await call("add_extrude", {
    document_id: docId,
    name: "BasePad",
    profiles: [(sk.regions as { ref: string }[])[0].ref],
    depth: "h",
  });
  expect(ex.ok).toBe(true);
});

describe("exact B-Rep query MCP tools", () => {
  it("discover raycast_part, section_area, boundary_normals, exact_interference, and capture_kernel_repro via search_tools", async () => {
    const rRay = await call(SEARCH_TOOL, { query: "raycast line of sight probe" });
    expect(rRay.ok).toBe(true);
    expect(rRay.tools).toEqual(expect.arrayContaining([expect.stringContaining("raycast_part(")]));

    const rSec = await call(SEARCH_TOOL, { query: "section area cross section profile" });
    expect(rSec.ok).toBe(true);
    expect(rSec.tools).toEqual(expect.arrayContaining([expect.stringContaining("section_area(")]));

    const rNorm = await call(SEARCH_TOOL, { query: "boundary normal sharp edge crease" });
    expect(rNorm.ok).toBe(true);
    expect(rNorm.tools).toEqual(expect.arrayContaining([expect.stringContaining("boundary_normals(")]));

    const rInt = await call(SEARCH_TOOL, { query: "exact interference clash clearance gap" });
    expect(rInt.ok).toBe(true);
    expect(rInt.tools).toEqual(expect.arrayContaining([expect.stringContaining("exact_interference(")]));

    const rRepro = await call(SEARCH_TOOL, { query: "kernel bug repro failing feature" });
    expect(rRepro.ok).toBe(true);
    expect(rRepro.tools).toEqual(expect.arrayContaining([expect.stringContaining("capture_kernel_repro(")]));
  });

  it("run raycast_part, section_area, boundary_normals, and exact_interference end-to-end", async () => {
    const rc = await call("use_tool", {
      name: "raycast_part",
      arguments: { document_id: docId, rays: [{ origin: [0, 0, -5], direction: [0, 0, 1] }] },
    });
    expect(rc.ok).toBe(true);
    expect(rc.kind).toBe("raycast");
    expect((rc.rays as { hit_count: number; nearest: { face: string } }[])[0]).toMatchObject({
      hit_count: 1,
      nearest: { face: "face:F1.start" },
    });

    const sa = await call("use_tool", {
      name: "section_area",
      arguments: { document_id: docId, origin: [0, 0, 5], normal: [0, 0, 1], sweep: { end_origin: [0, 0, 15], steps: 3 } },
    });
    expect(sa).toMatchObject({ ok: true, kind: "section_area", steps: 3 });

    const bn = await call("use_tool", {
      name: "boundary_normals",
      arguments: { document_id: docId, points: [[0, 0, 15], [20, 0, 15]], tolerance_mm: 0.005 },
    });
    expect(bn.ok).toBe(true);
    expect((bn.points as { is_crease: boolean }[]).map((p) => p.is_crease)).toEqual([false, true]);

    const ei = await call("use_tool", {
      name: "exact_interference",
      arguments: { document_id: docId },
    });
    expect(ei).toMatchObject({ ok: true, kind: "exact_interference", summary: { separate: 1, min_clearance_gap_mm: 2.5 } });
  });
});

describe("capture_kernel_repro", () => {
  it("emits a clean bundle when no features are failing and supports focusing a feature", async () => {
    const clean = await call("capture_kernel_repro", { document_id: docId });
    expect(clean.ok).toBe(true);
    expect(clean.format).toBe("graphicad-kernel-repro/1");
    expect(clean.error_features).toEqual([]);
    expect((clean.feature_history as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect(clean.variables).toMatchObject({ w: "40 mm", d: "20 mm", h: "15 mm" });
    expect(String(clean.repro_summary)).toContain("no erroring features detected");
    expect(Array.isArray(clean.bodies)).toBe(true);

    const focused = await call("capture_kernel_repro", {
      document_id: docId,
      feature_id: "BasePad",
      include_bodies: false,
      notes: "Checking BasePad extrusion parameters",
    });
    expect(focused.ok).toBe(true);
    expect((focused.error_features as { name: string }[]).map((f) => f.name)).toEqual(["BasePad"]);
    expect(focused.bodies).toBeUndefined();
    expect(focused.notes).toBe("Checking BasePad extrusion parameters");
    expect(String(focused.repro_summary)).toContain("1 focused feature(s)");

    const missing = await call("capture_kernel_repro", { document_id: docId, feature_id: "DoesNotExist" });
    expect(missing.ok).toBe(false);
    expect(String(missing.error)).toContain("DoesNotExist");
  });

  it("captures erroring features, truncated history up through failure, variables, and repro_summary", async () => {
    // Inject a failing fillet directly into the mock document state and configure mock.failWhen so regen reports status: "error".
    const doc = mock.docs.get(docId)!;
    const br = doc.branches.get("main")!;
    const tabId = Object.keys(br.doc.tabs)[0];
    const ps = br.doc.tabs[tabId].kind;
    if (ps.type !== "part_studio") throw new Error("expected part_studio");
    ps.features["f_bad_fillet"] = {
      id: "f_bad_fillet",
      name: "BrokenFillet",
      kind: "fillet",
      order: "z",
      suppressed: false,
      params: {
        edges: { t: "refs", v: ["edge:nonexistent|missing"] },
        radius: { t: "expr", v: "50 mm" },
      },
    };
    mock.failWhen = (f) => (f.id === "f_bad_fillet" ? "OCCT fillet failed: radius 50 exceeds adjacent face width" : null);

    try {
      const repro = await call("capture_kernel_repro", {
        document_id: docId,
        notes: "Reproduces OCCT fillet failure on oversized radius",
      });
      expect(repro.ok).toBe(true);
      const errs = repro.error_features as { id: string; name: string; kind: string; status: string; message?: string; params: Record<string, unknown> }[];
      expect(errs).toHaveLength(1);
      expect(errs[0]).toMatchObject({
        id: "f_bad_fillet",
        name: "BrokenFillet",
        kind: "fillet",
        status: "error",
        params: {
          edges: { t: "refs", v: ["edge:nonexistent|missing"] },
          radius: { t: "expr", v: "50 mm" },
        },
      });
      expect(errs[0].message).toContain("OCCT fillet failed");
      const hist = repro.feature_history as { id: string }[];
      expect(hist.at(-1)?.id).toBe("f_bad_fillet");
      expect(String(repro.repro_summary)).toContain("1 erroring feature(s)");
      expect(String(repro.repro_summary)).toContain("BrokenFillet");
      expect(repro.variables).toMatchObject({ w: "40 mm", d: "20 mm", h: "15 mm" });
    } finally {
      mock.failWhen = null;
      delete ps.features["f_bad_fillet"];
    }
  });
});
