/**
 * Weldment glyphs (R7-C): Trim / extend, End cap, Gusset, Weld bead and the
 * profile library. Original drawings on Lucide's grid; neutral = existing
 * members, accent = what the tool makes, dashed = stock it cuts away.
 */
import { accent, added, base, createCadIcon, rect, removed } from "../../ui/icons/createCadIcon";

/** Trim / extend: a member cut back to the face of the member it meets. */
export const TrimExtend = createCadIcon("weld-trim-extend", [
  base(rect(15, 3, 5, 18, 1)),
  added("M3 9.5h12v5H3z"),
  removed("M20 9.5h2", "M20 14.5h2"),
]);

/** End cap: a plate closing the open end of a tube. */
export const EndCap = createCadIcon("weld-end-cap", [
  base("M3 8h12", "M3 16h12", "M3 10.5h12", "M3 13.5h12"),
  added(rect(15, 5, 4, 14, 1)),
]);

/** Gusset: a triangular plate in the corner of two members. */
export const Gusset = createCadIcon("weld-gusset", [
  base("M4 3v18h17", "M8 3v14h13"),
  added("M8 7v10h10z"),
]);

/** Weld bead: a fillet weld along the joint of two plates. */
export const WeldBead = createCadIcon("weld-bead", [
  base("M3 20h18", "M10 4v16"),
  added("M10 13c-1 1-2 3-3 7h3z", "M10 13c1 1 2 3 3 7h-3z"),
  accent("M6 8l2 2", "M16 8l-2 2"),
]);

/** Profiles: a library of structural sections, a box and an I-beam. */
export const ProfileLibrary = createCadIcon("weld-profiles", [
  base(rect(3, 4, 8, 8, 1), rect(5.5, 6.5, 3, 3, 0.5)),
  added("M13 12h8v2h-3v4h3v2h-8v-2h3v-4h-3z"),
]);
