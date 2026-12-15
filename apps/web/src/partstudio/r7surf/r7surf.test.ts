/**
 * R7-A surfaces in the Component: trim pick points (the dialog list, a
 * click on the model and the agent's points argument meet in one form),
 * a click on a surface takes the whole surface, and right-click offers the
 * surface tools on surfaces and their open edges.
 */
import { describe, expect, it } from "vitest";
import type { ParamValue } from "../../doc/types";
import { refForField } from "../fieldRefs";
import { acceptsRef, refPrompt } from "../references";
import { addPickPoint, keepsByPoints, pieceLabel, setPieceKept, trimPieces, type TrimPiece } from "./trimPieces";
import { surfaceMenuItems } from "./surfaceMenu";
import type { CommandIndex } from "../commands";
import type { RegenBody } from "../regen";

const pieces: TrimPiece[] = [
  { surface: "w", piece: 0, area_mm2: 314.16, point_mm: [0, 0, 0], side: "n/a", inside: true, kept: true },
  { surface: "w", piece: 1, area_mm2: 3685.84, point_mm: [30, 0, 5], side: "n/a", inside: false, kept: false },
];

describe("trim pieces", () => {
  it("reads the rebuild's pieces and labels them for people", () => {
    expect(trimPieces({ pieces })).toHaveLength(2);
    expect(trimPieces(undefined)).toEqual([]);
    expect(pieceLabel(pieces[1], 2, () => "Wall")).toBe("Piece 2 of Wall · 3,686 mm² · outside");
  });

  it("a ticked piece keeps exactly the ticked pieces, by their points", () => {
    const v = setPieceKept(pieces, 1, true);
    expect(v).toEqual({ keep: { t: "choice", v: "points" }, points: { t: "json", v: [[0, 0, 0], [30, 0, 5]] } });
    expect(setPieceKept(pieces, 0, false).points).toEqual({ t: "json", v: [] });
  });

  it("a click adds to what is kept now, switching front/back to points", () => {
    const front: Record<string, ParamValue> = { keep: { t: "choice", v: "inside" } };
    expect(keepsByPoints(front)).toBe(false);
    const v = addPickPoint(front, [10.123456, 0, 1], pieces);
    expect(v).toEqual({ keep: { t: "choice", v: "points" }, points: { t: "json", v: [[0, 0, 0], [10.1235, 0, 1]] } });
    const again = addPickPoint({ ...front, ...v }, [40, 0, 2], pieces);
    expect((again.points as { v: unknown[] }).v).toHaveLength(3);
    const not = addPickPoint({ keep: { t: "choice", v: "not_points" }, points: { t: "json", v: [] } }, [1, 2, 3], pieces);
    expect(not.keep).toEqual({ t: "choice", v: "not_points" });
  });
});

describe("surface references", () => {
  const bodies = [
    { id: "s1", kind: "surface", faces: [{ ref: "face:s1.surf.0" }] },
    { id: "b1", kind: "solid", faces: [{ ref: "face:b1.top" }] },
  ];
  it("a click on a surface takes the whole surface; a face of a solid stays a face", () => {
    expect(refForField("surfaces", "face:s1.surf.0", bodies)).toBe("body:s1");
    expect(refForField("surfaces", "face:b1.top", bodies)).toBe("face:b1.top");
    expect(acceptsRef("surfaces", "body:s1")).toBe(true);
    expect(acceptsRef("surfaces", "plane:top")).toBe(false);
    expect(refPrompt("surfaces")).toMatch(/surfaces/);
  });
});

describe("surface context menu", () => {
  const cmd = (id: string) => [id, { id, label: id, run: () => {}, group: "feature" }] as const;
  const cmds = new Map([cmd("feature.knit"), cmd("feature.trim"), cmd("feature.offset_surface"), cmd("feature.surface_fillet"), cmd("feature.fill"), cmd("feature.extend_surface")]) as unknown as CommandIndex;
  const body = (id: string, kind: RegenBody["kind"], free: boolean) => ({ id, kind, edges: [{ ref: `edge:${id}.e`, points: new Float32Array(6), free }] }) as unknown as RegenBody;
  const bodies = [body("s1", "surface", true), body("s2", "surface", false), body("b1", "solid", false)];
  const ids = (items: readonly unknown[]) => items.map((i) => (i as { id?: string }).id?.split(":")[0]);
  it("offers knit, trim and offset on surfaces, a fillet between two, and fill or extend on open edges", () => {
    expect(ids(surfaceMenuItems(cmds, bodies, ["body:s1"], ["s1"]))).toEqual(["feature.knit", "feature.trim", "feature.offset_surface"]);
    expect(ids(surfaceMenuItems(cmds, bodies, ["body:s1", "body:s2"], ["s1", "s2"]))).toContain("feature.surface_fillet");
    expect(ids(surfaceMenuItems(cmds, bodies, ["edge:s1.e"], ["s1"]))).toEqual(["feature.fill", "feature.extend_surface"]);
    expect(surfaceMenuItems(cmds, bodies, ["body:b1"], ["b1"])).toEqual([]);
    expect(surfaceMenuItems(cmds, bodies, ["edge:s2.e"], ["s2"])).toEqual([]);
  });
});
