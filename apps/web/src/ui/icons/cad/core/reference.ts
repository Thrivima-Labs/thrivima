/** Core CAD glyphs: reference geometry and the part tree (plan section 2.4). */
import { accent, added, arrow, base, circle, createCadIcon, ellipse, isoBox, poly, rect, tint } from "../../createCadIcon";

/** Plane: a construction plane. */
export const ReferencePlane = createCadIcon("reference-plane", [added("M7 5h14l-4 14H3z")]);

/** Axis: a construction axis through a cylinder. */
export const ReferenceAxis = createCadIcon("reference-axis", [
  base(ellipse(12, 8, 5, 2), "M7 8v8a5 2 0 0 0 10 0V8"),
  accent("M12 2v20"),
]);

/** Point: a construction point, marked with a crosshair. */
export const ReferencePoint = createCadIcon("reference-point", [
  added(circle(12, 12, 3)),
  base("M12 2v4", "M12 18v4", "M2 12h4", "M18 12h4"),
]);

/** Connector: a coordinate frame that parts are mated by. */
export const MateConnector = createCadIcon("mate-connector", [added(circle(7, 17, 3)), accent(arrow(7, 14, 7, 3), arrow(10, 17, 21, 17))]);

// The three default planes, held apart so they stay separate at 16 px.
const PLANES = [
  poly([[12, 14.5], [18.5, 17.75], [12, 21], [5.5, 17.75]], true),
  poly([[14.5, 10.75], [21, 14], [21, 7.5], [14.5, 4.25]], true),
  poly([[9.5, 10.75], [3, 14], [3, 7.5], [9.5, 4.25]], true),
];

/** Origin and planes: the three default planes around the origin. */
export const DefaultGeometry = createCadIcon("default-geometry", [tint(...PLANES), base(...PLANES)]);

const body = isoBox(12, 3, 9, 9, 9);

/** Part: a solid body. Its tint follows --icon-accent, so a parts list can show each part's colour. */
export const Part = createCadIcon("part", [tint(body.outline), base(body.outline, body.edges)]);

const newBody = isoBox(9.5, 6, 7, 7, 8);

/** New body: a part with a plus, for "New" among a feature's operations. */
export const NewBody = createCadIcon("new-body", [added(newBody.outline), accent(newBody.edges, "M19 2.5v5", "M16.5 5h5")]);

/** Configuration: a table of variants with one row active. */
export const Configuration = createCadIcon("configuration", [
  tint("M3 9.5h18v5H3z"),
  base(rect(3, 4, 18, 16), "M3 9.5h18", "M3 14.5h18", "M9 4v16"),
]);

// R7-G: reference images.
/** Canvas: a picture on a plane (a reference image to sketch over). */
export const ReferenceCanvas = createCadIcon("reference-canvas", [base("M7 5h14l-4 14H3z"), accent("M5.5 16l4.5-5 3 3 2-2 2.5 4", circle(15, 9, 1.5))]);

const decalBox = isoBox(12, 3, 9, 9, 9);
/** Decal: a picture on a face of a part. */
export const Decal = createCadIcon("decal", [base(decalBox.outline, decalBox.edges), accent("M14 15.5l2-3 1.5 1.5 1.5-1.5")]);
