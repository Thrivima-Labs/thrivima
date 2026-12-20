/**
 * Glyphs for the feature catalogue kinds (gc-core `features::catalog`, read by
 * partstudio/catalog.ts) and for the element tab kinds (doc TabKind["type"]).
 * catalog.test.ts fails when a kind is added in Rust without a glyph here.
 */
import type { CadIcon } from "../../createCadIcon";
import { BooleanIntersect, BooleanSubtract, BooleanUnion, SplitBody, Transform } from "./body";
import { CustomFeature, ImportedPart, OpenScadFeature } from "./code";
import { DeleteFace, Deform, Dome, MoveFace, OffsetFace, ReplaceFace } from "./direct";
import { Coil, Rib, Spring, WrapEmboss } from "./form"; // R7-E
import { CompositeCurve, DerivedPart, FrameMembers, Helix, Pipe, Sketch3d } from "./curves";
import { AssemblyTab, BomTab, DrawingTab, OpenScadTab, PartStudioTab } from "./elements";
import { ManufactureTab } from "../../../../cam/icons";
import { SimTabIcon } from "../../../../tabs/sim/icons";
import { CanvasTabIcon } from "../../../../tabs/canvas/icons";
import { CircularPattern, CurvePattern, LinearPattern, Mirror } from "./pattern";
import { Decal, ReferenceCanvas, ReferencePlane } from "./reference";
import { ConvertToSheetMetal, EdgeFlange, Fold, Hem, Jog, SheetForm, SheetMetalBase, SketchedBend, Unfold } from "./sheetMetal";
import { Chamfer, CosmeticThread, Draft, Extrude, ExtrudeCut, Fillet, Hole, Loft, Revolve, ShellBody, Sketch, Sweep } from "./solid";
import { BoundarySurface, SurfaceExtrude, Thicken } from "./surface";
import { BoundaryPatch, ExtendSurface, FillSurface, KnitSurface, OffsetSurface, SurfaceFillet, TrimSurface } from "./surfaceR7";
import { EndCap, Gusset, TrimExtend, WeldBead } from "../../../../partstudio/weld/icons";
import {
  MateAngle, MateBall, MateCoincident, MateConcentric, MateCylindrical, MateDistance, MateFastened, MateParallel, MatePerpendicular, MatePinSlot, MatePlanar,
  MateRevolute, MateSlider, MateTangent, MateUniversal, MateWidth,
} from "../../../../tabs/icons";

/** Component Mate: the assembly's glyph for each mate type (its `type` choice). */
const MATE_TYPE_ICONS: Record<string, CadIcon> = {
  fastened: MateFastened, revolute: MateRevolute, slider: MateSlider, cylindrical: MateCylindrical, planar: MatePlanar, ball: MateBall,
  parallel: MateParallel, pin_slot: MatePinSlot, universal: MateUniversal, tangent: MateTangent, coincident: MateCoincident,
  concentric: MateConcentric, distance: MateDistance, angle: MateAngle, perpendicular: MatePerpendicular, width: MateWidth,
};

export const FEATURE_KIND_ICONS = {
  sketch: Sketch,
  mate: MateFastened,
  extrude: Extrude,
  revolve: Revolve,
  sweep: Sweep,
  loft: Loft,
  fillet: Fillet,
  chamfer: Chamfer,
  shell: ShellBody,
  draft: Draft,
  hole: Hole,
  thread: CosmeticThread,
  linear_pattern: LinearPattern,
  circular_pattern: CircularPattern,
  curve_pattern: CurvePattern,
  mirror: Mirror,
  boolean: BooleanUnion,
  transform: Transform,
  plane: ReferencePlane,
  scad: OpenScadFeature,
  script: CustomFeature,
  import: ImportedPart,
  sheet_metal: SheetMetalBase,
  flange: EdgeFlange,
  hem: Hem,
  // R7-B: sheet metal.
  sketched_bend: SketchedBend,
  jog: Jog,
  convert_sheet_metal: ConvertToSheetMetal,
  unfold: Unfold,
  fold: Fold,
  sheet_form: SheetForm,
  surface_extrude: SurfaceExtrude,
  surface_loft: BoundarySurface,
  thicken: Thicken,
  derived: DerivedPart,
  split: SplitBody,
  sketch3d: Sketch3d,
  helix: Helix,
  composite_curve: CompositeCurve,
  pipe: Pipe,
  frame: FrameMembers,
  // R7-D: direct editing and dome.
  delete_face: DeleteFace,
  move_face: MoveFace,
  offset_face: OffsetFace,
  replace_face: ReplaceFace,
  dome: Dome,
  deform: Deform,
  // R7-A: surfaces.
  knit: KnitSurface,
  trim: TrimSurface,
  offset_surface: OffsetSurface,
  surface_fillet: SurfaceFillet,
  boundary_surface: BoundaryPatch,
  fill: FillSurface,
  extend_surface: ExtendSurface,
  // Surfacing: existing glyphs, so the toolbar adds no icon bytes.
  match_surface: ExtendSurface,
  blend_surface: SurfaceFillet,
  fair_surface: OffsetSurface,
  untrim: FillSurface,
  unstitch: KnitSurface,
  reverse_normal: OffsetSurface,
  // R7-C: weldments (glyphs in partstudio/weld/icons.ts).
  trim_extend: TrimExtend,
  end_cap: EndCap,
  gusset: Gusset,
  weld_bead: WeldBead,
  // R7-E: form features.
  rib: Rib,
  wrap: WrapEmboss,
  coil: Coil,
  spring: Spring,
  // R7-G
  canvas: ReferenceCanvas,
  decal: Decal,
  // Top-down design: drops derived scaffold parts (an existing glyph, no icon bytes).
  remove_parts: DeleteFace,
} as const satisfies Record<string, CadIcon>;

export type FeatureKind = keyof typeof FEATURE_KIND_ICONS;

/**
 * The glyph for a feature, refined by its `operation` choice where the
 * operation changes what the feature does: an extrude that removes material is
 * an Extrude cut, and a boolean shows union, subtract or intersect. Unknown
 * kinds get the Custom feature glyph.
 */
export function featureKindIcon(kind: string, operation?: string): CadIcon {
  if (kind === "extrude" && operation === "remove") return ExtrudeCut;
  if (kind === "mate") return MATE_TYPE_ICONS[operation ?? ""] ?? MateFastened;
  if (kind === "boolean") return operation === "subtract" ? BooleanSubtract : operation === "intersect" ? BooleanIntersect : BooleanUnion;
  return Object.hasOwn(FEATURE_KIND_ICONS, kind) ? FEATURE_KIND_ICONS[kind as FeatureKind] : CustomFeature;
}

export const ELEMENT_KIND_ICONS = {
  part_studio: PartStudioTab,
  assembly: AssemblyTab,
  drawing: DrawingTab,
  bom: BomTab,
  scad: OpenScadTab,
  cam: ManufactureTab,
  sim: SimTabIcon,
  canvas: CanvasTabIcon,
} as const satisfies Record<string, CadIcon>;

/** The `type` of a document tab (doc/types.ts TabKind). */
export type ElementKind = keyof typeof ELEMENT_KIND_ICONS;

/** The glyph for an element tab; unknown kinds get the Component glyph. */
export function elementKindIcon(kind: string): CadIcon {
  return Object.hasOwn(ELEMENT_KIND_ICONS, kind) ? ELEMENT_KIND_ICONS[kind as ElementKind] : PartStudioTab;
}
