import { describe, expect, it } from "vitest";
import { classifyKernelFeedback, computeGeometryDelta, NO_OP_EDIT_WARNING, type BodyView } from "@graphicad/ai-core";
import { ASSISTANT_CORE } from "./tiers";
import { ENGINE_RULES } from "./prompt";

const body = (id: string, volume?: number): BodyView => ({
  id,
  name: id,
  kind: "solid",
  faces: [],
  edges: [],
  ...(volume !== undefined ? { volume } : {}),
});

describe("web assistant deterministic B-Rep feedback & core tool wiring", () => {
  it("computes geometry deltas and warns on silent no-op cuts", () => {
    const before = [body("b1", 48000)];
    const cutMiss = computeGeometryDelta("add_extrude", { operation: "remove" }, before, [body("b1", 48000)]);
    expect(cutMiss).toEqual({
      bodies_before: 1,
      bodies_after: 1,
      volume_delta_mm3: 0,
      warnings: [NO_OP_EDIT_WARNING],
    });
    const cutHit = computeGeometryDelta("add_extrude", { operation: "remove" }, before, [body("b1", 40000)]);
    expect(cutHit.volume_delta_mm3).toBe(-8000);
    expect(cutHit.warnings).toEqual([]);
  });

  it("does not emit false-positive no-op warnings when a mock host omits body volumes", () => {
    const delta = computeGeometryDelta("add_fillet", { radius: 2 }, [body("b1")], [body("b1")]);
    expect(delta.warnings).toEqual([]);
  });

  it("classifies kernel failures into structured recovery hints", () => {
    const fb = classifyKernelFeedback("add_fillet", { ok: false, error: "Fillet failed: radius too large for edge" });
    expect(fb?.error_kind).toBe("radius_too_large");
    expect(fb?.suggested_action).toMatch(/Reduce the fillet radius/);
  });

  it("exposes verify_geometry and set_variables in ASSISTANT_CORE and verification rules in ENGINE_RULES", () => {
    expect(ASSISTANT_CORE.has("verify_geometry")).toBe(true);
    expect(ASSISTANT_CORE.has("set_variables")).toBe(true);
    expect(ENGINE_RULES).toContain("## Precision & verification");
    expect(ENGINE_RULES).toContain("exact_interference");
  });
});
