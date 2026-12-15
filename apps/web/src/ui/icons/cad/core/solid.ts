/**
 * Core CAD glyphs: sketch and solid features (plan section 2.4). Original
 * drawings on Lucide's grid; neutral = existing geometry, accent = what the
 * tool creates, dashed = removed material.
 */
import { accent, added, arrow, arrowHead, base, createCadIcon, ellipse, isoBox, poly, removed, tint } from "../../createCadIcon";

/** Sketch: a pencil drawing a curve. */
export const Sketch = createCadIcon("sketch", [
  base("M10.5 13.5 14.74 12.79 21.11 6.43A2.5 2.5 0 0 0 17.57 2.89L11.21 9.26z", "M18.99 8.55 15.45 5.01"),
  accent("M2 20.5c2.5 0 3-3.5 5-3.5s2 2.5 4 0"),
]);

const prism = isoBox(12, 8, 7.5, 7.5, 6);

/** Extrude: a profile pulled up into a prism. */
export const Extrude = createCadIcon("extrude", [
  added(prism.outline),
  accent(prism.edges, arrow(12, 8, 12, 2, 2.5)),
  base(poly([prism.points.LB, prism.points.FB, prism.points.RB])),
]);

/** Extrude cut: a profile pushed down into a block, removing material. */
export const ExtrudeCut = createCadIcon("extrude-cut", [
  base("M7 9H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V10a1 1 0 0 0-1-1h-3"),
  accent("M7 9v6h10V9", arrow(12, 2, 12, 11.5, 2.5)),
  removed("M7 9h10"),
]);

/** Revolve: an arrow orbiting an axis. */
export const Revolve = createCadIcon("revolve", [base("M12 2v6.5", "M12 17.5V22"), accent(orbit())]);

/** The revolve arrow: 300 degrees of an iso circle round the axis, open behind it, ending in its head. */
/* @__NO_SIDE_EFFECTS__ */
function orbit(): string {
  const at = (deg: number): [number, number] => [12 + 9.5 * Math.cos((deg * Math.PI) / 180), 13 + 4 * Math.sin((deg * Math.PI) / 180)];
  const pts: [number, number][] = [];
  for (let deg = 200; deg >= -100; deg -= 10) pts.push(at(deg));
  const [x, y] = at(-100);
  const t = (-100 * Math.PI) / 180;
  // Travelling towards smaller angles, so the tangent is minus the derivative.
  return poly(pts) + arrowHead(x, y, 9.5 * Math.sin(t), -4 * Math.cos(t));
}

/** Sweep: a profile carried along a curved path into a tube. */
export const Sweep = createCadIcon("sweep", [
  added("M4 14.5A10.5 10.5 0 0 0 14.5 4h7A17.5 17.5 0 0 1 4 21.5z"),
  base(ellipse(4, 18, 2, 3.5)),
  accent(ellipse(18, 4, 3.5, 2)),
]);

/** Loft: a body blended from a square profile to a round one. */
export const Loft = createCadIcon("loft", [
  tint("M8 5h8l4 13-8 4-8-4z"),
  accent("M4 18 8 5", "M20 18 16 5"),
  base(poly([[4, 18], [12, 14], [20, 18], [12, 22]], true), ellipse(12, 5, 4, 2)),
]);

/** Fillet: a sharp edge replaced by a round. */
export const Fillet = createCadIcon("fillet", [
  base("M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6"),
  removed("M11 3h10v10"),
  accent("M11 3a10 10 0 0 1 10 10"),
]);

/** Chamfer: a sharp edge replaced by a bevel. */
export const Chamfer = createCadIcon("chamfer", [
  base("M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6"),
  removed("M11 3h10v10"),
  accent("M11 3l10 10"),
]);

/** Shell: a solid hollowed into thin walls, open at the top. */
export const ShellBody = createCadIcon("shell-body", [
  base("M3 4v15a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V4", "M3 4h4", "M17 4h4"),
  accent("M7 4v11a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V4"),
  removed("M7 4h10"),
]);

/** Draft: side faces tilted about the neutral plane at the base. */
export const Draft = createCadIcon("draft", [removed("M8 5H4v16"), removed("M16 5h4v16"), added("M4 21 8 5h8l4 16"), base("M4 21h16")]);

// The hole is well inside the top face: a larger ellipse runs into the face's edges at 16 px.
const holed = isoBox(12, 5, 10, 10, 6);

/** Hole: a hole drilled into a block. */
export const Hole = createCadIcon("hole", [base(holed.outline, holed.edges), accent(ellipse(12, 10, 4.5, 2.25))]);

/** Cosmetic thread: thread lines drawn on a shaft. */
export const CosmeticThread = createCadIcon("cosmetic-thread", [
  base("M7 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"),
  accent("M7 10l10-3.5", "M7 15l10-3.5", "M7 20l10-3.5"),
]);
