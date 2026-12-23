/**
 * The sketch being edited (plan 4.7). It owns the session's state: the sketch,
 * its undo steps, the active tool and its clicks, the selection and the value
 * boxes. It builds what the canvas shows as a C2 `SketchScene` (scene.ts) and
 * the annotations overlay (Annotations.ts), and puts its toolbar and status
 * into the Component's row and status bar (C3 hosts).
 *
 * Loaded on demand by Sketcher.tsx: nothing here is needed before the first
 * sketch opens.
 */
import { phrase } from "../../i18n";
import { Focus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import type { CameraState } from "../../doc/types";
import { local } from "../../kernel/local";
import { openHelp } from "../../learn/help";
import { detectPlatform, registry, useCommands } from "../../ui/commands";
import { formatShortcut } from "../../ui/commands/keys";
import { effectiveShortcut } from "../../ui/commands/keymap";
import { useNextStep } from "../../ui/components/Suggestions";
import { confirmDialog } from "../../ui/components/ConfirmDialog";
import { openContextMenuAt } from "../../ui/components/ContextMenu";
import { FloatingPanel } from "../../ui/components/FloatingPanel";
import type { MenuItem } from "../../ui/components/Menu";
import { toast } from "../../ui/components/Toast";
import { NumberInput } from "../../ui/components/NumberInput";
import { Segmented } from "../../ui/components/Segmented";
import { Toggle } from "../../ui/components/Toggle";
import { formatLength, plural } from "../../ui/format";
import { usePhone } from "../../ui/lib/media";
import { useBackCloses } from "../../shell/phone/back";
import { coalescedEvents, isPen, isTouch, PalmGuard, safeReleaseCapture, safeSetCapture } from "../../ui/lib/stylus";
import { getActiveViewport } from "../../viewport/active";
import type { SketchLayerHandle } from "../../viewport/sketch/types";
import { Annotations, type AnnotationHandlers, type AnnotationTarget, type TempDim } from "./Annotations";
import { ConstraintBar, type BarAction } from "./ConstraintBar";
import { conflictCulprit, refusedConflict } from "./conflicts";
import { openChainEnds } from "./tools/modify2";
import { paletteFor, type DimensionKind } from "./palette";
import { constraintOptions, selectionOf, type ConstraintOption } from "./constraints";
import { rankedSuggestions, sketchMenu, type MenuContext, type MenuTarget } from "./contextMenu";
import { completeVariable, describeDimText, withoutHashes } from "./dimExpr";
import { inferDimension, measuredValue, placedAt, withPlacedAt, type DimPick } from "./dimensions";
import { drawArc, drawCircle, drawLine, drawPoint, drawRect, spot, type Click, type Pt } from "./draw";
import { ExitSketchDialog } from "./ExitSketchDialog";
import { boxSelect, hitCandidates, hitTest, polyDistance, type SketchHit } from "./hitTest";
import { cycleNext, hitLabel, sameCandidates } from "./pickName";
import { aimWithoutPointer, applyPins, coordTarget, pointCoordTexts, setPointCoords, splitCoord, type Coord, type Pin } from "./coordInput";
import { EditPointPanel, type PointEdit } from "./EditPointPanel";
import { useDockedRect, Slot } from "./hostSlot";
import { Hud } from "./Hud";
import { curveSnap, infer, preferCurve, snapLabel, snapRadiusPx, type Inference } from "./inference";
import { clickGlyphs, dragSnap, GLYPH_TOOLS, PIN_RANK, pruneInferred } from "./autoConstraints";
import { placesPoint, pointRole, readout, sizedBeforeClick, xyFields, tempDimensions, TYPED, typedKeys, typedPointer, typedShape, type HudKey, type TypedValues } from "./readout";
import { constraintKind, CONSTRAINT_NAMES, type ConstraintKind } from "./icons/constraints";
import { SketchConstruction, SketchDimAngle, SketchDimDiameter, SketchDimension, SketchDimLength, SketchDimRadius, SketchMirror } from "./icons/tools";
import { MirrorForm } from "./MirrorForm";
import { removedPieces } from "./blend";
import { arcPolyline, buildScene, circlePolyline, entityPolyline, type Analysis } from "./scene";
import { sketchCommands, type SketchCommandApi } from "./commands";
import { SketchStatus } from "./SketchStatus";
import { SketchToolbar } from "./SketchToolbar";
import { chamferCorner, cornerAt, filletCorner, filletGeometry, filletPointFor, mirror, radiusTowards, type ChamferSpec, type Corner } from "./sketchOps";
import {
  applyExpressions, asSketch, constraintRefs, dimensionName, dimensionValue, entityLabel, entityPoints, exprOf, pointMap, toWorld,
  withDimensionValue, type Region, type SConstraint, type Sketch, type SolveResult,
} from "./sketchModel";
import { guideSegments, inferCircleRim, inferenceGlyphs, inferLine } from "./lineInference";
import { isRef, normalizeRefs, ownIds, REF_ORIGIN, withoutRefs } from "./refs";
import { solveSketch } from "./solve";
import { suggestions, type Suggestion } from "./suggest";
import { addPiercePoint, addProjectedPoint, addProjectedToSketch, classifyProjected, curvesFromHit, keepProjections, modelEdgesFor, pierceEstimate, projectionsOf, projectWorld, relocatePoint } from "./sketchProject";
import { DRAWING_TOOLS, toolDef, type Tool } from "./tools";
import { trimPiece } from "./trim";
import { beginsName, NAME_GAP_MS, nameRun, startsTyping, withBareUnits, withTypedExprs } from "./typedExpr";
import { trimClick, TrimStroke } from "./trimStroke";
import { chainOf, selectionSummary } from "./selection";
import { pointNear, weldNewPoints } from "./weld";
import { cornerPicks, filletCurves, sharedEnd, type CurvePick } from "./filletCurves";
import { annotationSketch, finishEdit, hiddenIds, visibleSketch } from "./tools/meta";
import { patternDrag } from "./tools/patternDrag";
import { isAdvancedTool } from "./tools/defs";
import { angleDigits, bareToMm, editOptions, filterClick, filterInference, formatSketchLength, getConstructionMode, lengthDigits, sceneAnalysis, setConstructionMode, setSketchUnits, sketchCoordText, sketchLengthText, sketchPrefs, sketchUnits, useSketchPref } from "./tools/prefs";
import { useSketchTools, type ToolsActions } from "./tools/useSketchTools";
import type { SketcherHostProps } from "./types";
import { ValueIsland } from "./ValueIsland";

/** C3, with the identity props optional until every host passes them. */
export type SketcherProps = Omit<SketcherHostProps, "featureName" | "planeLabel" | "isNew"> & Partial<Pick<SketcherHostProps, "featureName" | "planeLabel" | "isNew">>;

export interface SessionProps extends SketcherProps {
  /** The view before the sketch opened, captured as the host mounted the Sketcher: Finish and Cancel go back to it. */
  cameraBefore: CameraState | null;
}

/** One undo step: the state before an edit, and what the edit was ("Rectangle"). */
interface Snapshot {
  sketch: Sketch;
  construction: string[];
  label: string;
}

/** A dimension waiting for its value: a new one joins the sketch only when the value is confirmed (SK-3). */
type DimTarget = { kind: "new"; c: SConstraint } | { kind: "edit"; index: number };
interface DimEdit {
  target: DimTarget;
  text: string;
  error?: string;
  /** The value conflicts with the sketch; "Keep anyway" applies it all the same (M3 task 11). */
  conflict?: boolean;
  /** The solver's unsatisfied indices for the refused value: drawn in red until it is changed (conflicts.ts). */
  unsatisfied?: number[];
}

/** A fillet being sized at a corner, before it is applied (SK-7). */
interface FilletEdit {
  /** The corner point, or a key naming the two curves (`curves`). */
  corner: string;
  /** The corner point, when the two curves meet there (a line and an arc): each keeps its far side. */
  cornerId?: string;
  /** A fillet between two curves (lines, arcs, circles: filletCurves.ts) instead of at a corner of two lines. */
  curves?: [CurvePick, CurvePick];
  /** The two lines meant at `corner` when more curves meet there (two lines picked one after the other). */
  pair?: [string, string];
  /** A chamfer instead (the Chamfer tool, line–line corners): how it is sized, its second value, and the line the first distance runs along. */
  chamfer?: { mode: ChamferSpec["mode"]; text2: string; first: string };
  text: string;
  dragging: boolean;
  /** Where the press started, to tell a click from a drag. */
  from: { x: number; y: number };
  moved: boolean;
}

/** The Mirror panel's fields (SK-4). */
interface MirrorEdit {
  axis: string | null;
  entities: string[];
  field: "axis" | "entities";
}

/** Values typed into the readout while drawing (UX-E). */
interface HudEdit {
  texts: Partial<Record<HudKey, string>>;
  focus: number;
  error?: string | null;
  /** Where the readout stood when typing began (client px). */
  at: { x: number; y: number };
}

/** The pointer over the canvas: on the plane (snapped when inference found something) and in client pixels. */
interface PointerAt {
  plane: Pt;
  raw: Pt;
  client: { x: number; y: number };
  /** The existing point it snapped to. */
  snap: string | null;
  /** Snapping and alignment for the active tool (inference.ts); null when the tool infers nothing. */
  inf: Inference | null;
}

/** Inference snaps that land on a point of their own get the filled ring; alignments get the target ring. */
const POINT_SNAPS = new Set(["end", "mid", "center", "origin", "quad"]);

interface Press {
  x: number;
  y: number;
  shift: boolean;
  /** A box selection began here (canvas px); null until the pointer travels. */
  box: boolean;
}

type Parsed = { value: number; expr?: string } | { error: string };

const NO_ANALYSIS: Analysis = { status: "under_constrained", dof: 0, constrained_points: [], unsatisfied: [] };
const DRAG_PX = 4;
/** A press that travels this far before release draws the shape in one stroke (press, drag, release). */
const DRAW_DRAG_PX = 8;

export default function SketchSession(props: SessionProps) {
  const { ctx, frame, initial, initialConstruction, variables, references, bounds, bodies, onProjectMode, projectFromHit, onMeasureMode, measurePicks = 0, onMeasureClear, toolbarHost, statusHost, gridSpacing, featureName, planeLabel, isNew = false, onFinish, onCancel, cameraBefore, resumeFrom, onEdit } = props;
  // Lengths read, and bare typed numbers mean, the document's unit (C3 `units`).
  setSketchUnits(props.units);
  const name = featureName ?? "this sketch";

  // ------------------------------------------------------------- canvas layers

  // The overlay over the canvas: annotations, the plane chip, the constraint
  // bar, the selection box and the Mirror panel. It takes focus after a value
  // box or panel closes, so keys reach the sketch rather than pressing
  // the toolbar button that opened it.
  const [overlay, setOverlay] = useState<{ root: HTMLDivElement; annot: HTMLDivElement; ui: HTMLDivElement } | null>(null);
  useEffect(() => {
    const host = ctx.dom.parentElement;
    if (!host) return;
    const root = document.createElement("div");
    root.className = "sk-overlay";
    root.tabIndex = -1;
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "Sketch canvas");
    const annot = document.createElement("div");
    annot.className = "sk-annot";
    const ui = document.createElement("div");
    ui.className = "sk-overlay-ui";
    root.append(annot, ui);
    host.appendChild(root);
    setOverlay({ root, annot, ui });
    // Entering a sketch from the tree, a toolbar button or a menu leaves focus there; tool keys and typed
    // coordinates are for the sketch now (R5F-11, R5F-14). A field or dialog that took focus keeps it.
    const enter = setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      root.focus({ preventScroll: true });
    }, 0);
    return () => {
      clearTimeout(enter);
      root.remove();
      setOverlay(null);
    };
  }, [ctx]);

  // Created in an effect (not useMemo) so StrictMode's mount/unmount/mount
  // cycle doesn't leave a disposed layer behind.
  const [layer, setLayer] = useState<SketchLayerHandle | null>(null);
  useEffect(() => {
    const l = ctx.createSketchLayer(null, frame);
    setLayer(l);
    return () => {
      l.dispose();
      setLayer(null);
    };
  }, [ctx, frame]);

  // Model edges and vertices the host projected onto the plane, drawn as
  // reference geometry; snapping to them comes with inference (S3 M4).
  useEffect(() => {
    if (!references || (!references.edges.length && !references.vertices.length)) return;
    const refs = ctx.createSketchLayer(null, frame);
    refs.render({
      frame,
      active: true,
      curves: references.edges.map((e) => ({ id: e.ref, pts: e.pts, style: "reference" })),
      points: references.vertices.map((v) => ({ id: v.ref, at: v.at, style: "reference" })),
      regions: [],
    });
    return () => refs.dispose();
  }, [ctx, frame, references]);

  // ------------------------------------------------------------- state

  // Stored sketch JSON is not always complete (older documents, the assistant's add_feature).
  const [sketch, setSketch] = useState<Sketch>(() => asSketch(resumeFrom?.sketch ?? initial));
  const [construction, setConstruction] = useState<Set<string>>(() => new Set(resumeFrom?.construction ?? initialConstruction));
  // The state under another name, for handlers that work on a sketch an edit has just made.
  const sketchNow = sketch;
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  // Select first: a click on a dimension or a shape never draws by surprise.
  const [tool, setToolState] = useState<Tool>("select");
  const [clicks, setClicks] = useState<Click[]>([]);
  const [dimPicks, setDimPicks] = useState<DimPick[]>([]);
  const [pointer, setPointer] = useState<PointerAt | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  // Typed coordinates waiting for the shape to make their points (coordInput.ts), and the last point drawn.
  const pins = useRef<Pin[]>([]);
  const lastPoint = useRef<string | null>(null);
  // What the Dimension tool would pick under the pointer, best first, and which one Tab has moved to (R5F-10).
  const [cands, setCands] = useState<{ list: NonNullable<SketchHit>[]; i: number } | null>(null);
  const [hoverConstraint, setHoverConstraint] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [selectedConstraint, setSelectedConstraint] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<Analysis>(NO_ANALYSIS);
  const [regions, setRegions] = useState<Region[]>([]);
  const [dimEdit, setDimEdit] = useState<DimEdit | null>(null);
  const [fillet, setFillet] = useState<FilletEdit | null>(null);
  /** Trim to blend for this fillet only (the box's switch); the default stays in Sketch settings (2D-01, 2D-04). */
  const [filletTrim, setFilletTrim] = useState<boolean | null>(null);
  useEffect(() => setFilletTrim(null), [fillet?.curves]);
  const [mirrorEdit, setMirrorEdit] = useState<MirrorEdit | null>(null);
  // Edit point (R5F-11): a point's X and Y being typed.
  const [pointEdit, setPointEdit] = useState<PointEdit | null>(null);
  const [exitOpen, setExitOpen] = useState(false);
  const [showGlyphs, setShowGlyphs] = useSketchPref("showGlyphs");
  const [showCoordDims] = useSketchPref("showCoordDims");
  const [hud, setHud] = useState<HudEdit | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [textDrag, setTextDrag] = useState<{ index: number; at: Pt } | null>(null);
  /** A point being dragged; `join` is what it snapped to and joins on release (autoConstraints.ts). */
  const drag = useRef<{ id: string; moved: boolean; before: Sketch; join?: SConstraint[] } | null>(null);
  /** Where a dragged point snapped, and what it will join: the badge beside it. */
  const [dragHint, setDragHint] = useState<{ at: Pt; kinds: ConstraintKind[] } | null>(null);
  // Trim's press: a click, or a stroke that trims what it crosses (power trim).
  const trimStroke = useRef<TrimStroke | null>(null);
  const [trimTrail, setTrimTrail] = useState<Pt[] | null>(null);
  const press = useRef<Press | null>(null);
  /** The press that placed a shape's first click: released far enough away, it places the second (drag to draw). */
  const drawPress = useRef<{ x: number; y: number; tool: string } | null>(null);
  const rightDown = useRef<{ x: number; y: number } | null>(null);
  // A box drag ends in a click event, which must not change the selection again.
  const swallowClick = useRef(false);
  /** The pointer of a press that began on the view cube, until it is released. */
  const viewPress = useRef<number | null>(null);
  const palm = useRef(new PalmGuard());
  const touchIds = useRef(new Set<number>());
  /** The click after a press on the view cube: the cube's, not the sketch's. */
  const viewClick = useRef(false);
  // The sketch as it opened (solved), to tell whether anything changed.
  const baseline = useRef<string | null>(null);
  const lastRadius = useRef<number | null>(null);
  /** The chamfer box's second value (a distance or an angle). */
  const chamferField = useRef<HTMLInputElement>(null);
  /** The chamfer last applied: the next corner opens with the same sizes. */
  const lastChamfer = useRef<{ mode: ChamferSpec["mode"]; text: string; text2: string } | null>(null);
  // The open value box's field (dimension or fillet radius).
  const islandInput = useRef<HTMLInputElement | null>(null);
  /** The line chain's first click while it goes on as a tangent arc (A). */
  const chainStart = useRef<Click | null>(null);
  // S3b's tools (tools/useSketchTools.tsx); what they do at event time is assigned below, once defined.
  const advActions = useRef<ToolsActions | null>(null);
  const adv = useSketchTools({ ctx, frame, sketch, construction, tool, pointer, hover, selected, overlay, gridSpacing, bodies }, advActions);

  // ------------------------------------------------------------- solving

  const evalExpr = useCallback(
    (text: string) => {
      const r = local.expr(text, variables);
      return r.error || r.value == null ? null : r.value;
    },
    [variables],
  );

  /** The solver's verdict on `s`, or null when it fails outright. */
  const trySolve = useCallback(
    (s: Sketch): SolveResult | null => {
      if (!s.points.length) return null;
      try {
        return solveSketch(applyExpressions(normalizeRefs(s, []).sketch, evalExpr));
      } catch {
        return null;
      }
    },
    [evalExpr],
  );

  const recompute = useCallback(
    (s0: Sketch, cons: Set<string>, analyse = true): Sketch => {
      const s = applyExpressions(s0, evalExpr);
      let out = s;
      if (s.points.length) {
        try {
          const r = solveSketch(s);
          out = { ...s, points: r.sketch.points, entities: r.sketch.entities };
          if (analyse) setAnalysis(r);
        } catch (e) {
          console.warn("solve failed", e);
        }
      } else if (analyse) setAnalysis(NO_ANALYSIS);
      try {
        setRegions(local.sketchRegions<Region[]>(out, [...cons], bounds));
      } catch {
        setRegions([]);
      }
      return out;
    },
    [evalExpr, bounds],
  );

  useEffect(() => {
    setSketch((s) => {
      const out = recompute(s, construction);
      // Resumed work is measured against the document's sketch, so it still counts as changed.
      baseline.current = resumeFrom ? keyOf(solvedQuietly(asSketch(initial), evalExpr), new Set(initialConstruction)) : keyOf(out, construction);
      return out;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new sketch's face edges come with the rebuild after it opens: shade the pieces they cut once they do.
  const boundsSeen = useRef(bounds);
  useEffect(() => {
    if (boundsSeen.current === bounds) return;
    boundsSeen.current = bounds;
    try {
      setRegions(local.sketchRegions<Region[]>(sketch, [...construction], bounds));
    } catch {
      setRegions([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds]);

  // The host keeps unfinished work (F1): every edit, and the state the session opened with.
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  useEffect(() => {
    if (baseline.current == null) return;
    onEditRef.current?.({ sketch: stripTransient(sketch), construction: [...construction], changed: keyOf(sketch, construction) !== baseline.current });
  }, [sketch, construction]);

  /** Commits an edit as one undo step: solve, update regions, record undo. */
  const commit = useCallback(
    (next: Sketch, cons: Iterable<string>, label: string) => {
      // New points that land on existing ones (typed, polar, generated) become those points, so a
      // typed outline closes (weld.ts). Kept only if the sketch still solves without conflict.
      const w = weldNewPoints(sketch, next);
      // Joined ends can make an inferred constraint say nothing new (a level line between two held
      // points): those go too, as when they are inferred (autoConstraints.ts pruneInferred).
      if (w.welded) {
        const welded = pruneInferred(sketch, w.sketch, trySolve);
        if (trySolve(welded)?.status !== "conflicting") next = welded;
      }
      // Typed coordinates hold their points with driving dimensions once the shape makes them (R5F-11).
      if (pins.current.length) {
        const r = applyPins(sketch, next, pins.current);
        next = pruneInferred(next, r.sketch, trySolve, PIN_RANK);
        cons = [...cons, ...r.construction];
        pins.current = r.left;
      }
      ({ sketch: next, construction: cons } = finishEdit(sketch, next, cons, editOptions()));
      // Links to model edges follow the edit, and go with the geometry they named (F5).
      next = keepProjections(sketch, next);
      // The origin and axes are in the sketch exactly while something refers to them.
      ({ sketch: next, construction: cons } = normalizeRefs(next, cons));
      const had = new Set(sketch.points.map((q) => q.id));
      lastPoint.current = next.points.filter((q) => !had.has(q.id)).at(-1)?.id ?? lastPoint.current;
      // Construction marks of entities the edit removed go with them.
      const alive = new Set(next.entities.map((e) => e.id));
      const c = new Set([...cons].filter((id) => alive.has(id)));
      setPast((p) => [...p.slice(-200), { sketch, construction: [...construction], label }]);
      setFuture([]);
      setConstruction(c);
      setSketch(recompute(next, c));
    },
    [sketch, construction, recompute, trySolve],
  );

  // A shape abandoned with Esc leaves its typed coordinates behind with it.
  useEffect(() => {
    if (!clicks.length && !hud) pins.current = [];
  }, [clicks.length, hud]);

  // Pending steps refer to ids, so a jump in history ends them.
  const resetSteps = () => {
    setClicks([]);
    setDimPicks([]);
    setDimEdit(null);
    setFillet(null);
    setMirrorEdit(null);
    setHud(null);
    setSelected(new Set());
    setSelectedConstraint(null);
  };

  const undo = () => {
    const prev = past.at(-1);
    if (!prev) return;
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [{ sketch, construction: [...construction], label: prev.label }, ...f]);
    setConstruction(new Set(prev.construction));
    setSketch(recompute(prev.sketch, new Set(prev.construction)));
    resetSteps();
  };

  const redo = () => {
    const nxt = future[0];
    if (!nxt) return;
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, { sketch, construction: [...construction], label: nxt.label }]);
    setConstruction(new Set(nxt.construction));
    setSketch(recompute(nxt.sketch, new Set(nxt.construction)));
    resetSteps();
  };

  /** After a box, panel or menu closes: the sketch has focus again, so keys reach its tools, not the button that opened it. */
  const canvasEl = useCallback(() => overlay?.root ?? null, [overlay]);
  const focusCanvas = () => {
    const root = overlay?.root;
    if (!root) return;
    setTimeout(() => {
      const a = document.activeElement;
      // Leave focus alone if something else (a dialog, a field) took it on purpose.
      if (a && a !== document.body && !a.closest(".sk-overlay, .sketch-toolbar, .sk-island, .sk-mirror-panel")) return;
      root.focus({ preventScroll: true });
    }, 0);
  };

  const setTool = (t: Tool) => {
    if (measuring) {
      setMeasuring(false);
      // Back to the tool that waited: its clicks so far are still there.
      if (t === tool) return;
    }
    setToolState(t);
    setClicks([]);
    setDimPicks([]);
    setDimEdit(null);
    setFillet(null);
    setHud(null);
    setSelectedConstraint(null);
    if (t !== "select") setBox(null);
  };

  useEffect(() => {
    onProjectMode?.(tool === "project" || tool === "pierce");
    return () => onProjectMode?.(false);
  }, [tool, onProjectMode]);

  // Measure: the host picks the model; the tool and the shape under way wait (setTool, backOut).
  const [measuring, setMeasuring] = useState(false);
  useEffect(() => {
    if (!onMeasureMode) return;
    onMeasureMode(measuring);
    return () => onMeasureMode(false);
  }, [measuring, onMeasureMode]);
  useEffect(() => {
    const root = overlay?.root;
    if (!root) return;
    root.toggleAttribute("data-measuring", measuring);
  }, [overlay, measuring]);
  // A drawing or modify tool's clicks are for the geometry: dimension values and symbols let them through (2db-06, 2d-d-04).
  useEffect(() => {
    overlay?.root.toggleAttribute("data-armed", tool !== "select" && tool !== "dimension");
  }, [overlay, tool]);
  const toggleMeasure = () => {
    setMeasuring((m) => !m);
    setHover(null);
    setHud(null);
  };

  /** Rejected input never fails silently (plan section 2.6). */
  const hint = (title: string, description?: string) => {
    toast({ title, description, tone: "warning" });
    // The status line says it too, until the next edit or tool: a toast is easy to miss mid-drawing (2db-03).
    setRefusal(description ? `${title}: ${description}` : title);
  };
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => setRefusal(null), [tool, sketch]);
  /** When a value was last typed with nothing waiting for it (onKeyCapture): the next Enter is not Finish. */
  const strayTyping = useRef(0);

  useEffect(() => {
    if (!projectFromHit) return;
    projectFromHit.current = (hit) => {
      if (tool === "pierce") {
        const curve = hit.kind === "edge" || hit.kind === "sketch-curve" || /^(edge|curve|ctx|sline):/.test(hit.ref);
        if (!curve) return hint("Pick an edge or a curve", "A pierce point needs a curve that crosses this plane.");
        const near = projectWorld(frame, hit.point);
        const edge = modelEdgesFor(hit, bodies ?? []).find((m) => m.ref === hit.ref && !m.matrix);
        const at = (edge && pierceEstimate(frame, edge.points, near)) ?? near;
        const r = addPiercePoint(sketch, at, hit.ref);
        if (r.created) commit(r.sketch, construction, "Pierce point");
        else hint("Already pierced", "That curve already has a pierce point in this sketch.");
        return;
      }
      const curves = curvesFromHit(hit, bodies ?? [], frame);
      if (curves.length) {
        const r = addProjectedToSketch(sketch, construction, curves);
        if (r.added) commit(r.sketch, r.construction, r.added === 1 ? "Project" : `Project ${r.added} edges`);
        else hint("Already projected", "Those edges are already on this sketch.");
        return;
      }
      if (hit.kind === "vertex") {
        const r = addProjectedPoint(sketch, projectWorld(frame, hit.point), /^(vertex|ctx):/.test(hit.ref) ? hit.ref : undefined);
        if (r.created) commit(r.sketch, construction, "Project point");
        else hint("Already projected", "A point is already there.");
        return;
      }
      hint("Nothing to project", "Click a face, edge or part whose edges land on this plane.");
    };
    return () => {
      projectFromHit.current = null;
    };
  }, [projectFromHit, bodies, frame, sketch, construction, commit, tool]);

  // ------------------------------------------------------------- values typed in boxes

  const parseValue = (text: string, kind: "length" | "angle"): Parsed => {
    text = withoutHashes(text);
    const t = text.trim().replace(/°/g, " deg");
    if (!t) return { error: kind === "angle" ? "Enter an angle." : "Enter a length." };
    let r = local.expr(t, variables);
    // "20 mm + 3": a bare number in a length box is in the document's unit (F3).
    if ((r.error || r.value == null) && kind === "length" && !/unknown variable/.test(r.error ?? "")) {
      const retry = withBareUnits(t, sketchUnits());
      const r2 = retry !== t ? local.expr(retry, variables) : r;
      if (!r2.error && r2.value != null && r2.dim === "length") {
        r = r2;
        text = retry;
      }
    }
    if (r.error || r.value == null) {
      const unknown = r.error?.match(/unknown variable `([^`]+)`/);
      if (unknown) return { error: `There is no variable named "${unknown[1]}".` };
      return { error: kind === "angle" ? "Enter an angle, like 45 or 45 deg." : "Enter a length, like 20, 20 mm or wall * 2." };
    }
    if (kind === "length" && r.dim === "angle") return { error: "That is an angle. Enter a length, like 20 mm." };
    if (kind === "angle" && r.dim === "length") return { error: "That is a length. Enter an angle, like 45 deg." };
    // Keep the expression when it uses variables, so the sketch stays parametric.
    const usesVars = Object.keys(variables).some((v) => new RegExp(`\\b${v}\\b`).test(t));
    // A number without a unit is in the document's unit; an expression keeps saying so for the server.
    if (kind === "length" && r.dim === "scalar" && sketchUnits() === "in") {
      return { value: bareToMm(r.value), expr: usesVars ? `(${text.trim()}) * 1 in` : undefined };
    }
    return { value: r.value, expr: usesVars ? text.trim() : undefined };
  };

  // ------------------------------------------------------------- constraints (with the conflict check, M3 task 11)

  /**
   * Adds constraints as one step. One the sketch can't satisfy is refused, and
   * the toast offers to keep it anyway: rejected edits are explained (SK-11).
   */
  const addConstraints = (made: SConstraint[], label: string, after?: () => void): boolean => {
    // Curvature continuity includes tangency: it takes the place of a tangent (or another G2/G3) at the same joint.
    const pair = (c: SConstraint) => (c.type === "tangent" || c.type === "curvature" ? [c.a, c.b].sort().join("|") : null);
    const joints = new Set(made.filter((c) => c.type === "curvature").map(pair));
    const kept = joints.size ? sketch.constraints.filter((c) => !joints.has(pair(c))) : sketch.constraints;
    const next = { ...sketch, constraints: [...kept, ...made] };
    const verdict = trySolve(next);
    if (verdict?.status === "conflicting") {
      toast({
        title: `${label} conflicts with the sketch`,
        description: `It can't hold together with ${plural(Math.max(1, verdict.unsatisfied.length), "other constraint", "other constraints")}, so it was not added.`,
        tone: "warning",
        duration: 8000,
        action: { label: "Keep anyway", run: () => commit(next, construction, label) },
      });
      return false;
    }
    commit(next, construction, label);
    after?.();
    return true;
  };

  const applyConstraint = (o: ConstraintOption) => {
    if (!o.ok) return hint(`${o.label}: ${o.needs.charAt(0).toLowerCase()}${o.needs.slice(1)}.`);
    if (addConstraints(o.make(), o.label)) setSelected(new Set());
  };

  // ------------------------------------------------------------- dimensions

  const fixedText = (c: SConstraint, v: number) => (c.type === "angle" ? fixed2(v) : sketchLengthText(Math.abs(v)));

  /** A new dimension, its text at `at`: it waits in the value box for its value (SK-3). */
  const startDimension = (c: SConstraint, at: Pt | null) => {
    const value = measuredValue(sketch, c);
    setDimPicks([]);
    setClicks([]);
    setDimEdit({ target: { kind: "new", c: withPlacedAt(withDimensionValue(c, value), at) }, text: fixedText(c, value) });
  };

  const openDimEditor = (index: number) => {
    const c = sketch.constraints[index];
    const v = c && dimensionValue(c);
    if (v == null) return;
    setClicks([]);
    setDimPicks([]);
    setFillet(null);
    setHud(null);
    setSelectedConstraint(index);
    setDimEdit({ target: { kind: "edit", index }, text: exprOf(c) ?? fixedText(c, v) });
  };

  const dimOf = (d: DimEdit) => (d.target.kind === "new" ? d.target.c : sketch.constraints[d.target.index]);

  const applyDim = (keepAnyway = false) => {
    if (!dimEdit) return;
    const c0 = dimOf(dimEdit);
    if (!c0) return setDimEdit(null);
    const p = parseValue(dimEdit.text, c0.type === "angle" ? "angle" : "length");
    if ("error" in p) return setDimEdit({ ...dimEdit, error: p.error, conflict: false });
    const value = c0.type === "angle" ? p.value : Math.abs(p.value);
    if ((c0.type === "length" || c0.type === "radius" || c0.type === "diameter" || c0.type === "major_radius" || c0.type === "minor_radius") && !(value > 0)) {
      return setDimEdit({ ...dimEdit, error: "Enter a value greater than zero.", conflict: false });
    }
    const next = withExpr(withDimensionValue(c0, value), p.expr);
    const t = dimEdit.target;
    const sk = t.kind === "new" ? { ...sketch, constraints: [...sketch.constraints, next] } : { ...sketch, constraints: sketch.constraints.map((x, i) => (i === t.index ? next : x)) };
    if (!keepAnyway) {
      const verdict = trySolve(sk);
      // Only a value that makes a solvable sketch conflicting is refused; one that was conflicting already is not this value's fault.
      if (verdict?.status === "conflicting" && analysis.status !== "conflicting") {
        return setDimEdit({
          ...dimEdit,
          conflict: true,
          unsatisfied: verdict.unsatisfied,
          error: `${formatDimensionValue(c0, value)} can't be reached: it conflicts with ${plural(Math.max(1, verdict.unsatisfied.length), "other constraint", "other constraints")}.`,
        });
      }
    }
    commit(sk, construction, t.kind === "new" ? "Dimension" : "Dimension value");
    setDimEdit(null);
    setSelectedConstraint(null);
    focusCanvas();
  };

  /**
   * The model edge or corner (the sketch face's outline, `references`) under
   * `pt`, made into linked construction geometry and committed as its own
   * step. A dimension that picks a model edge goes through this, so it
   * measures to geometry that follows the model.
   */
  const useReference = (pt: Pt): { sketch: Sketch; hit: NonNullable<SketchHit> } | null => {
    if (!references) return null;
    const tol = ctx.worldPerPixel() * 8;
    let best: { d: number; vertex?: { ref: string; at: Pt }; edge?: { ref: string; pts: [number, number][] } } | null = null;
    for (const v of references.vertices) {
      if (!v.ref.startsWith("vertex:")) continue;
      const d = Math.hypot(v.at[0] - pt[0], v.at[1] - pt[1]);
      if (d <= tol && (!best || d < best.d)) best = { d, vertex: { ref: v.ref, at: v.at } };
    }
    if (!best) {
      for (const e of references.edges) {
        const d = distToPolyline(e.pts, pt);
        if (d <= tol && (!best || d < best.d)) best = { d, edge: e };
      }
    }
    if (!best) return null;
    if (best.vertex) {
      const r = addProjectedPoint(sketchNow, best.vertex.at, best.vertex.ref);
      if (r.created) commit(r.sketch, construction, "Use vertex");
      return { sketch: r.sketch, hit: { kind: "point", id: r.id } };
    }
    const curve = classifyProjected(best.edge!.pts);
    if (!curve || curve.kind === "polyline") return null;
    const before = new Set(sketchNow.entities.map((e) => e.id));
    const edgeRef = best.edge!.ref.includes("@") ? undefined : best.edge!.ref;
    const r = addProjectedToSketch(sketchNow, construction, [{ ...curve, ref: edgeRef }]);
    const made = r.sketch.entities.find((e) => !before.has(e.id));
    const linked = made ?? r.sketch.entities.find((e) => projectionsOf(r.sketch).some((l) => l.ref === edgeRef && Object.values(l).includes(e.id)));
    if (!linked) return null;
    if (made) commit(r.sketch, r.construction, "Use edge");
    return { sketch: r.sketch, hit: { kind: "entity", id: linked.id } };
  };

  /** The Dimension tool: what a click on `hit` at `pt` does with the picks so far (smart dimension, M3 task 12). */
  const dimensionClick = (hit0: SketchHit, pt: Pt) => {
    let hit = hit0;
    let sketch = sketchNow;
    // A face edge or corner of the model is picked as it is: projected (linked, fixed) on the way (F5).
    // Not with two picks: then the click places the dimension.
    if (dimPicks.length < 2 && !(hit && (hit.kind === "point" || hit.kind === "entity"))) {
      const used = useReference(pt);
      if (used) {
        sketch = used.sketch;
        hit = used.hit;
      }
    }
    const isPick = hit && (hit.kind === "point" || hit.kind === "entity");
    const inferred = dimPicks.length ? inferDimension(sketch, dimPicks, pt) : null;
    // A click away from the geometry, or on what is already picked, places the dimension there.
    const repeat = isPick && dimPicks.length === 1 && dimPicks[0].id === hit!.id;
    if (!isPick || repeat) {
      if (inferred && "c" in inferred) return startDimension(inferred.c, pt);
      if (dimPicks.length) hint("Pick one more point or line", "A dimension between two things needs both of them.");
      setDimPicks([]);
      return;
    }
    const pick: DimPick = { kind: hit!.kind === "point" ? "point" : "entity", id: hit!.id };
    const picks = dimPicks.length === 1 ? [dimPicks[0], pick] : [pick];
    const next = inferDimension(sketch, picks, pt);
    if (next && "error" in next) {
      hint("These can't be dimensioned together", next.error);
      setDimPicks([pick]);
      return;
    }
    setDimPicks(picks);
  };

  // ------------------------------------------------------------- fillet

  /**
   * Why a fillet's result is refused: conflicts it adds. Conflicts the sketch
   * already had are not its doing, so they don't block it (2db-03: one over-defined
   * arc used to refuse every later fillet without a word).
   */
  const newConflicts = (solved: SolveResult, noun = "fillet"): string | null => {
    if (solved.status !== "conflicting") return null;
    const before = analysis.status === "conflicting" ? analysis.unsatisfied.length : 0;
    if (before && solved.unsatisfied.length <= before) return null;
    return before
      ? `This ${noun} adds conflicts to a sketch that is already over-defined (${plural(before, "conflict", "conflicts")}). Fix those first.`
      : `This ${noun} conflicts with other constraints in the sketch.`;
  };

  /**
   * What is not a side of a corner: construction (a centre rectangle's diagonals end in its
   * corners) and hidden helpers (2d-c-08); with two lines picked, every other curve there too.
   */
  const cornerSkip = useMemo(() => new Set([...construction, ...hiddenIds(sketch)]), [construction, sketch]);
  const skipFor = (f: { corner: string; pair?: [string, string] }): ReadonlySet<string> => {
    if (!f.pair) return cornerSkip;
    const out = new Set(cornerSkip);
    for (const e of sketch.entities) if (!f.pair.includes(e.id) && entityPoints(e).includes(f.corner)) out.add(e.id);
    return out;
  };

  const trimThisFillet = filletTrim ?? adv.prefs.trimToBlend;
  const filletPreview = useMemo(() => {
    if (!fillet) return null;
    if (fillet.curves) {
      const [a, b] = fillet.curves;
      const mid: Pt = [(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2];
      const p = parseValue(fillet.text, "length");
      if ("error" in p) return { corner: null, anchor: { at: mid, bisector: [0, 1] as Pt }, error: p.error } as const;
      const res = filletCurves(sketch, a, b, p.value, { corner: fillet.cornerId, trim: trimThisFillet });
      if (!res.ok) return { corner: null, anchor: { at: mid, bisector: [0, 1] as Pt }, error: res.error } as const;
      // The box sits at the arc's middle, on the side away from its centre.
      const m: Pt = [(res.t0[0] + res.t1[0]) / 2 - res.center[0], (res.t0[1] + res.t1[1]) / 2 - res.center[1]];
      const ml = Math.hypot(m[0], m[1]) || 1;
      const anchor = { at: [res.center[0] + (m[0] / ml) * p.value, res.center[1] + (m[1] / ml) * p.value] as Pt, bisector: [-m[0] / ml, -m[1] / ml] as Pt };
      const solved = trySolve(res.sketch);
      if (!solved) return { corner: null, anchor, error: "This fillet can't be solved with the sketch's other constraints." } as const;
      const why = newConflicts(solved);
      if (why) return { corner: null, anchor, error: why } as const;
      let previewRegions: Region[] = [];
      try {
        previewRegions = local.sketchRegions<Region[]>(res.sketch, [...construction], bounds);
      } catch {
        previewRegions = [];
      }
      return { corner: null, anchor, r: p.value, result: { sketch: res.sketch, construction: [] as string[] }, regions: previewRegions, error: null } as const;
    }
    const corner = cornerAt(sketch, fillet.corner, skipFor(fillet));
    if ("error" in corner) return { corner: null, error: corner.error } as const;
    const p = parseValue(fillet.text, "length");
    // The box stays anchored at the corner while its value is unusable (empty, too large, fought by
    // a constraint): without an anchor it would close mid-edit and the typing would go to the canvas.
    if ("error" in p) return { corner, anchor: corner, error: p.error } as const;
    if (fillet.chamfer) {
      const ch = fillet.chamfer;
      let spec: ChamferSpec = { mode: "equal", d: p.value };
      if (ch.mode !== "equal") {
        const q = parseValue(ch.text2, ch.mode === "angle" ? "angle" : "length");
        if ("error" in q) return { corner, anchor: corner, error: q.error } as const;
        spec = ch.mode === "angle" ? { mode: "angle", d: p.value, deg: q.value } : { mode: "two", d: p.value, d2: q.value };
      }
      const first = corner.lines[1].id === ch.first ? 1 : 0;
      const res = chamferCorner(sketch, fillet.corner, spec, first, skipFor(fillet));
      if (!res.ok) return { corner, anchor: corner, error: res.error } as const;
      const solved = trySolve(res.sketch);
      if (!solved) return { corner, anchor: corner, error: "This chamfer can't be solved with the sketch's other constraints." } as const;
      const why = newConflicts(solved, "chamfer");
      if (why) return { corner, anchor: corner, error: why } as const;
      let chamferRegions: Region[] = [];
      try {
        chamferRegions = local.sketchRegions<Region[]>(res.sketch, [...construction, ...res.construction], bounds);
      } catch {
        chamferRegions = [];
      }
      return { corner, anchor: corner, r: p.value, result: res, regions: chamferRegions, error: null } as const;
    }
    const res = filletCorner(sketch, fillet.corner, p.value, skipFor(fillet));
    if (!res.ok) return { corner, anchor: corner, error: res.error } as const;
    // Validated before it is applied: a fillet the other constraints fight is refused here.
    const solved = trySolve(res.sketch);
    if (!solved) return { corner, anchor: corner, error: "This fillet can't be solved with the sketch's other constraints." } as const;
    const why = newConflicts(solved);
    if (why) return { corner, anchor: corner, error: why } as const;
    let previewRegions: Region[] = [];
    try {
      previewRegions = local.sketchRegions<Region[]>(res.sketch, [...construction, ...res.construction], bounds);
    } catch {
      previewRegions = [];
    }
    return { corner, anchor: corner, r: p.value, result: res, regions: previewRegions, error: null } as const;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillet?.corner, fillet?.curves, fillet?.text, fillet?.pair, fillet?.chamfer, sketch, construction, trySolve, variables, analysis, trimThisFillet, bounds]);

  /** The first curve clicked with Fillet, waiting for the second. */
  const [filletFirst, setFilletFirst] = useState<CurvePick | null>(null);
  useEffect(() => setFilletFirst(null), [tool]);
  /** Opens the radius box for a fillet between two curves. */
  const startCurveFillet = (picks: [CurvePick, CurvePick], cornerId?: string) => {
    const gap = Math.hypot(picks[0].at[0] - picks[1].at[0], picks[0].at[1] - picks[1].at[1]);
    // The box opens with a radius that fits: the last one used, else a guess grown until an arc
    // of that size touches both (two lobes far apart need a large notch).
    const fits = (x: number) => filletCurves(sketch, picks[0], picks[1], x, { corner: cornerId }).ok;
    let r = lastRadius.current && fits(lastRadius.current) ? lastRadius.current : Math.max(0.01, niceFloor(gap / 4));
    for (let k = 0; k < 40 && !fits(r); k++) r *= 1.25;
    if (fits(r)) r = fits(niceFloor(r * 1.1)) ? niceFloor(r * 1.1) : r;
    setFilletFirst(null);
    setFillet({ corner: `curves:${picks[0].id}:${picks[1].id}`, curves: picks, cornerId, text: sketchLengthText(r), dragging: false, from: { x: 0, y: 0 }, moved: false });
  };

  const defaultRadius = (c: Corner) => {
    const last = lastRadius.current;
    if (last && last < c.maxRadius * 0.9) return last;
    return Math.max(0.01, niceFloor(c.maxRadius * 0.2));
  };

  // Drag to size: the radius snaps to a step that suits the zoom.
  const snapRadius = (r: number) => {
    const step = niceFloor(Math.max(ctx.worldPerPixel() * 2, 0.01));
    return Math.max(step, Math.round(r / step) * step);
  };

  const applyFillet = () => {
    const p = filletPreview;
    if (!fillet || !p || p.error !== null) return;
    if (fillet.chamfer) lastChamfer.current = { mode: fillet.chamfer.mode, text: fillet.text, text2: fillet.chamfer.text2 };
    else lastRadius.current = p.r;
    commit(p.result.sketch, [...construction, ...p.result.construction], fillet.chamfer ? "Chamfer" : "Fillet");
    // The two curves were selected only to show the picks.
    if (fillet.curves || fillet.pair) setSelected(new Set());
    setFillet(null);
    // The tool stays on for the next corner, as Trim does; Esc leaves it.
    focusCanvas();
  };

  // ------------------------------------------------------------- mirror

  const mirrorPreview = useMemo(() => {
    if (!mirrorEdit) return null;
    if (!mirrorEdit.axis) return { problem: "Select the mirror line first.", failed: false, result: null };
    if (!mirrorEdit.entities.length) return { problem: "Select the entities to mirror.", failed: false, result: null };
    const m = mirror(sketch, mirrorEdit.entities, mirrorEdit.axis);
    if (!m) return { problem: "Nothing to mirror: click entities other than the mirror line, or drag a window round them.", failed: false, result: null };
    // Validate the solve: a copy that cannot be solved is shown, but not applied.
    const r = trySolve(m.sketch);
    if (!r) return { problem: "The mirrored copy can't be solved with the sketch's constraints, so it can't be added.", failed: true, result: m };
    if (r.status === "conflicting") {
      return { problem: `The mirrored copy conflicts with ${plural(r.unsatisfied.length, "constraint", "constraints")} of the sketch.`, failed: true, result: m };
    }
    return { problem: null, failed: false, result: m };
  }, [mirrorEdit, sketch, trySolve]);

  const openMirror = () => {
    const ids = [...selected].filter((id) => sketch.entities.some((e) => e.id === id));
    const lines = ids.filter((id) => sketch.entities.find((e) => e.id === id)?.type === "line");
    // As before the panel existed: the line picked last is the mirror line.
    const axis = lines.at(-1) ?? null;
    const entities = ids.filter((id) => id !== axis);
    setToolState("select");
    setClicks([]);
    setDimPicks([]);
    setDimEdit(null);
    setFillet(null);
    setHud(null);
    setMirrorEdit({ axis, entities, field: axis ? "entities" : "axis" });
  };

  /** Edit point: opens the panel on `id` (the selected point by default), or with `x` and `y` applies them at once. */
  const openPointEdit = (id?: string, x?: string, y?: string) => {
    const pid = id ?? editablePoint;
    if (!pid || !sketch.points.some((q) => q.id === pid)) return;
    const texts = pointCoordTexts(sketch, pid, sketchCoordText);
    const edit: PointEdit = { id: pid, x: x ?? texts.x, y: y ?? texts.y };
    setClicks([]);
    setDimPicks([]);
    setDimEdit(null);
    setHud(null);
    if (x != null && y != null) return applyPointEdit(edit);
    setPointEdit(edit);
  };

  const applyPointEdit = (edit: PointEdit | null = pointEdit) => {
    if (!edit) return;
    const px = parseValue(edit.x, "length"), py = parseValue(edit.y, "length");
    if ("error" in px) return setPointEdit({ ...edit, error: { field: "x", text: px.error } });
    if ("error" in py) return setPointEdit({ ...edit, error: { field: "y", text: py.error } });
    const next = setPointCoords(sketch, edit.id, { value: px.value, expr: px.expr }, { value: py.value, expr: py.expr });
    const verdict = trySolve(next);
    if (!verdict || (verdict.status === "conflicting" && analysis.status !== "conflicting")) {
      return setPointEdit({ ...edit, error: { field: "both", text: "Other constraints hold this point elsewhere. Remove the ones that tie it down, then try again." } });
    }
    commit(next, construction, "Edit point");
    setPointEdit(null);
    focusCanvas();
  };

  const closeMirror = () => {
    setMirrorEdit(null);
    focusCanvas();
  };

  const pickForMirror = (id: string) => {
    const m = mirrorEdit;
    const e = sketch.entities.find((x) => x.id === id);
    if (!m || !e) return;
    if (m.field === "axis") {
      if (e.type !== "line") return hint("The mirror line must be a line.");
      setMirrorEdit({ axis: id, entities: m.entities.filter((x) => x !== id), field: "entities" });
      return;
    }
    if (id === m.axis) return;
    setMirrorEdit({ ...m, entities: m.entities.includes(id) ? m.entities.filter((x) => x !== id) : [...m.entities, id] });
  };

  const applyMirror = () => {
    const p = mirrorPreview;
    if (!p?.result || p.problem) return;
    const cons = new Set(construction);
    for (const c of p.result.copies) if (construction.has(c.from)) cons.add(c.id);
    commit(p.result.sketch, cons, "Mirror");
    setMirrorEdit(null);
    setSelected(new Set());
    setToolState("select");
    focusCanvas();
  };

  // Sketch settings › Project the face's edges (feat/sketch-depth): a new sketch on a face starts with that
  // face's edges as linked construction (the kernel follows them), in one undo step.
  const autoProjected = useRef(false);
  useEffect(() => {
    if (autoProjected.current || !isNew || !adv.prefs.autoProject || !references?.edges.length || !isEmptySketch(withoutRefs(sketch))) return;
    autoProjected.current = true;
    const curves = references.edges.flatMap((e) => {
      const c = classifyProjected(e.pts);
      return c ? [{ ...c, ref: e.ref }] : [];
    });
    if (!curves.length) return;
    const r = addProjectedToSketch(sketch, construction, curves);
    if (!r.added) return;
    commit(r.sketch, [...r.construction], "Project the face's edges");
    toast({ title: "Projected the face's edges", description: `${r.added} edge${r.added === 1 ? "" : "s"} as construction, linked to the face` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [references]);

  // ------------------------------------------------------------- leaving the sketch

  const isChanged = () => baseline.current == null || keyOf(sketch, construction) !== baseline.current;
  // A new sketch that started empty has nothing to keep when its edits are discarded.
  const removesFeature = isNew && isEmptySketch(asSketch(initial));

  const restoreCamera = () => {
    if (cameraBefore) getActiveViewport()?.setCamera(cameraBefore, true);
  };

  const doFinish = () => {
    setExitOpen(false);
    // The view stays on the sketch just drawn (book survey 3da-01): its regions are where the user last saw them,
    // ready to be clicked for Extrude or Revolve. Cancel goes back to the view from before.
    // A new sketch finished with nothing in it is not kept (F2): it would only clutter the tree.
    if (isNew && isEmptySketch(withoutRefs(sketch))) return onCancel({ deleteFeature: true });
    // Auto-constrain on finish (Sketch settings): what the drawing shows but does not hold, solver-checked.
    const fin = adv.beforeFinish(sketch, construction);
    // What is stored is what the editor shows: a step before storing that loses geometry is refused, not saved.
    if (fin.sketch.entities.length < sketch.entities.length) return hint("The sketch was not finished", "Finishing would have dropped geometry from it. It is still open, as drawn.");
    if (fin.note) toast({ title: "Finished", description: fin.note });
    // An outline left open finishes (paths and helpers are open on purpose), but never silently.
    const open = openChainEnds(fin.sketch, construction);
    if (open.length)
      toast({
        title: `${name} has an open outline`,
        description: `${plural(open.length, "open end", "open ends")}: that outline makes no region to extrude. Edit the sketch and type the chain's start point again to close it, or tie the ends with Loose ends (${formatShortcut("Alt+L")}).`,
        tone: "warning",
      });
    onFinish(stripTransient(fin.sketch), [...construction]);
  };

  const doCancel = () => {
    setExitOpen(false);
    restoreCamera();
    onCancel({ deleteFeature: removesFeature });
  };

  const requestFinish = async () => {
    if (analysis.status === "conflicting") {
      const n = analysis.unsatisfied.length;
      const ok = await confirmDialog({
        title: "Finish with conflicting constraints?",
        description: `${plural(n, "constraint", "constraints")} can't be satisfied, so ${name} may not match its dimensions.`,
        confirmLabel: "Finish anyway",
        cancelLabel: "Keep editing",
      });
      if (!ok) return;
    }
    doFinish();
  };

  const requestCancel = async () => {
    if (isChanged()) {
      const ok = await confirmDialog({
        title: `Discard changes to ${name}?`,
        description: "The edits you made since opening the sketch will be lost.",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        destructive: true,
      });
      if (!ok) return;
    }
    doCancel();
  };

  // A phone's Back leaves the sketch, not the design. What was drawn is asked about; while the question stands, Back is its own.
  useBackCloses(usePhone() && !exitOpen, () => (isChanged() ? setExitOpen(true) : doCancel()));

  /** Esc: back out exactly one level, ending with "Exit sketch?" (plan section 2.6). */
  const backOut = () => {
    // Measuring: Esc clears the picks, then returns to the tool that waited.
    if (measuring) {
      if (measurePicks > 0 && onMeasureClear) return onMeasureClear();
      return setMeasuring(false);
    }
    if (adv.backOut()) return;
    if (hud) return setHud(null);
    if (pointEdit) return setPointEdit(null);
    if (fillet) return setFillet(null);
    if (dimEdit) return setDimEdit(null);
    if (mirrorEdit) return closeMirror();
    if (dimPicks.length) return setDimPicks([]);
    if (clicks.length) return setClicks([]);
    // The Esc people press to end a chain that already closed itself: the chain is ended, so it
    // only says so, and the tool stays (3d-c-17). It must not start the climb to "Exit sketch?".
    if (Date.now() - chainClosedAt.current < 2000) {
      chainClosedAt.current = 0;
      setRefusal(`The profile closed itself · ${toolDef(tool)?.label ?? "The tool"} is still on · Esc again leaves it`);
      return;
    }
    if (tool !== "select") return setTool("select");
    if (selected.size || selectedConstraint != null) {
      setSelected(new Set());
      setSelectedConstraint(null);
      return;
    }
    // Nothing left to cancel. One more Esc soon after asks "Exit sketch?"; a single Esc only says
    // so, because people press Esc twice to be sure a tool has stopped, not to leave the sketch.
    // A quick double tap is that too (book survey 2d-a): only an Esc pressed after the hint could be read asks.
    const sinceRest = Date.now() - restEsc.current;
    if (sinceRest < ESC_DOUBLE_TAP_MS) return;
    if (sinceRest < 2500) {
      restEsc.current = 0;
      setExitOpen(true);
      return;
    }
    restEsc.current = Date.now();
    hint("Nothing to cancel", "Press Esc again to leave the sketch.");
  };
  /** When Esc last found nothing to cancel (backOut). */
  const restEsc = useRef(0);
  /** When a line chain last closed itself on its first point (placeClick). */
  const chainClosedAt = useRef(0);

  const midOperation = clicks.length > 0 || dimPicks.length > 0 || !!fillet || !!dimEdit || !!mirrorEdit || !!pointEdit || exitOpen || !!hud || adv.busy;

  // ------------------------------------------------------------- the shape in progress

  // Values typed with the pointer never on the canvas (a tool picked from the toolbar) still have
  // fields to go into: the step aims along +X from the last click, as the click tools do.
  const pointerPt = pointer?.plane ?? (hud ? aimWithoutPointer(clicks) : null);
  /** Where a shape typed before any click starts: the point under the pointer, else the origin. */
  const start: Click = pointer ? { id: pointer.snap, x: pointer.plane[0], y: pointer.plane[1], snap: pointer.inf?.snap ?? undefined } : spot(0, 0);
  const typed = useMemo((): { values: TypedValues; errors: Partial<Record<HudKey, string>>; exprs: Partial<Record<HudKey, string>>; coord: Coord | null } => {
    const values: TypedValues = {};
    const errors: Partial<Record<HudKey, string>> = {};
    const exprs: Partial<Record<HudKey, string>> = {};
    let coord: Coord | null = null;
    const num = (text: string, kind: "length" | "angle", key: HudKey) => {
      const p = parseValue(text, kind);
      if ("error" in p) {
        errors[key] = p.error;
        return null;
      }
      return { value: p.value, expr: p.expr };
    };
    for (const [k, text] of Object.entries(hud?.texts ?? {}) as [HudKey, string][]) {
      if (!text.trim()) continue;
      // `x, y`, `@dx, dy`, `r<θ` or `@r<θ` typed in any field places the point there (R5F-11).
      const ct = splitCoord(text);
      if (ct) {
        const a = num(ct.a, "length", k);
        const b = ct.b ? num(ct.b, ct.polar ? "angle" : "length", k) : { value: 0 };
        if (a && b) coord = ct.polar ? { rel: ct.rel, polar: true, r: a, deg: b } : { rel: ct.rel, polar: false, x: a, y: b };
        else if (!ct.b && !errors[k]) errors[k] = "Type both values: @dx, dy";
        continue;
      }
      const p = parseValue(text, k === "angle" || k === "sweep" ? "angle" : "length");
      if ("error" in p) errors[k] = p.error;
      else {
        // X and Y keep their sign: they are where the point goes, not a size. So do a rectangle's
        // width and height: a negative one goes left or down (rectCorner; p3-2d1 F2 lost it here).
        values[k] = k === "angle" || k === "x" || k === "y" || k === "width" || k === "height" ? p.value : Math.abs(p.value);
        if (p.expr) exprs[k] = p.expr;
      }
    }
    if (!coord && (values.x != null || values.y != null) && placesPoint(tool, clicks.length)) {
      const at = pointerPt ?? [0, 0];
      coord = { rel: false, polar: false, x: { value: values.x ?? at[0], expr: exprs.x }, y: { value: values.y ?? at[1], expr: exprs.y } };
    }
    return { values, errors, exprs, coord };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hud?.texts, variables, tool, clicks.length]);
  /** The point placed before, for relative input: the last click of the shape, else the last point drawn. */
  const lastPlaced = (): { pt: [number, number]; from: string | [number, number] } | null => {
    const c = clicks.at(-1);
    if (c) return { pt: [c.x, c.y], from: c.id ?? [c.x, c.y] };
    const p = lastPoint.current && sketch.points.find((q) => q.id === lastPoint.current);
    return p ? { pt: [p.x, p.y], from: p.id } : null;
  };
  const coordAt = typed.coord ? coordTarget(typed.coord, lastPlaced()?.pt ?? null) : null;
  // While values are typed, the shape shows at the typed size.
  const placing = placesPoint(tool, clicks.length);
  // Sizes typed before the first click: the shape starts at the typed X, Y, else where it always did.
  // `sizing`: the size fields lead (and stay put while one is emptied); `sized`: a size is typed, so Enter draws the shape.
  const sizing = sizedBeforeClick(tool, clicks.length);
  const sized = sizing && (TYPED[tool] ?? []).some((k) => typed.values[k] != null);
  const typedStart: Click = sizing && coordAt ? { ...spot(coordAt[0], coordAt[1]), typed: true } : start;
  const shapeClicks = hud && !clicks.length && (sizing || !placing) ? [typedStart] : clicks;
  const shapePointer = hud ? (sizing ? typedPointer(tool, clicks, pointerPt, typedStart, typed.values) : coordAt ?? (placing ? pointerPt : typedPointer(tool, clicks, pointerPt, start, typed.values))) : pointerPt;
  // Guides and the snap ring show only while the pointer itself places geometry.
  const inference = !hud && pointer?.inf ? pointer.inf : null;

  const preview = useMemo((): Pt[][] => {
    const m = shapePointer;
    if (!m || !shapeClicks.length) return [];
    const c0 = shapeClicks[0];
    switch (tool) {
      case "line": {
        const last = shapeClicks.at(-1)!;
        return [[[last.x, last.y], m]];
      }
      case "rect":
        return [[[c0.x, c0.y], [m[0], c0.y], m, [c0.x, m[1]], [c0.x, c0.y]]];
      case "circle":
        return [circlePolyline([c0.x, c0.y], Math.hypot(m[0] - c0.x, m[1] - c0.y))];
      case "arc": {
        if (shapeClicks.length === 1) return [[[c0.x, c0.y], m]];
        const s = shapeClicks[1];
        return [arcPolyline([c0.x, c0.y], [s.x, s.y], m)];
      }
      default:
        return [];
    }
  }, [shapePointer, shapeClicks, tool]);

  const readoutFields = useMemo(() => {
    const f = readout(tool, shapeClicks, shapePointer);
    // Sizes being typed before the first click: X and Y stay a Tab away, for where the shape starts.
    return hud && sizing ? [...f, ...xyFields(coordAt ?? [typedStart.x, typedStart.y], pointRole(tool, 0))] : f;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, shapeClicks, shapePointer, hud, sizing, coordAt?.[0], coordAt?.[1], typedStart.x, typedStart.y]);
  const temps = useMemo((): TempDim[] => {
    const t = tempDimensions(tool, shapeClicks, shapePointer);
    return t ? t.constraints.map((c) => ({ c, sketch: t.sketch })) : [];
  }, [tool, shapeClicks, shapePointer]);

  // ------------------------------------------------------------- what the canvas shows

  // The fillet being sized is drawn as it will be.
  const shown = filletPreview && filletPreview.error === null
    ? { sketch: filletPreview.result.sketch, construction: new Set([...construction, ...filletPreview.result.construction]), regions: filletPreview.regions }
    : { sketch, construction, regions };

  const mirrorCopies = useMemo(() => {
    const m = mirrorPreview?.result;
    if (!m) return [];
    const P = pointMap(m.sketch);
    return m.copies.map((c) => {
      const e = m.sketch.entities.find((x) => x.id === c.id);
      return e ? entityPolyline(e, P) : [];
    }).filter((p) => p.length > 1);
  }, [mirrorPreview]);

  // The piece a trim would remove, in red before the click (SK-15).
  const trimRemove = useMemo((): Pt[][] => {
    if (trimTrail) return [trimTrail];
    // A curve fillet shows in red what it will cut away, so the kept side is plain before Enter.
    if (fillet?.curves && filletPreview && filletPreview.error === null) return removedPieces(sketch, filletPreview.result.sketch, (e, P) => entityPolyline(e, P));
    if (tool !== "trim" || !hover || !pointer) return [];
    const piece = trimPiece(sketch, hover, pointer.raw);
    // Only a piece under the pointer: right after a trim the hover can still name the curve that
    // was cut, and its remaining piece, away from the pointer, must not look about to go.
    if (!piece || polyDistance(pointer.raw, piece.polyline) > ctx.worldPerPixel() * 12) return [];
    return [piece.polyline];
  }, [tool, hover, pointer, sketch, trimTrail, ctx, fillet?.curves, filletPreview]);

  // A hovered constraint symbol or dimension lights up what it ties together.
  const highlight = useMemo(() => {
    const c = hoverConstraint != null ? sketch.constraints[hoverConstraint] : undefined;
    return new Set(c ? constraintRefs(c) : []);
  }, [hoverConstraint, sketch]);

  const conflictIndices = useMemo(() => new Set(analysis.status === "conflicting" ? analysis.unsatisfied : []), [analysis]);
  const refused = useMemo(() => refusedConflict(sketch, dimEdit?.conflict ? dimOf(dimEdit) ?? null : null, dimEdit?.unsatisfied), [sketch, dimEdit]);

  const built = useMemo(
    () =>
      buildScene({
        frame,
        sketch: visibleSketch(shown.sketch, adv.hiddenConstruction),
        construction: shown.construction,
        regions: shown.regions,
        analysis: sceneAnalysis(analysis, adv.prefs),
        // While mirroring, the picked entities; while dimensioning, what the next dimension measures.
        selected: mirrorEdit ? new Set(mirrorEdit.entities) : tool === "dimension" && dimPicks.length ? new Set(dimPicks.map((p) => p.id)) : selected,
        // While mirroring, the axis stays lit as if hovered.
        hover: hover ?? mirrorEdit?.axis ?? null,
        highlight,
        conflicts: refused.refs,
        preview: [...preview, ...mirrorCopies, ...adv.preview],
        trimRemove,
        guides: inference?.guides,
        snap: inference?.snap ? inference.at : null,
        snapActive: !!inference?.snap && POINT_SNAPS.has(inference.snap.kind),
        origin: true,
        gridSpacing: adv.prefs.gridStep || null,
        lineWeight: adv.prefs.lineWeight,
      }),
    [frame, shown.sketch, shown.construction, shown.regions, analysis, mirrorEdit, selected, dimPicks, hover, highlight, preview, mirrorCopies, trimRemove, inference, refused, adv.preview, adv.hiddenConstruction, adv.prefs],
  );

  useEffect(() => {
    layer?.render(adv.prefs.grid ? built.scene : { ...built.scene, plane: { fill: true, grid: false } });
  }, [layer, built]);

  // The Dimension tool's preview follows the pointer (M3 task 12).
  const inferred = tool === "dimension" && dimPicks.length && pointerPt ? inferDimension(sketch, dimPicks, pointerPt) : null;
  const dimPreview = inferred && "c" in inferred && pointerPt ? withPlacedAt(withDimensionValue(inferred.c, measuredValue(sketch, inferred.c)), pointerPt) : null;

  const pendingDim = dimEdit?.target.kind === "new" ? dimEdit.target.c : null;
  // The pending label follows what is typed, once it reads as a value.
  const pendingShown = useMemo(() => {
    if (!pendingDim || !dimEdit) return null;
    const p = parseValue(dimEdit.text, pendingDim.type === "angle" ? "angle" : "length");
    return "error" in p ? pendingDim : withDimensionValue(pendingDim, pendingDim.type === "angle" ? p.value : Math.abs(p.value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDim, dimEdit?.text, variables]);

  // ------------------------------------------------------------- annotations

  const annotations = useRef<Annotations | null>(null);
  const annotHandlers = useRef<AnnotationHandlers | null>(null);
  annotHandlers.current = {
    // A click or double-click on a value edits it, whatever the tool (plan section 2.6).
    onEdit: (i, click) => {
      if (mirrorEdit) return;
      // Select: a drawn curve right under a value wins a single click (p3-2d1 F8: a small circle under
      // its Ø label); the value still opens on a double-click, or where no curve is under it.
      if (click && !click.double && tool === "select" && layer) {
        const pt = layer.planePoint(click);
        const hit = pt ? pick(pt) : null;
        if (hit?.kind === "entity" && !isRef(hit.id) && !construction.has(hit.id)) {
          setSelectedConstraint(null);
          setSelected((sel) => new Set([...(click.shift ? sel : []), hit.id]));
          return;
        }
      }
      openDimEditor(i);
    },
    onSelectGlyph: (i) => {
      setSelectedConstraint(i);
      setSelected(new Set());
    },
    onMoveText: (i, at, done) => {
      if (!done) {
        if (at) setTextDrag({ index: i, at });
        return;
      }
      setTextDrag(null);
      if (!at) return;
      const c = sketch.constraints[i];
      if (c) commit({ ...sketch, constraints: sketch.constraints.map((x, k) => (k === i ? withPlacedAt(x, at) : x)) }, construction, "Move dimension");
    },
    onContextMenu: (target, at) => openAnnotationMenu(target, at),
    onHoverGlyph: (i) => setHoverConstraint(i),
  };
  useEffect(() => {
    if (!overlay || !layer) return;
    const a = new Annotations(ctx, frame, overlay.annot, (e) => layer.planePoint(e), {
      onEdit: (i, click) => annotHandlers.current?.onEdit(i, click),
      onSelectGlyph: (i) => annotHandlers.current?.onSelectGlyph(i),
      onMoveText: (i, at, done) => annotHandlers.current?.onMoveText(i, at, done),
      onContextMenu: (t, at) => annotHandlers.current?.onContextMenu(t, at),
      onHoverGlyph: (i) => annotHandlers.current?.onHoverGlyph(i),
    });
    annotations.current = a;
    return () => {
      a.dispose();
      annotations.current = null;
    };
  }, [ctx, frame, overlay, layer]);

  useEffect(() => {
    annotations.current?.update({
      sketch: annotationSketch(shown.sketch),
      showGlyphs,
      selectedConstraint,
      conflicts: refused.indices.size ? new Set([...conflictIndices, ...refused.indices]) : conflictIndices,
      pendingConflict: !!dimEdit?.conflict,
      pending: pendingShown,
      preview: dimPreview,
      temp: temps,
      dragging: textDrag,
      origin: true,
      axisHover: hover,
      axisSelected: selected,
      inferred: dragHint ?? badge,
      coordFocus: showCoordDims ? null : coordFocus(),
    });
  });

  /** The points whose typed X and Y show (Annotations coordFocus): under the pointer or selected, with their curves' points. */
  const coordFocus = (): Set<string> => {
    const ids = new Set<string>(selected);
    if (hover) ids.add(hover);
    if (pointEdit) ids.add(pointEdit.id);
    const out = new Set<string>(ids);
    for (const e of sketch.entities) if (ids.has(e.id)) for (const q of entityPoints(e)) out.add(q);
    return out;
  };

  // ------------------------------------------------------------- picking

  const pick = (pt: Pt, regions = false): SketchHit =>
    hitTest(built, pt, { worldPerPixel: ctx.worldPerPixel(), regions, construction, points: sketch.points.map((p) => ({ id: p.id, at: [p.x, p.y] as Pt })) });
  const candidatesAt = (pt: Pt) => hitCandidates(built, pt, { worldPerPixel: ctx.worldPerPixel(), construction, points: sketch.points.map((p) => ({ id: p.id, at: [p.x, p.y] as Pt })) });
  /** Trim cuts curves only: a point under the pointer (the ends of a short arc between fins) never hides the curve (2d-c-05). */
  const trimPick = (pt: Pt): SketchHit => candidatesAt(pt).find((h) => h.kind === "entity") ?? null;
  /** The Dimension tool's pick at `pt`: the candidate Tab chose when the same ones are still under the pointer. */
  const dimensionPick = (pt: Pt): SketchHit => {
    const list = candidatesAt(pt);
    if (cands && sameCandidates(cands.list, list)) return cands.list[cands.i] ?? null;
    return list[0] ?? pick(pt, true);
  };

  /** Snapping for the active tool at `pt` (Shift turns it off, plan section 2.6). */
  const inferAt = (pt: Pt, shift: boolean): Inference | null => {
    const snapRadius = ctx.worldPerPixel() * (sketchPrefs().snapRadius ?? snapRadiusPx);
    if (tool === "select") {
      // Nothing is drawn from Select, so only the origin shows its ring.
      const i = infer(sketch, pt, { snapRadius, shift, references });
      return i.snap?.kind === "origin" ? { ...i, guides: [] } : null;
    }
    if (!DRAWING_TOOLS.has(tool)) return null;
    const last = clicks.at(-1) ?? adv.last;
    return infer(sketch, pt, { from: last ? [last.x, last.y] : null, snapRadius, shift, references });
  };

  /**
   * `inferAt`, plus what a line being drawn relates to (lineInference.ts), a
   * circle as large as another, and the curve under the pointer, with the
   * guides as short segments. The settings' snap radius and automatic
   * constraints decide what is offered.
   */
  const inferFor = (pt: Pt, shift: boolean): Inference | null => {
    const last = clicks.at(-1) ?? null;
    const p = sketchPrefs();
    const radius = ctx.worldPerPixel() * (p.snapRadius ?? snapRadiusPx);
    let inf = inferAt(pt, shift);
    if (!shift) {
      if (tool === "line") inf = inferLine(sketch, last, pt, inf, radius, { tangent: p.autoTangent, parallel: p.autoParallel, equal: p.autoEqual });
      const rim = tool === "circle" && clicks.length === 1;
      if (rim && p.autoEqual) inf = inferCircleRim(sketch, clicks[0], pt, inf, radius);
      // A circle's rim follows the pointer: only a point under it joins (drawCircle's `through`).
      if (DRAWING_TOOLS.has(tool) && !rim) inf = preferCurve(inf, curveSnap(sketch, pt, radius), pt, { sketch, radius, from: last ? [last.x, last.y] : null });
    }
    return inf && { ...inf, guides: guideSegments(sketch, inf, last && [last.x, last.y], ctx.worldPerPixel() * 16) };
  };

  /** The click record for a press at `pt`: inference first, then an existing point, then a curve it lies on. */
  const clickAt = (pt: Pt, hit: SketchHit, inf: Inference | null = null): Click => {
    if (inf?.snap) {
      const p = inf.snap.id ? pointMap(sketch).get(inf.snap.id) : undefined;
      if (p) return { id: p.id, x: p.x, y: p.y, snap: inf.snap };
      return { id: null, x: inf.at[0], y: inf.at[1], on: inf.snap.on, snap: inf.snap };
    }
    if (hit?.kind === "point") {
      const p = pointMap(sketch).get(hit.id);
      if (p) return { id: hit.id, x: p.x, y: p.y };
    }
    return { id: null, x: pt[0], y: pt[1], on: hit?.kind === "entity" ? hit.id : undefined };
  };

  /**
   * The pointer's badge: the constraints the next click adds, from drawing
   * it on a scratch copy (autoConstraints.ts), so a symbol shows only what
   * the click will really attach. Tools it can't draw show their inference.
   */
  const badge = ((): { at: Pt; kinds: ConstraintKind[] } | null => {
    if (hud || !pointer || !DRAWING_TOOLS.has(tool)) return null;
    if (!GLYPH_TOOLS.has(tool)) return inference?.snap ? { at: inference.at, kinds: inferenceGlyphs(inference) } : null;
    const click = filterClick(clickAt(pointer.raw, pointer.inf?.snap ? null : pick(pointer.raw), pointer.inf), false, gridSpacing);
    const kinds = clickGlyphs(tool, sketch, clicks, click, { autoHV: sketchPrefs().autoHV });
    return kinds.length ? { at: pointer.inf?.at ?? pointer.plane, kinds } : null;
  })();

  const canvasPx = (p: Pt) => {
    const w = toWorld(frame, p[0], p[1]);
    return ctx.project([w.x, w.y, w.z]);
  };
  // Where the +X and +Y labels go: 64 px out along the sketch's axes from its origin (re-read on camera changes).
  const axisEnds = (() => {
    const L = ctx.worldPerPixel() * 64;
    const o = canvasPx([0, 0]);
    if (!o.visible || !(L > 0)) return null;
    return { x: canvasPx([L, 0]), y: canvasPx([0, L]) };
  })();

  const pointOwners = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of sketch.entities) for (const p of entityPoints(e)) m.set(p, [...(m.get(p) ?? []), e.id]);
    return m;
  }, [sketch.entities]);
  const loosePoints = useMemo(() => {
    const used = new Set(sketch.entities.flatMap(entityPoints));
    return new Set(sketch.points.filter((p) => !used.has(p.id)).map((p) => p.id));
  }, [sketch]);

  const selectAll = () => {
    setTool("select");
    setSelected(new Set([...ownIds(sketch.entities.map((e) => e.id)), ...loosePoints]));
    setSelectedConstraint(null);
  };

  // ------------------------------------------------------------- editing helpers

  const deleteSelection = () => {
    if (selectedConstraint != null) {
      const label = constraintLabel(sketch.constraints[selectedConstraint]);
      commit({ ...sketch, constraints: sketch.constraints.filter((_, i) => i !== selectedConstraint) }, construction, `Delete ${label.toLowerCase()}`);
      setSelectedConstraint(null);
      return;
    }
    if (!selected.size) return hint("Select something to delete first.");
    if ([...selected].some(isRef)) return deleteIds(selected);
    let ents = sketch.entities.filter((e) => !selected.has(e.id));
    // Deleting a point deletes entities that use it.
    ents = ents.filter((e) => !entityPoints(e).some((p) => selected.has(p)));
    const usedPts = new Set(ents.flatMap(entityPoints));
    // Free points (never part of an entity) stay unless selected.
    const wasUsed = new Set(sketch.entities.flatMap(entityPoints));
    const keepPts = sketch.points.filter((p) => !selected.has(p.id) && (usedPts.has(p.id) || !wasUsed.has(p.id)));
    const alive = new Set([...keepPts.map((p) => p.id), ...ents.map((e) => e.id)]);
    const cons = sketch.constraints.filter((c) => constraintRefs(c).every((r) => alive.has(r)));
    commit({ points: keepPts, entities: ents, constraints: cons }, construction, "Delete");
    setSelected(new Set());
  };

  const deleteConstraint = (i: number) => {
    const c = sketch.constraints[i];
    if (!c) return;
    commit({ ...sketch, constraints: sketch.constraints.filter((_, k) => k !== i) }, construction, `Delete ${constraintLabel(c).toLowerCase()}`);
    setSelectedConstraint(null);
  };

  const selInfo = useMemo(() => selectionOf(sketch, selected), [selected, sketch]);
  const editablePoint = selected.size === 1 && sketch.points.some((q) => q.id === [...selected][0] && !isRef(q.id)) ? [...selected][0] : null;

  const toggleConstruction = (ids?: string[]) => {
    const ents = ids ? ids.filter((id) => sketch.entities.some((e) => e.id === id)) : selInfo.ents.map((e) => e.id);
    if (!ents.length) return hint("Select lines, circles or arcs first.");
    const n = new Set(construction);
    // All construction already: make them regular again; otherwise make them all construction.
    const allOn = ents.every((id) => n.has(id));
    for (const id of ents) {
      if (allOn) n.delete(id);
      else n.add(id);
    }
    commit(sketch, n, "Construction");
  };

  const closeProfile = (a: string, b: string) => {
    const P = pointMap(sketch);
    const pa = P.get(a), pb = P.get(b);
    if (!pa || !pb) return;
    commit(drawLine(sketch, { id: a, x: pa.x, y: pa.y }, { id: b, x: pb.x, y: pb.y }).sketch, construction, "Close the profile");
  };

  /** Dimension what is selected, in one step: the value box opens at once. */
  const dimensionSelection = (ids = [...selected]) => {
    const picks: DimPick[] = ids
      .map((id): DimPick | null => (sketch.points.some((p) => p.id === id) ? { kind: "point", id } : sketch.entities.some((e) => e.id === id) ? { kind: "entity", id } : null))
      .filter((p): p is DimPick => !!p)
      .slice(0, 2);
    const r = picks.length ? inferDimension(sketch, picks, centreOf(sketch, ids) ?? [0, 0]) : null;
    // Two points measure across, up or along depending on where the value goes: the pointer
    // places it, as with the Dimension tool; Enter places it between them (F8).
    if (r && "c" in r && picks.length === 2 && (r.c.type === "distance" || r.c.type === "h_distance" || r.c.type === "v_distance")) {
      setToolState("dimension");
      setSelected(new Set());
      setClicks([]);
      setDimPicks(picks);
      return;
    }
    if (r && "c" in r) return dimensionNow(r.c);
    setTool("dimension");
    if (r && "error" in r) hint("This selection can't be dimensioned", r.error);
  };

  /** A dimension of the selection, its value box open at once (the palette's Length, Angle, Radius, Diameter). */
  const dimensionNow = (c: SConstraint) => {
    setToolState("dimension");
    setSelected(new Set());
    startDimension(c, null);
  };

  const runSuggestion = (s: Suggestion) => {
    switch (s.action.kind) {
      case "constraint":
        if (addConstraints(s.action.make, s.label)) setSelected(new Set());
        return;
      case "dimension":
        if (selected.size) return dimensionSelection();
        return setTool("dimension");
      case "close-profile":
        return closeProfile(s.action.a, s.action.b);
    }
  };

  const normalTo = () => getActiveViewport()?.lookAtPlane(frame.origin, frame.n, frame.y);
  const help = () => openHelp("tool:sketch");

  // ------------------------------------------------------------- context menus (UX-B)

  const sugg = useMemo(() => suggestions({ sketch, construction, selection: selInfo, analysis }), [sketch, construction, selInfo, analysis]);
  // Over-defined: the constraint whose removal clears it, found by solving without each in turn (newest first).
  const culprit = useMemo(() => {
    if (analysis.status !== "conflicting" && analysis.status !== "redundant") return null;
    // Trials go through trySolve, so their degrees of freedom compare with its own count for the sketch.
    const base = analysis.status === "redundant" ? trySolve(sketch) : null;
    return conflictCulprit(sketch, { ...analysis, dof: base?.dof ?? analysis.dof }, (s) => trySolve(s) ?? { status: "conflicting", dof: -1 });
  }, [sketch, analysis, trySolve]);

  /** What the sketch's commands are asked about (C4 CommandContext): the selection and how defined the sketch is. */
  const commandCtx = useMemo(
    () => ({
      selection: [...selected].map((id) => ({ kind: sketch.points.some((p) => p.id === id) ? "sketch-point" : "sketch-curve", ref: id })),
      "sketch.dof": analysis.dof,
      "sketch.status": analysis.status,
    }),
    [selected, sketch, analysis],
  );
  // One list per context: every command's suggest() asks with the same object.
  const suggestCache = useRef(new WeakMap<object, Suggestion[]>());
  const suggestionsFor = (c: { selection?: readonly { ref?: string }[] }): Suggestion[] => {
    if (c === commandCtx) return sugg;
    const hit = suggestCache.current.get(c);
    if (hit) return hit;
    const ids = (c.selection ?? []).map((x) => x.ref).filter((r): r is string => typeof r === "string");
    const out = suggestions({ sketch, construction, selection: selectionOf(sketch, ids), analysis });
    suggestCache.current.set(c, out);
    return out;
  };
  const nextStep = useNextStep("sketch", commandCtx, [...selected].sort().join(","));

  const menuContext = (target: MenuTarget, sel: Set<string>): MenuContext => {
    const s = selectionOf(sketch, sel);
    const ids = [...sel];
    const picks = ids.slice(0, 2).map((id): DimPick => ({ kind: sketch.points.some((p) => p.id === id) ? "point" : "entity", id }));
    const dimable = picks.length > 0 && sel.size <= 2 && (() => {
      const r = inferDimension(sketch, picks, centreOf(sketch, ids) ?? [0, 0]);
      return !!r && "c" in r;
    })();
    const list = target.kind === "dimension" || target.kind === "glyph" ? [] : suggestions({ sketch, construction, selection: s, analysis });
    return {
      target,
      ids,
      suggestions: rankedSuggestions(list, ids),
      constraints: constraintOptions(sketch, s),
      isConstruction: s.ents.length > 0 && s.ents.every((e) => construction.has(e.id)),
      canDimension: dimable,
      help,
      extra: adv.menuItems(target, ids),
    };
  };

  const selectConstrained = (i: number) => {
    const c = sketch.constraints[i];
    if (!c) return;
    setTool("select");
    setSelectedConstraint(null);
    setSelected(new Set(constraintRefs(c)));
  };

  const selectRegionBoundary = (id: string) => {
    const r = regions.find((x) => x.id === id);
    if (!r) return;
    setTool("select");
    setSelected(new Set([...r.outer.segs, ...r.holes.flatMap((h) => h.segs)].map((sg) => sg.entity)));
  };

  const resetDimension = (i: number) => {
    const c = sketch.constraints[i];
    if (c && placedAt(c)) commit({ ...sketch, constraints: sketch.constraints.map((x, k) => (k === i ? withPlacedAt(x, null) : x)) }, construction, "Move dimension");
  };

  /** Deletes `ids` (entities and points) as one step: the context menu's Delete. */
  const deleteIds = (ids: Set<string>) => {
    // The origin and axes stay.
    ids = new Set(ownIds(ids));
    if (!ids.size) return;
    let ents = sketch.entities.filter((e) => !ids.has(e.id));
    ents = ents.filter((e) => !entityPoints(e).some((p) => ids.has(p)));
    const usedPts = new Set(ents.flatMap(entityPoints));
    const wasUsed = new Set(sketch.entities.flatMap(entityPoints));
    const keepPts = sketch.points.filter((p) => !ids.has(p.id) && (usedPts.has(p.id) || !wasUsed.has(p.id)));
    const alive = new Set([...keepPts.map((p) => p.id), ...ents.map((e) => e.id)]);
    const cons = sketch.constraints.filter((c) => constraintRefs(c).every((r) => alive.has(r)));
    commit({ points: keepPts, entities: ents, constraints: cons }, construction, ids.size > 1 ? `Delete ${ids.size} items` : "Delete");
    setSelected(new Set());
  };

  /**
   * Opens once the selection the right-click made has rendered: the items
   * run registered commands, whose enabled states read the selection.
   */
  const openMenu = (target: MenuTarget, at: { x: number; y: number }, sel: Set<string> = selected) => {
    const ctx0 = menuContext(target, sel);
    setTimeout(() => openContextMenuAt(at.x, at.y, sketchMenu(ctx0), { label: menuLabel(target) }), 0);
  };

  /** A right-click on the canvas at client point `at` (CAD convention: an unselected target is selected first). */
  const canvasMenu = (pt: Pt, at: { x: number; y: number }) => {
    // In the middle of a step, a right-click backs out of it, as Esc does: a menu there would only interrupt.
    if (clicks.length || dimPicks.length || hud || fillet || dimEdit || adv.busy) return backOut();
    if (mirrorEdit) return;
    const hit = pick(pt, true);
    if (hit && (hit.kind === "entity" || hit.kind === "point")) {
      let sel = selected;
      if (!sel.has(hit.id)) {
        sel = new Set([hit.id]);
        setTool("select");
        setSelected(sel);
        setSelectedConstraint(null);
      }
      const e = sketch.entities.find((x) => x.id === hit.id);
      return openMenu(hit.kind === "point" ? { kind: "point", id: hit.id } : { kind: "entity", id: hit.id, label: e ? entityLabel(e) : "Entity" }, at, sel);
    }
    if (hit?.kind === "region") {
      const r = regions.find((x) => x.id === hit.id);
      return openMenu({ kind: "region", id: hit.id, area: r?.area ?? 0 }, at, new Set());
    }
    openMenu({ kind: "canvas" }, at, selected);
  };

  const openAnnotationMenu = (t: AnnotationTarget, at: { x: number; y: number }) => {
    const c = sketch.constraints[t.index];
    if (!c) return;
    setSelectedConstraint(t.index);
    setSelected(new Set());
    if (t.kind === "dimension") openMenu({ kind: "dimension", index: t.index, label: `${dimensionName(c) ?? "Dimension"} ${formatDimensionValue(c, dimensionValue(c) ?? 0)}` }, at, new Set());
    else openMenu({ kind: "glyph", index: t.index, label: constraintLabel(c) }, at, new Set());
  };

  /** Shift+F10 or the ContextMenu key: the menu for the selection, at the selection; else for the canvas, at its middle. */
  const keyboardMenu = () => {
    const rect = ctx.dom.getBoundingClientRect();
    if (selectedConstraint != null) {
      const el = overlay?.annot.querySelector<HTMLElement>(`[data-index="${selectedConstraint}"]`);
      const r = el?.getBoundingClientRect();
      return openAnnotationMenu({ kind: dimensionValue(sketch.constraints[selectedConstraint]) != null ? "dimension" : "glyph", index: selectedConstraint }, r ? { x: r.left + r.width / 2, y: r.bottom } : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    }
    const b = selectionBox();
    if (b && selected.size) {
      const id = [...selected][0];
      const e = sketch.entities.find((x) => x.id === id);
      return openMenu(e ? { kind: "entity", id, label: entityLabel(e) } : { kind: "point", id }, { x: rect.left + (b.x0 + b.x1) / 2, y: rect.top + b.y1 });
    }
    openMenu({ kind: "canvas" }, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  };

  // ------------------------------------------------------------- pointer handling

  /** Over the view cube: the view's control, drawn in this canvas, not part of the sketch. */
  const overViewControls = (e: { clientX: number; clientY: number }) => !!ctx.overViewControls?.(e);

  /** The dimension value under the pointer, laid out by Annotations (canvas pixels), when values show. */
  const dimLabelAt = (e: { clientX: number; clientY: number }, peeksOnly = false): number | null => {
    const a = annotations.current;
    if (!a || !sketchPrefs().showDims) return null;
    const r = ctx.dom.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    for (const [key, b] of a.boxes) {
      if (peeksOnly && !a.peeks.has(key)) continue;
      const m = /^d(\d+)$/.exec(key);
      if (m && x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return Number(m[1]);
    }
    return null;
  };

  const abortPointerOps = () => {
    const d = drag.current;
    const stroke = trimStroke.current;
    drag.current = null;
    press.current = null;
    drawPress.current = null;
    trimStroke.current = null;
    setBox(null);
    setTrimTrail(null);
    setDragHint(null);
    if (fillet?.dragging) setFillet((f) => f && { ...f, dragging: false });
    if (d?.moved) {
      setSketch(recompute(d.before, construction));
    } else if (stroke?.changed) {
      const prevCons = new Set(stroke.beforeConstruction);
      setConstruction(prevCons);
      setSketch(recompute(stroke.before, prevCons));
    }
  };

  const onDown = (e: PointerEvent) => {
    const dom = ctx.dom;
    viewClick.current = false;
    palm.current.notePen(e, "down");
    if (isPen(e)) e.preventDefault();
    if (isTouch(e)) {
      touchIds.current.add(e.pointerId);
      // Two-finger pinch/pan always reaches viewport navigation cleanly without dropping stray sketch clicks.
      if (touchIds.current.size >= 2) {
        abortPointerOps();
        swallowClick.current = true;
        return;
      }
      // Palm rejection: ignore resting palm while Apple Pencil is hovering, down or just lifted.
      if (palm.current.isPalmTouch(e, touchIds.current.size)) {
        swallowClick.current = true;
        return;
      }
    }
    // A press on the view cube turns the view (Viewport.tsx); the tool, its
    // clicks and the rubber band stay as they were, under any tool.
    if (overViewControls(e)) {
      viewPress.current = e.pointerId;
      return;
    }
    viewPress.current = null;
    // Measuring: the press picks the model through the viewport; nothing reaches the sketch.
    if (measuring) return;
    if (e.button === 2) {
      rightDown.current = { x: e.clientX, y: e.clientY };
      return;
    }
    // Project picks the 3D model through the viewport; do not swallow the press.
    if (tool === "project" || tool === "pierce") return;
    if (e.button !== 0 || !layer) return;
    const pt = layer.planePoint(e);
    if (!pt) return;
    // A click while values are typed draws by the pointer instead.
    if (hud) setHud(null);
    // While the Mirror panel is open, picks fill its fields.
    if (mirrorEdit) {
      e.stopPropagation();
      const hit = pick(pt);
      // A press on the mirror line itself (it is under a window's start at a small zoom) boxes too.
      if (hit?.kind === "entity" && !isRef(hit.id) && hit.id !== mirrorEdit.axis) return pickForMirror(hit.id);
      // Axis first, then a window round what to mirror (p3-2d2: the axis had to be Shift-clicked last).
      if (mirrorEdit.field === "entities") {
        const r = dom.getBoundingClientRect();
        press.current = { x: e.clientX - r.left, y: e.clientY - r.top, shift: true, box: false };
        safeSetCapture(dom, e.pointerId);
      }
      return;
    }
    const hadFillet = !!fillet;
    if (fillet) {
      const corner = cornerAt(sketch, fillet.corner, skipFor(fillet));
      if (!fillet.chamfer && filletPreview?.corner && !("error" in corner) && nearFillet(corner, filletPreview.error === null ? filletPreview.r : null, pt, ctx.worldPerPixel() * 12)) {
        e.stopPropagation();
        setFillet({ ...fillet, dragging: true, from: { x: e.clientX, y: e.clientY }, moved: false });
        safeSetCapture(dom, e.pointerId);
        return;
      }
      // A press elsewhere leaves the fillet unapplied.
      setFillet(null);
    }
    // Likewise a dimension still waiting for its value.
    if (dimEdit) setDimEdit(null);
    const hit = pick(pt, true);
    // While a tool draws or modifies, labels let the press through (sketch.css data-armed): geometry
    // under a value wins; a value over empty canvas still opens its editor, as a click on it did.
    if (tool !== "select" && tool !== "dimension" && hit?.kind !== "point" && hit?.kind !== "entity" && !pointer?.inf?.snap) {
      const i = dimLabelAt(e);
      if (i != null) {
        e.stopPropagation();
        return openDimEditor(i);
      }
    }
    if (tool === "select") {
      if (hit?.kind === "point" && !isRef(hit.id)) {
        drag.current = { id: hit.id, moved: false, before: sketch };
        safeSetCapture(dom, e.pointerId);
        return;
      }
      // Empty space, a region, or the origin and its axes (they can't be moved, and a press near them
      // started nothing, p3-2d1 F6): a drag from here is a box selection; a click still picks them.
      if (!hit || hit.kind === "region" || isRef(hit.id)) {
        const r = dom.getBoundingClientRect();
        press.current = { x: e.clientX - r.left, y: e.clientY - r.top, shift: e.shiftKey || e.ctrlKey || e.metaKey, box: false };
        safeSetCapture(dom, e.pointerId);
      }
      return;
    }
    e.stopPropagation();
    const click = filterClick(clickAt(pt, hit?.kind === "region" ? null : hit, DRAWING_TOOLS.has(tool) ? filterInference(inferFor(pt, e.shiftKey), pt, e.shiftKey, gridSpacing) : null), e.shiftKey, gridSpacing);
    if (adv.owns(tool)) return adv.onDown(e, pt, hit?.kind === "region" ? null : hit, click);
    switch (tool) {
      case "point": {
        if (click.id) return;
        commitInferred(drawPoint(sketch, click), "Point");
        return;
      }
      case "trim": {
        // A click trims on release; a drag trims everything it crosses.
        trimStroke.current = new TrimStroke(sketch, construction, pt, { x: e.clientX, y: e.clientY });
        safeSetCapture(dom, e.pointerId);
        return;
      }
      case "fillet":
      case "chamfer": {
        const chamfer = tool === "chamfer";
        /** Opens the value box at corner `cid` (of `pair` when given); else why it can't. */
        const openCorner = (cid: string, pair?: [string, string]): string | null => {
          const corner = cornerAt(sketch, cid, skipFor({ corner: cid, pair }));
          if ("error" in corner) {
            if (chamfer) return corner.error.replace(/fillet/g, "chamfer").replace(/to round/g, "to cut");
            // A corner where a line meets an arc, or two arcs: rounded the same way, between the two curves.
            const picks = cornerPicks(sketch, cid, skipFor({ corner: cid, pair }));
            if (!picks) return corner.error;
            startCurveFillet(picks, cid);
            return null;
          }
          if (chamfer) {
            // The first distance runs along the line the click leans toward.
            const lean = (k: 0 | 1) => (pt[0] - corner.at[0]) * corner.dirs[k][0] + (pt[1] - corner.at[1]) * corner.dirs[k][1];
            const last = lastChamfer.current;
            const text = last?.text ?? sketchLengthText(Math.max(0.01, niceFloor(Math.min(...corner.lengths) * 0.2)));
            setFillet({
              corner: cid,
              pair,
              text,
              chamfer: { mode: last?.mode ?? "equal", text2: last?.text2 ?? text, first: corner.lines[lean(1) > lean(0) ? 1 : 0].id },
              dragging: false,
              from: { x: e.clientX, y: e.clientY },
              moved: false,
            });
            return null;
          }
          setFillet({ corner: cid, pair, text: sketchLengthText(defaultRadius(corner)), dragging: true, from: { x: e.clientX, y: e.clientY }, moved: false });
          safeSetCapture(dom, e.pointerId);
          return null;
        };
        const candidates = candidatesAt(pt);
        // The curve under the click, when a curve is what it means: always once the first curve is
        // picked, else when no corner opens there. A point's 10 px radius near a curve's end used
        // to cost a zoom for each curve fillet (survey 2D-08, 2D-12).
        // A drawn curve beats construction lying on it: a typed polar point leaves a construction
        // line from the origin along the drawn radial line, and picking that helper made the pair
        // with the arc an "exactly two lines" refusal at the corner they share (2d-34).
        const drawn = (h: SketchHit) => h?.kind === "entity" && !isRef(h.id) && !cornerSkip.has(h.id);
        const curve = (drawn(hit) ? hit : candidates.find(drawn)) ?? (hit?.kind === "entity" ? hit : candidates.find((h) => h.kind === "entity" && !isRef(h.id))) ?? null;
        const pickCurve = (id: string) => {
          // Two curves, one click each (lines, arcs, circles): the arc of radius R tangent to both.
          const pick: CurvePick = { id, at: pt };
          if (!filletFirst || filletFirst.id === id) {
            setFilletFirst(pick);
            setSelected(new Set([id]));
            return;
          }
          setSelected(new Set([filletFirst.id, id]));
          // Two curves that meet end to end are that corner: each keeps its far side, whichever
          // part of it was clicked (2d-c-09: picks near the corner used to keep the stubs).
          const shared = sharedEnd(sketch, filletFirst.id, id);
          setFilletFirst(null);
          if (shared) {
            const why = openCorner(shared, [filletFirst.id, id]);
            if (why) hint(why);
            return;
          }
          if (chamfer) return hint("A chamfer cuts the corner where two lines meet. Pick two lines that share an end, or click their corner.");
          startCurveFillet([filletFirst, pick]);
        };
        if (!hadFillet && curve && !isRef(curve.id) && (hit?.kind === "entity" || filletFirst)) return pickCurve(curve.id);
        if (hit?.kind !== "point") {
          // A press away from an open box only closes it.
          if (!hadFillet) hint(chamfer ? "Click a corner where two lines meet, or the two lines." : "Click a corner, or two curves to round between (lines, arcs or circles).");
          return;
        }
        // Every point under the click, not just the nearest: a corner another feature's point sits
        // on (an R5's centre) is still that corner (2d-c-08).
        const here = [...new Set(candidates.filter((h) => h.kind === "point").map((h) => filletPointFor(sketch, h.id)))];
        let why: string | null = null;
        for (const cid of here.length ? here : [filletPointFor(sketch, hit.id)]) {
          const w = openCorner(cid);
          if (w === null) return;
          why ??= w;
        }
        // No corner here, but a curve: the click starts a two-curve pick on it.
        if (!hadFillet && curve && !isRef(curve.id)) return pickCurve(curve.id);
        if (why) hint(why);
        return;
      }
      case "dimension": {
        // Alt-click: choose among what overlaps here (SolidWorks' "Select Other").
        const list = candidatesAt(pt);
        if (e.altKey && list.length > 1) {
          openContextMenuAt(e.clientX, e.clientY, [
            { kind: "header", title: "Pick which one" },
            ...list.map((h) => ({ label: hitLabel(sketch, h), onSelect: () => dimensionClick(h, pt) })),
          ], { label: "Select other" });
          return;
        }
        const chosen = dimensionPick(pt);
        dimensionClick(chosen?.kind === "region" ? null : chosen, pt);
        return;
      }
      case "line":
      case "rect":
      case "circle":
      case "arc":
        drawPress.current = !clicks.length && tool !== "arc" ? { x: e.clientX, y: e.clientY, tool } : null;
        placeClick(click);
        return;
    }
  };

  const onMove = (e: PointerEvent) => {
    if (!layer) return;
    palm.current.notePen(e, "move");
    if (isTouch(e) && (touchIds.current.size >= 2 || palm.current.isPalmTouch(e, touchIds.current.size))) return;
    // A cube press released outside the canvas sent no pointerup here.
    if (viewPress.current !== null && e.buttons === 0) viewPress.current = null;
    // A drag that began on the cube orbits; measuring, the shape under way stays where the pointer left it.
    if (viewPress.current !== null || measuring) return;
    if (!drag.current && !press.current && overViewControls(e)) {
      // Over the cube or the Views bar the spot is still on the plane: a shape under way takes its
      // side from it (a tangent arc's turn, an offset's side), unsnapped, rather than from wherever
      // the pointer left the open canvas (p3-3d2-07: a typed arc turned the wrong way).
      const pt = ((clicks.length || adv.last) && DRAWING_TOOLS.has(tool)) || tool === "offset" ? layer.planePoint(e) : null;
      if (pt) setPointer({ plane: pt, raw: pt, client: { x: e.clientX, y: e.clientY }, snap: null, inf: null });
      return;
    }
    const pr = press.current;
    if (pr) {
      const r = ctx.dom.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (!pr.box && Math.hypot(x - pr.x, y - pr.y) < DRAG_PX) return;
      pr.box = true;
      setBox({ x0: pr.x, y0: pr.y, x1: x, y1: y });
      return;
    }
    const pt = layer.planePoint(e);
    if (!pt) return;
    if (fillet?.dragging) {
      // A click does not resize: the pointer must travel a little first.
      if (!fillet.moved && Math.hypot(e.clientX - fillet.from.x, e.clientY - fillet.from.y) < DRAG_PX) return;
      const corner = cornerAt(sketch, fillet.corner, skipFor(fillet));
      if ("error" in corner) return;
      const text = sketchLengthText(snapRadius(radiusTowards(corner, pt)));
      setFillet((f) => f && { ...f, moved: true, text });
      return;
    }
    const stroke = trimStroke.current;
    if (stroke) {
      let changed = false;
      for (const sample of coalescedEvents(e)) {
        const spt = layer.planePoint(sample);
        if (spt && stroke.move(spt, { x: sample.clientX, y: sample.clientY })) changed = true;
      }
      if (changed) setSketch(stroke.sketch);
      if (stroke.moved) setTrimTrail(stroke.trail);
      return;
    }
    if (drag.current) {
      const d = drag.current;
      d.moved = true;
      // Over another point or a curve the point snaps to it, and joins it on release (Shift: no snapping).
      const p = sketchPrefs();
      const snapped = !e.shiftKey && p.autoCoincident ? dragSnap(sketch, d.id, pt, ctx.worldPerPixel() * (p.snapRadius ?? snapRadiusPx)) : null;
      d.join = snapped?.constraints;
      setDragHint(snapped ? { at: snapped.inf.at, kinds: [...new Set(snapped.constraints.map(constraintKind).filter((k): k is ConstraintKind => !!k))] } : null);
      const to: Pt = snapped ? snapped.inf.at : pt;
      // Rewrite any Fix on this point first: sketchDrag pins a temporary Fix, and
      // an old one at the previous coordinates fights the drag.
      const moved = relocatePoint(sketch, d.id, to[0], to[1]);
      try {
        const r = patternDrag(moved, d.id, to[0], to[1]) ?? local.sketchDrag<SolveResult>(moved, d.id, to[0], to[1], false);
        setSketch((s) => ({ ...s, points: r.sketch.points, entities: r.sketch.entities, constraints: r.sketch.constraints ?? s.constraints }));
      } catch {
        setSketch(moved);
      }
      return;
    }
    // Drawing tools snap by inference (points, origin, midpoints, alignments); the others to existing points.
    const hit = tool === "trim" ? trimPick(pt) : pick(pt, tool === "select");
    const inf = filterInference(inferFor(pt, e.shiftKey), pt, e.shiftKey, gridSpacing);
    const snapped = hit?.kind === "point" ? sketch.points.find((p) => p.id === hit.id) : null;
    const plane: Pt = inf && DRAWING_TOOLS.has(tool) ? inf.at : snapped ? [snapped.x, snapped.y] : pt;
    setPointer({ plane, raw: pt, client: { x: e.clientX, y: e.clientY }, snap: inf ? inf.snap?.id ?? null : snapped?.id ?? null, inf });
    if (tool === "dimension") {
      const list = candidatesAt(pt);
      const keep = cands && sameCandidates(cands.list, list) ? cands : null;
      const next = keep ?? (list.length ? { list, i: 0 } : null);
      if (next !== cands) setCands(next);
      setHover(next ? next.list[next.i].id : null);
      return;
    }
    if (cands) setCands(null);
    setHover(hit?.kind === "region" ? (tool === "select" ? hit.id : null) : hit?.id ?? null);
  };

  const onUp = (e: PointerEvent) => {
    const dom = ctx.dom;
    palm.current.notePen(e, "up");
    if (isTouch(e)) {
      const wasMulti = touchIds.current.size >= 2;
      touchIds.current.delete(e.pointerId);
      if (wasMulti || palm.current.isPalmTouch(e, touchIds.current.size + 1)) {
        safeReleaseCapture(dom, e.pointerId);
        swallowClick.current = true;
        return;
      }
    }
    if (viewPress.current !== null) {
      viewPress.current = null;
      // The click that follows is the cube's too.
      viewClick.current = true;
      return;
    }
    if (measuring) return;
    if (e.button === 2) {
      const d = rightDown.current;
      rightDown.current = null;
      // A right-drag orbits; only a click opens the menu.
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_PX || !layer) return;
      const pt = layer.planePoint(e);
      if (pt) canvasMenu(pt, { x: e.clientX, y: e.clientY });
      return;
    }
    safeReleaseCapture(dom, e.pointerId);
    const dp = drawPress.current;
    drawPress.current = null;
    if (dp && dp.tool === tool && clicks.length === 1 && layer && Math.hypot(e.clientX - dp.x, e.clientY - dp.y) >= DRAW_DRAG_PX) {
      // Press, drag, release: the release is the shape's second click, snapped like one. A dragged
      // line is one line, so the chain ends with it.
      const pt = layer.planePoint(e);
      if (!pt) return;
      const inf = filterInference(inferFor(pt, e.shiftKey), pt, e.shiftKey, gridSpacing);
      const click = filterClick(clickAt(pt, inf?.snap ? null : pick(pt), inf), e.shiftKey, gridSpacing);
      if (placeClick(click) && tool === "line") setClicks([]);
      return;
    }
    const pr = press.current;
    if (pr) {
      press.current = null;
      if (pr.box) {
        swallowClick.current = true;
        const b = box ?? { x0: pr.x, y0: pr.y, x1: pr.x, y1: pr.y };
        setBox(null);
        const ids = boxSelect(built, b, b.x1 >= b.x0 ? "window" : "crossing", canvasPx, loosePoints, pointOwners);
        if (mirrorEdit) {
          const ents = ids.filter((id) => id !== mirrorEdit.axis && !isRef(id) && sketch.entities.some((x) => x.id === id));
          setMirrorEdit({ ...mirrorEdit, entities: [...new Set([...mirrorEdit.entities, ...ents])] });
          return;
        }
        setSelectedConstraint(null);
        setSelected((sel) => (pr.shift ? new Set([...sel, ...ids]) : new Set(ids)));
      }
      return;
    }
    // The press that opened a value box also moved focus off it (to the
    // canvas's page); the value is for typing next, so focus it again, with
    // the value a drag just set selected.
    const input = islandInput.current;
    if (input && (document.activeElement !== input || fillet?.dragging)) {
      requestAnimationFrame(() => {
        input.focus({ preventScroll: true });
        input.select();
      });
    }
    if (fillet?.dragging) {
      setFillet((f) => f && { ...f, dragging: false });
      return;
    }
    const stroke = trimStroke.current;
    if (stroke) {
      trimStroke.current = null;
      setTrimTrail(null);
      if (stroke.moved) {
        if (!stroke.changed) return;
        // One undo step for the whole stroke, as a point drag is.
        const n = normalizeRefs(pruneInferred(stroke.before, stroke.sketch, trySolve), stroke.construction);
        setPast((p) => [...p.slice(-200), { sketch: stroke.before, construction: stroke.beforeConstruction, label: "Trim" }]);
        setFuture([]);
        setConstruction(new Set(n.construction));
        setSketch(recompute(n.sketch, new Set(n.construction)));
        return;
      }
      const pt = layer?.planePoint(e);
      const hit = pt ? trimPick(pt) : null;
      if (!pt || hit?.kind !== "entity") return;
      const r = trimClick(sketch, construction, hit.id, pt);
      // What was hovered is cut: the next move finds what is under the pointer now.
      if (r) {
        // A new end tied to a curve it only nearly touches (pinned tangent circles) would conflict:
        // that tie goes, as an inferred constraint does (autoConstraints.ts pruneInferred).
        commit(pruneInferred(sketch, r.sketch, trySolve), r.construction, "Trim");
        setHover(null);
      }
      else hint("The origin's axes can't be trimmed.");
      return;
    }
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragHint(null);
    if (d.moved) {
      const join = d.join ?? [];
      setPast((p) => [...p.slice(-200), { sketch: d.before, construction: [...construction], label: join.length ? "Move and join point" : "Move point" }]);
      setFuture([]);
      // Dropped on a point or a curve: it joins it, unless that would over-define the sketch.
      setSketch((s) => recompute(join.length ? pruneInferred(s, { ...s, constraints: [...s.constraints, ...join] }, trySolve) : s, construction));
    }
  };

  const onClick = (e: MouseEvent) => {
    if (viewClick.current) {
      viewClick.current = false;
      return;
    }
    if (measuring) return;
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    if (tool !== "select" || mirrorEdit || fillet || !layer) return;
    const pt = layer.planePoint(e);
    if (!pt) return;
    const hit = pick(pt, true);
    setSelectedConstraint(null);
    if (!hit || hit.kind === "region") {
      // A typed point's X or Y shown on hover lets clicks through (Annotations peeks); with no curve under it, the click was for the value.
      const i = dimLabelAt(e, true);
      if (i != null) return openDimEditor(i);
      if (!(e.shiftKey || e.ctrlKey || e.metaKey)) setSelected(new Set());
      return;
    }
    setSelected((sel) => {
      const n = new Set(e.shiftKey || e.ctrlKey || e.metaKey ? sel : []);
      if (n.has(hit.id)) n.delete(hit.id);
      else n.add(hit.id);
      return n;
    });
  };

  /** A double-click ends a line chain where it is (its second click placed the last line). */
  const onDblClick = (e: MouseEvent) => {
    if (measuring || overViewControls(e)) return;
    // A double-click on a point opens Edit point (its X and Y), as a dimension's opens its value.
    if (tool === "select" && layer) {
      const pt = layer.planePoint(e);
      const hit = pt ? pick(pt) : null;
      if (hit?.kind === "point" && !isRef(hit.id)) {
        e.stopPropagation();
        return openPointEdit(hit.id);
      }
      // A double-click on a curve takes everything joined to it end to end: a rectangle's four
      // sides, a slot's lines and arcs. Shift adds that outline to what is selected.
      if (hit?.kind === "entity" && !isRef(hit.id)) {
        e.stopPropagation();
        // Construction (a centre rectangle's diagonals) is not part of a drawn outline, nor the reverse.
        const skip = hiddenIds(sketch);
        for (const x of sketch.entities) if (construction.has(x.id) !== construction.has(hit.id)) skip.add(x.id);
        const chain = chainOf(sketch, hit.id, skip);
        setSelectedConstraint(null);
        setSelected((sel) => new Set([...(e.shiftKey || e.ctrlKey || e.metaKey ? sel : []), ...chain]));
        return;
      }
    }
    if (tool !== "line" || !clicks.length) return;
    e.stopPropagation();
    setClicks([]);
    setHud(null);
  };

  /** Shift pressed or released over the canvas: snapping turns off or on without waiting for the pointer to move. */
  const onShift = (down: boolean) => {
    if (!pointer || drag.current || press.current) return;
    const inf = filterInference(inferFor(pointer.raw, down), pointer.raw, down, gridSpacing);
    if (!inf && !pointer.inf) return;
    setPointer({ ...pointer, plane: inf && DRAWING_TOOLS.has(tool) ? inf.at : pointer.plane, snap: inf ? inf.snap?.id ?? null : pointer.snap, inf });
  };

  const onLeave = () => {
    // Hover never outlives the pointer (SK-20).
    setHover(null);
    // A shape under way keeps the last spot on the canvas: typed values off it (the pointer on a
    // panel, off screen) still take a tangent arc's turn or an offset's side from where it last
    // pointed, not from a fallback along +X (p3-3d2-07).
    if (!hud && !clicks.length && !adv.last && tool !== "offset") setPointer(null);
  };

  /**
   * A typed first point that starts with a function name (`sqrt(1600-625), 25`):
   * before the first click letters are tool shortcuts, so its first letter has
   * already run as one when the next arrive. A second letter that may still
   * spell a name waits (NAME_GAP_MS at most); a third that does (or `(` after
   * a function, an operator after `pi`) undoes the first letter's tool,
   * construction mode and measuring, and the whole run goes to the value box
   * (p3-2d2: Q had silently turned construction on for a typed arm).
   */
  type HeldKey = { key: string; code: string; shiftKey: boolean; target: EventTarget | null };
  const nameRunState = useRef<{ text: string; at: number; snap: { tool: Tool; cm: boolean; measuring: boolean }; held?: HeldKey; timer?: number; mid?: boolean } | null>(null);
  const replayedKeys = useRef(new WeakSet<Event>());
  const [typeAhead, setTypeAhead] = useState<{ tool: Tool; text: string; since: number } | null>(null);
  /** Key `k` once more, as if just pressed; rendered at once, so the next key meets the state it left. */
  const replayKey = (k: HeldKey) => {
    const ev = new KeyboardEvent("keydown", { key: k.key, code: k.code, shiftKey: k.shiftKey, bubbles: true, cancelable: true });
    replayedKeys.current.add(ev);
    const t = k.target as Node | null;
    flushSync(() => void (t && t.isConnected ? t : document.body).dispatchEvent(ev));
  };
  /** Ends a name run; a key it held back was a shortcut after all and runs now. */
  const endNameRun = () => {
    const r = nameRunState.current;
    nameRunState.current = null;
    if (!r) return;
    window.clearTimeout(r.timer);
    if (r.held) replayKey(r.held);
  };
  const firstPointWaits = () =>
    !measuring && !hud && DRAWING_TOOLS.has(tool) && (isAdvancedTool(tool) ? adv.typesFirstPoint : clicks.length === 0 && typedKeys(tool, 0).length > 0);
  /** True when the key was taken by a name run. */
  const onNameRunKey = (e: KeyboardEvent): boolean => {
    if (replayedKeys.current.has(e) || e.isComposing || e.defaultPrevented) return false;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1;
    if (typeAhead) {
      // The value box opens on the next render: keys typed until then are its text.
      if (!plain || Date.now() - typeAhead.since > 2000) return false;
      e.preventDefault();
      e.stopPropagation();
      setTypeAhead({ ...typeAhead, text: typeAhead.text + e.key });
      return true;
    }
    const now = performance.now();
    const r = nameRunState.current;
    if (r) {
      // After F mid-shape, a letter, digit or `(` straight after it was a word being typed (`floor(`, a variable).
      const step = !(plain && now - r.at <= NAME_GAP_MS) ? "none" : r.mid ? (/^[A-Za-z0-9_(.]$/.test(e.key) ? "type" : "none") : nameRun(r.text, e.key);
      if (step === "hold") {
        e.preventDefault();
        e.stopPropagation();
        r.text += e.key;
        r.at = now;
        r.held = { key: e.key, code: e.code, shiftKey: e.shiftKey, target: e.target };
        r.timer = window.setTimeout(endNameRun, NAME_GAP_MS);
        return true;
      }
      if (step === "type") {
        e.preventDefault();
        e.stopPropagation();
        window.clearTimeout(r.timer);
        nameRunState.current = null;
        if (getConstructionMode() !== r.snap.cm) setConstructionMode(r.snap.cm);
        if (measuring !== r.snap.measuring) setMeasuring(r.snap.measuring);
        if (tool !== r.snap.tool) setTool(r.snap.tool);
        setTypeAhead({ tool: r.snap.tool, text: r.text + e.key, since: Date.now() });
        return true;
      }
      if (r.held && plain) {
        // The held key runs first; this one after it, against the tool that key chose.
        e.preventDefault();
        e.stopPropagation();
        endNameRun();
        replayKey({ key: e.key, code: e.code, shiftKey: e.shiftKey, target: e.target });
        return true;
      }
      endNameRun();
    }
    const t = e.target as HTMLElement | null;
    const onCanvas = !t || t === document.body || !!t.closest?.(".sk-overlay, .viewport, .sketch-toolbar");
    if (plain && !e.repeat && onCanvas && beginsName(e.key) && firstPointWaits()) {
      nameRunState.current = { text: e.key, at: now, snap: { tool, cm: getConstructionMode(), measuring } };
    }
    // Mid-shape, letters type into the value box; Fit's key with the box still empty fits the view
    // instead (a chain running off the screen), unless more of a word follows at once.
    if (plain && !e.repeat && onCanvas && !hud && !measuring && DRAWING_TOOLS.has(tool) && (isAdvancedTool(tool) ? !!adv.last : clicks.length > 0)) {
      const cmd = registry.match(e, detectPlatform(), false);
      if (cmd?.id === "view.fit" && (!cmd.enabled || cmd.enabled())) {
        e.preventDefault();
        e.stopPropagation();
        cmd.run();
        nameRunState.current = { text: e.key, at: now, snap: { tool, cm: getConstructionMode(), measuring }, mid: true };
        return true;
      }
    }
    return false;
  };
  useEffect(() => {
    if (!typeAhead || tool !== typeAhead.tool) return;
    setTypeAhead(null);
    if (isAdvancedTool(tool)) {
      adv.startTyping(typeAhead.text);
      return;
    }
    const keys = typedKeys(tool, clicks.length);
    if (keys.length) setHud({ texts: { [keys[0]]: typeAhead.text }, focus: 0, error: null, at: pointer?.client ?? centreOfCanvas(ctx.dom) });
    // Only a new run opens the box; the rest is read when it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeAhead, tool]);
  useEffect(() => () => window.clearTimeout(nameRunState.current?.timer), []);

  /**
   * Keys for the readout (UX-E): with a drawing tool armed, a number starts
   * typing the shape's size and Tab its next value, before the app's
   * shortcuts see them, so they never leak to the header (usability R1).
   */
  const onKeyCapture = (e: KeyboardEvent) => {
    if (onNameRunKey(e)) return;
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    // Measuring: digits are not a shape's values; the tool takes them again after.
    if (measuring) return;
    if (hud || dimEdit || fillet || mirrorEdit || pointEdit || exitOpen) return;
    // A line chain under way: A goes on with a tangent arc from its end, then back to Line (a
    // polyline's Arc option). A variable starting with "a" is still typed as #a….
    if (tool === "line" && clicks.length > 1 && (e.key === "a" || e.key === "A") && !e.shiftKey) {
      const t0 = e.target as HTMLElement | null;
      if (!t0 || t0 === document.body || t0.closest?.(".sk-overlay, .viewport")) {
        const end = clicks.at(-1)!;
        chainStart.current = clicks[0];
        if (adv.continueWithArc(end)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
    }
    // Tab steps through what overlaps under the pointer; the pre-highlight follows (AutoCAD's selection cycling).
    if (tool === "dimension" && e.key === "Tab" && cands && cands.list.length > 1) {
      const t0 = e.target as HTMLElement | null;
      if (!t0?.closest?.("input, textarea, select, [role=dialog], [role=menu]")) {
        e.preventDefault();
        e.stopPropagation();
        const i = e.shiftKey ? (cands.i + cands.list.length - 1) % cands.list.length : cycleNext(cands.list, cands.i);
        setCands({ ...cands, i });
        setHover(cands.list[i].id);
        return;
      }
    }
    // A field has focus (a tool's Count or radius box sits inside the viewport): its keys are its own.
    if ((e.target as HTMLElement | null)?.closest?.(EDITABLE)) return;
    const keys = typedKeys(tool, clicks.length);
    // The tangent circle's radius, typed on the canvas, goes to its own field (useSketchDepth).
    if (!keys.length && adv.takesDigits) return;
    if (!keys.length) {
      // A value typed when nothing waits for one (the Dimension tool before its picks, Select):
      // it is caught here, so its digits never reach shortcuts and its Enter never finishes the sketch.
      const t0 = e.target as HTMLElement | null;
      const onCanvas0 = !t0 || t0 === document.body || !!t0.closest?.(".sk-overlay, .viewport");
      if (onCanvas0 && /^[0-9.]$/.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - strayTyping.current > 4000) {
          hint("Nothing is waiting for a value yet", tool === "dimension" ? "Pick what to dimension first; its value box opens then." : "Choose a tool first.");
        }
        strayTyping.current = Date.now();
      }
      return;
    }
    const t = e.target as HTMLElement | null;
    if (t?.closest?.("[role=dialog], [role=menu]")) return;
    const onCanvas = !t || t === document.body || !!t.closest?.(".sk-overlay, .viewport");
    const onTools = !!t?.closest?.(".sketch-toolbar");
    // Letters too once the shape is under way: a variable name, not a tool shortcut (F3).
    const digit = startsTyping(e, clicks.length > 0);
    const tab = e.key === "Tab" && !e.shiftKey && clicks.length > 0;
    if (!((digit && (onCanvas || onTools)) || (tab && onCanvas))) return;
    e.preventDefault();
    e.stopPropagation();
    const at = pointer?.client ?? centreOfCanvas(ctx.dom);
    setHud({ texts: digit ? { [keys[0]]: e.key } : {}, focus: 0, error: null, at });
  };

  /**
   * A click of a drawing tool (line, rectangle, circle, arc) at `click`: the
   * next step of the shape, or the shape itself once it has every click.
   * False when the click was too close to the last one to mean anything.
   */
  /** A drawn shape as one undo step, without the inferred constraints that would over-define the sketch. */
  const commitInferred = (next: Sketch, label: string) => commit(pruneInferred(sketch, next, trySolve), construction, label);

  const placeClick = (click: Click): boolean => {
    if (!clicks.length) {
      setClicks([click]);
      return true;
    }
    // Below this, two clicks are the same spot (a double click), not a shape.
    const tiny = ctx.worldPerPixel() * 2;
    switch (tool) {
      case "line": {
        const last = clicks.at(-1)!;
        if (Math.hypot(click.x - last.x, click.y - last.y) < tiny) return false;
        const r = drawLine(sketch, last, click, { infer: sketchPrefs().autoHV });
        const startId = clicks[0].id ?? r.start;
        commitInferred(r.sketch, "Line");
        // Back at the chain's first point: the loop is closed.
        const closed = !!click.id && click.id === startId;
        if (closed) chainClosedAt.current = Date.now();
        setClicks(closed ? [] : [{ ...clicks[0], id: startId }, { id: r.end, x: click.x, y: click.y }]);
        return true;
      }
      case "rect": {
        const c0 = clicks[0];
        if (Math.abs(click.x - c0.x) < tiny || Math.abs(click.y - c0.y) < tiny) return false;
        setClicks([]);
        commitInferred(drawRect(sketch, c0, click), "Rectangle");
        return true;
      }
      case "circle": {
        const c0 = clicks[0];
        const rad = Math.hypot(click.x - c0.x, click.y - c0.y);
        if (rad < tiny) return false;
        setClicks([]);
        // The second click only sets the radius; a point it lands on stays on the circle.
        commitInferred(drawCircle(sketch, c0, rad, { through: click.id, equal: click.snap?.equal }), "Circle");
        return true;
      }
      case "arc": {
        if (clicks.length < 2) {
          setClicks([...clicks, click]);
          return true;
        }
        const [c0, st] = clicks;
        if (Math.hypot(st.x - c0.x, st.y - c0.y) < tiny) return false;
        setClicks([]);
        // Typed centre and ends say one value too many: the centre's pins go last, so pruning drops one of them, not an end's (2db-03).
        const isC = (q: Pin) => Math.hypot(q.at[0] - c0.x, q.at[1] - c0.y) < 1e-9;
        pins.current = [...pins.current.filter((q) => !isC(q)), ...pins.current.filter(isC)];
        commitInferred(drawArc(sketch, c0, st, click), "Arc");
        return true;
      }
      default:
        return false;
    }
  };

  /** Enter while a shape is being drawn: the next click, at the pointer and whatever it snapped to. */
  const placeAtPointer = () => {
    if (tool === "dimension" && dimPicks.length === 2) {
      const at = pointer?.plane ?? centreOf(sketch, dimPicks.map((p) => p.id)) ?? [0, 0];
      const r = inferDimension(sketch, dimPicks, at);
      if (r && "c" in r) startDimension(r.c, pointer ? at : null);
      return;
    }
    if (!DRAWING_TOOLS.has(tool) || !clicks.length || !pointer) return;
    const inf = pointer.inf;
    placeClick(clickAt(pointer.raw, inf?.snap ? null : pick(pointer.raw), inf));
  };

  const commitTyped = () => {
    if (!hud) return;
    const keys = typedKeys(tool, clicks.length);
    const bad = keys.findIndex((k) => typed.errors[k]);
    if (bad >= 0) return setHud({ ...hud, focus: bad, error: typed.errors[keys[bad]] });
    if (typed.coord && coordAt && !sized) {
      // A typed coordinate: the click lands there, and driving dimensions keep the point there (R5F-11).
      const last = lastPlaced();
      // An existing point's spot means that point, as a click on it does: typing a chain's start closes
      // and ends it. Same rule and tolerance as the weld commit() applies to computed points.
      const at = pointNear(sketch, coordAt);
      const p = at ? pointMap(sketch).get(at) : undefined;
      if (!p) pins.current.push({ at: coordAt, coord: typed.coord, from: typed.coord.rel && last ? last.from : REF_ORIGIN });
      const click: Click = { ...(p ? { id: p.id, x: p.x, y: p.y } : spot(coordAt[0], coordAt[1])), typed: true };
      setHud(null);
      focusCanvas();
      if (tool === "point") commit(drawPoint(sketch, click), construction, "Point");
      // The arc's centre and start are collected; a typed end draws it (it used to be kept as a
      // fourth click while the arc followed the pointer).
      else if (tool === "arc" && clicks.length === 1) setClicks([...clicks, click]);
      else placeClick(click);
      return;
    }
    if (tool === "arc" && clicks.length === 2) {
      // A typed sweep ends the arc that many degrees counter-clockwise from its start.
      const sw = typed.values.sweep;
      if (!(sw != null && Math.abs(sw) > 1e-9 && Math.abs(sw) < 360)) return setHud({ ...hud, focus: 0, error: "Enter a sweep between 0 and 360 degrees, or the end point as x, y." });
      const [c0, st] = clicks;
      const a0 = Math.atan2(st.y - c0.y, st.x - c0.x) + (((sw % 360) + 360) % 360) * (Math.PI / 180);
      const R = Math.hypot(st.x - c0.x, st.y - c0.y);
      setHud(null);
      focusCanvas();
      placeClick(spot(c0.x + R * Math.cos(a0), c0.y + R * Math.sin(a0)));
      return;
    }
    if (tool === "arc") {
      // A typed radius places the arc's start at that distance, towards the pointer; the end is clicked next.
      const r = typed.values.radius;
      if (!(r != null && r > 1e-6)) return setHud({ ...hud, focus: 0, error: "Enter a radius greater than zero." });
      const at = typedPointer(tool, clicks, pointerPt, start, typed.values);
      if (at) setClicks([...clicks, spot(at[0], at[1])]);
      setHud(null);
      focusCanvas();
      return;
    }
    const r = typedShape(tool, sketch, clicks, pointerPt, typedStart, typed.values);
    if (!r.ok) return setHud({ ...hud, focus: Math.max(0, keys.indexOf(r.key)), error: r.error });
    if (sized && typed.coord && coordAt) {
      // Sizes and where the shape starts: the start is held at the typed coordinate, the sizes by their dimensions.
      const last = lastPlaced();
      pins.current.push({ at: coordAt, coord: typed.coord, from: typed.coord.rel && last ? last.from : REF_ORIGIN });
    }
    // A typed variable stays on its dimension, so the shape follows it (F3).
    commit(withTypedExprs(sketch, r.sketch, typed.values, typed.exprs), construction, r.label);
    setClicks(r.chain ? [r.chain.start, r.chain.end] : []);
    setHud(null);
    focusCanvas();
  };

  advActions.current = {
    commit, setTool, trySolve, hint, focusCanvas, parseValue, help,
    setSelected: (ids) => {
      setSelectedConstraint(null);
      setSelected(ids);
    },
    toggleConstruction, setHover,
    planePoint: (ev) => layer?.planePoint(ev) ?? null,
    pin: (p) => pins.current.push(p),
    resumeChain: (end) => {
      const start = chainStart.current;
      setTool("line");
      // The chain's first point, so a click back on it still closes the loop.
      setClicks(start ? [start, end] : [end]);
    },
  };

  const onPointerCancel = (e: PointerEvent) => {
    palm.current.notePen(e, "up");
    touchIds.current.delete(e.pointerId);
    safeReleaseCapture(ctx.dom, e.pointerId);
    if (viewPress.current === e.pointerId) viewPress.current = null;
    abortPointerOps();
  };

  // The listeners stay registered; each event runs this render's handlers.
  const handlers = useRef({ onDown, onMove, onUp, onPointerCancel, onClick, onDblClick, onLeave, onKeyCapture, onShift });
  handlers.current = { onDown, onMove, onUp, onPointerCancel, onClick, onDblClick, onLeave, onKeyCapture, onShift };
  useEffect(() => {
    if (!layer) return;
    const dom = ctx.dom;
    const down = (e: PointerEvent) => {
      // A key held back by a name run is a shortcut after all: it applies before the click does.
      if (nameRunState.current?.held) flushSync(() => endNameRun());
      handlers.current.onDown(e);
    };
    const move = (e: PointerEvent) => handlers.current.onMove(e);
    const up = (e: PointerEvent) => handlers.current.onUp(e);
    const cancel = (e: PointerEvent) => handlers.current.onPointerCancel(e);
    const click = (e: MouseEvent) => handlers.current.onClick(e);
    const leave = () => handlers.current.onLeave();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Shift" && !e.repeat) handlers.current.onShift(true);
      handlers.current.onKeyCapture(e);
    };
    const keyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") handlers.current.onShift(false);
    };
    const dbl = (e: MouseEvent) => handlers.current.onDblClick(e);
    const menu = (e: Event) => e.preventDefault();
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointerup", up);
    dom.addEventListener("pointercancel", cancel);
    dom.addEventListener("click", click);
    dom.addEventListener("dblclick", dbl);
    dom.addEventListener("pointerleave", leave);
    dom.addEventListener("contextmenu", menu);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", keyUp, true);
    return () => {
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointerup", up);
      dom.removeEventListener("pointercancel", cancel);
      dom.removeEventListener("click", click);
      dom.removeEventListener("dblclick", dbl);
      dom.removeEventListener("pointerleave", leave);
      dom.removeEventListener("contextmenu", menu);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", keyUp, true);
    };
  }, [ctx, layer]);

  // Every tool but Select places or picks at a spot: a crosshair shows exactly where (plan 4.7 M4 task 13).
  useEffect(() => {
    const el = ctx.dom;
    // Measuring picks the model, as selecting does: the plain pointer.
    el.style.cursor = tool === "select" || measuring ? "" : "crosshair";
    return () => {
      el.style.cursor = "";
    };
  }, [ctx, tool, measuring]);

  // ------------------------------------------------------------- the selection on screen

  /** The selection's box in canvas pixels, for the constraint bar and the keyboard menu. */
  const selectionBox = (): { x0: number; y0: number; x1: number; y1: number } | null => {
    if (!selected.size) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (p: Pt) => {
      const q = canvasPx(p);
      x0 = Math.min(x0, q.x);
      y0 = Math.min(y0, q.y);
      x1 = Math.max(x1, q.x);
      y1 = Math.max(y1, q.y);
    };
    const P = pointMap(sketch);
    for (const id of selected) {
      const poly = built.polylines.get(id);
      if (poly) for (let i = 0; i < poly.length; i += Math.max(1, Math.floor(poly.length / 24))) add(poly[i]);
      if (poly?.length) add(poly[poly.length - 1]);
      const p = P.get(id);
      if (p) add([p.x, p.y]);
    }
    return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
  };

  // The bar follows the camera.
  const [, setCameraTick] = useState(0);
  useEffect(() => ctx.onCameraChange(() => setCameraTick((n) => n + 1)), [ctx]);

  // ------------------------------------------------------------- commands (C4, UX-D)

  const undoLabel = past.at(-1)?.label ?? null;
  const redoLabel = future[0]?.label ?? null;

  const commandApi: SketchCommandApi = {
    tool,
    setTool,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undoLabel,
    redoLabel,
    undo,
    redo,
    backOut,
    midOperation,
    requestFinish: () => void requestFinish(),
    // Enter with nothing to place never finishes (2d-c-06). Right after a stray value it is that
    // value's Enter, which already had its hint.
    enterIdle: () => {
      if (Date.now() - strayTyping.current < 4000) return;
      hint("Nothing to place", `Enter never finishes the sketch: ${formatShortcut(effectiveShortcut("sketch.finish", "Mod+Enter") ?? "Mod+Enter")} or Finish sketch does.`);
    },
    canPlaceShape: ((DRAWING_TOOLS.has(tool) && clicks.length > 0 && !!pointer) || (tool === "dimension" && dimPicks.length === 2)) && !hud && !dimEdit && !fillet && !mirrorEdit,
    placeShape: () => void placeAtPointer(),
    requestCancel: () => void requestCancel(),
    openMirror,
    canMirror: sketch.entities.some((e) => e.type === "line"),
    toggleConstruction: (ids) => toggleConstruction(ids),
    canConstruction: selInfo.ents.length > 0,
    editablePoint,
    editPoint: openPointEdit,
    deleteSelection,
    canDelete: selected.size > 0 || selectedConstraint != null,
    selectAll,
    select: (ids) => {
      setTool("select");
      setSelectedConstraint(null);
      setSelected(new Set(ids.filter((id) => sketch.entities.some((e) => e.id === id) || sketch.points.some((p) => p.id === id))));
    },
    constraintOptions: (ids) => constraintOptions(sketch, selectionOf(sketch, ids ?? selected)),
    applyConstraint: (kind, ids) => {
      const o = constraintOptions(sketch, selectionOf(sketch, ids ?? selected)).find((x) => x.kind === kind);
      if (o) applyConstraint(o);
    },
    toggleGlyphs: () => setShowGlyphs((g) => !g),
    glyphsShown: showGlyphs,
    toggleMeasure: onMeasureMode ? toggleMeasure : undefined,
    measuring,
    normalTo,
    contextMenu: keyboardMenu,
    help,
    draw: (shape) => {
      const s0 = sketch;
      switch (shape.kind) {
        case "line":
          return commit(drawLine(s0, spot(...shape.from), spot(...shape.to), { length: shape.length }).sketch, construction, "Line");
        case "rect": {
          const far: Pt = [shape.corner[0] + shape.width, shape.corner[1] + shape.height];
          return commit(drawRect(s0, spot(...shape.corner), spot(...far), { width: Math.abs(shape.width), height: Math.abs(shape.height) }), construction, "Rectangle");
        }
        case "circle":
          return commit(drawCircle(s0, spot(...shape.center), shape.diameter / 2, { diameter: true }), construction, "Circle");
        case "arc":
          return commit(drawArc(s0, spot(...shape.center), spot(...shape.start), spot(...shape.end)), construction, "Arc");
        case "point":
          return commit(drawPoint(s0, spot(...shape.at)), construction, "Point");
      }
    },
    dimension: (ids, value) => {
      const picks: DimPick[] = ids.slice(0, 2).map((id) => ({ kind: sketch.points.some((p) => p.id === id) ? "point" : "entity", id }));
      const r = inferDimension(sketch, picks, centreOf(sketch, ids) ?? [0, 0]);
      if (!r || "error" in r) return hint("Those can't be dimensioned", r && "error" in r ? r.error : "Pick a line, a circle, two points or two lines.");
      if (value == null) return dimensionSelection(ids);
      const p = typeof value === "number" ? { value } : parseValue(value, r.c.type === "angle" ? "angle" : "length");
      if ("error" in p) return hint("That value can't be used", p.error);
      const c = withExpr(withDimensionValue(r.c, r.c.type === "angle" ? p.value : Math.abs(p.value)), "expr" in p ? p.expr : undefined);
      addConstraints([c], dimensionName(c) ?? "Dimension");
    },
    closeProfile,
    deleteIds: (ids) => deleteIds(new Set(ids)),
    selectedConstraint,
    isDimension: (i) => sketch.constraints[i] != null && dimensionValue(sketch.constraints[i]) != null,
    editDimension: openDimEditor,
    resetDimension,
    selectConstrained,
    deleteConstraint,
    selectRegionBoundary,
    hasSelection: selected.size > 0,
    suggestFor: (c) => suggestionsFor(c),
    trim: (id, at) => {
      const r = trimClick(sketch, construction, id, at);
      if (r) commit(r.sketch, r.construction, "Trim");
      else hint("That can't be trimmed", "Name a curve of the sketch.");
    },
  };
  useCommands("sketch", sketchCommands(commandApi), [undoLabel, redoLabel, midOperation, commandApi.canPlaceShape, tool, selected, selectedConstraint, showGlyphs, sketch.entities.length, sketch.constraints.length, analysis.dof]);
  // Registered after the session's own, so S3b's tool commands (with arguments) and Construction (with its mode) are the ones that run.
  useCommands("sketch", adv.commands, adv.commandDeps);

  // ------------------------------------------------------------- render

  const statusHint = (() => {
    if (measuring) {
      const back = tool === "select" ? "M or Esc stops measuring" : `M or Esc returns to ${toolDef(tool)?.label ?? "the tool"}${clicks.length ? ", where you left off" : ""}`;
      return measurePicks ? `Measure: click another edge, face or vertex for the distance and angle · Esc clears · ${back}` : `Measure: point at an edge, face or vertex of the model to read it · click two for the distance and angle · ${back}`;
    }
    if (hud) return readoutFields.length > 1 ? "Type the values · Tab next value · Enter draws · Esc stops typing" : "Type the value · Enter draws · Esc stops typing";
    if (fillet?.chamfer && filletPreview?.error) return `Chamfer can't be applied: ${filletPreview.error}`;
    if (fillet?.chamfer) return fillet.chamfer.mode === "equal" ? "Type the distance · Tab for a second distance, Tab again for an angle · Enter applies · Esc cancels" : `Type the ${fillet.chamfer.mode === "angle" ? "angle" : "second distance"} · Tab switches distance and angle · Shift+Tab back to the first distance · Enter applies`;
    if (fillet && filletPreview?.error) return `Fillet can't be applied: ${filletPreview.error}`;
    if (fillet) return fillet.curves ? "Type the radius · Enter applies · Esc cancels" : "Drag the arc or type the radius · Enter applies · Esc cancels";
    if (refusal) return refusal;
    if (tool === "fillet" && filletFirst) return "Fillet: click the second curve near where the arc should touch it · each curve keeps the side you click (two that share a corner keep their far sides)";
    if (tool === "chamfer" && filletFirst) return "Chamfer: click the second line of the corner";
    if (dimEdit) return "Type the value · Enter applies · Esc cancels";
    if (mirrorEdit) return mirrorEdit.field === "axis" ? "Mirror: click the line to mirror about" : "Mirror: click the entities to copy";
    if (adv.hint) return adv.hint;
    if (box) return box.x1 >= box.x0 ? "Window selection: takes what lies fully inside" : "Crossing selection: takes what the box touches";
    switch (tool) {
      case "dimension": {
        // Exactly what the next click takes, named, and how to take another overlapping one instead.
        const under = cands?.list[cands.i];
        const what = under ? `Picks ${hitLabel(sketch, under)}${cands!.list.length > 1 ? ` · ${cands!.list.length} here: Tab for the next, Alt-click to choose` : ""}` : null;
        if (dimPreview && !under) return "Click where the dimension goes (above or below measures across, beside measures up), or press Enter";
        if (dimPicks.length) return what ? `${what} · or click away to place` : "Click a second point or line, or click where the dimension goes";
        return what ?? toolDef("dimension").hint;
      }
      case "line":
        return withShift(clicks.length > 1 ? "Click the next point, or type a length · Tab angle · A: tangent arc · Esc or double-click ends the chain" : clicks.length ? "Click the next point, or type a length · Tab angle · Esc or double-click ends the chain" : toolDef("line").hint);
      case "rect":
        return withShift(clicks.length ? "Click the opposite corner, or type the width · Tab height" : toolDef("rect").hint);
      case "circle":
        return withShift(clicks.length ? "Click a point on the circle, or type the diameter" : toolDef("circle").hint);
      case "arc":
        return withShift(clicks.length === 0 ? toolDef("arc").hint : clicks.length === 1 ? "Arc: click the start point, or type the radius" : "Arc: click the end point (counter-clockwise)");
      case "point":
        return withShift(toolDef("point").hint);
      case "select": {
        if (isEmptySketch(sketch)) return "Choose a tool, or press L for a line";
        // What is selected, in words, and what can be done with it from here.
        const summary = selectionSummary(sketch, selected);
        return summary ? `${summary} · Del deletes · Esc clears · double-click a curve: its whole outline · Shift-click adds` : toolDef("select").hint;
      }
      default:
        return toolDef(tool).hint;
    }
  })();

  const entityRef = (id: string) => {
    const e = sketch.entities.find((x) => x.id === id);
    return { ref: id, label: e ? entityLabel(e) : id };
  };

  const constraintItems = (): MenuItem[] =>
    constraintOptions(sketch, selInfo).map((o) => ({
      id: `constraint:${o.kind}`,
      label: o.label,
      icon: o.icon,
      disabled: !o.ok,
      disabledReason: o.needs,
      onSelect: () => {
        applyConstraint(o);
        // Keys go to the sketch again, not the menu's button: D dimensions, Esc backs out (F9).
        // The menu puts focus back on its button once its close animation ends: take it from there.
        const root = overlay?.root;
        if (root) {
          const grab = (ev: FocusEvent) => {
            if ((ev.target as HTMLElement | null)?.closest?.("[role=toolbar]")) {
              done();
              root.focus({ preventScroll: true });
            }
          };
          const done = () => document.removeEventListener("focusin", grab, true);
          document.addEventListener("focusin", grab, true);
          window.setTimeout(done, 800);
        }
      },
    }));

  // The hosts are the Component's row and status bar (C3); until it passes them, the bars sit over its own (hostSlot.tsx).
  const dockedToolbar = useDockedRect(ctx.dom, ".studio-toolbar", !toolbarHost);
  const dockedStatus = useDockedRect(ctx.dom, ".studio-status", !statusHost);
  const toolbarHosted = !!toolbarHost || !!dockedToolbar;
  const statusHosted = !!statusHost || !!dockedStatus;

  const toolbar = (
    <SketchToolbar
      tool={tool}
      onTool={(t) => {
        setTool(t);
        if (mirrorEdit) setMirrorEdit(null);
      }}
      constraintItems={constraintItems}
      construction={{ enabled: selInfo.ents.length > 0, pressed: selInfo.ents.length > 0 && selInfo.ents.every((e) => construction.has(e.id)), run: () => toggleConstruction() }}
      mirror={{ active: !!mirrorEdit, run: () => (mirrorEdit ? closeMirror() : openMirror()) }}
      glyphs={{ shown: showGlyphs, toggle: () => setShowGlyphs((g) => !g) }}
      measure={onMeasureMode ? { active: measuring, run: toggleMeasure } : undefined}
      onFinish={() => void requestFinish()}
      onCancel={() => void requestCancel()}
      finishNote={analysis.status === "conflicting" ? "Some constraints conflict: Finish asks first" : null}
      className={toolbarHosted ? "sk-hosted" : "sk-floating"}
      decorate={adv.decorateToolbar}
      returnFocusTo={canvasEl}
    />
  );

  const status = (
    <SketchStatus
      analysis={analysis}
      empty={!sketch.entities.length && !sketch.points.length}
      hint={statusHint}
      regions={regions.length}
      grid={gridSpacing ? `Grid ${formatLength(gridSpacing, "mm", Number.isInteger(gridSpacing) ? 0 : undefined)}` : null}
      next={midOperation ? null : nextStep.suggestion}
      onDismissNext={nextStep.dismiss}
      onShowConflicts={() => {
        const i = analysis.unsatisfied[0];
        if (i == null) return;
        setTool("select");
        setSelected(new Set(constraintRefs(sketch.constraints[i])));
        setSelectedConstraint(i);
      }}
      culprit={culprit}
      onDropCulprit={() => culprit && deleteConstraint(culprit.index)}
      className={statusHosted ? "sk-hosted" : "sk-floating"}
    />
  );

  // The constraint bar: what applies to the selection, suggestions first (M2 task 8, UX-C).
  const barBox = tool === "select" && selected.size && !box && !dimEdit && !mirrorEdit && !fillet && !drag.current ? selectionBox() : null;
  const barActions = (): BarAction[] => {
    const out: BarAction[] = [];
    // The palette for this kind of selection (palette.ts); suggestions among it go first.
    const palette = paletteFor(sketch, selInfo);
    const offered = new Set(palette.flatMap((p) => (p.kind === "constraint" ? [p.option.kind] : [])));
    const seen = new Set<string>();
    for (const s of sugg) {
      if (s.action.kind !== "constraint" || !offered.has(s.action.constraint) || seen.has(s.action.constraint)) continue;
      seen.add(s.action.constraint);
      out.push({ id: s.id, label: s.label, icon: s.icon, description: s.description, suggested: true, run: () => runSuggestion(s) });
    }
    for (const p of palette) {
      if (p.kind === "constraint") {
        const o = p.option;
        if (!seen.has(o.kind)) out.push({ id: `constraint:${o.kind}`, label: o.label, icon: o.icon, description: o.needs, run: () => applyConstraint(o) });
        continue;
      }
      const c = p.c;
      out.push({
        id: `dimension:${p.dim ?? "inferred"}`,
        label: p.label,
        icon: p.dim ? DIM_ICONS[p.dim] : SketchDimension,
        description: `Add a ${p.label.toLowerCase()} dimension`,
        run: () => (p.dim ? dimensionNow(c) : dimensionSelection()),
      });
    }
    if (selInfo.ents.length) {
      const on = selInfo.ents.every((e) => construction.has(e.id));
      out.push({ id: "construction", label: on ? "Make regular geometry" : "Make construction", icon: SketchConstruction, pressed: on, description: "Construction geometry makes no profile", run: () => toggleConstruction() });
    }
    return out;
  };

  const canvasRect = ctx.dom.getBoundingClientRect();
  const ui = overlay?.ui;

  // The value boxes open at their geometry.
  const editedDim = dimEdit ? dimOf(dimEdit) : null;
  const dimAnchor = editedDim ? placedAt(editedDim) ?? annotations.current?.textPoint(editedDim, sketch) ?? null : null;
  const filletCornerShown = fillet && filletPreview?.anchor ? filletPreview.anchor : null;

  const hudFields = hud ? readoutFields.filter((f) => typedKeys(tool, clicks.length).includes(f.key)) : readoutFields;
  const showReadout = (!!pointer || !!hud) && readoutFields.length > 0 && !dimEdit && !fillet && !mirrorEdit && !box;

  return (
    <>
      <Slot host={toolbarHost} docked={dockedToolbar} className="sk-dock-toolbar" fallback={toolbar}>
        {toolbar}
      </Slot>
      <Slot host={statusHost} docked={dockedStatus} className="sk-dock-status" fallback={status}>
        {status}
      </Slot>

      {ui &&
        createPortal(
          <>
            <PlaneChip featureName={featureName ?? "Sketch"} planeLabel={planeLabel ?? null} onNormalTo={normalTo} />
            {axisEnds && (
              // The sketch's own +X and +Y at the ends of its axes: on a face seen from behind typed X goes
              // left, and the workbook run typed −80 where 80 was meant (usability run, Ex37, Ex57).
              <div className="sk-axis-labels" aria-hidden="true">
                <span className="sk-axis-label sk-axis-x num" style={{ left: axisEnds.x.x, top: axisEnds.x.y }}>+X</span>
                <span className="sk-axis-label sk-axis-y num" style={{ left: axisEnds.y.x, top: axisEnds.y.y }}>+Y</span>
              </div>
            )}
            {box && <div className={`sk-box${box.x1 < box.x0 ? " is-crossing" : ""}`} style={boxStyle(box)} aria-hidden="true" />}
            {barBox && (
              <ConstraintBar
                box={barBox}
                width={canvasRect.width}
                height={canvasRect.height}
                actions={barActions()}
                onDelete={deleteSelection}
              />
            )}
            {mirrorEdit && (
              <div className="sk-panel-area">
                <FloatingPanel
                  title={phrase("Mirror")}
                  icon={SketchMirror}
                  persistKey="sketch-mirror"
                  className="sk-mirror-panel"
                  width={288}
                  onDone={applyMirror}
                  onCancel={closeMirror}
                  doneDisabledReason={mirrorPreview?.problem ?? undefined}
                  onHelp={help}
                >
                  <MirrorForm
                    axis={mirrorEdit.axis ? entityRef(mirrorEdit.axis) : null}
                    entities={mirrorEdit.entities.map(entityRef)}
                    field={mirrorEdit.field}
                    entitiesId={MIRROR_ENTITIES_ID}
                    problem={mirrorPreview?.problem ?? null}
                    failed={!!mirrorPreview?.failed}
                    onField={(field) => setMirrorEdit((m) => m && { ...m, field })}
                    onRemove={(field, ref) => setMirrorEdit((m) => m && (field === "axis" ? { ...m, axis: null, field: "axis" } : { ...m, entities: m.entities.filter((x) => x !== ref) }))}
                    onChipHover={setHover}
                    onApply={applyMirror}
                    onCancel={closeMirror}
                  />
                </FloatingPanel>
              </div>
            )}
          </>,
          ui,
        )}

      {(showReadout || hud) && hudFields.length > 0 && (
        <Hud
          at={hud?.at ?? pointer?.client ?? centreOfCanvas(ctx.dom)}
          boundary={ctx.dom}
          fields={hudFields}
          texts={hud ? (Object.fromEntries(Object.entries(hud.texts)) as Record<string, string>) : null}
          focus={hud?.focus ?? 0}
          error={hud?.error}
          snap={snapLabel(inference?.snap)}
          onText={(key, text) => setHud((h) => h && { ...h, texts: { ...h.texts, [key]: text }, error: null })}
          onFocusField={(i) => setHud((h) => h && { ...h, focus: i })}
          onCommit={commitTyped}
          onCancel={() => {
            setHud(null);
            focusCanvas();
          }}
        />
      )}

      {dimEdit && editedDim && dimAnchor && (
        <ValueIsland
          key={dimEdit.target.kind === "new" ? `new:${JSON.stringify(dimEdit.target.c)}` : `edit:${dimEdit.target.index}`}
          ctx={ctx}
          frame={frame}
          at={dimAnchor}
          placement="below"
          className="dim-editor"
          caption={dimCaption(sketch, editedDim)}
          text={dimEdit.text}
          unit={editedDim.type === "angle" ? "°" : sketchUnits()}
          error={dimEdit.error}
          hint={exprOf(editedDim) ? `= ${formatDimensionValue(editedDim, dimensionValue(editedDim) ?? 0)} · Enter applies` : "Enter applies · Esc cancels"}
          action={dimEdit.conflict ? { label: "Keep anyway", run: () => applyDim(true) } : undefined}
          expression={describeDimText(dimEdit.text, variables, evalExpr, (v) => formatDimensionValue(editedDim, v))}
          onPickVariable={(v) => setDimEdit((d) => d && { ...d, text: completeVariable(d.text, v), error: undefined, conflict: false })}
          inputRef={islandInput}
          onChange={(text) => setDimEdit((d) => d && { ...d, text, error: undefined, conflict: false })}
          onApply={() => applyDim()}
          onCancel={() => {
            setDimEdit(null);
            setSelectedConstraint(null);
            focusCanvas();
          }}
        />
      )}

      {pointEdit && (() => {
        const q = sketch.points.find((p) => p.id === pointEdit.id);
        return q ? (
          <EditPointPanel
            ctx={ctx}
            frame={frame}
            at={[q.x, q.y]}
            title={hitLabel(sketch, { kind: "point", id: q.id })}
            edit={pointEdit}
            unit={sketchUnits()}
            onChange={setPointEdit}
            onApply={() => applyPointEdit()}
            onCancel={() => {
              setPointEdit(null);
              focusCanvas();
            }}
          />
        ) : null;
      })()}

      {fillet && filletCornerShown && (
        <ValueIsland
          key={fillet.corner}
          ctx={ctx}
          frame={frame}
          at={filletCornerShown.at}
          placement={awayFrom(ctx, frame, filletCornerShown)}
          className={fillet.chamfer ? "sk-fillet-box sk-chamfer-box" : "sk-fillet-box"}
          caption={fillet.chamfer ? (fillet.chamfer.mode === "equal" ? "Chamfer distance" : "First distance") : "Fillet radius"}
          text={fillet.text}
          unit={sketchUnits()}
          error={filletPreview?.error}
          hint={fillet.chamfer ? "Tab: a second distance or an angle · Enter applies" : fillet.curves ? "Type the radius · Enter applies" : "Drag the arc or type · Enter applies"}
          inputRef={islandInput}
          onChange={(text) => setFillet((f) => f && { ...f, text })}
          onApply={applyFillet}
          onTab={(shift) => {
            const ch = fillet.chamfer;
            if (!ch || shift) return false;
            if (ch.mode === "equal") setFillet((f) => (f?.chamfer ? { ...f, chamfer: { ...f.chamfer, mode: "two", text2: f.text } } : f));
            requestAnimationFrame(() => chamferField.current?.select());
            return true;
          }}
          extra={
            fillet.chamfer ? (
              <ChamferOptions
                chamfer={fillet.chamfer}
                first={fillet.text}
                fieldRef={chamferField}
                onChange={(chamfer) => {
                  setFillet((f) => f && { ...f, chamfer });
                  requestAnimationFrame(() => (chamfer.mode === "equal" ? islandInput.current : chamferField.current)?.select());
                }}
                onApply={applyFillet}
                onBack={() => islandInput.current?.select()}
                onCancel={() => {
                  setFillet(null);
                  focusCanvas();
                }}
              />
            ) : fillet.curves && !fillet.cornerId && fillet.curves.some((c) => sketch.entities.some((e) => e.id === c.id && (e.type === "circle" || e.type === "arc"))) ? (
              <Toggle
                size="sm"
                className="sk-island-option"
                label="Trim to blend"
                title={phrase("This fillet only: trim each circle back to the blends once the outline through it closes (the default is in Sketch settings)")}
                checked={trimThisFillet}
                onCheckedChange={(on) => {
                  setFilletTrim(on);
                  islandInput.current?.focus();
                }}
              />
            ) : undefined
          }
          onCancel={() => {
            setFillet(null);
            focusCanvas();
          }}
        />
      )}

      {adv.ui}

      <ExitSketchDialog
        open={exitOpen}
        onOpenChange={(o) => {
          setExitOpen(o);
          if (!o) focusCanvas();
        }}
        name={name}
        changed={exitOpen && isChanged()}
        removesFeature={removesFeature}
        onFinish={() => {
          setExitOpen(false);
          void requestFinish();
        }}
        onDiscard={doCancel}
      />
    </>
  );
}

// ---------------------------------------------------------------- the plane chip (M2 task 9)

function PlaneChip({ featureName, planeLabel, onNormalTo }: { featureName: string; planeLabel: string | null; onNormalTo: () => void }): ReactNode {
  return (
    <div className="sk-chip" role="group" aria-label={phrase("Sketch plane")}>
      <span className="sk-chip-text">
        <span className="sk-chip-name">{featureName}</span>
        {planeLabel && <span className="sk-chip-plane"> {phrase("on")} {planeLabel}</span>}
      </span>
      <span className="sk-chip-sep" aria-hidden="true" />
      <NormalToButton onClick={onNormalTo} />
    </div>
  );
}

function NormalToButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="sk-chip-action" onClick={onClick} aria-keyshortcuts="N" title={phrase("Look straight at the sketch plane (N)")}>
      <Focus size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
      <span>{phrase("Normal to")}</span>
      <kbd className="sk-chip-kbd">N</kbd>
    </button>
  );
}

// ---------------------------------------------------------------- helpers

const MIRROR_ENTITIES_ID = "sk-mirror-entities";

/** The context menu's accessible name. */
/** "Horizontal distance: Corner of Line 3 → Origin": the editor names what the typed value goes to (R5F-10). */
function dimCaption(sketch: Sketch, c: SConstraint): string {
  const name = dimensionName(c) ?? "Dimension";
  const ids = constraintRefs(c);
  if (!ids.length) return name;
  const isPoint = (id: string) => id === REF_ORIGIN || sketch.points.some((p) => p.id === id);
  const what = ids.map((id) => hitLabel(sketch, { kind: isPoint(id) ? "point" : "entity", id }).replace(/ \([^)]*\)$/, ""));
  // check-ui-allow glyph-icon: the arrow joins the picked entities in a sentence, not an icon
  return `${name}: ${what.join(" → ")}`;
}

const menuLabel = (t: MenuTarget): string =>
  t.kind === "canvas" ? "Sketch" : t.kind === "region" ? "Region" : t.kind === "point" ? "Point" : t.label;

/** Drawing tools snap; the status says how to stop it (plan section 2.6). */
const withShift = (hint: string) => `${hint} · Shift turns off snapping`;

const isEmptySketch = (s: Sketch) => !s.points.length && !s.entities.length && !s.constraints.length;

/** Compares sketch states: what Cancel would throw away. */
/** Distance from `p` to a polyline, plane units. */
function distToPolyline(pts: readonly [number, number][], p: Pt): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)));
  }
  return best;
}

const keyOf = (s: Sketch, construction: Set<string>) => JSON.stringify([s.points, s.entities, s.constraints, [...construction].sort()]);

/** `s` solved as the session would open it, with no effect on the session's state. */
function solvedQuietly(s0: Sketch, evalExpr: (text: string) => number | null): Sketch {
  const s = applyExpressions(s0, evalExpr);
  if (!s.points.length) return s;
  try {
    const r = solveSketch(s);
    return { ...s, points: r.sketch.points, entities: r.sketch.entities };
  } catch {
    return s;
  }
}

/** What Finish stores: the sketch as is (text positions included; the solver ignores them). */
const stripTransient = (s: Sketch): Sketch => s;

/** Esc presses closer than this are one "make sure it stopped" double tap, never a request to leave. */
const ESC_DOUBLE_TAP_MS = 500;

/** Where typing belongs to a field, not to the sketch's tools. */
const EDITABLE = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

/** Two decimals, as the labels show them, without the unit (the field shows it). */
const fixed2 = (v: number) => formatLength(v, "mm", lengthDigits()).replace(/ mm$/, "");

/** "80.00 mm", "45.00°", "⌀20.00 mm". */
function formatDimensionValue(c: SConstraint, v: number): string {
  if (c.type === "angle") return `${formatLength(v, "mm", angleDigits()).replace(/ mm$/, "")}°`;
  const l = formatSketchLength(Math.abs(v));
  return c.type === "diameter" ? `⌀${l}` : c.type === "radius" || c.type === "major_radius" || c.type === "minor_radius" ? `R${l}` : l;
}

const constraintLabel = (c: SConstraint | undefined): string => {
  if (!c) return "Constraint";
  const dim = dimensionName(c);
  if (dim) return dim;
  const kind = constraintKind(c);
  return kind ? `${CONSTRAINT_NAMES[kind]} constraint` : "Constraint";
};

/** The constraint bar's glyph for each palette dimension. */
const DIM_ICONS: Record<DimensionKind, typeof SketchDimension> = { length: SketchDimLength, angle: SketchDimAngle, radius: SketchDimRadius, diameter: SketchDimDiameter };

/** Largest 1, 2 or 5 × 10ⁿ not above `x`. */
function niceFloor(x: number): number {
  const e = 10 ** Math.floor(Math.log10(x));
  const m = x / e;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * e;
}

function withExpr(c: SConstraint, expr: string | undefined): SConstraint {
  const { expr: _old, ...rest } = c as SConstraint & { expr?: string };
  void _old;
  return (expr ? { ...rest, expr } : rest) as SConstraint;
}

/**
 * Under the chamfer's first distance: how it is sized, and the second value. Tab in that field
 * switches a second distance for an angle and back; Shift+Tab returns to the first (2d-c-13).
 */
function ChamferOptions({ chamfer, first, fieldRef, onChange, onApply, onBack, onCancel }: {
  chamfer: NonNullable<FilletEdit["chamfer"]>;
  first: string;
  fieldRef: RefObject<HTMLInputElement | null>;
  onChange: (c: NonNullable<FilletEdit["chamfer"]>) => void;
  onApply: () => void;
  onBack: () => void;
  onCancel: () => void;
}): ReactNode {
  const to = (mode: ChamferSpec["mode"]) => onChange({ ...chamfer, mode, text2: mode === "angle" ? "45" : mode === "two" ? first : chamfer.text2 });
  const angle = chamfer.mode === "angle";
  return (
    <div className="sk-chamfer-options">
      <Segmented
        value={chamfer.mode}
        onValueChange={(v) => to(v === "two" ? "two" : v === "angle" ? "angle" : "equal")}
        options={[
          { value: "equal", label: "Equal" },
          { value: "two", label: "2 distances" },
          { value: "angle", label: "Distance, angle" },
        ]}
        size={24}
        aria-label={phrase("Chamfer sizes")}
      />
      {chamfer.mode !== "equal" && (
        <label className="sk-chamfer-second">
          <span>{angle ? "Angle" : "Second distance"}</span>
          <NumberInput
            ref={fieldRef}
            size={28}
            aria-label={angle ? "Chamfer angle" : "Second distance"}
            value={chamfer.text2}
            unit={angle ? "°" : sketchUnits()}
            onChange={(t) => onChange({ ...chamfer, text2: t })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                onApply();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
              } else if (e.key === "Tab") {
                e.preventDefault();
                if (e.shiftKey) onBack();
                else to(angle ? "two" : "angle");
              }
            }}
          />
        </label>
      )}
    </div>
  );
}

/** Was the press on the fillet being sized (its corner or arc)? */
function nearFillet(c: Corner, r: number | null, pt: Pt, tol: number): boolean {
  if (Math.hypot(pt[0] - c.at[0], pt[1] - c.at[1]) < tol * 1.5) return true;
  if (r == null) return false;
  const { center } = filletGeometry(c, r);
  return Math.abs(Math.hypot(pt[0] - center[0], pt[1] - center[1]) - r) < tol && (pt[0] - c.at[0]) * c.bisector[0] + (pt[1] - c.at[1]) * c.bisector[1] > 0;
}

/** Screen direction pointing out of a corner, away from its fillet, for the radius box. */
function awayFrom(ctx: SketcherHostProps["ctx"], frame: SketcherHostProps["frame"], c: Pick<Corner, "at" | "bisector">): [number, number] {
  const a = toWorld(frame, c.at[0], c.at[1]);
  const b = toWorld(frame, c.at[0] - c.bisector[0], c.at[1] - c.bisector[1]);
  const pa = ctx.project([a.x, a.y, a.z]);
  const pb = ctx.project([b.x, b.y, b.z]);
  const dx = pb.x - pa.x, dy = pb.y - pa.y;
  const n = Math.hypot(dx, dy) || 1;
  return [dx / n, dy / n];
}

/** The middle of `ids` (points and entities), in plane coordinates. */
function centreOf(s: Sketch, ids: readonly string[]): Pt | null {
  const P = pointMap(s);
  const pts: Pt[] = [];
  for (const id of ids) {
    const p = P.get(id);
    if (p) pts.push([p.x, p.y]);
    const e = s.entities.find((x) => x.id === id);
    if (e) for (const q of entityPoints(e)) {
      const pp = P.get(q);
      if (pp) pts.push([pp.x, pp.y]);
    }
  }
  if (!pts.length) return null;
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}

const centreOfCanvas = (dom: HTMLElement) => {
  const r = dom.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

const boxStyle = (b: { x0: number; y0: number; x1: number; y1: number }) => ({
  left: Math.min(b.x0, b.x1),
  top: Math.min(b.y0, b.y1),
  width: Math.abs(b.x1 - b.x0),
  height: Math.abs(b.y1 - b.y0),
});

