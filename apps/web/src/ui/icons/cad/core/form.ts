/**
 * Core CAD glyphs added in Round 7 (R7-E): Rib, Wrap / emboss, Coil and
 * Spring. Original drawings on Lucide's grid; neutral = existing geometry,
 * accent = what the tool creates.
 */
import { accent, added, base, createCadIcon, rect } from "../../createCadIcon";

/** Rib: a triangular web in the inside corner of an L. */
export const Rib = createCadIcon("rib", [
  base("M3 21V3h4v14h14v4z"),
  added("M7 7l10 10H7z"),
  accent("M7 7l10 10"),
]);

/** Wrap / emboss: a raised label on a cylinder. */
export const WrapEmboss = createCadIcon("wrap-emboss", [
  base("M5 5a7 2 0 0 0 14 0a7 2 0 0 0-14 0", "M5 5v14a7 2 0 0 0 14 0V5"),
  added(rect(8.5, 9, 7, 6, 1)),
  accent("M10.5 11h3", "M10.5 13h2"),
]);

/** Coil: a round section wound round an axis, seen from the side. */
export const Coil = createCadIcon("coil", [
  base("M12 2v20"),
  added("M5 5c4-2 10-2 14 0", "M5 10c4-2 10-2 14 0", "M5 15c4-2 10-2 14 0", "M5 20c4-2 10-2 14 0"),
  accent("M19 5c0 2-14 3-14 5", "M19 10c0 2-14 3-14 5", "M19 15c0 2-14 3-14 5"),
]);

/** Spring: a compression spring between two ground ends. */
export const Spring = createCadIcon("spring", [
  base("M6 3h12", "M6 21h12"),
  accent("M8 3l8 3-8 3 8 3-8 3 8 3-8 3"),
]);
