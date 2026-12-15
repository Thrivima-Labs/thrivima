/**
 * The sign-in page's three chapters: what each says, and the steps its model
 * goes through as the reader scrolls. The DOM lists the steps; the 3D part
 * (scenes/Bracket) and its drawing (PartDrawing) reach the same steps at the
 * same scroll positions, so the list and the model never disagree.
 */
import { BASE, BORE, HOLES, HOUSING_WIDTH, massProperties, OVERALL, pocketOutline, shoelace, STEEL } from "./bracket";

export interface Step {
  label: string;
  value: string;
  /** Where in its chapter (0–1) the step happens. */
  at: number;
}

export interface Chapter {
  id: string;
  n: string;
  title: string;
  text: string;
  steps: Step[];
}

const v1 = massProperties("v1");
/** What the branch's slot takes out, in kg. */
export const SLOT_KG = (shoelace(pocketOutline()).area * HOUSING_WIDTH * STEEL) / 1000;

/** What the reader "asks" for in chapter 01. */
export const PROMPT = "A pillow block for a 40 mm shaft, four M10 mounting holes, in steel.";

export const CHAPTERS: Chapter[] = [
  {
    id: "ai",
    n: "01",
    title: "AI-Native CAD",
    text: "Describe a part in plain words. Thrivima writes it as a feature tree you can open, edit and rebuild, one step at a time.",
    steps: [
      { label: "Sketch 1", value: `Base, ${BASE.length} × ${BASE.width}`, at: 0.12 },
      { label: "Extrude 1", value: `${BASE.thickness} mm`, at: 0.26 },
      { label: "Extrude 2", value: `Housing, ${HOUSING_WIDTH} mm`, at: 0.4 },
      { label: "Hole 1", value: `Ø${BORE} through`, at: 0.56 },
      { label: "Hole pattern 1", value: `4 × Ø${HOLES.d}`, at: 0.7 },
      { label: "Ribs", value: "2, mirrored", at: 0.84 },
    ],
  },
  {
    id: "engineering",
    n: "02",
    title: "Intelligent Engineering",
    text: "Dimensions, sections and mass properties come from the model itself, so every check is current the moment the design changes.",
    steps: [
      { label: "Overall size", value: `${OVERALL[0]} × ${OVERALL[2]} × ${OVERALL[1]} mm`, at: 0.06 },
      { label: "Bore", value: `Ø${BORE} H7`, at: 0.26 },
      { label: "Mounting holes", value: `4 × Ø${HOLES.d} on ${HOLES.pitchX} × ${HOLES.pitchZ}`, at: 0.44 },
      { label: "Section A–A", value: "Through the bore", at: 0.62 },
      { label: "Mass", value: `${v1.mass.toFixed(2)} kg in steel`, at: 0.8 },
      { label: "Centre of mass", value: `${v1.com[1].toFixed(1)} mm above the base`, at: 0.88 },
    ],
  },
  {
    id: "collaboration",
    n: "03",
    title: "Collaborative Design",
    text: "Branch a design, change it in parallel, compare the versions in 3D and merge, with everyone working in the same model.",
    steps: [
      { label: "Pillow block", value: "main", at: 0.04 },
      { label: "Slot under the bore", value: `Anika on lighter-housing, −${SLOT_KG.toFixed(2)} kg`, at: 0.22 },
      { label: "Grease nipple", value: "Leo on main", at: 0.42 },
      { label: "Review approved", value: "Leo approved lighter-housing", at: 0.62 },
      { label: "Merged into main", value: "lighter-housing", at: 0.8 },
    ],
  },
];

/** Which lane of chapter 03's history each step sits on: 0 main, 1 the branch. */
export const LANES = [0, 1, 0, 1, 0] as const;

/** The last step reached at `local` (0–1) through chapter `c`, or −1 before the first. */
export function stepAt(c: number, local: number): number {
  const steps = CHAPTERS[c]?.steps ?? [];
  let i = -1;
  while (i + 1 < steps.length && steps[i + 1].at <= local) i++;
  return i;
}

/** Where step `i` of chapter `c` happens, for the 3D part. */
export const at = (c: number, i: number) => CHAPTERS[c].steps[i].at;
