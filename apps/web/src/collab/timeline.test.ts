import { describe, expect, it } from "vitest";
import type { Version } from "../api/types";
import { groupHistory, type HistoryItem } from "./history";
import { changeBadge, withVersions } from "./timeline";

const item = (seq: number, summary = `Change ${seq}`, user = "u1"): HistoryItem => ({ seq, userId: user, userName: user, time: 1_000_000 + seq * 1000, summary, kind: "do" });
const version = (name: string, seq: number, branch = "main"): Version => ({ id: name, name, description: "", branch_name: branch, seq, created_at: seq, created_by: { id: "u1", name: "Ada" } });

describe("changeBadge", () => {
  it("reads the op when there is one", () => {
    expect(changeBadge(item(1), { op: "add_feature", tab: "t", feature: {} })).toBe("add");
    expect(changeBadge(item(1), { op: "batch", ops: [{ op: "delete_feature" }, { op: "set_variable", expr: null }] })).toBe("del");
    expect(changeBadge(item(1), { op: "set_param", value: { t: "expr", v: "3" } })).toBe("mod");
    // A rename is a removal and an addition: a change.
    expect(changeBadge(item(1), { op: "batch", ops: [{ op: "set_doc_variable", expr: null }, { op: "set_doc_variable", expr: "1" }] })).toBe("mod");
  });
  it("names undo, redo, merges and restores before anything else", () => {
    expect(changeBadge({ ...item(1), kind: "undo" }, { op: "add_feature" })).toBe("undo");
    expect(changeBadge({ ...item(1), kind: "redo" })).toBe("redo");
    expect(changeBadge(item(1, "Merged branch wide into main"), { op: "batch", ops: [] })).toBe("merge");
    expect(changeBadge(item(1, "Restored V1"), { op: "batch", ops: [{ op: "add_feature" }] })).toBe("restore");
  });
  it("falls back to the words of a live change", () => {
    expect(changeBadge(item(1, "Added Extrude 1"))).toBe("add");
    expect(changeBadge(item(1, "Deleted Fillet 1"))).toBe("del");
    expect(changeBadge(item(1, "Extrude 1: depth 10 mm → 20 mm"))).toBe("mod");
  });
});

describe("withVersions", () => {
  const items = [item(5), item(4), item(3), item(2), item(1)];
  const groups = groupHistory(items);

  it("puts a version just above the change it was saved after, splitting the group", () => {
    const t = withVersions(groups, [version("V1", 3), version("Other", 4, "wide")], "main", true);
    expect(t.map((e) => (e.t === "version" ? e.version.name : e.group.items.map((i) => i.seq).join(",")))).toEqual(["5,4", "V1", "3,2,1"]);
    expect(new Set(t.flatMap((e) => (e.t === "group" ? [e.group.key] : []))).size).toBe(2);
  });

  it("puts a version saved at the head on top, and the newest version first", () => {
    const t = withVersions(groups, [version("V1", 5), { ...version("V2", 5), created_at: 9 }], "main", true);
    expect(t[0]).toMatchObject({ t: "version", version: { name: "V2" } });
    expect(t[1]).toMatchObject({ t: "version", version: { name: "V1" } });
  });

  it("keeps a version older than the loaded page for later, unless the list is complete", () => {
    const page = groupHistory([item(5), item(4)]);
    expect(withVersions(page, [version("V0", 1)], "main", false).some((e) => e.t === "version")).toBe(false);
    expect(withVersions(page, [version("V0", 0)], "main", true).at(-1)).toMatchObject({ t: "version" });
  });

  it("matches by branch_id and ignores deleted-branch versions with a reused name", () => {
    const t = withVersions(
      groups,
      [
        { ...version("Old", 3, "feat"), branch_id: "b-old", branch_deleted: true },
        { ...version("Live", 2, "feat"), branch_id: "b-new" },
      ],
      "feat",
      true,
      "b-new",
    );
    expect(t.filter((e) => e.t === "version").map((e) => (e.t === "version" ? e.version.name : ""))).toEqual(["Live"]);
  });
});
