/**
 * CAM glyphs (Manufacture tab), on the CAD grid with the two-tone rule:
 * stock and part neutral, the toolpath accent, removed material dashed.
 * Original drawings; no vendor icon is copied or traced.
 */
import { accent, added, base, circle, createCadIcon, rect, removed } from "../ui/icons/createCadIcon";

/** Manufacture tab: an end mill over a block with its toolpath. */
export const ManufactureTab = createCadIcon("manufacture-tab", [
  base(rect(3, 15, 18, 6), "M10 3h4v7l-2 2-2-2z"),
  accent("M5 13c3-2 11-2 14 0"),
]);

/** Setup: stock box with a work coordinate origin. */
export const CamSetup = createCadIcon("cam-setup", [
  removed(rect(3, 7, 18, 13)),
  accent("M8 15V9", "M8 15h6"),
  added(circle(8, 15, 1.5)),
]);

/** Facing: zig-zag passes over the top of the stock. */
export const CamFacing = createCadIcon("cam-facing", [
  base(rect(3, 13, 18, 8)),
  accent("M3 6h18v3H3v3h18"),
]);

/** 2D contour: a tool path around a profile. */
export const CamContour = createCadIcon("cam-contour", [
  base(rect(7, 7, 10, 10)),
  accent("M5 12V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"),
]);

/** 2D pocket: offset rings inside a pocket. */
export const CamPocket = createCadIcon("cam-pocket", [
  base(rect(3, 3, 18, 18)),
  accent(rect(7, 7, 10, 10), rect(10.5, 10.5, 3, 3)),
]);

/** Adaptive clearing: trochoidal loops along a slot. */
export const CamAdaptive = createCadIcon("cam-adaptive", [
  base("M3 6h18", "M3 18h18"),
  accent("M4 12c0-3 4-3 4 0s-3 3-2 0 4-3 4 0-3 3-2 0 4-3 4 0-3 3-2 0 4-3 4 0"),
]);

/** Drill: a drill point entering a hole. */
export const CamDrill = createCadIcon("cam-drill", [
  base("M3 14h6", "M15 14h6", "M9 14v7", "M15 14v7"),
  accent("M10 3h4v8l-2 3-2-3z"),
]);

/** 2D chamfer: a cone tool on a broken edge. */
export const CamChamfer = createCadIcon("cam-chamfer", [
  base("M3 21V12l3-3h15"),
  accent("M10 3h4v3l-2 3-2-3z"),
]);

/** 3D parallel: raster passes over a curved surface. */
export const CamParallel = createCadIcon("cam-parallel", [
  base("M3 20c4-10 14-10 18 0"),
  accent("M6 4v9", "M10 4v6", "M14 4v6", "M18 4v9"),
]);

/** 3D waterline: level loops around a dome. */
export const CamWaterline = createCadIcon("cam-waterline", [
  base("M3 20c2-12 16-12 18 0"),
  accent("M6 16h12", "M8 12h8"),
]);

/** Simulate: stock with material removed by a pass. */
export const CamSimulate = createCadIcon("cam-simulate", [
  base("M3 11h6v-3h6v3h6v9H3z"),
  removed("M9 8V4h6v4"),
  accent("m10 15 2-1.5 2 1.5-2 1.5z"),
]);

/** Post process: a toolpath becoming a program. */
export const CamPost = createCadIcon("cam-post", [
  base("M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"),
  accent("M8 13h2", "M8 17h6", "M12 13h4"),
]);

/** Tool library: end mills in a rack. */
export const CamToolLibrary = createCadIcon("cam-tool-library", [
  base("M3 21h18"),
  accent("M6 4h3v13H6z", "M11 7h3v10h-3z", "M16 10h3v7h-3z"),
]);

/** Setup sheet: a page listing operations and tools. */
export const CamSetupSheet = createCadIcon("cam-setup-sheet", [
  base(rect(4, 2, 16, 20)),
  accent("M8 7h8", "M8 11h8", "M8 15h5"),
]);
