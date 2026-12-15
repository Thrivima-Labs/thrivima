import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Document, Feature, Op, Tab } from "../doc/types";
import { local } from "../kernel/local";
import { renameDocVariable, rewriteIdentifier } from "./renameRefs";
import { docVariableUsers } from "./scope";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const extrude = (id: string, name: string, depth: string): Feature => ({ id, name, order: id, kind: "extrude", params: { depth: { t: "expr", v: depth } }, suppressed: false });
const sketch = (id: string, dim: string): Feature => ({
  id,
  name: "Sketch 1",
  order: "a",
  kind: "sketch",
  params: { geometry: { t: "json", v: { entities: [], constraints: [{ kind: "distance", expr: dim }] } }, plane: { t: "choice", v: "top" } },
  suppressed: false,
});
const studio = (id: string, name: string, variables: Record<string, string>, features: Feature[] = [], configurations?: Record<string, Record<string, string>>): Tab => ({
  id,
  name,
  order: id,
  kind: { type: "part_studio", variables, features: Object.fromEntries(features.map((f) => [f.id, f])), configurations },
});
const docOf = (tabs: Tab[], variables?: Record<string, string>): Document => ({ id: "d", name: "Arm", tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), variables });

describe("rewriteIdentifier", () => {
  it("replaces whole names only", () => {
    expect(rewriteIdentifier("pitch * 2 + pitch_2 + spitch", "pitch", "hole_pitch")).toBe("hole_pitch * 2 + pitch_2 + spitch");
  });
  it("leaves numbers alone (a variable is never named like a unit: nameProblem)", () => {
    expect(rewriteIdentifier("1e5 + e", "e", "k")).toBe("1e5 + k");
  });
  it("returns the text as it is when the name is not used", () => {
    expect(rewriteIdentifier("a + b", "pitch", "p")).toBe("a + b");
  });
});

describe("renameDocVariable", () => {
  const doc = docOf(
    [
      studio("ps1", "Component 1", { plate: "pitch + 2 * wall" }, [extrude("e1", "Extrude 1", "pitch / 2"), sketch("s1", "pitch")], { Long: { "": "", plate: "pitch * 3" } }),
      // Shadows the old name: its pitch is its own, nothing changes.
      studio("ps2", "Component 2", { pitch: "40 mm" }, [extrude("e2", "Extrude 2", "pitch")]),
      // Has the new name: rewriting would capture, so it is skipped.
      studio("ps3", "Component 3", { hole_pitch: "5 mm" }, [extrude("e3", "Extrude 3", "pitch")]),
    ],
    { pitch: "31 mm", wall: "2 mm", half: "pitch / 2" },
  );

  it("renames and rewrites every reader in one batch, with an exact inverse", () => {
    const plan = renameDocVariable(doc, "pitch", "hole_pitch", true);
    expect(plan.skipped).toEqual(["Component 3 has its own hole_pitch"]);
    // half, plate, Long·plate, Extrude 1, Sketch 1.
    expect(plan.rewritten).toBe(5);
    const r = local.docApply<Document, Op>(doc, plan.op);
    const after = r.doc;
    expect(after.variables).toEqual({ hole_pitch: "31 mm", wall: "2 mm", half: "hole_pitch / 2" });
    const ps1 = after.tabs.ps1.kind as Extract<Tab["kind"], { type: "part_studio" }>;
    expect(ps1.variables.plate).toBe("hole_pitch + 2 * wall");
    expect(ps1.configurations?.Long.plate).toBe("hole_pitch * 3");
    expect(ps1.features.e1.params.depth).toEqual({ t: "expr", v: "hole_pitch / 2" });
    expect(JSON.stringify(ps1.features.s1.params.geometry)).toContain('"expr":"hole_pitch"');
    expect((after.tabs.ps2.kind as typeof ps1).features.e2.params.depth).toEqual({ t: "expr", v: "pitch" });
    expect((after.tabs.ps3.kind as typeof ps1).features.e3.params.depth).toEqual({ t: "expr", v: "pitch" });
    // Nothing in Component 1 reads the old name any more.
    expect(docVariableUsers(after, "pitch").filter((u) => u.tabId === "ps1")).toEqual([]);
    // The kernel writes the document's defaults (units) on every apply: compare with the same round trip.
    const normalised = local.docApply<Document, Op>(doc, { op: "batch", ops: [] }).doc;
    expect(local.docApply<Document, Op>(after, r.inverse).doc).toEqual(normalised);
  });

  it("renames only, when asked", () => {
    const plan = renameDocVariable(doc, "pitch", "hole_pitch", false);
    expect(plan.rewritten).toBe(0);
    expect(plan.op).toEqual({ op: "batch", ops: [{ op: "set_doc_variable", name: "pitch", expr: null }, { op: "set_doc_variable", name: "hole_pitch", expr: "31 mm" }] });
  });
});
