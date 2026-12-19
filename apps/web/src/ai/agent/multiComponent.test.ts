/**
 * Multi-component, cross-tab modeling from a Component assistant:
 * - work_in_component creates or switches focus to another Component without
 *   needing the user to click tabs, and without painting that Component's mesh
 *   onto the host Component's preview.
 * - open_tab on a Component automatically focuses it (and defers the UI tab
 *   switch until commit).
 * - Multi-tab edits land as one undo step with a complete ChangeSummary and a
 *   compact document-wide undo fingerprint.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Document } from "../../doc/types";
import { docFingerprint, undoFingerprintMatches } from "./changes";
import { fakeStudio, loadWasm, TAB } from "./fakeStudio";
import { runAgent } from "./loop";
import type { ChatRequest } from "./llm";
import { scriptedModel, type ScriptTurn } from "./scripted";

beforeAll(loadWasm);

function recording(turns: ScriptTurn[]) {
  const inner = scriptedModel(turns);
  const sent: ChatRequest[] = [];
  return { sent, model: (req: ChatRequest) => (sent.push({ ...req, messages: [...req.messages] }), inner(req)) };
}

function docWithDiscAndPlate(): Document {
  return {
    id: "doc1",
    name: "Disc and Plate",
    units: "mm",
    variables: { pitch_d: "60 mm", hole_d: "5 mm" },
    tabs: {
      [TAB]: {
        id: TAB,
        name: "Component 1",
        order: "V",
        kind: {
          type: "part_studio",
          variables: { plate_w: "80 mm", plate_h: "80 mm", plate_t: "3 mm" },
          features: {
            sk_disc: { id: "sk_disc", name: "Disc sketch", kind: "sketch", order: "a", suppressed: false, params: {} },
            ex_disc: { id: "ex_disc", name: "Disc", kind: "extrude", order: "b", suppressed: false, params: { operation: { t: "choice", v: "new" } } },
            sk_plate: { id: "sk_plate", name: "Plate sketch", kind: "sketch", order: "c", suppressed: false, params: {} },
            ex_plate: { id: "ex_plate", name: "Plate", kind: "extrude", order: "d", suppressed: false, params: { operation: { t: "choice", v: "new" } } },
          },
        },
      },
    },
  };
}

describe("cross-component modeling from a Component assistant", () => {
  it("splits Disc and Plate across Component 1, Plate, and Assembly in one reply and one undo step", async () => {
    const studio = fakeStudio({ doc: docWithDiscAndPlate() });
    const { sent, model } = recording([
      {
        calls: [
          { name: "delete_feature", args: { features: ["Plate", "Plate sketch"], confirmed: true } },
          { name: "delete_variable", args: { name: "plate_w" } },
          { name: "delete_variable", args: { name: "plate_h" } },
          { name: "delete_variable", args: { name: "plate_t" } },
          { name: "create_tab", args: { type: "assembly", name: "Assembly" } },
          { name: "insert_instance", args: { tab: "Assembly", part_studio: "Component 1", name: "Disc" } },
          { name: "work_in_component", args: { create: "Plate" } },
          { name: "set_variable", args: { name: "plate_w", value: "80 mm" } },
          { name: "set_variable", args: { name: "plate_h", value: "80 mm" } },
          { name: "set_variable", args: { name: "plate_t", value: "3 mm" } },
          { name: "create_sketch", args: { plane: "plane:top", name: "Plate outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 80, height: 80, fixed: true }] } },
        ],
      },
      {
        calls: [
          { name: "add_extrude", args: { profiles: ["${10.regions.0.ref}"], depth: "plate_t", name: "Plate body" } },
          { name: "insert_instance", args: { tab: "Assembly", part_studio: "Plate", name: "Plate" } },
        ],
      },
      { say: "Split Disc and Plate into separate Components and assembled them." },
    ]);

    const out = await runAgent({
      host: studio.host,
      model,
      history: [],
      prompt: "delete the old plate in Component 1, make Plate in its own Component, and add both to a new Assembly",
    });

    expect(out.rolledBack).toBeUndefined();
    expect(out.steps.filter((s) => s.status !== "ok").map((s) => [s.tool, s.detail])).toEqual([]);

    const d = studio.session.doc();
    const c1 = d.tabs[TAB];
    const plate = Object.values(d.tabs).find((t) => t.name === "Plate")!;
    const asm = Object.values(d.tabs).find((t) => t.name === "Assembly")!;
    expect(plate.kind.type).toBe("part_studio");
    expect(asm.kind.type).toBe("assembly");

    // Component 1 only keeps Disc and removed plate_* vars.
    if (c1.kind.type === "part_studio") {
      expect(Object.values(c1.kind.features).map((f) => f.name).sort()).toEqual(["Disc", "Disc sketch"]);
      expect(c1.kind.variables).toEqual({});
    }
    // Plate received its own variables, sketch, and extrude.
    if (plate.kind.type === "part_studio") {
      expect(plate.kind.variables).toEqual({ plate_w: "80 mm", plate_h: "80 mm", plate_t: "3 mm" });
      expect(Object.values(plate.kind.features).map((f) => f.name).sort()).toEqual(["Plate body", "Plate outline"]);
    }
    // Assembly received both instances.
    const insts = Object.values(((asm.kind as { collections?: Record<string, Record<string, { name: string }>> }).collections?.instances) ?? {}).map((i) => i.name);
    expect(insts.sort()).toEqual(["Disc", "Plate"]);

    // One undo step.
    expect(studio.session.history()).toHaveLength(1);

    // Host viewport preview never received Plate's body.
    const previewBodyNames = studio.previews.flatMap((p) => (p?.bodies ?? []).map((b) => b.name));
    expect(previewBodyNames).not.toContain("Plate body");

    // Change summary covers multi-tab work and carries a valid compact docFingerprint.
    expect(out.changes?.docFingerprint).toBe(docFingerprint(d));
    expect(out.changes?.docFingerprint?.length).toBeLessThan(32);
    expect(out.changes?.tabId).toBe(plate.id);
    expect(undoFingerprintMatches(d, out.changes!, () => false)).toBe(true);
    expect(out.changes?.items.some((i) => i.name === "Plate body" && i.detail === "Plate")).toBe(true);
    expect(out.changes?.items.some((i) => i.name === "plate_w" && i.detail?.includes("in Plate"))).toBe(true);

    // Model context includes document_tabs and document_variables.
    const userMsg = String(sent[0].messages.at(-1)?.content ?? "");
    expect(userMsg).toContain('"document_tabs"');
    expect(userMsg).toContain('"document_variables"');
    expect(userMsg).toContain('"pitch_d":"60 mm"');
  });

  it("open_tab on a Component automatically focuses it for subsequent modeling tools", async () => {
    const base = docWithDiscAndPlate();
    base.tabs.plate = { id: "plate", name: "Plate", order: "Z", kind: { type: "part_studio", variables: {}, features: {} } };
    const studio = fakeStudio({ doc: base });

    const out = await runAgent({
      host: studio.host,
      model: scriptedModel([
        {
          calls: [
            { name: "open_tab", args: { tab: "Plate" } },
            { name: "set_variable", args: { name: "thickness", value: "3 mm" } },
            { name: "create_sketch", args: { plane: "plane:top", name: "Blank", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 40, height: 20, fixed: true }] } },
          ],
        },
        { say: "Built in Plate." },
      ]),
      history: [],
      prompt: "open Plate and sketch a blank",
    });

    expect(out.steps.map((s) => [s.tool, s.status])).toEqual([
      ["open_tab", "ok"],
      ["set_variable", "ok"],
      ["create_sketch", "ok"],
    ]);
    const plate = studio.session.doc().tabs.plate;
    if (plate.kind.type === "part_studio") {
      expect(plate.kind.variables).toEqual({ thickness: "3 mm" });
      expect(Object.values(plate.kind.features).map((f) => f.name)).toEqual(["Blank"]);
    }
    const c1 = studio.session.doc().tabs[TAB];
    if (c1.kind.type === "part_studio") {
      expect(c1.kind.variables.thickness).toBeUndefined();
    }
  });

  it("can switch focus back to Component 1 and refuses Assembly in work_in_component with guidance", async () => {
    const base = docWithDiscAndPlate();
    base.tabs.plate = { id: "plate", name: "Plate", order: "Y", kind: { type: "part_studio", variables: {}, features: {} } };
    base.tabs.asm = { id: "asm", name: "Assembly", order: "Z", kind: { type: "assembly", collections: {} } } as unknown as Document["tabs"][string];
    const studio = fakeStudio({ doc: base });

    const out = await runAgent({
      host: studio.host,
      model: scriptedModel([
        {
          calls: [
            { name: "work_in_component", args: { component: "Assembly" } },
            { name: "work_in_component", args: { component: "Plate" } },
            { name: "set_variable", args: { name: "in_plate", value: "1 mm" } },
            { name: "work_in_component", args: { component: "Component 1" } },
            { name: "set_variable", args: { name: "in_c1", value: "2 mm" } },
          ],
        },
        { say: "Done." },
      ]),
      history: [],
      prompt: "test switching",
    });

    expect(out.steps[0].status).toBe("error");
    expect(out.steps[0].detail).toMatch(/assembly tab, not a Component/i);
    expect(out.steps[0].detail).toMatch(/tab: "Assembly"/);
    expect(out.steps.slice(1).every((s) => s.status === "ok")).toBe(true);

    const d = studio.session.doc();
    if (d.tabs.plate.kind.type === "part_studio") expect(d.tabs.plate.kind.variables.in_plate).toBe("1 mm");
    if (d.tabs[TAB].kind.type === "part_studio") expect(d.tabs[TAB].kind.variables.in_c1).toBe("2 mm");
  });
});
