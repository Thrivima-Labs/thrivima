import { describe, expect, it } from "vitest";
import type { Document } from "../doc/types";
import { conflictView, pathSegments, resolutionsFor, type Conflict } from "./conflicts";
import { anyValueText, humanize, paramText, parseMentions, plainBody, presenceColor } from "./format";
import { batchSummary, fromServer, groupHistory, mergeHistory, type HistoryItem } from "./history";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const doc = {
  id: "d",
  name: "Bracket",
  tabs: {
    ps1: {
      id: "ps1",
      name: "Component 1",
      order: "V",
      kind: {
        type: "part_studio",
        variables: {},
        features: { fmw0a5fcnccbw: { id: "fmw0a5fcnccbw", name: "Extrude 1", order: "V", kind: "extrude", params: {}, suppressed: false } },
      },
    },
  },
} as unknown as Document;

const names = { target: "main", source: "deeper" };
const value = (path: string, base: unknown, ours: unknown, theirs: unknown): Conflict => ({ path, kind: "value", description: "", base, ours, theirs });
const expr = (v: string) => ({ t: "expr", v });

describe("format", () => {
  it("makes keys and values readable", () => {
    expect(humanize("end_type")).toBe("End type");
    expect(paramText(expr("15 mm") as never)).toBe("15 mm");
    expect(paramText({ t: "bool", v: true })).toBe("On");
    expect(paramText({ t: "refs", v: ["a", "b"] })).toBe("2 references");
    expect(paramText({ t: "choice", v: "up_to_next" })).toBe("Up to next");
    expect(anyValueText({ name: "Fastened 1", kind: "fastened" })).toBe("Fastened 1");
    expect(anyValueText(null)).toBe("Not set");
  });

  it("gives each person one presence token", () => {
    const ids = ["01a19fff-b056-7040-ba3c-c94919333801", "01a19fff-b056-7040-ba3c-c94919333802", "u1", "u2", "u3", "u4", "u5", "u6"];
    for (const id of ids) {
      expect(presenceColor(id)).toMatch(/^var\(--presence-[1-8]\)$/);
      expect(presenceColor(id)).toBe(presenceColor(id));
    }
    expect(new Set(ids.map(presenceColor)).size).toBeGreaterThan(2);
  });

  it("turns mention markup into names", () => {
    const body = "@[Bob Builder](user:01a19fff-b056-7040-ba3c-c94919333801) can you check the depth?";
    expect(parseMentions(body)).toEqual([
      { mention: "Bob Builder", userId: "01a19fff-b056-7040-ba3c-c94919333801" },
      { text: " can you check the depth?" },
    ]);
    expect(plainBody(body)).toBe("@Bob Builder can you check the depth?");
    expect(plainBody(body)).not.toMatch(UUID);
    expect(parseMentions("no mentions")).toEqual([{ text: "no mentions" }]);
  });
});

describe("history", () => {
  const item = (seq: number, user: string, minute: number, summary = `change ${seq}`): HistoryItem => ({
    seq, userId: user, userName: user.toUpperCase(), time: minute * 60_000, summary, kind: "do",
  });

  it("prefers the server's record and sorts newest first", () => {
    const live = [{ ...item(3, "ada", 10), userName: "Someone" }, item(4, "ada", 11)];
    const persisted = [item(3, "ada", 9), item(2, "bob", 5)];
    const merged = mergeHistory(persisted, live);
    expect(merged.map((e) => e.seq)).toEqual([4, 3, 2]);
    expect(merged[1].userName).toBe("ADA");
    expect(merged[1].time).toBe(9 * 60_000);
  });

  it("groups consecutive changes by one person within the gap", () => {
    const groups = groupHistory([item(5, "ada", 50), item(4, "ada", 49), item(3, "bob", 40), item(2, "ada", 30), item(1, "ada", 0)]);
    expect(groups.map((g) => [g.userName, g.items.map((i) => i.seq)])).toEqual([
      ["ADA", [5, 4]],
      ["BOB", [3]],
      ["ADA", [2, 1]],
    ]);
    // 31 minutes apart: a new sitting.
    expect(groupHistory([item(2, "ada", 31), item(1, "ada", 0)]).length).toBe(2);
  });

  it("words batches the server calls N changes", () => {
    const names = (_t: string, f: string) => (f === "f1" ? "Sketch 1" : undefined);
    const edit = { op: "batch", ops: [{ op: "set_param", tab: "t", feature: "f1", key: "sketch" }, { op: "set_param", tab: "t", feature: "f1", key: "construction" }] };
    expect(batchSummary(edit, names)).toBe("Edited Sketch 1");
    const add = { op: "batch", ops: [{ op: "add_feature", tab: "t", feature: { name: "Fillet 1" } }, { op: "set_param", tab: "t", feature: "f1" }] };
    expect(batchSummary(add, names)).toBe("Added Fillet 1");
    expect(batchSummary({ op: "set_param" }, names)).toBeNull();
    const tab = (name: string) => ({ op: "create_tab", tab: { id: name, name, order: "z", kind: { type: "bom", collections: {} } } });
    expect(batchSummary({ op: "batch", ops: [tab("Turntable"), tab("Assembly 1"), tab("BOM 1"), { op: "set_doc_variable", name: "p", expr: "1" }] })).toBe("Added Turntable, Assembly 1 and BOM 1; 1 more change");
    expect(batchSummary({ op: "batch", ops: [tab("A"), tab("B")] })).toBe("Added A and B");
    const entry = { seq: 2, user: { id: "u", name: "Ada" }, client: 1, time_ms: 0, kind: "do" as const, undo_of: null, op: edit };
    expect(fromServer({ ...entry, summary: "2 changes" }, names).summary).toBe("Edited Sketch 1");
    expect(fromServer({ ...entry, summary: "Merged branch deeper into main" }, names).summary).toBe("Merged branch deeper into main");
  });

  it("reads gc-server entries", () => {
    expect(fromServer({ seq: 7, user: { id: "u1", name: "Ada" }, client: 2, time_ms: 1000, kind: "undo", undo_of: 6, summary: "Undo" })).toEqual({
      seq: 7, userId: "u1", userName: "Ada", time: 1000, summary: "Undo", kind: "undo", badge: "undo",
    });
  });
});

describe("conflicts", () => {
  it("names a parameter conflict by feature and tab, never by id", () => {
    const c = value("tabs/ps1/features/fmw0a5fcnccbw/params/depth", expr("10 mm"), expr("15 mm"), expr("30 mm"));
    const v = conflictView(c, [doc], names, (kind, key) => (kind === "extrude" && key === "depth" ? "Depth" : key));
    expect(v.title).toBe("Depth");
    expect(v.context).toBe("Extrude 1 · Component 1");
    expect([v.base, v.ours, v.theirs]).toEqual(["10 mm", "15 mm", "30 mm"]);
    expect(v.baseChoosable).toBe(true);
    expect(JSON.stringify(v)).not.toContain("fmw0a5fcnccbw");
    expect(JSON.stringify(v)).not.toContain("ps1");
  });

  it("finds names of deleted entities in the conflict itself", () => {
    const c: Conflict = { path: "tabs/ps1/features/f9", kind: "delete_modify", description: "", base: { name: "Fillet 2", kind: "fillet" }, ours: null, theirs: { name: "Fillet 2", kind: "fillet" } };
    const v = conflictView(c, [doc], names);
    expect(v.title).toBe("Fillet 2");
    expect(v.explanation).toBe("main deleted it; deeper changed it.");
    expect([v.ours, v.theirs]).toEqual(["Deleted", "Kept, with its changes"]);
    expect(v.baseChoosable).toBe(false);
  });

  it("words variables, names, flags and code", () => {
    expect(conflictView(value("tabs/ps1/variables/thickness", "2 mm", "3 mm", "4 mm"), [doc], names).title).toBe("Variable thickness");
    const n = conflictView(value("tabs/ps1/features/fmw0a5fcnccbw/name", "Extrude 1", "Base", "Plate"), [doc], names);
    expect([n.title, n.ours, n.theirs]).toEqual(["Name", "Base", "Plate"]);
    const s = conflictView(value("tabs/ps1/features/fmw0a5fcnccbw/suppressed", false, true, false), [doc], names);
    expect([s.ours, s.theirs]).toEqual(["Suppressed", "Active"]);
    const unknownTab = conflictView(value("tabs/zz~1x/name", "a", "b", "c"), [doc], names);
    expect(unknownTab.context).toBe("a deleted tab");
    expect(pathSegments("tabs/zz~1x~0y/name")).toEqual(["tabs", "zz/x~y", "name"]);
  });

  it("sends ours, theirs or the base value", () => {
    const a = value("tabs/ps1/variables/a", "1", "2", "3");
    const b = value("tabs/ps1/variables/b", expr("1 mm"), expr("2 mm"), expr("3 mm"));
    const c = value("tabs/ps1/variables/c", "1", "2", "3");
    expect(resolutionsFor([a, b, c], { [a.path]: "ours", [b.path]: "base" })).toEqual({ [a.path]: "ours", [b.path]: expr("1 mm") });
  });
});
