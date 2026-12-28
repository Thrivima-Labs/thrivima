import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { anglesForPlane, CadNavigation, FOV_DEG, fitDistance, isFaceView, isPoleView, shortestTurn, VIEWS, worldPerPixelAt } from "./navigation";
import type { CameraState } from "../doc/types";
import { focusViewport, mountViewport, notifyViewportModelReady, unmountViewport } from "./active";
import { boxKind, boxSelect, type BoxBody, type Rect } from "./boxSelect";
import { EMPTY_MARK, strokeSelect, type MarkPick, type ScreenPoint } from "./strokeSelect";
import type { ViewportHit } from "./compat";
import { ContactShadow, SHADOW_CASTER_LAYER } from "./contactShadow";
import {
  brepEdgeGeometry, brepSegmentRefs, EDGE_PICK_PX, EDGE_WIDTH_PX, EdgeMaterials, edgeObject, HIDDEN_EDGE_OPACITY, isEdgeObject,
  meshEdgeGeometry, MESH_EDGE_OPACITY, MESH_EDGE_WIDTH_PX, type EdgeLook, type EdgeObject,
} from "./edges";
import { createGrid, gridSpacingAt, paintGrid, placeGrid, setGridAxes, type Grid } from "./grid";
import { BODY_EDGE_WIDTH_PX, bodyKey, bodyStyle, hasBodyRef, HIGHLIGHT_LOOKS, resolveHighlights } from "./highlight";
import { BodyHighlights, HighlightMaterials } from "./highlightLayer";
import { bodyLook, faceColorAttribute, faceTintAttribute, MaterialCache, wantsTransmission, type BodyLook, type FaceVariant } from "./materials";
import { ORIGIN_PLANE_REFS, ORIGIN_PLANES, OriginPlanes, originPlaneSize, visibleOriginPlanes } from "./originPlanes";
import {
  choosePick, CLICK_SLOP_PX, cycleClick, cycleOrder, displayPickPx, displayPointPickPx, edgeToHit, effectiveFilter, foreignHit, isClick, listPicks, pickThrough, SKETCH_CURVE_PICK_PX, surfaceToHit, wantsEdges,
  type PickCycle,
  type EdgeCandidate, type SurfaceCandidate,
} from "./picking";
import { depthAlong, type PickableSource, type PickQuery } from "./pickables";
import {
  acquireRenderer, backgroundTexture, environmentFor, gpuDone, isLowTierGpu, prepareEnvironment, resetEnvironment, transmissionScale, transmissionTargetOf, type RendererLease,
} from "./renderer";
import { SketchLayer, sketchEditedIn, sketchGridShown } from "./sketch/SketchLayer";
import { lightingParamsFor, ShowcaseStage, showcaseBackgroundTexture, specForStage, type CustomSceneSpec, type StageMode } from "./showcaseStage";
import { applyCustomShowcaseScene, generateCustomSceneWithAi, getShowcaseBusState, subscribeShowcaseBus, type ModelSceneContext } from "./customScene";
import { SceneDialog } from "./SceneDialog";
import { getActiveDocTitle } from "../shell/docTitle";
import { toast } from "../ui";
import { viewportPalette, type ThemeName, type ViewportPalette } from "./theme";
import { captureThumbnail } from "./thumbnail";
import { CornerTriad, TRIAD_MARGIN_PX, TRIAD_PX } from "./triad";
import type { DisplayMode, HighlightStyle, OverlayContext, PickKind, ProjectionMode, ViewBody, ViewportHandle as ContractHandle, ViewportProps, Vec3 } from "./types";
import { ViewControls, type OrientationSink } from "./ViewControls";
import { isPen, isTouchOrPen, PalmGuard, safeReleaseCapture, safeSetCapture } from "../ui/lib/stylus";
import { SectionBadge } from "./SectionBadge";
import { aimOfAxes, nearestOrientation, OrientationGyro, type AxisTriple } from "./orientationGyro";
import { installViewKeyboard, nameView, PivotDot, pivotScreen, suggestTrackpad } from "./viewInput";
import { DOUBLE_TAP_MS, DOUBLE_TAP_PX } from "./navigation";
import { FrameGuard, isPhoneScreen, targetDpr } from "./quality";
import { AmbientOcclusion, AO_FADE, AO_IDLE_MS, AO_MAX_TRIANGLES } from "./ambientOcclusion";
import { clampScale, matte } from "./renderImage";
import { aoBlockFor, aoPreferred, onAoChange, setAoBlock } from "./aoState";
import { getActiveViewport } from "./active";
import { setViewDebug } from "./debug";
import { bodyVertices, nearestOnScreen, type BodyVertex } from "./vertices";
import { onOrbitInertia, orbitInertia } from "./inertia";
import { GPU_PICK_TRIANGLES, GpuPicker, trianglesOf } from "./gpuPick";
import { boxCutAway, capDepth, sectionCuts, sectionDraw, sectionHides, sectionShape } from "./section";
import { SectionGizmo, sectionSlideDelta } from "./sectionGizmo";
import { SectionLayer } from "./sectionLayer";
import { srgb } from "./theme";
import { planBodies } from "./bodyReuse";
import { usePhone } from "../ui/lib/media";
import { phoneChatCover, subscribePhoneChatCover } from "../ai/phoneChat";
import { coverInsets, coverLift, mergeInsets, openingRoom } from "./phoneFraming";

// Names this module exported before contract C1, so existing callers compile
// unchanged. New code imports from "./types"; note that `PickHit` here is the
// pre-C1 shape until integration week.
export type { OverlayContext, ViewBody } from "./types";
export type { LegacyPickHit as PickHit, ViewportHit } from "./compat";

/** The C1 handle; `lookAtPlane` also still takes THREE vectors (deprecated). */
export interface ViewportHandle extends ContractHandle {
  lookAtPlane(origin: Vec3 | THREE.Vector3, normal: Vec3 | THREE.Vector3, up: Vec3 | THREE.Vector3): void;
  /**
   * performance.now() of the person's last drag, pinch, wheel or key on the camera (-Infinity before any).
   * Commands and animations leave it alone, so it tells the person's moves from a fit's.
   */
  navigatedAt(): number;
}

type HitCallback = "onPick" | "onPickCandidates" | "onHover" | "onContextMenu" | "onDoubleClick" | "onPickCycle" | "onHoverCandidates";

/**
 * C1 props with two migration allowances: callbacks get hits that also carry
 * the pre-C1 fields, and the deprecated `showEdges` is still accepted.
 */
export type ViewportComponentProps = Omit<ViewportProps, HitCallback> & {
  onPick(hit: ViewportHit | null, mods: { shift: boolean; ctrl: boolean; alt: boolean }): void;
  onPickCandidates?(hits: ViewportHit[]): void;
  onHover?(hit: ViewportHit | null): void;
  onContextMenu?(hit: ViewportHit | null, at: { x: number; y: number }, candidates?: ViewportHit[]): void;
  onDoubleClick?(hit: ViewportHit | null): boolean | void;
  onPickCycle?(cycle: { hits: ViewportHit[]; index: number; at: { x: number; y: number } } | null): void;
  onHoverCandidates?(hits: ViewportHit[]): void;
  /** @deprecated Use `displayMode`; true, what every caller passes today, is "shaded-edges". */
  showEdges?: boolean;
};

type Insets = NonNullable<ViewportProps["insets"]>;

/** Key warm, fill cool, rim white: physical light, the same in both themes (intensities are per theme). */
// check-ui-allow raw-hex: light colours, not UI colours
const LIGHT = { key: 0xfff4e8, fill: 0xdce6f5, rim: 0xffffff } as const;

/**
 * Bodies that arrive this soon after mount, before anyone moved the camera,
 * are the document opening (a regeneration in flight) and get framed.
 * Later ones are the user's own work, and the camera stays put.
 */
const OPEN_FRAME_MS = 10_000;

/** After a tab stops loading, how long its last bodies still count as the opening (they land a frame or two later). */
const OPEN_FRAME_SETTLE_MS = 1_500;
/** Silhouettes against the edges' own opacity: the outline reads as one line with the kernel edges it meets. */
const SILHOUETTE_OPACITY = 0.7;
/** A touch held this long without moving opens the context menu (UX-B). */
const LONG_PRESS_MS = 500;
/** Picks within this many CSS px of depth of the nearest hit compete by size (points over edges over faces). */
const PICK_DEPTH_PX = 6;
/**
 * A vertex is hit within this many CSS px of it (C1). A little more than an
 * edge's reach (EDGE_PICK_PX, 10), so the corner wins over the edges that end
 * there, the way a point wins over its curves in a sketch.
 */
export const VERTEX_PICK_PX = 12;

/** Puts a column-major placement on a body group. `preview` marks a drag that a later pass must undo. */
function applyPlacement(o: BodyObjects, matrix: Float32Array | undefined, preview: boolean) {
  if (matrix) {
    o.group.matrixAutoUpdate = false;
    o.group.matrix.fromArray(matrix);
  } else {
    o.group.matrix.identity();
    o.group.matrixAutoUpdate = true;
  }
  if (preview) o.group.userData.placed = 1;
  else delete o.group.userData.placed;
  o.group.matrixWorldNeedsUpdate = true;
  o.group.updateMatrixWorld(true);
}

interface BodyObjects {
  group: THREE.Group;
  mesh: THREE.Mesh;
  edges: EdgeObject;
  /** Cosmetic thread curves. Annotation, so they are not pickable edges. */
  threadEdges: EdgeObject | null;
  /** Wireframe's dimmed hidden edges; shares `edges.geometry`. Made on first use. */
  hiddenEdges: EdgeObject | null;
  /** Kernel edges carry refs and are pickable; mesh crease edges are not. */
  edgeKind: "brep" | "mesh";
  edgeRefOfSegment: string[];
  faceStarts: number[];
  /** B-rep vertices from the edges (./vertices), worked out on first use and kept with the geometry. */
  vertices: BodyVertex[] | null;
  body: ViewBody;
  look: BodyLook;
  /** Face and edge highlights (lit overlays, outlines, halos), made on first use and kept. */
  highlights: BodyHighlights;
  /** GPU geometry shared with other bodies of the same `geometryKey`, or null when the body owns its own. */
  shared: SharedGeometry | null;
  /** What the colour attribute was last written for (syncFaceTints): the tints and the base colour, "" when untinted. */
  tinted: { from: ViewBody["faceTints"]; key: string };
}

/**
 * Mesh and edge geometry several bodies draw (plan §3.12: assembly
 * instances of one part). Shared only while the arrays are the very same:
 * an edited part brings new arrays under the same key and gets new geometry.
 */
interface SharedGeometry {
  key: string;
  geo: THREE.BufferGeometry;
  edges: EdgeObject["geometry"];
  edgeKind: "brep" | "mesh";
  /** What it was made from, compared by identity. */
  from: { positions: Float32Array; indices: Uint32Array; normals?: Float32Array; edgePoints: Float32Array[] };
  users: number;
}

interface Ctx {
  el: HTMLDivElement;
  lease: RendererLease;
  renderer: THREE.WebGLRenderer;
  labels: CSS2DRenderer;
  scene: THREE.Scene;
  persp: THREE.PerspectiveCamera;
  ortho: THREE.OrthographicCamera;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  /**
   * Key, fill and rim, each parented to the camera with its target.
   * They travel with the view, so the face turned toward the camera stays lit
   * and there is no shadow map (D-2).
   */
  key: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  nav: CadNavigation;
  model: THREE.Group;
  grid: Grid;
  shadow: ContactShadow;
  stage: ShowcaseStage;
  stageMode: StageMode;
  customScene: CustomSceneSpec | null;
  stageBackground: THREE.Texture | null;
  turntable: boolean;
  turntableLastMs: number;
  planes: OriginPlanes;
  triad: CornerTriad;
  theme: ThemeName;
  palette: ViewportPalette;
  background: THREE.Texture | null;
  /** Transmission is allowed on this GPU (polycarbonate). */
  transmissionTier: boolean;
  objects: Map<string, BodyObjects>;
  /** Invisible copies raycast while a feature dialog shows a different preview. */
  pickObjects: Map<string, BodyObjects>;
  materials: MaterialCache;
  edgeMats: EdgeMaterials;
  highlightEdgeMats: EdgeMaterials;
  highlightMats: HighlightMaterials;
  /** The section view's planes, caps and ghosts (./sectionLayer). */
  section: SectionLayer;
  /** The 3D section plane frame and draggable bidirectional arrow (./sectionGizmo). */
  sectionGizmo: SectionGizmo;
  /** Left-drag on the 3D section arrow. */
  sectionDragging: boolean;
  /** Whether the consumer handles live sliding of the 3D section arrow. */
  sectionInteractive: boolean;
  /** The same caches for bodies the section cuts: every material in them stops at its planes. */
  edgeMatsClip: EdgeMaterials;
  highlightEdgeMatsClip: EdgeMaterials;
  highlightMatsClip: HighlightMaterials;
  /** The face material drawn with transmission, if any (at most one body uses it). */
  transmissive: THREE.Material | null;
  /** Transmission targets three made for this view, by camera id: the view frees them (see transmissionTargetOf). */
  transmissionTargets: Map<number, THREE.RenderTarget>;
  sketchLayers: Set<SketchLayer>;
  /** Passive sketches and other non-body things the ray cast includes (./pickables). */
  pickables: Set<PickableSource>;
  cameraListeners: Set<() => void>;
  cameraMoved: boolean;
  dirty: boolean;
  /** S1 M3: absent when the view does not show the orientation gyro (a diff, a harness). */
  cube: OrientationGyro | null;
  projection: ProjectionMode;
  displayMode: DisplayMode;
  /** Left-drag on the cube. Separate from nav's own drag, which is the mouse preset. */
  cubeDragging: boolean;
  /** The content sphere for the clip planes needs recomputing. */
  boundsDirty: boolean;
  /** Which bodies cast the contact shadow, by id; the shadow is redrawn when it changes. */
  casters: string;
  /** The display mode draws the contact shadow (not in wireframe or hidden line). */
  shadowOn: boolean;
  /**
   * A command (or the opening frame) has placed the camera. Together with
   * `nav.userMoved` it decides whether bodies that appear may still be
   * framed: only while the camera is untouched, as a document opens.
   */
  cameraSet: boolean;
  /** performance.now() at mount, for the opening frame. */
  mountedAt: number;
  /**
   * The opening frame is due: bodies, their visibility or the canvas size
   * changed while the document is still opening. It is worked out when the
   * next frame is drawn, against that frame's layout and bounds, never in
   * the React commit that brought the bodies (the canvas may not have its
   * final size yet, and docks and panes are still settling).
   */
  openPending: boolean;
  /** The tab says it is still loading (props.loading): the opening frame waits for it. */
  openHold: boolean;
  /** Defer heavy ContactShadow/AO rebuilds while streaming a large assembly until loading completes. */
  aoShadowDeferred?: boolean;
  /** Until when (performance.now) bodies still count as the document opening, after loading ended. */
  openUntil: number;
  /** What the opening frame last framed: the content's bounds and the canvas size, CSS px. */
  openFramed: { box: THREE.Box3; w: number; h: number } | null;
  overlay: OverlayContext;
  /** Made once, so drawing a frame allocates nothing (contact-shadow bounds). */
  casterBounds: () => THREE.Box3 | null;
  /** Ambient occlusion on idle frames (plan §3.7 B). */
  ao: AmbientOcclusion;
  /** AO may be drawn: preferred, and nothing holds it back. */
  aoOn: boolean;
  /** The fade step drawn for the current camera and geometry (AO_FADE), or -1 before the first. */
  aoLevel: number;
  /** When the camera, geometry or size last changed: AO waits AO_IDLE_MS after it. */
  aoChangedAt: number;
  /** Re-reads the preference and what holds AO back (display mode, GPU, triangles). */
  refreshAo: () => void;
  /** Triangles in the visible solids, for AO's limit. */
  triangles: number;
  /** `bodies` changed and the frame showing them is not drawn yet (onBodiesDrawn). */
  bodiesDrawnPending: boolean;
  /** The camera is being moved this frame (a drag, a wheel step, a view animation). */
  moving: boolean;
  /** The last frame left the model edges out (edgesAside): one more is owed once the camera rests. */
  edgesOwed: boolean;
  /** Plane-label raycast occlusion was deferred while the camera moved: run once it rests. */
  planeOcclusionOwed: boolean;
  /** When `overlay.place` last slid a body (performance.now()). */
  slidAt: number;
  /** The display mode last styled. */
  mode: DisplayMode;
  /** Geometry shared by `geometryKey`, newest per key (older versions live on until their last body goes). */
  sharedGeometry: Map<string, SharedGeometry>;
  /** The WebGL context is lost; nothing is drawn until it is restored. */
  contextLost: boolean;
  /** Hover picking on the GPU for big models (./gpuPick). */
  gpuPicker: GpuPicker | null;
  /** What a freehand mark points at (./strokeSelect); set once the picking code is up. */
  markPick: ((stroke: readonly ScreenPoint[]) => MarkPick) | null;
  /** Where the corner triad sits, and when that was last measured (it reads the DOM). */
  triadAt: { left: number; bottom: number };
  triadMeasured: number;
  /** A phone's view: a View button, no block, and the triad stands on bottom-docked dialogs. Follows PHONE_QUERY. */
  phone: boolean;
  /** No axes and no corner triad: a phone's simple view, where X, Y and Z mean nothing to the person. */
  plain: boolean;
  /** Nothing is drawn, and the canvas is not seen (types.ts `blank`). */
  blank: boolean;
  /** The studio light is not baked yet: a view that began blank has nothing to light. */
  lightOwed: boolean;
  /** Lets go of what a rehearsed first design keeps ready (`rehearse`). */
  rehearsed?: () => void;
  /** Until when a finished model's first look turns (ViewportHandle.present, performance.now()): a press before then stops it. */
  presentingUntil: number;
}

export const Viewport = forwardRef<ViewportHandle, ViewportComponentProps>(function Viewport(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const ctx = useRef<Ctx | null>(null);
  // The handle is created once. React state for the view chrome is reached through here.
  const bridge = useRef({
    setProjection(_p: ProjectionMode) {},
    setDisplayMode(_m: DisplayMode) {},
    setStageMode(_m: StageMode) {},
    setGrid(_on: boolean) {},
    setShowRoll(_on: boolean) {},
  });
  const [projection, setProjection] = useState<ProjectionMode>(props.projection ?? "auto");
  const [displayMode, setDisplayMode] = useState<DisplayMode>(props.displayMode ?? "shaded-edges");
  const [stageMode, setStageModeState] = useState<StageMode>(props.stageMode ?? "cad");
  const [customScene, setCustomScene] = useState<CustomSceneSpec>(() => getShowcaseBusState().customScene);
  const [, setSceneRev] = useState(0);
  const [sceneOpen, setSceneOpen] = useState(false);
  const [autoSceneBusy, setAutoSceneBusy] = useState(false);
  const [gridOn, setGridOn] = useState(true);
  const [showRoll, setShowRoll] = useState(false);
  const setStageMode = (m: StageMode) => {
    setStageModeState(m);
    propsRef.current.onStageMode?.(m);
  };
  // The orientation block's frame (ViewControls) follows the camera and the pointer through here, with no render.
  const orient = useRef<OrientationSink>({ camera() {}, hover() {} });
  const [homePin, setHomePin] = useState(readHomePin);
  // Phones get a View button instead of the orientation block (docs/design/mobile-chat.md §4.5).
  const phoneView = usePhone();
  bridge.current.setProjection = setProjection;
  bridge.current.setDisplayMode = setDisplayMode;
  bridge.current.setStageMode = setStageMode;
  bridge.current.setGrid = setGridOn;
  bridge.current.setShowRoll = setShowRoll;

  // One handle for the component's lifetime (a useState initializer, unlike
  // useMemo, is never recomputed): it is also what getActiveViewport() returns.
  const [handle] = useState((): ViewportHandle => {
    // Every camera command makes the camera the user's: the view never frames itself after one (plan §2.1).
    const c = (): Ctx | null => {
      const x = ctx.current;
      if (!x) return null;
      x.cameraSet = true;
      return x;
    };
    const insets = (x: Ctx) => framingInsets(x, propsRef.current.insets);
    const h: ViewportHandle = {
      view: (v) => {
        const x = c();
        if (!x) return;
        const s = boundsOfVisible(x);
        x.nav.animateTo(v, s && framed(x, s, VIEWS[v][0], VIEWS[v][1], clearOfChrome(x, insets(x))));
      },
      fit: () => {
        const x = c();
        if (!x) return;
        const s = boundsOfVisible(x);
        x.nav.animateTo(null, s && framed(x, s, x.nav.theta, x.nav.phi, clearOfChrome(x, insets(x))));
        propsRef.current.onFit?.();
      },
      present: ({ turn, ms }) => {
        const x = c();
        const s = x && boundsOfVisible(x);
        if (!x || !s) return;
        const { theta, phi } = x.nav;
        const at = (t: number) => framed(x, s, t, phi, clearOfChrome(x, insets(x)));
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) x.nav.animateToAngles(theta - turn, phi, at(theta - turn), 0);
        x.nav.animateToAngles(theta, phi, at(theta), ms);
        x.presentingUntil = performance.now() + ms;
      },
      screenBox: () => {
        const x = ctx.current;
        return x ? modelOnPage(x) : null;
      },
      snapshot: () => {
        const x = ctx.current;
        if (!x) return null;
        // Drawn and copied in the same task: the drawing buffer is not kept after the frame is shown.
        drawFrame(x, propsRef.current.insets);
        const src = x.renderer.domElement;
        if (src.width < 1 || src.height < 1) return null;
        const out = document.createElement("canvas");
        out.width = src.width;
        out.height = src.height;
        out.getContext("2d")?.drawImage(src, 0, 0);
        return out;
      },
      zoomToSelection: () => {
        const x = c();
        if (!x) return;
        const s = boundsOfRefs(x, propsRef.current.selected);
        if (!s) return h.fit();
        // A vertex, or a tiny edge, would fill the screen with nothing around it: keep a tenth of the model in view.
        const all = boundsOfVisible(x);
        if (all) s.radius = Math.max(s.radius, all.radius * 0.1);
        x.nav.animateTo(null, framed(x, s, x.nav.theta, x.nav.phi, insets(x)));
      },
      normalTo: (f) => h.lookAtPlane(f.origin, f.normal, f.up ?? defaultUp(f.normal)),
      lookAtPlane: (origin, normal, up) => {
        const x = c();
        if (!x) return;
        const o = toVector3(origin);
        const { theta, phi } = anglesForPlane(toVector3(normal).toArray(), toVector3(up).toArray());
        const sphere = boundsOfVisible(x) ?? new THREE.Sphere(o.clone(), 60);
        x.nav.animateToAngles(theta, phi, framed(x, new THREE.Sphere(o.clone(), Math.max(sphere.radius, 40)), theta, phi, insets(x)));
      },
      lookAtSelection: () => {
        const x = ctx.current;
        if (!x) return;
        lookAtSelected(x, propsRef.current.selected, h);
      },
      // "auto" is perspective while orbiting and orthographic on the six faces (D-6).
      setProjection: (p) => {
        const x = ctx.current;
        if (!x) return;
        x.projection = p;
        syncProjection(x);
        bridge.current.setProjection(p);
      },
      setStageMode: (mode) => {
        bridge.current.setStageMode(mode);
      },
      setTurntable: (on) => {
        const x = ctx.current;
        if (!x) return;
        x.turntable = on;
        x.turntableLastMs = performance.now();
        x.dirty = true;
      },
      getCamera: () => {
        const x = ctx.current;
        if (!x) return null as unknown as CameraState;
        const n = x.nav;
        return [n.target.x, n.target.y, n.target.z, n.radius, n.theta, n.phi];
      },
      navigatedAt: () => ctx.current?.nav.inputAt ?? -Infinity,
      setCamera: (cam, animate) => {
        const x = c();
        if (!x || !cam) return;
        x.nav.animateToState(new THREE.Vector3(cam[0], cam[1], cam[2]), cam[3], cam[4], cam[5], animate ? 260 : 0);
      },
      focusTarget: (o) => {
        const x = c();
        if (!x) return;
        const all = boundsOfVisible(x);
        let s: THREE.Sphere | undefined;
        if (o.refs?.length) s = boundsOfRefs(x, new Set(o.refs));
        if (!s && o.sphere && o.sphere.radius > 0) {
          s = new THREE.Sphere(new THREE.Vector3(o.sphere.center[0], o.sphere.center[1], o.sphere.center[2]), o.sphere.radius);
        }
        if (!s) s = all?.clone();
        if (!s) return;
        const pad = o.padding ?? 1.35;
        s.radius = Math.max(s.radius * pad, 8);
        if (all) {
          const share = o.minModelShare ?? 0.35;
          s.radius = Math.max(s.radius, all.radius * share);
        }
        const theta = o.theta ?? x.nav.theta;
        const phi = o.phi ?? x.nav.phi;
        const ms = o.durationMs ?? 750;
        x.nav.animateToAngles(theta, phi, framed(x, s, theta, phi, clearOfChrome(x, insets(x))), ms);
      },
      // Not a camera command: a picture taken while the document opens must not stop it framing its bodies.
      captureThumbnail: (w, h) => {
        const x = ctx.current;
        if (!x) return Promise.reject(new Error("The view is not ready."));
        // The card shows the design, not the floor: without this an empty document's lines counted as a picture.
        const floor = { grid: x.grid.visible, planes: x.planes.group.visible };
        x.grid.visible = false;
        x.planes.group.visible = false;
        const back = () => {
          x.grid.visible = floor.grid;
          x.planes.group.visible = floor.planes;
        };
        // The capture redraws the frame itself before returning: nothing is left for the loop to draw.
        const shot = captureThumbnail(x.renderer, x.scene, x.camera, w, h, () => {
          back();
          drawFrame(x, propsRef.current.insets);
        });
        back();
        return shot;
      },
      cameraPose: () => {
        const x = ctx.current;
        return x ? cameraPoseOf(x) : null;
      },
      captureView: async (o = {}) => {
        const x = ctx.current;
        if (!x) throw new Error("The view is not ready.");
        // Draw one frame and copy it in the same task: the drawing buffer is not kept after the frame is shown.
        drawFrame(x, propsRef.current.insets);
        const src = x.renderer.domElement;
        const W = x.el.clientWidth, H = x.el.clientHeight;
        if (W < 1 || H < 1 || src.width < 1) throw new Error("The view has no size.");
        const s = Math.min(1, (o.maxEdge ?? 1568) / Math.max(src.width, src.height));
        const out = document.createElement("canvas");
        out.width = Math.max(1, Math.round(src.width * s));
        out.height = Math.max(1, Math.round(src.height * s));
        const g = out.getContext("2d");
        if (!g) throw new Error("This browser cannot copy the view.");
        g.drawImage(src, 0, 0, out.width, out.height);
        let outlined = 0;
        if (o.outline && propsRef.current.selected.size) {
          const k = out.width / W;
          const accent = getComputedStyle(x.el).getPropertyValue("--accent").trim() || "orange";
          g.lineWidth = Math.max(2, 2 * k);
          g.strokeStyle = accent;
          g.setLineDash([6 * k, 4 * k]);
          for (const b of screenBoxesOfRefs(x, propsRef.current.selected)) {
            const pad = 6;
            g.strokeRect((b.x0 - pad) * k, (b.y0 - pad) * k, (b.x1 - b.x0 + 2 * pad) * k, (b.y1 - b.y0 + 2 * pad) * k);
            outlined++;
          }
        }
        const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/png"));
        if (!blob) throw new Error("The picture could not be written.");
        return { blob, width: out.width, height: out.height, camera: cameraPoseOf(x), outlined };
      },
      renderImage: async (o = {}) => {
        const x = ctx.current;
        if (!x) throw new Error("The view is not ready.");
        const r = x.renderer;
        const W = x.el.clientWidth, H = x.el.clientHeight;
        if (W < 1 || H < 1) throw new Error("The view has no size.");
        const scale = clampScale(o.scale, W, H, Math.min(8192, r.capabilities.maxTextureSize || 8192));
        const prevRatio = r.getPixelRatio();
        const furniture = { grid: x.grid.visible, planes: x.planes.group.visible };
        // The whole model: framed for this one picture in the same task, so the person's own view never moves.
        const whole = o.whole ? boundsOfVisible(x) : undefined;
        const view = [x.nav.target.clone(), x.nav.radius, x.nav.theta, x.nav.phi, x.nav.roll] as const;
        const cutH = whole ? Math.min(H, Math.round(W * 1.25)) : H;
        const cutTop = Math.round((H - cutH) / 2);
        const frames: ImageData[] = [];
        const buf = new THREE.Vector2();
        try {
          r.setPixelRatio(scale);
          r.setSize(W, H, false);
          r.getDrawingBufferSize(buf);
          x.ao.setSize(buf.x, buf.y, scale);
          x.grid.visible = false;
          x.planes.group.visible = false;
          if (whole) x.nav.animateToAngles(x.nav.theta, x.nav.phi, framed(x, whole, x.nav.theta, x.nav.phi, { top: cutTop, bottom: cutTop, left: 0, right: 0 }), 0, x.nav.roll);
          // The AO at full strength at once, not faded in over the next idle frames.
          for (const bg of o.transparent ? [new THREE.Color(0, 0, 0), new THREE.Color(1, 1, 1)] : [null]) {
            if (bg) x.scene.background = bg;
            x.ao.invalidate();
            x.aoLevel = AO_FADE.length - 1;
            drawFrame(x, propsRef.current.insets, false);
            // Copied in the same task: the drawing buffer is not kept after the frame is shown.
            const cv = document.createElement("canvas");
            cv.width = buf.x;
            cv.height = Math.round((buf.y * cutH) / H);
            const g = cv.getContext("2d", { willReadFrequently: true });
            if (!g) throw new Error("This browser cannot copy the view.");
            g.drawImage(r.domElement, 0, -Math.round((buf.y * cutTop) / H));
            frames.push(g.getImageData(0, 0, cv.width, cv.height));
          }
        } finally {
          if (whole) x.nav.animateToState(view[0], view[1], view[2], view[3], 0, true, view[4]);
          x.scene.background = x.stageBackground ?? x.background;
          x.grid.visible = furniture.grid;
          x.planes.group.visible = furniture.planes;
          r.setPixelRatio(prevRatio);
          r.setSize(W, H, false);
          r.getDrawingBufferSize(buf);
          x.ao.setSize(buf.x, buf.y, prevRatio);
          invalidateAo(x);
          x.dirty = true;
        }
        const out = document.createElement("canvas");
        out.width = frames[0].width;
        out.height = frames[0].height;
        const g = out.getContext("2d");
        if (!g) throw new Error("This browser cannot write the picture.");
        g.putImageData(frames.length === 2 ? new ImageData(matte(frames[0].data, frames[1].data), frames[0].width, frames[0].height) : frames[0], 0, 0);
        const blob = await new Promise<Blob | null>((res) => out.toBlob(res, "image/png"));
        if (!blob) throw new Error("The picture could not be written.");
        return { blob, width: out.width, height: out.height, scale };
      },
      markPick: (stroke) => ctx.current?.markPick?.(stroke) ?? EMPTY_MARK,
      overlay: () => ctx.current?.overlay ?? null,
    };
    return h;
  });
  useImperativeHandle(ref, () => handle, [handle]);

  useEffect(() => {
    const el = host.current!;
    const lease = acquireRenderer();
    const renderer = lease.renderer;
    const dom = renderer.domElement;
    el.appendChild(dom);
    const labels = new CSS2DRenderer();
    labels.domElement.className = "viewport-labels";
    el.appendChild(labels.domElement);
    const boxEl = document.createElement("div");
    boxEl.className = "vp-box";
    boxEl.hidden = true;
    el.appendChild(boxEl);
    const pivotDot = new PivotDot(el);

    const scene = new THREE.Scene();
    const blankAtFirst = !!propsRef.current.blank;
    if (!blankAtFirst) scene.environment = environmentFor(renderer);
    // The Component is Y-up and the lookup applies the inverse rotation: this puts its ceiling at +Z.
    scene.environmentRotation.set(Math.PI / 2, 0, 0);
    const persp = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.1, 1e5);
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1e5);
    // Camera space: +Y up the screen, +Z back toward the viewer. All three aim into the scene.
    // Key from the upper left, warm. Fill from the lower right, cool, so the shadow side still has form.
    // Rim from above and beyond the part, so the silhouette separates from the background.
    const key = new THREE.DirectionalLight(LIGHT.key);
    key.position.set(-1.15, 1.75, 1.15);
    key.target.position.set(0, 0, -1);
    const fill = new THREE.DirectionalLight(LIGHT.fill);
    fill.position.set(1.55, 0.25, 1.05);
    fill.target.position.set(0, 0, -1);
    const rim = new THREE.DirectionalLight(LIGHT.rim);
    rim.position.set(-0.3, 1.85, -2.3);
    rim.target.position.set(0, 0, -0.5);
    persp.add(key, key.target, fill, fill.target, rim, rim.target);
    scene.add(persp, ortho);
    const theme = propsRef.current.theme;
    const palette = viewportPalette(theme);
    const grid = createGrid(palette);
    const shadow = new ContactShadow();
    const stage = new ShowcaseStage();
    scene.add(grid, stage.group, shadow.plane);
    const model = new THREE.Group();
    scene.add(model);
    const highlightEdgeMats = new EdgeMaterials();
    const planes = new OriginPlanes(highlightEdgeMats);
    scene.add(planes.group);
    const triad = new CornerTriad(el);
    const cube = propsRef.current.showViewControls && !phoneView ? new OrientationGyro() : null;
    if (cube) cube.setPalette(palette);
    const section = new SectionLayer();
    scene.add(section.group);
    const sectionGizmo = new SectionGizmo();
    sectionGizmo.setPalette(palette);
    scene.add(sectionGizmo.group);
    const highlightEdgeMatsClip = new EdgeMaterials(section.kept);

    const c: Ctx = {
      el, lease, renderer, labels, scene, persp, ortho, key, fill, rim, model, grid, shadow, stage, stageMode: propsRef.current.stageMode ?? "cad", customScene: getShowcaseBusState().customScene, stageBackground: null, turntable: false, turntableLastMs: 0, planes, triad, cube, palette, section, sectionGizmo, sectionDragging: false, sectionInteractive: !!propsRef.current.onSectionSlide, highlightEdgeMatsClip,
      edgeMatsClip: new EdgeMaterials(section.kept),
      highlightMatsClip: new HighlightMaterials(() => c.palette, highlightEdgeMatsClip, section.kept),
      camera: persp,
      theme,
      background: null,
      transmissionTier: !isLowTierGpu(renderer),
      objects: new Map(),
      pickObjects: new Map(),
      materials: new MaterialCache(() => c.palette),
      edgeMats: new EdgeMaterials(),
      highlightEdgeMats,
      highlightMats: new HighlightMaterials(() => c.palette, highlightEdgeMats),
      transmissive: null,
      transmissionTargets: new Map(),
      sketchLayers: new Set(), pickables: new Set(), cameraListeners: new Set(), cameraMoved: true,
      dirty: true, boundsDirty: true, casters: "", shadowOn: true, cameraSet: false, mountedAt: performance.now(),
      openPending: false, openHold: false, openUntil: 0, openFramed: null, gpuPicker: null, markPick: null,
      projection: propsRef.current.projection ?? "auto",
      displayMode: propsRef.current.displayMode ?? "shaded-edges",
      cubeDragging: false,
      nav: null as unknown as CadNavigation,
      overlay: null as unknown as OverlayContext,
      casterBounds: () => casterBounds(c),
      triadAt: { left: TRIAD_MARGIN_PX, bottom: TRIAD_MARGIN_PX },
      triadMeasured: -Infinity,
      phone: phoneView,
      plain: !!propsRef.current.plain,
      blank: blankAtFirst,
      lightOwed: blankAtFirst,
      presentingUntil: 0,
      contextLost: false,
      sharedGeometry: new Map(),
      ao: new AmbientOcclusion(scene),
      aoOn: false,
      aoLevel: -1,
      aoChangedAt: 0,
      refreshAo: () => undefined,
      triangles: 0,
      bodiesDrawnPending: false,
      moving: false,
      edgesOwed: false,
      planeOcclusionOwed: false,
      slidAt: -Infinity,
      mode: propsRef.current.displayMode ?? "shaded-edges",
    };
    applyTheme(c, theme);
    applyStage(c, c.stageMode);
    c.refreshAo = () => {
      const block = aoBlockFor({ lowTier: isLowTierGpu(renderer), triangles: c.triangles, mode: c.mode, phone: isPhoneScreen(), section: c.section.active }, AO_MAX_TRIANGLES);
      // The Views menu describes the view the user works in.
      if (getActiveViewport() === handle) setAoBlock(block);
      const on = block === null && aoPreferred();
      if (on === c.aoOn) return;
      c.aoOn = on;
      invalidateAo(c);
      c.dirty = true;
    };
    const offAo = onAoChange(c.refreshAo);
    c.nav = new CadNavigation(persp, dom, () => {
      c.dirty = true;
      c.cameraMoved = true;
    });
    c.nav.ground = true;
    if (phoneView && !propsRef.current.plain) c.nav.radius *= openingRoom(el.clientWidth, el.clientHeight);
    c.nav.onTrackpadLikely = suggestTrackpad;
    c.nav.inertia = orbitInertia();
    const offInertia = onOrbitInertia((on) => {
      c.nav.inertia = on;
      if (!on) c.nav.stopSpin();
    });
    // Keyboard steps are the user's own camera moves, like a drag.
    const offKeys = installViewKeyboard(dom, () => c.nav, () => {
      c.cameraSet = true;
      c.dirty = true;
    });
    nameView(dom, c.plain);
    dom.style.opacity = c.blank ? "0" : "";
    // Tasks of their own, once the page has settled: together they are a quarter of a second on a cheap phone.
    let cancelLight = c.lightOwed
      ? whenIdle(() => {
          cancelLight = null;
          void prepareEnvironment(renderer).then(() => {
            if (lost) return;
            cancelLight = whenIdle(() => {
              lightScene(c);
              // Where it fails, the first frame does it all, as it would have.
              cancelLight = whenIdle(() => void rehearse(c, () => lost || !c.blank || c.contextLost || c.objects.size > 0).catch(() => undefined));
            });
          });
        })
      : null;
    let lost = false;
    const pruneLayers = () => c.sketchLayers.forEach((l) => l.disposed && c.sketchLayers.delete(l));
    const projected = new THREE.Vector3();
    const posed = { cam: null as THREE.Camera | null, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3() };
    c.overlay = {
      scene,
      camera: () => c.camera,
      dom,
      render: () => {
        c.dirty = true;
        // Sketches and other overlays may have grown past the content the clip planes keep.
        c.boundsDirty = true;
      },
      worldPerPixel: () => worldPerPixelAt(c.nav.radius, el.clientHeight),
      nav: c.nav,
      place: (poses) => {
        for (const [id, o] of c.objects) {
          const m = poses?.[id];
          if (m) applyPlacement(o, m, true);
          else if (o.group.userData.placed) applyPlacement(o, o.body.matrix, false);
        }
        // A part sliding under the pointer is motion like an orbit: a large model's edges step aside for it.
        if (poses) c.slidAt = performance.now();
        // The old occlusion and shadow would be left behind, but they are drawn from every body: while the part
        // is moving they wait, and the change to the bodies at the drop draws them again.
        if (!poses) {
          invalidateAo(c);
          c.shadow.invalidate();
        }
        c.dirty = true;
        c.boundsDirty = true;
      },
      project: (p, opts) => {
        // Only when the camera has moved since the last call: placing a few hundred mate markers after each frame
        // of an orbit paid for the camera's whole subtree (its lights) on every one of them.
        const cam = c.camera;
        if (cam !== posed.cam || !cam.position.equals(posed.position) || !cam.quaternion.equals(posed.quaternion) || !cam.scale.equals(posed.scale)) {
          cam.updateMatrixWorld();
          posed.cam = cam;
          posed.position.copy(cam.position);
          posed.quaternion.copy(cam.quaternion);
          posed.scale.copy(cam.scale);
        }
        const v = projected.set(p[0], p[1], p[2]).project(c.camera);
        const out = {
          x: ((v.x + 1) / 2) * el.clientWidth,
          y: ((1 - v.y) / 2) * el.clientHeight,
          visible: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && Math.abs(v.z) <= 1,
        };
        if (!opts?.occlusion || !out.visible) return opts?.occlusion ? { ...out, occluded: false } : out;
        const occluded = isOccluded(p, v.x, v.y);
        return { ...out, visible: !occluded, occluded };
      },
      onCameraChange: (cb) => {
        c.cameraListeners.add(cb);
        return () => {
          c.cameraListeners.delete(cb);
        };
      },
      createSketchLayer: (featureId, frame) => {
        pruneLayers();
        const layer = new SketchLayer(c.overlay, frame, () => propsRef.current.theme, featureId);
        c.sketchLayers.add(layer);
        return layer;
      },
      addPickable: (source) => {
        c.pickables.add(source);
        return () => {
          c.pickables.delete(source);
        };
      },
      sectionHides: (bodyId, p) => sectionHides(c.section.view, bodyId, p),
      bodyUnder: (e) => bodyUnder(e),
      // The cube and the 3D section arrow are drawn in this canvas, so overlays listening on it see their presses first.
      overViewControls: (e) => !!c.cube?.hit(e.clientX, e.clientY, c.el.getBoundingClientRect(), propsRef.current.insets, c.camera, c.nav.target) || sectionGizmoHit(e),
    };
    ctx.current = c;

    // Plan §3.12: at most DPR 2 and about 8.3 Mpx, and 1 while the frame guard says the GPU cannot keep up.
    const guard = new FrameGuard();
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      const dpr = targetDpr(window.devicePixelRatio, w, h, guard.degraded);
      // Setting the size, even unchanged, clears the drawing buffer; skip it when nothing changed.
      if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
      renderer.transmissionResolutionScale = transmissionScale(dpr);
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== w || size.y !== h) renderer.setSize(w, h, false);
      dom.style.width = "100%";
      dom.style.height = "100%";
      labels.setSize(w, h);
      for (const m of edgeCaches(c)) m.setResolution(w, h);
      const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
      if (c.ao.setSize(buffer.x, buffer.y, dpr)) invalidateAo(c);
      persp.aspect = w / Math.max(h, 1);
      persp.updateProjectionMatrix();
      c.nav.apply();
      // Docks and panes settling as the document opens: frame again for the canvas they leave.
      if (c.openFramed) c.openPending = true;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    // Moving to a screen with another pixel ratio leaves the CSS size alone,
    // so the observer stays quiet: resize the drawing buffer on the media change.
    let dprQuery: MediaQueryList | null = null;
    const onDpr = () => {
      resize();
      c.dirty = true;
      watchDpr();
    };
    const watchDpr = () => {
      dprQuery?.removeEventListener("change", onDpr);
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprQuery.addEventListener("change", onDpr);
    };
    watchDpr();

    let raf = 0;
    let lastGridSpacing = 0;
    let lastCamSent = 0;
    let lastCam = "";
    let rollWas = false;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (c.turntable) {
        if (c.nav.isDragging || c.cubeDragging || c.sectionDragging) {
          c.turntable = false;
        } else {
          const dt = Math.min(0.05, Math.max(0, (now - c.turntableLastMs) / 1000));
          c.turntableLastMs = now;
          c.nav.theta += dt * 0.35;
          c.nav.apply();
          c.dirty = true;
          c.cameraMoved = true;
        }
      }
      const animating = c.nav.tick(now);
      syncProjection(c);
      const pole = isPoleView(c.nav.phi);
      if (pole !== rollWas) {
        rollWas = pole;
        if (rollOffered(c, propsRef.current.showViewControls)) bridge.current.setShowRoll(pole);
      }
      const onCamera = propsRef.current.onCamera;
      if (onCamera && now - lastCamSent > 100) {
        const n = c.nav;
        const cam: CameraState = [n.target.x, n.target.y, n.target.z, n.radius, n.theta, n.phi].map((v) => Math.round(v * 1000) / 1000) as CameraState;
        const key = cam.join(",");
        if (key !== lastCam) {
          lastCam = key;
          lastCamSent = now;
          onCamera(cam);
        }
      }
      if (c.openPending) {
        c.openPending = false;
        openingFrame(c, now);
      }
      c.moving = animating || c.cubeDragging || c.sectionDragging || c.nav.isDragging || now - c.nav.inputAt < EDGE_REST_MS || now - c.slidAt < EDGE_REST_MS;
      if (c.edgesOwed && !c.moving) c.dirty = true;
      // Nothing changed, nothing drawn: a settled view costs no GPU time.
      const draw = c.dirty || animating || c.cubeDragging || c.sectionDragging;
      // Only frames the user is driving count toward the guard; the first drawn after it trips is already at DPR 1.
      if (guard.frame(now, draw && (c.cubeDragging || c.sectionDragging || now - c.nav.inputAt < 150))) {
        resize();
        c.dirty = true;
      }
      // The occlusion belongs to one camera: any move waits for stillness to draw it again.
      if (c.cameraMoved) invalidateAo(c);
      if ((draw || c.dirty) && !c.contextLost) {
        if (!c.blank) drawFrame(c, propsRef.current.insets);
        c.dirty = false;
        if (c.bodiesDrawnPending) {
          c.bodiesDrawnPending = false;
          propsRef.current.onBodiesDrawn?.(performance.now());
        }
      } else if (
        // IDLE path (plan §3.12): still for a moment, add AO and fade it in over three frames, then draw nothing.
        c.aoOn && !c.blank && c.aoLevel < AO_FADE.length - 1 && !c.contextLost && !c.nav.isDragging && !c.cubeDragging && !c.sectionDragging
        && now - c.aoChangedAt >= AO_IDLE_MS && now - c.nav.inputAt >= AO_IDLE_MS
      ) {
        c.aoLevel++;
        drawFrame(c, propsRef.current.insets);
      }
      // The grid's spacing changes with the zoom; a consumer that just started listening hears it at once.
      const onGridSpacing = propsRef.current.onGridSpacing;
      if (onGridSpacing && (c.cameraMoved || lastGridSpacing === 0)) {
        const mm = gridSpacingAt(c.overlay.worldPerPixel());
        if (mm !== lastGridSpacing) {
          lastGridSpacing = mm;
          onGridSpacing(mm);
        }
      }
      pivotDot.place(pivotScreen(c.overlay.project, c.nav.pivot));
      // After the frame, so overlays lay out against the camera just drawn.
      if (c.cameraMoved) {
        c.cameraMoved = false;
        if (c.moving) {
          c.planeOcclusionOwed = true;
        } else {
          c.planeOcclusionOwed = false;
          occludePlaneLabels(c);
        }
        orient.current.camera(c.nav.theta, c.nav.phi);
        for (const cb of [...c.cameraListeners]) {
          try {
            cb();
          } catch (err) {
            console.error("onCameraChange listener failed", err);
          }
        }
      } else if (c.planeOcclusionOwed && !c.moving) {
        c.planeOcclusionOwed = false;
        occludePlaneLabels(c);
      }
    };
    raf = requestAnimationFrame(loop);

    // ---------------------------------------------------------- picking
    // One ray cast over everything pickable (C1, plan §4.5 task 9): body
    // faces and edges, the origin planes, and pickable sources (passive
    // sketches). Clicks, hover, double-clicks, right-clicks and "select
    // other" all read it, so they always agree on what is under the cursor.
    const ray = new THREE.Raycaster();
    // Edges are picked in screen space: a fixed number of CSS px either side of the line,
    // more on a zoomed-out page or a touch screen (picking.ts pickPx). Set again per cast.
    ray.params.Line2 = { threshold: displayPickPx(EDGE_PICK_PX) };
    const pointerOf = (e: { clientX: number; clientY: number }) => {
      const rect = dom.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top, w: rect.width, h: rect.height };
    };
    const ndcOf = (e: { clientX: number; clientY: number }) => {
      const p = pointerOf(e);
      return new THREE.Vector2((p.x / p.w) * 2 - 1, -(p.y / p.h) * 2 + 1);
    };
    /** The bodies clicks resolve against. */
    const pickPool = function* (opaqueOnly = false) {
      // A feature preview is on screen: pick the model from before it, which is
      // not drawn, so the original edges stay selectable. Occlusion is about
      // what is drawn, so it always tests the drawn bodies.
      const pool = !opaqueOnly && propsRef.current.pickModel != null ? c.pickObjects : c.objects;
      for (const o of pool.values()) {
        if (pool === c.objects && !o.group.visible) continue;
        if (o.look.opacity <= 0) continue;
        if (opaqueOnly && (o.look.opacity < 1 || o.body.ghost)) continue;
        yield o;
      }
    };
    const meshTargets = (withEdges: boolean, opaqueOnly = false) => {
      const targets: THREE.Object3D[] = [];
      for (const o of pickPool(opaqueOnly)) {
        targets.push(o.mesh);
        // Feature edges of plain meshes have no refs, so they cannot be picked as edges.
        if (withEdges && o.edgeRefOfSegment.length) targets.push(o.edges);
      }
      return targets;
    };
    const ownerOf = (obj: THREE.Object3D) => {
      for (const map of [c.objects, c.pickObjects]) {
        for (const o of map.values()) if (o.mesh === obj || o.edges === obj) return o;
      }
      return undefined;
    };
    const surfaceOf = (h: THREE.Intersection): SurfaceCandidate | null => {
      const bo = ownerOf(h.object);
      if (!bo) return null;
      const s: SurfaceCandidate = { body: bodyKey(bo.body), point: [h.point.x, h.point.y, h.point.z], depth: h.distance };
      if (h.faceIndex != null) {
        if (h.face) {
          const n = h.face.normal.clone();
          // Raycast normals are in body space; only placed bodies need turning.
          if (bo.body.matrix) n.applyMatrix3(new THREE.Matrix3().getNormalMatrix(bo.mesh.matrixWorld)).normalize();
          s.normal = [n.x, n.y, n.z];
        }
        if (bo.body.faces?.length) {
          const tri = h.faceIndex * 3;
          // Binary search the face whose index range contains this triangle.
          let lo = 0, hi = bo.faceStarts.length - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (bo.faceStarts[mid] <= tri) lo = mid;
            else hi = mid - 1;
          }
          s.face = bo.body.faces[lo]?.ref;
        }
      }
      return s;
    };
    const edgeOf = (h: THREE.Intersection): EdgeCandidate | null => {
      const bo = ownerOf(h.object);
      // LineSegments2 reports the segment as faceIndex (one instance per segment).
      const ref = bo && h.faceIndex != null ? bo.edgeRefOfSegment[h.faceIndex] : undefined;
      const at = h.pointOnLine ?? h.point;
      return bo && ref ? { body: bodyKey(bo.body), edge: ref, point: [at.x, at.y, at.z], depth: h.distance } : null;
    };
    /** World size of a CSS px at `depth` along the view: picks within a few of them compete by size. */
    const pixelAt = (depth: number) => {
      const H = Math.max(1, el.clientHeight);
      if (c.camera instanceof THREE.OrthographicCamera) return (c.camera.top - c.camera.bottom) / c.camera.zoom / H;
      return worldPerPixelAt(depth, H);
    };
    const slackAt = (depth: number) => PICK_DEPTH_PX * pixelAt(depth);
    // ---- section view: what is cut away is not there for any ray, and a filled cut face stops one.
    /** Whether the section hides the world point `p` of body `id`. */
    const cutAway = (id: string, p: Vec3) => sectionHides(c.section.view, id, p);
    /** A ray-cast hit on something the section leaves drawn. */
    const drawn = (h: THREE.Intersection) => {
      if (!c.section.view) return true;
      const bo = ownerOf(h.object);
      const at = h.pointOnLine ?? h.point;
      return !bo || !cutAway(bodyKey(bo.body), [at.x, at.y, at.z]);
    };
    const bothSides = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const capSphere = new THREE.Sphere();
    /**
     * The filled cut faces `rc`'s ray meets among `pool`, nearest first
     * (section.ts capDepth): for each body the planes cross, the ray is cast
     * through both sides of its mesh to know whether it is inside the solid
     * where it leaves the removed half.
     */
    const capsAlong = (rc: THREE.Raycaster, pool: Iterable<BodyObjects>): { body: BodyObjects; depth: number; plane: number }[] => {
      const view = c.section.view;
      if (!view?.cap) return [];
      const out: { body: BodyObjects; depth: number; plane: number }[] = [];
      const o3 = rc.ray.origin, d3 = rc.ray.direction;
      for (const o of pool) {
        if (!sectionCuts(view, bodyKey(o.body)) || !capped(o)) continue;
        const g = o.mesh.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        o.mesh.updateWorldMatrix(true, false);
        if (!rc.ray.intersectsSphere(capSphere.copy(g.boundingSphere!).applyMatrix4(o.mesh.matrixWorld))) continue;
        const own = o.mesh.material;
        o.mesh.material = bothSides;
        let crossings: number[];
        const far = rc.far;
        rc.far = Infinity;
        try {
          crossings = rc.intersectObject(o.mesh, false).map((h) => h.distance);
        } finally {
          o.mesh.material = own;
          rc.far = far;
        }
        const hit = capDepth(view.planes, [o3.x, o3.y, o3.z], [d3.x, d3.y, d3.z], crossings);
        if (hit && hit.depth <= far) out.push({ body: o, ...hit });
      }
      return out.sort((a, b) => a.depth - b.depth);
    };
    /** The drawn body under the pointer and the point on it: the nearest surface the section leaves, or a filled cut face. */
    const bodyUnder = (e: { clientX: number; clientY: number }): { body: string; point: Vec3 } | null => {
      ray.setFromCamera(ndcOf(e), c.camera);
      let best: { body: string; point: Vec3; depth: number } | null = null;
      for (const h of ray.intersectObjects(meshTargets(false), false)) {
        const bo = ownerOf(h.object);
        if (!bo || !drawn(h)) continue;
        best = { body: bodyKey(bo.body), point: [h.point.x, h.point.y, h.point.z], depth: h.distance };
        break;
      }
      const cap = capsAlong(ray, pickPool())[0];
      if (cap && (!best || cap.depth < best.depth)) {
        const at = ray.ray.at(cap.depth, new THREE.Vector3());
        best = { body: bodyKey(cap.body.body), point: [at.x, at.y, at.z], depth: cap.depth };
      }
      return best && { body: best.body, point: best.point };
    };
    /**
     * The vertices within VERTEX_PICK_PX of the pointer that nothing hides,
     * nearest on screen first. A vertex has no area for the ray to meet, so
     * it is found on screen and tested for occlusion on its own. Its depth is
     * where the pointer's ray passes it, but never behind the surface the ray
     * meets: the corner of a face is on that face.
     */
    const vertexHits = (e: { clientX: number; clientY: number }, surface: number): ViewportHit[] => {
      const p = pointerOf(e);
      c.camera.updateMatrixWorld();
      const found: { hit: ViewportHit; px: number }[] = [];
      const world = new THREE.Vector3();
      for (const o of pickPool()) {
        const verts = verticesOf(o);
        if (!verts.length) continue;
        o.mesh.updateWorldMatrix(true, false);
        const mw = o.mesh.matrixWorld;
        const toScreen = (q: readonly [number, number, number]) => {
          const v = projected.set(q[0], q[1], q[2]).applyMatrix4(mw).project(c.camera);
          return { x: ((v.x + 1) / 2) * p.w, y: ((1 - v.y) / 2) * p.h, visible: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && Math.abs(v.z) <= 1 };
        };
        for (const n of nearestOnScreen(verts, toScreen, p.x, p.y, displayPointPickPx(VERTEX_PICK_PX))) {
          world.set(n.vertex.point[0], n.vertex.point[1], n.vertex.point[2]).applyMatrix4(mw);
          const at: Vec3 = [world.x, world.y, world.z];
          if (cutAway(bodyKey(o.body), at)) continue;
          const ndc = projected.copy(world).project(c.camera);
          if (isOccluded(at, ndc.x, ndc.y)) continue;
          const depth = Math.min(depthAlong(ray.ray, world), surface);
          found.push({ hit: { ref: n.vertex.ref, kind: "vertex", body: bodyKey(o.body), point: at, depth }, px: n.distPx });
        }
      }
      return found.sort((a, b) => a.px - b.px).map((f) => f.hit);
    };
    /**
     * Every hit under the pointer the filter can use (C1 shape), in no
     * particular order. Of the vertices, only the one nearest the pointer on
     * screen unless `allVertices` ("select other" lists them all).
     */
    const castAll = (e: { clientX: number; clientY: number }, filter: ReadonlySet<PickKind>, allVertices = false, hover = false): ViewportHit[] => {
      ray.setFromCamera(ndcOf(e), c.camera);
      ray.params.Line2 = { threshold: displayPickPx(EDGE_PICK_PX) };
      const out: ViewportHit[] = [];
      let surface = Infinity;
      // Hover over a big model: the surface from the GPU, edges still from the ray (plan §3.12).
      const gpu = hover ? gpuSurface(e) : undefined;
      if (gpu) {
        out.push(surfaceToHit(gpu));
        surface = gpu.depth;
      }
      const targets = gpu !== undefined ? meshTargets(wantsEdges(filter)).filter(isEdgeObject) : meshTargets(wantsEdges(filter));
      for (const h of ray.intersectObjects(targets, false)) {
        if (!drawn(h)) continue;
        if (isEdgeObject(h.object)) {
          const cand = edgeOf(h);
          if (cand) out.push(edgeToHit(cand));
        } else {
          const cand = surfaceOf(h);
          if (cand) {
            out.push(surfaceToHit(cand));
            surface = Math.min(surface, cand.depth);
          }
        }
      }
      // A filled cut face is its body, not one of its faces: it selects the part and hides what is behind it.
      for (const cap of capsAlong(ray, pickPool())) {
        const at = ray.ray.at(cap.depth, new THREE.Vector3());
        const n = c.section.view!.planes[cap.plane].normal;
        out.push(surfaceToHit({ body: bodyKey(cap.body.body), point: [at.x, at.y, at.z], normal: [n[0], n[1], n[2]], depth: cap.depth }));
        surface = Math.min(surface, cap.depth);
      }
      if (filter.has("vertex")) {
        const vs = vertexHits(e, surface);
        out.push(...(allVertices ? vs : vs.slice(0, 1)));
      }
      if (filter.has("plane")) for (const h of c.planes.pick(ray.ray)) out.push(foreignHit(h));
      if (c.pickables.size) {
        const p = pointerOf(e);
        const query: PickQuery = {
          ray: ray.ray,
          camera: c.camera,
          pointer: { x: p.x, y: p.y },
          tolerancePx: displayPickPx(EDGE_PICK_PX),
          sketchTolerancePx: displayPickPx(SKETCH_CURVE_PICK_PX),
          kinds: filter,
          toScreen: (v) => c.overlay.project([v.x, v.y, v.z]),
        };
        for (const src of c.pickables) {
          if (!src.pickEnabled() || ![...src.pickKinds].some((k) => filter.has(k))) continue;
          try {
            for (const h of src.pick(query)) out.push(foreignHit(h));
          } catch (err) {
            console.error("a pickable source failed", err);
          }
        }
      }
      return out;
    };
    /**
     * The surface under the pointer from the GPU (./gpuPick) when the bodies
     * that can be picked hold more than GPU_PICK_TRIANGLES (null: no surface
     * there); otherwise, or when the GPU cannot, undefined, and the ray cast
     * tests the triangles.
     */
    const picker = new GpuPicker(renderer);
    c.gpuPicker = picker;
    const gpuSurface = (e: { clientX: number; clientY: number }): SurfaceCandidate | null | undefined => {
      // The ID pass draws whole bodies: under a section the ray cast, which knows the planes and the caps, picks.
      if (c.contextLost || !picker.supported || c.section.active) return undefined;
      const pool = [...pickPool()];
      let tris = 0;
      for (const o of pool) tris += trianglesOf(o.mesh.geometry);
      if (tris <= GPU_PICK_TRIANGLES) return undefined;
      // Over empty space no body's bounds meet the ray: nothing to draw or read back.
      const sphere = new THREE.Sphere();
      const near = pool.some((o) => {
        const g = o.mesh.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        o.mesh.updateWorldMatrix(true, false);
        return ray.ray.intersectsSphere(sphere.copy(g.boundingSphere!).applyMatrix4(o.mesh.matrixWorld));
      });
      if (!near) return null;
      const p = pointerOf(e);
      c.camera.updateMatrixWorld();
      const g = picker.pick(pool.map((o) => ({ mesh: o.mesh, faces: o.body.faces })), c.camera, p.x, p.y, p.w, p.h);
      if (!g) return null;
      const o = pool[g.index];
      if (!o) return null;
      const at = ray.ray.at(g.depth, new THREE.Vector3());
      return { body: bodyKey(o.body), face: g.face >= 0 ? o.body.faces?.[g.face]?.ref : undefined, point: [at.x, at.y, at.z], depth: g.depth };
    };
    const pick = (e: { clientX: number; clientY: number }, hover = false): ViewportHit | null => {
      const filter = effectiveFilter(propsRef.current);
      return filter === "none" ? null : choosePick(castAll(e, filter, false, hover), filter, slackAt, propsRef.current.pickPrefer);
    };
    const candidates = (e: { clientX: number; clientY: number }): ViewportHit[] => {
      const filter = effectiveFilter(propsRef.current);
      return filter === "none" ? [] : listPicks(castAll(e, filter, true), filter);
    };
    /** The pick, then everything else under the pointer nearest first, solids or not: "Select other". */
    const selectOtherList = (e: { clientX: number; clientY: number }): { hit: ViewportHit | null; list: ViewportHit[] } => {
      const hit = pick(e);
      return { hit, list: cycleOrder(hit, candidates(e)) };
    };
    /** The cycle "select other" is in (picking.ts cycleClick), or null. */
    let cycle: PickCycle | null = null;
    const endCycle = () => {
      if (!cycle) return;
      cycle = null;
      propsRef.current.onPickCycle?.(null);
    };
    /** One click with select other: the hit to report, or undefined for the second half of a double-click. */
    const cyclePick = (e: PointerEvent): ViewportHit | null | undefined => {
      const p = propsRef.current;
      const filter = effectiveFilter(p);
      if (filter === "none") return null;
      // Alt also asks for what pick-through may reach, even kinds the filter leaves out (regions).
      const through = p.pickThroughKinds ?? filter;
      const all = castAll(e, e.altKey ? new Set([...filter, ...through]) : filter, true);
      const step = cycleClick(
        cycle,
        { x: e.clientX, y: e.clientY, t: performance.now(), alt: e.altKey, repeat: p.selectOther === "alt+repeat" },
        pick(e),
        e.altKey ? pickThrough(all, through, slackAt) : null,
        listPicks(all, filter),
      );
      cycle = step.cycle;
      p.onPickCycle?.(cycle && cycle.hits.length > 1 ? { hits: [...cycle.hits], index: cycle.index, at: { x: cycle.x, y: cycle.y } } : null);
      return step.kind === "ignore" ? undefined : step.hit;
    };
    /** Whether an opaque body hides the world point p (UX-E), seen through NDC (nx, ny). */
    const occlusionRay = new THREE.Raycaster();
    const isOccluded = (p: Vec3, nx: number, ny: number) => {
      occlusionRay.setFromCamera(new THREE.Vector2(nx, ny), c.camera);
      const r = occlusionRay.ray;
      const dist = (p[0] - r.origin.x) * r.direction.x + (p[1] - r.origin.y) * r.direction.y + (p[2] - r.origin.z) * r.direction.z;
      // A point on a visible surface is not hidden by that surface.
      occlusionRay.far = Math.max(0, dist - Math.max(1e-3 * dist, 2 * pixelAt(dist)));
      // Short-circuit on the first occluding body instead of intersecting & sorting every mesh.
      const hits: THREE.Intersection[] = [];
      for (const mesh of meshTargets(false, true)) {
        hits.length = 0;
        occlusionRay.intersectObject(mesh, false, hits);
        if (hits.some(drawn)) return true;
      }
      return c.section.active && capsAlong(occlusionRay, pickPool(true)).length > 0;
    };

    // Zoom and orbit centre on the drawn surface under the cursor (plan §3.9).
    const surfaceRay = new THREE.Raycaster();
    // A phone's simple view: a turn begun beside the design still turns the design, which kept drifting off a wide screen.
    c.nav.centreOf = () => {
      const box = c.plain ? visibleBox(c) : null;
      return box && !box.isEmpty() ? box.getCenter(new THREE.Vector3()) : null;
    };
    c.nav.surfaceAt = (ndc) => {
      surfaceRay.setFromCamera(ndc, c.camera);
      const hit = surfaceRay.intersectObjects(meshTargets(false, true), false).find(drawn);
      const cap = c.section.active ? capsAlong(surfaceRay, pickPool(true))[0] : undefined;
      if (cap && (!hit || cap.depth < hit.distance)) return surfaceRay.ray.at(cap.depth, new THREE.Vector3());
      return hit ? hit.point.clone() : null;
    };

    // Box selection: what a left drag past the slop selects (C1 onBoxSelect).
    const projector = new THREE.Vector3();
    const boxBodies = (): BoxBody[] => {
      const W = el.clientWidth, H = el.clientHeight;
      c.camera.updateMatrixWorld();
      const out: BoxBody[] = [];
      const cutBox = new THREE.Box3();
      for (const o of c.objects.values()) {
        if (!o.group.visible || o.body.ghost) continue;
        o.group.updateWorldMatrix(true, false);
        // A body the section removes entirely shows nothing, so a box cannot select it.
        if (sectionCuts(c.section.view, bodyKey(o.body))) {
          cutBox.makeEmpty().expandByObject(o.mesh);
          if (boxCutAway(c.section.view!.planes, cutBox.min.toArray(), cutBox.max.toArray())) continue;
        }
        const mw = o.group.matrixWorld;
        const pos = o.body.positions;
        const toScreen = (x: number, y: number, z: number): [number, number] => {
          projector.set(x, y, z).applyMatrix4(mw).project(c.camera);
          // Behind the camera or past the far plane: not on screen.
          if (projector.z < -1 || projector.z > 1) return [NaN, NaN];
          return [((projector.x + 1) / 2) * W, ((1 - projector.y) / 2) * H];
        };
        const screen = new Float32Array((pos.length / 3) * 2);
        for (let i = 0; i < pos.length / 3; i++) {
          const [x, y] = toScreen(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
          screen[i * 2] = x;
          screen[i * 2 + 1] = y;
        }
        const idx = o.body.indices;
        const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), n = new THREE.Vector3(), eye = new THREE.Vector3();
        out.push({
          body: o.body,
          screen,
          project: toScreen,
          vertices: () => verticesOf(o),
          facing: (t) => {
            const v = (k: number, into: THREE.Vector3) => into.set(pos[idx[t * 3 + k] * 3], pos[idx[t * 3 + k] * 3 + 1], pos[idx[t * 3 + k] * 3 + 2]).applyMatrix4(mw);
            v(0, a);
            v(1, b);
            v(2, d);
            n.subVectors(b, a).cross(d.sub(a));
            if (c.camera instanceof THREE.OrthographicCamera) c.camera.getWorldDirection(eye).negate();
            else eye.subVectors(c.camera.position, a);
            return n.dot(eye) > 0;
          },
        });
      }
      return out;
    };
    const runBox = (rect: Rect, mode: "window" | "crossing") => {
      const filter = effectiveFilter(propsRef.current);
      if (filter === "none") return [] as string[];
      const kind = boxKind(filter);
      const refs = kind ? boxSelect(boxBodies(), rect, mode, kind) : [];
      if (c.pickables.size) {
        for (const src of c.pickables) {
          if (!src.pickEnabled() || !src.boxSelect || ![...src.pickKinds].some((k) => filter.has(k))) continue;
          refs.push(...src.boxSelect({ rect, mode, camera: c.camera, kinds: filter, toScreen: (v) => c.overlay.project([v.x, v.y, v.z]) }));
        }
      }
      return [...new Set(refs)];
    };

    // A freehand mark (voice: "fillet here"): the edges, corners and faces it points at (./strokeSelect).
    const markRay = new THREE.Raycaster();
    const markPoint = new THREE.Vector3();
    /**
     * The stroke in model space: each sample on the surface under it; over empty space, on the plane facing
     * the camera at the depth of the samples that hit (or of the orbit target), so a loop drawn round a part
     * stays round it as the view turns. At most 96 samples: enough for a doodle, cheap to cast.
     */
    const markPath = (stroke: readonly ScreenPoint[], W: number, H: number): Vec3[] => {
      const step = Math.max(1, Math.ceil(stroke.length / 96));
      const samples = stroke.filter((_, i) => i % step === 0 || i === stroke.length - 1);
      const meshes = meshTargets(false);
      const hits = samples.map(([x, y]) => {
        markRay.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), c.camera);
        return markRay.intersectObjects(meshes, false).find(drawn)?.point.clone() ?? null;
      });
      const anchor = hits.find((h): h is THREE.Vector3 => !!h) ?? c.nav.target.clone();
      const facing = new THREE.Plane().setFromNormalAndCoplanarPoint(c.camera.getWorldDirection(new THREE.Vector3()), anchor);
      return samples.flatMap(([x, y], i) => {
        const hit = hits[i];
        if (hit) return [[hit.x, hit.y, hit.z] as Vec3];
        markRay.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), c.camera);
        const p = markRay.ray.intersectPlane(facing, new THREE.Vector3());
        return p ? [[p.x, p.y, p.z] as Vec3] : [];
      });
    };
    c.markPick = (stroke) => {
      const W = Math.max(1, el.clientWidth), H = Math.max(1, el.clientHeight);
      c.camera.updateMatrixWorld();
      return { ...markPickOf(stroke, W, H), path: markPath(stroke, W, H) };
    };
    const markPickOf = (stroke: readonly ScreenPoint[], W: number, H: number): MarkPick => {
      return strokeSelect(boxBodies(), stroke, {
        surfaceAt: (x, y) => {
          markRay.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), c.camera);
          const hit = markRay.intersectObjects(meshTargets(false), false).find(drawn);
          const s = hit && surfaceOf(hit);
          return s ? { face: s.face, point: s.point, normal: s.normal } : null;
        },
        // Straight in from the surface until the material ends: the wall a cut at the mark goes through.
        thicknessAt: (point, normal) => {
          const n = new THREE.Vector3(normal[0], normal[1], normal[2]).normalize().negate();
          if (!n.lengthSq()) return null;
          markRay.set(new THREE.Vector3(point[0], point[1], point[2]).addScaledVector(n, 1e-3), n);
          markRay.far = Infinity;
          let best: number | null = null;
          for (const o of c.objects.values()) {
            if (!o.group.visible || o.body.ghost) continue;
            o.mesh.updateWorldMatrix(true, false);
            // From inside a solid the ray meets the far side's back faces: draw both sides for the test.
            const own = o.mesh.material;
            o.mesh.material = bothSides;
            try {
              for (const h of markRay.intersectObject(o.mesh, false)) {
                if (h.distance > 1e-4 && (best == null || h.distance < best)) best = h.distance;
                break;
              }
            } finally {
              o.mesh.material = own;
            }
          }
          return best == null ? null : best + 1e-3;
        },
        hidden: (body, x, y, z, sx, sy) => {
          for (const o of c.objects.values()) {
            if (o.body !== body) continue;
            markPoint.set(x, y, z).applyMatrix4(o.group.matrixWorld);
            return isOccluded([markPoint.x, markPoint.y, markPoint.z], (sx / W) * 2 - 1, -(sy / H) * 2 + 1);
          }
          return false;
        },
      });
    };

    let down: { x: number; y: number; pointerId: number; touch: boolean } | null = null;
    let rightDown: { x: number; y: number } | null = null;
    let box: { x0: number; y0: number; rect: Rect; mode: "window" | "crossing" } | null = null;
    let longPress = 0;
    let longPressed = false;
    // A left press that started on the view cube: a click looks that way, a drag orbits.
    let cubeDrag: { x: number; y: number; lastX: number; lastY: number; moved: boolean; pointerId: number } | null = null;
    // A left press that started on the 3D section arrow: dragging slides the cut plane live.
    let sectionDrag: {
      x: number;
      y: number;
      moved: boolean;
      pointerId: number;
      pxPerMm: { x: number; y: number } | null;
      mmPerPx: number;
      lastDelta: number;
      lastFine: boolean;
    } | null = null;
    let sectionHovered = false;
    const gizmoRay = new THREE.Raycaster();
    const sectionGizmoHit = (e: { clientX: number; clientY: number }): boolean => {
      if (!c.section.active || !propsRef.current.onSectionSlide) return false;
      gizmoRay.setFromCamera(ndcOf(e), c.camera);
      return c.sectionGizmo.hit(gizmoRay);
    };
    // Whether each of the last two left presses was a drag: a double-click
    // made of drags is not a double-click.
    let leftDragged = [false, false];
    // The last tap of a finger or Apple Pencil, for double-tap (fit / plane sketch); and palm rejection.
    let lastTap: { t: number; x: number; y: number; pen: boolean } | null = null;
    let lastPointerTouch = false;
    let penDoubleAt = -Infinity;
    const palm = new PalmGuard();
    const canBox = (e: PointerEvent) => {
      const p = propsRef.current;
      // An Alt-drag (or another navigation press) moves the camera instead.
      if (!p.onBoxSelect || p.pickingEnabled === false || e.pointerType === "touch" || c.nav.claimsPointer) return false;
      return effectiveFilter(p) !== "none";
    };
    const cancelLongPress = () => {
      clearTimeout(longPress);
      longPress = 0;
    };
    const hideBox = () => {
      box = null;
      boxEl.hidden = true;
    };
    const cubeHit = (e: { clientX: number; clientY: number }) =>
      c.cube?.hit(e.clientX, e.clientY, c.el.getBoundingClientRect(), propsRef.current.insets, c.camera, c.nav.target) ?? null;
    c.nav.ignore = (e) => !!cubeHit(e) || (e.button === 0 && sectionGizmoHit(e));
    // Apple Pencil drag orbits when box-selection isn't active (e.g. Component 3D view);
    // tapping still picks precisely, and sketch mode stops propagation before navigation sees it.
    c.nav.penOrbits = (e) => !canBox(e);
    // A click on the cube is an explicit view command: it frames, and the camera is the user's from then on.
    const lookAlong = (theta: number, phi: number) => lookAlongView(c, propsRef.current.insets, theta, phi, true);
    const onDown = (e: PointerEvent) => {
      if (performance.now() < c.presentingUntil) {
        c.presentingUntil = 0;
        c.nav.animateToState(c.nav.target.clone(), c.nav.radius, c.nav.theta, c.nav.phi, 0, true, c.nav.roll);
      }
      palm.notePen(e, "down");
      if (isPen(e)) e.preventDefault();
      if (palm.isPalmTouch(e, c.nav.multiTouch ? 2 : 1)) return;
      focusViewport(handle);
      c.refreshAo();
      if (e.button === 0 && cubeHit(e)) {
        cubeDrag = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false, pointerId: e.pointerId };
        c.cubeDragging = true;
        safeSetCapture(dom, e.pointerId);
        return;
      }
      if (e.button === 0 && sectionGizmoHit(e) && propsRef.current.onSectionSlide) {
        const anchor = c.sectionGizmo.anchorWorld();
        const normal = c.sectionGizmo.normalWorld();
        const mmPerPx = c.overlay.worldPerPixel();
        let pxPerMm: { x: number; y: number } | null = null;
        if (anchor && normal) {
          const step = Math.max(1, mmPerPx * 40);
          const a = c.overlay.project(anchor);
          const b = c.overlay.project([anchor[0] + normal[0] * step, anchor[1] + normal[1] * step, anchor[2] + normal[2] * step]);
          if (a.visible && b.visible) pxPerMm = { x: (b.x - a.x) / step, y: (b.y - a.y) / step };
        }
        sectionDrag = {
          x: e.clientX,
          y: e.clientY,
          moved: false,
          pointerId: e.pointerId,
          pxPerMm,
          mmPerPx,
          lastDelta: 0,
          lastFine: e.shiftKey,
        };
        c.sectionDragging = true;
        safeSetCapture(dom, e.pointerId);
        cancelAnimationFrame(hoverRaf);
        propsRef.current.onHover?.(null);
        hoverSection(true, true);
        propsRef.current.onSectionSlide(0, "start", e.shiftKey, mmPerPx);
        return;
      }
      lastPointerTouch = e.pointerType === "touch";
      // A second finger makes the press a pinch: no long press, no tap.
      if (lastPointerTouch && c.nav.multiTouch) {
        cancelLongPress();
        return;
      }
      if (e.button === 0) {
        down = { x: e.clientX, y: e.clientY, pointerId: e.pointerId, touch: e.pointerType === "touch" };
        longPressed = false;
        cancelLongPress();
        if (isTouchOrPen(e) && propsRef.current.onContextMenu) {
          // Touch and Apple Pencil have no right button: holding still opens the context menu (UX-B).
          const at = { clientX: e.clientX, clientY: e.clientY };
          longPress = window.setTimeout(() => {
            longPress = 0;
            if (!down) return;
            longPressed = true;
            const so = selectOtherList(at);
            propsRef.current.onContextMenu?.(so.hit, { x: at.clientX, y: at.clientY }, so.list);
          }, LONG_PRESS_MS);
        }
      }
      if (e.button === 2) rightDown = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      palm.notePen(e, "up");
      const p = propsRef.current;
      if (e.button === 0 && sectionDrag) {
        const g = sectionDrag;
        sectionDrag = null;
        c.sectionDragging = false;
        safeReleaseCapture(dom, g.pointerId);
        if (g.moved) {
          const delta = sectionSlideDelta(e.clientX - g.x, e.clientY - g.y, g.pxPerMm, g.mmPerPx);
          p.onSectionSlide?.(delta, "end", e.shiftKey, g.mmPerPx);
        } else {
          p.onSectionSlide?.(0, "cancel", false, g.mmPerPx);
        }
        hoverSection(sectionGizmoHit(e), false);
        return;
      }
      if (e.button === 0 && cubeDrag) {
        const g = cubeDrag;
        cubeDrag = null;
        c.cubeDragging = false;
        safeReleaseCapture(dom, g.pointerId);
        const aim = cubeHit(e);
        if (!g.moved && aim) lookAlong(aim.theta, aim.phi);
        hoverCube(aim?.axes ?? null);
        return;
      }
      if (e.button === 2) {
        const d = rightDown;
        rightDown = null;
        // The cube is a camera control, not part of the model.
        if (cubeHit(e)) return;
        // A right-drag orbits in the default presets; only a click opens the menu.
        if (d && isClick(d, { x: e.clientX, y: e.clientY }) && p.onContextMenu) {
          const so = selectOtherList(e);
          p.onContextMenu(so.hit, { x: e.clientX, y: e.clientY }, so.list);
        }
        return;
      }
      cancelLongPress();
      if (e.button !== 0 || !down) return;
      if (box) {
        const b = box;
        hideBox();
        down = null;
        leftDragged = [leftDragged[1], true];
        safeReleaseCapture(dom, e.pointerId);
        // The rectangle too (canvas px), for callers that select whole parts (the assembly, R5-D).
        p.onBoxSelect?.(runBox(b.rect, b.mode), b.mode, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey }, b.rect);
        return;
      }
      const moved = !isClick(down, { x: e.clientX, y: e.clientY });
      down = null;
      leftDragged = [leftDragged[1], moved];
      // The long press already opened a menu: lifting the finger or pencil is not a tap.
      if (longPressed) {
        longPressed = false;
        return;
      }
      if (moved || p.pickingEnabled === false) return;
      if (e.pointerType === "touch") {
        // Fingers that pinched are not a tap; a second tap close to the first fits (plan §2.6).
        if (c.nav.multiTouch) return;
        // When the finger lifted, not when a busy frame let us see it: a rebuild must not split a double tap.
        const now = e.timeStamp || performance.now();
        const t = lastTap;
        lastTap = { t: now, x: e.clientX, y: e.clientY, pen: false };
        if (t && !t.pen && now - t.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - t.x, e.clientY - t.y) < DOUBLE_TAP_PX) {
          lastTap = null;
          handle.fit();
          return;
        }
      } else if (isPen(e)) {
        // iPadOS Safari may suppress synthetic dblclick after preventDefault() on pen pointerdown:
        // handle Apple Pencil double-tap cleanly (plane sketch / normal-to / fit on empty canvas).
        const now = e.timeStamp || performance.now();
        const t = lastTap;
        lastTap = { t: now, x: e.clientX, y: e.clientY, pen: true };
        if (t && t.pen && now - t.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - t.x, e.clientY - t.y) < DOUBLE_TAP_PX) {
          lastTap = null;
          penDoubleAt = performance.now();
          onDoubleClick(e);
          return;
        }
      }
      const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey };
      // Select other: Alt-click (and repeated clicks) step through what is under the pointer.
      // Shift and Ctrl add to the selection instead, as they always have.
      if (p.selectOther && !mods.shift && !mods.ctrl) {
        const hit = cyclePick(e);
        if (hit !== undefined) p.onPick(hit, mods);
        return;
      }
      endCycle();
      if (e.altKey && p.onPickCandidates) {
        p.onPickCandidates(candidates(e));
        return;
      }
      p.onPick(pick(e), mods);
    };
    const onCancel = (e?: PointerEvent) => {
      if (cubeDrag) safeReleaseCapture(dom, cubeDrag.pointerId);
      if (sectionDrag) {
        const g = sectionDrag;
        sectionDrag = null;
        c.sectionDragging = false;
        safeReleaseCapture(dom, g.pointerId);
        propsRef.current.onSectionSlide?.(0, "cancel", false, g.mmPerPx);
      }
      if (down) safeReleaseCapture(dom, down.pointerId);
      if (e) safeReleaseCapture(dom, e.pointerId);
      down = null;
      rightDown = null;
      cancelLongPress();
      hideBox();
      cubeDrag = null;
      c.cubeDragging = false;
      hoverCube(null);
      hoverSection(false, false);
    };
    const onDoubleClick = (e: MouseEvent) => {
      const p = propsRef.current;
      if (cubeHit(e) || sectionGizmoHit(e)) return;
      // Fingers have their own double-tap (fit), handled with the taps.
      if (lastPointerTouch) return;
      // Avoid firing twice when an Apple Pencil double-tap was already handled in pointerup.
      if (!(e instanceof PointerEvent) && performance.now() - penDoubleAt < 400) return;
      if (e.button !== 0 || leftDragged.some(Boolean)) return;
      if (p.onPlaneDoubleClick || p.onDoubleClick) {
        // What the clicks before it chose, when select other stepped on this spot; else the pick.
        const held = cycle && Math.hypot(e.clientX - cycle.x, e.clientY - cycle.y) < CLICK_SLOP_PX ? cycle.hits[cycle.index] : undefined;
        const picked = held ?? pick(e);
        // A plane the consumer starts a sketch on (the Component).
        if (picked?.kind === "plane" && p.onPlaneDoubleClick) return p.onPlaneDoubleClick(picked.ref);
        if (p.onDoubleClick?.(picked)) return;
      }
      // A sketch tool (or another mode) owns the mouse: never move the camera under it.
      if (p.pickingEnabled === false) return;
      const all = castAll(e, new Set<PickKind>(["face", "body", "plane"]));
      const hit = choosePick(all, new Set<PickKind>(["face", "body", "plane"]), slackAt);
      if (!hit) return handle.fit();
      if (hit.kind === "plane") {
        const f = c.planes.frameOf(hit.ref);
        if (f) return handle.lookAtPlane(f.origin, hit.normal ?? f.n, f.y);
      }
      if (!hit.normal) return;
      const n = new THREE.Vector3(...hit.normal);
      const at = new THREE.Vector3(...hit.point);
      // Look at the side of the face the user is looking at.
      if (n.dot(c.camera.position.clone().sub(at)) < 0) n.negate();
      handle.normalTo({ origin: hit.point, normal: [n.x, n.y, n.z] });
    };
    let hoverRaf = 0;
    // Over the cube the pointer says "click me"; the cursor a tool set (a sketch's crosshair) comes back after.
    let cursorBefore: string | null = null;
    const cubeCursor = (cursor: string | null) => {
      if (cursor) {
        if (cursorBefore === null) cursorBefore = dom.style.cursor;
        dom.style.cursor = cursor;
      } else if (cursorBefore !== null) {
        dom.style.cursor = cursorBefore;
        cursorBefore = null;
      }
    };
    const hoverCube = (axes: AxisTriple | null) => {
      if (c.cube?.setHover(axes)) {
        c.dirty = true;
        orient.current.hover(axes);
      }
      cubeCursor(cubeDrag?.moved ? "grabbing" : axes ? "pointer" : sectionDrag ? "grabbing" : sectionHovered ? "grab" : null);
    };
    const hoverSection = (over: boolean, dragging: boolean) => {
      sectionHovered = over;
      if (c.sectionGizmo.setState(over, dragging, c.section.view?.offsetLabel ?? null)) c.dirty = true;
      cubeCursor(dragging ? "grabbing" : over ? "grab" : cubeDrag?.moved ? "grabbing" : c.cube?.hoveredRegion ? "pointer" : null);
    };
    const onMove = (e: PointerEvent) => {
      palm.notePen(e, "move");
      if (e.pointerType === "touch" && palm.penDown) return;
      if (sectionDrag) {
        if (e.buttons === 0) {
          const g = sectionDrag;
          sectionDrag = null;
          c.sectionDragging = false;
          safeReleaseCapture(dom, g.pointerId);
          propsRef.current.onSectionSlide?.(g.moved ? g.lastDelta : 0, g.moved ? "end" : "cancel", g.lastFine, g.mmPerPx);
          hoverSection(sectionGizmoHit(e), false);
          return;
        }
        if (!sectionDrag.moved && Math.hypot(e.clientX - sectionDrag.x, e.clientY - sectionDrag.y) >= 2) {
          sectionDrag.moved = true;
        }
        if (sectionDrag.moved) {
          const delta = sectionSlideDelta(e.clientX - sectionDrag.x, e.clientY - sectionDrag.y, sectionDrag.pxPerMm, sectionDrag.mmPerPx);
          sectionDrag.lastDelta = delta;
          sectionDrag.lastFine = e.shiftKey;
          propsRef.current.onSectionSlide?.(delta, "move", e.shiftKey, sectionDrag.mmPerPx);
          c.dirty = true;
        }
        hoverSection(true, true);
        return;
      }
      if (cubeDrag) {
        if (e.buttons === 0) {
          const g = cubeDrag;
          cubeDrag = null;
          c.cubeDragging = false;
          safeReleaseCapture(dom, g.pointerId);
          hoverCube(cubeHit(e)?.axes ?? null);
          return;
        }
        const dx = e.clientX - cubeDrag.lastX;
        const dy = e.clientY - cubeDrag.lastY;
        cubeDrag.lastX = e.clientX;
        cubeDrag.lastY = e.clientY;
        if (!cubeDrag.moved && Math.hypot(e.clientX - cubeDrag.x, e.clientY - cubeDrag.y) > 4) cubeDrag.moved = true;
        if (cubeDrag.moved) {
          hoverCube(null);
          c.nav.orbitBy(dx, dy);
        }
        else hoverCube(cubeHit(e)?.axes ?? null);
        return;
      }
      if (down && e.pointerId === down.pointerId) {
        if (!isClick(down, { x: e.clientX, y: e.clientY })) cancelLongPress();
        if (!box && canBox(e) && !isClick(down, { x: e.clientX, y: e.clientY })) {
          const p0 = pointerOf({ clientX: down.x, clientY: down.y });
          box = { x0: p0.x, y0: p0.y, rect: { left: p0.x, top: p0.y, right: p0.x, bottom: p0.y }, mode: "window" };
          safeSetCapture(dom, e.pointerId);
          cancelAnimationFrame(hoverRaf);
          propsRef.current.onHover?.(null);
        }
        if (box) {
          const p = pointerOf(e);
          box.rect = { left: Math.min(box.x0, p.x), top: Math.min(box.y0, p.y), right: Math.max(box.x0, p.x), bottom: Math.max(box.y0, p.y) };
          // Dragged rightwards: a window; leftwards: a crossing (the CAD convention).
          box.mode = p.x >= box.x0 ? "window" : "crossing";
          boxEl.hidden = false;
          boxEl.classList.toggle("is-crossing", box.mode === "crossing");
          Object.assign(boxEl.style, {
            left: `${box.rect.left}px`, top: `${box.rect.top}px`,
            width: `${box.rect.right - box.rect.left}px`, height: `${box.rect.bottom - box.rect.top}px`,
          });
          return;
        }
      }
      if (c.cube && !c.nav.isDragging && !down) {
        const aim = cubeHit(e);
        if (aim) {
          cancelAnimationFrame(hoverRaf);
          propsRef.current.onHover?.(null);
          hoverSection(false, false);
          hoverCube(aim.axes);
          return;
        }
        hoverCube(null);
      }
      if (c.section.active && propsRef.current.onSectionSlide && !c.nav.isDragging && !down) {
        const over = sectionGizmoHit(e);
        if (over) {
          cancelAnimationFrame(hoverRaf);
          propsRef.current.onHover?.(null);
          hoverSection(true, false);
          return;
        }
        if (sectionHovered) hoverSection(false, false);
      } else if (sectionHovered) {
        hoverSection(false, false);
      }
      // The cycle belongs to one spot: moving away ends it (and its label).
      if (cycle && Math.hypot(e.clientX - cycle.x, e.clientY - cycle.y) >= CLICK_SLOP_PX) endCycle();
      if (!propsRef.current.onHover || c.nav.isDragging) return;
      cancelAnimationFrame(hoverRaf);
      hoverRaf = requestAnimationFrame(() => {
        const p = propsRef.current;
        if (!p.onHoverCandidates) return p.onHover?.(pick(e, true));
        // One cast for both: what a click takes, and how many things it could have been.
        const filter = effectiveFilter(p);
        const hits = filter === "none" ? [] : castAll(e, filter, false, true);
        p.onHover?.(filter === "none" ? null : choosePick(hits, filter, slackAt, p.pickPrefer));
        p.onHoverCandidates(filter === "none" ? [] : listPicks(hits, filter));
      });
    };
    // Hover must not outlive the pointer (REN-7: stale pre-selection).
    const onLeave = () => {
      cancelAnimationFrame(hoverRaf);
      hoverCube(null);
      if (!sectionDrag) hoverSection(false, false);
      endCycle();
      if (!box) {
        propsRef.current.onHover?.(null);
        propsRef.current.onHoverCandidates?.([]);
      }
    };
    const onPointerCancel = (e: PointerEvent) => {
      palm.notePen(e, "up");
      onCancel(e);
      onLeave();
    };
    const onFocusIn = () => {
      focusViewport(handle);
      c.refreshAo();
    };
    // Plan §3.12: a lost context (a driver reset, a GPU switch) comes back by itself if the loss is prevented.
    const onContextLost = (e: Event) => {
      e.preventDefault();
      c.contextLost = true;
    };
    const onContextRestored = () => {
      c.contextLost = false;
      // Pixels in render targets did not survive: the studio light and the contact shadow are drawn again.
      resetEnvironment(renderer);
      scene.environment = environmentFor(renderer);
      c.lightOwed = false;
      c.shadow.invalidate();
      c.ao.dispose();
      picker.dispose();
      invalidateAo(c);
      c.dirty = true;
      c.boundsDirty = true;
    };
    dom.addEventListener("webglcontextlost", onContextLost);
    dom.addEventListener("webglcontextrestored", onContextRestored);
    dom.addEventListener("pointerdown", onDown);
    dom.addEventListener("pointerup", onUp);
    dom.addEventListener("pointermove", onMove);
    dom.addEventListener("pointerleave", onLeave);
    dom.addEventListener("pointercancel", onPointerCancel);
    dom.addEventListener("dblclick", onDoubleClick);
    el.addEventListener("focusin", onFocusIn);
    mountViewport(handle);
    // The phone chat growing over the canvas lifts the corner triad (triadCorner): measure it again on the next frame.
    const offCover = subscribePhoneChatCover(() => {
      c.triadMeasured = -Infinity;
      c.dirty = true;
    });
    setViewDebug(handle, {
      redraw: () => drawFrame(c, propsRef.current.insets),
      state: () => ({
        aoOn: c.aoOn, aoLevel: c.aoLevel, pixelRatio: renderer.getPixelRatio(), degraded: guard.degraded,
        cubeHover: c.cube?.hoveredRegion ?? null, pivot: c.nav.pivot ? c.nav.pivot.toArray() : null, contextLost: c.contextLost,
        meshGeometries: new Set([...c.objects.values()].map((o) => o.mesh.geometry)).size, bodies: c.objects.size,
        section: c.section.view ? { planes: c.section.view.planes.map((p) => ({ normal: [...p.normal], constant: p.constant })), caps: c.section.capCount, ghosts: c.section.ghostCount, stencil: renderer.getContext().getContextAttributes()?.stencil ?? false } : null,
      }),
      surface: (x, y) => c.nav.surfaceAt?.(new THREE.Vector2((x / el.clientWidth) * 2 - 1, -(y / el.clientHeight) * 2 + 1))?.toArray() ?? null,
      pick: (x, y, hover) => {
        const r = dom.getBoundingClientRect();
        const t0 = performance.now();
        const hit = pick({ clientX: r.left + x, clientY: r.top + y }, hover);
        return { ref: hit?.ref ?? null, depth: hit?.depth ?? null, ms: performance.now() - t0 };
      },
    });
    propsRef.current.onReady?.(c.overlay);

    return () => {
      unmountViewport(handle);
      offCover();
      setViewDebug(handle, null);
      offKeys();
      lost = true;
      cancelLight?.();
      offAo();
      offInertia();
      c.ao.destroy();
      picker.dispose();
      pivotDot.dispose();
      c.nav.surfaceAt = null;
      c.nav.centreOf = null;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(hoverRaf);
      cancelLongPress();
      ro.disconnect();
      dprQuery?.removeEventListener("change", onDpr);
      c.nav.dispose();
      dom.removeEventListener("pointerdown", onDown);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerleave", onLeave);
      dom.removeEventListener("pointercancel", onPointerCancel);
      dom.removeEventListener("dblclick", onDoubleClick);
      el.removeEventListener("focusin", onFocusIn);
      dom.removeEventListener("webglcontextlost", onContextLost);
      dom.removeEventListener("webglcontextrestored", onContextRestored);
      // GPU resources go with the view; the main renderer and its context stay for the next one.
      disposeBodies(c, c.objects.values());
      c.objects.clear();
      disposeBodies(c, c.pickObjects.values());
      c.pickObjects.clear();
      c.section.dispose();
      c.sectionGizmo.dispose();
      bothSides.dispose();
      c.materials.clear();
      c.rehearsed?.();
      for (const m of edgeCaches(c)) m.clear();
      c.highlightMats.clear();
      c.highlightMatsClip.clear();
      for (const cam of [persp, ortho]) freeTransmissionTarget(c, cam);
      c.grid.geometry.dispose();
      c.grid.material.dispose();
      c.shadow.dispose();
      c.stage.dispose();
      c.stageBackground?.dispose();
      c.planes.dispose();
      c.background?.dispose();
      c.triad.dispose();
      c.cube?.dispose();
      for (const l of c.sketchLayers) if (!l.disposed) l.dispose();
      labels.domElement.remove();
      boxEl.remove();
      lease.release();
      ctx.current = null;
    };
  }, [handle]);

  // A window can cross PHONE_QUERY while open (Split View, Slide Over, a resized desktop window): the GL cube
  // comes and goes with the block, in the same renderer.
  useEffect(() => {
    const c = ctx.current;
    if (!c || c.plain === !!props.plain) return;
    c.plain = !!props.plain;
    nameView(c.renderer.domElement, c.plain);
    c.dirty = true;
  }, [props.plain]);
  useEffect(() => {
    const c = ctx.current;
    if (!c || c.blank === !!props.blank) return;
    c.blank = !!props.blank;
    c.renderer.domElement.style.opacity = c.blank ? "0" : "";
    c.dirty = true;
  }, [props.blank]);
  useEffect(() => {
    const c = ctx.current;
    if (!c || c.phone === phoneView) return;
    c.phone = phoneView;
    if (phoneView) {
      c.cube?.dispose();
      c.cube = null;
      c.cubeDragging = false;
    } else if (!c.cube && propsRef.current.showViewControls) {
      c.cube = new OrientationGyro();
      c.cube.setPalette(c.palette);
      // No camera move needed: ViewControls paints the new block's dial, readout and words from the last camera.
    }
    bridge.current.setShowRoll(rollOffered(c, propsRef.current.showViewControls) && isPoleView(c.nav.phi));
    c.triadMeasured = -Infinity;
    c.dirty = true;
  }, [phoneView]);

  // Section view: the planes move in place (dragging the offset rebuilds nothing); materials, caps and ghosts are
  // made again only when what they depend on changes (the scope, the cap, the ghost, the number of planes).
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    const before = sectionShape(c.section.view);
    const was = c.section.active;
    c.sectionInteractive = !!props.onSectionSlide;
    c.section.setView(props.section ?? null);
    if (!c.section.active) c.sectionGizmo.setState(false, false, null);
    if (before !== sectionShape(c.section.view)) {
      styleBodies(c, propsRef.current);
      sweepMaterials(c);
    }
    if (was !== c.section.active) c.refreshAo();
    // The shadow follows a section that cuts everything (one material draws every caster), wherever the plane moves.
    c.shadow.setClip(c.section.active && !c.section.view?.bodies ? c.section.kept : null);
    c.shadow.invalidate();
    c.dirty = true;
  }, [props.section, props.onSectionSlide]);

  // Bodies: GPU objects are kept for bodies whose geometry is the same
  // arrays as before (a moved assembly instance, an unchanged part during a
  // rebuild) and made for the rest.
  useEffect(() => {
    const c = ctx.current!;
    // Transmissive bodies cannot see each other: with two or more, all fall back.
    const transmission = c.transmissionTier && props.bodies.filter(wantsTransmission).length <= 1;
    const next = new Map<string, BodyObjects>();
    const plan = planBodies(c.objects, props.bodies);
    const keep = new Set(plan.keep);
    for (const b of props.bodies) {
      const look = bodyLook(b, { transmission });
      const old = c.objects.get(b.id);
      if (old && keep.has(b)) {
        c.objects.delete(b.id);
        old.body = b;
        old.look = look;
        placeBody(old.group, b);
        // A moved instance must hit-test where it now is, even before the next render.
        old.group.updateMatrixWorld(true);
        old.highlights.retarget({ body: b, mesh: old.mesh, group: old.group, look, edges: old.edges, vertices: () => verticesOf(old) });
        next.set(b.id, old);
        continue;
      }
      next.set(b.id, makeBody(c, b, look));
    }
    // What is left are bodies that went away or whose geometry changed.
    disposeBodies(c, c.objects.values());
    c.objects = next;
    styleBodies(c, propsRef.current);
    // A drag preview may already be in `placements`; the effect below applies it to these new groups.
    // Without a clear part, the transmission targets are only memory.
    if (!c.transmissive) for (const cam of [c.persp, c.ortho]) freeTransmissionTarget(c, cam);
    sweepMaterials(c);
    // Geometry or placement changed: the contact shadow and the occlusion are drawn again.
    // A rebuild that brought every body back unchanged keeps them (styleBodies still catches new casters).
    if (plan.sceneChanged) {
      c.triangles = props.bodies.reduce((n, b) => n + (b.ghost ? 0 : b.indices.length / 3), 0);
      if (c.triangles <= GPU_PICK_TRIANGLES) c.gpuPicker?.dispose();
      if (propsRef.current.loading && props.bodies.length > 32) {
        c.aoShadowDeferred = true;
      } else {
        c.aoShadowDeferred = false;
        c.shadow.invalidate();
        invalidateAo(c);
        c.refreshAo();
      }
    }
    c.bodiesDrawnPending = true;
    c.dirty = true;
    c.boundsDirty = true;
    // Shaders for new materials link in the background instead of stalling the first frame. Without
    // KHR_parallel_shader_compile (software renderers) there is nothing to gain, and three warns.
    // After this commit's other effects, which may still swap and sweep materials: a program
    // deleted while it is being polled makes the driver complain.
    if (!propsRef.current.loading && c.renderer.extensions.has("KHR_parallel_shader_compile")) {
      setTimeout(() => {
        if (ctx.current !== c) return;
        c.renderer.compileAsync(c.scene, c.camera).then(() => {
          if (ctx.current === c) c.dirty = true;
        }, () => undefined);
      });
    }
    // The camera never moves by itself (plan §2.1): the view frames its content
    // as the document opens (see openingFrame), and never on a rebuild or a preview.
    if (props.bodies.some((b) => !b.ghost)) {
      c.openPending = true;
      if (plan.sceneChanged && c.triangles > 0) notifyViewportModelReady();
    }
  }, [props.bodies]);

  // A tab still loading holds the opening frame open; when it is done, what it brought last is framed too.
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    const hold = !!props.loading;
    if (!hold && c.aoShadowDeferred) {
      c.aoShadowDeferred = false;
      c.shadow.invalidate();
      invalidateAo(c);
      c.refreshAo();
      if (c.renderer.extensions.has("KHR_parallel_shader_compile")) {
        setTimeout(() => {
          if (ctx.current !== c) return;
          c.renderer.compileAsync(c.scene, c.camera).then(() => {
            if (ctx.current === c) c.dirty = true;
          }, () => undefined);
        });
      }
      c.dirty = true;
    }
    if (hold === c.openHold) return;
    c.openHold = hold;
    if (!hold) c.openUntil = performance.now() + OPEN_FRAME_SETTLE_MS;
    c.openPending = true;
  }, [props.loading]);

  // The model clicks resolve against while `bodies` shows a feature preview.
  // Invisible, so the preview stays what the user sees.
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    disposeBodies(c, c.pickObjects.values());
    c.pickObjects.clear();
    for (const b of props.pickModel ?? []) c.pickObjects.set(b.id, makeBody(c, b, bodyLook(b, { transmission: false }), true));
    c.dirty = true;
  }, [props.pickModel]);

  // Slide bodies for a drag preview. Rebuilding the mesh per pointer move would redo every edge.
  const placed = useRef(false);
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    const preview = props.placements;
    if (!preview) {
      if (!placed.current) return;
      placed.current = false;
      for (const o of c.objects.values()) applyPlacement(o, o.body.matrix, false);
      invalidateAo(c);
      c.dirty = true;
      c.boundsDirty = true;
      return;
    }
    placed.current = true;
    for (const [id, o] of c.objects) {
      const m = preview[id];
      if (m) applyPlacement(o, m, true);
      else if (o.group.userData.placed) applyPlacement(o, o.body.matrix, false);
    }
    // A part sliding along: the old occlusion would be left behind.
    invalidateAo(c);
    c.shadow.invalidate();
    c.dirty = true;
    c.boundsDirty = true;
  }, [props.placements, props.bodies]);

  // Theme: palette, background, light levels, then every material.
  useEffect(() => {
    const c = ctx.current!;
    if (c.theme === props.theme) return;
    applyTheme(c, props.theme);
    styleBodies(c, propsRef.current);
    // Sketch layers made by createSketchLayer recolour with the theme.
    for (const l of c.sketchLayers) {
      if (l.disposed) c.sketchLayers.delete(l);
      else l.refresh();
    }
  }, [props.theme]);

  // Visibility, display mode, selection, hover, highlights and what may be picked (origin planes follow it).
  useEffect(() => {
    const c = ctx.current!;
    styleBodies(c, propsRef.current);
    sweepMaterials(c);
    c.boundsDirty = true;
    // A tab restores what it hid after its first result: the opening frame follows what is shown.
    if (!c.cameraSet && !c.nav.userMoved) c.openPending = true;
  }, [props.hidden, props.selected, props.hover, props.highlights, props.displayMode, props.showEdges, props.originPlanes, props.pickingPlane, props.pickFilter, props.pickingEnabled, props.featurePlanes]);

  useEffect(() => {
    ctx.current!.nav.preset = props.navPreset;
  }, [props.navPreset]);

  useEffect(() => {
    if (props.projection) handle.setProjection(props.projection);
  }, [props.projection, handle]);

  // Follow mode: snap to the leader's camera whenever it changes.
  const follow = props.followCamera ? props.followCamera.join(",") : "";
  useEffect(() => {
    const c = ctx.current;
    const f = props.followCamera;
    if (!c || !f) return;
    c.cameraSet = true;
    c.nav.target.set(f[0], f[1], f[2]);
    c.nav.radius = f[3];
    c.nav.theta = f[4];
    c.nav.phi = f[5];
    c.nav.roll = 0;
    c.nav.apply();
    c.dirty = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow]);

  useEffect(() => {
    if (props.stageMode && props.stageMode !== stageMode) setStageModeState(props.stageMode);
  }, [props.stageMode, stageMode]);

  // Listen for custom scene updates from SceneDialog, ViewControls, or the AI Assistant (`set_showcase_scene`).
  useEffect(() => {
    const off = subscribeShowcaseBus((state) => {
      setCustomScene(state.customScene);
      setSceneRev(state.revision);
      if (state.requestedMode) {
        setStageModeState(state.requestedMode);
        propsRef.current.onStageMode?.(state.requestedMode);
      }
    });
    const onOpen = () => setSceneOpen(true);
    window.addEventListener("graphicad:open-scene-dialog", onOpen);
    return () => {
      off();
      window.removeEventListener("graphicad:open-scene-dialog", onOpen);
    };
  }, []);

  const readModelSceneContext = (): ModelSceneContext => {
    const c = ctx.current;
    const b = c?.casterBounds();
    const size = b && !b.isEmpty() ? b.getSize(new THREE.Vector3()) : null;
    const partNames = (propsRef.current.bodies ?? []).map((x) => x.name).filter((n): n is string => !!n);
    return {
      title: getActiveDocTitle()?.getName() || undefined,
      partNames,
      sizeMm: size ? [size.x, size.y, size.z] : null,
    };
  };

  const handleAutoScene = async () => {
    if (autoSceneBusy) return;
    setAutoSceneBusy(true);
    try {
      const { spec, source } = await generateCustomSceneWithAi({ modelContext: readModelSceneContext() });
      applyCustomShowcaseScene(spec);
      toast({
        title: `Scene: ${spec.name}`,
        description: spec.description || (source === "ai" ? "AI created a showcase environment matched to your model." : "Matched showcase scene to your model."),
      });
    } catch (e) {
      toast({ tone: "danger", title: "Could not create scene", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setAutoSceneBusy(false);
    }
  };

  // Showcase stage ("cad" | "studio" | "desk" | "custom"): swaps lighting/backdrop/floor cleanly with zero impact on CAD mode.
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    applyStage(c, stageMode, customScene);
    styleBodies(c, propsRef.current);
  }, [stageMode, customScene]);

  // The Views menu's display mode and grid. A passed `displayMode` still wins in styleBodies.
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    c.displayMode = displayMode;
    c.grid.visible = gridOn;
    styleBodies(c, propsRef.current);
  }, [displayMode, gridOn]);

  const canNormalTo =
    [...props.selected].some((r) => r.startsWith("face:") || r.startsWith("plane:")) ||
    !!props.featurePlanes?.some((f) => props.selected.has(f.ref));
  return (
    <div className="viewport-frame">
      <div ref={host} className="viewport" />
      {((props.section && props.section.planes.length > 0) || props.sectionPicking) && (
        <SectionBadge
          insets={props.insets}
          section={props.section}
          picking={props.sectionPicking}
          onPickFace={props.onSectionPickFace}
          onFlip={props.onSectionFlip}
          onClear={props.onSectionClear}
        />
      )}
      {props.showViewControls && (
        <ViewControls
          phone={phoneView}
          sink={orient}
          onOrbit={(dx, dy, phase) => {
            const c = ctx.current;
            if (!c) return;
            // Like a drag on the block: frames are drawn for the whole gesture.
            if (phase !== "move") c.cubeDragging = phase === "start";
            else c.nav.orbitBy(dx, dy);
            c.dirty = true;
          }}
          onTurn={(dTheta, dPhi) => {
            const c = ctx.current;
            if (!c) return;
            const n = c.nav;
            c.cameraSet = true;
            n.animateToState(n.target.clone(), n.radius, n.theta + dTheta, THREE.MathUtils.clamp(n.phi + dPhi, 1e-4, Math.PI - 1e-4), 120);
            c.dirty = true;
          }}
          onSnap={() => {
            const c = ctx.current;
            const aim = c && aimOfAxes(nearestOrientation(c.nav.theta, c.nav.phi).axes);
            if (c && aim) lookAlongView(c, props.insets, aim.theta, aim.phi, true);
          }}
          homePinned={!!homePin}
          onPinHome={() => {
            const c = ctx.current;
            if (c) setHomePin(writeHomePin({ theta: c.nav.theta, phi: c.nav.phi }));
          }}
          onResetHome={() => setHomePin(writeHomePin(null))}
          section={!!props.section && props.section.planes.length > 0}
          insets={props.insets}
          projection={projection}
          displayMode={props.displayMode ?? displayMode}
          stageMode={stageMode}
          customScene={customScene}
          autoSceneBusy={autoSceneBusy}
          grid={gridOn}
          originPlanes={props.onOriginPlanes ? ORIGIN_PLANE_REFS.some((r) => !props.hidden.has(r)) : undefined}
          onOriginPlanes={props.onOriginPlanes}
          sketchVisibility={props.sketchVisibility}
          onSketchVisibility={props.onSketchVisibility}
          mateVisibility={props.mateVisibility}
          onMateVisibility={props.onMateVisibility}
          showRoll={showRoll}
          canNormalTo={canNormalTo}
          onView={(v) => handle.view(v)}
          onFit={() => handle.fit()}
          onZoomSelection={() => handle.zoomToSelection()}
          onNormalTo={() => handle.lookAtSelection()}
          onHome={() => {
            const c = ctx.current;
            if (c && homePin) lookAlongView(c, props.insets, homePin.theta, homePin.phi);
            else handle.view("iso");
          }}
          onProjection={(mode) => handle.setProjection(mode)}
          onDisplayMode={setDisplayMode}
          onStageMode={setStageMode}
          onSelectCustomScene={(spec) => applyCustomShowcaseScene(spec)}
          onAutoScene={() => void handleAutoScene()}
          onOpenSceneDialog={() => setSceneOpen(true)}
          onGrid={setGridOn}
          onRoll={(dir) => {
            const c = ctx.current;
            if (!c) return;
            const n = c.nav;
            n.animateToState(n.target.clone(), n.radius, n.theta + dir * (Math.PI / 2), n.phi, 300);
            c.dirty = true;
          }}
        />
      )}
      {props.showViewControls && (
        <SceneDialog open={sceneOpen} onOpenChange={setSceneOpen} modelContext={readModelSceneContext} />
      )}
    </div>
  );
});

/**
 * Turns to look along (theta, phi) and frames what is shown: a click on the
 * orientation block, Enter on it, a pinned Home. With `shortest` (the block)
 * it turns the short way from where the camera is, so an edge next to the
 * face in view tilts the part toward it instead of spinning it.
 */
function lookAlongView(c: Ctx, given: ViewportProps["insets"], theta: number, phi: number, shortest = false) {
  const insets = framingInsets(c, given);
  c.cameraSet = true;
  let roll = 0;
  if (shortest) ({ theta, phi, roll } = shortestTurn(c.nav.theta, c.nav.phi, c.nav.roll, theta, phi));
  const s = boundsOfVisible(c) ?? new THREE.Sphere(c.nav.target.clone(), 60);
  // Clear of the block and the Views chip, as the toolbar's views frame: a
  // corner or edge view framed under them left the part behind the block.
  c.nav.animateToAngles(theta, phi, framed(c, s, theta, phi, clearOfChrome(c, insets ?? undefined), roll), 300, roll);
  c.dirty = true;
}

/** The view pinned as Home, kept in this browser for the page a studio is open on (the document, its branch and tab). */
type HomePin = { theta: number; phi: number };
const homePinKey = () => `graphicad.homeView.${typeof location === "undefined" ? "" : location.hash.replace(/\?.*$/, "")}`;
function readHomePin(): HomePin | null {
  try {
    const v = JSON.parse(localStorage.getItem(homePinKey()) ?? "null") as HomePin | null;
    return v && Number.isFinite(v.theta) && Number.isFinite(v.phi) ? v : null;
  } catch {
    return null;
  }
}
function writeHomePin(pin: HomePin | null): HomePin | null {
  try {
    if (pin) localStorage.setItem(homePinKey(), JSON.stringify(pin));
    else localStorage.removeItem(homePinKey());
  } catch {
    // Private windows: the pin lasts for this visit.
  }
  return pin;
}

/** One frame: the contact shadow if stale, the scene, then the corner triad and view cube over it, then DOM labels. */
/** One frame; without `furniture`, no triad, view cube or labels (Render PNG). */
/** Bakes the studio light a blank view put off. */
function lightScene(c: Ctx) {
  if (!c.lightOwed || c.contextLost) return;
  c.lightOwed = false;
  c.scene.environment = environmentFor(c.renderer);
}

/**
 * Has the graphics side draw once what a first design needs, while there is none and nothing is seen: a triangle with a
 * design's materials, its shadow and its shading. All of it in the first frame that shows the design kept that frame
 * from the screen for seconds on a slow phone. A piece at a time, each finished before the next, so that what the page
 * shows meanwhile keeps moving; none after `over` says there is something real to draw.
 */
async function rehearse(c: Ctx, over: () => boolean): Promise<void> {
  if (over()) return;
  const r = c.renderer;
  // Its own materials, kept as long as the view: a shader nothing uses any more is dropped, and would be made again.
  const materials = new MaterialCache(() => c.palette), lines = new EdgeMaterials();
  c.rehearsed = () => {
    materials.clear();
    lines.clear();
  };
  const look = bodyLook({} as ViewBody, { transmission: false });
  const at = c.nav.target, size = c.nav.radius / 50;
  const face = new THREE.BufferGeometry().setFromPoints([at, at.clone().setX(at.x + size), at.clone().setY(at.y + size)]);
  face.computeVertexNormals();
  const edges = edgeObject(brepEdgeGeometry([{ ref: "", points: new Float32Array([...at.toArray(), at.x + size, at.y, at.z]) }]).geometry, lines.get(edgeLook(c, look, "brep", "shaded-edges")));
  const mesh = new THREE.Mesh(face, materials.face(look, "shaded", null));
  mesh.layers.enable(SHADOW_CASTER_LAYER);
  const body = new THREE.Group().add(mesh, edges);
  const box = new THREE.Box3().setFromObject(mesh);
  // Never in the scene between two pieces: the view may be shown there.
  const withBody = <T,>(f: () => T): T => {
    c.scene.add(body);
    try {
      return f();
    } finally {
      body.removeFromParent();
    }
  };
  const render = () => r.render(c.scene, c.camera);
  try {
    await withBody(() => r.compileAsync(c.scene, c.camera));
    for (const piece of [
      render,
      () => withBody(render),
      () =>
        withBody(() => {
          c.shadow.invalidate();
          c.shadow.update(r, c.scene, () => box, c.camera.position, true);
          render();
          c.shadow.plane.visible = false;
          c.shadow.invalidate();
        }),
      () => c.aoOn && withBody(() => c.ao.render(r, c.camera, box, 0)),
    ]) {
      if (over()) return;
      piece();
      await gpuDone(r.getContext() as WebGL2RenderingContext);
    }
  } finally {
    face.dispose();
    edges.geometry.dispose();
    invalidateAo(c);
  }
}

/** Runs `f` once the browser has nothing better to do, a while after now; returns the cancel. */
function whenIdle(f: () => void): () => void {
  if (!window.requestIdleCallback) {
    const t = setTimeout(f, 1500);
    return () => clearTimeout(t);
  }
  const t = requestIdleCallback(f, { timeout: 4000 });
  return () => cancelIdleCallback(t);
}

function drawFrame(c: Ctx, insets: Insets | undefined, furniture = true) {
  lightScene(c);
  if (c.boundsDirty) {
    c.boundsDirty = false;
    c.nav.setClipSphere(contentSphere(c));
  }
  const r = c.renderer;
  r.toneMappingExposure = c.palette.params.exposure;
  placeGrid(c.grid, c.camera, c.nav.target, c.nav.radius);
  c.stage.place(c.casterBounds());
  c.shadow.update(r, c.scene, c.casterBounds, c.camera.position, c.shadowOn);
  // Dashes keep their size on screen.
  c.highlightEdgeMats.setDashScale(c.overlay.worldPerPixel());
  c.highlightEdgeMatsClip.setDashScale(c.overlay.worldPerPixel());
  c.sectionGizmo.setFurnitureVisible(furniture);
  if (c.section.active) {
    const wpp = c.overlay.worldPerPixel();
    c.section.place(wpp);
    c.sectionGizmo.place(c.section.view, visibleBox(c), wpp, furniture && c.sectionInteractive);
  } else {
    c.sectionGizmo.place(null, null, 1, false);
  }
  // The sketch-plane grid replaces the world grid while a sketch shows one (plan §3.11).
  // The simple view's empty screen has words in the middle: no floor behind them.
  // Showcase stages ("studio" / "desk") replace the CAD floor grid with the studio floor / oak tabletop.
  const gridAside = c.grid.visible && (c.stageMode !== "cad" || sketchGridShown(c.scene) || (c.plain && visibleBox(c).isEmpty()));
  if (gridAside) c.grid.visible = false;
  else if (c.grid.visible) setGridAxes(c.grid, !c.plain && !sketchEditedIn(c.scene));
  const aside = furniture && c.moving ? edgesAside(c) : null;
  c.edgesOwed = !!aside;
  r.render(c.scene, c.camera);
  if (!furniture) c.sectionGizmo.setFurnitureVisible(true);
  if (aside) for (const e of aside) e.visible = true;
  if (gridAside) c.grid.visible = true;
  if (c.transmissive) {
    const rt = transmissionTargetOf(r, c.transmissive);
    if (rt) c.transmissionTargets.set(c.camera.id, rt);
  }
  // Ambient occlusion over the model, under the triad, the cube and the labels.
  if (c.aoOn && c.aoLevel >= 0) {
    const intensity = AO_FADE[c.aoLevel] * c.palette.params.aoIntensity;
    // Outlines of curved faces in the edge colour, where the model draws edges (plan §3.5, stretch).
    const tone = c.palette.tone("--edge");
    c.ao.silhouette = c.mode === "shaded-edges" ? { color: tone.color, opacity: tone.alpha * SILHOUETTE_OPACITY } : null;
    if (c.ao.fresh) c.ao.overlay(r, intensity, AO_FADE[c.aoLevel]);
    else {
      const bounds = c.casterBounds();
      if (bounds) c.ao.render(r, c.camera, bounds, intensity, AO_FADE[c.aoLevel]);
    }
  }
  if (!furniture) return;
  const w = c.el.clientWidth, h = c.el.clientHeight;
  // Floating UI moves rarely; reading the DOM on every frame of an orbit would cost layout work.
  const now = performance.now();
  if (now - c.triadMeasured > TRIAD_REMEASURE_MS) {
    c.triadMeasured = now;
    c.triadAt = triadCorner(c.el, c.phone);
  }
  if (!c.plain) c.triad.render(r, c.camera, c.nav.target, c.triadAt, w, h);
  c.cube?.render(r, c.camera, c.nav.target, insets, w, h);
  c.labels.render(c.scene, c.camera);
}

/** Above this many edge segments on show, a moving camera draws the faces alone. */
const EDGE_MOTION_SEGMENTS = 40_000;
/** How long after the last camera input the edges come back. */
const EDGE_REST_MS = 140;

/**
 * Hides the model edges for one frame of a moving camera when there are very many, and returns the ones it hid.
 * Each segment is a screen-space quad and each body's edges a draw call of their own: on a 1,600-part assembly
 * they are two thirds of the triangles and half the draw calls of a frame, and an orbit ran at 20 frames a second
 * for lines nobody reads while the model turns. They are drawn again as soon as the camera rests. Only where the
 * faces carry the picture: in wireframe and hidden line the edges are the model.
 */
function edgesAside(c: Ctx): EdgeObject[] | null {
  if (c.mode !== "shaded-edges") return null;
  let segments = 0;
  const shown: EdgeObject[] = [];
  for (const o of c.objects.values()) {
    if (!o.group.visible) continue;
    for (const e of [o.edges, o.threadEdges]) {
      if (!e?.visible) continue;
      shown.push(e);
      segments += e.geometry.attributes.instanceStart?.count ?? 0;
    }
  }
  if (segments < EDGE_MOTION_SEGMENTS) return null;
  for (const e of shown) e.visible = false;
  return shown;
}

/**
 * The opening frame (plan §2.1: the camera never moves by itself, except to
 * frame a document as it opens). While the document is still opening (the
 * camera untouched by the user and by any command, and within
 * OPEN_FRAME_MS of mount), it frames the visible bodies in the canvas as it
 * is now, from Iso the first time. It frames again only when the canvas
 * changed size, or when content outgrew what it framed: a tab whose first
 * result was stale, or arrived in parts, never leaves the rest off-screen,
 * and hiding something never moves the camera. The whole canvas is used:
 * dialog insets are for explicit commands only.
 */
function openingFrame(c: Ctx, now: number) {
  if (c.cameraSet || c.nav.userMoved) return;
  if (!c.openHold && now >= Math.max(c.mountedAt + OPEN_FRAME_MS, c.openUntil)) return;
  const box = visibleBox(c);
  const w = c.el.clientWidth, h = c.el.clientHeight;
  if (box.isEmpty() || w < 1 || h < 1) return;
  const was = c.openFramed;
  if (was && Math.abs(was.w - w) < 2 && Math.abs(was.h - h) < 2) {
    const room = was.box.clone().expandByScalar(1e-3 * was.box.getSize(new THREE.Vector3()).length());
    if (room.containsBox(box)) return;
  }
  const [theta, phi] = was ? [c.nav.theta, c.nav.phi] : VIEWS.iso;
  c.openFramed = { box, w, h };
  c.nav.animateToAngles(theta, phi, framed(c, box.getBoundingSphere(new THREE.Sphere()), theta, phi), 0);
  c.dirty = true;
}

/** How often, at most, a drawing view looks for floating UI over the triad's corner. */
const TRIAD_REMEASURE_MS = 250;

/**
 * "auto" (D-6): orthographic when the camera is squared onto a face and not
 * being dragged, perspective otherwise. The other two modes are fixed.
 */
function syncProjection(c: Ctx) {
  const ortho = c.projection === "orthographic"
    || (c.projection === "auto" && !c.nav.isDragging && !c.cubeDragging && isFaceView(c.nav.theta, c.nav.phi));
  const cam = ortho ? c.ortho : c.persp;
  if (cam === c.camera) return;
  // Key, fill and rim ride with whichever camera draws.
  cam.add(c.key, c.key.target, c.fill, c.fill.target, c.rim, c.rim.target);
  freeTransmissionTarget(c, c.camera);
  c.camera = cam;
  c.nav.setCamera(cam);
  c.dirty = true;
}

/** The camera, the geometry or the size changed: AO is computed again once the view is still. */
function invalidateAo(c: Ctx) {
  c.aoLevel = -1;
  c.ao.invalidate();
  c.aoChangedAt = performance.now();
}

/** Frees the transmission target three made for `camera` in this view; three makes a new one if it is needed again. */
function freeTransmissionTarget(c: Ctx, camera: THREE.Camera) {
  c.transmissionTargets.get(camera.id)?.dispose();
  c.transmissionTargets.delete(camera.id);
}

/**
 * Where the corner triad goes: the canvas's bottom-left corner, unless
 * floating UI over the canvas covers that corner (Round 1: it jumped 350 px
 * whenever a dialog opened, because it followed the dialog's insets). A
 * short blocker, such as the floating sketch status (`.sketch-status`,
 * plan §4.3), pushes it up; a tall one, such as a long feature dialog,
 * pushes it right. Overlays that span the whole canvas are not blockers.
 */
function triadCorner(el: HTMLElement, phone = false): { left: number; bottom: number } {
  const corner = { left: TRIAD_MARGIN_PX, bottom: TRIAD_MARGIN_PX };
  // The canvas host sits in .viewport-frame with the view controls; floating UI is the frame's sibling.
  const frame = el.parentElement?.classList.contains("viewport-frame") ? el.parentElement : el;
  const parent = frame.parentElement;
  if (!parent) return corner;
  const v = el.getBoundingClientRect();
  // The phone chat's status line or half sheet over the corner: the triad stands on it, like on a short blocker.
  const lift = coverLift(v, phoneChatCover(), corner.left, corner.left + TRIAD_PX);
  if (lift) corner.bottom = lift + TRIAD_MARGIN_PX;
  const rects: DOMRect[] = [];
  for (const e of parent.querySelectorAll(":scope > *, .sketch-status:not(.sk-hosted)")) {
    if (e === frame || frame.contains(e)) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || (r.width > 0.8 * v.width && r.height > 0.8 * v.height)) continue;
    rects.push(r);
  }
  // A blocker moved out of the way can uncover another; a few rounds settle it.
  for (let round = 0; round < 4; round++) {
    const l = v.left + corner.left, b = v.bottom - corner.bottom;
    const hit = rects.find((r) => r.left < l + TRIAD_PX && r.right > l && r.top < b && r.bottom > b - TRIAD_PX);
    if (!hit) break;
    // A phone's dialog spans the width: beside it is off the canvas, so the triad stands on it however tall.
    if (hit.height < v.height / 2 || (phone && hit.width > 0.8 * v.width)) corner.bottom = Math.max(corner.bottom, v.bottom - hit.top + TRIAD_MARGIN_PX);
    else corner.left = Math.max(corner.left, hit.right - v.left + TRIAD_MARGIN_PX);
  }
  // A phone's dialog or full chat can leave no room above it: lifted, the triad would sit under the tree pill
  // (8 px + 44 px + 8 px), half hidden. It waits in its corner behind them instead.
  if (phone && v.height - corner.bottom - TRIAD_PX < 60) return { left: TRIAD_MARGIN_PX, bottom: TRIAD_MARGIN_PX };
  return corner;
}

/** Palette-driven state: background, environment and light levels, grid, shadow, triad, planes; drops theme-coloured materials. */
function applyTheme(c: Ctx, theme: ThemeName) {
  c.theme = theme;
  c.palette = viewportPalette(theme);
  const p = c.palette;
  c.background?.dispose();
  c.background = backgroundTexture(p);
  c.scene.background = c.background;
  c.scene.environmentIntensity = p.params.envIntensity;
  c.key.intensity = p.params.keyIntensity;
  c.fill.intensity = p.params.fillIntensity;
  c.rim.intensity = p.params.rimIntensity;
  c.renderer.setClearColor(p.tone("--viewport-bottom").color);
  paintGrid(c.grid, p);
  c.shadow.setOpacity(p.params.contactShadowOpacity);
  c.triad.setPalette(p);
  c.planes.setPalette(p);
  c.cube?.setPalette(p);
  c.sectionGizmo.setPalette(p);
  // Role, highlight and edge colours are theme tokens; styleBodies makes new ones.
  c.materials.clear();
  for (const m of edgeCaches(c)) m.clear();
  c.highlightMats.clear();
  c.highlightMatsClip.clear();
  if (c.stageMode !== "cad") applyStage(c, c.stageMode, c.customScene);
  c.dirty = true;
}

/** Apply showcase presentation stage ("cad" | "studio" | "desk" | "custom") without disturbing CAD theme tokens. */
function applyStage(c: Ctx, mode: StageMode, custom: CustomSceneSpec | null = c.customScene) {
  c.stageMode = mode;
  c.customScene = custom;
  c.stage.setMode(mode, custom);
  c.stageBackground?.dispose();
  c.stageBackground = null;
  const p = c.palette;
  if (mode === "cad") {
    c.scene.background = c.background;
    c.scene.environmentIntensity = p.params.envIntensity;
    c.key.intensity = p.params.keyIntensity;
    c.key.color.setHex(0xffffff);
    c.fill.intensity = p.params.fillIntensity;
    c.fill.color.setHex(0xffffff);
    c.rim.intensity = p.params.rimIntensity;
    c.rim.color.setHex(0xffffff);
    c.shadow.setOpacity(p.params.contactShadowOpacity);
  } else {
    const spec = specForStage(mode, custom);
    const lp = lightingParamsFor(spec);
    c.stageBackground = showcaseBackgroundTexture(mode, custom);
    c.scene.background = c.stageBackground;
    c.scene.environmentIntensity = lp.envIntensity;
    c.key.intensity = lp.keyIntensity;
    c.key.color.setHex(lp.keyColor);
    c.fill.intensity = lp.fillIntensity;
    c.fill.color.setHex(lp.fillColor);
    c.rim.intensity = lp.rimIntensity;
    c.rim.color.setHex(lp.rimColor);
    c.shadow.setOpacity(lp.shadowOpacity);
    c.stage.place(c.casterBounds());
  }
  c.shadow.invalidate();
  invalidateAo(c);
  c.dirty = true;
}

/** Every cache of line materials the view owns: the model's and the highlights', whole and cut by the section. */
const edgeCaches = (c: Ctx) => [c.edgeMats, c.highlightEdgeMats, c.edgeMatsClip, c.highlightEdgeMatsClip];

/** A body a section fills where it is cut: a solid (a sheet or a surface has no inside to fill). */
const capped = (o: BodyObjects) => o.body.kind !== "sheet" && o.body.kind !== "surface" && !o.look.doubleSide && o.look.opacity > 0;

/** Cosmetic threads read as annotation: the accent, a little heavier than a model edge. */
function threadLook(c: Ctx): EdgeLook {
  return { color: c.palette.tone("--accent-text").color, opacity: 1, width: 1.5, chrome: true };
}

/** Edge look of a body in a display mode (plan §3.5, §3.10). */
function edgeLook(c: Ctx, look: BodyLook, kind: BodyObjects["edgeKind"], mode: DisplayMode): EdgeLook {
  const mesh = kind === "mesh";
  // Where faces are hidden or faint, edges alone carry the shape: full strength, theme contrast.
  const strong = mode === "wireframe" || mode === "hidden-line" || mode === "xray";
  const tone = c.palette.tone(strong ? "--edge-strong" : "--edge");
  const base = strong ? (mesh ? 0.8 : 1) : mesh ? MESH_EDGE_OPACITY : tone.alpha;
  return { color: tone.color, opacity: base * look.edgeAlpha, width: mesh ? MESH_EDGE_WIDTH_PX : EDGE_WIDTH_PX };
}

/** Materials, edges, highlights, shadow casters and origin planes for the current props. */
function styleBodies(c: Ctx, p: ViewportComponentProps) {
  // A prop wins, so a harness can force a mode. Otherwise the Views menu's choice.
  const rawMode: DisplayMode = p.displayMode ?? c.displayMode ?? "shaded-edges";
  // Showcase stages hide harsh black B-rep seam edges automatically (still allowing explicit wireframe/xray).
  const mode: DisplayMode = c.stageMode !== "cad" && rawMode === "shaded-edges" ? "shaded" : rawMode;
  // Before C1, `showEdges={false}` hid only the feature edges of plain meshes.
  const legacyNoEdges = p.displayMode === undefined && p.showEdges === false;
  const styles = resolveHighlights(p.selected, p.hover, p.highlights);
  const variant: FaceVariant = mode === "wireframe" || mode === "hidden-line" ? "depth" : mode === "xray" ? "xray" : "shaded";
  c.transmissive = null;
  const casters: string[] = [];
  const view = c.section.view;
  const sectioned = new Set<string>();
  let order = 0;
  for (const [id, o] of c.objects) {
    // What it answers to: a part drawn for a sub-assembly is hidden, selected and cut as that sub-assembly.
    const key = bodyKey(o.body);
    // Opacity 0 (Appearance → Hidden) is not drawn, so nothing picks it either.
    o.group.visible = !hasBodyRef(p.hidden, key) && o.look.opacity > 0;
    const bodySt = bodyStyle(styles, key) ?? null;
    // A section view (section.ts sectionDraw): the body stops at the planes, and each part of it is drawn once.
    syncFaceTints(c, o);
    const face = c.materials.face(o.look, variant, bodySt, sectionCuts(view, key) ? c.section.keptClip : null);
    const draw = sectionDraw(view, {
      id: key, opacity: variant === "depth" ? 1 : face.opacity, solid: capped(o),
      transient: !!o.body.ghost || o.look.preview || (!!o.body.role && o.body.role !== "normal"),
    });
    const edgeMats = draw.clip ? c.edgeMatsClip : c.edgeMats;
    const highlightEdgeMats = draw.clip ? c.highlightEdgeMatsClip : c.highlightEdgeMats;
    o.mesh.material = face;
    if ((face as THREE.MeshPhysicalMaterial).transmission > 0) c.transmissive = face;

    const showEdges = mode !== "shaded" && (!legacyNoEdges || o.edgeKind === "brep");
    const el = edgeLook(c, o.look, o.edgeKind, mode);
    // A highlighted body is outlined in the highlight's colour, in every display mode (plan §3.6).
    o.edges.visible = showEdges || !!bodySt;
    o.edges.material = bodySt
      ? highlightEdgeMats.get({ color: c.palette.tone(HIGHLIGHT_LOOKS[bodySt].token).color, opacity: 1, width: BODY_EDGE_WIDTH_PX[bodySt], chrome: true })
      : edgeMats.get(el);
    const hidden = showEdges && mode === "wireframe";
    if (hidden && !o.hiddenEdges) {
      o.hiddenEdges = edgeObject(o.edges.geometry, edgeMats.get({ ...el, opacity: el.opacity * HIDDEN_EDGE_OPACITY, hidden: true }));
      o.group.add(o.hiddenEdges);
    }
    if (o.hiddenEdges) {
      o.hiddenEdges.visible = hidden;
      o.hiddenEdges.material = edgeMats.get({ ...el, opacity: el.opacity * HIDDEN_EDGE_OPACITY, hidden: true });
    }
    o.highlights.update(styles, bodySt, draw.clip ? c.highlightMatsClip : c.highlightMats);
    // The thread is the feature, so it stays when model edges are hidden.
    if (o.threadEdges) o.threadEdges.material = edgeMats.get(threadLook(c));

    if (draw.clip) {
      // Where faces only hide (wireframe, hidden line) there is nothing to fill or to ghost.
      const shaded = variant !== "depth";
      const cap = shaded && draw.cap != null && view?.cap
        ? { color: view.cap.color === "body" ? c.materials.baseColor(o.look) : srgb(view.cap.color), opacity: draw.cap, hatch: view.cap.hatch }
        : null;
      const ghost = shaded && draw.ghost != null
        ? c.materials.face({ ...o.look, opacity: draw.ghost, depthWrite: false, transmission: false, preview: false, edgeAlpha: draw.ghost }, "shaded", null, c.section.ghostClip)
        : null;
      c.section.sync({ id, group: o.group, mesh: o.mesh }, order++, cap, ghost);
      if (cap || ghost) sectioned.add(id);
    }

    // Opaque, visible solids ground themselves; faded context and previews do not.
    const caster = o.group.visible && !o.body.ghost && o.look.opacity >= 1;
    if (caster) {
      o.mesh.layers.enable(SHADOW_CASTER_LAYER);
      casters.push(id);
    } else o.mesh.layers.disable(SHADOW_CASTER_LAYER);
  }
  c.section.prune(sectioned);
  const key = casters.join("\n");
  if (key !== c.casters) {
    c.casters = key;
    c.shadow.invalidate();
    invalidateAo(c);
  }
  if (mode !== c.mode) {
    c.mode = mode;
    c.refreshAo();
  }
  c.shadowOn = mode !== "wireframe" && mode !== "hidden-line";
  showOriginPlanes(c, p, styles);
  c.dirty = true;
}

/**
 * Origin planes (plan §3.8) in "auto": while the view has no bodies (and is
 * not in a mode that owns the mouse, such as a sketch), while a plane is
 * hovered, selected or highlighted, and while the consumer picks planes.
 */
function showOriginPlanes(c: Ctx, p: ViewportComponentProps, styles: ReadonlyMap<string, HighlightStyle>) {
  if (c.stageMode !== "cad") {
    c.planes.setFeaturePlanes([]);
    c.planes.update(new Set(), styles, originPlaneSize(null));
    return;
  }
  const mode = p.originPlanes ?? "auto";
  const filter = effectiveFilter(p);
  const picking = mode !== "never" && (p.pickingPlane ?? (filter !== "none" && filter.has("plane")));
  const empty = ![...c.objects.values()].some((o) => o.group.visible && !o.body.ghost);
  const highlighted = new Set<string>();
  for (const d of ORIGIN_PLANES) if (styles.has(d.ref)) highlighted.add(d.ref);
  const shown = visibleOriginPlanes({
    mode,
    hasVisibleBodies: !empty,
    highlighted,
    pickingPlane: picking,
    pickingEnabled: p.pickingEnabled !== false,
    hidden: p.hidden,
  });
  // Plane features show whenever planes may (not in a sketch), unless hidden; a hidden one comes back while a plane is picked.
  const all = new Set<string>(shown);
  c.planes.setFeaturePlanes(p.featurePlanes ?? []);
  if (mode !== "never") for (const f of p.featurePlanes ?? []) if (!p.hidden.has(f.ref) || picking) all.add(f.ref);
  const s = boundsOfVisible(c);
  c.planes.update(all, styles, originPlaneSize(s?.radius ?? null));
  occludePlaneLabels(c);
}

/** Plane labels behind a part are hidden, not drawn through it (F16). */
function occludePlaneLabels(c: Ctx) {
  if (!c.overlay) return;
  if (!c.planes.group.visible) {
    c.planes.occludeLabels(() => false);
    return;
  }
  c.planes.group.updateMatrixWorld(true);
  // No parts: nothing can cover a label (and one hidden before shows again).
  if (!c.objects.size) return c.planes.occludeLabels(() => false);
  c.planes.occludeLabels((w) => !!c.overlay.project(w, { occlusion: true }).occluded, { camera: c.camera, width: c.overlay.dom.clientWidth, height: c.overlay.dom.clientHeight });
}

/** World bounds of the bodies that cast the contact shadow. */
function casterBounds(c: Ctx): THREE.Box3 | null {
  const box = new THREE.Box3();
  for (const o of c.objects.values()) if (o.group.visible && o.mesh.layers.isEnabled(SHADOW_CASTER_LAYER)) box.expandByObject(o.mesh);
  return box.isEmpty() ? null : box;
}

/** Disposes the view's materials that nothing draws with any more (old tints, unused highlight lines). */
function sweepMaterials(c: Ctx) {
  const used = new Set<THREE.Material>();
  for (const map of [c.objects, c.pickObjects]) {
    for (const o of map.values()) {
      used.add(o.mesh.material as THREE.Material);
      used.add(o.edges.material);
      if (o.hiddenEdges) used.add(o.hiddenEdges.material);
      if (o.threadEdges) used.add(o.threadEdges.material);
      o.highlights.materials(used);
    }
  }
  c.planes.materials(used);
  c.section.materials(used);
  c.materials.sweep(used);
  for (const m of edgeCaches(c)) m.sweep(used);
}

/**
 * The GPU objects of one body. `hidden` makes the invisible copy that clicks
 * resolve against while a feature dialog previews (`pickModel`): it has no
 * cosmetic threads and is never drawn.
 */
function makeBody(c: Ctx, b: ViewBody, look: BodyLook, hidden = false): BodyObjects {
  // Edges: exact edges from the kernel, else crease edges of the mesh.
  // `thread:` curves are the cosmetic thread. They are not edges of the solid,
  // so a click must not report them as one.
  const modelEdges = (b.edges ?? []).filter((e) => !e.ref.startsWith("thread:"));
  const cosmetic = hidden ? [] : (b.edges ?? []).filter((e) => e.ref.startsWith("thread:"));
  const shared = !hidden && b.geometryKey ? sharedGeometryFor(c, b, modelEdges) : null;
  let geo: THREE.BufferGeometry, edgeGeo: EdgeObject["geometry"], edgeRefOfSegment: string[], edgeKind: BodyObjects["edgeKind"];
  if (shared) {
    shared.users++;
    ({ geo, edges: edgeGeo, edgeKind } = shared);
    // Same segments, but each instance names its own edges.
    edgeRefOfSegment = edgeKind === "brep" ? brepSegmentRefs(modelEdges) : [];
  } else {
    ({ geo, edgeGeo, edgeRefOfSegment, edgeKind } = buildGeometry(b, modelEdges));
  }
  const mesh = new THREE.Mesh(geo, c.materials.face(look, "shaded", null));
  const edges = edgeObject(edgeGeo, c.edgeMats.get(edgeLook(c, look, edgeKind, "shaded-edges")));
  const group = new THREE.Group();
  group.add(mesh, edges);
  let threadEdges: EdgeObject | null = null;
  if (cosmetic.length) {
    threadEdges = edgeObject(brepEdgeGeometry(cosmetic).geometry, c.edgeMats.get(threadLook(c)), 4);
    group.add(threadEdges);
  }
  placeBody(group, b);
  if (hidden) group.visible = false;
  c.model.add(group);
  // A click or probe can land in this same frame, before the next render updates matrices.
  group.updateMatrixWorld(true);
  const faceStarts = (b.faces ?? []).map((f) => f.start);
  const o: BodyObjects = {
    group, mesh, edges, threadEdges, hiddenEdges: null, edgeKind, edgeRefOfSegment, faceStarts, vertices: null, body: b, look, shared, tinted: { from: undefined, key: "" },
    highlights: null as unknown as BodyHighlights,
  };
  o.highlights = new BodyHighlights({ body: b, mesh, group, look, edges, vertices: () => verticesOf(o) });
  return o;
}

/** A body's B-rep vertices; a body without kernel edges (a mesh) has none. */
function verticesOf(o: BodyObjects): BodyVertex[] {
  if (!o.vertices) o.vertices = o.edgeKind === "brep" ? bodyVertices(o.body.edges) : [];
  return o.vertices;
}

/**
 * Feature colours as vertex colours. A body kept across a rebuild (same
 * geometry) still gets new tints, and a theme or part colour change a new
 * base, so the attribute is rewritten here, in place, and only when the tints
 * (by identity) or the base change: hover and selection restyles cost nothing.
 */
function syncFaceTints(c: Ctx, o: BodyObjects) {
  // Shared geometry belongs to every instance; without normals the mesh was re-indexed (toCreasedNormals).
  if (o.shared || !o.body.normals) return;
  const base = o.look.faceTints ? c.materials.baseColor(o.look) : null;
  const from = base ? o.body.faceTints : undefined;
  const key = base ? base.getHexString() : "";
  if (o.tinted.from === from && o.tinted.key === key) return;
  o.tinted = { from, key };
  const colors = base ? faceTintAttribute(o.body, [base.r, base.g, base.b], !!o.look.faceColors) : faceColorAttribute(o.body);
  // Untinted and no STEP colours: the material no longer reads the attribute, so it may stay.
  if (!colors) return;
  const geo = o.mesh.geometry;
  const attr = geo.getAttribute("color") as THREE.BufferAttribute | undefined;
  if (attr && attr.array.length === colors.length) {
    (attr.array as Float32Array).set(colors);
    attr.needsUpdate = true;
  } else geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

/** A body's own mesh and edge geometry. */
function buildGeometry(b: ViewBody, modelEdges: NonNullable<ViewBody["edges"]>) {
  let geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(b.indices, 1));
  if (b.normals) geo.setAttribute("normal", new THREE.BufferAttribute(b.normals, 3));
  // Faces a STEP file coloured on their own (only drawn by a material whose look asks for them).
  const faceColors = b.normals ? faceColorAttribute(b) : null;
  if (faceColors) geo.setAttribute("color", new THREE.BufferAttribute(faceColors, 3));
  const edgeKind: BodyObjects["edgeKind"] = modelEdges.length ? "brep" : "mesh";
  const { geometry: edgeGeo, refOfSegment: edgeRefOfSegment } = modelEdges.length
    ? brepEdgeGeometry(modelEdges)
    : { geometry: meshEdgeGeometry(geo), refOfSegment: [] as string[] };
  if (!b.normals) geo = toCreasedNormals(geo, THREE.MathUtils.degToRad(30));
  return { geo, edgeGeo, edgeRefOfSegment, edgeKind };
}

/** The shared geometry for `b`'s key and arrays, made when there is none yet (plan §3.12, `geometryKey`). */
function sharedGeometryFor(c: Ctx, b: ViewBody, modelEdges: NonNullable<ViewBody["edges"]>): SharedGeometry {
  const key = b.geometryKey!;
  const s = c.sharedGeometry.get(key);
  const edgePoints = modelEdges.map((e) => e.points);
  if (
    s && s.from.positions === b.positions && s.from.indices === b.indices && s.from.normals === b.normals
    && s.from.edgePoints.length === edgePoints.length && s.from.edgePoints.every((p, i) => p === edgePoints[i])
  ) return s;
  const built = buildGeometry(b, modelEdges);
  const made: SharedGeometry = {
    key, geo: built.geo, edges: built.edgeGeo, edgeKind: built.edgeKind, users: 0,
    from: { positions: b.positions, indices: b.indices, normals: b.normals, edgePoints },
  };
  c.sharedGeometry.set(key, made);
  return made;
}

/** Places a body's group by its matrix (assembly instances), or leaves it in world space. */
function placeBody(group: THREE.Group, b: ViewBody) {
  group.userData.ghost = !!b.ghost;
  // Assembly drag resolves the instance from the hit mesh. The vertex buffer
  // is rebaked on every preview, so identity with `body.positions` does not last.
  group.userData.bodyId = bodyKey(b);
  // A drag preview's placement is re-applied by the placements effect.
  delete group.userData.placed;
  if (b.matrix) {
    group.matrixAutoUpdate = false;
    group.matrix.fromArray(b.matrix);
  } else {
    group.matrixAutoUpdate = true;
    group.matrix.identity();
    group.position.set(0, 0, 0);
    group.quaternion.identity();
    group.scale.set(1, 1, 1);
  }
  group.matrixWorldNeedsUpdate = true;
}

function disposeBodies(c: Ctx, objects: Iterable<BodyObjects>) {
  for (const o of objects) {
    c.gpuPicker?.drop(o.mesh);
    c.model.remove(o.group);
    // Materials belong to the caches; geometry is per body (hidden edges share the edges').
    o.highlights.dispose();
    o.threadEdges?.geometry.dispose();
    const sh = o.shared;
    if (!sh) {
      o.mesh.geometry.dispose();
      o.edges.geometry.dispose();
    } else if (--sh.users <= 0) {
      sh.geo.dispose();
      sh.edges.dispose();
      if (c.sharedGeometry.get(sh.key) === sh) c.sharedGeometry.delete(sh.key);
    }
  }
}

/**
 * Everything drawn that the clip planes must keep: bodies, sketches,
 * overlays; invisible subtrees, cameras and things that follow the camera
 * or lie on bodies (the grid, highlight lines: `userData.noBounds`) do not
 * count. The navigation keeps the ground grid itself (CadNavigation.ground).
 */
function contentSphere(c: Ctx): THREE.Sphere | null {
  c.scene.updateMatrixWorld();
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  const visit = (o: THREE.Object3D) => {
    // Screen-sized things (mate markers) would swell the clip sphere when zoomed out.
    if (!o.visible || o instanceof THREE.Camera || o.userData.noBounds || o.userData.excludeBounds) return;
    const g = (o as THREE.Object3D & { geometry?: THREE.BufferGeometry }).geometry;
    if (g?.isBufferGeometry) {
      if (!g.boundingBox) g.computeBoundingBox();
      if (g.boundingBox && !g.boundingBox.isEmpty()) box.union(part.copy(g.boundingBox).applyMatrix4(o.matrixWorld));
    }
    for (const ch of o.children) visit(ch);
  };
  visit(c.scene);
  return box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere());
}

/** A finished sketch drawn in the view (not hidden, not torn down). */
const sketchShown = (l: SketchLayer) => !l.disposed && !!l.group.parent && l.group.visible;

/** World bounds of the visible solid bodies and sketches (empty when there are none). */
function visibleBox(c: Ctx): THREE.Box3 {
  const box = new THREE.Box3();
  for (const o of c.objects.values()) if (o.group.visible && !o.body.ghost) box.expandByObject(o.mesh);
  // The sketch being edited counts too: Fit shows a circle drawn past the model (F7).
  // So do finished sketches on show: local mode has no solids, only them.
  for (const l of c.sketchLayers) {
    const b = l.editing || sketchShown(l) ? l.worldBounds() : null;
    if (b) box.union(b);
  }
  return box;
}

/** The box the visible model fills on the page (CSS px), from its bounds' corners. */
function modelOnPage(c: Ctx): { left: number; top: number; right: number; bottom: number } | null {
  const box = visibleBox(c);
  if (box.isEmpty()) return null;
  const r = c.el.getBoundingClientRect();
  c.camera.updateMatrixWorld();
  const out = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const v = new THREE.Vector3();
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    v.set(x, y, z).project(c.camera);
    const px = r.left + ((v.x + 1) / 2) * r.width, py = r.top + ((1 - v.y) / 2) * r.height;
    out.left = Math.min(out.left, px);
    out.right = Math.max(out.right, px);
    out.top = Math.min(out.top, py);
    out.bottom = Math.max(out.bottom, py);
  }
  return out;
}

function boundsOfVisible(c: Ctx): THREE.Sphere | undefined {
  const box = visibleBox(c);
  if (box.isEmpty()) return undefined;
  return box.getBoundingSphere(new THREE.Sphere());
}

/** Bounds of the selected bodies, faces and edges that are visible. */
/** The camera as the assistant's context gives it. */
function cameraPoseOf(c: Ctx): import("./types").CameraPose {
  const p = c.camera.position, t = c.nav.target;
  c.camera.updateMatrixWorld();
  // The picture's up, roll included (camera.up stays world Z).
  const u = new THREE.Vector3().setFromMatrixColumn(c.camera.matrixWorld, 1);
  return { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], up: [u.x, u.y, u.z], projection: c.camera instanceof THREE.OrthographicCamera ? "orthographic" : "perspective" };
}

/** A screen box (CSS px of the canvas) round each selected face, edge, vertex or part that is on screen. */
function screenBoxesOfRefs(c: Ctx, refs: ReadonlySet<string>): { ref: string; x0: number; y0: number; x1: number; y1: number }[] {
  const W = c.el.clientWidth, H = c.el.clientHeight;
  c.camera.updateMatrixWorld();
  const boxes = new Map<string, { ref: string; x0: number; y0: number; x1: number; y1: number }>();
  const v = new THREE.Vector3();
  const add = (ref: string, p: THREE.Vector3) => {
    p.project(c.camera);
    if (p.z < -1 || p.z > 1) return;
    const x = ((p.x + 1) / 2) * W, y = ((1 - p.y) / 2) * H;
    const b = boxes.get(ref) ?? { ref, x0: x, y0: y, x1: x, y1: y };
    b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y);
    boxes.set(ref, b);
  };
  for (const o of c.objects.values()) {
    if (!o.group.visible) continue;
    o.mesh.updateWorldMatrix(true, false);
    const mw = o.mesh.matrixWorld;
    const pos = o.body.positions;
    const key = bodyKey(o.body);
    const whole = [...refs].find((r) => r === `body:${key}` || r === key);
    if (whole) for (let i = 0; i + 2 < pos.length; i += 3) add(whole, v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(mw));
    for (const f of o.body.faces ?? []) {
      if (!refs.has(f.ref)) continue;
      for (let i = f.start; i < f.start + f.count; i++) {
        const k = o.body.indices[i] * 3;
        add(f.ref, v.set(pos[k], pos[k + 1], pos[k + 2]).applyMatrix4(mw));
      }
    }
    for (const e of o.body.edges ?? []) {
      if (!refs.has(e.ref)) continue;
      for (let i = 0; i + 2 < e.points.length; i += 3) add(e.ref, v.set(e.points[i], e.points[i + 1], e.points[i + 2]).applyMatrix4(mw));
    }
    for (const x of verticesOf(o)) if (refs.has(x.ref)) add(x.ref, v.set(x.point[0], x.point[1], x.point[2]).applyMatrix4(mw));
  }
  return [...boxes.values()].filter((b) => b.x1 >= 0 && b.y1 >= 0 && b.x0 <= W && b.y0 <= H);
}

function boundsOfRefs(c: Ctx, refs: ReadonlySet<string>): THREE.Sphere | undefined {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const anyVertex = [...refs].some((r) => r.startsWith("vertex:") || r.includes("/vertex:"));
  for (const o of c.objects.values()) {
    if (!o.group.visible) continue;
    if (hasBodyRef(refs, bodyKey(o.body))) {
      box.expandByObject(o.mesh);
      continue;
    }
    o.mesh.updateWorldMatrix(true, false);
    const mw = o.mesh.matrixWorld;
    const pos = o.body.positions;
    for (const f of o.body.faces ?? []) {
      if (!refs.has(f.ref)) continue;
      for (let i = f.start; i < f.start + f.count; i++) {
        const k = o.body.indices[i] * 3;
        box.expandByPoint(v.set(pos[k], pos[k + 1], pos[k + 2]).applyMatrix4(mw));
      }
    }
    for (const e of o.body.edges ?? []) {
      if (!refs.has(e.ref)) continue;
      for (let i = 0; i + 2 < e.points.length; i += 3) box.expandByPoint(v.set(e.points[i], e.points[i + 1], e.points[i + 2]).applyMatrix4(mw));
    }
    if (anyVertex) for (const x of verticesOf(o)) if (refs.has(x.ref)) box.expandByPoint(v.set(x.point[0], x.point[1], x.point[2]).applyMatrix4(mw));
  }
  return box.isEmpty() ? undefined : box.getBoundingSphere(new THREE.Sphere());
}

/**
 * The sphere to give the navigation so that `s` ends up centred in the part
 * of the canvas the insets leave free, seen from angles (theta, phi). The
 * navigation fits a sphere to the canvas height and centres it, so the
 * sphere grows by the free area's share of the height and its centre moves
 * against the free area's offset.
 */
function framed(c: Ctx, s: THREE.Sphere, theta: number, phi: number, insets: Insets = NO_INSETS, roll = 0): THREE.Sphere {
  const W = c.el.clientWidth, H = c.el.clientHeight;
  if (W < 1 || H < 1) return s;
  // Narrower than tall (a phone, a canvas squeezed by docks), the width
  // limits the fit, not the height; it used to crop the part's sides.
  const free = Math.max(1, Math.min(W - insets.left - insets.right, H - insets.top - insets.bottom));
  const r = (s.radius * H) / free;
  // The same distance CadNavigation.animateTo picks for radius r.
  const wpp = worldPerPixelAt(fitDistance(r), H);
  const sp = Math.sin(phi);
  const toCamera = new THREE.Vector3(sp * Math.cos(theta), sp * Math.sin(theta), Math.cos(phi));
  const right0 = new THREE.Vector3(0, 0, 1).cross(toCamera).normalize();
  const up0 = toCamera.clone().cross(right0);
  // The picture's own right and up after CadNavigation's roll.
  const right = right0.clone().multiplyScalar(Math.cos(roll)).addScaledVector(up0, Math.sin(roll));
  const up = up0.clone().multiplyScalar(Math.cos(roll)).addScaledVector(right0, -Math.sin(roll));
  const ox = (insets.left - insets.right) / 2, oy = (insets.top - insets.bottom) / 2;
  return new THREE.Sphere(s.center.clone().addScaledVector(right, -ox * wpp).addScaledVector(up, oy * wpp), r);
}

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The view controls offer the roll arrows: beside the block, or in a phone's View menu. A Viewport without
 * controls skips the state update, so turning past a pole view re-renders nothing there.
 */
function rollOffered(c: Ctx, controls: boolean | undefined): boolean {
  return !!c.cube || (c.phone && !!controls);
}

/** The insets framing keeps clear of: the given ones and, on a phone, the chat drawn over the canvas (ai/phoneChat.ts). */
function framingInsets(c: Ctx, insets: Insets | undefined): Insets | undefined {
  const cover = phoneChatCover();
  return cover ? mergeInsets(insets, coverInsets(c.el.getBoundingClientRect(), cover)) : insets;
}

/**
 * `insets` widened so a fit stays clear of the orientation block and Views
 * chip in the top-right corner: geometry framed under them can't be clicked
 * (a sketch's corner opened the Views menu). The block is either kept to the
 * right or above, whichever leaves the larger square to frame in.
 */
function clearOfChrome(c: Ctx, insets: Insets = NO_INSETS): Insets {
  const frame = c.el.parentElement;
  if (!frame) return insets;
  const box = c.el.getBoundingClientRect();
  const W = box.width, H = box.height;
  let left = Infinity, bottom = -Infinity;
  for (const e of frame.querySelectorAll("[data-island-avoid]")) {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    left = Math.min(left, r.left - box.left);
    bottom = Math.max(bottom, r.bottom - box.top);
  }
  if (!Number.isFinite(left) || W < 1 || H < 1) return insets;
  const gap = 8;
  const side = { ...insets, right: Math.max(insets.right, W - left + gap) };
  const above = { ...insets, top: Math.max(insets.top, bottom + gap) };
  const room = (i: Insets) => Math.min(W - i.left - i.right, H - i.top - i.bottom);
  return room(side) >= room(above) ? side : above;
}

/** Look straight at a selected origin or construction plane, or a selected face. */
function lookAtSelected(c: Ctx, selected: ReadonlySet<string>, handle: ViewportHandle): void {
  for (const r of selected) {
    if (r.startsWith("plane:") || r.startsWith("feature:")) {
      const f = c.planes.frameOf(r);
      if (f) {
        handle.lookAtPlane(f.origin, f.n, f.y);
        return;
      }
    }
  }
  const face = [...selected].find((r) => r.startsWith("face:"));
  if (!face) return;
  const frame = frameOfFace(c, face);
  if (frame) handle.normalTo(frame);
}

/** A selected face, as a point and a normal facing the camera, for Normal to. */
function frameOfFace(c: Ctx, ref: string): { origin: Vec3; normal: Vec3 } | null {
  for (const o of c.objects.values()) {
    const face = o.body.faces?.find((f) => f.ref === ref);
    if (!face) continue;
    const pos = o.body.positions;
    const idx = o.body.indices;
    const n = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const d = new THREE.Vector3();
    let count = 0;
    for (let i = face.start; i + 2 < face.start + face.count; i += 3) {
      const i0 = idx[i] * 3;
      const i1 = idx[i + 1] * 3;
      const i2 = idx[i + 2] * 3;
      a.set(pos[i0], pos[i0 + 1], pos[i0 + 2]);
      b.set(pos[i1], pos[i1 + 1], pos[i1 + 2]);
      d.set(pos[i2], pos[i2 + 1], pos[i2 + 2]);
      mid.add(a).add(b).add(d);
      n.add(b.clone().sub(a).cross(d.clone().sub(a)));
      count++;
    }
    if (!count || n.lengthSq() < 1e-12) return null;
    n.normalize();
    mid.multiplyScalar(1 / (count * 3));
    if (o.body.matrix) {
      const m = new THREE.Matrix4().fromArray(Array.from(o.body.matrix));
      mid.applyMatrix4(m);
      n.transformDirection(m);
    }
    if (n.dot(c.camera.position.clone().sub(mid)) < 0) n.negate();
    return { origin: [mid.x, mid.y, mid.z], normal: [n.x, n.y, n.z] };
  }
  return null;
}

const toVector3 = (v: Vec3 | THREE.Vector3) => (v instanceof THREE.Vector3 ? v.clone() : new THREE.Vector3(v[0], v[1], v[2]));

const defaultUp = (n: Vec3): Vec3 => (Math.abs(n[2]) > 0.999 ? [0, 1, 0] : [0, 0, 1]);
