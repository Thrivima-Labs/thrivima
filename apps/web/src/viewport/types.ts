/**
 * Contract C1: the Viewport API (producer S1; consumers S2, S3, S5, S6).
 * Plan §4.2 and §3; extend additively only (new optional fields). A breaking
 * change ships in three steps: add the new shape, migrate consumers, delete
 * the old shape in integration week.
 */
import type { FeaturePlaneDef } from "./originPlanes";
import type * as THREE from "three";
import type { CameraState } from "../doc/types";
import type { CadNavigation, NavPreset, ViewName } from "./navigation";
import type { PickableSource } from "./pickables";
import type { SectionView } from "./section";
import type { Frame, SketchLayerHandle } from "./sketch/types";

/** A point or direction in world space (mm, Z up). */
export type Vec3 = [number, number, number];

/**
 * A reference to something pickable:
 * "body:<id>" | "face:<..>" | "edge:<..>" | "vertex:<..>" | "plane:top" | "region:<f>:<id>" | "spoint:<f>:<id>" | "sline:<f>:<id>".
 * Bare body ids are still accepted wherever a body ref is (until integration week).
 */
export type Ref = string;

export type PickKind = "vertex" | "edge" | "face" | "body" | "plane" | "sketch-region" | "sketch-point" | "sketch-curve";

export interface PickHit {
  ref: Ref;
  kind: PickKind;
  /** Id of the body the hit belongs to, when it belongs to one. */
  body?: string;
  point: Vec3;
  /** Surface normal at `point` (faces and bodies). */
  normal?: Vec3;
  /** Distance from the camera along the pick ray. */
  depth: number;
  /** Feature that created the picked entity, when known. */
  feature?: string;
  /**
   * How far the pointer is from a point or curve on screen, CSS px (sketch
   * sources set it). Breaks a tie in depth: in a view square to a sketch,
   * every curve in it is at the same depth, and the one under the pointer is meant.
   */
  distPx?: number;
}

export type HighlightStyle = "select" | "preselect" | "select-2" | "reference" | "preview-add" | "preview-remove" | "error";

export interface Highlight {
  refs: Ref[];
  style: HighlightStyle;
}

export type DisplayMode = "shaded-edges" | "shaded" | "wireframe" | "hidden-line" | "xray";
export type { StageMode } from "./showcaseStage";
import type { StageMode } from "./showcaseStage";

/** "auto": perspective while orbiting, orthographic for face views, Normal to and sketches (D-6). */
export type ProjectionMode = "auto" | "perspective" | "orthographic";

/** Material presets of plan §3.4 (ai-core materialPresets.ts, shared with the headless renderer); "cad-satin" is the default, "scad-color" an OpenSCAD `color()`. */
export type { MaterialPreset } from "@graphicad/ai-core/src/materialPresets";
import type { MaterialPreset } from "@graphicad/ai-core/src/materialPresets";

export interface Appearance {
  preset: MaterialPreset;
  /** sRGB 0..1; replaces the preset colour (part colour, SCAD `color()`). */
  tint?: [number, number, number] | null;
  opacity?: number;
}

/** A renderable body. Face and edge data are optional (SCAD meshes have none). */
export interface ViewBody {
  id: string;
  name?: string;
  positions: Float32Array;
  indices: Uint32Array;
  /** Per-vertex normals (exact-kernel meshes); computed with creases if absent. */
  normals?: Float32Array;
  /** sRGB 0..1 plus alpha. */
  color?: [number, number, number, number] | null;
  /** Triangle index ranges per B-rep face: [faceRef, firstIndex, indexCount]; `color` (sRGB 0..1) when the face has its own (STEP imports). */
  faces?: { ref: string; start: number; count: number; color?: [number, number, number] | null }[];
  /**
   * Triangle index ranges drawn in a colour the user chose for them (sRGB
   * 0..1): the faces of a coloured feature. Unlike a STEP face colour, it wins
   * over the body's appearance. Ignored on meshes without normals.
   */
  faceTints?: { start: number; count: number; color: readonly [number, number, number] }[];
  /** Edge polylines with their topology reference. */
  edges?: { ref: string; points: Float32Array; free?: boolean }[];
  /** Translucent bodies (e.g. sketch regions, previews). */
  ghost?: boolean;
  /** Resolved material (explicit appearance, then BOM material, then the default satin). */
  appearance?: Appearance;
  /** Column-major 4x4 placement; positions stay in body space, so moving a body re-uploads nothing. */
  matrix?: Float32Array;
  /** Bodies with the same key share GPU geometry (assembly instances of one part). */
  geometryKey?: string;
  /**
   * Drawn on behalf of another body: a part inside a sub-assembly, drawn on
   * its own so it keeps its own material, for the sub-assembly instance
   * `owner`. Picks report the owner as their body, and selection, hiding and
   * sections address it by the owner (highlight.ts `bodyKey`); its face and
   * edge refs are the owner's.
   */
  owner?: string;
  /**
   * The server's content hash of the body's geometry and data (16 hex). Two
   * bodies with the same id and hash draw the same, so the viewport keeps the
   * GPU objects even when the arrays are new copies.
   */
  hash?: string;
  kind?: "solid" | "sheet" | "surface" | "mesh";
  role?: "normal" | "context" | "preview-add" | "preview-remove" | "diff-added" | "diff-removed" | "diff-unchanged";
}

/**
 * Which sketches the model shows: "auto" hides a sketch once a feature uses
 * it (it lies under the solid it made), "all" shows every sketch, "none"
 * hides them all. A sketch's own eye in the feature list overrides either.
 */
export type SketchVisibility = "auto" | "all" | "none";
/** Which mates an assembly draws in the view: every one, only the selected or hovered one (joints keep their markers), or none. */
export type MateVisibility = "all" | "selected" | "none";

export interface ViewportProps {
  bodies: ViewBody[];
  hidden: ReadonlySet<string>;
  selected: ReadonlySet<Ref>;
  hover?: Ref | null;
  highlights?: Highlight[];
  /** The kinds a click, hover or box may return; absent allows every kind. */
  pickFilter?: ReadonlySet<PickKind> | "none";
  /** A kind a click and hover take first when one lies under the pointer, even behind a face (picking.ts choosePick). */
  pickPrefer?: PickKind;
  onPick(hit: PickHit | null, mods: { shift: boolean; ctrl: boolean; alt: boolean }): void;
  /**
   * After the first frame that shows a new `bodies` is drawn, with its
   * `performance.now()`: where a rebuild's wall time ends (regenTiming.ts).
   */
  onBodiesDrawn?(at: number): void;
  /** Alt+click "select other": every hit under the cursor, nearest first. */
  onPickCandidates?(hits: PickHit[]): void;
  /** Called with null on pointerleave and pointercancel. */
  onHover?(hit: PickHit | null): void;
  /**
   * Right-click without a drag; `at` is in client (window) CSS px.
   * `candidates`: everything under the pointer, the pick first, then the rest
   * nearest first, including what solids hide (for "Select other").
   */
  onContextMenu?(hit: PickHit | null, at: { x: number; y: number }, candidates?: PickHit[]): void;
  /**
   * Double-click. Return true when handled; otherwise (and when absent) the
   * default runs: a face turns Normal to, empty space fits.
   */
  onDoubleClick?(hit: PickHit | null): boolean | void;
  /**
   * "Select other" (picking.ts cycleClick): Alt-click picks through solids to
   * the sketch under them, and again steps to the next thing under the
   * pointer; with "alt+repeat" a plain click on the same spot steps too.
   * Absent: Alt-click calls onPickCandidates (or onPick with alt).
   */
  selectOther?: "alt" | "alt+repeat";
  /** Kinds Alt-click finds through solids (default: the sketch kinds the pick filter allows). They need not be in the filter. */
  pickThroughKinds?: ReadonlySet<PickKind>;
  /** The cycle after each click with selectOther (null when it ends: the pointer moved away, or nothing is there). */
  onPickCycle?(cycle: { hits: PickHit[]; index: number; at: { x: number; y: number } } | null): void;
  /** When set with onSketchVisibility, the view header has a Show sketches toggle (all against auto) and the Views menu all three. */
  sketchVisibility?: SketchVisibility;
  onSketchVisibility?(v: SketchVisibility): void;
  /** When set with onMateVisibility (assemblies), the view header has a Show mates toggle (all against none) and the Views menu all three. */
  mateVisibility?: MateVisibility;
  onMateVisibility?(v: MateVisibility): void;
  /** With onHover: every candidate under the pointer, nearest first (the hover label counts them). */
  onHoverCandidates?(hits: PickHit[]): void;
  /** Double-click on an origin plane. The Component starts a sketch on it. */
  onPlaneDoubleClick?(ref: Ref): void;
  /**
   * A left drag past the click slop draws a selection box (only when this is
   * given and picking is on): dragged rightwards it is a window (entities
   * wholly inside), leftwards a crossing (inside or touching). It lists the
   * largest kind the pick filter allows (bodies, else faces turned to the
   * camera, else edges) plus sketch entities from pickable sources.
   */
  onBoxSelect?(refs: Ref[], mode: "window" | "crossing", mods: { shift: boolean; ctrl: boolean }, rect?: { left: number; top: number; right: number; bottom: number }): void;
  navPreset: NavPreset;
  theme: "dark" | "light";
  displayMode?: DisplayMode;
  /** Showcase presentation stage: "cad" (default engineering mode), "studio" (seamless warm studio), or "desk" (maker oak desk). */
  stageMode?: StageMode;
  onStageMode?(m: StageMode): void;
  projection?: ProjectionMode;
  /**
   * The Top, Front and Right planes. "auto" (the default) shows them while
   * the view is empty, while a plane is hovered, selected or highlighted, and
   * while a plane is being picked (`pickingPlane`).
   */
  originPlanes?: "auto" | "always" | "never";
  /**
   * Plane features to draw (the Plane tool's results), each at its own frame
   * and labelled with its name. They show unless `hidden` has their ref, and
   * not while `originPlanes` is "never" (a sketch); picked as kind "plane".
   */
  featurePlanes?: readonly FeaturePlaneDef[];
  /**
   * A field or tool is waiting for a plane: all three show, even ones the
   * user hid, so one can be clicked. Defaults to "the pick filter allows
   * plane", which is wrong for a consumer whose everyday filter includes
   * planes (the Component's Auto, for right-click > Sketch): there the
   * planes would always show and the eye toggles would do nothing.
   */
  pickingPlane?: boolean;
  /**
   * Views menu checkbox for the three origin planes. When given, checking it
   * shows Top, Front and Right; unchecking hides them. Omit it in views that
   * do not own those planes (OpenSCAD, Assembly).
   */
  onOriginPlanes?: (on: boolean) => void;
  /** Canvas area covered by floating UI, in CSS px. Affects framing only: fit, views and zoom to selection. */
  insets?: { top: number; right: number; bottom: number; left: number };
  showViewControls?: boolean;
  /** A phone's simple view: no axis lines, no corner triad, and no floor grid while there is nothing standing on it. */
  plain?: boolean;
  /** There is nothing to show yet, and words stand in the middle instead: the canvas draws nothing and is not seen. */
  blank?: boolean;
  /** The view framed the whole model (Fit, or a double tap on a touch screen). */
  onFit?(): void;
  pickingEnabled?: boolean;
  onReady?(ctx: OverlayContext): void;
  /** Camera moved (throttled to about 10 Hz); for presence and follow mode. */
  onCamera?(c: CameraState): void;
  /** Drive the camera from outside (following a collaborator). */
  followCamera?: CameraState | null;
  /** Spacing of the visible grid in mm, reported when it changes. */
  onGridSpacing?(mm: number): void;
  /**
   * Column-major placements drawn on top of `body.matrix` without rebuilding
   * the mesh. A Component drag uses this to slide a body, then commits a
   * Transform feature and clears it.
   */
  placements?: Readonly<Record<string, Float32Array>> | null;
  /**
   * When set, clicks hit these bodies instead of `bodies`. They are not drawn.
   * A feature dialog shows its live preview in `bodies` and picks the model
   * from before that feature, so the original edges stay selectable while the
   * preview is on screen.
   */
  pickModel?: readonly ViewBody[] | null;
  /**
   * The tab is still loading what it shows (an assembly whose parts come from
   * many Components, rebuilt one by one). While true, the view keeps
   * framing what arrives as the document opening, however long that takes;
   * once false, the last of it is framed too. The user moving the camera
   * ends it, as always.
   */
  loading?: boolean;
  /**
   * A section view (./section.ts): the bodies stop at its planes, their cut
   * faces are filled, and nothing that is cut away can be picked, hovered,
   * box-selected or snapped to. Display only: the bodies are not changed.
   */
  section?: SectionView | null;
  /** With `section`: the view shows a "Section" badge whose button calls this to turn the section off. */
  onSectionClear?(): void;
  /** True while the user is clicking a flat face on the canvas to place the section plane. */
  sectionPicking?: boolean;
  /** Starts or cancels flat-face picking directly from the canvas section badge. */
  onSectionPickFace?(on: boolean): void;
  /** Flips which half of the model the active section plane cuts away, without moving the plane. */
  onSectionFlip?(): void;
  /**
   * Dragging the 3D section arrow in the canvas: `deltaMm` is signed travel from
   * drag start along `section.planes[0].normal` (into the removed half).
   */
  onSectionSlide?(deltaMm: number, phase: "start" | "move" | "end" | "cancel", fine: boolean, mmPerPx: number): void;
}

export interface ViewportHandle {
  view(v: ViewName): void;
  fit(): void;
  zoomToSelection(): void;
  normalTo(f: { origin: Vec3; normal: Vec3; up?: Vec3 }): void;
  lookAtPlane(origin: Vec3, normal: Vec3, up: Vec3): void;
  /** Look straight at the selected face or origin plane. */
  lookAtSelection(): void;
  setProjection(p: ProjectionMode): void;
  /** Switch showcase stage ("cad" | "studio" | "desk"). */
  setStageMode?(m: StageMode): void;
  /** Toggle gentle continuous turntable orbit (stops automatically on user pointer drag). */
  setTurntable?(on: boolean): void;
  getCamera(): CameraState;
  setCamera(c: CameraState, animate?: boolean): void;
  /**
   * Smoothly move the camera to frame `refs` or an explicit bounding `sphere`
   * from optional spherical angles `(theta, phi)`, keeping floating chrome clear.
   */
  focusTarget?(o: {
    refs?: readonly Ref[];
    sphere?: { center: Vec3; radius: number };
    theta?: number;
    phi?: number;
    padding?: number;
    minModelShare?: number;
    durationMs?: number;
  }): void;
  captureThumbnail(w: number, h: number): Promise<Blob>;
  /**
   * The view as the user sees it, as a PNG, for the assistant ("Capture
   * window as context"): one frame is drawn and read back in the same task,
   * so it is never blank and needs no browser screenshot. `outline` draws a
   * box round each selected thing. Only ever called on an explicit action.
   */
  captureView?(o?: { outline?: boolean; maxEdge?: number }): Promise<ViewCapture>;
  /**
   * "Render PNG": the view as shown, at `scale` × its CSS size (default 2),
   * without the grid, triad, view cube or origin planes; transparent on request.
   */
  renderImage?(o?: import("./renderImage").RenderImageOptions & { /** The whole model in the middle of a 4:5 picture, however the view is zoomed or covered. */ whole?: boolean }): Promise<import("./renderImage").RenderedImage>;
  /**
   * The first look at a finished model: framed at once, `turn` radians aside, then turned slowly to where the camera
   * was over `ms`, so it is seen to be solid. Any press stops it. With reduced motion it is framed and stays still.
   */
  present?(o: { turn: number; ms: number }): void;
  /** Where the visible model is on the page, in CSS px; null with nothing to see. */
  screenBox?(): { left: number; top: number; right: number; bottom: number } | null;
  /** The picture on the canvas now, as a canvas of its own: to fade out over what replaces it. */
  snapshot?(): HTMLCanvasElement | null;
  /** Where the camera is: for the assistant's model context (null when unmounted). */
  cameraPose?(): CameraPose | null;
  /**
   * What a freehand mark points at (./strokeSelect): `stroke` is in CSS px
   * from the canvas' top-left. For voice, where the user scribbles on the
   * model and says "here".
   */
  markPick?(stroke: readonly (readonly [number, number])[]): import("./strokeSelect").MarkPick;
  overlay(): OverlayContext | null;
}

export interface CameraPose {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  projection: "perspective" | "orthographic";
}

export interface ViewCapture {
  blob: Blob;
  width: number;
  height: number;
  camera: CameraPose;
  /** Selected things outlined on the picture. */
  outlined: number;
}

/** What overlays (sketches, annotations, pins, handles) get to draw into the view. */
export interface OverlayContext {
  scene: THREE.Scene;
  camera(): THREE.Camera;
  /** The canvas; overlays listen for pointer events on it. */
  dom: HTMLElement;
  /** Request a frame (the view renders only when something changed). */
  render(): void;
  /** World units per CSS pixel at the orbit target. */
  worldPerPixel(): number;
  nav: CadNavigation;
  /**
   * World point to CSS px relative to the canvas' top-left; `visible` is
   * false outside the view frustum. With `{ occlusion: true }` (UX-E, for
   * HTML labels anchored in 3D) it is also false, and `occluded` true, when
   * an opaque body hides the point; a point on a visible surface counts as
   * visible. Occlusion costs a ray cast: ask once per label per camera change.
   */
  project(p: Vec3, opts?: { occlusion?: boolean }): { x: number; y: number; visible: boolean; occluded?: boolean };
  /**
   * Slides bodies to column-major placements without a React render (null puts every slid body back on its own
   * matrix). For a pointer drag: on a 1,600-part assembly a render per pointer move is a quarter of a second.
   * The next change to the bodies replaces the placement with their own matrices.
   */
  place?(poses: Readonly<Record<string, Float32Array>> | null): void;
  /** Called once per rendered frame in which the camera or the canvas size changed; returns an unsubscribe function. */
  onCameraChange(cb: () => void): () => void;
  /** A layer that renders `SketchScene`s in `frame`; `featureId` is null for the sketch being edited. */
  createSketchLayer(featureId: string | null, frame: Frame): SketchLayerHandle;
  /**
   * Adds `source` to the view's ray cast (see ./pickables); returns the
   * function that removes it. Optional so hand-made contexts in tests compile.
   */
  addPickable?(source: PickableSource): () => void;
  /**
   * Whether the section view hides the world point `p` of body `bodyId`
   * (always false without a section). Snaps and ray casts of their own ask
   * it, so nothing offers geometry the user cannot see. Optional so
   * hand-made contexts in tests compile.
   */
  sectionHides?(bodyId: string, p: Vec3): boolean;
  /**
   * The drawn body under a pointer event and where the ray meets it, as a
   * click would see it: bodies the section cuts away are passed through, and
   * a filled cut face stops the ray. Null over empty space.
   */
  bodyUnder?(e: { clientX: number; clientY: number }): { body: string; point: Vec3 } | null;
  /**
   * Whether a pointer event is over the view's own controls drawn in the
   * canvas (the view cube). Overlays that take presses on the canvas (a
   * sketch tool) leave these alone, so the cube turns the view under any
   * tool. Optional so hand-made contexts in tests compile.
   */
  overViewControls?(e: { clientX: number; clientY: number }): boolean;
}
