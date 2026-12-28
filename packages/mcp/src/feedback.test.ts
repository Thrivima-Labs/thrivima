/**
 * Unit & integration tests for MCP auto-feedback:
 * - Before/after geometric delta & silent no-op edit warnings
 * - Structured kernel failure taxonomy (`kernel_feedback`)
 */
import type { BodyView } from "@graphicad/ai-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { classifyKernelFeedback, computeGeometryDelta, NO_OP_EDIT_WARNING } from "./feedback";
import { loadKernel } from "./kernel";
import { mockServer, type MockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer } from "./server";
import { buildTools } from "./tools";

function body(id: string, volume: number): BodyView {
  return { id, name: id, kind: "solid", faces: [], edges: [], volume };
}

describe("computeGeometryDelta", () => {
  it("reports body count and volume delta on normal solid creation", () => {
    const d = computeGeometryDelta("add_extrude", { operation: "new" }, [], [body("b1", 1200)]);
    expect(d).toEqual({ bodies_before: 0, bodies_after: 1, volume_delta_mm3: 1200, warnings: [] });
  });

  it("warns on no-op boolean/cut/fillet/chamfer/shell/hole/extrude-remove edits", () => {
    const before = [body("b1", 5000)];
    const after = [body("b1", 5000)];
    for (const [tool, args] of [
      ["add_boolean", { operation: "subtract" }],
      ["add_fillet", { radius: 2 }],
      ["add_chamfer", { distance: 1 }],
      ["add_shell", { thickness: 2 }],
      ["add_hole", { size: "M5" }],
      ["add_extrude", { operation: "remove", depth: 10 }],
      ["add_revolve", { operation: "remove" }],
      ["add_feature", { kind: "extrude", params: { operation: "remove" } }],
      ["add_feature", { kind: "boolean", params: { operation: "subtract" } }],
    ] as [string, Record<string, unknown>][]) {
      const d = computeGeometryDelta(tool, args, before, after);
      expect(d.volume_delta_mm3, tool).toBe(0);
      expect(d.bodies_before, tool).toBe(1);
      expect(d.bodies_after, tool).toBe(1);
      expect(d.warnings, tool).toEqual([NO_OP_EDIT_WARNING]);
    }
  });

  it("does not warn on sketches/variables or when volume actually changes", () => {
    const before = [body("b1", 5000)];
    expect(computeGeometryDelta("create_sketch", {}, before, before).warnings).toEqual([]);
    expect(computeGeometryDelta("set_variable", {}, before, before).warnings).toEqual([]);
    const cut = computeGeometryDelta("add_extrude", { operation: "remove" }, before, [body("b1", 4200)]);
    expect(cut).toEqual({ bodies_before: 1, bodies_after: 1, volume_delta_mm3: -800, warnings: [] });
  });
});

describe("classifyKernelFeedback", () => {
  it("returns null on clean success with no errors", () => {
    expect(classifyKernelFeedback("add_extrude", { ok: true, rebuild: { verified: true, errors: [] } })).toBeNull();
  });

  it("classifies all structured kernel failure categories", () => {
    expect(
      classifyKernelFeedback("add_extrude", { ok: false, error: "Extrude needs the geometry kernel: not_configured" })?.error_kind,
    ).toBe("no_kernel");
    expect(
      classifyKernelFeedback("add_fillet", { ok: false, error: "depht: is not a known argument; did you mean \"depth\"?" })?.error_kind,
    ).toBe("invalid_input");
    expect(
      classifyKernelFeedback("add_fillet", {
        ok: false,
        error: "The change was not kept because the rebuild failed: Fillet 1: the radius is too large.",
        failures: [{ name: "Fillet 1", message: "the radius is too large" }],
      })?.error_kind,
    ).toBe("radius_too_large");
    expect(
      classifyKernelFeedback("add_shell", {
        ok: false,
        error: "The change was not kept because the rebuild failed: Shell 1: shell thickness is too thick for this corner.",
        failures: [{ name: "Shell 1", message: "shell thickness is too thick for this corner" }],
      })?.error_kind,
    ).toBe("shell_too_thick");
    expect(
      classifyKernelFeedback("add_boolean", {
        ok: false,
        error: "The change was not kept because the rebuild failed: Boolean 1: BOPAlgo fuse failed on coplanar faces.",
        failures: [{ name: "Boolean 1", message: "BOPAlgo fuse failed on coplanar faces" }],
      })?.error_kind,
    ).toBe("boolean_failed");
    expect(
      classifyKernelFeedback("create_sketch", {
        ok: false,
        error: "Sketch 1 is over-constrained: remove a redundant constraint.",
      })?.error_kind,
    ).toBe("sketch_unsolved");
    expect(
      classifyKernelFeedback("add_fillet", {
        ok: false,
        error: "face:missing.end does not exist in this Component.",
      })?.error_kind,
    ).toBe("missing_reference");
    expect(
      classifyKernelFeedback("add_loft", {
        ok: false,
        error: "The change was not kept because the rebuild failed: Loft 1: Standard_Failure: BRepFill failed.",
        failures: [{ name: "Loft 1", message: "Standard_Failure: BRepFill failed" }],
      })?.error_kind,
    ).toBe("kernel_error");
  });

  it("also attaches kernel_feedback when ok is true but rebuild.errors is non-empty", () => {
    const fb = classifyKernelFeedback("edit_feature", {
      ok: true,
      rebuild: { verified: true, errors: [{ id: "f2", name: "Shell 1", message: "shell failed: wall too thick" }] },
    });
    expect(fb).not.toBeNull();
    expect(fb!.error_kind).toBe("shell_too_thick");
    expect(fb!.summary).toContain("Shell 1");
    expect(fb!.suggested_action.length).toBeGreaterThan(10);
  });
});

describe("MCP engineTools auto-feedback integration", () => {
  let mock: MockServer;
  let client: Client;
  let docId: string;
  let regionRef: string;
  let topFaceRef: string;

  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { type: string; text: string }[])[0].text;
    return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, unknown> & { ok: boolean; isError: boolean };
  }

  beforeAll(async () => {
    loadKernel();
    mock = mockServer();
    const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
    const server = createServer({ url: "http://gc.test", token: "gcp_test" }, buildTools(rest));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: "feedback-test", version: "1" });
    await client.connect(b);
    const doc = await call("create_document", { name: "FeedbackTest" });
    docId = (doc.document as { id: string }).id;
    const sk = await call("create_sketch", {
      document_id: docId,
      plane: "top",
      entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 20, height: 10, fixed: true }],
    });
    regionRef = (sk.regions as { ref: string }[])[0].ref;
  });

  it("attaches geometric delta on add_extrude and flags no-op extrude-remove", async () => {
    const ex = await call("add_extrude", { document_id: docId, profiles: [regionRef], depth: 10, name: "Block" });
    expect(ex.ok).toBe(true);
    expect(ex.delta).toEqual({
      bodies_before: 0,
      bodies_after: 1,
      volume_delta_mm3: 1000,
      warnings: [],
    });
    expect(ex.kernel_feedback).toBeUndefined();
    const exId = (ex.feature as { id: string }).id;
    topFaceRef = `face:${exId}.end`;

    // Mock server's extrude-remove doesn't change the solid volume -> triggers no-op warning!
    const cut = await call("add_extrude", { document_id: docId, profiles: [regionRef], operation: "remove", depth: 5 });
    expect(cut.ok).toBe(true);
    expect(cut.delta).toEqual({
      bodies_before: 1,
      bodies_after: 1,
      volume_delta_mm3: 0,
      warnings: [NO_OP_EDIT_WARNING],
    });
  });

  it("attaches kernel_feedback on kernel failure while preserving existing error fields", async () => {
    mock.failWhen = (f) => (f.kind === "fillet" ? "the radius is too large" : null);
    const r = await call("add_fillet", { document_id: docId, edges: [topFaceRef], radius: 50 });
    mock.failWhen = null;
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual([{ id: expect.any(String), name: "Fillet 1", message: "the radius is too large" }]);
    expect(r.kernel_feedback).toEqual({
      error_kind: "radius_too_large",
      summary: "Fillet 1: the radius is too large",
      suggested_action: expect.stringContaining("Reduce the fillet radius"),
    });
    expect(r.delta).toBeUndefined();
  });
});
