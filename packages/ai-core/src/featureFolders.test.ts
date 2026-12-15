/**
 * Feature folders: the membership rule (the same cases as gc-core folders.rs), filing and unfiling as set_entry
 * ops the real document model applies and undoes, Group by type, and folder columns in the design table.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { designTable, findColumn, planTable } from "./designTable";
import {
  createFolderOp, featureFolders, fileFeaturesOp, folderMembers, folderOf, folderSuppressKey, FOLDERS, groupByTypeOp, plural, renameFolderOp, suppressFoldersOp, ungroupOp,
} from "./featureFolders";
import { docApply, emptyDoc, loadWasm } from "./testing/wasmHost";
import type { Document, Feature, Op, PartStudio } from "./types";

const feat = (id: string, kind: string, order: string): Feature => ({ id, name: id, kind, order, params: {}, suppressed: false });

function studio(): PartStudio {
  const features = [feat("s1", "sketch", "a"), feat("e1", "extrude", "b"), feat("s2", "sketch", "c"), feat("r1", "fillet", "d"), feat("s3", "sketch", "e"), feat("r2", "fillet", "f")];
  return { variables: {}, features: Object.fromEntries(features.map((f) => [f.id, f])) };
}

const ps = (d: Document) => d.tabs.ps1.kind as unknown as PartStudio;
function doc(): Document {
  const d = emptyDoc();
  Object.assign(d.tabs.ps1.kind, studio());
  return d;
}

beforeAll(loadWasm);

describe("membership", () => {
  it("a typed folder collects its kind, filing by hand wins, and bad entries are skipped (folders.rs)", () => {
    const p = studio();
    p.collections = { [FOLDERS]: { a: { name: "Sketches", kind: "sketch", exclude: ["s3"] }, b: { name: "Profile", members: ["s2", "e1", "gone"] }, c: { oops: 1 } } };
    const of = folderOf(p);
    expect(of.get("s1")).toBe("a");
    expect(of.get("s2")).toBe("b");
    expect(of.get("e1")).toBe("b");
    expect(of.has("s3")).toBe(false);
    expect(of.has("r1")).toBe(false);
    expect(of.has("gone")).toBe(false);
    expect(folderMembers(p, "b").map((f) => f.id)).toEqual(["e1", "s2"]);
    expect(Object.keys(featureFolders(p))).toEqual(["a", "b"]);
  });

  it("a feature filed twice belongs to the folder with the smaller id", () => {
    const p = studio();
    p.collections = { [FOLDERS]: { z: { name: "Z", members: ["r1"] }, y: { name: "Y", members: ["r1"] } } };
    expect(folderOf(p).get("r1")).toBe("y");
  });
});

describe("ops on the document", () => {
  it("group by type, file, unfile, rename, suppress and ungroup, each one undoable op", () => {
    let d = doc();
    let n = 0;
    const group = groupByTypeOp(ps(d), "ps1", () => `fd${++n}`, (k) => (k === "sketch" ? "Sketch" : "Fillet"))!;
    d = docApply(d, group);
    expect(Object.values(featureFolders(ps(d))).map((f) => [f.name, f.kind])).toEqual([["Sketches", "sketch"], ["Fillets", "fillet"]]);
    // Nothing left to group: the lone extrude stays loose.
    expect(groupByTypeOp(ps(d), "ps1", () => "x", (k) => k)).toBeNull();

    // A sketch added later joins the typed folder.
    d = docApply(d, { op: "add_feature", tab: "ps1", feature: feat("s4", "sketch", "g") });
    expect(folderOf(ps(d)).get("s4")).toBe("fd1");

    // Taking a sketch out keeps it out of the typed folder.
    d = docApply(d, fileFeaturesOp(ps(d), "ps1", ["s2"], null)!);
    expect(folderOf(ps(d)).has("s2")).toBe(false);
    expect(featureFolders(ps(d)).fd1.exclude).toEqual(["s2"]);

    // Filing it into Fillets by hand, then back into Sketches, clears the exclusion.
    d = docApply(d, fileFeaturesOp(ps(d), "ps1", ["s2", "e1"], "fd2")!);
    expect(folderMembers(ps(d), "fd2").map((f) => f.id)).toEqual(["e1", "s2", "r1", "r2"]);
    d = docApply(d, fileFeaturesOp(ps(d), "ps1", ["s2"], "fd1")!);
    expect(folderOf(ps(d)).get("s2")).toBe("fd1");
    expect(featureFolders(ps(d)).fd1.exclude).toEqual([]);
    expect(featureFolders(ps(d)).fd2.members).toEqual(["e1"]);
    expect(fileFeaturesOp(ps(d), "ps1", ["s2"], "fd1")).toBeNull();

    // A new folder from a selection takes the features out of where they were.
    d = docApply(d, createFolderOp(ps(d), "ps1", "fd3", { name: "Base", members: ["s1", "e1"] }));
    expect(folderMembers(ps(d), "fd3").map((f) => f.id)).toEqual(["s1", "e1"]);
    expect(featureFolders(ps(d)).fd2.members).toEqual([]);

    d = docApply(d, renameFolderOp(ps(d), "ps1", "fd3", " Base sketch ")!);
    expect(featureFolders(ps(d)).fd3.name).toBe("Base sketch");
    expect(renameFolderOp(ps(d), "ps1", "fd3", "  ")).toBeNull();

    const sup = suppressFoldersOp(ps(d), "ps1", ["fd2"], true)!;
    d = docApply(d, sup);
    expect(["r1", "r2"].map((id) => ps(d).features[id].suppressed)).toEqual([true, true]);
    expect(suppressFoldersOp(ps(d), "ps1", ["fd2"], true)).toBeNull();

    d = docApply(d, ungroupOp("ps1", ["fd2"])!);
    expect(featureFolders(ps(d)).fd2).toBeUndefined();
    expect(Object.keys(ps(d).features)).toHaveLength(7);
  });

  it("a folder is a design table column: per configuration, and on the Default row every member", () => {
    let d = doc();
    d = docApply(d, { op: "set_entry", tab: "ps1", collection: FOLDERS, id: "fd", value: { name: "Rounds", kind: "fillet" } });
    const catalog: never[] = [];
    const t0 = designTable(ps(d), catalog);
    const found = findColumn(ps(d), catalog, t0, "Rounds.suppressed");
    expect(found.column).toMatchObject({ key: folderSuppressKey("fd"), kind: "suppression", folder: "fd", base: "false" });
    expect(findColumn(ps(d), catalog, t0, "Rounds.depth").error).toContain("only switch folder Rounds");

    const plan = planTable(ps(d), "ps1", catalog, { rows: { Plain: { "Rounds.suppressed": "suppressed" }, Default: { "Rounds.suppressed": "suppressed" } } }, { unit: "mm", scope: {} });
    expect(plan.errors).toEqual([]);
    const ops = plan.ops as Op[];
    expect(ops).toContainEqual({ op: "set_suppressed", tab: "ps1", feature: "r1", suppressed: true });
    expect(ops).toContainEqual({ op: "set_suppressed", tab: "ps1", feature: "r2", suppressed: true });
    expect(ops.some((o) => o.op === "set_config_value" && o.name === "@folder:fd.suppressed" && o.expr === "true")).toBe(true);
  });

  it("plural names", () => {
    expect(["Sketch", "Fillet", "Linear pattern", "Boss", "Body", "Draft", "Box"].map(plural)).toEqual(["Sketches", "Fillets", "Linear patterns", "Bosses", "Bodies", "Drafts", "Boxes"]);
  });
});
