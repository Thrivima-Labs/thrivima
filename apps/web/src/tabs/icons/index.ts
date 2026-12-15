/**
 * Assembly glyphs (plan section 2.4; owner S5): mate types, relations, DOF
 * marks and the assembly tools, on Lucide's 24 px grid with the two-tone rule.
 * The parts a tool works on are neutral; the joint, the motion it leaves and
 * what the tool adds are accent. Original drawings; generic actions (rename,
 * delete, flip, rotate, play) stay Lucide.
 */
import { accent, added, arrow, arrowHead, base, circle, createCadIcon, isoBox, poly, rect } from "../../ui/icons/createCadIcon";

// ---------------------------------------------------------------- mates

/** Fastened: one part bolted onto another; nothing moves. */
export const MateFastened = createCadIcon("dt-mate-fastened", [
  base(rect(2.5, 14, 19, 6.5, 1.5)),
  added(rect(6.5, 7.5, 11, 6.5, 1.5)),
  accent("M9.5 4.5v13", "M8 4.5h3", "M14.5 4.5v13", "M13 4.5h3"),
]);

/** Revolute: a turn about one axis, like a hinge or an axle. */
export const MateRevolute = createCadIcon("dt-mate-revolute", [
  base("M12 2.5v19"),
  accent("M4.5 13.5a7.5 3 0 0 0 15 0", arrowHead(19.5, 13.5, 0, -1, 2.5)),
  added(circle(12, 13.5, 1.5)),
]);

/** Slider: a block that slides along a rail. */
export const MateSlider = createCadIcon("dt-mate-slider", [
  base("M2.5 20h19"),
  added(rect(8, 13, 8, 7, 1.5)),
  accent("M4 7.5h16", arrowHead(20, 7.5, 1, 0, 2.5), arrowHead(4, 7.5, -1, 0, 2.5)),
]);

/** Cylindrical: a turn about an axis and a slide along it. */
export const MateCylindrical = createCadIcon("dt-mate-cylindrical", [
  base("M12 10v11.5"),
  accent(arrow(12, 10, 12, 2.5, 2.5), "M4.5 15.5a7.5 3 0 0 0 15 0", arrowHead(19.5, 15.5, 0, -1, 2.5)),
]);

/** Planar: slides anywhere on a plane and turns about its normal. */
export const MatePlanar = createCadIcon("dt-mate-planar", [
  base(poly([[2.5, 20], [7, 15], [21.5, 15], [17, 20]], true)),
  accent("M5 9.5h14", arrowHead(19, 9.5, 1, 0, 2.5), arrowHead(5, 9.5, -1, 0, 2.5), "M9.5 13 14.5 6", arrowHead(14.5, 6, 5, -7, 2.5), arrowHead(9.5, 13, -5, 7, 2.5)),
]);

/** Ball: a ball in a socket that turns any way about its centre. */
export const MateBall = createCadIcon("dt-mate-ball", [
  base("M3.5 13a8.5 8.5 0 0 0 17 0"),
  added(circle(12, 11, 5)),
  accent("M7 11h10"),
]);

/** Parallel: two parts whose axes keep pointing the same way. */
export const MateParallel = createCadIcon("dt-mate-parallel", [
  base(rect(2.5, 15.5, 8, 6, 1.5), rect(13.5, 15.5, 8, 6, 1.5)),
  accent(arrow(6.5, 15.5, 6.5, 3), arrow(17.5, 15.5, 17.5, 3)),
]);

/** Pin slot: a pin that turns in a slot and slides along it. */
export const MatePinSlot = createCadIcon("dt-mate-pin-slot", [
  base(rect(2.5, 7.5, 19, 9, 4.5)),
  added(circle(7.5, 12, 2.25)),
  accent(arrow(11.5, 12, 18.5, 12, 2.5)),
]);

/** Universal: a cross joint turning about two perpendicular axes. */
export const MateUniversal = createCadIcon("dt-mate-universal", [
  accent("M3.5 12a8.5 3 0 0 0 17 0", "M12 3.5a3 8.5 0 0 1 0 17"),
  added(circle(12, 12, 2)),
]);

/** Tangent: a round part touching a face. */
export const MateTangent = createCadIcon("dt-mate-tangent", [base("M2.5 20.5h19"), added(circle(12, 13, 7.5))]);

/** Coincident: two points brought together. */
export const MateCoincident = createCadIcon("dt-mate-coincident", [base("M4 20 20 4", "M4 4l16 16"), added(circle(12, 12, 3))]);

/** Concentric: two round features that share an axis. */
export const MateConcentric = createCadIcon("dt-mate-concentric", [base(circle(12, 12, 8.5)), added(circle(12, 12, 4))]);

/** Distance: two faces held a set distance apart. */
export const MateDistance = createCadIcon("dt-mate-distance", [
  base("M4 3v18", "M20 3v18"),
  accent("M7 12h10", arrowHead(17, 12, 1, 0, 2.5), arrowHead(7, 12, -1, 0, 2.5)),
]);

/** Angle: two faces held at a set angle. */
export const MateAngle = createCadIcon("dt-mate-angle", [base("M3.5 20h17", "M3.5 20 15 5"), accent("M11.5 20A8 8 0 0 0 8.4 13.7")]);

/** Perpendicular: two parts whose axes stay at right angles. */
export const MatePerpendicular = createCadIcon("dt-mate-perpendicular", [
  base(rect(2.5, 16, 19, 5, 1.5)),
  accent(arrow(12, 16, 12, 3)),
  base("M12 12.5h3.5V16"),
]);

/** Width: a part centred between two walls. */
export const MateWidth = createCadIcon("dt-mate-width", [base("M3.5 3.5v17", "M20.5 3.5v17"), added(rect(9, 7, 6, 10, 1.5)), accent("M5.5 12h2", "M16.5 12h2")]);

// ---------------------------------------------------------------- relations

/** Gear relation: two wheels that turn together. */
export const RelationGear = createCadIcon("dt-relation-gear", [base(circle(8, 12, 5.5), circle(18, 12, 3.75)), accent("M8 9.5v5", "M5.5 12h5")]);

/** Belt or chain relation: two pulleys and the belt round them, turning the same way. */
export const RelationBelt = createCadIcon("dt-relation-belt", [base(circle(7, 12, 3), circle(17.5, 12, 2)), accent("M7 7.5L17.5 8.5", "M7 16.5L17.5 15.5")]);

/** Conveyor belt: a long belt round two drums with a box riding on it. */
export const PathConveyor = createCadIcon("dt-path-conveyor", [
  base(circle(5, 15, 3), circle(19, 15, 3)),
  accent("M5 12h14", "M5 18h14"),
  added(rect(9.5, 5.5, 5, 5, 1)),
]);

/** Chain on rail: a chain of links over a sprocket and along a straight rail. */
export const PathChain = createCadIcon("dt-path-chain", [
  base(circle(6, 12, 4), "M13 19.5h8.5"),
  accent("M6 8h15", "M6 16h15", circle(10, 8, 1), circle(14, 8, 1), circle(18, 8, 1), circle(10, 16, 1), circle(14, 16, 1), circle(18, 16, 1)),
]);

/** Rack and pinion: a wheel that drives a straight rack. */
export const RelationRackPinion = createCadIcon("dt-relation-rack-pinion", [
  base(circle(12, 7.5, 4.5), "M3 15h18"),
  // The arrow's wings reach 2.5 px either side of its shaft; at y 19.5 they stay inside the live area.
  accent("M6 19.5h12", arrowHead(18, 19.5, 1, 0, 2.5), arrowHead(6, 19.5, -1, 0, 2.5)),
]);

/** Screw relation: a turn that moves along the axis by its pitch. */
export const RelationScrew = createCadIcon("dt-relation-screw", [base("M12 2.5v19"), accent(poly([[7, 4], [17, 7], [7, 10], [17, 13], [7, 16], [17, 19]]))]);

/** Linear relation: one slide drives another. */
export const RelationLinear = createCadIcon("dt-relation-linear", [accent(arrow(3, 7.5, 14, 7.5), arrow(10, 16.5, 21, 16.5)), base("M8 9.5v5")]);

// ---------------------------------------------------------------- tools and marks

const insertBox = isoBox(14.5, 9, 7, 6, 6);
/** Insert part: a part arriving in the assembly. */
export const InsertPart = createCadIcon("dt-insert-part", [added(insertBox.outline), base(insertBox.edges), accent(arrow(3, 3, 10, 9.5))]);

const dragBox = isoBox(9, 3, 7, 6, 6);
/** Drag parts: move a part by hand; its mates hold. */
export const DragParts = createCadIcon("dt-drag-parts", [base(dragBox.outline, dragBox.edges), accent(arrow(13, 15, 20.5, 20.5))]);

/** Explode step: parts moved apart along a direction. */
export const ExplodeStep = createCadIcon("dt-explode-step", [base(rect(2.5, 14, 8, 7.5, 1.5)), added(rect(13.5, 2.5, 8, 7.5, 1.5)), accent(arrow(7.5, 12, 12, 7.5))]);

/** One rotational degree of freedom: a turn about an axis. */
export const DofRotation = createCadIcon("dt-dof-rotation", [base(circle(12, 12, 1.5)), accent("M19.5 12a7.5 7.5 0 1 1-2.2-5.3", arrowHead(17.3, 6.7, 1, 1, 3))]);

/** One translational degree of freedom: a slide along a direction. */
export const DofTranslation = createCadIcon("dt-dof-translation", [
  base(circle(12, 12, 1.5)),
  accent("M3.5 12h5.5", "M15 12h5.5", arrowHead(20.5, 12, 1, 0, 3), arrowHead(3.5, 12, -1, 0, 3)),
]);
