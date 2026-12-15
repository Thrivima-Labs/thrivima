/**
 * Document variables (F18) with the real kernel: the flat scope a Component
 * evaluates with matches gc-core's scoped evaluation (local names shadow,
 * document variables keep their own scope), the op applies with an exact
 * inverse in local mode, and history, restore and merge conflicts name them.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { batchSummary } from "../collab/history";
import { conflictView } from "../collab/conflicts";
import { restoreOps } from "../collab/restore";
import type { Document, Feature, Op, Tab } from "../doc/types";
import { local } from "../kernel/local";
import { docVariableUsers, literal, shadowingStudios, studioScope } from "./scope";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const evaluate = (text: string, vars: Record<string, string>) => local.expr(text, vars);
const valueIn = (text: string, vars: Record<string, string>) => local.expr(text, vars).value;

const extrude = (id: string, name: string, depth: string): Feature => ({ id, name, order: "V", kind: "extrude", params: { depth: { t: "expr", v: depth } }, suppressed: false });
const studio = (id: string, name: string, variables: Record<string, string>, features: Feature[] = [], configurations?: Record<string, Record<string, string>>): Tab => ({
  id,
  name,
  order: id,
  kind: { type: "part_studio", variables, features: Object.fromEntries(features.map((f) => [f.id, f])), configurations },
});
const docOf = (tabs: Tab[], variables?: Record<string, string>): Document => ({ id: "d", name: "Arm", tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), variables });

describe("studioScope", () => {
  it("adds the document's variables to a studio's, which shadow them", () => {
    const scope = studioScope({ pitch: "31 mm", wall: "2 mm" }, { pitch: "40 mm", plate: "pitch + 2 * wall" }, evaluate);
    expect(valueIn("pitch", scope)).toBe(40);
    expect(valueIn("wall", scope)).toBe(2);
    expect(valueIn("plate", scope)).toBe(44);
  });

  it("keeps a document variable's own scope when the Component shadows a name it uses", () => {
    const doc = { pitch: "31 mm", half: "pitch / 2", quarter: "half / 2", wall: "2 mm" };
    const scope = studioScope(doc, { pitch: "40 mm" }, evaluate);
    // half and quarter are the document's (15.5, 7.75), not 20 and 10 from the studio's pitch.
    expect(valueIn("half", scope)).toBe(15.5);
    expect(valueIn("quarter", scope)).toBe(7.75);
    expect(scope.half).toBe("15.5 mm");
    // Variables that see only the document keep their expressions.
    expect(scope.wall).toBe("2 mm");
    expect(valueIn("pitch", scope)).toBe(40);
  });

  it("is the studio's own map when the document has none", () => {
    const vars = { w: "10 mm" };
    expect(studioScope({}, vars, evaluate)).toBe(vars);
  });

  it("writes values as exact expressions", () => {
    expect(literal(31, "length")).toBe("31 mm");
    expect(literal(-0.1, "angle")).toBe("-0.1 deg");
    expect(literal(3, "scalar")).toBe("3");
    expect(valueIn(literal(12.5, "area")!, {})).toBe(12.5);
    expect(local.expr(literal(12.5, "area")!, {}).dim).toBe("area");
    expect(literal(Number.NaN, "length")).toBeNull();
  });
});

describe("users and shadows", () => {
  const doc = docOf(
    [
      studio("a", "Motor", { pitch: "31 mm" }, [extrude("e1", "Extrude 1", "pitch")]),
      studio("b", "Plate", { inset: "pitch / 2" }, [extrude("e2", "Base", "pitch * 2")], { Big: { inset: "pitch" } }),
    ],
    { pitch: "31 mm", half: "pitch / 2" },
  );
  it("lists every use the name reaches, and none in a Component that shadows it", () => {
    expect(docVariableUsers(doc, "pitch").map((u) => u.label)).toEqual(["variable half", "variable inset · Plate", "inset in Big · Plate", "Base · Plate"]);
    expect(docVariableUsers(doc, "half")).toEqual([]);
    expect(shadowingStudios(doc, "pitch")).toEqual(["Motor"]);
  });
});

describe("set_doc_variable in the local kernel", () => {
  it("applies with an exact inverse, and a rename is one batch", () => {
    const d = docOf([studio("a", "Component 1", {})]);
    const r = local.docApply<Document, Op>(d, { op: "set_doc_variable", name: "pitch", expr: "31 mm" });
    expect(r.doc.variables).toEqual({ pitch: "31 mm" });
    expect(r.inverse).toEqual({ op: "set_doc_variable", name: "pitch", expr: null });
    const back = local.docApply<Document, Op>(r.doc, r.inverse);
    // Old documents have no `variables`; an emptied map is not written either.
    expect(back.doc.variables).toBeUndefined();
    const rename: Op = { op: "batch", ops: [{ op: "set_doc_variable", name: "pitch", expr: null }, { op: "set_doc_variable", name: "hole_pitch", expr: "31 mm" }] };
    const renamed = local.docApply<Document, Op>(r.doc, rename);
    expect(renamed.doc.variables).toEqual({ hole_pitch: "31 mm" });
    expect(local.docApply<Document, Op>(renamed.doc, renamed.inverse).doc.variables).toEqual({ pitch: "31 mm" });
    expect(() => local.docApply<Document, Op>(d, { op: "set_doc_variable", name: "2x", expr: "1" })).toThrow();
  });
});

describe("history, restore and merge conflicts", () => {
  it("names a rename and puts document variables back", () => {
    const rename = { op: "batch", ops: [{ op: "set_doc_variable", name: "pitch", expr: null }, { op: "set_doc_variable", name: "hole_pitch", expr: "31 mm" }] };
    expect(batchSummary(rename)).toBe("Renamed document variable pitch to hole_pitch");
    const now = docOf([], { hole_pitch: "31 mm", wall: "3 mm" });
    const then = docOf([], { pitch: "31 mm", wall: "2 mm" });
    expect(restoreOps(now, then)).toEqual([
      { op: "set_doc_variable", name: "hole_pitch", expr: null },
      { op: "set_doc_variable", name: "pitch", expr: "31 mm" },
      { op: "set_doc_variable", name: "wall", expr: "2 mm" },
    ]);
    expect(restoreOps(docOf([]), docOf([]))).toEqual([]);
  });

  it("words a conflict on a document variable", () => {
    const v = conflictView({ path: "variables/pitch", kind: "value", description: "", base: "31 mm", ours: "30 mm", theirs: "32 mm" }, [docOf([])], { target: "main", source: "nema" });
    expect(v.title).toBe("Document variable pitch");
    expect(v.context).toBe("Document variables");
    expect([v.ours, v.theirs]).toEqual(["30 mm", "32 mm"]);
  });
});
