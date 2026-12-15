import { describe, expect, it, vi } from "vitest";
import type { Document, Feature } from "../doc/types";
import { branchNameProblem, suggestBranchName } from "./branchName";
import { clearCurrent, getCurrent, setCurrent } from "./bus";
import { decodeMentions, encodeMentions, insertMention, mentionQuery, rankPeople } from "./mentions";
import { restoreOps } from "./restore";
import { rowMenu } from "./rowMenu";
import { plainBody } from "./format";
import { tidySummary } from "./history";

const feature = (id: string, name: string, order: string, params: Feature["params"] = {}): Feature => ({ id, name, order, kind: "extrude", params, suppressed: false });
const docOf = (tabs: Document["tabs"]): Document => ({ id: "d", name: "Bracket", tabs });
const studio = (features: Record<string, Feature>, variables: Record<string, string> = {}) => ({
  id: "ps1",
  name: "Component 1",
  order: "V",
  kind: { type: "part_studio" as const, variables, features },
});

describe("branch names", () => {
  it("accepts what the server accepts", () => {
    expect(branchNameProblem("feature/fillets", ["main"])).toBeNull();
    expect(branchNameProblem("v2.1_try-3", [])).toBeNull();
  });
  it("explains a bad name and suggests one", () => {
    expect(branchNameProblem("My idea!", [])).toBe("Use letters, digits, - _ . and / only, for example “my-idea”");
    expect(branchNameProblem("/lead", [])).toMatch(/for example “lead”/);
    expect(branchNameProblem("", [])).toBe("Enter a branch name");
    expect(branchNameProblem("main", ["main"])).toBe("There is already a branch called main");
    expect(branchNameProblem("x".repeat(101))).toBe("Use at most 100 characters");
  });
  it("suggests slugs", () => {
    expect(suggestBranchName("  Thicker   plate (v2) ")).toBe("thicker-plate-v2");
    expect(suggestBranchName("from-V1")).toBe("from-v1");
  });
});

describe("mentions", () => {
  const ada = { id: "u1", name: "Ada Lovelace", email: "ada@example.com" };
  const adam = { id: "u2", name: "Adam Smith", email: "adam@example.com" };
  it("finds the @query at the caret, not inside an email address", () => {
    expect(mentionQuery("Hi @Ad", 6)).toEqual({ start: 3, query: "Ad" });
    expect(mentionQuery("mail ada@example.com", 20)).toBeNull();
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
  });
  it("inserts the name and moves the caret after it without eating trailing punctuation (2.40)", () => {
    expect(insertMention("Hi @Ad there", 3, 6, "Ada Lovelace")).toEqual({ text: "Hi @Ada Lovelace there", caret: 17 });
    expect(insertMention("(@Ad)", 1, 4, "Ada Lovelace")).toEqual({ text: "(@Ada Lovelace )", caret: 15 });
    expect(insertMention("Ask @Ad?", 4, 7, "Ada")).toEqual({ text: "Ask @Ada ?", caret: 9 });
  });
  it("encodes picked people for the server and decodes them back for editing", () => {
    const body = encodeMentions("@Ada Lovelace and @Adam Smith, look", [ada, adam]);
    expect(body).toBe("@[Ada Lovelace](user:u1) and @[Adam Smith](user:u2), look");
    expect(decodeMentions(body)).toEqual({ text: "@Ada Lovelace and @Adam Smith, look", people: [{ id: "u1", name: "Ada Lovelace" }, { id: "u2", name: "Adam Smith" }] });
    // A shorter name is not found inside a longer one.
    expect(encodeMentions("@Adam Smith", [{ id: "u3", name: "Ada" }])).toBe("@Adam Smith");
  });
  it("preserves distinct user IDs when two picked users share a display name (2.40)", () => {
    const alex1 = { id: "u10", name: "Alex Smith" };
    const alex2 = { id: "u20", name: "Alex Smith" };
    const encoded = encodeMentions("Ask @Alex Smith and @Alex Smith", [alex1, alex2]);
    expect(encoded).toBe("Ask @[Alex Smith](user:u10) and @[Alex Smith](user:u20)");
    const decoded = decodeMentions(encoded);
    expect(decoded.text).toBe("Ask @Alex Smith and @Alex Smith");
    expect(decoded.people).toEqual([alex1, alex2]);
    expect(encodeMentions(decoded.text, decoded.people)).toBe(encoded);
  });
  it("ranks name prefixes first", () => {
    expect(rankPeople([adam, ada], "ad").map((p) => p.id)).toEqual(["u1", "u2"]);
    expect(rankPeople([adam, ada], "smi").map((p) => p.id)).toEqual(["u2"]);
  });
});

describe("bus clearCurrent (2.28) and rowMenu long-press cancellation across re-renders (2.51)", () => {
  it("clears all remembered current selections on document switch", () => {
    setCurrent("comment", "c1");
    setCurrent("review", "r1");
    setCurrent("branch", "feat");
    setCurrent("change", "42");
    clearCurrent();
    expect(getCurrent("comment")).toBeUndefined();
    expect(getCurrent("review")).toBeUndefined();
    expect(getCurrent("branch")).toBeUndefined();
    expect(getCurrent("change")).toBeUndefined();
  });

  it("cancels a touch long-press even when rowMenu() was re-called on re-render", () => {
    vi.useFakeTimers();
    const opened = vi.fn(() => [{ label: "Open", onSelect: () => {} }]);
    const el = { isConnected: true, focus: vi.fn(), contains: () => false } as unknown as HTMLElement;
    const render1 = rowMenu(opened);
    const render2 = rowMenu(opened);
    render1.onPointerDown({ pointerType: "touch", pointerId: 1, clientX: 10, clientY: 10, currentTarget: el } as never);
    // Simulate re-render binding render2's pointerUp handler before 550ms elapses.
    render2.onPointerUp({ pointerType: "touch", pointerId: 1, clientX: 10, clientY: 10, currentTarget: el } as never);
    vi.advanceTimersByTime(1000);
    expect(opened).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("restore", () => {
  it("is empty when nothing changed", () => {
    const d = docOf({ ps1: studio({ f1: feature("f1", "Extrude 1", "V", { depth: { t: "expr", v: "10 mm" } }) }) });
    expect(restoreOps(d, structuredClone(d))).toEqual([]);
  });
  it("puts parameters, names, suppression and features back", () => {
    const then = docOf({ ps1: studio({ f1: feature("f1", "Extrude 1", "V", { depth: { t: "expr", v: "10 mm" } }) }, { w: "50 mm" }) });
    const now = docOf({
      ps1: studio(
        {
          f1: { ...feature("f1", "Base", "W", { depth: { t: "expr", v: "30 mm" }, flip: { t: "bool", v: true } }), suppressed: true },
          f2: feature("f2", "Fillet 1", "X"),
        },
        { w: "60 mm", h: "5 mm" },
      ),
    });
    const ops = restoreOps(now, then);
    expect(ops).toEqual([
      { op: "delete_feature", tab: "ps1", feature: "f2" },
      { op: "rename_feature", tab: "ps1", feature: "f1", name: "Extrude 1" },
      { op: "set_suppressed", tab: "ps1", feature: "f1", suppressed: false },
      { op: "set_param", tab: "ps1", feature: "f1", key: "flip", value: null },
      { op: "set_param", tab: "ps1", feature: "f1", key: "depth", value: { t: "expr", v: "10 mm" } },
      { op: "move_feature", tab: "ps1", feature: "f1", order: "V" },
      { op: "set_variable", tab: "ps1", name: "h", expr: null },
      { op: "set_variable", tab: "ps1", name: "w", expr: "50 mm" },
    ]);
  });
  it("adds and removes tabs, and changes OpenSCAD sources and entries", () => {
    const scad = (source: string) => ({ id: "s1", name: "main.scad", order: "W", kind: { type: "scad" as const, source } });
    const asm = (entries: Record<string, unknown>) => ({ id: "a1", name: "Assembly 1", order: "X", kind: { type: "assembly" as const, collections: { instances: entries } } });
    const then = docOf({ s1: scad("cube(10);"), a1: asm({ i1: { name: "Part 1" } }) });
    const now = docOf({ s1: scad("cube(20);"), a1: asm({ i1: { name: "Part 1 <2>" }, i2: { name: "Part 2" } }), ps1: studio({}) });
    expect(restoreOps(now, then)).toEqual([
      { op: "delete_tab", tab: "ps1" },
      { op: "set_scad_source", tab: "s1", source: "cube(10);" },
      { op: "set_entry", tab: "a1", collection: "instances", id: "i2", value: null },
      { op: "set_entry", tab: "a1", collection: "instances", id: "i1", value: { name: "Part 1" } },
    ]);
  });
  it("replaces a tab whose kind changed", () => {
    const then = docOf({ t: { id: "t", name: "A", order: "V", kind: { type: "scad", source: "" } } });
    const now = docOf({ t: { id: "t", name: "B", order: "V", kind: { type: "bom", collections: {} } } });
    expect(restoreOps(now, then)).toEqual([
      { op: "delete_tab", tab: "t" },
      { op: "create_tab", tab: then.tabs.t },
    ]);
  });
  it("restores part_studio collections, configurations, and cam tabs via granular ops", () => {
    const then = docOf({
      ps1: {
        id: "ps1",
        name: "Component 1",
        order: "V",
        kind: {
          type: "part_studio",
          variables: {},
          features: {},
          configurations: { Long: { len: "100 mm" } },
          collections: { parts: { b1: { name: "Housing", material: "Aluminum" } } },
        },
      },
      cam1: {
        id: "cam1",
        name: "Manufacture 1",
        order: "W",
        kind: { type: "cam", collections: { operations: { op1: { name: "Face 1" } } } },
      },
    });
    const now = docOf({
      ps1: {
        id: "ps1",
        name: "Component 1",
        order: "V",
        kind: {
          type: "part_studio",
          variables: {},
          features: {},
          configurations: { Long: { len: "120 mm" }, Short: { len: "50 mm" } },
          collections: { parts: { b1: { name: "Housing", material: "Steel" } } },
        },
      },
      cam1: {
        id: "cam1",
        name: "Manufacture 1",
        order: "W",
        kind: { type: "cam", collections: { operations: { op1: { name: "Face 1" }, op2: { name: "Pocket 1" } } } },
      },
    });
    expect(restoreOps(now, then)).toEqual([
      { op: "set_config_value", tab: "ps1", configuration: "Long", name: "len", expr: "100 mm" },
      { op: "set_config_value", tab: "ps1", configuration: "Short", name: "len", expr: null },
      { op: "set_entry", tab: "ps1", collection: "parts", id: "b1", value: { name: "Housing", material: "Aluminum" } },
      { op: "set_entry", tab: "cam1", collection: "operations", id: "op2", value: null },
    ]);
  });
});

describe("words", () => {
  it("drops Markdown marks from previews", () => {
    expect(plainBody("Can @[Bob](user:u2) check **this** _face_ and `depth`? See [the spec](https://example.com/s).")).toBe("Can @Bob check this face and depth? See the spec.");
    expect(plainBody("a*b*c and snake_case_name")).toBe("a*b*c and snake_case_name");
  });
  it("tidies the server's history words", () => {
    expect(tidySummary("Created Component Component 3")).toBe("Added Component 3");
    expect(tidySummary("Created SCAD file model3.scad")).toBe("Added OpenSCAD file model3.scad");
    expect(tidySummary("Created Assembly Gearbox")).toBe("Added Assembly Gearbox");
    expect(tidySummary("Created Manufacture Manufacture 1")).toBe("Added Manufacture 1");
    expect(tidySummary("Renamed tab A to B")).toBe("Renamed tab A to B");
  });
});
