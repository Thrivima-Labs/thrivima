import { describe, expect, it } from "vitest";
import type { Tab } from "../doc/types";
import { keyOf } from "./diff3d";
import { changeCounts, changedStudios, changeItems, changeText, type DocDiff, defaultStudio } from "./diffChanges";
import { humanize } from "./format";

const empty = (): DocDiff => ({
  identical: false,
  tabs: { added: [], removed: [], renamed: [], moved: [] },
  features: { added: [], removed: [], moved: [], renamed: [], suppressed: [] },
  params: [],
  variables: [],
  scad: [],
});
const label = (_k: string | undefined, key: string) => humanize(key);

describe("changeItems", () => {
  it("is empty for identical documents", () => {
    expect(changeItems({ ...empty(), identical: true }, null, label)).toEqual([]);
  });

  it("keeps the tab and feature of each change, for highlighting", () => {
    const d = empty();
    d.features.added.push({ tab_id: "t1", id: "f2", name: "Fillet 1" });
    d.params.push({ tab_id: "t1", feature_id: "f1", feature_name: "Extrude 1", key: "depth", old: { t: "expr", v: "15 mm" }, new: { t: "expr", v: "30 mm" } });
    const items = changeItems(d, null, label);
    expect(items.map(changeText)).toEqual(["Fillet 1 · added", "Extrude 1 · Depth: 15 mm → 30 mm"]);
    expect(items[0]).toMatchObject({ kind: "add", tabId: "t1", featureId: "f2" });
    expect(items[1]).toMatchObject({ kind: "mod", featureId: "f1", before: "15 mm", after: "30 mm" });
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it("words variables, removals and OpenSCAD sources", () => {
    const d = empty();
    d.features.removed.push({ tab_id: "t1", id: "f9", name: "Chamfer 1" });
    d.variables.push({ tab_id: "t1", tab_name: "Component 1", name: "w", old: null, new: "20 mm" });
    d.scad.push({ tab_id: "t2", tab_name: "main.scad", added_lines: 3, removed_lines: 1, unified: "" });
    const items = changeItems(d, null, label);
    expect(items.map((i) => i.kind)).toEqual(["del", "add", "mod"]);
    expect(changeText(items[1])).toBe("Variable w · in Component 1: none → 20 mm");
    expect(items[2]).toMatchObject({ scad: true, text: "3 lines added, 1 removed" });
    expect(changeCounts(items)).toEqual({ add: 1, del: 1, mod: 1 });
  });

  it("names sections from newer servers generically", () => {
    const d = { ...empty(), widgets: [{ name: "Knob", tab_name: "Component 1", old: null, new: {} }] };
    expect(changeItems(d, null, label).map(changeText)).toEqual(["Widgets Knob · added in Component 1"]);
  });

  it("lists document variables, configurations, typed tabs and data-tab entities (F32)", () => {
    const d: DocDiff = {
      ...empty(),
      doc_variables: [{ name: "hole_pitch", old: "31 mm", new: "32 mm" }],
      configurations: [
        { tab_id: "t1", tab_name: "Axles", configuration: "Long", name: "", old: null, new: "" },
        { tab_id: "t1", tab_name: "Axles", configuration: "Long", name: "len", old: "60 mm", new: "64 mm" },
      ],
      entries: [
        { tab_id: "a1", tab_name: "Assembly 1", tab_type: "assembly", collection: "mates", id: "m1", old: null, new: { id: "m1", name: "J1 base yaw", kind: "revolute", a: "c1", b: "c2" } },
        { tab_id: "b1", tab_name: "BOM 1", tab_type: "bom", collection: "settings", id: "main", old: { currency: "USD" }, new: { currency: "EUR" } },
      ],
    };
    d.tabs.added.push({ id: "dr", name: "Drawing 1", type: "drawing" });
    const items = changeItems(d, null, label);
    expect(items.map(changeText)).toEqual([
      "Document variable hole_pitch: 31 mm → 32 mm",
      "Drawing 1 · tab added (Drawing)",
      "Configuration Long · added in Axles",
      "Configuration Long · len in Axles: 60 mm → 64 mm",
      "Mate J1 base yaw · added (revolute) in Assembly 1",
      "BOM 1 settings · Currency: USD → EUR",
    ]);
    expect(items.map((i) => i.kind)).toEqual(["mod", "add", "add", "mod", "add", "mod"]);
    expect(items[4].tabId).toBe("a1");
  });

  it("tolerates a server without the newer sections", () => {
    const d = empty();
    d.features.added.push({ tab_id: "t1", id: "f2", name: "Fillet 1" });
    expect(changeItems(d, null, label)).toHaveLength(1);
  });
});

describe("the 3D diff's Component (F33)", () => {
  const studio = (id: string, name: string, order: string, expr = "10 mm"): Tab => ({
    id, name, order, kind: { type: "part_studio", variables: {}, features: { f1: { id: "f1", name: "Extrude 1", order: "a", kind: "extrude", params: { depth: { t: "expr", v: expr } }, suppressed: false } } },
  });
  const tabs = [studio("tt", "Turntable", "a"), studio("ua", "Upper Arm", "b"), studio("fa", "Forearm", "c", "#hole_pitch * 2")];

  it("opens on the first Component that changed, not the first studio", () => {
    const d = empty();
    d.variables.push({ tab_id: "ua", tab_name: "Upper Arm", name: "upper_len", old: "200 mm", new: "230 mm" });
    expect(changedStudios(d, tabs)).toEqual(["ua"]);
    expect(defaultStudio(d, tabs)).toBe("ua");
    expect(defaultStudio(d, tabs, "fa")).toBe("fa");
  });

  it("counts Components that read a changed document variable, and nothing for part properties", () => {
    const d = { ...empty(), doc_variables: [{ name: "hole_pitch", old: "31 mm", new: "32 mm" }] };
    expect(changedStudios(d, tabs)).toEqual(["fa"]);
    const props = { ...empty(), entries: [{ tab_id: "ua", collection: "parts", id: "b1", old: null, new: { material: "PLA" } }] };
    expect(changedStudios(props, tabs)).toEqual([]);
    expect(defaultStudio(props, tabs)).toBe("tt");
    expect(defaultStudio(null, [])).toBe("");
  });

  it("includes removed Components in changedStudios (2.27) and fingerprints in diff3d cache key (2.26)", () => {
    const d = empty();
    d.tabs.removed.push({ id: "ua", name: "Upper Arm", type: "part_studio" });
    expect(changedStudios(d, tabs)).toEqual(["ua"]);
    const k1 = keyOf({ docId: "d1", branch: "main", from: "branch:main", to: "branch:feat", tab: "t1", fingerprint: "b1:1:h1|b2:2:h2" });
    const k2 = keyOf({ docId: "d1", branch: "main", from: "branch:main", to: "branch:feat", tab: "t1", fingerprint: "b1:1:h1|b2:3:h3" });
    expect(k1).not.toBe(k2);
  });
});

