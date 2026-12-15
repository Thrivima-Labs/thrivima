/**
 * R7-D glyphs: direct editing (Delete, Move, Offset and Replace face, Press
 * pull) and Dome. Same conventions as solid.ts: neutral = existing geometry,
 * accent = the edited face, dashed = what goes away.
 */
import { accent, added, arrow, base, createCadIcon, doubleArrow, removed } from "../../createCadIcon";

/** Delete face: a fillet taken out, the corner healed sharp. */
export const DeleteFace = createCadIcon("delete-face", [
  base("M3 9v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V3H9"),
  removed("M3 9a6 6 0 0 1 6-6"),
  accent("M3 9V3h6"),
]);

/** Offset face: the top face pushed out along its normal. */
export const OffsetFace = createCadIcon("offset-face", [
  base("M3 13v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6"),
  removed("M3 13h18"),
  added("M3 13V8h18v5"),
  accent("M3 8h18", arrow(12, 12, 12, 2.5, 2.5)),
]);

/** Move face: a side face slid sideways, the part following it. */
export const MoveFace = createCadIcon("move-face", [
  base("M11 9H3v12h8"),
  added("M11 9h7v12h-7z"),
  accent("M18 9v12", arrow(9, 4.5, 20, 4.5, 2.5)),
]);

/** Replace face: a flat top replaced by a curved surface. */
export const ReplaceFace = createCadIcon("replace-face", [
  base("M3 12v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"),
  removed("M3 12h18"),
  accent("M3 12C8 4 16 4 21 12"),
]);

/** Dome: a cap raised on a flat face. */
export const Dome = createCadIcon("dome", [
  base("M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"),
  added("M3 14a9 9 0 0 1 18 0z"),
  accent("M3 14a9 9 0 0 1 18 0"),
]);

/** Deform: a flat top pushed into a smooth bump by its cage handles (two dots on the new surface). */
export const Deform = createCadIcon("deform", [
  base("M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"),
  removed("M3 14h18"),
  accent("M3 14c3 0 4-7 9-7s6 7 9 7", "M8.5 8.6a1.4 1.4 0 1 0 0.01 0", "M15.5 8.6a1.4 1.4 0 1 0 0.01 0"),
]);

/** Press pull: a face pushed or pulled, the arrow both ways. */
export const PressPull = createCadIcon("press-pull", [
  base("M3 12v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"),
  accent("M3 12h18", doubleArrow(12, 2.5, 12, 10, 2.5)),
]);
