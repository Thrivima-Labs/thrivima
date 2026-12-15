/**
 * Contract C3: Sketcher host props (producer S3; consumer S2, which mounts
 * the Sketcher). Plan §4.2; extend additively only.
 */
import type { MutableRefObject } from "react";
import type { OverlayContext } from "../../viewport/types";
import type { ViewportHit } from "../../viewport/Viewport";
import type { RegenBody, SketchBounds } from "../regen";
import type { Frame, Sketch } from "./sketchModel";

export interface SketcherHostProps {
  ctx: OverlayContext;
  frame: Frame;
  /** e.g. "Sketch 1". */
  featureName: string;
  /** e.g. "Top plane" or "Face of Extrude 1". */
  planeLabel: string;
  /** The feature was created for this session, so cancelling may delete it. */
  isNew: boolean;
  initial: Sketch;
  initialConstruction: string[];
  theme: "dark" | "light";
  variables: Record<string, string>;
  /** Model geometry in plane coordinates: the sketch face's edges and vertices, for reference and snapping. */
  references?: { edges: { ref: string; pts: [number, number][] }[]; vertices: { ref: string; at: [number, number] }[] };
  /** The sketch face's edges as the kernel sends them (`RegenResult.sketchBounds`): they bound its regions, so a line across the face shades two. */
  bounds?: SketchBounds;
  /** Bodies the Project tool can pull edges from. */
  bodies?: readonly RegenBody[];
  /** True while the Project tool is armed, so the host can pick the 3D model. */
  onProjectMode?(active: boolean): void;
  /** Host calls this with a model pick while Project is armed. */
  projectFromHit?: MutableRefObject<((hit: ViewportHit) => void) | null>;
  /**
   * True while Measure is on: the host picks the model's edges, faces and
   * vertices as measurement references and shows their dimensions. The
   * sketch's tool and its clicks wait meanwhile; nothing picked joins the sketch.
   */
  onMeasureMode?(active: boolean): void;
  /** How many references the host's measurement holds (Esc clears them before it leaves Measure). */
  measurePicks?: number;
  /** Clear the host's measurement references. */
  onMeasureClear?(): void;
  /** Portals into the Component toolbar row and status bar; without them the Sketcher draws its own bars over the canvas. */
  toolbarHost?: HTMLElement | null;
  statusHost?: HTMLElement | null;
  /** The sketch grid's spacing in mm (the viewport's C1 onGridSpacing), for the status bar's "Grid 5 mm". */
  gridSpacing?: number | null;
  /**
   * The document's length unit (gc-core `Document.units`): dimensions, the
   * readout and typed values without a unit use it. Geometry stays in mm.
   * Absent: millimetres. Added in Round 4.
   */
  units?: "mm" | "in";
  /**
   * Start from this unfinished work instead of `initial` (a draft kept when
   * the tab closed, F1). `initial` stays what "changed" is measured against,
   * so Cancel still asks and Discard returns to the document. Added in R5.
   */
  resumeFrom?: { sketch: Sketch; construction: string[] };
  /** After every edit (and once on open): the session's state and whether it differs from `initial`. Added in R5. */
  onEdit?(state: { sketch: Sketch; construction: string[]; changed: boolean }): void;
  onFinish(sketch: Sketch, construction: string[]): void;
  /** `deleteFeature`: the sketch was new and nothing of it was kept, so its feature should go too. */
  onCancel(opts: { deleteFeature: boolean }): void;
}
