import { describe, expect, it } from "vitest";
import type { Document } from "../doc/types";
import { conflictView, type Conflict } from "./conflicts";
import { dimensionsOf, sketchChange, sketchConflict, asSketch } from "./sketchDiff";
import { groupNotifications, notificationTarget, notificationText, type Notification } from "./notify";

/** An 80 x 50 rectangle (horizontal and vertical sides) with its width and height dimensioned. */
function plate(width: number, height = 50, extra: Record<string, unknown>[] = []) {
  return {
    t: "json",
    v: {
      points: [
        { id: "p1", x: 0, y: 0 },
        { id: "p2", x: width, y: 0 },
        { id: "p3", x: width, y: height },
        { id: "p4", x: 0, y: height },
      ],
      entities: [
        { type: "line", id: "l1", p1: "p1", p2: "p2" },
        { type: "line", id: "l2", p1: "p2", p2: "p3" },
        { type: "line", id: "l3", p1: "p3", p2: "p4" },
        { type: "line", id: "l4", p1: "p4", p2: "p1" },
      ],
      constraints: [
        { type: "horizontal", line: "l1" },
        { type: "vertical", line: "l2" },
        { type: "length", line: "l1", d: width },
        { type: "length", line: "l2", d: height },
        ...extra,
      ],
    },
  };
}

describe("sketch dimensions", () => {
  it("names a rectangle's sides Width and Height", () => {
    const dims = dimensionsOf(asSketch(plate(80))!);
    expect(dims.map((d) => [d.name, d.value])).toEqual([
      ["Width", 80],
      ["Height", 50],
    ]);
  });

  it("lists the dimensions that changed, with units", () => {
    const c = sketchChange(plate(50), plate(60));
    expect(c?.dimensions).toEqual([{ name: "Width", before: "50 mm", after: "60 mm" }]);
    expect(c?.other).toBe("2 points moved");
  });

  it("falls back to entity counts when no dimension changed", () => {
    const before = plate(50);
    const after = plate(50);
    (after.v.entities as unknown[]).push({ type: "circle", id: "c1", center: "p1", r: 3 });
    expect(sketchChange(before, after)).toEqual({ dimensions: [], other: "1 circle added" });
  });

  it("is null for values that are not sketches", () => {
    expect(sketchChange({ t: "expr", v: "1 mm" }, { t: "expr", v: "2 mm" })).toBeNull();
    expect(sketchConflict(null, plate(1), plate(2))).toBeNull();
  });

  it("words a three-way conflict by dimension", () => {
    expect(sketchConflict(plate(50), plate(55), plate(60))).toEqual({ title: "Width", ours: "55 mm", theirs: "60 mm", base: "50 mm" });
    const both = sketchConflict(plate(50, 30), plate(55, 30), plate(50, 40));
    expect(both?.title).toBe("2 dimensions");
    expect(both?.ours).toBe("Width 55 mm · Height 30 mm");
  });
});

describe("a sketch conflict in a review", () => {
  const doc = {
    id: "d",
    name: "Bracket",
    tabs: {
      ps1: {
        id: "ps1",
        name: "Component 1",
        order: "V",
        kind: { type: "part_studio", variables: {}, features: { fsk: { id: "fsk", name: "Sketch 1", order: "V", kind: "sketch", params: {}, suppressed: false } } },
      },
    },
  } as unknown as Document;
  it("reads 'Width · Sketch 1' with each branch's value, never 'Edited geometry'", () => {
    const c: Conflict = { path: "tabs/ps1/features/fsk/params/geometry", kind: "value", description: "", base: plate(50), ours: plate(55), theirs: plate(60) };
    const v = conflictView(c, [doc], { target: "main", source: "thicker-plate" });
    expect(v.title).toBe("Width");
    expect(v.context).toBe("Sketch 1 · Component 1");
    expect([v.ours, v.theirs, v.base]).toEqual(["55 mm", "60 mm", "50 mm"]);
    expect(JSON.stringify(v)).not.toMatch(/Edited geometry/);
  });
});

describe("notifications", () => {
  const n = (kind: string, data: Record<string, unknown>, doc: string | null = "d1", at = 1): Notification => ({
    id: `${kind}-${at}`, kind, actor: { id: "u", name: "Bob Builder" }, document_id: doc, data, created_at: at, read_at: null,
  });
  it("says what happened in words", () => {
    expect(notificationText(n("mention", { excerpt: "@[Ada](user:u1) look" }))).toEqual({ action: "mentioned you", detail: "“@Ada look”" });
    expect(notificationText(n("review_requested", { title: "Thicker plate" })).detail).toBe("“Thicker plate”");
    expect(notificationText(n("share", { role: "editor" })).detail).toBe("You can edit");
  });
  it("deep-links to the item it announces", () => {
    expect(notificationTarget(n("review_approved", { review_id: "r1" }))).toEqual({ link: { docId: "d1", panel: "reviews", reviewId: "r1" } });
    expect(notificationTarget(n("mention", { comment_id: "c1" }))).toEqual({ link: { docId: "d1", panel: "comments", commentId: "c1" } });
    expect(notificationTarget(n("release_released", { release_id: "x" }))).toEqual({ link: { docId: "d1", panel: "releases", releaseId: "x" } });
    expect(notificationTarget(n("org_invite", {}, null))).toEqual({ page: "team" });
  });
  it("groups by document, newest group first", () => {
    const groups = groupNotifications([n("mention", {}, "d1", 1), n("share", { document_name: "Gearbox" }, "d2", 3), n("mention", {}, "d1", 2)], new Map([["d1", "Bracket"]]));
    expect(groups.map((g) => [g.title, g.items.length])).toEqual([
      ["Gearbox", 1],
      ["Bracket", 2],
    ]);
  });
});
