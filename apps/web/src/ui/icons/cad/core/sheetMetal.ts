/**
 * Core CAD glyphs: sheet metal (plan section 2.4). Drawn as side views, where
 * a sheet is a band of constant thickness and a bend keeps it.
 */
import { added, base, createCadIcon, hidden, removed } from "../../createCadIcon";

// A Z rather than the flange's L, so the two differ in shape and not only in colour.
/** Sheet-metal base: a sheet bent twice into a Z, started from a sketch. */
export const SheetMetalBase = createCadIcon("sheet-metal-base", [added("M2 3h6a5 5 0 0 1 5 5v8a1 1 0 0 0 1 1h8v4h-8a5 5 0 0 1-5-5V8a1 1 0 0 0-1-1H2z")]);

/** Edge flange: a flange bent up from the edge of an existing sheet. */
export const EdgeFlange = createCadIcon("edge-flange", [base("M9 17h12v4H9"), added("M9 21H8a5 5 0 0 1-5-5V3h4v12a1 1 0 0 0 1 1h1z")]);

/** Hem: the edge of a sheet folded back on itself. */
export const Hem = createCadIcon("hem", [
  base("M15 17H3a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h12"),
  added("M15 21a6 6 0 0 0 0-12H9a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h6a2 2 0 0 1 0 4z"),
]);

// R7-B: the sheet-metal tools beyond base, flange and hem.

/** Sketched bend: a flat sheet folded up along a line drawn on it. */
export const SketchedBend = createCadIcon("sketched-bend", [
  base("M13 16h9v4H13"),
  added("M13 20h-2.2a6 6 0 0 1-4.24-1.76L2.4 14.1l2.83-2.83 4.14 4.14a2 2 0 0 0 1.43.59H13z"),
]);

/** Jog: a step of two opposite bends that offsets the rest of the sheet. */
export const Jog = createCadIcon("jog", [base("M2 17h5v4H2"), added("M7 21h2a3 3 0 0 0 3-3v-6a1 1 0 0 1 1-1h9V7h-9a5 5 0 0 0-5 5v4a1 1 0 0 1-1 1H7")]);

/** Convert to sheet metal: a shelled box whose sharp corners become bends. */
export const ConvertToSheetMetal = createCadIcon("convert-sheet-metal", [base("M3 5v14h18V5"), added("M3 5v11a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V5")]);

/** Unfold: a flange laid flat. */
export const Unfold = createCadIcon("unfold", [base("M2 17h8v4H2"), removed("M10 17V5h4v12"), added("M10 17h12v4H10")]);

/** Fold: a flat end folded back up. */
export const Fold = createCadIcon("fold", [base("M2 17h8v4H2"), removed("M14 17h8v4h-8"), added("M10 21V5h4v16")]);

/** Sheet form: a louvered vent or bent tab stamped in a sheet. */
export const SheetForm = createCadIcon("sheet-form", [
  base("M2 16h4v4H2", "M22 16h-4v4h4"),
  added("M6 16L18 8v4L6 20z"),
]);

/** Flat pattern: the unfolded outline with its bend lines. */
export const FlatPattern = createCadIcon("flat-pattern", [base("M8 3h8v5h5v8h-5v5H8v-5H3V8h5z"), hidden("M8 8h8", "M8 16h8", "M8 8v8", "M16 8v8")]);
