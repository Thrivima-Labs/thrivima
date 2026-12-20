/** Canvas ideation tab glyph on the CAD 24×24 grid. */
import { accent, base, circle, createCadIcon } from "../../ui/icons/createCadIcon";

export const CanvasTabIcon = createCadIcon("canvas-tab", [
  base("M4 5h16v14H4z"),
  accent("M7 15c2-4 4-4 6 0s3 1 4-2", "M15 8l3-3", circle(8, 9, 1.5)),
]);
