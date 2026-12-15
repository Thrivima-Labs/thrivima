/**
 * Where the drawing frame and title block sit on a sheet, as the drawing
 * kernel lays them out (crates/gc-drawing/src/render/frame.rs), so the tab can
 * warn when a view leaves the frame or runs into the title block (DT-23).
 */
import { viewTitle, sizeMm, type Settings, type Sheet } from "./model";
import type { HitBox } from "./picking";

type Box = HitBox["box"];
const ISO = new Set(["a4", "a3", "a2", "a1", "a0"]);

/** Margins (left, bottom, right, top): ISO sheets keep a 20 mm filing margin on the left. */
export function margins(sheet: Sheet): [number, number, number, number] {
  return typeof sheet.size === "string" && ISO.has(sheet.size) ? [20, 10, 10, 10] : [10, 10, 10, 10];
}

/** The drawing frame (the thick border) in sheet mm. */
export function frameRect(sheet: Sheet): Box {
  const [w, h] = sizeMm(sheet);
  const [l, b, r, t] = margins(sheet);
  return [l, b, w - r, h - t];
}

/** The title block in the frame's bottom-right corner. */
export function titleBlockRect(sheet: Sheet, standard: Settings["standard"]): Box {
  const fr = frameRect(sheet);
  const custom = sheet.title_block?.custom;
  const rows = Math.ceil((custom && typeof custom === "object" ? Object.keys(custom).length : 0) / 2);
  const [tw, th] = standard === "ansi" ? [178, 60 + 8 * rows] : [180, 46 + 8 * rows];
  return [fr[2] - tw, fr[1], fr[2], fr[1] + th];
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const inside = (a: Box, b: Box) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];

export interface ViewProblem {
  id: string;
  kind: "outside" | "title_block";
  /** "Front view leaves the frame". */
  message: string;
}

/**
 * Views that leave the frame or cover the title block. `boxes` are the views'
 * drawn extents (lines and labels); a box only grazing an edge by less than
 * `slackMm` (line weight, rounding) is not a problem.
 */
export function viewProblems(sheet: Sheet, standard: Settings["standard"], boxes: readonly HitBox[], slackMm = 0.5): ViewProblem[] {
  const fr = frameRect(sheet);
  const tb = titleBlockRect(sheet, standard);
  const grow = (b: Box, d: number): Box => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
  const out: ViewProblem[] = [];
  for (const v of sheet.views) {
    const hb = boxes.find((b) => b.id === v.id);
    if (!hb) continue;
    const name = viewTitle(v, sheet);
    if (!inside(hb.box, grow(fr, slackMm))) out.push({ id: v.id, kind: "outside", message: `${name} leaves the frame` });
    else if (overlaps(grow(hb.box, -slackMm), tb)) out.push({ id: v.id, kind: "title_block", message: `${name} covers the title block` });
  }
  return out;
}
