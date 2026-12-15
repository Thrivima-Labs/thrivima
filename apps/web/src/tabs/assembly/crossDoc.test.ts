import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/http";
import { isLinked, latestVersion, linkedUses, linkProblemOf, partSourceKey, relinked, versionLabel, versionRef, type PartSource } from "./crossDoc";

const own: PartSource = { document: "d1", tab: "ps", part: "b" };
const pinned = { document: "lib", tab: "t9", part: "b", version: "v1", document_name: "Library" };
const workspace = { document: "lib", tab: "t9", part: "b", version: null, document_name: "Library" };

describe("cross-document instances", () => {
  it("links only sources that carry a version key, so a copied document keeps reading its own tabs", () => {
    expect(isLinked(own)).toBe(false);
    expect(isLinked({ ...own, document: "someOtherDocCopiedFrom" })).toBe(false);
    expect(isLinked(pinned)).toBe(true);
    expect(isLinked(workspace)).toBe(true);
  });

  it("keys this document's parts as before and linked parts by document and version", () => {
    expect(partSourceKey(own)).toBe("ps");
    expect(partSourceKey({ ...own, configuration: "M3" })).toBe("ps\u0001M3");
    expect(partSourceKey(pinned)).toBe("x:lib@v1/t9");
    expect(partSourceKey(workspace)).toBe("x:lib@workspace/t9");
    expect(versionRef("v1")).toBe("version:v1");
    expect(versionRef(null)).toBeUndefined();
  });

  it("says no access for a document the server will not show, missing for a gone tab or version", () => {
    expect(linkProblemOf(new ApiError(404, "document not found"))).toBe("no-access");
    expect(linkProblemOf(new ApiError(404, "tab `t9` not found"))).toBe("missing");
    expect(linkProblemOf(new ApiError(404, "version not found"))).toBe("missing");
    expect(linkProblemOf(new Error("network"))).toBe("failed");
  });

  it("lists the linked documents with the versions their instances pin, and re-pins them", () => {
    const insts = [{ id: "i1", source: own }, { id: "i2", source: pinned }, { id: "i3", source: pinned }, { id: "i4", source: workspace }];
    expect(linkedUses(insts)).toEqual([{ document: "lib", name: "Library", instances: ["i2", "i3", "i4"], versions: [{ version: "v1", count: 2 }, { version: null, count: 1 }] }]);
    const moved = relinked(insts, "lib", "v2");
    expect(moved.map((i) => [i.id, i.source.version])).toEqual([["i2", "v2"], ["i3", "v2"], ["i4", "v2"]]);
    expect(relinked(insts, "lib", null).map((i) => i.id)).toEqual(["i2", "i3"]);
  });

  it("names versions, the latest one and the workspace", () => {
    const vs = [{ id: "v1", name: "V1", created_at: 10 }, { id: "v2", name: "V2", created_at: 20 }];
    expect(latestVersion(vs)?.id).toBe("v2");
    expect(latestVersion([])).toBeNull();
    expect(versionLabel(vs, "v2")).toBe("V2 (latest)");
    expect(versionLabel(vs, "v1")).toBe("V1");
    expect(versionLabel(vs, null)).toMatch(/^Workspace/);
    expect(versionLabel(vs, "gone")).toMatch(/no longer exists/);
  });
});

describe("the rebuild key", () => {
  it("leaves out a Component's collections, so a material or a name rebuilds nothing", async () => {
    const { geometryKind } = await import("./crossDoc");
    const a = { type: "part_studio", features: { f: 1 }, variables: { x: "1" }, collections: { parts: { b: { material: "PLA" } } } };
    expect(JSON.stringify(geometryKind(a))).toBe(JSON.stringify(geometryKind({ ...a, collections: { parts: { b: { material: "Steel" } } } })));
    expect(geometryKind(a)).toEqual({ type: "part_studio", features: { f: 1 }, variables: { x: "1" } });
    expect(geometryKind(undefined)).toBeUndefined();
  });
});

describe("one instance's source: repin, relink, and what can go wrong", () => {
  const vs = [{ id: "v1", name: "V1", created_at: 10 }, { id: "v2", name: "V2", created_at: 20 }];
  const inst = { id: "i2", name: "Bracket", transform: [1], source: pinned as PartSource };

  it("says what the instance follows and whether a newer version exists", async () => {
    const { sourceState } = await import("./crossDoc");
    expect(sourceState(own, vs)).toMatchObject({ kind: "own", updateAvailable: false });
    expect(sourceState(pinned, vs)).toMatchObject({ kind: "version", label: "Pinned to version V1", updateAvailable: true, latest: { id: "v2" } });
    expect(sourceState({ ...pinned, version: "v2" }, vs)).toMatchObject({ updateAvailable: false });
    expect(sourceState({ ...pinned, version: "gone" }, vs)).toMatchObject({ label: "Pinned to version (no longer listed)", updateAvailable: true });
    expect(sourceState(workspace, vs)).toMatchObject({ kind: "workspace", label: "Following the workspace", updateAvailable: false });
    expect(sourceState({ ...pinned, version: "branch:exp" }, vs)).toMatchObject({ kind: "branch", label: "Following branch exp" });
    expect(sourceState(pinned, null)).toMatchObject({ updateAvailable: false });
  });

  it("repins one instance (and only its source), and follows a branch by name", async () => {
    const { repinned, branchOfPin } = await import("./crossDoc");
    expect(repinned(inst, "v2")).toEqual({ ...inst, source: { ...pinned, version: "v2" } });
    expect(repinned(inst, null).source.version).toBeNull();
    expect(isLinked(repinned(inst, null).source)).toBe(true);
    const b = repinned(inst, "branch:exp");
    expect(branchOfPin(b.source.version)).toBe("exp");
    expect(versionRef(b.source.version)).toBeUndefined();
    expect(partSourceKey(b.source)).toBe("x:lib@branch:exp/t9");
    expect(versionLabel(vs, "branch:exp")).toMatch(/^Branch exp/);
  });

  it("relinks to another document's part, or back to this document's (no version key)", async () => {
    const { relinkedTo } = await import("./crossDoc");
    const other = relinkedTo(inst, { document: "lib2", tab: "t1", part: "p7", version: "w3", document_name: "Library 2", own: false });
    expect(other.source).toEqual({ document: "lib2", tab: "t1", part: "p7", configuration: null, version: "w3", document_name: "Library 2" });
    const home = relinkedTo(inst, { document: "d1", tab: "ps", part: "b", version: "ignored", own: true });
    expect(isLinked(home.source)).toBe(false);
    expect("version" in home.source).toBe(false);
    expect(home.transform).toBe(inst.transform);
  });

  it("refuses a switch to a version without the part, or a document the user cannot read", async () => {
    const { switchProblem } = await import("./crossDoc");
    const ok = { bodies: [{ id: "b", name: "Bracket" }], features: {}, planes: {} } as never;
    expect(switchProblem(ok, "b", "Library", "V2")).toBeNull();
    const gone = switchProblem({ bodies: [{ id: "c", name: "Cover" }], features: {}, planes: {} } as never, "b", "Library", "V2");
    expect(gone).toMatchObject({ kind: "missing-part", parts: ["Cover"] });
    expect(gone!.message).toMatch(/not in V2 of “Library”; that version has Cover/);
    expect(switchProblem({ bodies: [], features: {}, linkProblem: "no-access" } as never, "b", "Library", "V2")).toMatchObject({ kind: "no-access" });
    expect(switchProblem({ bodies: [], features: {}, linkProblem: "missing" } as never, "b", "Library", "V2")).toMatchObject({ kind: "missing-part" });
    expect(switchProblem({ bodies: [], features: {}, linkProblem: "failed", message: "boom" } as never, "b", "Library", "V2")).toMatchObject({ kind: "failed", message: "boom" });
  });

  it("notices a size change and names the mates the solver no longer satisfies", async () => {
    const { sizeChange, matesAtFault } = await import("./crossDoc");
    expect(sizeChange({ min: [0, 0, 0], max: [40, 20, 10] }, { min: [5, 0, 0], max: [45, 20, 10] })).toBeNull();
    expect(sizeChange({ min: [0, 0, 0], max: [40, 20, 10] }, { min: [0, 0, 0], max: [40, 20, 25] })).toEqual({ before: [40, 20, 10], after: [40, 20, 25] });
    expect(sizeChange(null, { min: [0, 0, 0], max: [1, 1, 1] })).toBeNull();
    const mates = [
      { id: "m1", name: "Fastened 1", a: "c1", b: "c2" },
      { id: "m2", name: "Revolute 1", a: "c3", b: "c4" },
      { id: "m3", name: "Slider 1", a: "c1", b: "c4", suppressed: true },
    ];
    const connectors = { c1: { instance: "i2" }, c2: { instance: "i1" }, c3: { instance: "i5" }, c4: { instance: "i1" } };
    const st: Record<string, string> = { m1: "unsatisfied", m2: "unsatisfied", m3: "unsatisfied" };
    expect(matesAtFault("i2", mates, connectors, (m) => st[m])).toEqual(["Fastened 1"]);
    expect(matesAtFault("i2", mates, connectors, () => "satisfied")).toEqual([]);
  });
});
