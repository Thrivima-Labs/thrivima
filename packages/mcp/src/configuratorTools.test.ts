import { describe, expect, it } from "vitest";
import type { Document, Op } from "@graphicad/ai-core";
import { CONFIGURATORS_COLLECTION, DESIGN_RULES_COLLECTION, type ConfiguratorStep } from "@graphicad/ai-core/src/configurator";
import { configuratorMcpTools, type ConfiguratorHost } from "./configuratorTools";

function makeMockHost(initialDoc: Document) {
  let doc: Document = structuredClone(initialDoc);
  const ops: { op: Op; label: string }[] = [];
  const executedSteps: ConfiguratorStep[] = [];

  const applySingle = (o: Op) => {
    if (o.op === "batch") {
      for (const child of o.ops) applySingle(child);
      return;
    }
    if (o.op === "set_variable") {
      const tab = doc.tabs[o.tab];
      if (tab && tab.kind.type === "part_studio") {
        if (o.expr === null) delete tab.kind.variables[o.name];
        else tab.kind.variables[o.name] = o.expr;
      }
      return;
    }
    if (o.op === "set_entry") {
      const tab = doc.tabs[o.tab];
      if (tab && "collections" in tab.kind) {
        tab.kind.collections ??= {};
        tab.kind.collections[o.collection] ??= {};
        if (o.value === null) delete tab.kind.collections[o.collection][o.id];
        else tab.kind.collections[o.collection][o.id] = o.value;
      }
    }
  };

  const host: ConfiguratorHost = {
    async loadDocument(_documentId, branch) {
      return { doc: structuredClone(doc), branch: branch ?? "main", role: "editor" };
    },
    async applyOp(_documentId, _branch, op, label) {
      ops.push({ op, label });
      applySingle(op);
      return { ok: true, seq: ops.length };
    },
    async executeStep(_documentId, _branch, _tabId, step) {
      executedSteps.push(step);
      return { ok: true, result: { step: step.tool } };
    },
  };

  return { host, getDoc: () => doc, ops, executedSteps };
}

const baseDoc = (): Document => ({
  id: "doc_cfg",
  name: "Configurator Test",
  tabs: {
    ps1: {
      id: "ps1",
      name: "Part Studio 1",
      order: "V",
      kind: {
        type: "part_studio",
        variables: {
          width: "200 mm",
          wall_mm: "1.8 mm",
          rib_count: "1",
        },
        features: {},
        collections: {},
      },
    },
  },
});

describe("configuratorMcpTools", () => {
  it("lists built-in configurators and fetches full parameter schema", async () => {
    const { host } = makeMockHost(baseDoc());
    const tools = configuratorMcpTools(host);
    const listTool = tools.find((t) => t.name === "list_configurators")!;
    const schemaTool = tools.find((t) => t.name === "get_configurator_schema")!;

    const listRes = await listTool.run({});
    expect(listRes.ok).toBe(true);
    expect(listRes.count).toBe(5);

    const storageRes = await listTool.run({ category: "storage" });
    expect(storageRes.count).toBe(2);

    const schemaRes = await schemaTool.run({ configurator_id: "project_enclosure" });
    expect(schemaRes.ok).toBe(true);
    const cfg = schemaRes.configurator as { id: string; params: unknown[]; rules: unknown[] };
    expect(cfg.id).toBe("project_enclosure");
    expect(cfg.params.length).toBe(8);
    expect(cfg.rules.length).toBeGreaterThanOrEqual(2);
  });

  it("supports dry_run preview and live step execution in run_configurator", async () => {
    const { host, executedSteps } = makeMockHost(baseDoc());
    const runTool = configuratorMcpTools(host).find((t) => t.name === "run_configurator")!;

    const preview = await runTool.run({
      configurator_id: "cabinet_carcass",
      params: { width_mm: 800, height_mm: 900, depth_mm: 400, shelf_count: 2 },
      dry_run: true,
    });
    expect(preview.ok).toBe(true);
    expect(preview.dry_run).toBe(true);
    expect(executedSteps).toHaveLength(0);

    const live = await runTool.run({
      configurator_id: "gridfinity_bin",
      document_id: "doc_cfg",
      params: { units_x: 2, units_y: 1, units_z: 3, wall_mm: 1.2 },
    });
    expect(live.ok).toBe(true);
    expect(live.dry_run).toBe(false);
    expect(executedSteps.length).toBeGreaterThan(5);
    expect(executedSteps[0].tool).toBe("set_variables");
  });

  it("saves custom configurators and design rules, rejecting unsafe rule syntax", async () => {
    const { host, getDoc } = makeMockHost(baseDoc());
    const tools = configuratorMcpTools(host);
    const saveTool = tools.find((t) => t.name === "save_configurator")!;
    const listTool = tools.find((t) => t.name === "list_configurators")!;

    // Reject unsafe rule expression
    const bad = await saveTool.run({
      document_id: "doc_cfg",
      rules: [{ id: "bad1", name: "unsafe", when: "window.alert(1)", actions: [{ type: "warn", message: "nope" }] }],
    });
    expect(bad.ok).toBe(false);

    // Save valid custom configurator and icLogic design rules
    const good = await saveTool.run({
      document_id: "doc_cfg",
      configurator: {
        id: "flange_plate",
        name: "Flange Plate",
        category: "mechanical",
        version: "1.0.0",
        description: "Parametric circular flange",
        params: [{ name: "od_mm", type: "number", label: "OD", unit: "mm", default: 80, min: 20, max: 300 }],
      },
      rules: [
        {
          id: "wide_wall_rule",
          name: "Increase wall on wide parts",
          when: "width > 150 && wall_mm < 2.5",
          actions: [
            { type: "set_variable", target: "wall_mm", expr: "3.0" },
            { type: "set_variable", target: "rib_count", expr: "ceil(width / 80)" },
            { type: "warn", message: "Width {width} mm triggered stiffer wall ({wall_mm} mm) and {rib_count} ribs." },
          ],
        },
      ],
    });
    expect(good.ok).toBe(true);

    const ps1 = getDoc().tabs.ps1.kind;
    expect(ps1.type === "part_studio" && Boolean(ps1.collections?.[CONFIGURATORS_COLLECTION]?.flange_plate)).toBe(true);
    expect(ps1.type === "part_studio" && Boolean(ps1.collections?.[DESIGN_RULES_COLLECTION]?.wide_wall_rule)).toBe(true);

    const listed = await listTool.run({ document_id: "doc_cfg" });
    expect(listed.count).toBe(6);
  });

  it("evaluates and applies saved icLogic design rules while preserving variable units", async () => {
    const { host, getDoc } = makeMockHost(baseDoc());
    const tools = configuratorMcpTools(host);
    const saveTool = tools.find((t) => t.name === "save_configurator")!;
    const runRulesTool = tools.find((t) => t.name === "run_design_rules")!;

    await saveTool.run({
      document_id: "doc_cfg",
      rules: [
        {
          id: "stiffener_rule",
          name: "Stiffener check",
          when: "width > 150",
          actions: [
            { type: "clamp", target: "wall_mm", min: 2.5 },
            { type: "set_variable", target: "rib_count", expr: "ceil(width / 100)" },
            { type: "warn", message: "Reinforced wall to {wall_mm} mm." },
          ],
        },
      ],
    });

    // Dry evaluation (apply: false) does not mutate variables
    const evalOnly = await runRulesTool.run({ document_id: "doc_cfg", apply: false });
    expect(evalOnly.ok).toBe(true);
    expect(evalOnly.applied).toBe(false);
    expect(evalOnly.updates).toEqual({ wall_mm: 2.5, rib_count: 2 });
    const varsBefore = getDoc().tabs.ps1.kind;
    if (varsBefore.type === "part_studio") {
      expect(varsBefore.variables.wall_mm).toBe("1.8 mm");
    }

    // Apply updates (preserving "mm" unit suffix on wall_mm)
    const applied = await runRulesTool.run({ document_id: "doc_cfg", apply: true });
    expect(applied.ok).toBe(true);
    expect(applied.applied).toBe(true);
    const varsAfter = getDoc().tabs.ps1.kind;
    if (varsAfter.type === "part_studio") {
      expect(varsAfter.variables.wall_mm).toBe("2.5 mm");
      expect(varsAfter.variables.rib_count).toBe("2");
    }
  });
});
