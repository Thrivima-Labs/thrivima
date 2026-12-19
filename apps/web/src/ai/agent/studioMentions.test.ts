import { describe, expect, it, vi } from "vitest";
import type { Document, Feature, PartStudio } from "../../doc/types";
import type { RegenResult } from "../../partstudio/regen";
import type { StudioSnapshot } from "../context";
import { assemblySurface, type AsmSurfaceHost } from "./assembly/surface";
import { filterMentions, sentMentions, type Mention } from "./mentions";
import { selectStudioMention, studioMentions, studioRefExists } from "./studioMentions";

// The real catalogue comes from the wasm build; these tests need only labels.
const LABELS: Record<string, string> = { sketch: "Sketch", extrude: "Extrude", hole: "Hole" };
vi.mock("../../partstudio/catalog", () => ({ featureDef: (k: string) => (LABELS[k] ? { kind: k, label: LABELS[k], params: [] } : undefined) }));

const choice = (v: string) => ({ t: "choice" as const, v });
const expr = (v: string) => ({ t: "expr" as const, v });
const feat = (id: string, name: string, kind: string, params: Feature["params"] = {}): Feature => ({ id, name, kind, params, order: id, suppressed: false });

const features = [
  feat("s1", "Sketch 1", "sketch"),
  feat("e1", "Base", "extrude", { depth: expr("10 mm") }),
  feat("h1", "Mounting holes", "hole", { type: choice("drilled"), diameter: expr("6 mm"), end: choice("through_all") }),
  feat("c1", "Extrude 2", "extrude", { operation: choice("remove"), end: choice("through_all") }),
];
const ps: PartStudio = { variables: { wall: "2 mm" }, features: Object.fromEntries(features.map((f) => [f.id, f])) };
const face = (ref: string, type: string, extra: object = {}) => ({ ref, start: 0, count: 1, type, ...extra });
const result = {
  bodies: [
    {
      id: "b1",
      kind: "solid",
      positions: [],
      indices: [],
      faces: [{ ref: "face:e1.start", start: 0, count: 1 }, { ref: "face:e1.end", start: 0, count: 1 }, { ref: "face:h1.wall_0", start: 0, count: 1 }],
      faceInfo: [face("face:e1.start", "plane", { area: 1200 }), face("face:e1.end", "plane", { area: 1200 }), face("face:h1.wall_0", "cylinder", { radius: 3 })],
    },
  ],
  features: { h1: { status: "ok", data: { instances: 4 } } },
  planes: {},
} as unknown as RegenResult;

const snap = (selection: string[] = [], over: Partial<StudioSnapshot> = {}): StudioSnapshot => ({
  tabId: "ps_main",
  tabName: "Main",
  units: "mm",
  features,
  ps,
  result,
  selection,
  names: { feature: (id) => ps.features[id]?.name, order: (id) => features.findIndex((f) => f.id === id), body: (id) => (id === "b1" ? "Housing" : undefined) },
  ...over,
});

const doc: Document = {
  id: "d1",
  name: "Enclosure",
  variables: { clearance: "0.2 mm", wall: "3 mm" },
  tabs: {
    ps_main: { id: "ps_main", name: "Main", order: "a", kind: { type: "part_studio", ...ps } },
    ps_lid: { id: "ps_lid", name: "Lid", order: "b", kind: { type: "part_studio", variables: {}, features: { x: feat("x", "Plate", "extrude") } } },
    asm_main: { id: "asm_main", name: "Assembly 1", order: "c", kind: { type: "assembly", collections: {} } } as unknown as Document["tabs"][string],
  },
};

const byRef = (list: Mention[], ref: string) => list.find((m) => m.ref === ref);

describe("what @ offers in a Component", () => {
  it("lists features with their class colour, type word and key parameters", () => {
    const list = studioMentions(snap(), doc);
    expect(byRef(list, "feature:h1")).toMatchObject({ label: "Mounting holes", kind: "Hole", group: "Features", fc: "cut", detail: "Ø6 · through · 4 holes" });
    expect(byRef(list, "feature:e1")).toMatchObject({ kind: "Extrude", fc: "add", detail: "10 mm" });
    // An extrude that removes material is a cut, and says so.
    expect(byRef(list, "feature:c1")).toMatchObject({ kind: "Extrude cut", fc: "cut" });
    expect(byRef(list, "feature:s1")?.fc).toBe("sketch");
  });

  it("offers the faces of a selected feature, and only then", () => {
    expect(studioMentions(snap(), doc).some((m) => m.group === "Faces")).toBe(false);
    const faces = studioMentions(snap(["feature:e1"]), doc).filter((m) => m.group === "Faces");
    expect(faces.map((m) => m.ref)).toEqual(["face:e1.start", "face:e1.end"]);
    expect(faces[0]).toMatchObject({ label: "Start face of Base", detail: "plane, 1200 mm²" });
    // Typing narrows to them like anything else.
    expect(filterMentions(studioMentions(snap(["feature:e1"]), doc), "end face").map((m) => m.ref)[0]).toBe("face:e1.end");
  });

  it("lists variables (the studio's shadowing the document's) and the other Components", () => {
    const list = studioMentions(snap(), doc);
    expect(list.filter((m) => m.group === "Variables").map((m) => [m.label, m.kind, m.detail])).toEqual([
      ["clearance", "Document variable", "= 0.2 mm"],
      ["wall", "Variable", "= 2 mm"],
    ]);
    expect(list.filter((m) => m.group === "Tabs").map((m) => [m.ref, m.label, m.detail])).toEqual([
      ["tab:ps_lid", "Lid", "another tab, 1 feature"],
      ["tab:asm_main", "Assembly 1", "another tab, Assembly"],
    ]);
  });

  it("works without a document (no variables beyond the studio's, no other tabs)", () => {
    const list = studioMentions(snap());
    expect(list.filter((m) => m.group === "Tabs")).toEqual([]);
    expect(byRef(list, "variable:wall")).toBeTruthy();
  });

  it("sends the model the ref and the human line", () => {
    const list = studioMentions(snap(), doc);
    const sent = sentMentions("pattern @Mounting holes", list, (r) => studioRefExists(snap(), doc, r));
    expect(sent).toEqual([{ label: "Mounting holes", ref: "feature:h1", kind: "Hole", detail: "Ø6 · through · 4 holes" }]);
  });
});

describe("stale @ references", () => {
  it("knows what is gone: a deleted feature, its faces, a removed variable or tab", () => {
    const s = snap();
    expect(studioRefExists(s, doc, "feature:h1")).toBe(true);
    expect(studioRefExists(s, doc, "feature:gone")).toBe(false);
    expect(studioRefExists(s, doc, "face:e1.end")).toBe(true);
    expect(studioRefExists(s, doc, "face:gone.end")).toBe(false);
    expect(studioRefExists(s, doc, "edge:face:e1.end|face:gone.side")).toBe(false);
    expect(studioRefExists(s, doc, "body:b1")).toBe(true);
    expect(studioRefExists(s, doc, "body:b9")).toBe(false);
    expect(studioRefExists(s, doc, "variable:clearance")).toBe(true);
    expect(studioRefExists(s, doc, "variable:nope")).toBe(false);
    expect(studioRefExists(s, doc, "tab:ps_lid")).toBe(true);
    expect(studioRefExists(s, doc, "tab:ps_old")).toBe(false);
    expect(studioRefExists(s, doc, "plane:top")).toBe(true);
  });

  it("does not call geometry stale before the first rebuild", () => {
    const s = snap([], { result: null });
    expect(studioRefExists(s, doc, "body:b9")).toBe(true);
    expect(studioRefExists(s, doc, "face:e1.end")).toBe(true);
    expect(studioRefExists(s, doc, "face:gone.end")).toBe(false);
  });

  it("a feature deleted after it was picked goes to the model marked, not dropped", () => {
    const picked = studioMentions(snap(), doc);
    const without = { ...ps, features: { ...ps.features } };
    delete without.features.h1;
    const after = snap([], { ps: without, features: features.filter((f) => f.id !== "h1") });
    const sent = sentMentions("mirror @Mounting holes and @Base", picked, (r) => studioRefExists(after, doc, r));
    expect(sent.map((m) => [m.ref, !!m.stale])).toEqual([["feature:h1", true], ["feature:e1", false]]);
  });
});

describe("accepting an @item selects it in the app", () => {
  const spyHost = () => ({ revealFeatures: vi.fn(), selectRefs: vi.fn() });

  it("a feature through the tree's reveal, geometry through the view's selection", () => {
    const h = spyHost();
    expect(selectStudioMention(h, "feature:h1")).toBe(true);
    expect(h.revealFeatures).toHaveBeenCalledWith(["h1"]);
    expect(h.selectRefs).not.toHaveBeenCalled();
    for (const ref of ["face:e1.end", "body:b1", "edge:face:e1.end|face:e1.side", "plane:top"]) {
      selectStudioMention(h, ref);
      expect(h.selectRefs).toHaveBeenLastCalledWith([ref]);
    }
    expect(h.revealFeatures).toHaveBeenCalledTimes(1);
  });

  it("variables and other tabs select nothing", () => {
    const h = spyHost();
    expect(selectStudioMention(h, "variable:wall")).toBe(false);
    expect(selectStudioMention(h, "tab:ps_lid")).toBe(false);
    expect(h.revealFeatures).not.toHaveBeenCalled();
    expect(h.selectRefs).not.toHaveBeenCalled();
  });

  it("a host without a selection path is left alone", () => {
    expect(selectStudioMention({}, "feature:h1")).toBe(false);
  });

  it("in an assembly: an instance through reveal, a mate through its marker's selection", () => {
    const reveal = vi.fn();
    const selectMate = vi.fn();
    const host = { tabId: "asm1", doc: () => ({ id: "d1" }), readOnlyReason: () => null, stats: () => ({ instances: 2, mates: 1, selected: 0 }), reveal, selectMate, mentions: () => [] } as unknown as AsmSurfaceHost;
    const surface = assemblySurface(host);
    surface.selectMention?.({ ref: "instance:i2", label: "Arm", kind: "Instance", group: "Instances" });
    expect(reveal).toHaveBeenCalledWith(["i2"]);
    surface.selectMention?.({ ref: "mate:m1", label: "Elbow", kind: "Revolute mate", group: "Mates" });
    expect(selectMate).toHaveBeenCalledWith("m1");
  });
});
