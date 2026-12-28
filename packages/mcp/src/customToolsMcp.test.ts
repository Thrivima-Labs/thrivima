import { describe, expect, it } from "vitest";
import type { Document, Op } from "@graphicad/ai-core";
import { CUSTOM_TOOLS_COLLECTION, type CustomToolResolvedStep } from "@graphicad/ai-core/src/customTools";
import { customToolsMcp, type CustomToolsHost } from "./customToolsMcp";

function makeMockHost(initialDoc: Document, role: string = "editor") {
  const doc: Document = structuredClone(initialDoc);
  const ops: { op: Op; label: string }[] = [];
  const executedSteps: CustomToolResolvedStep[] = [];

  const applySingle = (o: Op) => {
    if (o.op === "batch") {
      for (const child of o.ops) applySingle(child);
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

  const host: CustomToolsHost = {
    async loadDocument(_documentId, branch) {
      return { doc: structuredClone(doc), branch: branch ?? "main", role };
    },
    async applyOp(_documentId, _branch, op, label) {
      ops.push({ op, label });
      applySingle(op);
      return { ok: true, seq: ops.length };
    },
    async executeStep(_documentId, _branch, _tabId, step) {
      executedSteps.push(step);
      return { ok: true, result: { executed: step.tool } };
    },
  };

  return { host, getDoc: () => doc, ops, executedSteps };
}

const baseDoc = (): Document => ({
  id: "doc_ct",
  name: "Custom Tools Test",
  tabs: {
    ps1: {
      id: "ps1",
      name: "Component 1",
      order: "V",
      kind: {
        type: "part_studio",
        variables: {},
        features: {},
        collections: {},
      },
    },
  },
});

describe("customToolsMcp", () => {
  it("lists built-in starter tools and supports category and selection_kind filters", async () => {
    const { host } = makeMockHost(baseDoc());
    const listTool = customToolsMcp(host).find((t) => t.name === "list_custom_tools")!;

    const all = await listTool.run({});
    expect(all.ok).toBe(true);
    expect(all.count).toBe(4);

    const faceOnly = await listTool.run({ selection_kind: "face" });
    expect(faceOnly.ok).toBe(true);
    const faceIds = (faceOnly.tools as Array<{ id: string }>).map((t) => t.id);
    expect(faceIds).toContain("hex_face_pattern");
    expect(faceIds).toContain("face_screw_boss_grid");
    expect(faceIds).not.toContain("edge_chamfer_finish");

    const scriptOnly = await listTool.run({ category: "scripts" });
    expect(scriptOnly.count).toBe(1);
  });

  it("creates, edits, and deletes custom tools in collections['custom_tools']", async () => {
    const { host, getDoc } = makeMockHost(baseDoc());
    const tools = customToolsMcp(host);
    const createTool = tools.find((t) => t.name === "create_custom_tool")!;
    const editTool = tools.find((t) => t.name === "edit_custom_tool")!;
    const deleteTool = tools.find((t) => t.name === "delete_custom_tool")!;
    const listTool = tools.find((t) => t.name === "list_custom_tools")!;

    // Reject unsafe expression in create_custom_tool
    const unsafe = await createTool.run({
      document_id: "doc_ct",
      id: "bad_tool",
      name: "Bad Tool",
      description: "Unsafe expr",
      mode: "pipeline",
      inputs: [{ key: "d", label: "D", kind: "length", default: 2 }],
      steps: [{ tool: "add_chamfer", when: "window.location", args: { distance: "{{d}} mm" } }],
    });
    expect(unsafe.ok).toBe(false);

    // Create valid selection-aware tool
    const created = await createTool.run({
      document_id: "doc_ct",
      id: "face_pocket_grid",
      name: "Face Pocket Grid",
      description: "Cut a lightening window on the selected face",
      icon: "grid",
      category: "face_tools",
      mode: "pipeline",
      pinned: true,
      inputs: [
        { key: "face", label: "Target Face", kind: "selection_face", required: true },
        { key: "width", label: "Width", kind: "length", default: 40, unit: "mm" },
        { key: "height", label: "Height", kind: "length", default: 30, unit: "mm" },
        { key: "depth", label: "Depth", kind: "length", default: 5, unit: "mm" },
      ],
      steps: [
        {
          tool: "add_lightening_window",
          label: "Cut lightening window",
          args: {
            face: ["{{face}}"],
            width: "{{width}} mm",
            height: "{{height}} mm",
            depth: "{{depth}} mm",
          },
        },
      ],
    });
    expect(created.ok).toBe(true);

    const ps1 = getDoc().tabs.ps1.kind;
    expect(ps1.type === "part_studio" && Boolean(ps1.collections?.[CUSTOM_TOOLS_COLLECTION]?.face_pocket_grid)).toBe(
      true,
    );

    const listedAfterCreate = await listTool.run({ document_id: "doc_ct" });
    expect(listedAfterCreate.count).toBe(5);

    // Edit the tool's name and unpin it
    const edited = await editTool.run({
      document_id: "doc_ct",
      tool_id: "face_pocket_grid",
      name: "Lightening Pocket Grid",
      pinned: false,
    });
    expect(edited.ok).toBe(true);
    expect((edited.tool as { name: string; pinned: boolean }).name).toBe("Lightening Pocket Grid");
    expect((edited.tool as { name: string; pinned: boolean }).pinned).toBe(false);

    // Delete the custom tool
    const deleted = await deleteTool.run({
      document_id: "doc_ct",
      tool_id: "face_pocket_grid",
    });
    expect(deleted.ok).toBe(true);
    expect(deleted.deleted_tool_id).toBe("face_pocket_grid");

    const listedAfterDelete = await listTool.run({ document_id: "doc_ct" });
    expect(listedAfterDelete.count).toBe(4);
  });

  it("supports dry_run preview and live execution in run_custom_tool with viewport selection_context", async () => {
    const { host, executedSteps } = makeMockHost(baseDoc());
    const runTool = customToolsMcp(host).find((t) => t.name === "run_custom_tool")!;

    // Dry run preview does not execute steps
    const dry = await runTool.run({
      tool_id: "hex_face_pattern",
      inputs: { cell_size_mm: 6, wall_mm: 2 },
      selection_context: { faces: ["face:plate.top"] },
      dry_run: true,
    });
    expect(dry.ok).toBe(true);
    expect(dry.dry_run).toBe(true);
    expect(executedSteps).toHaveLength(0);
    expect((dry.steps as CustomToolResolvedStep[])[0].tool).toBe("add_vent_grill");
    expect((dry.steps as CustomToolResolvedStep[])[0].args.face).toEqual(["face:plate.top"]);

    // Live execution invokes host.executeStep
    const live = await runTool.run({
      tool_id: "edge_chamfer_finish",
      document_id: "doc_ct",
      inputs: { distance_mm: 2 },
      selection_context: { edges: ["edge:e1", "edge:e2"] },
    });
    expect(live.ok).toBe(true);
    expect(live.dry_run).toBe(false);
    expect(live.executed_count).toBe(1);
    expect(executedSteps).toHaveLength(1);
    expect(executedSteps[0]).toMatchObject({
      tool: "add_chamfer",
      args: {
        name: "Edge Chamfer Finish",
        edges: ["edge:e1", "edge:e2"],
        distance: "2 mm",
      },
    });
  });

  it("blocks mutations when document role is viewer and returns AI brief for ai_prompt tools", async () => {
    const { host: roHost } = makeMockHost(baseDoc(), "viewer");
    const roCreate = customToolsMcp(roHost).find((t) => t.name === "create_custom_tool")!;
    const denied = await roCreate.run({
      document_id: "doc_ct",
      id: "blocked_tool",
      name: "Blocked",
      description: "Should fail for viewer",
      mode: "ai_prompt",
      inputs: [],
      prompt_template: "Do something",
    });
    expect(denied.ok).toBe(false);
    expect(String(denied.error)).toContain("viewer");

    const { host } = makeMockHost(baseDoc(), "editor");
    const tools = customToolsMcp(host);
    const createTool = tools.find((t) => t.name === "create_custom_tool")!;
    const runTool = tools.find((t) => t.name === "run_custom_tool")!;

    await createTool.run({
      document_id: "doc_ct",
      id: "ai_rib_helper",
      name: "AI Rib Helper",
      description: "Design stiffener ribs on selected face",
      mode: "ai_prompt",
      inputs: [
        { key: "face", label: "Face", kind: "selection_face", required: true },
        { key: "rib_mm", label: "Rib Thickness", kind: "length", default: 2.5, unit: "mm" },
      ],
      prompt_template: "Add {{rib_mm}} mm stiffener ribs across {{selection}}.",
    });

    const aiRes = await runTool.run({
      tool_id: "ai_rib_helper",
      document_id: "doc_ct",
      selection_context: { faces: ["face:cover.inner"] },
    });
    expect(aiRes.ok).toBe(true);
    expect(aiRes.mode).toBe("ai_prompt");
    expect(String(aiRes.ai_prompt)).toContain("Add 2.5 mm stiffener ribs");
    expect(String(aiRes.ai_prompt)).toContain("face:cover.inner");
  });
});
