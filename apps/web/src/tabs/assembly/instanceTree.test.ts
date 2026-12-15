import { describe, expect, it } from "vitest";
import { buildTree, rangeSelection, revealKeys, rowInstances, type TreeRow } from "./instanceTree";
import { IDENT, type Folder, type Instance } from "./model";

const inst = (id: string, name: string, part = id, folder?: string): Instance => ({
  id, name, kind: "part", source: { document: "d", tab: "t", part }, transform: IDENT, fixed: false, suppressed: false, hidden: false, folder,
});

const screws = Array.from({ length: 45 }, (_, k) => inst(`s${k}`, k ? `Pan Head Screw M3 (${k + 1})` : "Pan Head Screw M3", "screw"));
const folders: Record<string, Folder> = {
  servo: { id: "servo", name: "ST3215 Servo" },
  inner: { id: "inner", name: "SCS215", parent: "servo" },
};
const instances: Instance[] = [
  inst("base", "Base_SO101"),
  inst("arm", "Upper_arm_SO101"),
  ...screws,
  inst("case", "SG-ZIJI_15", "case", "inner"),
  inst("horn", "Servo horn", "horn", "inner"),
];
const labels = (rows: TreeRow[]) => rows.map((r) => `${"  ".repeat(r.depth)}${r.kind === "instance" ? r.instance.name : `${r.kind}:${r.name}(${rowInstances(r).length})`}`);

describe("buildTree", () => {
  it("collapses copies into one repeat row and keeps folders closed", () => {
    const rows = buildTree({ instances, folders, groups: [], view: "folders", expanded: new Set() });
    expect(labels(rows)).toEqual(["Base_SO101", "repeat:Pan Head Screw M3(45)", "Upper_arm_SO101", "folder:ST3215 Servo(2)"]);
  });

  it("opens folders and repeats that are expanded", () => {
    const rows = buildTree({ instances, folders, groups: [], view: "folders", expanded: new Set(["f:servo", "f:inner", "r:top/t:screw:"]) });
    expect(rows.length).toBe(4 + 45 + 3);
    expect(labels(rows).slice(-3)).toEqual(["  folder:SCS215(2)", "    Servo horn", "    SG-ZIJI_15"]);
  });

  it("filters by name and opens what matches", () => {
    const rows = buildTree({ instances, folders, groups: [], view: "folders", expanded: new Set(), filter: "horn" });
    expect(labels(rows)).toEqual(["folder:ST3215 Servo(2)", "  folder:SCS215(2)", "    Servo horn"]);
    const byFolder = buildTree({ instances, folders, groups: [], view: "folders", expanded: new Set(), filter: "scs215" });
    expect(labels(byFolder)).toEqual(["folder:ST3215 Servo(2)", "  folder:SCS215(2)", "    Servo horn", "    SG-ZIJI_15"]);
  });

  it("lists rigid groups as links, then what is in none", () => {
    const groups = [{ id: "g1", name: "Base link", instances: ["base", "case"] }, { id: "g2", name: "Arm link", instances: ["arm", "horn"] }];
    const rows = buildTree({ instances, folders, groups, view: "links", expanded: new Set(["g:g1"]) });
    expect(labels(rows)).toEqual(["group:Arm link(2)", "group:Base link(2)", "  Base_SO101", "  SG-ZIJI_15", "loose:Not in a link(45)"]);
  });

  it("selects ranges across folder, repeat and instance rows", () => {
    const rows = buildTree({ instances, folders, groups: [], view: "folders", expanded: new Set() });
    expect(rangeSelection(rows, "i:base", "i:arm").length).toBe(47);
    expect(rangeSelection(rows, "i:arm", "i:base").length).toBe(47);
  });

  it("names the rows to open to show a nested instance", () => {
    expect(revealKeys("horn", { instances, folders, groups: [], view: "folders" })).toEqual(["f:inner", "f:servo", "r:f:inner/t:horn:"]);
  });

  it("survives a folder cycle", () => {
    const loop: Record<string, Folder> = { a: { id: "a", name: "A", parent: "b" }, b: { id: "b", name: "B", parent: "a" } };
    const rows = buildTree({ instances: [inst("x", "X", "x", "a")], folders: loop, groups: [], view: "folders", expanded: new Set(["f:a", "f:b"]) });
    expect(rows.length).toBeLessThan(10);
  });
});
