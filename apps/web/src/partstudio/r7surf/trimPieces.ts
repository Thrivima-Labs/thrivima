/**
 * R7-A Trim surface: the pieces the rebuild reports (status data) and the
 * pick points that choose them. The dialog's list, a click on the model and
 * an agent's `points` argument all end in the same `keep: "points"` +
 * `points: [[x, y, z], …]` parameters, which the kernel resolves to the
 * piece nearest each point.
 */
import type { ParamValue } from "../../doc/types";

export type Vec3 = [number, number, number];

export interface TrimPiece {
  surface: string;
  piece: number;
  area_mm2: number;
  point_mm: Vec3;
  side: "front" | "back" | "on" | "n/a";
  inside: boolean | null;
  kept: boolean;
}

export function trimPieces(data: unknown): TrimPiece[] {
  const pieces = (data as { pieces?: unknown } | undefined)?.pieces;
  return Array.isArray(pieces) ? (pieces as TrimPiece[]) : [];
}

export function pickPoints(params: Record<string, ParamValue>): Vec3[] {
  const v = params.points;
  return v?.t === "json" && Array.isArray(v.v) ? (v.v as Vec3[]).filter((p) => Array.isArray(p) && p.length === 3) : [];
}

export const keepsByPoints = (params: Record<string, ParamValue>) => {
  const k = params.keep;
  return k?.t === "choice" && (k.v === "points" || k.v === "not_points");
};

const round = (p: Vec3): Vec3 => p.map((x) => Math.round(x * 1e4) / 1e4) as Vec3;

/** A click on the model at `p`: keep that piece too (switching to pick points). */
export function addPickPoint(params: Record<string, ParamValue>, p: Vec3, pieces: readonly TrimPiece[]): Record<string, ParamValue> {
  // Coming from front/back: start from what is kept now, so the click adds to it.
  const base = keepsByPoints(params) ? pickPoints(params) : pieces.filter((x) => x.kept).map((x) => x.point_mm);
  return { keep: { t: "choice", v: keepsByPoints(params) ? (params.keep as { v: string }).v : "points" }, points: { t: "json", v: [...base, round(p)] } };
}

/** The list's checkbox: keep exactly the checked pieces (by their own points). */
export function setPieceKept(pieces: readonly TrimPiece[], index: number, kept: boolean): Record<string, ParamValue> {
  const next = pieces.map((x, i) => (i === index ? kept : x.kept));
  return { keep: { t: "choice", v: "points" }, points: { t: "json", v: pieces.filter((_, i) => next[i]).map((x) => x.point_mm) } };
}

export function pieceLabel(x: TrimPiece, n: number, name: (surface: string) => string): string {
  const where = x.inside === true ? "inside" : x.inside === false ? "outside" : x.side === "front" ? "in front" : x.side === "back" ? "behind" : "";
  return `Piece ${n} of ${name(x.surface)} · ${Math.round(x.area_mm2).toLocaleString()} mm²${where ? ` · ${where}` : ""}`;
}
