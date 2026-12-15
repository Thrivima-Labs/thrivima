import { describe, expect, it } from "vitest";
import { byItem, type Candidate, checkRows, cmpRevision, nextRevision, pastOf, type RevisionEntry } from "./releaseModel";

const rev = (over: Partial<RevisionEntry>): RevisionEntry => ({
  item_key: "t1",
  tab_id: "t1",
  part_id: null,
  part_number: "GC-1",
  revision: "A",
  state: "released",
  release_id: "r1",
  release_title: "First",
  version_id: "v1",
  created_by: { id: "u", name: "Ada" },
  created_at: 1,
  released_at: 1,
  obsoleted_at: null,
  ...over,
});
const cands: Candidate[] = [
  { key: "t1", tabId: "t1", partId: null, name: "Component 1", kind: "part_studio" },
  { key: "t1/b1", tabId: "t1", partId: "b1", name: "Bracket", parent: "Component 1", kind: "part" },
  { key: "t2", tabId: "t2", partId: null, name: "Assembly 1", kind: "assembly" },
];
const pick = (partNumber = "", revision = "") => ({ on: true, partNumber, revision });

describe("revisions", () => {
  it("count like gc-server: A … Z, AA, then BA after AZ", () => {
    expect(nextRevision(null)).toBe("A");
    expect(nextRevision("A")).toBe("B");
    expect(nextRevision("Z")).toBe("AA");
    expect(nextRevision("AZ")).toBe("BA");
    expect(nextRevision("ZZ")).toBe("AAA");
    expect(nextRevision("1.2")).toBe("A");
    expect(["AA", "B", "Z"].sort(cmpRevision)).toEqual(["B", "Z", "AA"]);
  });

  it("excludes rejected revisions from next and used while keeping them in history (2.14)", () => {
    const h = [rev({ revision: "A" }), rev({ revision: "B", state: "rejected", created_at: 2, release_id: "r2" })];
    const p = pastOf("t1", h);
    expect(p.next).toBe("B");
    expect(p.used.has("B")).toBe(false);
    expect(p.used.has("A")).toBe(true);
    expect(p.revisions.map((r) => r.revision)).toEqual(["B", "A"]);
    expect(p.current?.revision).toBe("A");
    expect(p.last?.revision).toBe("B");
    expect(checkRows(cands, { t1: pick("GC-1", "B") }, h, "v2")).toEqual({});
  });
});

describe("checkRows", () => {
  it("warns when the current revision came from the same version", () => {
    const c = checkRows(cands, { t1: pick("GC-1") }, [rev({})], "v1");
    expect(c.t1.warning).toBe("Rev A is already released from this version; this makes Rev B of the same geometry");
  });

  it("refuses a part number twice, a used revision and a bad one", () => {
    expect(checkRows(cands, { t1: pick("X"), t2: pick("x") }, [], null).t2.error).toBe("x is used twice in this release");
    expect(checkRows(cands, { t1: pick("", "A") }, [rev({})], null).t1.error).toBe("Revision A already exists for this item");
    expect(checkRows(cands, { t1: pick("", "A B") }, [], null).t1.error).toMatch(/1–20 letters/);
  });

  it("refuses a tab and one of its parts together", () => {
    expect(checkRows(cands, { t1: pick(), "t1/b1": pick() }, [], null)["t1/b1"].error).toBe("Component 1 is released as a whole too; choose one");
  });

  it("warns about a part number that belongs to another item", () => {
    expect(checkRows(cands, { t2: pick("GC-1") }, [rev({})], "v2").t2.warning).toBe("GC-1 was used for Component 1");
  });

  it("is quiet for a clean release", () => {
    expect(checkRows(cands, { t1: pick("GC-1"), t2: { on: false, partNumber: "", revision: "" } }, [rev({})], "v2")).toEqual({});
  });
});

describe("byItem", () => {
  it("groups revisions per item, newest first, with the current one", () => {
    const g = byItem([rev({}), rev({ revision: "B", created_at: 5, release_id: "r2", state: "pending" }), rev({ item_key: "t2", tab_id: "t2", created_at: 3 })]);
    expect(g.map((x) => x.key)).toEqual(["t1", "t2"]);
    expect(g[0].revisions.map((r) => r.revision)).toEqual(["B", "A"]);
    expect(g[0].current?.revision).toBe("A");
  });
});
