import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import { barSpot, folderLayout } from "./folderLayout";

const f = (id: string, kind: string): Feature => ({ id, name: id, kind, order: id, params: {}, suppressed: false });
const features = [f("s1", "sketch"), f("e1", "extrude"), f("s2", "sketch"), f("e2", "extrude"), f("r1", "fillet")];
const folders = { sk: { name: "Sketches", kind: "sketch" }, empty: { name: "Later" } };
const of = new Map([["s1", "sk"], ["s2", "sk"]]);

describe("feature folder layout", () => {
  it("puts a folder where its first member is, members in rebuild order, empty folders last", () => {
    const items = folderLayout(features, folders, of);
    expect(items.map((it) => (it.type === "feature" ? it.f.id : `[${it.id}: ${it.members.map((m) => `${m.f.id}#${m.i}`).join(" ")}]`))).toEqual([
      "[sk: s1#0 s2#2]",
      "e1",
      "e2",
      "r1",
      "[empty: ]",
    ]);
  });

  it("without folders the rows are the features, as before", () => {
    expect(folderLayout(features, {}, new Map()).map((it) => it.type)).toEqual(["feature", "feature", "feature", "feature", "feature"]);
  });

  it("the rollback bar follows the last feature that rebuilds, into an open folder or after a closed one", () => {
    const items = folderLayout(features, folders, of);
    const open = () => true;
    const shut = () => false;
    expect(barSpot(items, -1, 4, open)).toEqual({ at: "top" });
    expect(barSpot(items, 4, 4, open)).toEqual({ at: "end" });
    expect(barSpot(items, 1, 4, open)).toEqual({ at: "after", key: "feature:e1" });
    expect(barSpot(items, 2, 4, open)).toEqual({ at: "in", folder: "sk", after: "feature:s2" });
    expect(barSpot(items, 2, 4, shut)).toEqual({ at: "after", key: "folder:sk" });
  });
});
