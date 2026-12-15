/**
 * The document's length unit (gc-core `Document.units`). Geometry, sketch
 * JSON and kernel results are always millimetres; what changes is how a bare
 * number from the model is read ("10" in an inch document is 10 in) and how
 * sketch coordinates are written back to it, so a value the model reads can
 * be fed straight into its next call.
 */
export type LengthUnit = "mm" | "cm" | "m" | "in" | "ft";

const MM_PER: Record<LengthUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const WORDS: Record<LengthUnit, string> = { mm: "millimetres", cm: "centimetres", m: "metres", in: "inches", ft: "feet" };

export const isLengthUnit = (u: unknown): u is LengthUnit => typeof u === "string" && u in MM_PER;

/** The unit of a document (millimetres when it has none, as gc-core defaults). */
export const lengthUnitOf = (doc: { units?: string } | null | undefined): LengthUnit => (isLengthUnit(doc?.units) ? doc!.units : "mm");

export const mmPer = (u: LengthUnit) => MM_PER[u];
export const unitWords = (u: LengthUnit) => WORDS[u];

/** Millimetres as the document unit, rounded for reading. */
export const fromMm = (mm: number, u: LengthUnit) => Math.round((mm / MM_PER[u]) * 1e6) / 1e6;

/** One sentence for prompts and tool results. */
export const unitSentence = (u: LengthUnit) =>
  u === "mm"
    ? "Lengths are millimetres: a number without a unit means mm; angles are degrees."
    : `The document unit is ${WORDS[u]} (${u}): a number without a unit means ${u}, and sketch coordinates are in ${u}; write "10 mm" for millimetres. Results whose names end in _mm, _mm2 or _mm3 are millimetres. Angles are degrees.`;
