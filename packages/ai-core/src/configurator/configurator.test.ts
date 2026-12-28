import { describe, expect, it } from "vitest";
import type { Document } from "../types";
import {
  BUILTIN_CONFIGURATORS,
  CONFIGURATORS_COLLECTION,
  DESIGN_RULES_COLLECTION,
  buildAssemblyManualCards,
  buildConfiguratorPlan,
  documentDesignRules,
  evalRuleExpr,
  evaluateDesignRules,
  getConfigurator,
  listConfigurators,
  validateConfiguratorParams,
  validateRuleExpr,
  type DesignRule,
  type StoredConfigurator,
} from "./index";

describe("icLogic safe expression parser & design rule engine", () => {
  it("evaluates arithmetic, comparisons, boolean logic, ternary, and math helpers", () => {
    const vars = { width: 160, height: 80, thickness: 2.5, flag: 1 };
    expect(evalRuleExpr("width + height * 2", vars)).toBe(320);
    expect(evalRuleExpr("(width + height) / 4", vars)).toBe(60);
    expect(evalRuleExpr("width > 150 && thickness >= 2.5", vars)).toBe(1);
    expect(evalRuleExpr("!(height > 100) || false", vars)).toBe(1);
    expect(evalRuleExpr("width == 160 ? max(thickness, 3) : min(thickness, 2)", vars)).toBe(3);
    expect(evalRuleExpr("clamp(width, 50, 120)", vars)).toBe(120);
    expect(evalRuleExpr("abs(-12.4) + round(2.6) + floor(3.9) + ceil(1.1) + sqrt(16)", vars)).toBeCloseTo(24.4, 9);
    expect(evalRuleExpr("17 % 5", vars)).toBe(2);
  });

  it("rejects unsafe syntax, member access, assignments, and disallowed identifiers", () => {
    const unsafe = [
      "window.alert(1)",
      "process.exit(0)",
      "eval('1+1')",
      "Function('return 1')()",
      "width = 200",
      "width; height",
      "arr[0]",
      "constructor",
      "__proto__",
      "unknownFn(1)",
      "\"hello\"",
      "`template`",
    ];
    for (const expr of unsafe) {
      const check = validateRuleExpr(expr);
      expect(check.ok, `expected "${expr}" to be rejected`).toBe(false);
    }
  });

  it("throws on division by zero and unknown variables", () => {
    expect(() => evalRuleExpr("10 / 0", {})).toThrow(/division by zero/i);
    expect(() => evalRuleExpr("sqrt(-4)", {})).toThrow(/non-negative/i);
    expect(() => evalRuleExpr("missing_var + 1", { a: 1 })).toThrow(/unknown variable/i);
  });

  it("propagates chained icLogic rules iteratively and respects cycle cap", () => {
    const rules: DesignRule[] = [
      {
        id: "r1",
        name: "Widen rib on wide spans",
        when: "width > 150",
        actions: [
          { type: "set_variable", target: "rib_count", expr: "ceil(width / 50)" },
          { type: "warn", message: "Span {width} mm requires {rib_count} ribs." },
        ],
      },
      {
        id: "r2",
        name: "Scale wall thickness from rib count",
        when: "rib_count >= 4",
        actions: [{ type: "clamp", target: "wall_mm", min: 3.0 }],
      },
    ];

    const res = evaluateDesignRules(rules, { width: 180, rib_count: 1, wall_mm: 2.0 });
    expect(res.triggered).toEqual(["r1", "r2"]);
    expect(res.updates.rib_count).toBe(4);
    expect(res.updates.wall_mm).toBe(3.0);
    expect(res.warnings).toContain("Span 180 mm requires 4 ribs.");
    expect(res.cycleCapped).toBe(false);

    // Cyclic rules must terminate cleanly at the cycle cap
    const cyclic: DesignRule[] = [
      { id: "c1", name: "bump", when: "x >= 0", actions: [{ type: "set_variable", target: "x", expr: "x + 1" }] },
    ];
    const capped = evaluateDesignRules(cyclic, { x: 0 }, { maxIterations: 5 });
    expect(capped.cycleCapped).toBe(true);
    expect(capped.iterations).toBe(5);
    expect(capped.warnings.some((w) => /iteration cap/i.test(w))).toBe(true);
  });
});

describe("built-in parametric configurators", () => {
  it("registers all 5 built-in configurators", () => {
    expect(BUILTIN_CONFIGURATORS.map((c) => c.id)).toEqual([
      "gridfinity_bin",
      "gridfinity_baseplate",
      "project_enclosure",
      "cabinet_carcass",
      "steel_connection",
    ]);
    expect(listConfigurators()).toHaveLength(5);
    expect(listConfigurators({ category: "storage" })).toHaveLength(2);
  });

  it("generates a parametric gridfinity_bin plan with magnet holes, stacking lip, and label tab", () => {
    const spec = getConfigurator("gridfinity_bin")!;
    const built = buildConfiguratorPlan(spec, {
      units_x: 2,
      units_y: 2,
      units_z: 4,
      wall_mm: 0.9,
      base_magnet_holes: true,
      stacking_lip: true,
      label_tab: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.steps[0].tool).toBe("set_variables");
    expect(built.plan.steps.some((s) => s.tool === "add_shell")).toBe(true);
    expect(built.plan.steps.some((s) => s.tool === "add_hole")).toBe(true);
    expect(built.plan.metadata?.magnet_holes).toBe(16);
    expect(built.plan.appliedRules).toContain("gf_bin_min_wall");
    expect(built.plan.warnings.some((w) => w.includes("0.9 mm"))).toBe(true);
  });

  it("generates a gridfinity_baseplate plan and clamps thin baseplate when magnets enabled", () => {
    const spec = getConfigurator("gridfinity_baseplate")!;
    const built = buildConfiguratorPlan(spec, {
      units_x: 3,
      units_y: 2,
      thickness_mm: 4.0,
      magnet_holes: true,
      screw_holes: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.values.thickness_mm).toBe(5.0);
    expect(built.plan.variables.bp_thickness).toBe("5 mm");
    expect(built.plan.appliedRules).toContain("gf_base_magnet_thickness");
    expect(built.plan.steps.filter((s) => s.tool === "add_hole")).toHaveLength(2);
  });

  it("generates a project_enclosure plan and clamps oversized corner radius via design rule", () => {
    const spec = getConfigurator("project_enclosure")!;
    const built = buildConfiguratorPlan(spec, {
      width_mm: 200,
      depth_mm: 48,
      height_mm: 40,
      wall_mm: 2.0,
      corner_radius_mm: 24,
      mounting_bosses: true,
      vent_slots: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.values.corner_radius_mm).toBe(16);
    expect(built.plan.appliedRules).toContain("enc_corner_radius_clamp");
    expect(built.plan.appliedRules).toContain("enc_large_wall_warning");
    expect(built.plan.steps.some((s) => s.tool === "add_shell")).toBe(true);
  });

  it("generates a cabinet_carcass plan with automatic cut list and sag warning", () => {
    const spec = getConfigurator("cabinet_carcass")!;
    const built = buildConfiguratorPlan(spec, {
      width_mm: 1000,
      height_mm: 900,
      depth_mm: 350,
      board_thickness_mm: 15,
      shelf_count: 3,
      back_panel_thickness_mm: 6,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.summary).toMatch(/Cut list:/);
    expect(Array.isArray(built.plan.metadata?.cut_list)).toBe(true);
    expect((built.plan.metadata?.cut_list as unknown[]).length).toBe(4);
    expect(built.plan.appliedRules).toContain("cab_shelf_sag_warning");
  });

  it("generates a steel_connection plan with bolt grid, stiffener gussets, and edge checks", () => {
    const spec = getConfigurator("steel_connection")!;
    const built = buildConfiguratorPlan(spec, {
      plate_width_mm: 320,
      plate_height_mm: 320,
      plate_thickness_mm: 8,
      bolt_diameter_mm: 20,
      bolt_rows: 3,
      bolt_cols: 3,
      edge_distance_mm: 25,
      stiffener_gussets: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.appliedRules).toContain("steel_min_edge_distance");
    expect(built.plan.appliedRules).toContain("steel_plate_thin_check");
    expect((built.plan.metadata?.bolts as { count: number }).count).toBe(9);
    expect(built.plan.steps.some((s) => s.args.name === "Stiffener Gussets")).toBe(true);
  });

  it("validates parameter types, bounds, integers, and unknown keys", () => {
    const spec = getConfigurator("gridfinity_bin")!;
    const bad = validateConfiguratorParams(spec, {
      units_x: 1.5,
      units_y: 99,
      wall_mm: "thick",
      bogus: 1,
    });
    expect(bad.ok).toBe(false);
    expect(bad.issues.map((i) => i.param).sort()).toEqual(["bogus", "units_x", "units_y", "wall_mm"]);
  });

  it("loads and executes custom document-stored configurators and design rules", () => {
    const custom: StoredConfigurator = {
      id: "custom_spacer",
      name: "Custom Spacer",
      category: "mechanical",
      version: "1.0.0",
      description: "Simple parametric cylindrical spacer",
      params: [
        { name: "od_mm", type: "number", label: "Outer Diameter", unit: "mm", default: 20, min: 5, max: 100 },
        { name: "id_mm", type: "number", label: "Inner Diameter", unit: "mm", default: 10, min: 2, max: 90 },
        { name: "len_mm", type: "number", label: "Length", unit: "mm", default: 15, min: 2, max: 200 },
      ],
      rules: [
        {
          id: "spacer_min_wall",
          name: "Ensure 2 mm radial wall",
          when: "od_mm - id_mm < 4",
          actions: [{ type: "set_variable", target: "od_mm", expr: "id_mm + 4" }],
        },
      ],
      steps: [
        {
          tool: "create_sketch",
          args: {
            name: "Spacer Profile",
            plane: "plane:top",
            entities: [
              { type: "circle", id: "outer", center: [0, 0], diameter: "{{od_mm}} mm" },
              { type: "circle", id: "inner", center: [0, 0], diameter: "{{id_mm}} mm" },
            ],
          },
        },
      ],
      summaryTemplate: "Spacer Ø{{od_mm}} / Ø{{id_mm}} × {{len_mm}} mm",
    };

    const doc: Document = {
      id: "doc1",
      name: "Test Doc",
      tabs: {
        t1: {
          id: "t1",
          name: "Part 1",
          order: "V",
          kind: {
            type: "part_studio",
            variables: {},
            features: {},
            collections: {
              [CONFIGURATORS_COLLECTION]: { custom_spacer: custom },
              [DESIGN_RULES_COLLECTION]: {
                r_doc: {
                  id: "r_doc",
                  name: "Document rule",
                  when: "len_mm > 50",
                  actions: [{ type: "warn", message: "Long spacer" }],
                },
              },
            },
          },
        },
      },
    };

    expect(listConfigurators({ doc }).some((c) => c.id === "custom_spacer" && c.source === "document")).toBe(true);
    expect(documentDesignRules(doc, "t1")).toHaveLength(1);

    const spec = getConfigurator("custom_spacer", doc)!;
    const res = buildConfiguratorPlan(spec, { od_mm: 12, id_mm: 10, len_mm: 20 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.values.od_mm).toBe(14);
    expect(res.plan.summary).toBe("Spacer Ø14 / Ø10 × 20 mm");
  });

  it("builds card-style assembly manual cards", () => {
    const cards = buildAssemblyManualCards([
      {
        title: "Mount baseplate",
        instruction: "Align baseplate holes with chassis bosses and fasten loosely.",
        parts: [{ id: "inst1", name: "Baseplate", quantity: 1 }],
        fasteners: [{ label: "M3×8 SHCS", quantity: 4, torqueNm: 1.2 }],
        cameraView: "top",
        tip: "Start all four bolts before final tightening.",
      },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].badge).toBe("Step 1 of 1");
    expect(cards[0].callouts).toEqual(["1× Baseplate", "4× M3×8 SHCS (1.2 N·m)"]);
  });
});
