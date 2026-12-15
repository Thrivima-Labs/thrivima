/**
 * The core CAD glyph set (plan section 2.4; owner S0), needed by several
 * streams. Glyphs owned by one stream live in that stream's icons/ folder.
 *
 * Three names differ from the plan's labels because Lucide already exports an
 * unrelated icon by that name: Shell is ShellBody, Split is SplitBody and
 * Plane is ReferencePlane (Axis and Point follow as ReferenceAxis and
 * ReferencePoint).
 */
export { BooleanIntersect, BooleanSubtract, BooleanUnion, SplitBody, Transform } from "./body";
export { CustomFeature, ImportedPart, OpenScadFeature } from "./code";
export { CompositeCurve, DerivedPart, FrameMembers, Helix, Pipe, Sketch3d } from "./curves";
export { Coil, Rib, Spring, WrapEmboss } from "./form"; // R7-E
export { AssemblyTab, BomTab, DrawingTab, OpenScadTab, PartStudioTab } from "./elements";
export { CircularPattern, CurvePattern, LinearPattern, Mirror } from "./pattern";
export { Configuration, DefaultGeometry, MateConnector, NewBody, Part, ReferenceAxis, ReferencePlane, ReferencePoint } from "./reference";
export { ConvertToSheetMetal, EdgeFlange, FlatPattern, Fold, Hem, Jog, SheetForm, SheetMetalBase, SketchedBend, Unfold } from "./sheetMetal";
export {
  Chamfer,
  CosmeticThread,
  Draft,
  Extrude,
  ExtrudeCut,
  Fillet,
  Hole,
  Loft,
  Revolve,
  ShellBody,
  Sketch,
  Sweep,
} from "./solid";
export { BoundarySurface, SurfaceExtrude, Thicken } from "./surface";
export { ELEMENT_KIND_ICONS, FEATURE_KIND_ICONS, elementKindIcon, featureKindIcon, type ElementKind, type FeatureKind } from "./catalog";
