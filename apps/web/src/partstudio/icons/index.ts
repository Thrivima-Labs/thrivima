/**
 * Component glyphs (plan §2.4, owner S2): selection filters, measure, mass
 * properties, isolate, the rollback bar, suppress and insert at the rollback
 * bar. Original drawings on Lucide's grid: neutral strokes are what exists,
 * accent is what the action picks or creates, dashed is what it hides.
 */
import { accent, added, base, circle, createCadIcon, hidden, isoBox, poly, tint } from "../../ui/icons/createCadIcon";

// One small cube for the selection filters, so the five read as a family.
const cube = isoBox(12, 4, 8, 8, 8);
const p = cube.points;

/** Selection filter Auto: a pointer over a cube; whatever is under it. */
export const SelectAuto = createCadIcon("select-auto", [
  base(cube.outline, cube.edges),
  added("M13 12.5 20.5 15.5 17.25 16.75 19.5 20.75 18 21.5 15.75 17.5 13.25 19.75z"),
]);

/** Selection filter Vertex: a cube with one corner picked. */
export const SelectVertex = createCadIcon("select-vertex", [base(cube.outline, cube.edges), added(circle(p.FT[0], p.FT[1], 2.25))]);

/** Selection filter Edge: a cube with one edge picked. */
export const SelectEdge = createCadIcon("select-edge", [base(cube.outline, cube.edges), accent(poly([p.FT, p.FB]))]);

/** Selection filter Face: a cube with its top face picked. */
export const SelectFace = createCadIcon("select-face", [base(cube.outline, cube.edges), added(cube.top)]);

/** Selection filter Body: the whole cube picked. */
export const SelectBody = createCadIcon("select-body", [added(cube.outline), base(cube.edges)]);

/** Measure: a dimension between two extension lines. */
export const Measure = createCadIcon("measure", [
  base("M4 6v12", "M20 6v12", "M3 21h18"),
  accent("M4 12h16", "M7 9.5 4 12l3 2.5", "M17 9.5 20 12l-3 2.5"),
]);

/** Mass properties: the centre-of-mass mark. */
export const MassProperties = createCadIcon("mass-properties", [
  base(circle(12, 12, 8.5)),
  tint("M12 3.5A8.5 8.5 0 0 1 20.5 12H12z", "M12 20.5A8.5 8.5 0 0 1 3.5 12H12z"),
  accent("M12 3.5v17", "M3.5 12h17"),
]);

const lone = isoBox(12, 6.5, 6, 6, 6);

/** Isolate: one part shown, the rest hidden. */
export const Isolate = createCadIcon("isolate", [added(lone.outline), base(lone.edges), hidden("M3 4.5h4", "M17 4.5h4", "M3 20.5h4", "M17 20.5h4")]);

/** Rollback bar: a bar between feature rows. */
export const RollbackBar = createCadIcon("rollback-bar", [base("M4 5h12", "M4 9h9"), accent("M2.5 13h19"), hidden("M4 17.5h12", "M4 21h8")]);

/** Suppress: a feature switched off. */
export const Suppress = createCadIcon("suppress", [hidden(cube.outline), base("M4 20 20 4")]);

/** Insert at rollback: a new feature at the bar. */
export const InsertAtRollback = createCadIcon("insert-at-rollback", [base("M4 4.5h10", "M4 8.5h7"), accent("M2.5 13h11", "M18 9.5v7", "M14.5 13h7"), hidden("M4 18h10")]);
