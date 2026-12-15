/**
 * Core CAD glyphs: element tab kinds (plan section 2.4), replacing the 8 px
 * colour squares. Each has an accent part, so the tab strip may tint kinds
 * through --icon-accent; the shapes alone tell them apart.
 */
import { accent, added, base, circle, createCadIcon, isoBox, poly, rect } from "../../createCadIcon";

// A part with a pencil beside it: where parts are sketched and modelled. The
// pencil keeps it apart from Part's bare cube and from Assembly's stacked blocks.
const studioPart = isoBox(9, 2.5, 6, 6, 7);

/** Component tab: a part with the pencil it is sketched with. */
export const PartStudioTab = createCadIcon("part-studio-tab", [
  added(studioPart.outline),
  accent(studioPart.edges),
  base(poly([[12.5, 21.5], [13.49, 18.25], [19.87, 11.87], [22.13, 14.13], [15.75, 20.51]], true), "M18.1 13.64 20.36 15.9"),
]);

const plate = isoBox(12, 9, 9, 9, 4);
const block = isoBox(12, 2.5, 4.5, 4.5, 6.5);

/** Assembly tab: a block mated onto a base plate. */
export const AssemblyTab = createCadIcon("assembly-tab", [
  // The plate's back edges run on under the block, so only their outer ends show.
  base(
    poly([block.points.LB, plate.points.LT, plate.points.LB, plate.points.FB, plate.points.RB, plate.points.RT, block.points.RB]),
    plate.edges,
  ),
  added(block.outline),
  accent(block.edges),
]);

/** Drawing tab: a drawing sheet with a view and a title block. */
export const DrawingTab = createCadIcon("drawing-tab", [
  base(rect(2, 4, 20, 16), "M14 20v-4h8"),
  accent(circle(8.5, 11, 3.5)),
]);

/** BOM tab: a bill of materials, item balloons and rows. */
export const BomTab = createCadIcon("bom-tab", [
  added(circle(5, 6, 2), circle(5, 12, 2), circle(5, 18, 2)),
  base("M10 6h11", "M10 12h11", "M10 18h11"),
]);

/** OpenSCAD tab: an OpenSCAD script file. */
export const OpenScadTab = createCadIcon("openscad-tab", [
  base("M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"),
  accent("m10 12.5-2.5 2.5 2.5 2.5", "m14 12.5 2.5 2.5-2.5 2.5"),
]);
