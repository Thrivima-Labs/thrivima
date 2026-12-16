/**
 * Physics Simulation tab glyph on the CAD 24×24 grid with two-tone semantics:
 * orbital ring + ground axis neutral, swinging mass and trajectory accent.
 */
import { accent, added, base, circle, createCadIcon } from "../../ui/icons/createCadIcon";

/** Simulation tab: an orbital trajectory ring around a dynamic mass over a ground line. */
export const SimTabIcon = createCadIcon("sim-tab", [
  base("M3 20h18", "M12 4v5", "M6 15a8 5 0 1 1 12 0"),
  added(circle(12, 12, 2.5)),
  accent("M14 14l4 3", circle(18, 17, 1.5)),
]);
