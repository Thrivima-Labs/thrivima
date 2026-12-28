import { describe, expect, it } from "vitest";
import type { Document } from "../types";
import {
  CUSTOM_TOOLS_COLLECTION,
  STARTER_CUSTOM_TOOLS,
  buildAiAuthorPrompt,
  documentCustomTools,
  getCustomTool,
  listCustomTools,
  resolveCustomToolPlan,
  validateCustomToolDef,
  type CustomToolDef,
} from "./index";

describe("customTools engine", () => {
  it("validates all 4 built-in starter custom tools cleanly", () => {
    expect(STARTER_CUSTOM_TOOLS).toHaveLength(4);
    for (const tool of STARTER_CUSTOM_TOOLS) {
      const check = validateCustomToolDef(tool);
      expect(check.ok, `${tool.id}: ${check.issues.map((i) => i.message).join("; ")}`).toBe(true);
    }
  });

  it("auto-binds a selected face from viewport selectionContext for hex_face_pattern", () => {
    const tool = getCustomTool("hex_face_pattern")!;
    const plan = resolveCustomToolPlan(tool, { cell_size_mm: 6 }, { faces: ["face:box.top"] });

    expect(plan.ok).toBe(true);
    expect(plan.errors).toEqual([]);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].tool).toBe("add_vent_grill");
    expect(plan.steps[0].args).toMatchObject({
      face: ["face:box.top"],
      pattern: "hex",
      width: "40 mm",
      height: "25 mm",
      opening_size: "6 mm",
      bar_width: "1.6 mm",
      depth: "4 mm",
    });
  });

  it("evaluates safe {{expr: ...}} formulas in face_screw_boss_grid", () => {
    const tool = getCustomTool("face_screw_boss_grid")!;
    const plan = resolveCustomToolPlan(
      tool,
      { outer_d: 10, hole_d: 4, height: 12, gussets: 6 },
      { faces: ["face:housing.floor"] },
    );

    expect(plan.ok).toBe(true);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].tool).toBe("add_screw_boss");
    expect(plan.steps[0].args).toMatchObject({
      face: ["face:housing.floor"],
      outer_diameter: "10 mm",
      hole_diameter: "4 mm",
      height: "12 mm",
      gussets: 6,
      gusset_thickness: "1.8 mm",
      gusset_length: "6.5 mm",
    });
  });

  it("auto-binds multiple edges from selectionContext and preserves array typing", () => {
    const tool = getCustomTool("edge_chamfer_finish")!;
    const plan = resolveCustomToolPlan(
      tool,
      { distance_mm: 2.25 },
      { edges: ["edge:b1.1", "edge:b1.2", "edge:b1.3"] },
    );

    expect(plan.ok).toBe(true);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].tool).toBe("add_chamfer");
    expect(plan.steps[0].args).toEqual({
      name: "Edge Chamfer Finish",
      edges: ["edge:b1.1", "edge:b1.2", "edge:b1.3"],
      distance: "2.25 mm",
    });
  });

  it("supports raw, inline, and computed {{expr: ...}} placeholders across nested objects", () => {
    const def: CustomToolDef = {
      id: "rib_grid_tool",
      name: "Rib Grid Tool",
      description: "Computes pitch and rib dimensions from cell size and wall.",
      icon: "grid",
      category: "face_tools",
      mode: "pipeline",
      inputs: [
        { key: "face", label: "Face", kind: "selection_face", required: true },
        { key: "cell_size", label: "Cell", kind: "length", default: 6, unit: "mm" },
        { key: "wall", label: "Wall", kind: "length", default: 1.5, unit: "mm" },
        { key: "count", label: "Count", kind: "integer", default: 3 },
      ],
      steps: [
        {
          tool: "add_lightening_window",
          label: "Grid {{count}}x{{count}} on {{face}}",
          args: {
            face: ["{{face}}"],
            pitch_raw: "{{expr: cell_size + wall * 2}}",
            pitch_text: "{{expr: cell_size + wall * 2}} mm",
            rows: "{{count}}",
            nested: {
              total: "{{expr: (cell_size + wall) * count}} mm",
            },
          },
        },
      ],
    };

    const plan = resolveCustomToolPlan(def, { cell_size: 5, wall: 2, count: 4 }, { faces: ["face:plate.top"] });
    expect(plan.ok).toBe(true);
    expect(plan.steps[0].label).toBe("Grid 4x4 on face:plate.top");
    expect(plan.steps[0].args).toEqual({
      face: ["face:plate.top"],
      pitch_raw: 9,
      pitch_text: "9 mm",
      rows: 4,
      nested: { total: "28 mm" },
    });
  });

  it("evaluates conditional step `when` expressions and warns if all steps are skipped", () => {
    const def: CustomToolDef = {
      id: "conditional_finish",
      name: "Conditional Finish",
      description: "Optionally adds chamfer and fillet based on booleans and size.",
      icon: "sliders",
      category: "edge_tools",
      mode: "pipeline",
      inputs: [
        { key: "edges", label: "Edges", kind: "selection_edge", required: true, multi: true },
        { key: "add_bevel", label: "Add Bevel", kind: "boolean", default: true },
        { key: "size", label: "Size", kind: "length", default: 2, unit: "mm" },
      ],
      steps: [
        {
          tool: "add_chamfer",
          when: "add_bevel && size >= 1",
          args: { edges: "{{edges}}", distance: "{{size}} mm" },
        },
        {
          tool: "add_fillet",
          when: "!add_bevel && size >= 1",
          args: { edges: "{{edges}}", radius: "{{size}} mm" },
        },
      ],
    };

    const bevelPlan = resolveCustomToolPlan(def, { add_bevel: true, size: 2 }, { edges: ["edge:1"] });
    expect(bevelPlan.ok).toBe(true);
    expect(bevelPlan.steps.map((s) => s.tool)).toEqual(["add_chamfer"]);

    const filletPlan = resolveCustomToolPlan(def, { add_bevel: false, size: 2 }, { edges: ["edge:1"] });
    expect(filletPlan.ok).toBe(true);
    expect(filletPlan.steps.map((s) => s.tool)).toEqual(["add_fillet"]);

    const skippedPlan = resolveCustomToolPlan(def, { add_bevel: false, size: 0.5 }, { edges: ["edge:1"] });
    expect(skippedPlan.ok).toBe(true);
    expect(skippedPlan.steps).toHaveLength(0);
    expect(skippedPlan.warnings.length).toBeGreaterThan(0);
  });

  it("compiles graphiscript tools into add_script with mapped parameter values and optional target_face", () => {
    const gear = getCustomTool("parametric_gear_script")!;
    const plan = resolveCustomToolPlan(
      gear,
      { teeth: 24, module_mm: 1.5, thickness_mm: 8, bore_mm: 6 },
      { faces: ["face:shaft.end"] },
    );

    expect(plan.ok).toBe(true);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].tool).toBe("add_script");
    expect(plan.steps[0].args.operation).toBe("new");
    expect(plan.steps[0].args.target_face).toBe("face:shaft.end");
    expect(plan.steps[0].args.values).toMatchObject({
      teeth: 24,
      module_mm: "1.5 mm",
      thickness_mm: "8 mm",
      bore_mm: "6 mm",
      face: "face:shaft.end",
    });
    expect(String(plan.steps[0].args.source)).toContain("function feature(p)");
  });

  it("resolves ai_prompt mode templates including {{selection}} and {{expr: ...}}", () => {
    const aiTool: CustomToolDef = {
      id: "ai_radial_slots",
      name: "AI Radial Slots",
      description: "Ask AI to sketch and cut radial cooling slots on the selected face.",
      icon: "sparkles",
      category: "face_tools",
      mode: "ai_prompt",
      inputs: [
        { key: "face", label: "Target Face", kind: "selection_face", required: true },
        { key: "slot_count", label: "Slots", kind: "integer", default: 8, min: 3, max: 36 },
        { key: "slot_width", label: "Slot Width", kind: "length", default: 3, unit: "mm" },
      ],
      prompt_template:
        "Cut {{slot_count}} radial slots of width {{slot_width}} mm (angular pitch {{expr: 360 / slot_count}} deg) on {{selection}}.",
    };

    const plan = resolveCustomToolPlan(aiTool, { slot_count: 12, slot_width: 2.5 }, { faces: ["face:lid.top"] });
    expect(plan.ok).toBe(true);
    expect(plan.steps).toHaveLength(0);
    expect(plan.aiPrompt).toBeDefined();
    expect(plan.aiPrompt).toContain("Cut 12 radial slots of width 2.5 mm (angular pitch 30 deg)");
    expect(plan.aiPrompt).toContain("face:lid.top");
  });

  it("rejects unsafe expressions, unknown placeholders, and malformed GraphiScript definitions", () => {
    const unsafeExprDef: CustomToolDef = {
      id: "unsafe_expr",
      name: "Unsafe",
      description: "Attempts forbidden JS identifiers",
      icon: "wrench",
      category: "custom",
      mode: "pipeline",
      inputs: [{ key: "x", label: "X", kind: "number", default: 1 }],
      steps: [
        {
          tool: "add_chamfer",
          when: "globalThis.process",
          args: { distance: "{{expr: eval(1)}} mm" },
        },
      ],
    };
    const res1 = validateCustomToolDef(unsafeExprDef);
    expect(res1.ok).toBe(false);
    expect(res1.issues.some((i) => i.path.includes("when"))).toBe(true);
    expect(res1.issues.some((i) => i.path.includes("distance"))).toBe(true);

    const badScriptDef: CustomToolDef = {
      id: "bad_script",
      name: "Broken Script",
      description: "Missing feature function",
      icon: "code",
      category: "scripts",
      mode: "graphiscript",
      inputs: [],
      script: "const x = 42;",
    };
    const res2 = validateCustomToolDef(badScriptDef);
    expect(res2.ok).toBe(false);
    expect(res2.issues.some((i) => i.path === "script")).toBe(true);

    const unknownRefDef: CustomToolDef = {
      id: "bad_ref",
      name: "Bad Ref",
      description: "References missing input key",
      icon: "wrench",
      category: "custom",
      mode: "pipeline",
      inputs: [{ key: "depth", label: "Depth", kind: "length", default: 5 }],
      steps: [{ tool: "add_extrude", args: { depth: "{{missing_key}} mm" } }],
    };
    const res3 = validateCustomToolDef(unknownRefDef);
    expect(res3.ok).toBe(false);
    expect(res3.issues.some((i) => i.message.includes("missing_key"))).toBe(true);
  });

  it("reports clear errors when required selections are missing or bounds are violated", () => {
    const tool = getCustomTool("hex_face_pattern")!;
    const missingFace = resolveCustomToolPlan(tool, { width_mm: 500 });
    expect(missingFace.ok).toBe(false);
    expect(missingFace.errors.some((e) => e.toLowerCase().includes("missing required selection"))).toBe(true);
    expect(missingFace.errors.some((e) => e.includes("exceeds maximum"))).toBe(true);
  });

  it("extracts document custom tools and filters listCustomTools by category and selectionKind", () => {
    const docTool: CustomToolDef = {
      id: "doc_rib_stiffener",
      name: "Doc Rib Stiffener",
      description: "Saved inside document collections.",
      icon: "layers",
      category: "structural",
      mode: "pipeline",
      pinned: true,
      created_by: "user",
      inputs: [{ key: "body", label: "Body", kind: "selection_body", required: true }],
      steps: [{ tool: "add_shell", args: { body: ["{{body}}"], thickness: "2 mm" } }],
    };

    const doc: Document = {
      id: "d1",
      name: "Test Doc",
      tabs: {
        ps1: {
          id: "ps1",
          name: "Part Studio 1",
          order: "V",
          kind: {
            type: "part_studio",
            variables: {},
            features: {},
            collections: {
              [CUSTOM_TOOLS_COLLECTION]: {
                [docTool.id]: docTool,
              },
            },
          },
        },
      },
    };

    expect(documentCustomTools(doc)).toHaveLength(1);
    expect(listCustomTools({ doc })).toHaveLength(5);
    expect(listCustomTools({ doc, selectionKind: "face" }).map((t) => t.id)).toEqual([
      "hex_face_pattern",
      "face_screw_boss_grid",
      "parametric_gear_script",
    ]);
    expect(listCustomTools({ doc, selectionKind: "body" }).map((t) => t.id)).toEqual(["doc_rib_stiffener"]);
    expect(listCustomTools({ doc, category: "edge_tools" }).map((t) => t.id)).toEqual(["edge_chamfer_finish"]);
  });

  it("builds a crisp AI author prompt with selection context", () => {
    const prompt = buildAiAuthorPrompt("Cut a radial cooling slot array on a flat face", {
      faces: ["face:enclosure.top"],
    });
    expect(prompt).toContain("create_custom_tool");
    expect(prompt).toContain("Cut a radial cooling slot array on a flat face");
    expect(prompt).toContain("face:enclosure.top");
    expect(prompt).toContain("{{expr: ...}}");
  });
});
