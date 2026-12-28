/**
 * The Component: toolbar, feature list, parts, canvas and the editing loop.
 *
 * Editing loop (plan §2.6, D-9, D-10). A feature dialog floats over the
 * canvas and edits a draft: nothing is written until Done, which commits one
 * op. As soon as the draft can rebuild, it is regenerated as a preview
 * (C9: `regen(..., { preview })`, never saved). A radius change starts that
 * rebuild at once; the one already running is allowed to finish and is drawn,
 * and the newest parameters follow it (previewLoop.ts), so the model steps
 * with the value instead of waiting for Done. While a selection field is
 * active the preview stays on screen and picks hit the model from before the
 * feature (the Viewport's `pickModel`), so the original edges stay pickable.
 *
 * Parts can be dragged: a left-drag on a body slides it in the view plane and
 * becomes one Transform feature on release (move.ts). Each part carries a
 * name, material, density and colour (partProps.ts, Properties), and the
 * Assistant (ai/) reads and edits the Component through the same ops.
 *
 * Chrome (plan W2, §4.6 M2): S0's StudioLayout with the 40 px toolbar
 * (StudioToolbar), the feature list and parts in a left dock that collapses
 * to a rail below 1280 px, and the 24 px status bar. Every action is a C4
 * command (commands.ts), offered by the toolbar, context menus on everything
 * (contextMenus.ts), suggestions (suggestions.ts) and the palette alike.
 *
 * Hole Locations also take a click on a flat face: it drops a point on a
 * sketch that is committed with the hole (holeLocation.ts). A part exports on
 * its own from its menus (exportBody.ts), and the sketcher's Project tool
 * picks the model through this canvas (projectFromHit).
 */
import { Eye as EyeIcon, FolderPlus, ListTree, Undo2, Redo2, Eraser, Maximize2, Check, X, Variable, MoreHorizontal, MousePointerClick, Play, Pause, Sparkles } from "lucide-react";
import { CUSTOM_TOOLS_COLLECTION, type CustomToolDef, type CustomToolPlanResult, type SelectionContext } from "@graphicad/ai-core";
import { CustomToolsPanel } from "../panels/CustomToolsPanel";
import { useCustomTools } from "../customTools/store";
import { featureKindIcon } from "../ui/icons/cad/core/catalog";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import * as THREE from "three";
import { useAssistantPanel } from "../ai/AssistantPanel";
import { VoiceLauncher } from "../ai/voice/VoiceLauncher";
import { askAssistant, askPrompt } from "../ai/ask";
import { studioMentions } from "../ai/agent/studioMentions";
import { agentExtras, forwardAgent, previewRegen, type AgentHost as AssistantApi } from "../ai/agent/host";
import { isOutline } from "../ai/agent/delivered";
import { aiPreviewKey, peekAiPreview, rebuiltUnderAiPreview, setAiPreview, settleAiPreview, useAiPreview } from "../ai/agent/previewStore";
import { partProperties, MATERIALS } from "../tabs/bomData";
import type { DocSession } from "../doc/session";
import { orderedFeatures, type CameraState, type Collaborator, type Document, type Feature, type Op, type ParamValue, type PartStudio as PS } from "../doc/types";
import { local } from "../kernel/local";
import { openHelp } from "../learn/help";
import {
  Button, formatMass, friendlyError, IconButton, isAbortError, lastToast, Menu, openContextMenuAt, Panel, plural, ProgressBar, relativeTime, ResizableDock, runCommand, Segmented, Select, StudioLayout, useMediaQuery, usePhone, useSimpleView, toast, useCommands, useDock, useDockPanel, useDockStore, usePersistentState,
  type Command, type LengthUnit, type MenuItem, type ResizableDockHandle,
} from "../ui";
import { Configuration, Part } from "../ui/icons/cad/core";
import { SketchLayer } from "../viewport/sketch/SketchLayer";
import { LaterViewport } from "../viewport/LaterViewport";
import type { OverlayContext, ViewportHandle, ViewportHit } from "../viewport/Viewport";
import type { Highlight, PickKind, SketchVisibility, ViewBody, ViewportProps } from "../viewport/types";
import { PickLabel, type PickLabelContent } from "./PickLabel";
import { buildViewContext, presetMessage, type ViewContextInput } from "@graphicad/ai-core";
import { createFolderOp, featureFolders, fileFeaturesOp, folderOf as filingOf, groupByTypeOp, renameFolderOp, suppressFoldersOp, ungroupOp } from "@graphicad/ai-core";
import { collectSimFeedbackForDoc, type SimComponentFeedback, type SimLinkFeedback } from "@graphicad/ai-core/src/sim";
import { buildSimFeaLoadOp } from "../tabs/sim/simCadFeedback";
import { setAnalysisState } from "./analysis/state";
import { partDeleteOps, planPartDelete } from "@graphicad/ai-core/src/partDelete";
import { fixedParts, guardFixed, orientPose, poseOf, poseParams, refOwner, thenPose, type OrientRequest } from "@graphicad/ai-core/src/orient";
import { SKETCH_PICK_KINDS } from "../viewport/picking";
import { cyclePosition, pickLabel, sketchIdOfRef } from "./pickLabelText";
import { hitLabel } from "./sketch/pickName";
import type { NavPreset, ViewName } from "../viewport/navigation";
import { featureDef, isVisible, type FeatureDef, type Select as SelectKind } from "./catalog";
import { featureTypeWord, operationOf } from "./featureType";
import { useReplay } from "./replay";
import { explainReplayStart, explainReplayStep } from "./replayExplain";
import { planReplayCamera } from "./replayCamera";
import { createReplaySpeaker, loadReplayCameraPref, loadReplayVoicePref, saveReplayCameraPref, saveReplayVoicePref, type ReplaySpeaker, type SpeechEngine, type SpeechStatus } from "./replaySpeech";
import { ReplayOverlay } from "./ReplayOverlay";
import { why } from "./disabled";
import { FilterIsland, MiniToolbar, PhoneStart, PickHint, StartCard, ValueLabels, type Hint } from "./CanvasIslands";
import { ActionDock } from "./ActionDock";
import { PHONE_CHAT_HIDE_ATTR } from "../ai/phoneChat";
import { cardInsets, createRunFit, type RunView } from "../viewport/phoneFraming";
import { type SimpleDesignUse, useSimpleDesign } from "./SimpleDesign";
import { busyTabIds, subscribeRuns } from "../ai/agent/runs";
import { announceSheet } from "../ui/dock/sheets";
import "./phone.css";
import { phrase, t as tr, useI18n } from "../i18n";
import { localized } from "../ui/commands/registry";
import { argsToParams, commandItem, FILTERS, needsKernel, studioCommands, type FeatureArgs, type SelectionFilter, type StudioApi } from "./commands";
import { ORIGIN_PLANE_REFS, isOriginPlaneRef, type FeaturePlaneDef } from "../viewport/originPlanes";
import { ConfigurationsPanel } from "./ConfigurationsPanel";
import { contextMenu, type MenuExtras, type MenuTarget } from "./contextMenus";
import { commitOp, editDraft, exprText, isDirty, losesInput, newDraft, notInKernel, previewBlocker, previewOps, validateDraft, type Draft, type Evaluate } from "./draft";
import { fillsHole, orderRegionRefs, outerProfiles, regionSketch, regionsInPlay, regionUse, soleProfile } from "./regionPicks";
import { FeatureDialog, type ListInfo } from "./FeatureDialog";
import { InlineFeatureHud, supportsInlineHud } from "./InlineFeatureHud";
import { chainOf } from "./sketch/selection";
import { sectionOffStart } from "./helixStart";
import { parseCurveRef } from "./r6/curves";
import { FeatureTree, type SketchState } from "./FeatureTree";
import { FeatureLegend, useFeatureLegend } from "./FeatureLegend";
import { useLabelPref } from "../shell/labelPrefs";
import { bodyOfRef, partsOfSelection, faceKind, locate, measureSelection } from "./measure";
import { measureSubject, nextMeasureRefs, SKETCH_MEASURE_PICK } from "./sketchMeasure";
import { measurePair } from "./distance";
import { MeasurePanel, spanOf, spanText, type SpanKind } from "./MeasurePanel";
import { dragBodies, moveExprs, rayPlane, translateMatrix } from "./move";
import { renamePartOp, withPartNames } from "./partNames";
import { canMeshExport, downloadBodyMesh, downloadPartFiles, fileBase, type BodyExportKind } from "./exportBody";
import { addFixedPoint, parseSketchPointRef, sketchPlaneRef, withCompanionFeatures, worldToSketch } from "./holeLocation";
import { addProjectedPoint, applyResolved, relocatePoint, sketchFaceReferences } from "./sketch/sketchProject";
import { holeCandidates, holePointsOf, nearestCandidate, sketchPoints, type HoleSketch } from "./holePick";
import { mateDialogTriads, mateSnapAt, sameSnap, type MateSnap } from "./mateSnap";
import { MATE_POINT_LABEL } from "@graphicad/ai-core/src/matePoints";
import { MateTriadLayer } from "../viewport/mateTriads";
import { SnapPointLayer } from "../viewport/snapPoints";
import { axisLikeEdge, edgeByRef, edgeDetail, faceDetail, pointDetail, regionDetail, sketchEntityWhere } from "./refDetail";
import { edgeFaces, edgePosition, edgeReuse, faceDirection, tangentChain } from "./edgeChain";
import { useRegionFollow } from "./useRegionFollow";
import { sideFixes, useSideWarnings } from "./sideFixes";
import { solveSketch } from "./sketch/solve";
import type { SketchDraft } from "./sketch/sketchDraft";
import { storedBase, useSketchDrafts } from "./useSketchDrafts";
import { PartProperties } from "./PartProperties";
import { parseFeatureColors, withFaceTints } from "./featureColors";
import { appearanceOf, densityOf, displayPartName, massGrams, partNameTaken, partsMap, PARTS_COLLECTION, rgbToHex, serializePartProps, systemMassGrams, withPartName, type PartProps } from "./partProps";
import { PartsList, type PartRow } from "./PartsList";
import { previewLabels } from "./previewLabels";
import { toolGhosts } from "./toolGhost";
import { PLANE_PICK_FILTER, PlanePickPrompt } from "./PlanePick";
import { useSectionView } from "../section/useSectionView";
import { formatVolume } from "./measure";
import { modelKeyOf, publishVerdictBand, useStrength, type VerdictCell } from "../shell/verdictBandState";
import { useAppearance } from "../appearance/useAppearance";
import { opacityOp } from "../appearance/opacity";
import { appearanceFor } from "../viewport/materials";
import { clipSketchReferences } from "../section/sectionModel";
import { cutDistance, sectionHides } from "../viewport/section";
import { regionsReachBodies, withPickDefaults } from "./draftDefaults";
import { useMassPropertiesPanel } from "./MassPropertiesPanel";
import { expandRefs, refForField } from "./fieldRefs";
import { createPreviewLoop, type PreviewLoop } from "./previewLoop";
import { NEEDS_SERVER, OFFLINE_MESSAGE, type RegenBody, type RegenProvider, type RegenResult, type SketchProjection } from "./regen";
import { addPickPoint, trimPieces } from "./r7surf/trimPieces";
import { toolOfCommand, unusedLastSketch } from "./strip";
import { relationsOf, stageInfo, stagesOf } from "./stages";
import { setPaletteFeatures } from "../shell/palette/state";
import { onRevealRequest, takeReveal } from "../shell/reveal";
import { reportElement } from "../shell/elementState";
import { variablesUsedBy } from "./variables";
import { acceptsRef, consumedSketches, describeRef, facesOfFeature, pickFilterFor, refPrompt, refsIn, sketchEntityNoun, sketchOfRef, sketchPickOf, type RefNames } from "./references";
import { StudioStatus } from "./StudioStatus";
import { sameOutcome } from "./regenCache";
import { describeBreakdown, markDrawn, rebuildBreakdown } from "./regenTiming";
import { dialogHoverRef, hoverReadouts, sketchHoverRef } from "./hoverReadout";
import { useFocusReturn } from "./focusReturn";
import { ContextChip } from "./r6/ContextChip";
import { capturedPolylines, contextPlanes, setContextOp } from "./r6/context";
import { CURVES_BODY, curvesBody } from "./r6/curves";
import { addPoint, asGeometry, linkOf, type PointLink } from "./r6/sketch3d";
import { useStudioContext } from "./r6/useStudioContext";
import { partCommands } from "./r6/partCommands";
import { bodyViews, directCommands } from "./r7/directCommands"; // R7-D
import { CutListPanel } from "./r6/CutListPanel";
// R7-B: sheet metal (the Flat pattern panel loads when first opened).
import { sheetCommands, type SheetExtra } from "./sheet/sheetCommands";
import { sheetBodies } from "./sheet/flatView";
const FlatPatternPanel = lazy(() => import("./sheet/FlatPatternPanel"));
import { studioCutList } from "./r6/cutList";
import { memberEndLabel, weldCandidates, weldCommands, withOverrides } from "./weld/weldCommands";
import { Sketcher } from "./sketch/Sketcher";
import { PRINCIPAL_PLANES, applyExpressions, asSketch, emptySketch, entityLabel, entityPoints, toWorld, type Frame, type Region, type Sketch, type SolveResult } from "./sketch/sketchModel";
import { visibleSketch } from "./sketch/tools/meta";
import { pickSketchAt, type PickableSketch } from "./sketchPick";
import { isSketchableRef, PROJECTED_ORIGIN, sketchFeatureFrame } from "./sketchPlane";
import { refsOfContext, suggest, withSuggestions } from "./suggestions";
import { StudioToolbar } from "./StudioToolbar";
import { BODIES_HEIGHT, clampBodiesHeight, keyBodiesHeight } from "./treeSplit";
import { VariablesPanel } from "./VariablesPanel";
import { InheritedVariables } from "../docvars/InheritedVariables";
import { docVariables, useStudioScope } from "../docvars/studioScope";
// R7-D: loaded when opened.
const RecognizedPanel = lazy(() => import("./r7/RecognizedPanel"));
// R7-C: the profile library loads when first opened.
const ProfilesPanel = lazy(() => import("./weld/ProfilesPanel"));
// R7-F: Analysis and 3D annotations (PMI) panels; their code loads on first use.
import { useAnalysisPanels } from "./analysis/useAnalysisPanels";
import { useDfm, useDfmPanel } from "./dfm/useDfmPanel";
import { countsText } from "./dfm/state";
// R7-G: canvases and decals, drawn by a lazily loaded layer.
import { MEDIA_KIND_SET, MediaLayerSlot, mediaItemsOf } from "../media/slot";
import { CageOverlay } from "./deform/cageOverlay";
import { deformStore } from "./deform/deformStore";

interface Props {
  session: DocSession;
  tabId: string;
  regen: RegenProvider;
  theme: "dark" | "light";
  navPreset: NavPreset;
  /** @deprecated Help goes through openHelp (C7); kept so the shells compile unchanged. */
  onOpenLearn?: (topic: string) => void;
  /** Switch to another tab in the same document (e.g. linked Assembly or Simulation tab). */
  onOpenTab?: (tabId: string) => void;
  /** Current selection (refs), e.g. for anchoring comments. */
  onSelectionChange?: (refs: string[]) => void;
  /** Camera of the collaborator being followed. */
  followCamera?: CameraState | null;
  /** Whether exporting geometry from this document is permitted (defaults to true). */
  canExport?: boolean;
  /** Why exporting is not permitted (shown on disabled export actions when canExport is false). */
  exportBlockedReason?: string | null;
  /** Server STEP / high-quality STL of one body. Missing in local mode. */
  onExactExport?: (opts: { format: "stl" | "step" | "glb" | "dxf" | "flat_svg" | "flat_json"; bodyId?: string; quality?: "print" | "fine"; fileName?: string }) => Promise<void>;
  /** Why onExactExport cannot run (no server, no permission). */
  exactExportReason?: string | null;
}

const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The rollback bar above every feature: nothing rebuilds. */
const ROLLBACK_START = "\u0000start";
const EMPTY_RESULT: RegenResult = { bodies: [], features: {}, planes: {} };
const NO_REFS: ReadonlySet<string> = new Set();
const NO_BODIES: RegenBody[] = [];
const PROJECT_PICK: ReadonlySet<PickKind> = new Set(["face", "edge", "body", "vertex"]);

/** In context, point fields also take another part's round edges (hole rims), R6. */
function withContextKinds(kinds: ReadonlySet<PickKind>, inContext: boolean): ReadonlySet<PickKind> {
  return inContext && kinds.has("sketch-point") && !kinds.has("edge") ? new Set([...kinds, "edge"]) : kinds;
}

/** One preview rebuild: the draft as it was when this request was queued. */
interface PreviewJob {
  key: string;
  draftId: string;
  ops: Op[];
  rollback: string | null;
  doc: Document;
  regen: RegenProvider;
  tabId: string;
  config: string | null;
}

type Insets = NonNullable<ViewportProps["insets"]>;
/** What takes the bottom of a phone screen for itself hides the chat bar there (ai/phoneChat.ts). */
const HIDES_CHAT = { [PHONE_CHAT_HIDE_ATTR]: "" };

const isFilter = (v: unknown): v is SelectionFilter => typeof v === "string" && FILTERS.some((f) => f.id === v);
const isSketchVisibility = (v: unknown): v is SketchVisibility => v === "auto" || v === "all" || v === "none";
const isUnits = (v: unknown): v is LengthUnit => v === "mm" || v === "in";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

const kinds = (...k: PickKind[]): ReadonlySet<PickKind> => new Set(k);
/** The Section panel's "Face" source: only faces, and only flat ones take. */
const SECTION_PICK = kinds("face");
/** What plain selection picks under each filter (keys 1 to 5). */
const FILTER_KINDS: Record<SelectionFilter, ReadonlySet<PickKind>> = {
  // Origin planes too, so a right-click on one offers "Sketch" (they are drawn only when shown).
  // Shown sketches' curves and points too: a click on one selects it (and double-click edits its sketch).
  // Regions stay out: unfilled until hovered, they would take clicks meant for the face under them.
  // Vertices too: a corner within a few pixels wins over its edges (C1 picking), so a point can be measured from.
  auto: kinds("vertex", "face", "edge", "plane", "sketch-curve", "sketch-point"),
  vertex: kinds("vertex"),
  edge: kinds("edge"),
  face: kinds("face"),
  body: kinds("body"),
};

function sketchOf(f: Feature, variables?: Record<string, string>, resolved?: SketchProjection): { sketch: Sketch; construction: string[]; solvedStatus?: SolveResult["status"] } {
  const g = f.params.geometry;
  const c = f.params.construction;
  let sketch = asSketch(g?.t === "json" ? g.v : null);
  // Projected geometry where the kernel put it at this rebuild (F5), then what depends on it.
  const pinned = applyResolved(sketch, resolved);
  const driven = variables && Object.keys(variables).length
    ? applyExpressions(pinned, (text) => {
        const r = local.expr(text, variables);
        return r.error || r.value == null ? null : r.value;
      })
    : pinned;
  let solvedStatus: SolveResult["status"] | undefined;
  if (driven !== sketch) {
    try {
      const solved = solveSketch(driven);
      sketch = { ...driven, points: solved.sketch.points };
      solvedStatus = solved.status;
    } catch {
      sketch = driven;
    }
  }
  const cons = c?.t === "json" ? c.v : [];
  return { sketch, construction: Array.isArray(cons) ? cons as string[] : [], solvedStatus };
}

function statusToSketchState(s: SolveResult["status"]): SketchState {
  return s === "under_constrained" ? "under" : s === "conflicting" ? "over" : "full";
}

interface CachedSketchEval {
  geom: ParamValue | undefined;
  cons: ParamValue | undefined;
  proj: SketchProjection | undefined;
  bounds: unknown;
  scope: Record<string, string>;
  sketch: Sketch;
  construction: string[];
  regions: Region[];
  state?: SketchState;
}

/** Ray through a client pixel, in world millimetres. */
function pointerRay(cam: THREE.Camera, dom: HTMLElement, x: number, y: number): { origin: [number, number, number]; dir: [number, number, number] } {
  const rect = dom.getBoundingClientRect();
  const ndc = new THREE.Vector2(((x - rect.left) / Math.max(1, rect.width)) * 2 - 1, -((y - rect.top) / Math.max(1, rect.height)) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, cam);
  const o = ray.ray.origin;
  const d = ray.ray.direction;
  return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
}

const refsOf = (v: ParamValue | undefined): string[] => (v?.t === "refs" ? v.v : []);

/** R6 bodies drawn and picked with the model but never parts: curves, and other instances in context. */
const r6Extras = (curves: ViewBody | null, ghosts: readonly ViewBody[]): RegenBody[] =>
  [...(curves ? [curves] : []), ...ghosts].map((b) => ({ ...b, kind: b.kind === "mesh" ? "surface" : b.kind ?? "solid", faceInfo: [] }) as RegenBody);

/** "Extrude 3" after "Extrude 1" and "Extrude 2", even when one was deleted or renamed. */
function nextName(label: string, features: Feature[]): string {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  let n = 0;
  for (const f of features) n = Math.max(n, Number(re.exec(f.name)?.[1] ?? 0));
  return `${label} ${n + 1}`;
}

/** Points a hole can go on: the sketch's lone points, else its circle centres. */
function holePoints(sketch: Sketch): string[] {
  const used = new Set<string>();
  const centres: string[] = [];
  for (const e of sketch.entities) {
    if (e.type === "line") used.add(e.p1).add(e.p2);
    else if (e.type === "circle") {
      used.add(e.center);
      centres.push(e.center);
    } else for (const p of entityPoints(e)) used.add(p);
  }
  const lone = sketch.points.filter((p) => !used.has(p.id)).map((p) => p.id);
  return lone.length ? lone : centres;
}

interface LayerEntry extends PickableSketch {
  theme: string;
  sig: string;
  geomRef?: ParamValue;
  consRef?: ParamValue;
  projRef?: SketchProjection;
  regsRef?: Region[];
  scopeRef?: Record<string, string>;
}

/** A sketch feature's construction curve ids. */
function constructionOf(f: Feature): Set<string> {
  const v = f.params.construction?.t === "json" ? f.params.construction.v : null;
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
}

export function PartStudio({ session, tabId, regen, theme, navPreset, onOpenTab, onSelectionChange, followCamera, canExport: canExportProp, exportBlockedReason, onExactExport, exactExportReason }: Props) {
  const dock = useDock();
  const exportAllowed = canExportProp !== false;
  const exportBlocked = exportAllowed ? null : (exportBlockedReason ?? "You don't have permission to export this document.");
  const [, force] = useState(0);
  // Redraws the strip, the dialogs and the tree in a newly chosen interface language.
  useI18n();
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const doc = session.doc();
  const tab = doc.tabs[tabId];
  const ps = (tab?.kind.type === "part_studio" ? tab.kind : { variables: {}, features: {} }) as PS;
  // F18: the document's variables under the studio's own; every expression here evaluates in this scope.
  const scope = useStudioScope(doc, ps.variables);
  const features = orderedFeatures(ps);
  const folders = featureFolders(ps);
  const folderOf = filingOf(ps, folders);
  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  // No exact kernel (local mode): sketches only; kernel tools say they need a server.
  const isLocal = !!regen.noKernel;
  const evaluate: Evaluate = (text) => localExpr(text, scope);
  // R6: the assembly this Component is edited in (ghosts, captured references), and 3D sketch point placing.
  const sctx = useStudioContext(doc, tabId, regen);
  const [placing3d, setPlacing3d] = useState(true);
  const [cutOpen, setCutOpen] = useState(false);
  const [recOpen, setRecOpen] = useState(false); // R7-D
  // R7-A: Trim surface's "Pick on model" (clicks choose pieces to keep).
  const [trimPick, setTrimPick] = useState(false);
  const [flatPart, setFlatPart] = useState<string | null>(null); // R7-B: the Flat pattern panel's part
  const [profilesOpen, setProfilesOpen] = useState(false);
  // Captured edges as linked-projection sources for the sketcher, and a capture waiting to be projected.
  const ctxProjection = useMemo(
    () => (sctx.id && sctx.context ? capturedPolylines(sctx.id, sctx.context).map((p) => ({ id: `ctxproj:${p.ref}`, name: "", kind: "solid", positions: new Float32Array(0), indices: new Uint32Array(0), faces: [], faceInfo: [], edges: [p] }) as RegenBody) : []),
    [sctx.id, sctx.context],
  );
  const pendingProjection = useRef<ViewportHit | null>(null);
  useEffect(() => {
    const p = pendingProjection.current;
    if (p && ctxProjection.some((b) => b.edges?.[0]?.ref === p.ref)) {
      pendingProjection.current = null;
      projectFromHit.current?.(p);
    }
  }, [ctxProjection]);

  const viewport = useRef<ViewportHandle>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const leftDock = useRef<ResizableDockHandle>(null);
  const [overlay, setOverlay] = useState<OverlayContext | null>(null);
  const [result, setResult] = useState<RegenResult | null>(null);
  /** When the viewport drew a server result: the end of the rebuild time the status bar shows (regenTiming.ts). */
  const [drawn, setDrawn] = useState<{ result: RegenResult; at: number } | null>(null);
  const drawWait = useRef<RegenResult | null>(null);
  const shownRef = useRef<RegenResult | null>(null);
  // The Assistant's work in progress, drawn until it commits or rolls back.
  // The Assistant's work in progress lives outside this component: a request carries on when its tab is left,
  // and the component that shows the tab again must draw it (previewStore.ts).
  const aiKey = aiPreviewKey(doc.id, regen.server?.branch, tabId);
  const aiPreview = useAiPreview<RegenResult>(aiKey);
  useEffect(() => rebuiltUnderAiPreview(aiKey), [result, aiKey]);
  const [busy, setBusy] = useState(false);

  // The empty studio's start card can be dismissed, and the choice is remembered per document,
  // so an empty Component you have already seen does not keep asking. Cleared with the doc.
  const startCardKey = `graphicad.startCardDismissed.${doc.id}`;
  const [startCardHidden, setStartCardHidden] = useState(() => {
    try {
      return localStorage.getItem(startCardKey) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      setStartCardHidden(localStorage.getItem(startCardKey) === "1");
    } catch {
      setStartCardHidden(false);
    }
  }, [startCardKey]);
  const dismissStartCard = useCallback(() => {
    try {
      localStorage.setItem(startCardKey, "1");
    } catch {
      // private mode: hiding it for this session is still better than nothing
    }
    setStartCardHidden(true);
  }, [startCardKey]);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const idleWaiters = useRef<Array<() => void>>([]);
  const assistantBag = useRef<AssistantApi | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The draft's parameters when the dialog opened: untouched drafts close without asking.
  const [draftStart, setDraftStart] = useState<string>("");
  const [attempted, setAttempted] = useState(false);
  // `resume`: unfinished work kept from a closed tab (F1); `nonce` remounts the session when it is discarded.
  // `skipDraft`: a draft kept for this sketch is older than the stored sketch, and was not chosen: it is offered, never opened.
  const [sketching, setSketching] = useState<{ id: string; isNew: boolean; rollbackBefore: string | null; resume?: SketchDraft | null; skipDraft?: boolean; nonce?: number } | null>(null);
  const [activeField, setActiveField] = useState<{ key: string; select: SelectKind } | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  // Whatever the pointer is over, field or not: the status bar reads it out in a dialog too (F14).
  const [rawHover, setRawHover] = useState<string | null>(null);
  // A dialog's Done hands focus to the canvas, not back to the button that opened it (F9).
  const doneToCanvas = useRef(false);
  // Drag preview matrices. Cleared once the Transform feature's regeneration lands.
  const [placements, setPlacements] = useState<Record<string, Float32Array> | null>(null);
  const poseHold = useRef<string | null>(null);
  const hoverRef = useRef<ViewportHit | null>(null);
  const dragging = useRef(false);
  const sectionPickingRef = useRef(false);
  const commitMoveRef = useRef<(ids: string[], dx: number, dy: number, dz: number) => void>(() => {});
  const dragLive = useRef({ readOnly: false, sketching: false, draft: false, selection: new Set<string>(), bodies: EMPTY_RESULT.bodies, fixed: new Set<string>() as ReadonlySet<string>, name: (id: string): string => id });
  const [chipHover, setChipHover] = useState<string | null>(null);
  // Sketch with no plane picked asks for one (PlanePick.tsx).
  const [planePick, setPlanePick] = useState(false);
  /** Orient ▸ Lay flat on a face…: the part waiting for its face to be clicked. */
  const [layFlatPick, setLayFlatPick] = useState<string | null>(null);
  const [hiddenBodies, setHiddenBodies] = useState<Set<string>>(new Set());
  /** Sketches created by clicking a face while Hole Locations is active; committed with the hole. */
  const [placedSketches, setPlacedSketches] = useState<Feature[]>([]);
  const placedSketchesRef = useRef(placedSketches);
  placedSketchesRef.current = placedSketches;
  const [projectMode, setProjectMode] = useState(false);
  const projectFromHit = useRef<((hit: ViewportHit) => void) | null>(null);
  // Measure inside a sketch (the sketch toolbar's Measure): model picks become
  // measurement references, shown with the quick measure's chip and card; they
  // never reach the sketch, and they last until cleared or the sketch closes.
  const [sketchMeasure, setSketchMeasure] = useState(false);
  const [sketchMeasureRefs, setSketchMeasureRefs] = useState<string[]>([]);
  const clearSketchMeasure = useCallback(() => setSketchMeasureRefs([]), []);
  const holePointLive = useRef({ enabled: false });
  // Mate: the snap points of the face under the cursor while a pick is made (mateSnap.ts).
  const [mateSnap, setMateSnap] = useState<MateSnap | null>(null);
  // Hidden planes: the origin planes, and plane features by ref (`feature:<id>`, ids are unique across documents).
  const [hiddenPlaneList, setHiddenPlaneList] = usePersistentState<string[]>(
    "partstudio.originPlanes.hidden",
    [],
    (v): v is string[] => Array.isArray(v) && v.every((r) => isOriginPlaneRef(r) || (typeof r === "string" && r.startsWith("feature:"))),
  );
  const hiddenPlanes = useMemo(() => new Set<string>(hiddenPlaneList), [hiddenPlaneList]);
  const viewportHidden = useMemo(() => {
    const s = new Set(hiddenBodies);
    for (const r of hiddenPlaneList) s.add(r);
    return s;
  }, [hiddenBodies, hiddenPlaneList]);
  const togglePlane = (ref: string) => {
    if (!isOriginPlaneRef(ref) && !ref.startsWith("feature:")) return;
    setHiddenPlaneList((list) => (list.includes(ref) ? list.filter((r) => r !== ref) : [...list, ref]));
  };
  const setOriginPlanesShown = (on: boolean) => {
    setHiddenPlaneList((prev) => {
      const others = prev.filter((r) => !isOriginPlaneRef(r));
      return on ? others : [...ORIGIN_PLANE_REFS, ...others];
    });
  };
  // Eye toggles the user set on sketches; without one a sketch follows the view's Sketches setting:
  // "auto" hides it once a feature uses it (PS-12), "all" shows it, "none" hides it.
  const [sketchShownOverride, setSketchShownOverride] = useState<Map<string, boolean>>(new Map());
  const [sketchVis, setSketchVisRaw] = usePersistentState<SketchVisibility>("partstudio.sketches", "auto", isSketchVisibility);
  // Alt held over the canvas: every sketch shows, ghosted through the solids, for pick-through (Alt-click).
  const [altHeld, setAltHeld] = useState(false);
  // "Select other": the cycle the last click started or stepped, and what is under the resting pointer.
  const [pickCycle, setPickCycle] = useState<{ hits: ViewportHit[]; index: number } | null>(null);
  const [hoverCands, setHoverCands] = useState<{ pick: string | null; refs: string[] } | null>(null);
  const [rollbackRaw, setRollbackRaw] = useState<string | null>(null);
  const [activeConfig, setActiveConfig] = useState<string | null>(null);
  const [insets, setInsets] = useState<Insets | undefined>(undefined);
  const [filter, setFilter] = usePersistentState<SelectionFilter>("partstudio.filter", "auto", isFilter);
  const [units, setUnits] = usePersistentState<LengthUnit>("partstudio.units", "mm", isUnits);
  // The Origin and planes eye and the Views menu checkbox: on while any origin plane is.
  const planesShown = ORIGIN_PLANE_REFS.some((r) => !hiddenPlanes.has(r));
  const [renaming, setRenaming] = useState<{ feature: string } | { part: string } | { folder: string } | null>(null);
  const [hint, setHint] = useState<Hint | null>(null);
  // Where the last pick happened (canvas px): the selection mini-toolbar sits beside it.
  const [miniAt, setMiniAt] = useState<{ x: number; y: number } | null>(null);
  const [finished, setFinished] = useState<{ id: string; name: string } | null>(null);
  // A tool that waits for a sketch: "Sketch on this face" from Hole comes back to Hole with the new points.
  const [resume, setResume] = useState<{ kind: "hole"; sketch: string } | null>(null);
  const [pendingCreate, setPendingCreate] = useState<{ kind: string; args: FeatureArgs } | null>(null);
  const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null);
  const [statusHost, setStatusHost] = useState<HTMLElement | null>(null);
  // The part whose Properties are open, with the values not yet saved (Done writes one op).
  const [partEdit, setPartEdit] = useState<{ id: string; name: string; draft: PartProps } | null>(null);
  // Parts under Features: a splitter sets the Parts pane's height; it can also collapse.
  const leftRef = useRef<HTMLDivElement>(null);
  // Phones: the chat-first canvas (docs/design/mobile-chat.md §4.5).
  const phone = usePhone();
  // The phone's simple view (docs/design/mobile-chat.md §7): the design and the chat; sketch planes and tools stay away.
  const simple = useSimpleView();
  // In a phone's half-height tree sheet an open Parts pane left room for one feature: it starts closed
  // there, under its own key, so a desktop's choice stays its own.
  const [partsOpen, setPartsOpen] = usePersistentState<boolean>(phone ? "partstudio.parts.open.phone" : "partstudio.parts.open", !phone, isBool);
  const [bodiesH, setBodiesH] = usePersistentState("partstudio.tree.bodiesHeight", BODIES_HEIGHT.default, (v): v is number => typeof v === "number" && Number.isFinite(v) && v >= BODIES_HEIGHT.min);
  const splitDrag = useRef<{ pointer: number; y: number; start: number; height: number } | null>(null);
  const [splitting, setSplitting] = useState(false);
  // Feature-class colour key and type labels (docs/design/feature-icon-language.md).
  // Not by itself on a phone: the card would fill the tree sheet's feature list (the list's menu still opens it).
  const legend = useFeatureLegend(features.length > 0 && !phone);
  const [treeLabels, setTreeLabels] = useLabelPref("tree");
  const [toolbarLabels, setToolbarLabels] = useLabelPref("toolbar");
  // The strip (IA.md section 2): the clusters, or every tool as a glyph for people who know the old row by position.
  const [stripFull, setStripFull] = usePersistentState("partstudio.strip.full", false);
  const [stripHints, setStripHints] = usePersistentState("partstudio.strip.next", true);
  // The feature list (IA.md section 3): under stage headers, or the rebuild list itself.
  const [treeView, setTreeView] = usePersistentState<"progress" | "order">(phone ? "partstudio.tree.view.phone" : "partstudio.tree.view", phone ? "order" : "progress", (v): v is "progress" | "order" => v === "progress" || v === "order");
  const [reveal, setReveal] = useState<{ id: string; n: number; with?: string[] } | null>(null);
  // At 1280 px and wider the feature list is docked beside the stage; below that it is a flyout (ResizableDock).
  const listDocked = useMediaQuery("(min-width: 1280px)");
  // When an Assistant run frames its work on a phone: its first body and its end, unless the camera moved.
  const [runFit] = useState(createRunFit);
  const simpleRef = useRef<SimpleDesignUse | null>(null);
  /** Nothing was made here yet when the run began: what it leaves is the first version. */
  const madeNothing = useRef(false);
  const featuresRef = useRef(features);
  featuresRef.current = features;
  // The run's camera is the one at Send (§4.5), not at its first preview: a pinch while the model thinks is kept.
  useEffect(() => {
    if (!phone) return;
    let running = busyTabIds().includes(tabId);
    return subscribeRuns(() => {
      const now = busyTabIds().includes(tabId);
      if (now === running) return;
      running = now;
      const v = viewport.current;
      if (!v) return;
      if (now) madeNothing.current = featuresRef.current.every(isOutline);
      const view = { camera: v.getCamera(), navigatedAt: v.navigatedAt() };
      // settlePreview has had the run's end by now: this only drops a run that drew nothing.
      if (now) runFit.begin(view, performance.now());
      else runFit.end(false, view);
    });
  }, [phone, tabId, runFit]);
  const leftHeight = () => leftRef.current?.clientHeight ?? 480;
  const setLiveBodiesH = (h: number) => {
    const v = clampBodiesHeight(h, leftHeight());
    leftRef.current?.style.setProperty("--ps-bodies-h", `${v}px`);
    leftRef.current?.querySelector(".ps-tree-split")?.setAttribute("aria-valuenow", String(v));
    return v;
  };
  useLayoutEffect(() => { setLiveBodiesH(bodiesH); });
  const configNames = Object.keys(ps.configurations ?? {});
  useEffect(() => {
    if (activeConfig && !configNames.includes(activeConfig)) setActiveConfig(null);
  }, [activeConfig, configNames]);
  useEffect(() => onSelectionChange?.([...selection]), [selection, onSelectionChange]);
  useEffect(() => {
    if (draft || sketching) {
      setPartEdit(null);
      setLayFlatPick(null);
    }
    if (!sketching) {
      setProjectMode(false);
      setSketchMeasure(false);
      setSketchMeasureRefs([]);
    }
  }, [draft, sketching]);
  // Sketch mode takes the canvas like a feature dialog: a phone's sheet (the tree a sketch is often opened from) steps aside.
  const sketchingId = sketching?.id;
  useEffect(() => {
    if (sketchingId) announceSheet("partstudio.sketch", "dialog");
  }, [sketchingId]);

  // ------------------------------------------------------------- rollback
  const index = new Map(features.map((f, i) => [f.id, i]));
  const rollback = rollbackRaw === ROLLBACK_START ? (features.length ? ROLLBACK_START : null) : rollbackRaw != null && index.has(rollbackRaw) && index.get(rollbackRaw)! < features.length - 1 ? rollbackRaw : null;
  const rbIndex = rollback === ROLLBACK_START ? -1 : rollback != null ? index.get(rollback)! : features.length - 1;
  const isRolledBack = (id: string) => (index.get(id) ?? -1) > rbIndex;
  /** Puts the bar under features[i]; -1 is above them all, the last index is no rollback. */
  const setBarIndex = (i: number) => setRollbackRaw(i >= features.length - 1 ? null : i < 0 ? ROLLBACK_START : features[i].id);
  // Replay (replay.ts): walks the bar down the tree, one feature at a time, with TTS explanation and smart camera choreography.
  const [replayVoiceOn, setReplayVoiceOn] = useState(loadReplayVoicePref);
  const [replayCameraOn, setReplayCameraOn] = useState(loadReplayCameraPref);
  const [replaySpeaking, setReplaySpeaking] = useState(false);
  const [replayEngine, setReplayEngine] = useState<SpeechEngine>("none");
  const [replayVoiceLabel, setReplayVoiceLabel] = useState<string>("");
  const [replayVoiceHint, setReplayVoiceHint] = useState<string | null>(null);
  const onReplayEngine = useCallback((st: SpeechStatus) => {
    setReplayEngine(st.engine);
    setReplayVoiceLabel(st.label);
    setReplayVoiceHint(st.fallbackReason ?? null);
  }, []);
  const [replayUserMovedCam, setReplayUserMovedCam] = useState(false);
  const replaySpeakerRef = useRef<ReplaySpeaker | null>(null);
  const replayCamStartAt = useRef<number>(-Infinity);
  const prevReplayResultRef = useRef<RegenResult | null>(null);
  const lastReplayStepIdxRef = useRef<number>(-2);
  const replayContextRef = useRef<{
    features: readonly Feature[];
    result: RegenResult | null;
    tabName: string;
    units: string;
    voiceOn: boolean;
    cameraOn: boolean;
  }>({ features, result: null, tabName: tab?.name ?? "Component", units: doc.units ?? "mm", voiceOn: replayVoiceOn, cameraOn: replayCameraOn });

  const applyReplayCamera = useCallback((stepIdx: number, res: RegenResult | null, force = false) => {
    const vp = viewport.current;
    if (!vp) return;
    const cur = replayContextRef.current;
    if (!force && !cur.cameraOn) return;
    // Respect manual user camera orbit/pan/zoom during replay until user clicks Re-focus or replay restarts.
    if (!force && vp.navigatedAt && vp.navigatedAt() > replayCamStartAt.current) {
      setReplayUserMovedCam(true);
      return;
    }
    const f = stepIdx >= 0 ? cur.features[stepIdx] : undefined;
    const plan = planReplayCamera({ feature: f, index: stepIdx, total: cur.features.length, nextResult: res });
    if (plan.kind === "iso") {
      vp.view("iso");
    } else if (plan.kind === "fit") {
      vp.fit();
    } else if (vp.focusTarget) {
      vp.focusTarget({
        refs: plan.refs,
        sphere: plan.sphere,
        theta: plan.theta,
        phi: plan.phi,
        padding: plan.padding,
        minModelShare: plan.minModelShare,
        durationMs: plan.durationMs,
      });
    } else {
      vp.fit();
    }
    if (force) {
      replayCamStartAt.current = performance.now();
      setReplayUserMovedCam(false);
    }
  }, []);

  const replay = useReplay({
    count: features.length,
    index: rbIndex,
    busy,
    locked: !!draft || !!sketching,
    setIndex: setBarIndex,
    onStepReady: (stepIdx, signal, spd) => {
      const cur = replayContextRef.current;
      applyReplayCamera(stepIdx, cur.result);
      if (!cur.voiceOn) return false;
      const f = stepIdx >= 0 ? cur.features[stepIdx] : undefined;
      const exp = f
        ? explainReplayStep({
            feature: f,
            index: stepIdx,
            total: cur.features.length,
            def: featureDef(f.kind),
            allFeatures: cur.features,
            prevResult: prevReplayResultRef.current,
            nextResult: cur.result,
            tabName: cur.tabName,
            units: cur.units,
          })
        : explainReplayStart(cur.tabName, cur.features.length);
      if (!replaySpeakerRef.current) replaySpeakerRef.current = createReplaySpeaker();
      setReplaySpeaking(true);
      return replaySpeakerRef.current
        .speak(exp.speech, { rate: spd, signal, onEngine: (st) => { if (!signal.aborted) onReplayEngine(st); } })
        .then((eng) => {
          if (!signal.aborted) {
            setReplaySpeaking(false);
            if (eng !== "none") setReplayEngine(eng);
          }
          return eng !== "none";
        })
        .catch(() => {
          setReplaySpeaking(false);
          return false;
        });
    },
  });
  const replayFeature = replay.active && rbIndex >= 0 ? features[rbIndex] : undefined;
  replayContextRef.current = {
    features,
    result,
    tabName: tab?.name ?? "Component",
    units: doc.units ?? "mm",
    voiceOn: replayVoiceOn,
    cameraOn: replayCameraOn,
  };
  // Track previous step's geometry so volume/body deltas can be explained clearly.
  useEffect(() => {
    if (!replay.active || busy) return;
    if (lastReplayStepIdxRef.current !== rbIndex) {
      if (lastReplayStepIdxRef.current >= -1) prevReplayResultRef.current = result;
      lastReplayStepIdxRef.current = rbIndex;
    }
  }, [replay.active, busy, rbIndex, result]);
  const replayExplanation = useMemo(() => {
    if (!replay.active) return null;
    if (!replayFeature) return explainReplayStart(tab?.name ?? "Component", features.length);
    return explainReplayStep({
      feature: replayFeature,
      index: rbIndex,
      total: features.length,
      def: featureDef(replayFeature.kind),
      allFeatures: features,
      prevResult: prevReplayResultRef.current,
      nextResult: result,
      tabName: tab?.name ?? "Component",
      units: doc.units ?? "mm",
    });
  }, [replay.active, replayFeature, rbIndex, features, result, tab?.name, doc.units]);
  // Manual Prev/Next stepping while paused: smoothly frame the stepped feature and speak it if voice is on.
  const manualCamRef = useRef<number | null>(null);
  const manualStepRef = useRef<number | null>(null);
  const replaySpeedRef = useRef(replay.speed);
  replaySpeedRef.current = replay.speed;
  useEffect(() => {
    if (!replay.active || replay.playing || busy) return;
    if (manualCamRef.current !== rbIndex) {
      manualCamRef.current = rbIndex;
      applyReplayCamera(rbIndex, result);
    }
    if (!replayVoiceOn) {
      manualStepRef.current = null;
      return;
    }
    if (!replayExplanation || manualStepRef.current === rbIndex) return;
    manualStepRef.current = rbIndex;
    const ac = new AbortController();
    if (!replaySpeakerRef.current) replaySpeakerRef.current = createReplaySpeaker();
    setReplaySpeaking(true);
    void replaySpeakerRef.current
      .speak(replayExplanation.speech, { rate: replaySpeedRef.current, signal: ac.signal, onEngine: (st) => { if (!ac.signal.aborted) onReplayEngine(st); } })
      .then((eng) => {
        if (!ac.signal.aborted) {
          setReplaySpeaking(false);
          if (eng !== "none") setReplayEngine(eng);
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) setReplaySpeaking(false);
      });
    return () => {
      ac.abort();
      setReplaySpeaking(false);
    };
  }, [replay.active, replay.playing, busy, rbIndex, result, replayVoiceOn, replayExplanation, applyReplayCamera]);
  useEffect(() => {
    if (replay.playing) {
      manualCamRef.current = rbIndex;
      manualStepRef.current = rbIndex;
    } else if (!replay.active) {
      manualCamRef.current = null;
      manualStepRef.current = null;
    }
  }, [replay.active, replay.playing, rbIndex]);
  // Lifecycle of TTS speaker and camera-takeover tracking across replay sessions.
  useEffect(() => {
    if (replay.active) {
      replayCamStartAt.current = performance.now();
      setReplayUserMovedCam(false);
      return;
    }
    setReplaySpeaking(false);
    setReplayUserMovedCam(false);
    prevReplayResultRef.current = null;
    lastReplayStepIdxRef.current = -2;
    replaySpeakerRef.current?.dispose();
    replaySpeakerRef.current = null;
  }, [replay.active]);
  // Silence TTS immediately when paused or muted.
  useEffect(() => {
    if (!replay.playing || !replayVoiceOn) {
      replaySpeakerRef.current?.stop();
      setReplaySpeaking(false);
    }
  }, [replay.playing, replayVoiceOn]);
  // Clean up TTS speaker on unmount.
  useEffect(() => () => replaySpeakerRef.current?.dispose(), []);
  // The step's feature is selected, so its geometry lights up, and its row is kept in view.
  useEffect(() => {
    if (!replay.active) return;
    setSelection(replayFeature ? new Set([`feature:${replayFeature.id}`]) : new Set());
    document.querySelector(`.ps-tree [data-fi="${rbIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [replay.active, replayFeature, rbIndex]);

  // ------------------------------------------------------------- presence
  const camera = useRef<CameraState | undefined>(undefined);
  const presence = useRef<Collaborator["presence"]>({});
  useEffect(() => {
    presence.current = { tab: tabId };
    session.setPresence({ ...presence.current, camera: camera.current });
  }, [session, tabId]);
  const onCamera = useCallback((c: CameraState) => {
    camera.current = c;
    session.setPresence({ ...presence.current, camera: c });
  }, [session]);

  // ------------------------------------------------------------- regeneration
  // The server regenerates what it holds. After our own edit, rebuild again
  // once the server has echoed it, in case the first request got there first:
  // the op goes over the WebSocket and the rebuild over HTTP, and nothing
  // orders the two (the socket may even be reconnecting, holding the op).
  // The second request names every body it holds (known_bodies) and the
  // server's checkpoints have the features, so it costs little and sends no
  // bodies; when it shows the same as the first, the first result stays
  // (sameOutcome), nothing re-renders, and the time shown is the edit's.
  const echo = useRef<number | null>(null);
  const historyLength = session.history().length;
  const [serverTick, setServerTick] = useState(0);
  useEffect(() => {
    if (echo.current != null && historyLength > echo.current) {
      echo.current = null;
      setServerTick((t) => t + 1);
    }
  }, [historyLength]);

  // Part names, materials and colours live in `collections`, so changing them never rebuilds (partProps.ts).
  const geometry = JSON.stringify(ps.features);
  // A configuration that suppresses a folder (`@folder:<id>.suppressed`) depends on who is in it.
  const foldersKey = activeConfig && JSON.stringify(ps.configurations?.[activeConfig] ?? {}).includes('"@folder:') ? ps.collections?.feature_folders ?? null : null;
  const regenKey = JSON.stringify([geometry, scope, ps.configurations, rollback, activeConfig, serverTick, foldersKey]);
  useEffect(() => {
    if (rollback === ROLLBACK_START) {
      setResult(EMPTY_RESULT);
      setBusy(false);
      return;
    }
    const ac = new AbortController();
    setBusy(true);
    const t = setTimeout(() => {
      regen
        .regen(doc, tabId, rollback, activeConfig, { signal: ac.signal })
        .then((r) => {
          if (ac.signal.aborted) return;
          // The moved bodies are in this result, so the drag preview must not translate them twice.
          if (poseHold.current) {
            poseHold.current = null;
            setPlacements(null);
          }
          setResult((prev) => (sameOutcome(prev, r) ? prev : r));
        })
        .catch((e) => {
          if (ac.signal.aborted || isAbortError(e)) return;
          // Keep the last geometry on screen and say what went wrong.
          setResult((prev) => ({ ...(prev ?? EMPTY_RESULT), offline: true, message: friendlyError(e) }));
        })
        .finally(() => !ac.signal.aborted && setBusy(false));
    }, 60);
    return () => {
      ac.abort();
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regenKey, tabId, regen]);
  // A result is timed to its first frame only when it is what the canvas shows; under a dialog's
  // preview it is drawn later, after the user's own pause, which is not the rebuild's time.
  const timedResult = useRef<RegenResult | null>(null);
  useEffect(() => {
    if (result === timedResult.current) return;
    timedResult.current = result;
    drawWait.current = result?.client && shownRef.current === result ? result : null;
  }, [result]);
  const onBodiesDrawn = useCallback((at: number) => {
    const r = drawWait.current;
    if (!r?.client) return;
    drawWait.current = null;
    markDrawn(r.client, at);
    setDrawn({ result: r, at });
  }, []);
  useEffect(() => {
    if (busy) return;
    const waiting = idleWaiters.current;
    idleWaiters.current = [];
    for (const fn of waiting) fn();
  }, [busy]);
  // Left in the middle of a rebuild, which goes with it: a request that carries on (runs.ts) must not wait for it.
  useEffect(() => () => {
    busyRef.current = false;
    for (const fn of idleWaiters.current.splice(0)) fn();
  }, []);

  // The feature being edited and what it needs.
  const draftDef = draft ? featureDef(draft.kind) ?? null : null;
  const current = draft && !draft.isNew ? ps.features[draft.id] : undefined;
  const pOps = draft && draftDef
    ? [
        ...placedSketches.map((feature): Op => ({ op: "add_feature", tab: tabId, feature })),
        ...previewOps(draft, tabId, current),
      ]
    : [];
  const blocker = draft && draftDef ? previewBlocker(draftDef, draft.params, evaluate) : null;
  // A preview rebuilds up to the edited feature, or to the rollback bar when that is further down.
  const previewRollback = !draft ? null
    : draft.isNew ? (rollback == null ? null : draft.id)
    : rollback == null ? null
    : (index.get(draft.id) ?? 0) <= rbIndex ? rollback : draft.id;
  // A provider with no kernel behind it (local mode) has nothing to show for a preview.
  const canPreview = !isLocal && (!!regen.previews || !result?.offline);
  const previewKey = draft && pOps.length && !blocker && canPreview ? JSON.stringify([pOps, previewRollback, activeConfig, geometry, scope, ps.configurations]) : null;
  const [preview, setPreview] = useState<{ draft: string; key: string; result: RegenResult } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const previewLoop = useRef<PreviewLoop<PreviewJob> | null>(null);
  if (!previewLoop.current) {
    previewLoop.current = createPreviewLoop<PreviewJob>({
      onStart: () => setPreviewing(true),
      onIdle: () => setPreviewing(false),
      run: async (job, signal) => {
        // A provider that cannot apply `preview` itself regenerates a draft copy of the document.
        let source: Document = job.doc;
        if (!job.regen.previews) {
          try {
            for (const op of job.ops) source = local_docApply(source, op);
          } catch {
            source = job.doc;
          }
        }
        try {
          const r = await job.regen.regen(source, job.tabId, job.rollback, job.config, { preview: job.ops, signal });
          if (signal.aborted) return;
          setPreview({ draft: job.draftId, key: job.key, result: r });
          setPreviewError(null);
        } catch (e) {
          if (signal.aborted || isAbortError(e)) return;
          setPreviewError(friendlyError(e, { fallback: "The preview could not be built. Done still saves your changes." }));
        }
      },
    });
  }

  useEffect(() => {
    const loop = previewLoop.current!;
    if (!previewKey || !draft) {
      loop.set(null);
      return;
    }
    loop.set({ key: previewKey, draftId: draft.id, ops: pOps, rollback: previewRollback, doc, regen, tabId, config: activeConfig });
    // The key already covers the draft inputs this job was built from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  useEffect(() => () => previewLoop.current?.set(null), []);

  // The model just before the edited feature, for picking while a selection field is active.
  const preRollback = draft && !draft.isNew ? (() => {
    const i = index.get(draft.id) ?? 0;
    return i > 0 ? features[i - 1].id : ROLLBACK_START;
  })() : null;
  const preKey = draft && !draft.isNew && activeField ? JSON.stringify([preRollback, activeConfig, geometry, scope, ps.configurations, serverTick]) : null;
  const [pre, setPre] = useState<{ key: string; result: RegenResult } | null>(null);
  useEffect(() => {
    // Picking again in the same state reuses the model already built.
    if (!preKey || pre?.key === preKey) return;
    if (preRollback === ROLLBACK_START) {
      setPre({ key: preKey, result: EMPTY_RESULT });
      return;
    }
    const ac = new AbortController();
    regen
      .regen(doc, tabId, preRollback, activeConfig, { signal: ac.signal, lane: "pick" })
      .then((r) => !ac.signal.aborted && setPre({ key: preKey, result: r }))
      .catch(() => {
        /* the committed model stays on screen */
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preKey]);

  // What the canvas shows. A finished preview is drawn even while a selection
  // field is active: that is the live fillet, extrude, or other operation.
  // Picks still use the model from before the feature (`pickModel`), so the
  // original edges and profiles stay selectable.
  const livePreview = draft && preview?.draft === draft.id ? preview : null;
  // R7-A: picking trim pieces shows the untrimmed surfaces, like a selection field shows the model before the feature.
  const trimPicking = trimPick && draft?.kind === "trim" && !activeField && !readOnly;
  useEffect(() => setTrimPick(false), [draft?.id]);
  const picking = !!draft && (!!activeField || trimPicking);
  // A Mate moves a part. While one of its picks is made the parts stay where they are, so a click lands on the
  // part drawn there: with the preview drawn, picks would go to the unmoved part, which is not on screen.
  const showingPreview = !!(draft && pOps.length && livePreview) && !(draft.kind === "mate" && picking);
  const shown: RegenResult | null = !draft ? aiPreview ?? result
    : showingPreview ? livePreview.result
    : picking ? (draft.isNew ? result : pre?.result ?? result)
    : result;
  shownRef.current = shown;
  // Plane features where the rebuild put them (the plane in an open Plane dialog too, from its preview),
  // drawn in the view with their names so a new plane is seen at once.
  const shownPlanes = shown?.planes ?? result?.planes;
  const featurePlanes = useMemo((): FeaturePlaneDef[] => {
    const named = new Map<string, string>();
    for (const f of features) if (f.kind === "plane" && !f.suppressed) named.set(f.id, f.name);
    if (draft?.kind === "plane") named.set(draft.id, draft.name || draft.baseName);
    const out: FeaturePlaneDef[] = [];
    for (const [id, name] of named) {
      const fr = shownPlanes?.[`feature:${id}`];
      if (fr) out.push({ ref: `feature:${id}`, label: name, origin: fr.origin, x: fr.x, y: fr.y, n: fr.n });
    }
    return out;
  }, [features, draft?.kind, draft?.id, draft?.name, draft?.baseName, shownPlanes]);
  const pickModelBase = !showingPreview || !picking ? null
    : (draft.isNew ? result?.bodies : (pre?.result ?? result)?.bodies) ?? EMPTY_RESULT.bodies;
  // Curves and in-context ghosts are picked like the model (R6).
  const pickCurves = pickModelBase ? curvesBody(draft?.isNew ? result : pre?.result ?? result) : null;
  const pickModel = pickModelBase && (pickCurves || sctx.ghosts.length) ? [...pickModelBase, ...r6Extras(pickCurves, sctx.ghosts)] : pickModelBase;
  // Everything a selection field could take now, for its list (RefField ↓): the
  // keyboard's way to pick, since a canvas pick needs the pointer (WCAG 2.1.1).
  // Lists and chip names come from the model before the feature whether or not a field is active, so they never
  // change under an open list when a preview lands or a field loses focus (R5F-12).
  const beforeFeature = draft ? (draft.isNew ? result : pre?.result ?? result) : null;
  const refBodies = pickModel ?? (beforeFeature ?? shown)?.bodies ?? [];
  /** A helix or spiral's polyline, from its start: the preview's for the one in the dialog, else the model's. */
  function helixCurve(featureId: string): Float32Array | undefined {
    const kind = draft?.id === featureId ? draft.kind : ps.features[featureId]?.kind;
    if (kind !== "helix") return undefined;
    const from = (r: RegenResult | null | undefined) => r?.curves?.find((c) => c.feature === featureId)?.points;
    return from(livePreview?.result) ?? from(beforeFeature) ?? from(result);
  }
  /** Whether `ref` is a construction curve of its sketch (`sline:<sketch>:<entity>`). */
  const isConstructionCurve = (ref: string): boolean => {
    const sid = ref.startsWith("sline:") ? sketchOfRef(ref) : null;
    const f = sid ? ps.features[sid] : undefined;
    return !!f && constructionOf(f).has(ref.slice(`sline:${sid}:`.length));
  };
  /** Regions other features already use (not the one in the dialog). */
  const regionsUsed = () => regionUse(features, draft?.id ?? null);
  /** The sketch a profile list is about: the one the dialog already holds regions of, else the one just finished. */
  const regionsCurrent = (): string | null => {
    const held = draft ? Object.values(draft.params).flatMap((v) => (v.t === "refs" ? v.v : [])).map(regionSketch).find((x): x is string => !!x) : undefined;
    return held ?? finished?.id ?? null;
  };
  /** A list row's group, quiet look, note and chain (RefField): which sketch, "used by Extrude 1", a path's chain. */
  const fieldListInfo = (select: SelectKind, ref: string): ListInfo | undefined => {
    if (select === "sketch_regions") {
      const sid = regionSketch(ref);
      if (!sid) return undefined;
      const by = regionsUsed().get(ref);
      const name = ps.features[sid]?.name ?? "Sketch";
      return { group: sid === regionsCurrent() ? `${name} · in play` : name, muted: !!by, note: by ? `used by ${by.join(", ")}` : undefined };
    }
    if (select === "path" && ref.startsWith("sline:")) {
      const sid = sketchOfRef(ref);
      const f = sid ? ps.features[sid] : undefined;
      if (f?.kind !== "sketch") return undefined;
      const cons = constructionOf(f);
      const sk = asSketch(f.params.geometry?.t === "json" ? f.params.geometry.v : null);
      return { chain: chainOf(sk, ref.slice(`sline:${sid}:`.length), cons).filter((id) => !cons.has(id)).map((id) => `sline:${sid}:${id}`) };
    }
    return undefined;
  };
  /** A profile list's "Select all": the regions of the sketch in play, not every sketch's (book survey 3D-14). */
  const fieldSelectAll = (select: SelectKind, chosen: string[]): { label: string; refs: string[] } | null => {
    if (select !== "sketch_regions") return null;
    const all = fieldCandidates(select);
    const { refs, sketches } = regionsInPlay(all, chosen, finished?.id ?? null);
    const regions = refs.filter((r) => r.startsWith("region:")).length;
    const names = sketches.map((id) => ps.features[id]?.name ?? "the sketch").join(", ");
    return { label: `Select all of ${names} (${regions})`, refs };
  };
  const fieldCandidates = (select: SelectKind): string[] => weldCandidates(draft?.kind, select, allCandidates(select), (beforeFeature ?? shown)?.members ?? {});
  const allCandidates = (select: SelectKind): string[] => {
    const bodies = refBodies.filter((b) => !b.ghost && b.id !== CURVES_BODY && !b.id.startsWith("ctxi:"));
    const faces = (planar: boolean) => bodies.flatMap((b) => b.faceInfo.filter((f) => !planar || f.type.startsWith("plan")).map((f) => f.ref));
    switch (select) {
      // The sketch in play first, then newest first; used regions after unused ones (3d-d-11, phase 3 3D-18/23).
      case "sketch_regions": {
        const before = (sid: string) => !draft || (ps.features[sid]?.order ?? -Infinity) < draft.order || !ps.features[sid];
        const sketches = [...sketchRegions].filter(([sid]) => before(sid)).map(([id, regions]) => ({ id, refs: regions.map((r) => `region:${id}:${r.id}`) }));
        return orderRegionRefs(sketches, regionsCurrent(), regionsUsed());
      }
      // Revolve, Circular pattern, Helix…: the principal axes, sketch lines (construction ones included), newest sketch
      // first, then straight or circular model edges and round faces (book survey 3d-b-04: the list was empty).
      case "axis": return [...new Set([
        "axis:x", "axis:y", "axis:z",
        ...features.filter((f) => f.kind === "sketch" && !f.suppressed && f.id !== draft?.id && (!draft || f.order < draft.order)).reverse()
          .flatMap((f) => asSketch(f.params.geometry?.t === "json" ? f.params.geometry.v : null).entities.filter((e) => e.type === "line" && !e.id.startsWith("ref")).map((e) => `sline:${f.id}:${e.id}`)),
        ...bodies.flatMap((b) => (b.edges ?? []).filter((e) => axisLikeEdge(e.points)).map((e) => e.ref)),
        ...bodies.flatMap((b) => b.faceInfo.filter((f) => !!f.axis).map((f) => f.ref)),
      ])];
      // R6: sketch curves, curve features' curves, model edges and other parts' edges in context.
      // Construction curves are left out: a tangent arc's radius line ticked into a path broke it in pieces (3D-15).
      case "path": return [...new Set([
        ...features.filter((f) => f.kind === "sketch" && !f.suppressed && f.id !== draft?.id).flatMap((f) => {
          const cons = constructionOf(f);
          return asSketch(f.params.geometry?.t === "json" ? f.params.geometry.v : null).entities.filter((e) => !cons.has(e.id)).map((e) => `sline:${f.id}:${e.id}`);
        }),
        ...((beforeFeature ?? shown)?.curves ?? []).filter((c) => c.feature !== draft?.id).map((c) => c.ref),
        ...bodies.flatMap((b) => (b.edges ?? []).map((e) => e.ref)),
        ...sctx.candidates("path"),
      ])];
      case "edges": return bodies.flatMap((b) => (b.edges ?? []).map((e) => e.ref));
      case "faces": return faces(false);
      case "planar_faces": return faces(true);
      // Plane features too (Mirror's plane, an offset's reference): any feature before this one the rebuild made a plane of.
      case "plane": {
        const made = (beforeFeature ?? shown)?.planes ?? {};
        const planeFeatures = features.filter((f) => f.id !== draft?.id && (!draft || f.order < draft.order) && !f.suppressed && made[`feature:${f.id}`]).map((f) => `feature:${f.id}`);
        return [...ORIGIN_PLANE_REFS, ...planeFeatures, ...faces(true), ...Object.keys(contextPlanes(doc, tabId)), ...sctx.candidates("plane")];
      }
      // Mate: any face, then edges (round ones are the useful picks), then the origin planes.
      case "connector": return [...faces(false), ...bodies.flatMap((b) => (b.edges ?? []).map((e) => e.ref)), ...ORIGIN_PLANE_REFS];
      case "bodies": return bodies.map((b) => `body:${b.id}`);
      // R7-A: whole surfaces first, then any face.
      case "surfaces": return [...bodies.filter((b) => b.kind === "surface").map((b) => `body:${b.id}`), ...faces(false)];
      case "features": return features.filter((f) => f.kind !== "sketch" && f.id !== draft?.id).map((f) => `feature:${f.id}`);
      case "sketch_points": {
        // Every sketch's hole points, and for Hole each such sketch as a whole (F11).
        const sks = locationSketches().map((s) => ({ s, holes: holePointsOf(s.sketch, s.construction).length, pts: sketchPoints(s.sketch, s.construction) })).filter((x) => x.pts.length);
        const whole = draft?.kind === "hole" ? sks.filter((x) => x.holes).map((x) => `feature:${x.s.id}`) : [];
        return [...whole, ...sks.flatMap((x) => x.pts.map((id) => `spoint:${x.s.id}:${id}`)), ...sctx.candidates("sketch_points")];
      }
      default: return [];
    }
  };
  const draftStatus = draft ? (livePreview?.result.features[draft.id] ?? (!draft.isNew && !pOps.length ? result?.features[draft.id] : undefined)) : undefined;

  // ------------------------------------------------------------- sketches shown in 3D
  const frameOf = useCallback(
    (f: Feature): Frame | null => sketchFeatureFrame(f, { ...contextPlanes(session.doc(), tabId), ...(shown?.planes ?? result?.planes) }, shown?.bodies ?? result?.bodies, shown?.sketchFrames ?? result?.sketchFrames),
    [shown, result],
  );
  const frameOfRef = useRef(frameOf);
  frameOfRef.current = frameOf;

  const sketchKey = useMemo(
    () => JSON.stringify([features.filter((f) => f.kind === "sketch").map((f) => [f.id, f.suppressed, f.params.geometry, f.params.construction]), scope]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ps.features, scope],
  );
  // Where the kernel put each sketch's projected geometry at the last rebuild (F5).
  const projectionsNow = (shown ?? result)?.projections;
  const projectionsSig = useMemo(() => JSON.stringify(projectionsNow ?? null), [projectionsNow]);
  // The edges of each face sketch's face, which bound its regions (region_rule 2).
  const sketchBoundsNow = (shown ?? result)?.sketchBounds;
  const boundsSig = useMemo(() => JSON.stringify(sketchBoundsNow ?? null), [sketchBoundsNow]);
  // Per-sketch evaluation cache so editing one sketch or hovering never re-solves
  // unrelated heavy sketches (e.g. 400+ constraint petal rings).
  const sketchEvalCache = useRef(new Map<string, CachedSketchEval>());
  const [deferredSketchState, setDeferredSketchState] = useState<Map<string, SketchState>>(() => new Map());
  // Regions and the constraint state of every sketch: the tree marks under-defined ones "(−)".
  const sketchInfo = useMemo(() => {
    const regions = new Map<string, Region[]>();
    const state = new Map<string, SketchState>();
    const sketches = new Map<string, { sketch: Sketch; construction: string[] }>();
    const deferred: { id: string; sketch: Sketch }[] = [];
    const cache = sketchEvalCache.current;
    const activeIds = new Set<string>();
    for (const f of features) {
      if (f.kind !== "sketch" || f.suppressed) continue;
      activeIds.add(f.id);
      const proj = projectionsNow?.[f.id];
      const bounds = sketchBoundsNow?.[f.id];
      const prev = cache.get(f.id);
      if (
        prev &&
        prev.geom === f.params.geometry &&
        prev.cons === f.params.construction &&
        prev.proj === proj &&
        prev.bounds === bounds &&
        prev.scope === scope
      ) {
        regions.set(f.id, prev.regions);
        sketches.set(f.id, { sketch: prev.sketch, construction: prev.construction });
        if (prev.state) {
          state.set(f.id, prev.state);
        } else if (prev.sketch.entities.length) {
          deferred.push({ id: f.id, sketch: prev.sketch });
        }
        continue;
      }
      const { sketch, construction, solvedStatus } = sketchOf(f, scope, proj);
      let regs: Region[];
      try {
        regs = local.sketchRegions<Region[]>(sketch, construction, bounds);
      } catch {
        regs = [];
      }
      let st: SketchState | undefined;
      if (sketch.entities.length) {
        if (solvedStatus) {
          st = statusToSketchState(solvedStatus);
        } else if (sketch.constraints.length <= 40) {
          try {
            st = statusToSketchState(local.sketchSolve<SolveResult>(sketch).status);
          } catch {
            /* no state shown */
          }
        } else {
          // Defer heavy-sketch tree badge solving off the initial render frame so
          // opening PartStudio stays instant and interactive.
          deferred.push({ id: f.id, sketch });
        }
      }
      cache.set(f.id, {
        geom: f.params.geometry,
        cons: f.params.construction,
        proj,
        bounds,
        scope,
        sketch,
        construction,
        regions: regs,
        state: st,
      });
      regions.set(f.id, regs);
      sketches.set(f.id, { sketch, construction });
      if (st) state.set(f.id, st);
    }
    for (const id of cache.keys()) {
      if (!activeIds.has(id)) cache.delete(id);
    }
    return { regions, state, sketches, deferred };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchKey, projectionsSig, boundsSig]);
  // Resolve deferred heavy-sketch status badges one per tick so the UI thread never freezes.
  useEffect(() => {
    const queue = sketchInfo.deferred;
    if (!queue.length) return;
    let cancelled = false;
    let idx = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const step = () => {
      if (cancelled || idx >= queue.length) return;
      const { id, sketch } = queue[idx++];
      try {
        const st = statusToSketchState(local.sketchSolve<SolveResult>(sketch).status);
        const cached = sketchEvalCache.current.get(id);
        if (cached && cached.sketch === sketch) cached.state = st;
        if (!cancelled) {
          setDeferredSketchState((prev) => {
            if (prev.get(id) === st) return prev;
            const next = new Map(prev);
            next.set(id, st);
            return next;
          });
        }
      } catch {
        /* ignore */
      }
      if (!cancelled && idx < queue.length) {
        timer = setTimeout(step, 0);
      }
    };
    timer = setTimeout(step, 0);
    return () => {
      cancelled = true;
      if (timer != null) clearTimeout(timer);
    };
  }, [sketchInfo]);
  const sketchRegions = sketchInfo.regions;
  const regionFollowSig = useMemo(
    () => `${busy}|${sketchKey}|${JSON.stringify(features.filter((f) => f.kind !== "sketch").map((f) => [f.id, f.params]))}`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busy, sketchKey, ps.features],
  );
  // Profiles keep their regions when a sketch change renames one (R5F-19); see useRegionFollow.
  useRegionFollow({
    tab: tabId,
    enabled: !readOnly && !sketching && !draft,
    features,
    regionsOf: (sk) => sketchRegions.get(sk)?.map((r) => r.id) ?? null,
    statusOf: (id) => (busy ? undefined : result?.features[id]),
    signature: regionFollowSig,
    apply: (op, label) => apply(op, label),
    reselect: (id) => {
      const f = ps.features[id];
      if (f) editFeature(f);
    },
  });

  // Sketches a rebuilt feature uses hide by default, under the solid that
  // replaces them (PS-12). Without a kernel (local mode) no solid does, so
  // they stay. The draft hides its sketches once the canvas shows a model
  // with it: its preview, or the committed model while nothing changed.
  const solidsShown = !result?.offline || !!result?.bodies.length;
  const draftShown = !!draft && !picking && (pOps.length ? !!livePreview : !draft.isNew && !isRolledBack(draft.id));
  const consumed = useMemo(() => {
    if (!solidsShown) return new Set<string>();
    const users = features.filter((f) => !isRolledBack(f.id) && f.id !== draft?.id);
    if (draft && draftShown) users.push({ id: draft.id, name: draft.name, order: draft.order, kind: draft.kind, params: draft.params, suppressed: false });
    return consumedSketches(users);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ps.features, rbIndex, draft, draftShown, solidsShown]);
  const sketchShown = (f: Feature) => sketchShownOverride.get(f.id) ?? (sketchVis === "all" ? true : sketchVis === "none" ? false : !consumed.has(f.id));
  /** The master Sketches setting; the per-sketch eyes start over from it (the eye is an exception to it). */
  const setSketchVis = (v: SketchVisibility) => {
    setSketchVisRaw(v);
    setSketchShownOverride((m) => new Map([...m].filter(([id]) => ps.features[id]?.kind !== "sketch")));
  };
  const isSketchId = (id: string) => ps.features[id]?.kind === "sketch";
  // A selected sketch (in the list, or one of its curves, points or regions) shows ghosted even when
  // it is hidden: what the solid hides is drawn as hidden lines, so it can be found and picked.
  // So does the sketch of a region or curve pointed at in a selection list or chip, hidden or used up, so the row can be seen.
  // And the sketches of the regions an open dialog holds while a region field is picking, so a profile under a part
  // stays in view while it is picked. Not while other fields are edited: the profile then lies under the feature's
  // own preview, and its fill and hidden lines showing through made the preview look muddy.
  const pickingRegions = !!activeField && acceptsRef(activeField.select, "region:");
  const ghostSketches = new Set([...selection, ...(chipHover ? [chipHover] : []), ...(draft && !sketching && pickingRegions ? refsIn(draft.params).filter((r) => r.startsWith("region:")) : [])].map((r) => sketchIdOfRef(r, isSketchId)).filter((x): x is string => !!x));
  const pickThroughOn = altHeld && !sketching;
  const sketchDisplayed = (f: Feature) =>
    f.kind === "sketch" && !f.suppressed && f.id !== sketching?.id && !isRolledBack(f.id) && (sketchShown(f) || ghostSketches.has(f.id) || pickThroughOn);

  const fieldRefs = draft && activeField ? refsOf(draft.params[activeField.key]) : [];
  const shownHover = chipHover ?? hover;
  const selectedSketches = new Set([...selection].filter((r) => r.startsWith("feature:") && ps.features[r.slice(8)]?.kind === "sketch").map((r) => r.slice(8)));
  const hoverSketch = shownHover?.startsWith("feature:") ? shownHover.slice(8) : null;
  const layers = useRef(new Map<string, LayerEntry>());
  useEffect(() => {
    if (!overlay) return;
    const want = new Set<string>();
    // Regions the dialog has chosen, in any of its fields, and the selection outside dialogs.
    const marked = new Set([...(draft ? refsIn(draft.params) : []), ...selection].filter((r) => r.startsWith("region:")));
    const placedIds = new Set(placedSketches.map((f) => f.id));
    for (const f of [...features, ...placedSketches]) {
      if (!placedIds.has(f.id) && !sketchDisplayed(f)) continue;
      const frame = frameOf(f);
      if (!frame) continue;
      want.add(f.id);
      let layer = layers.current.get(f.id);
      if (!layer || layer.theme !== theme || JSON.stringify(layer.layer.frame) !== JSON.stringify(frame)) {
        if (layer) layer.layer.dispose();
        // A finished sketch draws no labels (SK-16): only its curves and regions, as S3 asked.
        // The viewport's own layer (C2): passive, depth-tested and in the single ray cast. Picking here needs its hit tests.
        const made = overlay.createSketchLayer(f.id, frame);
        if (!(made instanceof SketchLayer)) made.dispose();
        const own = made instanceof SketchLayer ? made : new SketchLayer(overlay, frame, theme, f.id);
        layer = { id: f.id, layer: own, theme, sig: "", entityIds: new Set(), pointIds: new Set() };
        layers.current.set(f.id, layer);
      }
      layer.layer.setGhost(ghostSketches.has(f.id) || pickThroughOn);
      const regs = sketchRegions.get(f.id) ?? [];
      // A sketch selected (or hovered) in the feature list shows all of its regions.
      const whole = selectedSketches.has(f.id) || hoverSketch === f.id;
      const selIds = regs.filter((r) => whole || marked.has(`region:${f.id}:${r.id}`)).map((r) => r.id);
      // Hole locations picked (or placed on a face) show as selected points.
      const prefix = `spoint:${f.id}:`;
      const selectedPoints = new Set(
        [...(draft ? refsIn(draft.params) : []), ...selection].filter((r) => r.startsWith(prefix)).map((r) => r.slice(prefix.length)),
      );
      const hovOf = (p: string) => (shownHover?.startsWith(p) ? shownHover.slice(p.length) : null);
      const hov = hovOf(`region:${f.id}:`) ?? hovOf(prefix) ?? hovOf(`sline:${f.id}:`);
      // Not used by any feature yet: it stays filled and in the sketch colour after Finish.
      const open = !placedIds.has(f.id) && !consumed.has(f.id);
      const proj = projectionsNow?.[f.id];
      const uiSig = `${selIds.join(",")}|${[...selectedPoints].join(",")}|${hov ?? ""}|${regs.length}|${open ? 1 : 0}`;
      if (
        uiSig === layer.sig &&
        layer.geomRef === f.params.geometry &&
        layer.consRef === f.params.construction &&
        layer.projRef === proj &&
        layer.regsRef === regs &&
        layer.scopeRef === scope
      ) {
        continue;
      }
      layer.sig = uiSig;
      layer.geomRef = f.params.geometry;
      layer.consRef = f.params.construction;
      layer.projRef = proj;
      layer.regsRef = regs;
      layer.scopeRef = scope;
      const { sketch, construction } = sketchInfo.sketches.get(f.id) ?? sketchOf(f, scope, proj);
      layer.pointIds = new Set(sketch.points.map((p) => p.id));
      layer.entityIds = new Set(sketch.entities.map((e) => e.id));
      layer.layer.update({
        sketch: visibleSketch(sketch), construction: new Set(construction), regions: regs, selected: selectedPoints, selectedRegions: new Set(selIds), hover: hov,
        constrainedPoints: new Set(sketch.points.map((p) => p.id)), preview: [], open,
      });
    }
    for (const [id, l] of layers.current) {
      if (!want.has(id)) {
        l.layer.dispose();
        layers.current.delete(id);
      }
    }
  });
  useEffect(() => () => {
    for (const l of layers.current.values()) l.layer.dispose();
    layers.current.clear();
  }, []);

  // ------------------------------------------------------------- pointer bookkeeping
  // The viewport reports a pick without the pointer position; sketch picking
  // needs it, and one press must never yield two picks (PS-3).
  const ptr = useRef<{ press: number; claimed: number; at: { x: number; y: number } | null; inside: boolean }>({ press: 0, claimed: -1, at: null, inside: false });
  const altRef = useRef(false);
  const setAlt = (on: boolean) => {
    if (altRef.current === on) return;
    altRef.current = on;
    setAltHeld(on);
  };
  const lastToggle = useRef<{ ref: string; t: number } | null>(null);
  useEffect(() => {
    if (!overlay) return;
    const dom = overlay.dom;
    const p = ptr.current;
    // Capture phase: these run before the viewport's own listeners on the canvas.
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      p.press++;
      p.at = { x: e.clientX, y: e.clientY };
    };
    const at = (e: PointerEvent) => {
      p.at = { x: e.clientX, y: e.clientY };
      p.inside = true;
    };
    const leave = () => {
      p.inside = false;
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointerup", at, true);
    dom.addEventListener("pointermove", at, true);
    dom.addEventListener("pointerleave", leave, true);
    return () => {
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointerup", at, true);
      dom.removeEventListener("pointermove", at, true);
      dom.removeEventListener("pointerleave", leave, true);
    };
  }, [overlay]);
  // Alt held over the canvas area (overlays, chips and labels included, not only the bare canvas):
  // pick-through. Tracked from the window so a chip under the pointer never hides it.
  useEffect(() => {
    let last: { x: number; y: number } | null = null;
    const over = () => {
      const r = canvasBox.current?.getBoundingClientRect();
      return !!(r && last && last.x >= r.left && last.x <= r.right && last.y >= r.top && last.y <= r.bottom);
    };
    const move = (e: PointerEvent) => {
      last = { x: e.clientX, y: e.clientY };
      setAlt(e.altKey && over());
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Alt") return;
      const here = over();
      // Alt over the canvas is pick-through, not the browser's menu bar (which opens on release).
      if (here) e.preventDefault();
      setAlt(e.type === "keydown" && here);
    };
    const off = () => setAlt(false);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", off);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The mini-toolbar stays beside the pick only until the view moves.
  useEffect(() => (overlay ? overlay.onCameraChange(() => setMiniAt(null)) : undefined), [overlay]);

  // Left-drag a body in the view plane. A click still selects; the move starts after a few pixels
  // and becomes a Transform feature on release. Right-drag keeps orbiting.
  useEffect(() => {
    if (!overlay) return;
    const dom = overlay.dom;
    let arm: {
      pointer: number;
      x: number;
      y: number;
      ids: string[];
      planeN: [number, number, number];
      planeP: [number, number, number];
      start: [number, number, number];
      bases: Map<string, Float32Array | undefined>;
      active: boolean;
      dx: number;
      dy: number;
      dz: number;
      grabbed: string;
    } | null = null;
    let raf = 0;
    let pending: Record<string, Float32Array> | null = null;
    const flush = () => {
      raf = 0;
      if (pending) setPlacements(pending);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (overlay.overViewControls?.(e) || sectionPickingRef.current) return;
      const live = dragLive.current;
      if (live.readOnly || live.sketching || live.draft) return;
      const hit = hoverRef.current;
      if (!hit) return;
      const grabbed = hit.body || bodyOfRef(live.bodies, hit.ref);
      if (!grabbed) return;
      // Fixed parts stay; grabbing only fixed ones explains instead of moving.
      const ids = dragBodies(live.bodies, [...live.selection], grabbed, live.fixed);
      const n = new THREE.Vector3();
      overlay.camera().getWorldDirection(n);
      const planeN: [number, number, number] = [n.x, n.y, n.z];
      const planeP: [number, number, number] = [hit.point[0], hit.point[1], hit.point[2]];
      const ray = pointerRay(overlay.camera(), dom, e.clientX, e.clientY);
      const start = rayPlane(ray.origin, ray.dir, planeP, planeN) ?? planeP;
      const bases = new Map(ids.map((id) => [id, live.bodies.find((b) => b.id === id)?.matrix] as const));
      arm = { pointer: e.pointerId, x: e.clientX, y: e.clientY, ids, planeN, planeP, start, bases, active: false, dx: 0, dy: 0, dz: 0, grabbed: live.name(grabbed) };
    };
    const move = (e: PointerEvent) => {
      if (!arm || e.pointerId !== arm.pointer) return;
      if (!arm.active) {
        if (Math.hypot(e.clientX - arm.x, e.clientY - arm.y) < 5) return;
        arm.active = true;
        dragging.current = true;
        dom.setPointerCapture?.(e.pointerId);
        dom.style.cursor = arm.ids.length ? "grabbing" : "not-allowed";
        setMiniAt(null);
        if (!arm.ids.length) toast({ title: `${arm.grabbed} is fixed`, description: "It stays where it is. Unfix it from its menu to drag it.", tone: "warning" });
      }
      if (!arm.ids.length) return;
      const ray = pointerRay(overlay.camera(), dom, e.clientX, e.clientY);
      const now = rayPlane(ray.origin, ray.dir, arm.planeP, arm.planeN);
      if (!now) return;
      arm.dx = now[0] - arm.start[0];
      arm.dy = now[1] - arm.start[1];
      arm.dz = now[2] - arm.start[2];
      const pose: Record<string, Float32Array> = {};
      for (const id of arm.ids) pose[id] = translateMatrix(arm.bases.get(id), arm.dx, arm.dy, arm.dz);
      pending = pose;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const up = (e: PointerEvent) => {
      if (!arm || e.pointerId !== arm.pointer) return;
      const done = arm;
      arm = null;
      dragging.current = false;
      dom.style.cursor = "";
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (!done.active || !done.ids.length) return;
      if (pending) setPlacements(pending);
      pending = null;
      if (Math.hypot(done.dx, done.dy, done.dz) < 0.01) {
        setPlacements(null);
        return;
      }
      commitMoveRef.current(done.ids, done.dx, done.dy, done.dz);
    };
    const cancel = (e: PointerEvent) => {
      if (!arm || e.pointerId !== arm.pointer) return;
      const wasActive = arm.active;
      arm = null;
      dragging.current = false;
      dom.style.cursor = "";
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      pending = null;
      if (wasActive) setPlacements(null);
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointermove", move, true);
    dom.addEventListener("pointerup", up, true);
    dom.addEventListener("pointercancel", cancel, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      dragging.current = false;
      dom.style.cursor = "";
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointermove", move, true);
      dom.removeEventListener("pointerup", up, true);
      dom.removeEventListener("pointercancel", cancel, true);
    };
  }, [overlay]);

  const pickableSketches = (): PickableSketch[] => [...layers.current.values()];
  holePointLive.current.enabled = !!draft && !readOnly && activeField?.select === "sketch_points";

  // Drag a hole-location point on the face it was placed on, while Locations is active.
  useEffect(() => {
    if (!overlay) return;
    const dom = overlay.dom;
    let arm: { pointer: number; x: number; y: number; ref: string; active: boolean } | null = null;
    const movePoint = (ref: string, clientX: number, clientY: number): boolean => {
      const parsed = parseSketchPointRef(ref);
      if (!parsed) return false;
      const placed = placedSketchesRef.current.find((f) => f.id === parsed.sketchId);
      if (!placed) return false;
      const frame = frameOfRef.current(placed);
      if (!frame) return false;
      const ray = pointerRay(overlay.camera(), dom, clientX, clientY);
      const world = rayPlane(ray.origin, ray.dir, frame.origin, frame.n);
      if (!world) return false;
      const [x, y] = worldToSketch(frame, world);
      const geom = placed.params.geometry;
      const sketch = relocatePoint(asSketch(geom?.t === "json" ? geom.v : null), parsed.pointId, x, y);
      const next: Feature = { ...placed, params: { ...placed.params, geometry: { t: "json", v: sketch } } };
      setPlacedSketches((list) => list.map((f) => (f.id === placed.id ? next : f)));
      return true;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !holePointLive.current.enabled || overlay.overViewControls?.(e)) return;
      const sk = pickSketchAt(pickableSketches(), overlay.camera(), overlay.dom, { x: e.clientX, y: e.clientY }, "point");
      if (!sk || !placedSketchesRef.current.some((f) => sk.ref.startsWith(`spoint:${f.id}:`))) return;
      arm = { pointer: e.pointerId, x: e.clientX, y: e.clientY, ref: sk.ref, active: false };
    };
    const move = (e: PointerEvent) => {
      if (!arm || e.pointerId !== arm.pointer) return;
      if (!arm.active) {
        if (Math.hypot(e.clientX - arm.x, e.clientY - arm.y) < 4) return;
        arm.active = true;
        dragging.current = true;
        ptr.current.claimed = ptr.current.press;
        dom.setPointerCapture?.(e.pointerId);
        dom.style.cursor = "grabbing";
      }
      movePoint(arm.ref, e.clientX, e.clientY);
    };
    const up = (e: PointerEvent) => {
      if (!arm || e.pointerId !== arm.pointer) return;
      const dragged = arm.active;
      arm = null;
      dragging.current = false;
      if (dragged) {
        ptr.current.claimed = ptr.current.press;
        if (dom.style.cursor === "grabbing") dom.style.cursor = "";
      }
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointermove", move, true);
    dom.addEventListener("pointerup", up, true);
    dom.addEventListener("pointercancel", up, true);
    return () => {
      dragging.current = false;
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointermove", move, true);
      dom.removeEventListener("pointerup", up, true);
      dom.removeEventListener("pointercancel", up, true);
    };
  }, [overlay]);

  // Mate: the snap points while a pick is made, and a triad where each pick's connector is, or where the preview put
  // them (snapPoints.ts, mateTriads.ts), so the user sees where the mate acts before it is added.
  const mateLayers = useRef<{ snaps: SnapPointLayer; triads: MateTriadLayer } | null>(null);
  useEffect(() => {
    if (!overlay) return;
    const layers = { snaps: new SnapPointLayer(overlay), triads: new MateTriadLayer(overlay) };
    mateLayers.current = layers;
    return () => {
      layers.snaps.dispose();
      layers.triads.dispose();
      mateLayers.current = null;
    };
  }, [overlay]);
  const mateDraft = draft?.kind === "mate" && draftDef ? draft : null;
  const snapShown = mateDraft && activeField?.select === "connector" && !readOnly ? mateSnap : null;
  const snapDraws = snapShown
    ? [
        ...snapShown.points.filter((q) => q.ref !== snapShown.pick?.ref && (!snapShown.pick || q.at.some((c, i) => Math.abs(c - snapShown.pick!.at[i]) > 0.01))).map((q) => ({ at: q.at })),
        ...(snapShown.pick ? [{ at: snapShown.pick.at, label: MATE_POINT_LABEL[snapShown.pick.kind] }] : []),
      ]
    : [];
  const snapKey = JSON.stringify(snapDraws);
  useEffect(() => {
    mateLayers.current?.snaps.set(snapDraws);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapKey, overlay]);
  const matePlaced = mateDraft && showingPreview ? (livePreview?.result.features[mateDraft.id]?.data as { connectors?: unknown } | undefined) : undefined;
  const mateTriadDraws = mateDraft
    ? mateDialogTriads(
        draftDef!.params.filter((q) => q.kind.type === "refs" && isVisible(q, mateDraft.params, draftDef!)).flatMap((q) => {
          const ref = refsOf(mateDraft.params[q.key])[0];
          return ref ? [{ key: q.key, label: q.label, ref }] : [];
        }),
        refBodies,
        shown?.planes ?? result?.planes,
        matePlaced?.connectors ? { name: mateDraft.name || mateDraft.baseName, connectors: matePlaced.connectors } : null,
      )
    : [];
  const triadKey = JSON.stringify([mateTriadDraws, theme]);
  useEffect(() => {
    mateLayers.current?.triads.set(mateTriadDraws, theme === "light" ? "light" : "dark");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triadKey, overlay]);

  // Deform: the control cage in the view (deform/cageOverlay.ts). It draws whatever the Deform dialog's
  // session holds and claims presses on its handles, so they never pick or select.
  useEffect(() => {
    if (!overlay) return;
    const cage = new CageOverlay(overlay, theme === "light" ? "light" : "dark", {
      claim: () => {
        ptr.current.claimed = ptr.current.press;
      },
      setDragging: (on) => {
        dragging.current = on;
      },
    });
    return () => cage.dispose();
  }, [overlay, theme]);
  // A cage left on screen after Apply (Show cage after apply) goes when another dialog opens.
  useEffect(() => {
    const s = deformStore.get();
    if (s?.passive && draft && draft.kind !== "deform") deformStore.set(null);
  }, [draft?.id, draft?.kind]);

  /** The ref a pick puts into the field `select`: the nearest acceptable thing, sketch entities included. */
  const fieldRefAt = (hit: ViewportHit | null, select: SelectKind, at: { x: number; y: number } | null): string | null => {
    // S1's unified picking returns sketch entities itself; take them as they are.
    if (hit && hit.kind.startsWith("sketch-")) return acceptsRef(select, hit.ref) ? hit.ref : null;
    const what = sketchPickOf(select);
    const sk = what && at && overlay ? pickSketchAt(pickableSketches(), overlay.camera(), overlay.dom, at, what) : null;
    const meshRef = hit ? refForField(select, hit.ref, pickModel ?? shown?.bodies ?? []) : null;
    // A sketch on a face is level with it; one under the solid is further away and stays unpicked.
    const slack = overlay ? Math.max(overlay.worldPerPixel() * 3, 1e-6) : 1e-6;
    if (sk && (!hit || sk.depth <= hit.depth + slack)) return sk.ref;
    // The sketch just finished is what a profile field is about: its region wins over a face in front (F13).
    if (sk && finished && what === "region" && sk.ref.startsWith(`region:${finished.id}:`)) return sk.ref;
    return meshRef;
  };

  /** Canvas-relative px of a client point. */
  const inCanvas = (at: { x: number; y: number } | null) => {
    const r = canvasBox.current?.getBoundingClientRect();
    return at && r ? { x: at.x - r.left, y: at.y - r.top } : null;
  };

  // ------------------------------------------------------------- edits
  const apply = (op: Op, label?: string): boolean => {
    if (readOnly) return false;
    const ok = session.apply(op, label ? { label } : undefined);
    if (ok && session.kind === "remote") echo.current ??= historyLength;
    return ok;
  };

  const waitIdle = (): Promise<void> => waitForRegen(busyRef, idleWaiters);

  // Dialog undo (plan D-19): Undo inside a dialog steps back through the draft, never the document under it.
  const draftHistory = useRef<{ past: Draft[]; future: Draft[]; lastKey: string | null }>({ past: [], future: [], lastKey: null });
  const [draftRev, setDraftRev] = useState(0);

  const openDraft = (d: Draft, activateFirst: boolean) => {
    const def = featureDef(d.kind);
    setDraft(d);
    setDraftStart(JSON.stringify([d.params, d.name]));
    setAttempted(false);
    setPreview(null);
    setPreviewError(null);
    setPre(null);
    setChipHover(null);
    setSelection(new Set());
    setHint(null);
    setMiniAt(null);
    setPlacedSketches([]);
    draftHistory.current = { past: [], future: [], lastKey: null };
    setDraftRev((r) => r + 1);
    // The first selection field that still needs picks takes them; a prefilled one lets the preview show at once.
    const first = activateFirst && def ? def.params.find((p) => p.kind.type === "refs" && isVisible(p, d.params, def) && refsOf(d.params[p.key]).length < Math.max(1, p.kind.min)) : undefined;
    setActiveField(first && first.kind.type === "refs" ? { key: first.key, select: first.kind.select } : null);
  };

  const closeDraft = () => {
    setDraft(null);
    setActiveField(null);
    setAttempted(false);
    setPreview(null);
    setPreviewError(null);
    setPre(null);
    setChipHover(null);
    setHover(null);
    setRawHover(null);
    setHint(null);
    setPlacedSketches([]);
    draftHistory.current = { past: [], future: [], lastKey: null };
  };

  /** Where sketch `id` lies (its plane ref), for defaults that follow the picks. */
  const sketchPlaneOf = (id: string) => refsOf(ps.features[id]?.params.plane)[0] ?? null;
  // The committed parts only: the draft's own preview always meets its profile.
  const reachesBody = regionsReachBodies(
    (ref) => {
      const sid = regionSketch(ref);
      const f = sid ? ps.features[sid] : undefined;
      const region = sid ? sketchRegions.get(sid)?.find((r) => `region:${sid}:${r.id}` === ref) : undefined;
      const frame = f ? frameOf(f) : null;
      return region && frame ? { region, frame } : null;
    },
    (result?.bodies ?? []).filter((b) => b.kind === "solid" && !hiddenBodies.has(b.id)),
    (p) => {
      const text = exprText(p.depth);
      return text == null ? null : evaluate(text).value ?? null;
    },
  );

  const changeDraft = (picked: Draft, key: string | null) => {
    if (!draft) return;
    const next = withPickDefaults(draft, picked, sketchPlaneOf, reachesBody);
    const h = draftHistory.current;
    // Typing into one field is one undo step.
    if (key == null || h.lastKey !== key) h.past.push(draft);
    // Back where the step started (Esc put the text back): the step is gone, not an Undo that does nothing.
    const top = h.past.at(-1);
    if (top && JSON.stringify([top.params, top.name]) === JSON.stringify([next.params, next.name])) {
      h.past.pop();
      h.lastKey = null;
    } else {
      h.lastKey = key;
    }
    h.future = [];
    setDraft(next);
    setDraftRev((r) => r + 1);
  };
  const stepDraft = (back: boolean) => {
    const h = draftHistory.current;
    const to = (back ? h.past : h.future).pop();
    if (!to || !draft) return;
    (back ? h.future : h.past).push(draft);
    h.lastKey = null;
    setDraft(to);
    setDraftRev((r) => r + 1);
  };

  /** Several parameters as one draft step (an import's new file: its hash and its name). */
  const setParams = (values: Record<string, ParamValue>) => {
    if (draft) changeDraft({ ...draft, params: { ...draft.params, ...values } }, null);
  };
  const setParam = (key: string, picked: ParamValue) => {
    if (!draft) return;
    // R6: another part's geometry chosen from a field's list is captured into the context first.
    let value = picked;
    if (value.t === "refs" && value.v.some((r) => r.startsWith("ctxsrc:"))) {
      const v = value.v.flatMap((r) => {
        if (!r.startsWith("ctxsrc:")) return [r];
        const cap = readOnly ? null : sctx.capture(r);
        return cap && apply(cap.op, "Capture in-context reference") ? [cap.ref] : [];
      });
      value = { t: "refs", v };
    }
    const typing = value.t === "expr" || value.t === "text";
    changeDraft({ ...draft, params: { ...draft.params, [key]: value } }, typing ? key : null);
  };

  /**
   * A value dragged on the model. When the drag also reverses the direction
   * (the extrude depth pulled through its sketch plane), depth and flip change
   * together and stay in the drag's one undo step.
   */
  const dragParam = (key: string, mm: number, flip?: { key: string; on: boolean }) => {
    if (!draft) return;
    const value: ParamValue = { t: "expr", v: `${mm} mm` };
    const cur = draft.params[flip?.key ?? ""];
    if (!flip || (cur?.t === "bool" ? cur.v : false) === flip.on) return setParam(key, value);
    changeDraft({ ...draft, params: { ...draft.params, [key]: value, [flip.key]: { t: "bool", v: flip.on } } }, key);
  };

  /** Why Done cannot add this draft at all, or null: a local document has no kernel for solids. */
  const commitBlocked = !draft ? null : (isLocal && needsKernel(draft.kind) ? tr("editor.cantBuildLocal", { needs: tr("common.needsServer"), tool: draftDef ? phrase(draftDef.label) : phrase("this tool") }) : null) ?? notInKernel(draft.kind);

  /** Commits the dialog; false when it stays open (a field needs attention, or the edit failed). */
  const done = (): boolean => {
    if (!draft || !draftDef) return false;
    if (readOnly) {
      closeDraft();
      return true;
    }
    if (commitBlocked) {
      const later = notInKernel(draft.kind);
      toast(later ? { title: `${draftDef.label} can't be added yet`, description: later, tone: "warning" } : { title: `${draftDef.label} needs a Thrivima server`, description: "Sketches work in a local document; solids, holes and fillets are built by the server's kernel.", tone: "warning" });
      return false;
    }
    const errors = validateDraft(draftDef, draft.params, evaluate);
    if (Object.keys(errors).length) {
      setAttempted(true);
      const first = draftDef.params.find((p) => errors[p.key]);
      if (first) requestAnimationFrame(() => document.getElementById(`fp-${first.key}`)?.focus());
      return false;
    }
    if (!draft.isNew && !current) {
      toast({ title: `${draft.name} is gone`, description: "Someone deleted it while you were editing.", tone: "warning" });
      closeDraft();
      return true;
    }
    // A fixed part is not moved: Move is refused, a Mate is turned round so the fixed part stays (ai-core orient.ts).
    const held = guardFixed(draft.kind, draft.params, fixedSet, owner, partName);
    if (held && "error" in held) {
      toast({ title: `${draft.name} wasn't saved`, description: held.error, tone: "warning" });
      return false;
    }
    if (held) toast({ title: `${draft.name}: the fixed part stays`, description: "Its picks were swapped, so the other part moves." });
    const op = withCompanionFeatures(commitOp(held ? { ...draft, params: held.params } : draft, tabId, current), tabId, placedSketches);
    if (op && !apply(op)) {
      toast({ title: `${draft.name} wasn't saved`, description: "The change doesn't apply to the document as it is now. Try again.", tone: "danger" });
      return false;
    }
    // Keep the preview on screen until the document's own rebuild arrives, so the model never blinks.
    // Not after a Mate was turned round: the preview shows the fixed part moved.
    if (op && !held && livePreview && livePreview.key === previewKey) setResult(livePreview.result);
    // A sketch the feature now uses hides again, even if its eye was turned on to pick from it (PS-12).
    const used = consumedSketches([{ id: draft.id, name: draft.name, order: draft.order, kind: draft.kind, params: draft.params, suppressed: false }]);
    if (op && used.size) {
      setSketchShownOverride((m) => {
        const n = new Map(m);
        for (const id of used) n.delete(id);
        return n;
      });
    }
    // A feature added while rolled back rebuilds: the bar moves down under it.
    if (draft.isNew && rollback != null) setRollbackRaw(draft.id);
    if (draft.isNew) setFinished(null);
    doneToCanvas.current = true;
    closeDraft();
    return true;
  };

  // Restore runs from a toast, after renders that closures here would not see.
  const openNow = useRef(false);
  openNow.current = !!draft || !!sketching;
  const cancel = () => {
    // Esc anywhere in the dialog cancels it, also when it was meant for a field (QA THR-004); what was entered can come back.
    const kept = draft && !readOnly && losesInput(draft, draftStart, current) ? { draft, start: draftStart, history: draftHistory.current } : null;
    closeDraft();
    if (!kept) return;
    toast({
      title: `${kept.draft.name} cancelled`,
      description: "What you entered was discarded.",
      action: {
        label: "Restore",
        run: () => {
          if (openNow.current) return void toast({ title: "Finish or cancel the open tool first", description: `Then Restore can reopen ${kept.draft.name}.`, tone: "warning" });
          openDraft(kept.draft, true);
          setDraftStart(kept.start);
          draftHistory.current = kept.history;
        },
      },
    });
  };

  // The feature being edited was deleted elsewhere (a collaborator, an undo): its dialog has nothing left to edit.
  const editedGone = !!draft && !draft.isNew && !current;
  useEffect(() => {
    if (!editedGone || !draft) return;
    toast({ title: `${draft.name} is gone`, description: "It was deleted while you were editing it.", tone: "warning" });
    closeDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editedGone]);
  const sketchGone = !!sketching && !ps.features[sketching.id];
  useEffect(() => {
    // Its draft stays: the sketch can vanish from a snapshot for a moment (a server restart), and
    // the work drawn in it must not go with it. The reopen offer drops drafts of deleted sketches.
    if (sketchGone) setSketching(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchGone]);
  const drafts = useSketchDrafts({ docId: doc.id, tabId, features, sketchingId: sketching?.id ?? null, readOnly, resume: (f, older) => editFeature(f, older), saving: session.saving() });
  // The session opens on the work kept in this browser whenever it mounts, not only on the first open:
  // one mounted again (its view came back) started from the stored sketch, empty for a new one (2D-12).
  const sketchKept = useMemo(
    () => (sketching && ps.features[sketching.id] ? (sketching.resume ?? (sketching.skipDraft ? null : drafts.draftFor(sketching.id))) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sketching?.id, sketching?.nonce, sketching?.resume, !!(sketching && ps.features[sketching.id]), !!overlay],
  );

  /** Leaves the open dialog before another tool starts: an untouched draft closes, a valid one commits. */
  const leaveDraft = (): boolean => {
    if (!draft) return true;
    if (JSON.stringify([draft.params, draft.name]) === draftStart || !isDirty(draft, current) || commitBlocked) {
      closeDraft();
      return true;
    }
    if (done()) return true;
    toast({ title: `Finish or cancel ${draft.name} first`, description: "It has changes that can't be saved yet.", tone: "warning" });
    return false;
  };

  const insertionOrder = (): string => {
    if (rbIndex >= features.length - 1) return local_orderKeyBetween(features.at(-1)?.order ?? null, null);
    return local_orderKeyBetween(rbIndex >= 0 ? features[rbIndex].order : null, features[rbIndex + 1].order);
  };

  const prefill = (def: FeatureDef, use: readonly string[]): Record<string, ParamValue> => {
    const out: Record<string, ParamValue> = {};
    const refsFields = def.params.filter((p) => p.kind.type === "refs");
    for (const field of refsFields) {
      if (field.kind.type !== "refs" || !use.length) continue;
      const kind = field.kind;
      // A feature deleted since it was selected (by a collaborator, or the API) is not offered.
      const live = use.filter((r) => !r.startsWith("feature:") || !!ps.features[r.slice(8)]);
      const refs = [...new Set(live.map((r) => refForField(kind.select, r, result?.bodies ?? [])).filter((r): r is string => !!r))];
      if (refs.length) {
        out[field.key] = { t: "refs", v: kind.max === 1 ? refs.slice(0, 1) : refs };
        break;
      }
    }
    return out;
  };

  /** A region createFeature picked on its own (soleProfile), until the field is next touched. */
  const autoProfile = useRef<{ draft: string; ref: string } | null>(null);
  /**
   * The profile the dialog chose itself: the first click on it in the view (habit: click the region you
   * mean) keeps it rather than unpicking it. Its list row, Backspace or its chip's × remove it.
   */
  const keepAuto = (ref: string): boolean => {
    const a = autoProfile.current;
    autoProfile.current = null;
    return !!a && !!draft && a.draft === draft.id && a.ref === ref;
  };
  const createFeature = (kind: string, args?: FeatureArgs) => {
    const def = featureDef(kind);
    if (!def || readOnly || sketching) return;
    if (!leaveDraft()) return;
    setPlanePick(false);
    const given = argsToParams(def, args?.params);
    let use = args?.refs ?? [...selection];
    // Nothing picked, and the sketch just finished has one obvious profile (its only region, or a plate
    // with holes): the profile field starts with it, so Extrude after a sketch is E, a value, Enter.
    if (!use.length && !args?.commit && finishedCtx && def.params.some((p) => p.kind.type === "refs" && p.kind.select === "sketch_regions")) {
      const sole = soleProfile(sketchRegions.get(finishedCtx.id) ?? []);
      if (sole) use = [`region:${finishedCtx.id}:${sole.id}`];
    }
    autoProfile.current = null;
    if (kind === "sketch") {
      const params: Record<string, ParamValue> = {};
      for (const p of def.params) params[p.key] = p.default;
      Object.assign(params, prefill(def, use));
      // A selected planar face carries the sketch too, not only a plane.
      const plane = use.find((r) => isSketchableRef(r, shown?.planes ?? result?.planes, shown?.bodies ?? result?.bodies));
      if (plane) params.plane = { t: "refs", v: [plane] };
      else if (!given.plane && !args?.commit) {
        setSelection(new Set());
        setPlanePick(true);
        return;
      }
      Object.assign(params, given);
      // A stable (0, 0) on faces: the world origin projected onto the plane (F4).
      params.origin ??= PROJECTED_ORIGIN;
      createSketch(params, args?.name);
      return;
    }
    const initialPrefill = (() => {
      if (kind !== "plane") return prefill(def, use);
      const wantMethod = given.method?.t === "choice" ? given.method.v : null;
      const singleFace = use.length === 1 && use[0].startsWith("face:") ? use[0] : null;
      const curvedFace = singleFace && !isSketchableRef(singleFace, shown?.planes ?? result?.planes, shown?.bodies ?? result?.bodies) ? singleFace : null;
      if (wantMethod === "tangent") {
        const pickedFace = use.find((r) => r.startsWith("face:"));
        return pickedFace ? { face: { t: "refs" as const, v: [pickedFace] } } : {};
      }
      if (!wantMethod && curvedFace) {
        return { method: { t: "choice" as const, v: "tangent" }, face: { t: "refs" as const, v: [curvedFace] } };
      }
      return prefill(def, use);
    })();
    const d = withPickDefaults(null, newDraft(def, { id: newId(), name: args?.name?.trim() || nextName(def.label, features), order: insertionOrder() }, { ...initialPrefill, ...given }), sketchPlaneOf, reachesBody);
    if (args?.commit) {
      // Agents add a complete feature without a dialog (UX-D); it still goes in as one op.
      const errors = validateDraft(def, d.params, evaluate);
      const held = guardFixed(def.kind, d.params, fixedSet, owner, partName);
      if (held && !("error" in held)) d.params = held.params;
      const why = commitBlockedFor(def) ?? Object.values(errors)[0] ?? (held && "error" in held ? held.error : undefined);
      if (why) {
        toast({ title: `${d.name} wasn't added`, description: why, tone: "warning" });
        return;
      }
      const op = commitOp(d, tabId, undefined);
      if (op && apply(op) && rollback != null) setRollbackRaw(d.id);
      return;
    }
    const auto = !args?.refs && !selection.size && use[0]?.startsWith("region:") ? use[0] : null;
    if (auto && refsIn(d.params).includes(auto)) autoProfile.current = { draft: d.id, ref: auto };
    openDraft(d, true);
    // The preselected profile field stays the one picks go to: a click on another region adds it.
    const profiles = autoProfile.current ? def.params.find((p) => p.kind.type === "refs" && p.kind.select === "sketch_regions") : undefined;
    if (profiles && profiles.kind.type === "refs") setActiveField({ key: profiles.key, select: profiles.kind.select });
  };
  const commitBlockedFor = (def: FeatureDef) => (isLocal && needsKernel(def.kind) ? `${tr("common.needsServer")}.` : null) ?? notInKernel(def.kind);

  /** A drag ends as one Transform feature: the preview matrix stays until that feature rebuilds. */
  const commitMove = (ids: string[], dx: number, dy: number, dz: number) => {
    const def = featureDef("transform");
    if (!def || readOnly) {
      setPlacements(null);
      return;
    }
    const exprs = moveExprs(dx, dy, dz);
    const params: Record<string, ParamValue> = {};
    for (const p of def.params) params[p.key] = p.default;
    params.bodies = { t: "refs", v: ids.map((id) => `body:${id}`) };
    params.dx = { t: "expr", v: exprs.dx };
    params.dy = { t: "expr", v: exprs.dy };
    params.dz = { t: "expr", v: exprs.dz };
    const feature: Feature = { id: newId(), name: nextName(def.label, features), order: insertionOrder(), kind: "transform", params, suppressed: false };
    if (!apply({ op: "add_feature", tab: tabId, feature })) {
      setPlacements(null);
      return;
    }
    if (rollback != null) setRollbackRaw(feature.id);
    poseHold.current = feature.id;
    const moved = ids.map((id) => namedShown.find((b) => b.id === id)?.name ?? "Part");
    toast({
      title: moved.length === 1 ? `Moved ${moved[0]}` : `Moved ${moved.length} parts`,
      description: `${exprs.dx}, ${exprs.dy}, ${exprs.dz}`,
      action: {
        label: "Undo",
        run: () => {
          poseHold.current = null;
          setPlacements(null);
          apply({ op: "delete_feature", tab: tabId, feature: feature.id });
        },
      },
    });
    setSelection(new Set(ids.map((id) => `body:${id}`)));
  };
  commitMoveRef.current = commitMove;

  /** Sketches are created at once (the Sketcher edits a real feature) and deleted again if cancelled empty (C3). */
  const createSketch = (params: Record<string, ParamValue>, name?: string) => {
    const def = featureDef("sketch");
    if (!def) return null;
    const feature: Feature = { id: newId(), name: name?.trim() || nextName(def.label, features), order: insertionOrder(), kind: "sketch", params, suppressed: false };
    if (!apply({ op: "add_feature", tab: tabId, feature })) return null;
    setPlanePick(false);
    const rollbackBefore = rollbackRaw;
    if (rollback != null) setRollbackRaw(feature.id);
    setSelection(new Set());
    setMiniAt(null);
    setFinished(null);
    startSketch(feature, true, rollbackBefore);
    return feature.id;
  };

  const createSketchOnPlane = (picked: string) => {
    if (readOnly || sketching || !leaveDraft()) return null;
    // R6: a face of another part in context is captured, and the sketch sits on the capture.
    let plane = picked;
    if (picked.startsWith("ctxsrc:")) {
      const cap = sctx.capture(picked);
      if (!cap || !apply(cap.op, "Capture in-context reference")) return null;
      plane = cap.ref;
    }
    const def = featureDef("sketch");
    if (!def) return null;
    const params: Record<string, ParamValue> = {};
    for (const p of def.params) params[p.key] = p.default;
    params.plane = { t: "refs", v: [plane] };
    // A stable (0, 0) on faces: the world origin projected onto the plane (F4).
    params.origin = PROJECTED_ORIGIN;
    return createSketch(params);
  };

  const startSketch = (f: Feature, isNew: boolean, rollbackBefore: string | null = rollbackRaw, older = false) => {
    const frame = frameOf(f) ?? PRINCIPAL_PLANES["plane:top"];
    // Work a closed tab left unfinished comes back with the sketch (F1).
    const draft0 = isNew || readOnly ? null : drafts.draftFor(f.id);
    // A draft started from a sketch the document has changed since is older work: the stored sketch opens and
    // the draft is offered, never opened by itself. Opening it (and finishing) put back an older sketch over
    // newer saved work in the usability run (Ex37, Ex53, Ex69).
    const moved = !!draft0 && draft0.base !== storedBase(f);
    const kept = moved && !older ? null : draft0;
    const storedEmpty = !asSketch(f.params.geometry?.t === "json" ? f.params.geometry.v : null).points.length;
    setSketching({ id: f.id, isNew: isNew || (!!kept?.wasNew && storedEmpty), rollbackBefore, resume: kept, skipDraft: moved && !older });
    if (draft0 && !kept) {
      toast({
        title: `An older draft of ${f.name} is kept`,
        description: `Kept in this browser ${relativeTime(draft0.savedAt)}, before ${f.name} changed in the document. The newer sketch is open; the older draft would replace it.`,
        tone: "warning",
        duration: 20000,
        action: { label: "Open the older draft", run: () => setSketching((cur) => (cur && cur.id === f.id ? { ...cur, resume: draft0, skipDraft: false, nonce: (cur.nonce ?? 0) + 1 } : cur)) },
      });
    }
    if (kept) {
      toast({
        title: `Restored the unfinished edits to ${f.name}`,
        description: moved
          ? `Kept in this browser ${relativeTime(kept.savedAt)}: the older draft you chose. ${f.name} has changed in the document since: Finish replaces those changes.`
          : `Kept in this browser ${relativeTime(kept.savedAt)}. Finish saves them to the document.`,
        tone: moved ? "warning" : "neutral",
        duration: 12000,
        action: {
          label: "Discard them",
          run: () => {
            drafts.done(f.id);
            setSketching((cur) => (cur && cur.id === f.id ? { ...cur, isNew, resume: null, nonce: (cur.nonce ?? 0) + 1 } : cur));
          },
        },
      });
    }
    setActiveField(null);
    setHint(null);
    viewport.current?.lookAtPlane(new THREE.Vector3(...frame.origin), new THREE.Vector3(...frame.n), new THREE.Vector3(...frame.y));
  };

  const editFeature = (f: Feature, olderDraft = false) => {
    if (sketching || draft?.id === f.id) return;
    if (!leaveDraft()) return;
    if (f.kind === "sketch") startSketch(f, false, rollbackRaw, olderDraft);
    else openDraft(editDraft(f), false);
  };

  // A tool that was waiting for the sketch to close opens now (Hole after "Sketch on this face").
  useEffect(() => {
    if (sketching || !pendingCreate) return;
    const { kind, args } = pendingCreate;
    setPendingCreate(null);
    createFeature(kind, args);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketching, pendingCreate]);

  const toggleRef = (ref: string) => {
    if (!draft || !activeField || !draftDef) return;
    const spec = draftDef.params.find((p) => p.key === activeField.key);
    if (!spec || spec.kind.type !== "refs") return;
    const cur = refsOf(draft.params[spec.key]);
    if (cur.includes(ref) && keepAuto(ref)) return setHint(null);
    autoProfile.current = null;
    const next = cur.includes(ref) ? cur.filter((r) => r !== ref) : spec.kind.max === 1 ? [ref] : [...cur, ref];
    const params = { ...draft.params, [spec.key]: { t: "refs" as const, v: next } };
    changeDraft({ ...draft, params }, null);
    setHint(null);
    if (spec.kind.max === 1 && next.length === 1) {
      // A single pick fills the field: move on to the next selection field, if any.
      const idx = draftDef.params.indexOf(spec);
      const nxt = draftDef.params.slice(idx + 1).find((p) => p.kind.type === "refs" && isVisible(p, params, draftDef));
      setActiveField(nxt && nxt.kind.type === "refs" ? { key: nxt.key, select: nxt.kind.select } : null);
    }
  };

  /** Adds refs to the active multi-ref field, keeping what is there (a Shift-click chain). */
  const addRefs = (refs: readonly string[]) => {
    if (!draft || !activeField || !draftDef || !refs.length) return;
    const spec = draftDef.params.find((p) => p.key === activeField.key);
    if (!spec || spec.kind.type !== "refs" || spec.kind.max === 1) return refs[0] && toggleRef(refs[0]);
    const cur = refsOf(draft.params[spec.key]);
    const next = [...cur, ...refs.filter((r) => !cur.includes(r))];
    changeDraft({ ...draft, params: { ...draft.params, [spec.key]: { t: "refs" as const, v: next } } }, null);
    setHint(null);
  };

  /** "A face can't be used for Locations. Select sketch points.", with a way forward when there is one. */
  const rejectPick = (hit: ViewportHit | null, select: SelectKind, at: { x: number; y: number } | null) => {
    const spot = inCanvas(at);
    if (!spot || !draft || !draftDef || !activeField) return;
    const spec = draftDef.params.find((p) => p.key === activeField.key);
    const what = hit ? (hit.kind === "face" ? faceKind(locate(hit.ref, shownBodies)?.face) : hit.kind === "edge" ? "An edge" : hit.kind === "vertex" ? "A vertex" : hit.kind === "body" ? "A part" : "That") : null;
    const noun = what ? (what === "An edge" || what === "A vertex" || what === "A part" || what === "That" ? what : `A ${what.toLowerCase()}`) : null;
    const text = `${noun ? `${noun} can't be used for ${spec?.label ?? "this field"}` : `Nothing to pick there for ${spec?.label ?? "this field"}`}. ${refPrompt(select)}.`;
    const planar = hit?.kind === "face" && /plan/i.test(locate(hit.ref, shownBodies)?.face?.type ?? "");
    if (select === "sketch_points" && planar && hit && !readOnly) {
      const face = hit.ref;
      setHint({
        ...spot,
        text: "Holes go on sketch points. Sketch on this face?",
        action: {
          label: "Sketch on this face",
          run: () => {
            const kind = draft.kind;
            closeDraft();
            const id = createSketchOnPlane(face);
            if (id) {
              setResume({ kind: "hole", sketch: id });
              toast({ title: "Place points for the holes", description: `Use the Point tool, then Finish sketch: ${featureDef(kind)?.label ?? "Hole"} opens again with them.` });
            }
          },
        },
      });
      return;
    }
    setHint({ ...spot, text });
  };

  /** Hole locations: a click on a flat face or plane drops a fixed point there (a sketch committed with the hole). */
  /**
   * `link`: the point is a model vertex or a circular edge's centre, linked
   * so it follows the model (F5, F11); otherwise a free point where clicked.
   */
  const placeHoleOnHit = (hit: ViewportHit, link?: { ref: string; as: "point" | "center"; world: [number, number, number] }): string | null => {
    if (!draft || readOnly) return null;
    const plane = hit.ref;
    const planes = shown?.planes ?? result?.planes;
    const bodiesNow = shown?.bodies ?? result?.bodies;
    if (!isSketchableRef(plane, planes, bodiesNow)) return null;
    // Location sketches use the projected origin, like every new sketch (F4).
    const frame = sketchFeatureFrame({ id: "", params: { plane: { t: "refs", v: [plane] }, origin: PROJECTED_ORIGIN } }, planes, bodiesNow);
    if (!frame) return null;
    const [x, y] = worldToSketch(frame, link?.world ?? hit.point);
    const add = (s0: Sketch) => {
      if (!link) return addFixedPoint(s0, x, y);
      const r = addProjectedPoint(s0, [x, y], link.ref, link.as);
      return { sketch: r.sketch, pointId: r.id };
    };
    const placed = placedSketchesRef.current;
    const existing = placed.find((f) => sketchPlaneRef(f) === plane);
    if (existing) {
      const geom = existing.params.geometry;
      const { sketch, pointId } = add(asSketch(geom?.t === "json" ? geom.v : null));
      const next: Feature = { ...existing, params: { ...existing.params, geometry: { t: "json", v: sketch } } };
      setPlacedSketches((list) => list.map((f) => (f.id === existing.id ? next : f)));
      return `spoint:${existing.id}:${pointId}`;
    }
    const { sketch, pointId } = add(emptySketch());
    const last = [...features.filter((f) => f.order < draft.order), ...placed].at(-1)?.order ?? null;
    const feature: Feature = {
      id: newId(),
      name: nextName("Sketch", [...features, ...placed]),
      order: local.orderKeyBetween(last, draft.order),
      kind: "sketch",
      suppressed: false,
      params: {
        plane: { t: "refs", v: [plane] },
        origin: PROJECTED_ORIGIN,
        geometry: { t: "json", v: sketch },
        construction: { t: "json", v: [] },
      },
    };
    setPlacedSketches((list) => [...list, feature]);
    setSketchShownOverride((m) => new Map(m).set(feature.id, true));
    return `spoint:${feature.id}:${pointId}`;
  };

  /** Sketches a location can come from: every shown or hidden sketch before the feature, and the ones placed for it. */
  const locationSketches = (): HoleSketch[] => {
    const before = draft ? features.filter((f) => f.order < draft.order) : features;
    return [...before, ...placedSketchesRef.current]
      .filter((f) => f.kind === "sketch" && !f.suppressed)
      .flatMap((f) => {
        const frame = frameOf(f);
        if (!frame) return [];
        const { sketch, construction } = sketchOf(f, scope, projectionsNow?.[f.id]);
        return [{ id: f.id, frame, sketch, construction: new Set(construction) }];
      });
  };

  /** The location a click near existing geometry means (F11), or null. */
  const snapLocation = (hit: ViewportHit | null, at: { x: number; y: number } | null): string | null => {
    if (!overlay || !at || readOnly) return null;
    const r = overlay.dom.getBoundingClientRect();
    const model = (pickModel ?? shown?.bodies ?? []).filter((b) => !b.ghost);
    // A corner or an edge centre the section cuts away is not there to snap to; sketch points always are.
    const cands = holeCandidates(locationSketches(), model).filter((c) => c.kind === "spoint" || !sectionHides(section.view, (section.view?.bodies ? bodyOfRef(model, c.ref) : null) ?? "", c.world));
    const near = nearestCandidate(cands, (w) => overlay.project(w), { x: at.x - r.left, y: at.y - r.top }, 12);
    if (!near) return null;
    if (near.kind === "spoint") return near.ref;
    // A vertex or a round edge goes in a location sketch on the face clicked, linked to the model.
    if (!hit || (hit.kind !== "face" && hit.kind !== "plane")) return null;
    return placeHoleOnHit(hit, { ref: near.ref, as: near.kind === "center" ? "center" : "point", world: near.world });
  };

  const onPick = (hit: ViewportHit | null, mods: { shift: boolean; ctrl: boolean }) => {
    if (sketching) {
      // Measure: the pick is a reference to read, never sketch input.
      if (sketchMeasure) {
        setSketchMeasureRefs((refs) => nextMeasureRefs(refs, hit?.ref ?? null, mods.shift || mods.ctrl));
        return;
      }
      // R6: another part's edge in context is captured first, then projected linked to the capture.
      if (projectMode && hit?.ref.startsWith("ctxsrc:")) {
        const cap = readOnly ? null : sctx.capture(hit.ref, hit.point);
        if (cap && apply(cap.op, "Capture in-context reference")) pendingProjection.current = { ...hit, ref: cap.ref };
        return;
      }
      if (projectMode && hit) projectFromHit.current?.(hit);
      return;
    }
    const p = ptr.current;
    // One press, one pick, however many paths report it (PS-3).
    if (p.claimed === p.press) return;
    p.claimed = p.press;
    if (planePick && !draft) return pickSketchPlane(hit, p.at);
    if (!draft && section.pick(hit)) return;
    // R6: a 3D sketch places its points on whatever is picked.
    if (draft?.kind === "sketch3d" && placing3d && !readOnly) {
      if (hit) place3dPoint(hit);
      return;
    }
    if (draft) {
      if (trimPicking) {
        if (hit) setParams(addPickPoint(draft.params, [hit.point[0], hit.point[1], hit.point[2]], trimPieces(draftStatus?.data)));
        return;
      }
      if (!activeField) return;
      // R6: another part's face, edge or vertex in context becomes a captured reference.
      if (hit?.ref.startsWith("ctxsrc:")) {
        const cap = readOnly ? null : sctx.capture(hit.ref, hit.point);
        if (cap && acceptsRef(activeField.select, cap.ref) && apply(cap.op, "Capture in-context reference")) toggleRef(cap.ref);
        else rejectPick(hit, activeField.select, p.at);
        return;
      }
      let ref = fieldRefAt(hit, activeField.select, p.at);
      // Mate: a click near a hole's centre, an edge's middle or a corner takes the ref whose connector is there.
      const snapped = draft.kind === "mate" && activeField.select === "connector" ? mateSnapFor(hit, p.at)?.pick?.ref : null;
      if (snapped) ref = snapped;
      // Near an existing sketch point, a vertex or a round edge's centre: that, not a free point (F11).
      if (!ref && activeField.select === "sketch_points") ref = snapLocation(hit, p.at);
      if (!ref && activeField.select === "sketch_points" && hit && (hit.kind === "face" || hit.kind === "plane")) ref = placeHoleOnHit(hit);
      // A construction curve is no path: it broke the sweep's path in pieces (book phase 3, 3D-15).
      if (ref && activeField.select === "path" && isConstructionCurve(ref)) ref = null;
      if (!ref) {
        rejectPick(hit, activeField.select, p.at);
        return;
      }
      // The second click of a double-click must not take back the first.
      const now = performance.now();
      const again = lastToggle.current?.ref === ref && now - lastToggle.current.t < 350;
      lastToggle.current = { ref, t: now };
      // Shift-click on an edge takes its whole tangent chain (Fusion 360's tangent chain), added to what is there.
      if (!again && mods.shift && ref.startsWith("edge:") && activeField.select === "edges") {
        addRefs(tangentChain(refBodies.flatMap((b) => b.edges ?? []), ref));
        return;
      }
      // Shift-click on a sketch curve in a path takes the curves joined end to end with it, as on edges.
      const chain = !again && mods.shift && activeField.select === "path" ? fieldListInfo("path", ref)?.chain : undefined;
      if (chain && chain.length > 1) {
        addRefs(chain);
        return;
      }
      if (!again) toggleRef(ref);
      return;
    }
    setHint(null);
    // A sketch region under the cursor counts as a pick too, so "Extrude" can be offered for it.
    const sk = !hit && filter === "auto" && overlay && p.at ? pickSketchAt(pickableSketches(), overlay.camera(), overlay.dom, p.at, "region") : null;
    const ref = hit?.ref ?? sk?.ref ?? null;
    setMiniAt(ref ? inCanvas(p.at) : null);
    setSelection((s) => {
      if (!ref) return mods.shift ? s : new Set();
      const n = new Set(mods.shift || mods.ctrl ? s : []);
      if (n.has(ref)) n.delete(ref);
      else n.add(ref);
      return n;
    });
  };

  /** A 3D sketch point where `hit` is, tied to the vertex or edge it is on (R6). */
  const place3dPoint = (hit: ViewportHit) => {
    if (!draft) return;
    let link: PointLink | null = null;
    if (hit.ref.startsWith("ctxsrc:")) {
      const cap = sctx.capture(hit.ref, hit.point);
      if (cap && apply(cap.op, "Capture in-context reference")) link = { type: hit.kind === "edge" ? "on_curve" : "coincident", ref: cap.ref };
    } else if (hit.body !== CURVES_BODY || hit.kind === "edge") {
      link = linkOf(hit, draft.id);
    }
    const g = asGeometry(draft.params.geometry?.t === "json" ? draft.params.geometry.v : null);
    setParam("geometry", { t: "json", v: addPoint(g, hit.point, link).geometry });
  };

  /** A click while Sketch waits for a plane: a plane or flat face starts the sketch; anything else says what would. */
  const pickSketchPlane = (hit: ViewportHit | null, at: { x: number; y: number } | null) => {
    if (hit && (isSketchableRef(hit.ref, shown?.planes ?? result?.planes, shown?.bodies ?? result?.bodies) || sctx.isPlanarGhost(hit.ref))) {
      void createSketchOnPlane(hit.ref);
      return;
    }
    const spot = inCanvas(at);
    if (hit && spot) setHint({ ...spot, text: "Sketches go on planes and flat faces. Pick a plane or a flat face, or choose Top, Front or Right." });
  };

  const onHover = (hit: ViewportHit | null) => {
    hoverRef.current = hit;
    if (!sketching) setRawHover(hit?.ref ?? null);
    if (overlay && !dragging.current && !sketching) {
      if (sectionPickingRef.current) {
        overlay.dom.style.cursor = "crosshair";
      } else {
        const movable = !readOnly && !draft && !!hit && !!(hit.body || bodyOfRef(shown?.bodies ?? [], hit.ref));
        overlay.dom.style.cursor = movable ? "grab" : "";
      }
    }
    if (sketching) {
      setHover(projectMode || sketchMeasure ? hit?.ref ?? null : null);
      return;
    }
    if (!hit && !ptr.current.inside) {
      setMateSnap(null);
      return setHover(null);
    }
    if (draft && draft.kind === "mate" && activeField?.select === "connector") {
      const snap = mateSnapFor(hit, ptr.current.at);
      setMateSnap((cur) => (sameSnap(cur, snap) ? cur : snap));
      return setHover(snap?.pick?.ref ?? fieldRefAt(hit, activeField.select, ptr.current.at));
    }
    if (draft) return setHover(activeField ? fieldRefAt(hit, activeField.select, ptr.current.at) : null);
    setHover(hit?.ref ?? null);
  };

  /** Mate snap points under the pointer (client px), on the parts as drawn. */
  const mateSnapFor = (hit: ViewportHit | null, at: { x: number; y: number } | null): MateSnap | null => {
    const r = overlay?.dom.getBoundingClientRect();
    if (!overlay || !r) return null;
    return mateSnapAt(refBodies, hit, (w) => overlay.project(w), at ? { x: at.x - r.left, y: at.y - r.top } : null);
  };

  /** What is under the resting pointer, for the Select other label; set only when it changes. */
  const onHoverCandidates = (hits: ViewportHit[]) => {
    const pick = sketching ? null : hoverRef.current?.ref ?? null;
    const refs = sketching ? [] : hits.map((h) => h.ref);
    setHoverCands((cur) => (cur && cur.pick === pick && cur.refs.length === refs.length && cur.refs.every((r, i) => r === refs[i]) ? cur : { pick, refs }));
  };

  /** Double-click a sketch's curve or point: edit that sketch (anything else keeps the view's default). */
  const onCanvasDoubleClick = (hit: ViewportHit | null): boolean => {
    if (sketching || draft || !hit || (hit.kind !== "sketch-curve" && hit.kind !== "sketch-point")) return false;
    const id = sketchIdOfRef(hit.ref, isSketchId);
    const f = id ? ps.features[id] : undefined;
    if (!f) return false;
    editFeature(f);
    return true;
  };

  /** The one sketch the selection names (the feature, or its curves, points and regions), or null. */
  const sketchToEdit = (): Feature | null => {
    if (!selection.size) return null;
    const ids = new Set([...selection].map((r) => sketchIdOfRef(r, isSketchId)));
    if (ids.size !== 1 || ids.has(null)) return null;
    return ps.features[[...ids][0]!] ?? null;
  };

  /**
   * Plain words for a pick: "Sketch 3 – Line 2", "End face of Extrude 1". Edges and vertices
   * get the dialogs' fuller description (length, faces, position), so two "Edge of Block" read apart.
   */
  const pickName = (ref: string) =>
    ref.startsWith("edge:") || ref.startsWith("vertex:") ? describe(ref) : pickLabel(ref, names, (sid, eid) => {
      const f = ps.features[sid];
      if (!f) return undefined;
      const sk = sketchOf(f, scope, projectionsNow?.[f.id]).sketch;
      const e = sk.entities.find((x) => x.id === eid);
      if (e) return entityLabel(e);
      // A point: "End of Line 2", without the coordinates (the label is short).
      return sk.points.some((q) => q.id === eid) ? hitLabel(sk, { kind: "point", id: eid }).replace(/ \(.*\)$/, "") : undefined;
    });

  /** "Select other" in the right-click menu: everything under the pointer, the current pick checked. */
  const selectOtherItems = (candidates: readonly ViewportHit[] | undefined, current: string | null): MenuItem[] => {
    if (!candidates || candidates.length < 2) return [];
    return [
      {
        kind: "submenu",
        label: "Select other",
        icon: MousePointerClick,
        items: candidates.slice(0, 12).map((h) => ({
          kind: "radio" as const,
          label: pickName(h.ref),
          group: "select-other",
          value: h.ref,
          checked: h.ref === current,
          onSelect: () => {
            setSelection(new Set([h.ref]));
            setMiniAt(null);
          },
        })),
      } as MenuItem,
      { kind: "separator" },
    ];
  };

  const moveFeature = (f: Feature, dir: -1 | 1) => {
    const i = features.findIndex((x) => x.id === f.id);
    const j = i + dir;
    if (j < 0 || j >= features.length) return;
    const [a, b] = dir < 0 ? [features[j - 1]?.order ?? null, features[j].order] : [features[j].order, features[j + 1]?.order ?? null];
    apply({ op: "move_feature", tab: tabId, feature: f.id, order: local_orderKeyBetween(a, b) });
  };

  /** Drag in the feature list: `toIndex` is the gap the row was dropped into (0 is above the first). */
  const reorderFeature = (id: string, toIndex: number) => {
    const from = features.findIndex((f) => f.id === id);
    if (from < 0 || toIndex === from || toIndex === from + 1) return;
    const rest = features.filter((f) => f.id !== id);
    const at = toIndex > from ? toIndex - 1 : toIndex;
    apply({ op: "move_feature", tab: tabId, feature: id, order: local_orderKeyBetween(rest[at - 1]?.order ?? null, rest[at]?.order ?? null) });
  };

  const deleteFeatures = (ids: string[]) => {
    const gone = ids.map((id) => ps.features[id]).filter((f): f is Feature => !!f);
    if (!gone.length) return;
    if (draft && ids.includes(draft.id)) closeDraft();
    const first = Math.min(...gone.map((f) => index.get(f.id) ?? 0));
    const op: Op = gone.length === 1 ? { op: "delete_feature", tab: tabId, feature: gone[0].id } : { op: "batch", ops: gone.map((f) => ({ op: "delete_feature", tab: tabId, feature: f.id }) as Op) };
    if (!apply(op)) return;
    if (rollback && ids.includes(rollback)) setBarIndex(first - 1);
    setSelection((s) => new Set([...s].filter((r) => !ids.includes(r.slice(8)))));
    // Deleting is invertible, so it happens at once with an Undo (plan §2.6).
    toast({
      title: gone.length === 1 ? `Deleted ${gone[0].name}` : `Deleted ${gone.length} features`,
      action: {
        label: "Undo",
        run: () => void apply(gone.length === 1 ? { op: "add_feature", tab: tabId, feature: gone[0] } : { op: "batch", ops: gone.map((f) => ({ op: "add_feature", tab: tabId, feature: f }) as Op) }),
      },
    });
  };

  // ------------------------------------------------------------- feature folders (rows only; ai-core featureFolders.ts)
  const newFolderId = () => `fd${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const createFolder = (ids: string[], name?: string) => {
    const taken = new Set(Object.values(folders).map((f) => f.name.toLowerCase()));
    let n = Object.keys(folders).length + 1;
    while (taken.has(`folder ${n}`)) n++;
    const id = newFolderId();
    const op = createFolderOp(ps, tabId, id, { name: name?.trim() || `Folder ${n}`, members: ids });
    if (!apply(op, "New folder")) return;
    // Folders are rows of the rebuild list: a person who makes one is shown where it went.
    setTreeView("order");
    if (!name?.trim()) afterMenus(() => setRenaming({ folder: id }));
  };
  const fileFeatures = (ids: string[], folder: string | null) => {
    const op = fileFeaturesOp(ps, tabId, ids, folder);
    if (op && apply(op, folder ? `Moved to ${folders[folder]?.name ?? "folder"}` : "Removed from folder") && folder) setTreeView("order");
  };
  const groupByType = () => {
    const op = groupByTypeOp(ps, tabId, newFolderId, (k) => featureDef(k)?.label ?? k);
    if (!op) {
      toast({ title: "Nothing to group", description: "Every type with two or more features already has a folder." });
      return 0;
    }
    const n = op.op === "batch" ? op.ops.length : 1;
    if (apply(op, "Group by type")) {
      setTreeView("order");
      toast({ title: `Grouped into ${n} ${n === 1 ? "folder" : "folders"}`, description: "New features of these types join their folder. Undo puts the list back." });
    }
    return n;
  };

  const setSuppressed = (ids: string[], suppressed: boolean) => {
    const ops = ids.filter((id) => ps.features[id] && ps.features[id].suppressed !== suppressed).map((id): Op => ({ op: "set_suppressed", tab: tabId, feature: id, suppressed }));
    if (ops.length) apply(ops.length === 1 ? ops[0] : { op: "batch", ops });
  };

  const renamePart = (id: string, name: string) => {
    const body = bodies.find((b) => b.id === id);
    const clash = name.trim() ? partNameTaken(name, id, bodies, parts) : null;
    if (clash) {
      toast({ title: "Name not changed", description: `${clash}.`, tone: "warning" });
      return;
    }
    const op = renamePartOp(ps, tabId, id, name, body?.kernelName ?? body?.name);
    if (op) apply(op);
    setPartEdit((cur) => (cur?.id === id ? { ...cur, draft: withPartName(cur.draft, name, body?.kernelName ?? body?.name) } : cur));
  };

  const openProperties = (id: string) => {
    if (sketching || !leaveDraft()) return;
    const body = namedShown.find((b) => b.id === id) ?? bodies.find((b) => b.id === id);
    setPartEdit({ id, name: body?.name ?? "Part", draft: { ...(parts[id] ?? {}) } });
  };

  // ------------------------------------------------------------- what the canvas and lists show
  // Names, materials and colours people gave their parts (partProps.ts); Properties shows its draft at once.
  const parts = useMemo(() => partsMap(ps), [ps]);
  const propsOf = useCallback((id: string) => (partEdit?.id === id ? partEdit.draft : parts[id]), [partEdit, parts]);
  // Transparency (appearance/useAppearance.tsx): the right-click Appearance menu and its dock panel, on parts.
  const looks = useAppearance({
    noun: "part", readOnly,
    selected: [...new Set([...selection].map((r) => (r.startsWith("body:") ? r.slice(5) : bodyOfRef(result?.bodies ?? [], r))).filter((id): id is string => !!id))],
    items: (result?.bodies ?? []).filter((b) => !b.ghost).map((b) => ({ id: b.id, name: displayPartName(b.name, parts[b.id]), group: b.id, visible: !hiddenBodies.has(b.id), opacity: parts[b.id]?.appearance?.opacity ?? 1 })),
    commit(ids, opacity, label) {
      const op = opacityOp(tabId, PARTS_COLLECTION, (ps.collections?.[PARTS_COLLECTION] ?? {}) as Record<string, unknown>, ids, opacity, () => ({}));
      if (op) apply(op as Op, label);
    },
  });
  // Colours given to single features (featureColors.ts): their faces are painted over the part's colour.
  const featureColorsRaw = ps.collections?.feature_colors;
  const featureColors = useMemo(() => parseFeatureColors(featureColorsRaw), [featureColorsRaw]);
  // An extrude's cutting tool while its dialog is open (toolGhost.ts): it follows the start offset, the direction
  // and the end type at once, so a cut aimed off the part shows before the rebuild says it removed nothing.
  const ghostDraft = draft && !sketching ? draft : null;
  const toolGhostBodies = useMemo(
    () =>
      ghostDraft
        ? toolGhosts(ghostDraft.kind, ghostDraft.params, {
            frameOf: (id) => {
              const f = ps.features[id];
              return f ? frameOf(f) : null;
            },
            regionsOf: (id) => sketchRegions.get(id),
            length: (t) => {
              const r = localExpr(t, scope);
              return r.error || r.value == null ? null : r.value;
            },
            bodies: (ghostDraft.isNew ? result?.bodies : pre?.result.bodies ?? result?.bodies) ?? [],
          })
        : [],
    [ghostDraft?.kind, ghostDraft?.params, ghostDraft?.isNew, ps.features, sketchRegions, scope, pre, result], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const shownBodies = useMemo(() => {
    const own = withFaceTints(shown?.bodies ?? [], featureColors).map((b) => {
      const drag = looks.preview?.[b.id];
      const own = appearanceOf(propsOf(b.id));
      // While the Appearance slider is dragged, the parts it reaches show the opacity under it.
      const appearance = drag == null ? own : { ...(own ?? appearanceFor(null, null)), opacity: drag };
      return appearance ? { ...b, appearance } : b;
    });
    // R6: curves of curve features as one edges-only body, and the in-context ghosts.
    const curves = curvesBody(shown);
    const withGhosts = toolGhostBodies.length ? [...own, ...toolGhostBodies] : own;
    return curves || sctx.ghosts.length ? [...withGhosts, ...r6Extras(curves, sctx.ghosts)] : withGhosts;
  }, [shown, propsOf, sctx.ghosts, looks.preview, featureColors, toolGhostBodies]);
  const partsKey = JSON.stringify(ps.collections?.[PARTS_COLLECTION] ?? null);
  const bodies = useMemo(() => withPartNames(result?.bodies ?? [], doc, tabId), [result, partsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Assistant's finished work is drawn from its own rebuild until the document's has come: what is on the screen is
  // what Save saves, so Save need not wait for a slow server and then push the row aside.
  const drawnParts = useMemo(() => (aiPreview ? withPartNames(aiPreview.bodies, doc, tabId) : bodies), [aiPreview, bodies, partsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // A part's id is the id of the feature that started it: that is how a row knows it is a Base, and which part it made.
  const bodyIds = useMemo(() => new Set(bodies.map((b) => b.id)), [bodies]);
  const namedShown = useMemo(() => withPartNames(shownBodies, doc, tabId), [shownBodies, partsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const { total: systemMassG, unweighed } = systemMassGrams(bodies, propsOf);
  const fixedSet = useMemo(() => fixedParts(ps.collections?.[PARTS_COLLECTION]), [partsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Which part a face, edge or vertex is on, built once per rebuild (the Parts list's pick rows, Fix).
  const owner = useMemo(() => refOwner(bodies), [bodies]);
  const partName = (id: string) => bodies.find((b) => b.id === id)?.name ?? "Part";
  const pickedParts = useMemo(() => partsOfSelection(selection, owner), [selection, owner]);

  /**
   * Orient: one Transform that turns the part about its own centre, or lays a
   * flat face down on the Top plane (ai-core orient.ts). Turning the same part
   * again right after updates that Transform instead of adding another.
   * No turn and no flat face: wait for a face of the part to be clicked.
   */
  const orientPart = (id: string, req: (OrientRequest & { face?: string }) | null) => {
    const body = bodies.find((b) => b.id === id);
    const def = featureDef("transform");
    if (!body || !def || readOnly) return;
    const name = body.name ?? "Part";
    if (fixedSet.has(id)) return void toast({ title: `${name} is fixed`, description: "Unfix it first.", tone: "warning" });
    const face = req?.face ? body.faceInfo.find((f) => f.ref === req.face) : undefined;
    const normal = face && /^plan/i.test(face.type) ? face.normal : undefined;
    if (!req?.turn && !normal) {
      setLayFlatPick(id);
      setSelection(new Set());
      toast({ title: `Click a flat face of ${name}`, description: "That face turns down and the part sits on the Top plane.", action: { label: "Cancel", run: () => setLayFlatPick(null) } });
      return;
    }
    const pos = body.positions;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k + 2 < pos.length; k += 3) for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], pos[k + a]);
      max[a] = Math.max(max[a], pos[k + a]);
    }
    if (!(min[0] <= max[0])) return;
    const pose = orientPose({ turn: req?.turn, normal, toward: req?.toward }, { min, max }, pos);
    if (typeof pose === "string") return void toast({ title: "Not oriented", description: pose, tone: "warning" });
    // The last feature only moved this part, by plain numbers: fold this step into it.
    const last = rbIndex >= features.length - 1 ? features.at(-1) : undefined;
    const lp = last?.params;
    const nums = lp && ["dx", "dy", "dz", "rx", "ry", "rz"].map((k) => /^(-?[\d.]+(?:e-?\d+)?) (?:mm|deg)$/.exec(lp[k]?.t === "expr" ? lp[k].v : "")?.[1]);
    const merge = last?.kind === "transform" && !last.suppressed && !(lp?.copy?.t === "bool" && lp.copy.v) && JSON.stringify(lp?.bodies) === JSON.stringify({ t: "refs", v: [`body:${id}`] }) && nums?.every((n) => n != null);
    const next = merge ? thenPose(poseOf({ dx: +nums![0]!, dy: +nums![1]!, dz: +nums![2]!, rx: +nums![3]!, ry: +nums![4]!, rz: +nums![5]! }), pose) : pose;
    const exprs = poseParams(next);
    const label = req?.turn ? `Turn ${name} ${req.turn.deg}° about ${req.turn.axis.toUpperCase()}` : `Orient ${name}`;
    if (merge && last) {
      apply({ op: "batch", ops: Object.entries(exprs).map(([key, v]) => ({ op: "set_param", tab: tabId, feature: last.id, key, value: { t: "expr", v } })) }, label);
      return;
    }
    const params: Record<string, ParamValue> = {};
    for (const p of def.params) params[p.key] = p.default;
    params.bodies = { t: "refs", v: [`body:${id}`] };
    for (const [key, v] of Object.entries(exprs)) params[key] = { t: "expr", v };
    const feature: Feature = { id: newId(), name: nextName(def.label, features), order: insertionOrder(), kind: "transform", params, suppressed: false };
    if (apply({ op: "add_feature", tab: tabId, feature }, label) && rollback != null) setRollbackRaw(feature.id);
  };
  const orientRef = useRef(orientPart);
  orientRef.current = orientPart;
  // Lay flat on a face…: the next face picked decides; another part's face or a curved one says why and ends it.
  useEffect(() => {
    if (!layFlatPick) return;
    const face = [...selection].find((r) => r.startsWith("face:"));
    if (!selection.size) return;
    setLayFlatPick(null);
    if (!face) return;
    if (owner(face) !== layFlatPick) return void toast({ title: "That face is on another part", description: "Choose Orient ▸ Lay flat on a face… again and click a face of the part.", tone: "warning" });
    orientRef.current(layFlatPick, { face });
  }, [selection]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Deletes parts by deleting their history (ai-core partDelete.ts); Undo puts back exactly what went. */
  const planDelete = (ids: string[]) => planPartDelete(features, bodies, ids, (id) => ps.features[id]?.name ?? id);
  const deleteParts = (ids: string[]) => {
    const plan = planDelete(ids);
    if (plan.refused) {
      toast({ title: "The part was not deleted", description: plan.refused });
      return;
    }
    const gone = plan.features.map((id) => ps.features[id]).filter((f): f is Feature => !!f);
    const before = plan.trims.map((t) => ({ feature: t.feature, key: t.key, value: ps.features[t.feature]?.params[t.key] ?? null }));
    const ops = partDeleteOps(tabId, plan);
    const partNames = ids.map((id) => bodies.find((b) => b.id === id)?.name ?? "Part");
    const title = partNames.length === 1 ? `Deleted ${partNames[0]}` : `Deleted ${partNames.length} parts`;
    if (draft && plan.features.includes(draft.id)) closeDraft();
    if (!apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, title)) return;
    setSelection((s) => new Set([...s].filter((r) => !ids.includes(r.slice(5)) && !plan.features.includes(r.slice(8)))));
    const fix = plan.broken.map((id) => ps.features[id]?.name ?? id);
    toast({
      title,
      description: `${gone.length === 1 ? `1 feature (${gone[0].name})` : `${gone.length} features`} removed${fix.length ? `; ${fix.join(", ")} used it and need${fix.length === 1 ? "s" : ""} fixing` : ""}.`,
      action: {
        label: "Undo",
        run: () =>
          void apply({
            op: "batch",
            ops: [
              ...gone.map((f) => ({ op: "add_feature", tab: tabId, feature: f }) as Op),
              ...before.map((b) => ({ op: "set_param", tab: tabId, feature: b.feature, key: b.key, value: b.value }) as Op),
            ],
          }),
      },
    });
  };

  const names: RefNames = {
    // A location sketch placed on a face (Hole) is named before it is committed.
    feature: (id) => (draft?.id === id ? draft.name : ps.features[id]?.name ?? placedSketches.find((f) => f.id === id)?.name),
    order: (id) => index.get(id) ?? (draft?.id === id ? features.length : -1),
    region: (sketch, region) => {
      const i = sketchRegions.get(sketch)?.findIndex((r) => r.id === region) ?? -1;
      return i >= 0 ? i + 1 : undefined;
    },
    body: (id) => displayPartName(namedShown.find((b) => b.id === id)?.name ?? bodies.find((b) => b.id === id)?.name, propsOf(id)),
    context: sctx.label,
    entity: (sketch, id) => {
      const f = ps.features[sketch];
      if (f?.kind !== "sketch") return undefined;
      const noun = sketchEntityNoun(asSketch(f.params.geometry?.t === "json" ? f.params.geometry.v : null), id);
      // A construction line is a common revolve axis: say so, it is the one people look for.
      const cons = f.params.construction?.t === "json" && Array.isArray(f.params.construction.v) ? (f.params.construction.v as unknown[]) : [];
      return noun && cons.includes(id) ? `construction ${noun}` : noun;
    },
  };
  // Lists and chips say which edge or point: its length or position, not only "(3 of 12)" (F11, F14).
  const describe = (ref: string) => {
    const ghost = sctx.describeGhost(ref);
    if (ghost) return ghost;
    const end = memberEndLabel(ref, (beforeFeature ?? shown ?? result)?.members ?? {}, (id) => names.body?.(id));
    if (end) return end;
    const base = describeRef(ref, names);
    if (ref.startsWith("feature:") && draft?.kind === "hole" && ps.features[ref.slice(8)]?.kind === "sketch") return `All points of ${base}`;
    if (ref.startsWith("edge:")) {
      const e = edgeByRef(refBodies, ref);
      const d = edgeDetail(e?.points, units);
      // Where it is and between which faces, so twelve "45.30 mm along Y" edges read apart (R5F-13).
      const at = e ? edgePosition(e.points, units === "in" ? 25.4 : 1) : null;
      const faces = edgeFaces(ref, (r) => {
        const n = describeRef(r, names);
        return n.startsWith("Face") ? (faceDirection(refBodies, r) ?? "Face") + n.slice(4) : n;
      });
      return [base, d, faces, at].filter(Boolean).join(" · ");
    }
    if (ref.startsWith("face:")) {
      // A face says its kind, size and place, as an edge does (book survey 3d-d-03).
      const kind = faceDirection(refBodies, ref);
      const named = kind && base.startsWith("Face") ? kind + base.slice(4) : base;
      const d = faceDetail(locate(ref, refBodies)?.face, units);
      return d ? `${named} · ${d}` : named;
    }
    // Regions and curves say what and where (book survey 3d-b-05): "region 2 · Ø70 with 1 hole · 1,021 mm² · around (…)".
    const rs = ref.startsWith("region:") ? regionSketch(ref) : null;
    if (rs) {
      const reg = sketchRegions.get(rs)?.find((r) => `region:${rs}:${r.id}` === ref);
      return reg ? `${base} · ${regionDetail(reg, units, { fillsHole: fillsHole(sketchRegions.get(rs) ?? [], reg) })}` : base;
    }
    if (ref.startsWith("sline:")) {
      const sid = sketchOfRef(ref);
      const f = sid ? ps.features[sid] : undefined;
      const where = f?.kind === "sketch" ? sketchEntityWhere(asSketch(f.params.geometry?.t === "json" ? f.params.geometry.v : null), ref.slice(`sline:${sid}:`.length), units) : null;
      return where ? `${base} · ${where}` : base;
    }
    const sp = parseSketchPointRef(ref);
    if (sp) {
      const f = ps.features[sp.sketchId] ?? placedSketchesRef.current.find((x) => x.id === sp.sketchId);
      const pt = f && sketchOf(f, scope, projectionsNow?.[f.id]).sketch.points.find((q) => q.id === sp.pointId);
      return pt ? `${base} ${pointDetail(pt.x, pt.y, units)}` : base;
    }
    return base;
  };

  // A committed cut that warns about its side (both sides, or none removed) gets a toast with the fix (R5F-08).
  useSideWarnings({ features, status: busy ? null : result?.features ?? null, readOnly, apply: (op, label) => apply(op, label), tab: tabId });

  // Picks worth a second look before Done: an edge another fillet or chamfer already takes (R5F-13).
  const dialogNotes = (() => {
    if (draft?.kind === "sweep") return helixNotes(draft);
    if (!draft || (draft.kind !== "fillet" && draft.kind !== "chamfer")) return [];
    const picked = refsOf(draft.params.edges);
    return [...edgeReuse(features, draft.id, picked)].map(([ref, owner]) => ({
      text: `${describe(ref)} is already rounded by ${owner}. Rounding an edge twice usually fails.`,
      action: { label: "Remove it", run: () => setParam("edges", { t: "refs", v: refsOf(draft.params.edges).filter((r) => r !== ref) }) },
    }));
  })();

  /** Sweep along a helix: a section away from the helix's start comes out of phase, silently (book phase 3, 3D-33). */
  function helixNotes(d: NonNullable<typeof draft>): { text: string }[] {
    const hx = refsOf(d.params.path).map((r) => parseCurveRef(r)?.feature).find((id): id is string => !!id && !!helixCurve(id));
    const pts = hx ? helixCurve(hx) : undefined;
    const prof = refsOf(d.params.profiles)[0];
    const sid = prof ? regionSketch(prof) : null;
    const f = sid ? ps.features[sid] : undefined;
    const frame = f ? frameOf(f) : null;
    const region = sid ? sketchRegions.get(sid)?.find((r) => `region:${sid}:${r.id}` === prof) : undefined;
    if (!pts || pts.length < 3 || !frame || !region) return [];
    const why = sectionOffStart([pts[0], pts[1], pts[2]], frame, region, units);
    return why ? [{ text: why }] : [];
  }

  const finishedRegions = finished ? sketchRegions.get(finished.id) ?? [] : [];
  // A sketch just finished, still the newest feature, with regions to extrude.
  // Its largest region is the one to suggest: the plate, not the hole's disk inside it.
  // One outer region with holes is the profile (a tube's wall, not its bore, which can have more area).
  // Several outlines (four bolt circles) are all suggested; what fills a hole is not (book survey 3d-d-02).
  const outer = outerProfiles(finishedRegions);
  const finishedCtx = finished && features.at(-1)?.id === finished.id && outer.length ? { id: finished.id, name: ps.features[finished.id]?.name ?? finished.name, regions: outer.map((r) => `region:${finished.id}:${r.id}`) } : null;

  /** The @mentions for these refs (all of them, or none when one can't be named). */
  const mentionsFor = (refs: readonly string[]) => {
    const snap = assistantBag.current?.snapshot();
    const all = snap ? studioMentions(snap) : [];
    const found = refs.map((r) => all.find((m) => m.ref === r)).filter((m): m is NonNullable<typeof m> => !!m);
    return refs.length && found.length === refs.length ? found : [];
  };

  // ------------------------------------------------------------- commands (C4, UX-D)
  const bodiesOf = (featureId: string) => bodies.filter((b) => b.id === featureId || b.id.startsWith(`${featureId}.`)).map((b) => b.id);
  const api: StudioApi = {
    tab: tabId,
    readOnly,
    local: isLocal,
    sketching: !!sketching,
    dialog: draft?.name ?? null,
    features,
    status: result?.features ?? {},
    bodies,
    hiddenBodies,
    hiddenPlanes,
    selection: [...selection],
    rbIndex,
    filter,
    sketchShown: (f) => (f.kind === "sketch" ? sketchShown(f) : undefined),
    describe,
    createFeature,
    editFeature: (id) => {
      const f = ps.features[id];
      if (f) editFeature(f);
    },
    // Once the menu that asked for it has gone: it hands focus back as it leaves, which would close the field.
    startRename: (t) => afterMenus(() => setRenaming(t)),
    renameFeature: (id, name) => {
      if (name.trim() && ps.features[id] && name.trim() !== ps.features[id].name) apply({ op: "rename_feature", tab: tabId, feature: id, name: name.trim() });
    },
    renamePart,
    setSuppressed,
    folders,
    folderOf,
    createFolder,
    fileFeatures,
    groupByType,
    renameFolder: (id, name) => {
      const op = renameFolderOp(ps, tabId, id, name);
      if (op) apply(op);
    },
    startRenameFolder: (id) => afterMenus(() => setRenaming({ folder: id })),
    ungroup: (ids) => {
      const op = ungroupOp(tabId, ids);
      if (op) apply(op, ids.length === 1 ? `Ungrouped ${folders[ids[0]]?.name ?? "folder"}` : `Ungrouped ${ids.length} folders`);
    },
    setFolderSuppressed: (ids, suppressed) => {
      const op = suppressFoldersOp(ps, tabId, ids, suppressed);
      if (op) apply(op);
    },
    deleteFeatures,
    deleteParts,
    partDeleteBlocked: (ids) => (rollback ? "Roll to the end first: features after the bar may use it." : planDelete(ids).refused),
    moveFeature: (id, dir) => {
      const f = ps.features[id];
      if (f) moveFeature(f, dir);
    },
    rollbackTo: setBarIndex,
    setSketchShown: (id, on) => setSketchShownOverride((m) => new Map(m).set(id, on)),
    setPlanesHidden: (refs, hide) =>
      setHiddenPlaneList((list) => {
        const n = new Set<string>(list);
        for (const r of refs) if (isOriginPlaneRef(r) || r.startsWith("feature:")) (hide ? n.add(r) : n.delete(r));
        return [...ORIGIN_PLANE_REFS.filter((r) => n.has(r)), ...[...n].filter((r) => r.startsWith("feature:")).sort()];
      }),
    setBodiesHidden: (ids, hide) =>
      setHiddenBodies((h) => {
        const n = new Set(h);
        for (const id of ids) (hide ? n.add(id) : n.delete(id));
        return n;
      }),
    isolate: (ids) => setHiddenBodies(new Set(bodies.map((b) => b.id).filter((id) => !ids.includes(id)))),
    showAll: () => setHiddenBodies(new Set()),
    sketchOn: (ref) => void createSketchOnPlane(ref),
    setSelection: (refs) => setSelection(new Set(refs)),
    setFilter,
    openMenu: () => openSelectionMenu(),
    normalTo: (ref) => {
      const frame = PRINCIPAL_PLANES[ref] ?? shown?.planes[ref] ?? result?.planes[ref];
      if (frame) return viewport.current?.normalTo({ origin: frame.origin, normal: frame.n, up: frame.y });
      const face = locate(ref, shownBodies)?.face;
      if (face?.origin && face.normal) viewport.current?.normalTo({ origin: face.origin, normal: face.normal });
    },
    zoomTo: () => viewport.current?.zoomToSelection(),
    exportAs: (format) => {
      if (!exportAllowed) return;
      const run = regen.exportFile;
      if (!run) return;
      const pool = format === "dxf" ? sheetBodies(shownBodies) : shownBodies.filter((b) => b.kind !== "surface" && !b.ghost);
      const singleName = pool.length === 1 ? fileBase(pool[0], parts[pool[0].id]) : undefined;
      run(tabId, format, singleName).catch((e) => toast({ tone: "danger", title: "Export failed", description: friendlyError(e, { 403: "You don't have permission to export this document." }) }));
    },
    canExport: exportAllowed && !!regen.exportFile,
    exportAllowed,
    exportBlockedReason: exportBlocked,
    exportPart: (id, kind) => {
      if (!exportAllowed) return;
      void exportOneBody(id, kind);
    },
    exportParts: (ids, kind) => {
      if (!exportAllowed) return;
      const all = shown?.bodies ?? bodies;
      const files = ids.map((id) => all.find((b) => b.id === id)).filter((b): b is RegenBody => !!b && canMeshExport(b))
        .map((b) => ({ name: displayPartName(b.name, parts[b.id]), count: 1, mesh: b }));
      if (files.length) downloadPartFiles(files, kind, files.length === 1 ? files[0].name : `${tab?.name ?? "Component"} parts`);
    },
    exactExportReason: exportBlocked ?? exactExportReason ?? (onExactExport ? null : NEEDS_SERVER),
    help: (topic) => openHelp(topic || "tool:sketch"),
    copy: (text) => {
      void navigator.clipboard?.writeText(text).then(
        () => toast({ title: "Copied", description: text }),
        () => toast({ title: "Couldn't copy", description: "The browser didn't allow it.", tone: "warning" }),
      );
    },
    openProperties: (id) => afterMenus(() => openProperties(id)),
    askAbout: (refs, preset) => {
      void runCommand("panel.assistant");
      if (refs.length) setSelection(new Set(refs));
      const labels = refs.map((r) => ({ label: describe(r) }));
      // Your own question names the items with @ (ai/agent/mentions.ts); presets keep their wording.
      const own = preset ? [] : mentionsFor(refs);
      // The geometry as numbers (the server's brief digest) stands in for the context's long forms; without a server, as before.
      // Weighed as the Parts list weighs (partRows below), so the digest's mass is the one people see.
      const densities = Object.fromEntries(partRows.flatMap((r) => {
        const d = densityOf(propsOf(r.body.id)) ?? (r.material ? MATERIALS[r.material] : undefined);
        return d ? [[r.body.id, d]] : [];
      }));
      const digest = isLocal || !regen.analyze ? Promise.resolve(null) : regen.analyze({ tab: tabId, kind: "digest", densities }).catch(() => null);
      void digest.then((g) => askAssistant({
        prompt: preset ? presetMessage(preset, labels) : own.length ? `${own.map((m) => `@${m.label}`).join(" ")} ` : askPrompt(refs.length === 1 ? labels[0].label : refs.length ? `${refs.length} selected` : tab?.name ?? "Component", refs),
        ...(own.length ? { mentions: own } : {}),
        // With the digest the numbers stand in for the picture and the camera pose that explains it; the camera button still captures.
        ...(g?.ok ? {} : { capture: { outline: refs.length > 0 } }),
        context: () => buildViewContext({ ...viewContextInput(refs), ...(g?.ok ? { digest: g, camera: null } : {}) }, { preset, perf: preset === "slow", capturedAt: new Date().toISOString() }),
        contextLabel: preset === "slow" ? "Model context + rebuild profile" : "Model context",
        send: !!preset,
      }));
    },
    ask: (refs) => {
      void runCommand("panel.assistant");
      // The items go in as @mentions (ai/agent/mentions.ts): the words stay readable and the model gets their exact refs.
      const mentions = mentionsFor(refs);
      const label = refs.length === 1 ? describe(refs[0]) : refs.length ? `${refs.length} selected` : tab?.name ?? "Component";
      askAssistant(mentions.length ? { prompt: `${mentions.map((m) => `@${m.label}`).join(" ")} `, mentions } : { prompt: askPrompt(label, refs) });
    },
  };
  dragLive.current = { readOnly, sketching: !!sketching, draft: !!draft, selection, bodies: shown?.bodies ?? [], fixed: fixedSet, name: partName };

  // The Assistant (ai/) reads and edits the Component through the same ops as a person.
  assistantBag.current = {
    apply,
    waitIdle,
    snapshot: () => ({
      tabId,
      tabName: tab?.name ?? "Component",
      units: doc.units ?? "mm",
      features,
      ps,
      result,
      selection: [...selection],
      names,
    }),
    nextId: newId,
    nextName: (label) => nextName(label, features),
    orderAfter: insertionOrder,
    orderKeys: (n) => {
      const out: string[] = [];
      let prev = features.at(-1)?.order ?? null;
      for (let i = 0; i < n; i++) {
        const k = local_orderKeyBetween(prev, null);
        out.push(k);
        prev = k;
      }
      return out;
    },
    readOnly,
    ...agentExtras({
      session, regen, tabId, configuration: activeConfig, setConfiguration: setActiveConfig, readOnly, setSelection,
      setPreview: (r) => {
        setAiPreview(aiKey, r);
        const view = runView();
        if (!view) return;
        // Mid-request a null (someone else's edit with nothing staged, a commit with nothing to rebuild, a rollback)
        // only clears the picture: the Send camera stays the baseline, and the runs.ts listener above ends the run
        // when the request really ends.
        if (!r) {
          if (!busyTabIds().includes(tabId)) runFit.end(false, view);
        } else if (runFit.preview(r.bodies.length, result?.bodies.length ?? 0, view)) fitForRun();
      },
      settlePreview: () => {
        settleAiPreview(aiKey);
        const view = runView();
        const fit = view && runFit.end(true, view);
        // The first version of a design on the simple view gets its moment; every other change is framed as it is.
        if (simple && madeNothing.current && peekAiPreview<RegenResult>(aiKey)?.value.bodies.length) simpleRef.current?.firstLook();
        else if (fit) fitForRun();
      },
      // A phone's tree is a closed sheet: Show in tree opens it.
      revealTree: phone ? () => leftDock.current?.expand() : undefined,
    }),
  };
  /** What runFit reads of the view; null off phones. */
  function runView(): RunView | null {
    const v = phone ? viewport.current : null;
    return v ? { camera: v.getCamera(), navigatedAt: v.navigatedAt() } : null;
  }
  /** Frames the Assistant's work once it is drawn; the camera that fit leaves counts as unmoved (phoneFraming.ts). */
  function fitForRun() {
    window.setTimeout(() => {
      const v = viewport.current;
      if (!v) return;
      v.fit();
      runFit.fitted(null);
      window.setTimeout(() => runFit.fitted(viewport.current?.getCamera() ?? null), 450);
    }, 120);
  }
  /** The model context for "Ask AI about this item" and Capture window (ai-core viewContext). */
  function viewContextInput(refs: readonly string[]): ViewContextInput {
    const shownBodiesNow = (shown ?? result)?.bodies ?? [];
    const last = lastToast();
    return {
      tab: { kind: "part_studio", name: tab?.name ?? "Component" },
      document: doc.name,
      picked: refs.map((r) => ({ ref: r, label: describe(r) })),
      variables: Object.entries(scope).map(([name, expr]) => ({ name, expr: String(expr) })),
      features: features.map((f) => {
        const st = result?.features[f.id];
        return { name: f.name, kind: f.kind, suppressed: !!f.suppressed, status: st?.status, message: st?.message, ms: st?.ms };
      }),
      units,
      camera: viewport.current?.cameraPose?.() ?? null,
      // The last message counts while it is recent: an old toast is not what the question is about.
      lastMessage: last && Date.now() - last.at < 10 * 60_000 ? { tone: last.tone, title: last.title, ...(last.description ? { description: last.description } : {}) } : null,
      counts: { bodies: shownBodiesNow.length, faces: shownBodiesNow.reduce((n, b) => n + (b.faces?.length ?? 0), 0), triangles: shownBodiesNow.reduce((n, b) => n + Math.round((b.indices?.length ?? 0) / 3), 0) },
      totalMs: result?.timings?.total_ms,
    };
  }
  const viewContextRef = useRef(viewContextInput);
  viewContextRef.current = viewContextInput;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const assistantApi = useMemo<AssistantApi>(() => ({
    ...forwardAgent(assistantBag),
    apply: (op, label) => assistantBag.current!.apply(op, label),
    waitIdle: () => assistantBag.current!.waitIdle(),
    snapshot: () => assistantBag.current!.snapshot(),
    nextId: () => assistantBag.current!.nextId(),
    nextName: (label) => assistantBag.current!.nextName(label),
    orderAfter: () => assistantBag.current!.orderAfter(),
    orderKeys: (n) => assistantBag.current!.orderKeys(n),
    get readOnly() { return assistantBag.current!.readOnly; },
    viewContext: (o) => viewContextRef.current(o?.refs ?? [...selectionRef.current]),
  }), []);
  useAssistantPanel(assistantApi, [features.length, result?.bodies.length ?? 0, selection.size, busy]);
  // Every command answers `suggest(ctx)` from the same rules as the menus (UX-C), for the palette and agents.
  const partExtra = { tabId, props: propsOf, apply, orient: orientPart, featureColor: (id: string) => featureColors[id], cutList: { members: Object.keys(result?.members ?? {}).length, open: () => setCutOpen(true) } };
  // R7-D: planned direct edits go in as one undo step, in rebuild order.
  const addFeatures = (steps: { kind: string; name: string; params: Record<string, unknown> }[]): boolean => {
    if (readOnly || sketching || isLocal || !steps.length) return false;
    const atEnd = rbIndex >= features.length - 1;
    let prev = atEnd ? (features.at(-1)?.order ?? null) : rbIndex >= 0 ? features[rbIndex].order : null;
    const next = atEnd ? null : features[rbIndex + 1].order;
    const ops: Op[] = [];
    for (const step of steps) {
      const def = featureDef(step.kind);
      if (!def) return false;
      const order = local_orderKeyBetween(prev, next);
      prev = order;
      const op = commitOp(newDraft(def, { id: newId(), name: step.name, order }, argsToParams(def, step.params as FeatureArgs["params"])), tabId, undefined);
      if (op) ops.push(op);
    }
    return apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, steps.map((x) => x.name).join(", "));
  };
  const directExtra = { addFeatures, openRecognized: () => setRecOpen(true) };
  // R7-B: Flat pattern toggles its panel; another part switches it.
  const sheetExtra: SheetExtra = { sheets: () => sheetBodies(bodies), openFlat: (part) => setFlatPart((cur) => (cur && (!part || cur === part) ? null : (part ?? sheetBodies(bodies)[0]?.id ?? null))) };
  const weldExtra = { members: () => result?.members ?? {}, openProfiles: () => setProfilesOpen(true) };
  const allCommands = (a: StudioApi) => withOverrides([...studioCommands(a), ...partCommands(a, partExtra), ...directCommands(a, directExtra), ...sheetCommands(a, sheetExtra)], weldCommands(a, weldExtra));
  const studioCmds = withSuggestions(allCommands(api), (ctx) => suggest({ api, refs: refsOfContext(ctx), finished: finishedCtx }, 12));
  // The strip and the tree's menus read these directly, not through the registry: translate them the same way.
  const cmdIndex = new Map(studioCmds.map((c) => [c.id, localized(c)] as const));
  // Go to feature: the palette lists every feature (palette/state.ts); choosing one selects its row and brings it into view.
  const goToFeature = (id: string) => {
    leftDock.current?.expand();
    setSelection(new Set([`feature:${id}`]));
    setReveal((r) => ({ id, n: (r?.n ?? 0) + 1 }));
  };
  // A variable's Used count: its features selected together, the first one in view.
  const showVariableUsers = (_name: string, users: Feature[]) => {
    if (!users.length) return;
    leftDock.current?.expand();
    setSelection(new Set(users.map((f) => `feature:${f.id}`)));
    setReveal((r) => ({ id: users[0].id, n: (r?.n ?? 0) + 1, with: users.map((f) => f.id) }));
  };
  // The tree marks the rows whose values read a variable, the studio's own or the document's.
  const scopeNames = Object.keys(scope);
  const variablesOfFeature = (f: Feature) => (scopeNames.length ? variablesUsedBy(f, scopeNames) : []);
  const goToRef = useRef(goToFeature);
  goToRef.current = goToFeature;
  // A feature found by the Document navigator's search, in this Component: on opening, or now if already open.
  // One tick after mounting: a selection set while the studio mounts did not survive it.
  useEffect(() => {
    const take = () => {
      const id = takeReveal(tabId);
      if (id) goToRef.current(id);
    };
    const t = setTimeout(take, 0);
    const off = onRevealRequest(take);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [tabId]);
  const featureListKey = JSON.stringify(features.map((f) => [f.id, f.name, f.kind, operationOf(f) ?? ""]));
  useEffect(() => {
    const rel = relationsOf(features);
    const stage = stagesOf(features, { relations: rel, bodyIds });
    setPaletteFeatures(features.map((f, i) => ({
      id: f.id, name: f.name, kind: f.kind, operation: operationOf(f),
      detail: tr("palette.featureDetail", { type: phrase(featureTypeWord(f, featureDef(f.kind))), n: i + 1, stage: phrase(stageInfo(stage.get(f.id) ?? "spare").label) }),
      go: () => goToRef.current(f.id),
    })));
    return () => setPaletteFeatures([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featureListKey, bodyIds]);
  const extras: MenuExtras = {
    finished: finishedCtx,
    units,
    setUnits,
    view: (name) => (name === "fit" ? viewport.current?.fit() : viewport.current?.view(name as ViewName)),
    clearSelection: () => setSelection(new Set()),
    bodiesOf,
    fixed: (id) => fixedSet.has(id),
    sketchable: (ref) => isSketchableRef(ref, shown?.planes ?? result?.planes, shown?.bodies ?? result?.bodies) || sctx.isPlanarGhost(ref),
    members: () => result?.members ?? {},
    appearance: (ids) => looks.menu(ids),
    featureColor: (id) => featureColors[id],
  };
  /**
   * A menu for what was right-clicked acts on exactly that: its commands are
   * built with it as the selection, even before React applies the click's own
   * selection change (CAD convention: a right-click selects first).
   */
  const menuFor = (target: MenuTarget): MenuItem[] => {
    if (target.kind !== "refs") return contextMenu(target, api, cmdIndex, extras);
    const a: StudioApi = { ...api, selection: target.refs };
    return contextMenu(target, a, new Map(allCommands(a).map((c) => [c.id, localized(c)] as const)), extras);
  };

  /** The context menu for the selection, from the keyboard: at the mini-toolbar, else the canvas centre. */
  function openSelectionMenu() {
    const r = canvasBox.current?.getBoundingClientRect();
    if (!r) return;
    const at = miniAt ? { x: r.left + miniAt.x, y: r.top + miniAt.y } : { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    openContextMenuAt(at.x, at.y, selection.size ? menuFor({ kind: "refs", refs: [...selection] }) : menuFor({ kind: "canvas" }));
  }

  const selectionKey = [...selection].join("|");
  // While a sketch is open the Sketcher's scope owns these keys; the checks on
  // `sketching` cover the render before it mounts.
  const base: Command[] = [
    { id: "edit.undo", label: "Undo", group: "edit", icon: Undo2, shortcut: "Mod+Z", enabled: () => !readOnly && !sketching && session.canUndo(), disabledReason: () => (readOnly ? "View only" : "Nothing to undo"), run: () => !readOnly && session.undo() },
    { id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], enabled: () => !readOnly && !sketching && session.canRedo(), disabledReason: () => (readOnly ? "View only" : "Nothing to redo"), run: () => !readOnly && session.redo() },
    { id: "select.clear", label: "Clear selection", group: "select", icon: Eraser, shortcut: "Escape", keys: ["Shift+Escape"], enabled: () => !sketching, run: () => setSelection(new Set()) },
    // Fit works in a sketch too: the Sketcher has no F of its own (Fillet is Shift+F, D-18).
    { id: "view.fit", label: "Fit", group: "view", icon: Maximize2, shortcut: "F", run: () => viewport.current?.fit() },
    {
      id: "sketch.editSelected", label: "Edit selected sketch", group: "edit", icon: featureKindIcon("sketch"), shortcut: "Enter",
      description: "Open the selected sketch (or the sketch of the selected curve, point or region) in the sketcher.",
      enabled: () => !sketching && !draft && !!sketchToEdit() && enterIsOurs(),
      run: () => {
        const f = sketchToEdit();
        if (f) editFeature(f);
      },
    },
  ];
  useCommands("tab", [...base, ...studioCmds], [readOnly, !!sketching, draft?.name ?? "", features.length, selectionKey, rbIndex, bodies.length, hiddenBodies.size, filter, isLocal, partsKey, JSON.stringify(features.map((f) => [f.name, f.suppressed])), JSON.stringify(ps.collections?.feature_folders ?? null)]);

  // Enter and Esc reach the dialog from anywhere in the page, not only from inside its card.
  const enterIsOurs = () => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return true;
    if (a.closest(".ps-dialog")) return false;
    return !a.closest("button, a[href], textarea, select, input, [role=button], [role=menuitem], [role=option], [role=combobox], [role=listbox], [role=tab], [role=separator], [role=treeitem], [contenteditable], .cm-editor");
  };
  /** Focus is on the canvas (or nowhere): Tab goes into the dialog, not to the top of the page. */
  const tabIsOurs = () => {
    const a = document.activeElement as HTMLElement | null;
    return !a || a === document.body || (!!a.closest(".ps-canvas") && !a.closest(".ps-dialog"));
  };
  const focusDialog = () => {
    const card = canvasBox.current?.querySelector<HTMLElement>(".ps-dialog");
    const target = card?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), textarea, [role=combobox], .selbox, button");
    (target ?? card)?.focus();
  };
  // Finish/Done/Cancel leave the keyboard on the canvas, not on <body> (F9).
  useFocusReturn(!!sketching, () => overlay?.dom);
  useFocusReturn(!!draft, () => overlay?.dom, doneToCanvas);
  useCommands("dialog", draft ? [
    { id: "dialog.done", label: "Done", group: "edit", icon: Check, shortcut: "Enter", enabled: enterIsOurs, run: () => void done() },
    { id: "dialog.cancel", label: "Cancel", group: "edit", icon: X, shortcut: "Escape", keys: ["Shift+Escape"], run: cancel },
    { id: "dialog.focus", label: "Go to the dialog", group: "navigate", icon: ListTree, shortcut: "Tab", enabled: tabIsOurs, run: focusDialog },
    { id: "edit.undo", label: "Undo", group: "edit", icon: Undo2, shortcut: "Mod+Z", enabled: () => draftHistory.current.past.length > 0, run: () => stepDraft(true) },
    { id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], enabled: () => draftHistory.current.future.length > 0, run: () => stepDraft(false) },
  ] : [], [!!draft, draftRev]);

  useCommands("dialog", planePick && !draft && !sketching ? [
    { id: "sketch.planePick.cancel", label: "Cancel", group: "edit", icon: X, shortcut: "Escape", run: () => setPlanePick(false) },
  ] : [], [planePick, !!draft, !!sketching]);

  // ------------------------------------------------------------- dock panels (C5): Variables and Configurations
  useDockPanel(
    {
      id: "variables", label: "Variables", icon: Variable, group: "tab", order: 10,
      description: "Named lengths and numbers the features can use. A parameter can be a name, such as width.",
      badge: () => Object.keys(ps.variables).length || null,
      badgeLabel: (n) => (n === 1 ? "1 variable" : `${n} variables`),
      render: () => <VariablesPanel ps={ps} features={features} readOnly={readOnly} scope={scope} documentVariables={docVariables(doc)} units={units} footer={<InheritedVariables docVars={docVariables(doc)} local={ps.variables} features={features} onShowUsers={showVariableUsers} />} onShowUsers={showVariableUsers} onSet={(name, expr) => apply({ op: "set_variable", tab: tabId, name, expr })} />,
    },
    [JSON.stringify(ps.variables), JSON.stringify(docVariables(doc)), readOnly, ps.features],
  );
  useDockPanel(
    {
      id: "configurations", label: "Configurations", icon: Configuration, group: "tab", order: 20,
      description: "Sets of those values, such as a small and a large version of the same part.",
      badge: () => configNames.length || null,
      badgeLabel: (n) => (n === 1 ? "1 configuration" : `${n} configurations`),
      render: () => (
        <ConfigurationsPanel ps={ps} doc={doc} tabId={tabId} studioName={tab?.name ?? "Component"} readOnly={readOnly} active={activeConfig} onActivate={setActiveConfig}
          apply={apply} undo={() => session.undo()} regenConfig={isLocal ? undefined : (c, ops) => previewRegen(regen, session.doc(), tabId, c, ops)} />
      ),
    },
    [JSON.stringify(ps.configurations ?? {}), JSON.stringify(ps.variables), ps.features, ps.collections, doc.variables, activeConfig, readOnly, isLocal],
  );

  // Custom Tools Studio (user-authored macro pipelines, GraphiScript, and AI-created selection tools).
  const customToolsState = useCustomTools(doc);
  const [activeCustomToolId, setActiveCustomToolId] = useState<string | null>(null);
  const customToolSelection = useMemo<SelectionContext>(() => {
    const faces: string[] = [];
    const edges: string[] = [];
    const bodiesSel: string[] = [];
    const planes: string[] = [];
    for (const ref of selection) {
      if (ref.startsWith("face:")) faces.push(ref);
      else if (ref.startsWith("edge:")) edges.push(ref);
      else if (ref.startsWith("body:")) bodiesSel.push(ref);
      else if (ref.startsWith("plane:")) planes.push(ref);
    }
    return { faces, edges, bodies: bodiesSel, planes };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey]);
  // Use the stable DockStore reference (never useDock() here, which subscribes to dock version and would loop with useDockPanel).
  const dockStoreForCustom = useDockStore();
  const openCustomToolsPanel = useCallback(() => {
    dockStoreForCustom?.open("custom-tools");
  }, [dockStoreForCustom]);
  const pinnedCustomRibbonTools = useMemo(
    () =>
      customToolsState.pinnedTools.map((entry) => ({
        id: entry.id,
        name: entry.name,
        icon: entry.icon,
        description: entry.description,
        onRun: () => {
          setActiveCustomToolId(entry.id);
          dockStoreForCustom?.open("custom-tools");
        },
      })),
    [customToolsState.pinnedTools, dockStoreForCustom],
  );
  const runCustomToolFromPanel = useCallback(
    async (tool: CustomToolDef, plan: CustomToolPlanResult) => {
      if (plan.aiPrompt) {
        askAssistant({ prompt: plan.aiPrompt, send: true, target: { docId: doc.id, tabId } });
        toast({ title: `Sent "${tool.name}" to the AI assistant` });
        return;
      }
      if (plan.steps.length === 1 && plan.steps[0].tool.startsWith("add_")) {
        const kind = plan.steps[0].tool.slice(4);
        const cmd = cmdIndex.get(`feature.${kind}`);
        if (cmd) {
          cmd.run({ params: plan.steps[0].args });
          toast({ title: `Opened "${tool.name}"` });
          return;
        }
      }
      const stepLines = plan.steps.map((s, i) => `${i + 1}. \`${s.tool}\` with ${JSON.stringify(s.args)}`).join("\n");
      askAssistant({
        prompt: `Run custom tool "${tool.name}" on the active Component by executing these exact steps:\n${stepLines}`,
        send: true,
        target: { docId: doc.id, tabId },
      });
      toast({ title: `Running "${tool.name}"`, description: `${plan.steps.length} step${plan.steps.length === 1 ? "" : "s"} sent to the AI assistant.` });
    },
    [cmdIndex, doc.id, tabId],
  );
  useDockPanel(
    {
      id: "custom-tools", label: "Custom tools", icon: Sparkles, group: "tab", order: 25,
      description: "Run or author your own face/edge/body CAD tools via Visual Macro, GraphiScript code, MCP, or AI Chat.",
      badge: () => customToolsState.pinnedTools.length || null,
      badgeLabel: (n) => (n === 1 ? "1 pinned tool" : `${n} pinned tools`),
      render: () => (
        <CustomToolsPanel
          doc={doc}
          selection={customToolSelection}
          readOnly={readOnly}
          activeToolId={activeCustomToolId}
          onRunTool={runCustomToolFromPanel}
          onAskAi={(prompt) => askAssistant({ prompt, send: true, target: { docId: doc.id, tabId } })}
          onSaveToDocument={(tool) => {
            apply({ op: "set_entry", tab: tabId, collection: CUSTOM_TOOLS_COLLECTION, id: tool.id, value: tool });
          }}
          onDeleteFromDocument={(id) => {
            apply({ op: "set_entry", tab: tabId, collection: CUSTOM_TOOLS_COLLECTION, id, value: null });
          }}
        />
      ),
    },
    // Only primitive / stable deps — never unstable function refs (useDockPanel reads latest.current on render).
    [selectionKey, readOnly, activeCustomToolId, customToolsState.pinnedTools.length, tabId, JSON.stringify(ps.collections?.[CUSTOM_TOOLS_COLLECTION] ?? {})],
  );

  // ------------------------------------------------------------- floating dialog insets
  // Framing (fit, views) keeps the model clear of the dialog card; the canvas itself never changes size.
  // Up to 1023 px partstudio.css docks the dialog along the bottom at full width (D-23), tablets included.
  const [compactHud, setCompactHud] = useState(false);
  const useHud = !!(draft && draftDef && !phone && compactHud && supportsInlineHud(draft.kind, draft.params));
  const dialogDocked = useMediaQuery("(max-width: 1023px)");
  useLayoutEffect(() => {
    const box = canvasBox.current;
    const card = draft ? box?.querySelector<HTMLElement>(".ps-dialog") : null;
    if (!box || !card) {
      setInsets(undefined);
      return;
    }
    const measureCard = () => {
      // Docked along the bottom, the dialog's height is the inset (phoneFraming.ts); read as a side card it took the width.
      const next: Insets = cardInsets(box.getBoundingClientRect(), card.getBoundingClientRect(), phone || dialogDocked);
      setInsets((prev) => (prev && prev.left === next.left && prev.right === next.right && prev.bottom === next.bottom ? prev : next));
    };
    measureCard();
    const ro = new ResizeObserver(measureCard);
    ro.observe(box);
    ro.observe(card);
    card.addEventListener("pointerup", measureCard);
    return () => {
      ro.disconnect();
      card.removeEventListener("pointerup", measureCard);
    };
  }, [draft?.id, phone, dialogDocked, useHud]);

  // ------------------------------------------------------------- render
  const highlights = useMemo((): Highlight[] | undefined => {
    if (draft && draftDef) {
      // Until the preview arrives, the canvas is the model being picked, so the
      // chosen faces and edges are what get the selection colour.
      if (picking && activeField && shown !== livePreview?.result) {
        const others = draftDef.params.filter((p) => p.kind.type === "refs" && p.key !== activeField.key).flatMap((p) => refsOf(draft.params[p.key]));
        return [
          { refs: expandRefs(others, shownBodies), style: "reference" },
          { refs: expandRefs(refsOf(draft.params[activeField.key]), shownBodies), style: "select" },
          ...(chipHover?.startsWith("feature:") ? [{ refs: expandRefs([chipHover], shownBodies), style: "preselect" as const }] : []),
        ];
      }
      return [{ refs: facesOfFeature(shownBodies, draft.id), style: "preview-add" }, ...(chipHover?.startsWith("feature:") ? [{ refs: expandRefs([chipHover], shownBodies), style: "preselect" as const }] : [])];
    }
    // A feature selected in the list lights its faces; hovering a row pre-lights them.
    const hl: Highlight[] = [];
    const selFeatures = [...selection].filter((r) => r.startsWith("feature:")).map((r) => r.slice(8));
    if (selFeatures.length) {
      const style = replay.active && replayExplanation ? replayExplanation.highlightStyle : "select";
      hl.push({ refs: selFeatures.flatMap((id) => facesOfFeature(shownBodies, id)), style });
    }
    if (hover?.startsWith("feature:")) hl.push({ refs: facesOfFeature(shownBodies, hover.slice(8)), style: "preselect" });
    return hl.length ? hl : undefined;
  }, [draft, draftDef, picking, activeField, shownBodies, selection, hover, shown, livePreview, chipHover, replay.active, replayExplanation]);

  // Section view: the Section panel, its commands, and the planes the viewport cuts with (section/useSectionView.tsx).
  const singleSelectedFace = selection.size === 1 ? [...selection][0] : null;
  const selectedFace = singleSelectedFace?.startsWith("face:")
    ? { ref: singleSelectedFace, body: bodyOfRef(shownBodies, singleSelectedFace) ?? undefined }
    : null;
  const section = useSectionView({
    session, tabId, readOnly, bodies: shownBodies, scopeNoun: "parts",
    selected: [...new Set([...selection].map((r) => (r.startsWith("body:") ? r.slice(5) : bodyOfRef(bodies, r))).filter((id): id is string => !!id))],
    selectedFace,
    nameOf: (id) => bodies.find((b) => b.id === id)?.name ?? id,
  });
  sectionPickingRef.current = section.picking;
  useEffect(() => {
    if (!overlay) return;
    if (section.picking) overlay.dom.style.cursor = "crosshair";
    else if (overlay.dom.style.cursor === "crosshair") overlay.dom.style.cursor = "";
  }, [section.picking, overlay]);
  // Plane features are drawn in the view too, so they highlight there when selected or hovered, as origin planes do.
  const featurePlaneRefs = useMemo(() => new Set(featurePlanes.map((p) => p.ref)), [featurePlanes]);
  const viewRef = (r: string) => /^(face|edge|vertex|body|plane|curve|ctxsrc):/.test(r) || featurePlaneRefs.has(r);
  const viewSelected = useMemo(() => new Set([...selection].filter(viewRef)), [selection, featurePlaneRefs]); // eslint-disable-line react-hooks/exhaustive-deps
  const sketchMeasureSelected = useMemo(() => new Set(sketchMeasureRefs), [sketchMeasureRefs]);
  const viewHover = shownHover && viewRef(shownHover) ? shownHover : null;

  const sketchFeature = sketching ? ps.features[sketching.id] : null;
  const errorIds = features.filter((f) => result?.features[f.id]?.status === "error").map((f) => f.id);
  // The sketch face's edges and vertices in plane coordinates: drawn for reference and snapped to (Project).
  const sketchReferences = useMemo(() => {
    if (!sketchFeature) return undefined;
    const frame = frameOf(sketchFeature) ?? PRINCIPAL_PLANES["plane:top"];
    const refs = sketchFaceReferences(sketchFeature, shown?.bodies ?? result?.bodies ?? [], frame);
    // Nothing the section cuts away is offered to snap to.
    const sv = section.view;
    if (!sv) return refs;
    const owners = shown?.bodies ?? result?.bodies ?? [];
    return clipSketchReferences(refs, (ref, x, y) => {
      const body = sv.bodies ? bodyOfRef(owners, ref) : null;
      if (sv.bodies && (!body || !sv.bodies.includes(body))) return null;
      const w = toWorld(frame, x, y);
      return Math.max(...sv.planes.map((pl) => cutDistance(pl, [w.x, w.y, w.z])));
    });
  }, [sketchFeature, frameOf, shown, result, section.view]);
  const fieldErrors = attempted && draft && draftDef ? validateDraft(draftDef, draft.params, evaluate) : {};
  const planeLabel = (f: Feature) => describe(refsOf(f.params.plane)[0] ?? "plane:top");

  // Hide mass readouts whenever features fail to rebuild (e.g. a failed shell/cut leaves an un-hollowed block).
  const massInvalid = errorIds.length > 0 || !!result?.offline || isLocal;
  const validSystemMassG = massInvalid ? undefined : systemMassG;
  // The BOM material of each part, for its row and mass (S5's BOM data, read only).
  const props = useMemo(() => partProperties(doc), [doc]);
  // Properties (partProps.ts) first; a material the BOM gave the part (S5's data) is the fallback.
  const partRows: PartRow[] = bodies.map((b) => {
    const own = propsOf(b.id);
    const bom = props[`${tabId}:${b.id}`]?.material;
    const material = own?.material ?? (typeof bom === "string" && bom ? bom : undefined);
    const density = densityOf(own) ?? (material ? MATERIALS[material] : undefined);
    return { body: b, material, density, mass: massInvalid ? undefined : massGrams(b.mass?.volume, density), color: own?.color ? rgbToHex(own.color) : undefined, fixed: !!own?.fixed };
  });
  useMassPropertiesPanel({
    rows: partRows, selection, units, offline: isLocal ? OFFLINE_MESSAGE : null, rebuildErrors: errorIds.length,
    // The simple view marks a picked face and nothing else: no centre of gravity over it.
    overlay: simple ? null : overlay, theme: theme === "light" ? "light" : "dark", describe,
    // A typed density overrides the material's; clearing it goes back to the material's.
    onDensity: readOnly ? undefined : (id, density) => {
      const value = serializePartProps({ ...(parts[id] ?? {}), density: density ?? undefined });
      if (JSON.stringify(value) !== JSON.stringify(serializePartProps(parts[id] ?? {}))) apply({ op: "set_entry", tab: tabId, collection: PARTS_COLLECTION, id, value });
    },
  });
  const r7Layer = useAnalysisPanels({ doc, tabId, regen, result, overlay, viewport, selection, setSelection, describe, apply, readOnly, offline: isLocal ? OFFLINE_MESSAGE : null, units, theme });
  // R7-I: Manufacturability (DFM): panel, commands, the toolbar's split button and the Parts list badges.
  const dfmUi = useDfmPanel({ doc, tabId, regen, result, overlay, viewport, selection, setSelection, describe, apply, readOnly, offline: isLocal ? OFFLINE_MESSAGE : null, units, theme });

  // UX-E: key values on the model while a dialog previews.
  const labelSources = {
    bodies: (draft && !draft.isNew ? pre?.result.bodies : result?.bodies) ?? [],
    frameOf: (id: string) => {
      const f = ps.features[id];
      return f ? frameOf(f) : null;
    },
    regionsOf: (id: string) => sketchRegions.get(id),
    sketchOf: (id: string) => {
      const f = ps.features[id];
      return f ? sketchOf(f, scope, projectionsNow?.[f.id]).sketch : null;
    },
    length: (text: string) => {
      const r = localExpr(text, scope);
      return r.error || r.value == null ? null : r.value;
    },
    units,
    helixCurve,
  };
  const labels = draft && !sketching ? previewLabels({ id: draft.id, kind: draft.kind, params: draft.params, status: draftStatus }, labelSources) : [];

  // What the status bar says about the selection (or what the pointer is over): UX-E quick measure.
  // In a feature dialog: what the pointer is over, as with no dialog (F14).
  const dialogHover = draft && !sketching ? dialogHoverRef(shownHover, rawHover) : null;
  // In a sketch with Measure on (or a measurement kept): its references, and what the pointer previews.
  const measuringInSketch = !!sketching && (sketchMeasure || sketchMeasureRefs.length > 0);
  const subjectRefs = measuringInSketch
    ? measureSubject(sketchMeasureRefs, sketchMeasure ? viewHover : null, sketchMeasure)
    : draft ? (dialogHover ? [dialogHover] : []) : selection.size ? [...selection] : viewHover ? [viewHover] : sketchHoverRef(shownHover) ? [shownHover!] : [];
  const reading = useMemo(
    () => (subjectRefs.length ? measureSelection(namedShown, subjectRefs, units) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [namedShown, subjectRefs.join("|"), units],
  );
  const subject = subjectRefs.length
    ? {
        label: subjectRefs.length === 1 ? subjectLabel(subjectRefs[0]) : `${subjectRefs.length} selected`,
        readouts: subjectRefs.length === 1 ? hoverReadouts(subjectRefs[0], reading?.readouts, namedShown, labelSources, units) : reading?.readouts ?? [],
        hover: !!draft || !selection.size,
      }
    : null;
  // Two picks of any kind: minimum, maximum and centre distance with their X, Y and Z parts (MeasurePanel).
  const pairRefs = sketching ? (sketchMeasureRefs.length === 2 ? sketchMeasureRefs : null) : !draft && selection.size === 2 ? [...selection] : null;
  const pairKey = pairRefs?.join("|") ?? "";
  const measureFrames = useMemo(() => ({ ...PRINCIPAL_PLANES, ...(shownPlanes ?? {}) }), [shownPlanes]);
  const pair = useMemo(
    () => (pairRefs ? measurePair(namedShown, measureFrames, pairRefs[0], pairRefs[1]) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [namedShown, measureFrames, pairKey],
  );
  const [measureKind, setMeasureKind] = useState<SpanKind>("min");
  const [measureClosed, setMeasureClosed] = useState<string | null>(null);
  const showPair = pair && measureClosed !== pairKey ? pair : null;
  const pairSpan = showPair ? spanOf(showPair, measureKind) : null;
  // The status bar leads with the minimum when the quick measure's "Distance" is something else: the gap
  // between two parallel faces' planes stays, named for what it is; any other stand-in gives way.
  if (subject && pair) {
    const least = { label: "Minimum", value: spanText(pair.min, units) };
    const rs = reading?.readouts ?? [];
    const gap = rs.find((r) => r.label === "Distance");
    // A readout of one of the two alone (a face's area beside a plane) is not about the pair.
    if (!rs.some((r) => r.label === "Distance" || r.label === "Angle")) subject.readouts = [least];
    else if (gap && gap.value !== least.value) {
      const parallel = pair.angle != null && pair.angle < 0.5;
      subject.readouts = [least, ...rs.flatMap((r) => (r !== gap ? [r] : parallel ? [{ label: "Normal distance", value: r.value }] : []))];
    }
  }
  // The selection's measurement also sits on the model, beside what was measured; with two picks, the distance drawn.
  const chip = pairSpan
    ? { anchor: [(pairSpan.a[0] + pairSpan.b[0]) / 2, (pairSpan.a[1] + pairSpan.b[1]) / 2, (pairSpan.a[2] + pairSpan.b[2]) / 2] as [number, number, number], text: spanText(pairSpan, units) }
    : (!sketching && selection.size > 0) || (measuringInSketch && subjectRefs.length > 0) ? (reading?.anchor ? reading : null) : null;
  // Short: what kind of thing each pick is ("Cylindrical face", "Edge of Block", "Top plane").
  const measureName = (ref: string) => (ref.startsWith("face:") ? faceKind(locate(ref, shownBodies)?.face) : describeRef(ref, names));
  function subjectLabel(ref: string) {
    if (ref.startsWith("face:")) return `${faceKind(locate(ref, shownBodies)?.face)} · ${describe(ref).replace(/^(Start face|End face|Face) of /, "")}`;
    return describe(ref);
  }

  // UX-C: the quiet "Next step" chip and the selection mini-toolbar come from the same rules as the menus.
  const nextSuggestion = !draft && !sketching && !readOnly ? suggest({ api, refs: [...selection], finished: finishedCtx }, 3).find((s) => {
    const c = cmdIndex.get(s.id);
    return c && c.enabled?.() !== false && (!c.reasonFor || !c.reasonFor(s.args));
  }) : undefined;
  const next = nextSuggestion
    ? { label: nextSuggestion.label ?? cmdIndex.get(nextSuggestion.id)?.label ?? "", run: () => cmdIndex.get(nextSuggestion.id)?.run(nextSuggestion.args) }
    : null;
  // The strip's one hint (IA.md 2.4): with nothing selected, what the state of the list suggests. It is the rules'
  // own answer moved up beside the tools, plus the one list state with a usual next step: a last sketch nothing uses.
  const idle = !draft && !sketching && !readOnly && selection.size === 0;
  const spare = idle && !next ? unusedLastSketch(features, consumedSketches(features)) : null;
  const extrudeCmd = cmdIndex.get("feature.extrude");
  const importCmd = cmdIndex.get("feature.import");
  const stripHint = !stripHints || !idle ? null
    // An empty Component's start card says the same in the feature list: the strip only marks the tool.
    : next && nextSuggestion ? { tool: toolOfCommand(nextSuggestion.id), label: next.label, reason: "Suggested from what the feature list holds now.", run: next.run, dismiss: () => setStripHints(false), quiet: !features.length && !startCardHidden }
    : spare && extrudeCmd && extrudeCmd.enabled?.() !== false ? { tool: "extrude" as const, label: "Next: Extrude", reason: `${spare.name} is not used yet. Extrude is the usual next step.`, run: () => extrudeCmd.run(), dismiss: () => setStripHints(false) }
    : null;
  const miniItems = !draft && !sketching && miniAt && selection.size
    ? suggest({ api, refs: [...selection] }, 4).map((s) => commandItem(cmdIndex, s.id, s.args, { label: s.label })).filter((i): i is NonNullable<typeof i> => !!i && !i.disabled)
    : [];

  const pickingInfo = draft && activeField ? { label: phrase(refPrompt(activeField.select)), icon: draftDef ? cmdIndex.get(`feature.${draftDef.kind}`)?.icon ?? ListTree : ListTree } : null;

  /** One part as a file: the view mesh as STL or 3MF here, exact STEP or a fine STL from the server. */
  const exportOneBody = async (bodyId: string, kind: BodyExportKind) => {
    if (!exportAllowed) return;
    const body = (shown?.bodies ?? bodies).find((b) => b.id === bodyId);
    if (!body) return;
    try {
      if (kind === "stl" || kind === "3mf") {
        if (!canMeshExport(body)) throw new Error("This part has no mesh to export yet.");
        downloadBodyMesh(body, kind, parts[bodyId]);
        return;
      }
      if (!onExactExport) throw new Error("High-quality export needs a Thrivima server.");
      await onExactExport({
        format: kind === "step" ? "step" : "stl",
        bodyId,
        quality: kind === "stl-fine" ? "fine" : "print",
        fileName: fileBase(body, parts[bodyId]),
      });
    } catch (e) {
      toast({ tone: "danger", title: "Export failed", description: friendlyError(e, { fallback: "The file could not be written." }) });
    }
  };

  const onCanvasMenu = (hit: ViewportHit | null, at: { x: number; y: number }, candidates?: ViewportHit[]) => {
    if (sketching || dragging.current) return;
    setHint(null);
    if (draft) {
      openContextMenuAt(at.x, at.y, dialogMenu());
      return;
    }
    const sk = !hit && overlay ? pickSketchAt(pickableSketches(), overlay.camera(), overlay.dom, at, "region") : null;
    const ref = hit?.ref ?? sk?.ref ?? null;
    // CAD convention: a right-click on an unselected object selects it first; on a selected one it keeps the selection.
    let refs: string[] = [];
    if (ref) {
      refs = selection.has(ref) ? [...selection] : [ref];
      if (!selection.has(ref)) setSelection(new Set([ref]));
    }
    setMiniAt(null);
    const other = selectOtherItems(candidates, ref);
    openContextMenuAt(at.x, at.y, [...other, ...(refs.length ? menuFor({ kind: "refs", refs }) : menuFor({ kind: "canvas" }))]);
  };

  /** Right-click while a dialog is open: its own actions. */
  const dialogMenu = (): MenuItem[] => {
    const field = draftDef?.params.find((p) => p.key === activeField?.key);
    const cur = field ? refsOf(draft?.params[field.key]) : [];
    return [
      { id: "dialog.done", label: "Done", icon: Check, shortcut: "Enter", ...(commitBlocked ? { disabled: true as const, disabledReason: commitBlocked } : {}), onSelect: () => void done() } as MenuItem,
      { id: "dialog.cancel", label: "Cancel", icon: X, shortcut: "Escape", onSelect: cancel },
      ...(field && cur.length ? [{ kind: "separator" } as MenuItem, { id: "dialog.clear", label: `Clear ${field.label}`, icon: Eraser, onSelect: () => setParam(field.key, { t: "refs", v: [] }) }] : []),
      { kind: "separator" },
      { id: "dialog.help", label: "How this tool works", icon: cmdIndex.get("help.tool")?.icon, shortcut: "F1", onSelect: () => draft && openHelp(`tool:${draft.kind}`) },
    ];
  };

  /** A rail button: open the dock (the flyout below 1280 px) and put focus in that list. */
  const revealList = (selector: string) => {
    leftDock.current?.expand();
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.ps-left ${selector} [tabindex='0']`)?.focus());
  };

  const toolbar = sketching ? (
    <div className="ps-sketch-bar ps-sketch-host" ref={setToolbarHost} {...(phone ? HIDES_CHAT : {})} />
  ) : (
    <StudioToolbar
      cmds={cmdIndex}
      local={isLocal}
      readOnly={readOnly}
      inspect={dfmUi.toolbar}
      full={stripFull}
      hint={stripHint}
      customTools={pinnedCustomRibbonTools}
      onOpenCustomTools={openCustomToolsPanel}
    />
  );

  const rebuildState = busy ? "busy" : isLocal ? "offline" : result?.offline ? "failed" : errorIds.length ? "errors" : "ok";
  const breakdown = result ? rebuildBreakdown(result.timings, result.client, drawn?.result === result ? drawn.at : undefined) : null;
  const rebuildTiming = breakdown ? describeBreakdown(breakdown) : null;
  // The verdict band (shell/verdictBand.ts): what this model amounts to, in the header, from the same facts the status bar and the Analysis panel hold.
  const strengthKey = `${doc.id}:${tabId}`;
  const strength = useStrength(strengthKey);
  const modelKey = modelKeyOf(result?.bodies ?? []);
  const volumeMm3 = bodies.reduce((v, b) => v + (b.mass?.volume ?? 0), 0);
  const previewVolumeMm3 = showingPreview && livePreview?.result ? livePreview.result.bodies.reduce((v, b) => v + (b.mass?.volume ?? 0), 0) : null;
  const volumeDeltaMm3 = previewVolumeMm3 != null ? previewVolumeMm3 - volumeMm3 : null;
  const dfmSt = useDfm();
  const dfmCounts = dfmSt.tab === tabId ? dfmSt.total : null;
  const firstError = errorIds[0];
  const volumeDeltaText = volumeDeltaMm3 != null && Math.abs(volumeDeltaMm3) >= 1
    ? `${volumeDeltaMm3 > 0 ? "+" : "−"}${formatVolume(Math.abs(volumeDeltaMm3), units)}`
    : null;
  const bandKey = [sketching ? "s" : "m", rebuildState, errorIds.length, features.length, rebuildTiming?.label ?? "", systemMassG ?? "", unweighed, bodies.length, volumeMm3, volumeDeltaMm3 ?? "", units, strength?.words ?? "", strength?.numbers ?? "", strength?.stale || (strength && strength.modelKey !== modelKey) ? 1 : 0, dfmSt.running ? 1 : 0, dfmCounts?.errors ?? "", dfmCounts?.warnings ?? "", dfmSt.stale ? 1 : 0, isLocal ? 1 : 0].join("|");
  useEffect(() => {
    const cells: VerdictCell[] = [];
    const time = rebuildTiming?.label ?? (result?.timings?.total_ms != null ? `${Math.round(result.timings.total_ms)} ms` : "");
    const count = plural(features.length, "feature", "features");
    cells.push(
      rebuildState === "busy" ? { id: "build", topic: "Build", words: "Rebuilding…", numbers: count, tone: "busy", rank: 2 }
      : rebuildState === "errors" ? {
          id: "build", topic: "Build", words: `${plural(errorIds.length, "feature fails", "features fail")}`, numbers: `of ${count}`, tone: "bad", act: true, rank: 1, hint: "Open the first failing feature",
          open: () => {
            const f = ps.features[firstError];
            if (!f) return;
            setSelection(new Set([`feature:${f.id}`]));
            editFeature(f);
          },
        }
      : rebuildState === "ok" ? { id: "build", topic: "Build", words: "Builds cleanly", numbers: [count, time].filter(Boolean).join(" · "), tone: "ok", rank: 2 }
      : { id: "build", topic: "Build", words: rebuildState === "offline" ? "Sketches only" : "Geometry unavailable", numbers: rebuildState === "offline" ? "no kernel here" : count, tone: "warn", rank: 2 },
    );
    if (bodies.length) {
      // One part needs no count: the volume is the number.
      const deltaStr = volumeDeltaMm3 != null && Math.abs(volumeDeltaMm3) >= 1
        ? ` (${volumeDeltaMm3 > 0 ? "+" : "−"}${formatVolume(Math.abs(volumeDeltaMm3), units)})`
        : "";
      const size = (bodies.length > 1 ? `${formatVolume(volumeMm3, units)} · ${bodies.length} parts` : formatVolume(volumeMm3, units)) + deltaStr;
      const openMass = () => void runCommand("panel.mass-properties");
      if (!massInvalid) {
        cells.push(
          validSystemMassG != null
            ? { id: "mass", topic: "Mass", words: `Weighs ${formatMass(validSystemMassG)}`, numbers: unweighed ? `${size} · ${unweighed} without a material` : size, tone: "ok", rank: 3, hint: "Open Mass properties", open: openMass }
            : { id: "mass", topic: "Mass", words: "No material yet", numbers: size, tone: "none", rank: 3, hint: "Open Mass properties", open: openMass },
        );
      }
      if (!isLocal) {
        const openDfm = () => void runCommand("panel.dfm");
        cells.push(
          dfmSt.running
            ? { id: "dfm", topic: "Manufacturability", words: "Checking DFM…", numbers: "Print & CNC rules", tone: "busy", rank: 2, hint: "Open Manufacturability", open: openDfm }
            : dfmCounts
              ? dfmCounts.errors > 0
                ? { id: "dfm", topic: "Manufacturability", words: plural(dfmCounts.errors, "DFM issue", "DFM issues"), numbers: countsText(dfmCounts) || `${dfmCounts.errors} errors`, tone: "bad", rank: 2, hint: "Open Manufacturability", open: openDfm }
                : dfmCounts.warnings > 0
                  ? { id: "dfm", topic: "Manufacturability", words: plural(dfmCounts.warnings, "DFM warning", "DFM warnings"), numbers: countsText(dfmCounts) || `${dfmCounts.warnings} warnings`, tone: "warn", rank: 2, hint: "Open Manufacturability", open: openDfm }
                  : { id: "dfm", topic: "Manufacturability", words: dfmSt.stale ? "DFM out of date" : "Ready to make", numbers: "0 DFM issues", tone: dfmSt.stale ? "warn" : "ok", rank: 2, hint: "Open Manufacturability", open: openDfm }
              : { id: "dfm", topic: "Manufacturability", words: "Makeability", numbers: "Run DFM check", tone: "none", rank: 3, hint: "Open Manufacturability", open: openDfm },
        );
        const changed = !!strength && (strength.stale || strength.modelKey !== modelKey);
        const open = () => void runCommand("panel.analysis");
        cells.push(
          !strength ? { id: "strength", topic: "Strength", words: "Strength not checked", numbers: "Analysis · Stress (FEA)", tone: "none", act: rebuildState === "ok", rank: 1, hint: "Open the Analysis panel", open }
          : changed ? { id: "strength", topic: "Strength", words: "Strength out of date", numbers: `was ${strength.numbers}`, tone: "warn", act: rebuildState === "ok", rank: 1, hint: "The part or the set-up changed since the check. Open the Analysis panel", open }
          : { id: "strength", topic: "Strength", words: strength.words, numbers: strength.numbers, tone: strength.tone, rank: 1, hint: "Open the Analysis panel", open },
        );
      }
    }
    publishVerdictBand({ mode: sketching ? "Sketch" : "Model", cells });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bandKey]);
  useEffect(() => () => publishVerdictBand(null), []);
  // The element list's mark for this tab (shell/elementState.ts): what only a rebuild knows. Kept after the tab closes.
  useEffect(() => {
    if (result && !isLocal) reportElement(`${doc.id}:${tabId}`, { errors: errorIds.length, busy });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, tabId, !!result, isLocal, errorIds.length, busy]);
  const simFeedback = useMemo(() => collectSimFeedbackForDoc(doc).forComponent(tabId), [doc, tabId]);
  const transferSimLoadToFea = useCallback(
    (fb: SimComponentFeedback, link: SimLinkFeedback) => {
      if (readOnly || isLocal) return;
      const body = result?.bodies.find((b) => b.id === link.part_id) ?? result?.bodies[0] ?? null;
      const built = buildSimFeaLoadOp({
        simTabId: fb.simTabId,
        runId: fb.runId,
        link,
        body,
      });
      if (apply(built.op)) {
        toast({
          tone: "success",
          title: `Transferred ${built.forceN} N load to FEA`,
          description: `From ${fb.simTabName} (${link.part_name}). Opening Stress (FEA).`,
        });
        setAnalysisState({ mode: "stress", on: true });
        dock.open("analysis");
      }
    },
    [readOnly, isLocal, result?.bodies, apply, dock],
  );
  const status = sketching ? (
    <div className="ps-sketch-statusbar ps-sketch-status-host" ref={setStatusHost} {...(phone ? HIDES_CHAT : {})} />
  ) : (
    <StudioStatus
      state={rebuildState}
      stateText={isLocal ? "Sketches only: no kernel" : result?.offline ? "Geometry unavailable" : undefined}
      stateDetail={isLocal ? OFFLINE_MESSAGE : result?.message}
      ms={result?.timings?.total_ms ?? null}
      timing={rebuildTiming}
      previewing={previewing}
      errors={errorIds.length}
      onShowErrors={() => {
        const f = ps.features[errorIds[0]];
        if (!f) return;
        setSelection(new Set([`feature:${f.id}`]));
        editFeature(f);
      }}
      subject={subject}
      // One hint at a time: the strip has it when nothing is selected; this chip is about the selection.
      next={stripHint ? null : next}
      mass={validSystemMassG != null ? { text: formatMass(validSystemMassG), unweighed } : null}
      simFeedback={simFeedback}
      onOpenTab={onOpenTab}
      onTransferSimLoadToFea={transferSimLoadToFea}
      feaTransferReason={readOnly ? "View only" : isLocal ? NEEDS_SERVER : null}
      units={units}
      menu={(item) => menuFor({ kind: "status", item })}
      chip={phone}
    />
  );

  const viewMenu = (
    <Menu
      align="end"
      label="Features list view"
      items={(): MenuItem[] => [
        { kind: "checkbox", label: "Show feature types", checked: treeLabels, onCheckedChange: setTreeLabels },
        { kind: "checkbox", label: "Label every toolbar tool", checked: toolbarLabels, onCheckedChange: setToolbarLabels },
        { kind: "checkbox", label: "Show every tool on the bar", checked: stripFull, onCheckedChange: setStripFull },
        { kind: "checkbox", label: "Suggest the next step", checked: stripHints, onCheckedChange: setStripHints },
        { kind: "separator" },
        { label: "What do the colours mean?", onSelect: legend.show },
      ]}
      trigger={<IconButton size={24} icon={EyeIcon} label="View: feature types, toolbar labels, colour key" />}
    />
  );

  const folderItems = () =>
    [
      commandItem(cmdIndex, "folder.new", { feature: [...selection].filter((r) => r.startsWith("feature:")).map((r) => r.slice(8)) }, { label: [...selection].some((r) => r.startsWith("feature:")) ? "New folder from selection" : "New folder" }),
      commandItem(cmdIndex, "folder.groupByType"),
      Object.keys(folders).length > 0 && ({ kind: "separator" } as const),
      Object.keys(folders).length > 0 && commandItem(cmdIndex, "folder.ungroup", { folder: ["*"] }, { label: "Ungroup all" }),
    ].filter((i): i is NonNullable<typeof i> & MenuItem => !!i);
  const replayOff = !replay.playing && (draft ? `Finish or cancel ${draft.name} first.` : sketching ? "Finish or cancel the sketch first." : null);
  // A phone's sheet is called Steps: its one action has its word, and the rest are rows of one menu, in words too. What
  // the desktop's list keeps about its toolbar has no place there.
  const stepsActions = phone && (
    <>
      {features.length > 1 && (
        <Button variant="ghost" icon={replay.playing ? Pause : Play} className="ps-replay-toggle" aria-pressed={replay.active ? true : undefined} {...why(replayOff)} onClick={replay.playing ? replay.pause : replay.play}>
          {replay.playing ? "Pause" : "Replay"}
        </Button>
      )}
      <Menu
        align="end"
        label="Steps"
        items={(): MenuItem[] => [
          { kind: "radio", group: "steps-view", value: "order", label: "In the order they were made", checked: treeView === "order", onSelect: () => setTreeView("order") },
          { kind: "radio", group: "steps-view", value: "progress", label: "Grouped by what they do", checked: treeView === "progress", onSelect: () => setTreeView("progress") },
          ...(readOnly || treeView !== "order" ? [] : [{ kind: "separator" } as const, ...folderItems()]),
          { kind: "separator" },
          { kind: "checkbox", label: "Show feature types", checked: treeLabels, onCheckedChange: setTreeLabels },
          { label: "What do the colours mean?", onSelect: legend.show },
        ]}
        trigger={<IconButton icon={MoreHorizontal} label="How the steps are listed" />}
      />
    </>
  );

  // An empty Component's start card: in the feature list where the list is docked, over the stage where it is not.
  const showStart = !features.length && !sketching && !draft && !planePick && !startCardHidden;
  const left = (
    <ResizableDock ref={leftDock} side="left" label="Features and parts" persistKey="partstudio.left" collapsible defaultWidth={264} minWidth={200}
      phoneLabel="Steps"
      phoneActions={stepsActions}
      // A phone keeps the pill to the one button that opens the sheet (Features and Parts are both in it).
      rail={phone ? undefined : (
        <>
          <IconButton size={32} icon={ListTree} label="Features" tooltipSide="right" onClick={() => revealList(".ps-tree")} />
          <IconButton size={32} icon={Part} label={`Parts (${bodies.length})`} tooltipSide="right" onClick={() => revealList(".ps-parts-list")} />
        </>
      )}
    >
      <div ref={leftRef} className={`ps-left${splitting ? " is-splitting" : ""}`} style={{ "--ps-bodies-h": `${bodiesH}px` } as CSSProperties}>
        <Panel
          // On a phone the sheet's own title row is this one (ResizableDock).
          title={phone ? undefined : phrase("Features")}
          count={features.length}
          grow
          className="ps-features"
          bodyClassName="ps-features-body"
          actions={
            <>
            {features.length > 1 && (
              <IconButton
                size={24}
                icon={replay.playing ? Pause : Play}
                label={replay.playing ? "Pause replay" : replay.active ? "Resume replay" : "Replay how this was built"}
                description={replay.playing ? undefined : "Steps through every feature in order, from an empty model"}
                pressed={replay.active ? true : undefined}
                className="ps-replay-toggle"
                {...why(replayOff)}
                onClick={replay.playing ? replay.pause : replay.play}
              />
            )}
            {viewMenu}
            {!readOnly && (
              <Menu
                align="end"
                label="Folders"
                items={folderItems}
                trigger={<IconButton size={24} icon={FolderPlus} label="Folders: new folder, group by type" />}
              />
            )}
            </>
          }
        >
          {configNames.length > 0 && (
            <div className="ps-config">
              <Select
                size={24}
                aria-label={phrase("Active configuration")}
                value={activeConfig ?? ""}
                onValueChange={(v) => setActiveConfig(v || null)}
                options={[{ value: "", label: "Configuration: Default" }, ...configNames.map((c) => ({ value: c, label: `Configuration: ${c}` }))]}
              />
            </div>
          )}
          {features.length > 0 && !phone && (
            <div className="ps-tree-view">
              <Segmented
                size={24}
                fullWidth
                aria-label={phrase("Feature list view")}
                value={treeView}
                onValueChange={(v) => setTreeView(v === "order" ? "order" : "progress")}
                options={[{ value: "progress", label: "Progress" }, { value: "order", label: "Build order" }]}
              />
            </div>
          )}
          {legend.open && <FeatureLegend onDismiss={legend.dismiss} />}
          {replay.active && (
            <div className="ps-replay" role="status" aria-live="polite">
              <div className="ps-replay-row">
                <span className="ps-replay-step">{rbIndex < 0 ? "Start" : `Step ${rbIndex + 1} of ${features.length}`}</span>
                <span className="ps-replay-what">
                  {replayFeature ? (
                    <>
                      <span className="ps-replay-name">{replayFeature.name}</span>
                      <span className="ps-replay-kind">{featureTypeWord(replayFeature, featureDef(replayFeature.kind))}</span>
                    </>
                  ) : (
                    <span className="ps-replay-kind">{phrase("An empty Component")}</span>
                  )}
                </span>
                {!replay.playing && <span className="ps-replay-paused">{phrase("Paused")}</span>}
                <IconButton size={24} icon={X} label="End replay" description="Shows the whole model again" onClick={replay.stop} />
              </div>
              <ProgressBar value={rbIndex + 1} max={features.length} label="Replay progress" />
            </div>
          )}
          <FeatureTree
            features={features}
            featureColor={(id) => featureColors[id]}
            status={result?.features ?? {}}
            configuration={activeConfig}
            rollbackIndex={rbIndex}
            onRollback={setBarIndex}
            rollbackLocked={draft ? `Finish or cancel ${draft.name} first.` : sketching ? "Finish or cancel the sketch first." : undefined}
            editingId={draft?.id ?? sketching?.id ?? null}
            selected={draft ? new Set(fieldRefs) : selection}
            readOnly={readOnly}
            sketchShown={(f) => (f.kind === "sketch" ? sketchShown(f) : f.kind === "plane" ? !hiddenPlanes.has(`feature:${f.id}`) : MEDIA_KIND_SET.has(f.kind) ? sketchShownOverride.get(f.id) ?? true : undefined)}
            onToggleSketch={(f) => {
              if (f.kind === "plane") togglePlane(`feature:${f.id}`);
              else {
                const cur = MEDIA_KIND_SET.has(f.kind) ? (sketchShownOverride.get(f.id) ?? true) : sketchShown(f);
                setSketchShownOverride((m) => new Map(m).set(f.id, !cur));
              }
            }}
            sketchState={(f) => sketchInfo.state.get(f.id) ?? deferredSketchState.get(f.id) ?? null}
            planesShown={planesShown}
            onTogglePlanes={() => setOriginPlanesShown(!planesShown)}
            planeShown={(pl) => !hiddenPlanes.has(pl)}
            onTogglePlane={togglePlane}
            onSelect={(ref, mods) => {
              if (draft) {
                // A plane field takes plane features from the list, not any feature.
                const planeFeature = ref.startsWith("feature:") && activeField?.select === "plane" ? ps.features[ref.slice(8)]?.kind === "plane" : true;
                // Hole's Locations take a whole sketch from the list: every point in it (F11).
                const wholeSketch = ref.startsWith("feature:") && activeField?.select === "sketch_points" && draft.kind === "hole" && ps.features[ref.slice(8)]?.kind === "sketch";
                if (activeField && ((planeFeature && acceptsRef(activeField.select, ref)) || wholeSketch)) toggleRef(ref);
                return;
              }
              setMiniAt(null);
              setSelection((s) => {
                if (mods.toggle) {
                  const n = new Set(s);
                  if (n.has(ref)) n.delete(ref);
                  else n.add(ref);
                  return n;
                }
                if (mods.extend) return new Set([...s, ref]);
                return new Set([ref]);
              });
            }}
            onSelectRange={(refs) => !draft && setSelection(new Set(refs))}
            onHover={(ref) => !sketching && setHover(ref)}
            onPlaneDoubleClick={(pl) => {
              setSelection(new Set([pl]));
              void createSketchOnPlane(pl);
            }}
            onEdit={(f) => editFeature(f)}
            onRename={(f, name) => api.renameFeature(f.id, name)}
            onDelete={deleteFeatures}
            onMove={moveFeature}
            onReorder={reorderFeature}
            menuFor={(refs) => menuFor({ kind: "refs", refs })}
            menuForBar={() => menuFor({ kind: "rollback" })}
            renaming={renaming && "feature" in renaming ? renaming.feature : null}
            onRenamingChange={(id) => setRenaming(id ? { feature: id } : null)}
            folders={folders}
            folderOf={folderOf}
            onFile={(ids, folder) => !readOnly && fileFeatures(ids, folder)}
            onShowFeatures={(fs, shown) => {
              for (const f of fs.filter((x) => x.kind === "plane")) if (hiddenPlanes.has(`feature:${f.id}`) === shown) togglePlane(`feature:${f.id}`);
              const rest = fs.filter((x) => x.kind !== "plane");
              if (rest.length) setSketchShownOverride((m) => { const n = new Map(m); for (const f of rest) n.set(f.id, shown); return n; });
            }}
            menuForFolder={(id) => menuFor({ kind: "folder", id })}
            renamingFolder={renaming && "folder" in renaming ? renaming.folder : null}
            onRenamingFolderChange={(id) => setRenaming(id ? { folder: id } : null)}
            onRenameFolder={(id, name) => api.renameFolder(id, name)}
            persistKey={`graphicad.featureFolders.closed.${tabId}`}
            view={treeView}
            bodyIds={bodyIds}
            partOf={(id) => (bodyIds.has(id) ? bodies.find((b) => b.id === id)?.name : undefined)}
            busy={busy}
            reveal={reveal}
            variablesOf={variablesOfFeature}
            quietEmpty={showStart && listDocked}
          />
          {/* The first step, in the list it will become the first row of: the stage stays clear, planes and all (IA.md 5.3). */}
          {showStart && listDocked && (
            <StartCard docked local={isLocal} readOnly={readOnly} onSketch={(pl) => void createSketchOnPlane(`plane:${pl}`)} onDismiss={dismissStartCard} />
          )}
        </Panel>
        {partsOpen && (
          <div
            className="ps-tree-split"
            role="separator"
            aria-orientation="horizontal"
            aria-label={phrase("Resize Parts")}
            aria-controls="ps-parts"
            aria-valuenow={bodiesH}
            aria-valuemin={BODIES_HEIGHT.min}
            aria-valuemax={Math.max(BODIES_HEIGHT.min, leftHeight() - BODIES_HEIGHT.minFeatures)}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.altKey || e.ctrlKey || e.metaKey) return;
              const nextH = keyBodiesHeight(e.key, e.shiftKey, bodiesH, leftHeight());
              if (nextH == null) return;
              e.preventDefault();
              setBodiesH(nextH);
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              splitDrag.current = { pointer: e.pointerId, y: e.clientY, start: bodiesH, height: bodiesH };
              setSplitting(true);
            }}
            onPointerMove={(e) => {
              const d = splitDrag.current;
              if (!d || d.pointer !== e.pointerId) return;
              // The splitter sits above Parts: dragging it up makes Parts taller.
              d.height = setLiveBodiesH(d.start - (e.clientY - d.y));
            }}
            onPointerUp={(e) => {
              const d = splitDrag.current;
              if (!d || d.pointer !== e.pointerId) return;
              splitDrag.current = null;
              setSplitting(false);
              if (d.height !== bodiesH) setBodiesH(d.height);
            }}
            onPointerCancel={() => {
              splitDrag.current = null;
              setSplitting(false);
              setLiveBodiesH(bodiesH);
            }}
            onDoubleClick={() => setBodiesH(BODIES_HEIGHT.default)}
          />
        )}
        <Panel
          id="ps-parts"
          title={phrase("Parts")}
          count={bodies.length}
          className={`ps-parts${partsOpen ? " has-split" : ""}`}
          collapsible
          open={partsOpen}
          onOpenChange={setPartsOpen}
          actions={validSystemMassG != null ? <span className="ps-parts-mass num" title={unweighed ? `Mass of the parts with a material; ${unweighed} without` : "Mass of every part"}>{formatMass(validSystemMassG)}</span> : undefined}
        >
          <PartsList
            parts={partRows}
            hidden={hiddenBodies}
            selected={selection}
            contains={pickedParts}
            readOnly={readOnly}
            units={units}
            renaming={renaming && "part" in renaming ? renaming.part : null}
            onRenamingChange={(id) => setRenaming(id ? { part: id } : null)}
            onRename={renamePart}
            validateName={(id, name) => partNameTaken(name, id, bodies, parts)}
            onSelect={(ref, mods) => {
              if (draft) {
                if (activeField && acceptsRef(activeField.select, ref)) toggleRef(ref);
                return;
              }
              setMiniAt(null);
              setSelection((s) => {
                if (mods.toggle) {
                  const n = new Set(s);
                  if (n.has(ref)) n.delete(ref);
                  else n.add(ref);
                  return n;
                }
                return mods.extend ? new Set([...s, ref]) : new Set([ref]);
              });
            }}
            onHover={(ref) => !sketching && setHover(ref)}
            onToggleHidden={(id) => api.setBodiesHidden([id], !hiddenBodies.has(id))}
            menuFor={(refs) => menuFor({ kind: "refs", refs })}
            status={dfmUi.partStatus}
            empty={phrase(isLocal ? "Parts appear here once a Thrivima server builds them." : features.length ? "No parts yet: extrude a sketch to make one." : "No parts yet.")}
          />
        </Panel>
      </div>
    </ResizableDock>
  );

  /** The Select other label: the cycle's step after a click, else (resting) what a click would take. */
  function pickLabelContent(): PickLabelContent | null {
    if (sketching || dragging.current) return null;
    const repeat = !draft;
    const how = repeat ? "Click again or Alt-click for the next" : "Alt-click for the next";
    if (pickCycle && pickCycle.hits.length > 1) {
      const n = pickCycle.hits.length;
      const next = pickCycle.hits[(pickCycle.index + 1) % n];
      // The next one by its short name: the full one shows when the click gets there.
      return { title: pickName(pickCycle.hits[pickCycle.index].ref), detail: `${cyclePosition(pickCycle.index, n)} · next: ${pickLabel(next.ref, names)}`, now: true };
    }
    if (!hoverCands?.pick || hoverCands.refs.length < 2) return null;
    if (draft && !activeField) return null;
    return { title: pickName(hoverCands.pick), detail: `1 of ${hoverCands.refs.length} here · ${how}` };
  }

  const simpleState = !features.length ? "none" : (shown?.bodies.length ?? 0) > 0 ? "ready" : busy || !result ? "opening" : result.offline ? "failed" : "ready";
  // Not drawn for want of the internet: drawn as soon as that is back, without a tap (docs/design/mobile-chat.md §7).
  // An older drawing may still stand there, as after an undo without internet.
  const undrawn = simple && !busy && !!result?.offline;
  useEffect(() => {
    if (!undrawn) return;
    const again = () => setServerTick((t) => t + 1);
    addEventListener("online", again);
    return () => removeEventListener("online", again);
  }, [undrawn]);
  const simpleDesign = useSimpleDesign({
    on: simple && !sketching && !draft && !planePick,
    tabId,
    name: doc.name,
    viewport,
    canvas: canvasBox,
    state: simpleState,
    parts: drawnParts,
    partName: (b) => displayPartName(b.name, parts[b.id]),
    drawn: shown,
    canSave: exportAllowed && drawnParts.some(canMeshExport),
    session,
    again: () => setServerTick((t) => t + 1),
    chatOpen: phone && dock.active === "assistant",
  });
  simpleRef.current = simpleDesign;

  const canvas = (
    <>
      {/* data-view-keys: arrow keys on a dialog over the view orbit it (viewInput.ts steersView). */}
      <div className="ps-canvas" ref={canvasBox} data-view-keys="">
        {!replay.active && <VoiceLauncher />}
        <LaterViewport
          later={simple}
          ref={viewport}
          // Nothing made yet: the middle of the screen says what is happening, and the work in progress would stand behind the words.
          bodies={simple && !features.length ? NO_BODIES : shownBodies}
          hidden={viewportHidden}
          onOriginPlanes={setOriginPlanesShown}
          selected={sketching && sketchMeasureRefs.length ? sketchMeasureSelected : draft ? NO_REFS : viewSelected}
          hover={viewHover}
          highlights={section.highlights.length ? [...(highlights ?? []), ...section.highlights] : highlights}
          section={section.view}
          onSectionClear={section.clear}
          sectionPicking={section.picking}
          onSectionPickFace={section.setPicking}
          onSectionFlip={section.flipSide}
          onSectionSlide={section.slide}
          pickPrefer={draft && !sketching && activeField?.select === "sketch_regions" ? "sketch-region" : undefined}
          pickFilter={sketching && sketchMeasure ? SKETCH_MEASURE_PICK : projectMode || trimPicking ? PROJECT_PICK : draft?.kind === "sketch3d" && placing3d && !sketching ? PROJECT_PICK : sketching || (draft && !activeField) ? "none" : draft ? withContextKinds(pickFilterFor(activeField?.select ?? null), !!sctx.id) : planePick ? PLANE_PICK_FILTER : section.picking ? SECTION_PICK : FILTER_KINDS[layFlatPick || simple ? "face" : filter]}
          pickingEnabled={!sketching || projectMode || sketchMeasure}
          onPick={onPick}
          onHover={onHover}
          onHoverCandidates={onHoverCandidates}
          onContextMenu={simple ? undefined : onCanvasMenu}
          onPlaneDoubleClick={(ref) => void createSketchOnPlane(ref)}
          onDoubleClick={simple ? undefined : onCanvasDoubleClick}
          // Select other: Alt-click everywhere; a repeated click too, except in a dialog, where it takes a pick back.
          selectOther={sketching ? undefined : draft ? (activeField ? "alt" : undefined) : "alt+repeat"}
          onPickCycle={(c) => setPickCycle(c && { hits: c.hits, index: c.index })}
          // Alt-click outside dialogs reaches any sketch entity under a solid, regions included.
          pickThroughKinds={draft ? undefined : SKETCH_PICK_KINDS}
          sketchVisibility={sketchVis}
          onSketchVisibility={setSketchVis}
          originPlanes={sketching ? "never" : planePick && !draft ? "always" : simple ? "never" : "auto"}
          featurePlanes={featurePlanes}
          pickingPlane={!sketching && (draft ? activeField?.select === "plane" : planePick)}
          navPreset={navPreset}
          theme={theme}
          insets={insets}
          onReady={setOverlay}
          onCamera={onCamera}
          followCamera={followCamera}
          placements={placements}
          pickModel={pickModel}
          onBodiesDrawn={onBodiesDrawn}
          showViewControls
          plain={simple && !sketching && !draft}
          blank={simple && !sketching && !draft && simpleState !== "ready"}
          onFit={simple ? simpleDesign.onFit : undefined}
        />
        {overlay && !isLocal && (
          <MediaLayerSlot
            overlay={overlay}
            docId={doc.id}
            items={mediaItemsOf(features, draft, (livePreview?.result ?? result)?.features, (f) => !f.suppressed && !isRolledBack(f.id) && (sketchShownOverride.get(f.id) ?? true))}
            bodies={shownBodies}
            editing={draft && MEDIA_KIND_SET.has(draft.kind) ? draft.id : null}
            readOnly={readOnly}
            onParams={setParams}
          />
        )}
        {!simple && <PickLabel dom={overlay?.dom ?? null} content={pickLabelContent()} />}
        <ValueLabels overlay={overlay} labels={labels} onDrag={readOnly ? undefined : dragParam} />
        {!simple && chip?.anchor && overlay && <MeasureChip overlay={overlay} anchor={chip.anchor} text={chip.text} />}
        {!simple && showPair && pairRefs && (
          <MeasurePanel
            measure={showPair}
            names={[measureName(pairRefs[0]), measureName(pairRefs[1])]}
            units={units}
            overlay={overlay}
            theme={theme as "dark" | "light"}
            active={measureKind}
            onActive={setMeasureKind}
            onClose={sketching ? clearSketchMeasure : () => setMeasureClosed(pairKey)}
          />
        )}
        {planePick && !sketching && !draft && <PlanePickPrompt onPlane={(ref) => void createSketchOnPlane(ref)} onCancel={() => setPlanePick(false)} />}
        {planePick && !sketching && !draft && phone && <span hidden {...HIDES_CHAT} />}
        {/* An Assistant's preview is a start already: the row would sit over what it is building. */}
        {phone && !simple && !features.length && !aiPreview && !sketching && !draft && !planePick && !readOnly && (
          <PhoneStart
            onSketch={(pl) => void createSketchOnPlane(`plane:${pl}`)}
            onImport={() => void runCommand("feature.import")}
            importReason={importCmd ? (importCmd.enabled?.() === false ? importCmd.disabledReason?.() ?? "Import is not available here" : null) : "Import is not available here"}
          />
        )}
        {showStart && !listDocked && !phone && (
          <StartCard
            local={isLocal}
            readOnly={readOnly}
            onSketch={(pl) => void createSketchOnPlane(`plane:${pl}`)}
            onDismiss={dismissStartCard}
          />
        )}
        {draft && draftDef && useHud && (
          <InlineFeatureHud
            def={draftDef}
            draft={draft}
            variables={scope}
            status={draftStatus}
            updating={previewing || (!!previewKey && livePreview?.key !== previewKey)}
            readOnly={readOnly}
            commitBlocked={commitBlocked}
            volumeDeltaText={volumeDeltaText}
            hasFilterBelow={!!activeField}
            onChange={setParam}
            onDone={() => void done()}
            onCancel={cancel}
            onExpand={() => setCompactHud(false)}
          />
        )}
        {draft && draftDef && !useHud && (
          <FeatureDialog
            key={draft.id}
            def={draftDef}
            draft={draft}
            tabId={tabId}
            variables={scope}
            status={draftStatus}
            updating={previewing || (!!previewKey && livePreview?.key !== previewKey)}
            previewError={previewError}
            activeField={activeField?.key ?? null}
            errors={fieldErrors}
            describe={describe}
            candidates={fieldCandidates}
            selectAll={fieldSelectAll}
            listInfo={fieldListInfo}
            onListToggle={() => {
              autoProfile.current = null;
            }}
            readOnly={readOnly}
            commitBlocked={commitBlocked}
            notes={dialogNotes}
            issueActions={draftStatus ? sideFixes(draftStatus, draft.params, (key, v) => setParam(key, v)) : undefined}
            onActivateField={(key, select) => setActiveField(key && select ? { key, select } : null)}
            onChange={setParam}
            onChangeParams={setParams}
            onRename={(name) => changeDraft({ ...draft, name }, null)}
            onChipHover={setChipHover}
            onDone={() => void done()}
            onCancel={cancel}
            onHelp={() => openHelp(`tool:${draft.kind}`)}
            onCompact={supportsInlineHud(draft.kind, draft.params) ? () => setCompactHud(true) : undefined}
            r6={{ doc, local: isLocal, placing: placing3d, onPlacing: setPlacing3d, resolved: (livePreview?.result ?? result)?.points3?.[draft.id] }}
            r7a={{ picking: trimPick, onPicking: (on) => { setTrimPick(on); if (on) setActiveField(null); }, bodies: refBodies }}
          />
        )}
        {recOpen && !draft && !sketching && (
          <Suspense fallback={null}>
            <RecognizedPanel bodies={bodyViews(api)} editReason={readOnly ? "View only" : isLocal ? NEEDS_SERVER : null} onSelect={(refs) => setSelection(new Set(refs))} onAdd={addFeatures} onClose={() => setRecOpen(false)} />
          </Suspense>
        )}
        {flatPart && !draft && !sketching && sheetBodies(bodies).length > 0 && (
          <Suspense fallback={null}>
            <FlatPatternPanel
              parts={sheetBodies(bodies)}
              part={flatPart}
              onPart={setFlatPart}
              studio={tab?.name ?? "Component"}
              onClose={() => setFlatPart(null)}
              onExport={onExactExport ? (format, bodyId) => {
                const sb = (shown?.bodies ?? bodies).find((b) => b.id === bodyId);
                const fileName = sb ? `${fileBase(sb, parts[bodyId])} flat pattern` : undefined;
                void onExactExport({ format, bodyId, fileName }).catch((e) => toast({ tone: "danger", title: "Export failed", description: friendlyError(e, { fallback: "The flat pattern could not be written." }) }));
              } : null}
              exportReason={onExactExport ? (exactExportReason ?? null) : NEEDS_SERVER}
              onSelectRef={(ref) => setSelection(new Set([ref]))}
              onEditRules={readOnly ? null : (id) => api.editFeature(id)}
              rulesReason={readOnly ? "This document is view only." : null}
            />
          </Suspense>
        )}
        {profilesOpen && !draft && !sketching && (
          <Suspense fallback={null}>
            <ProfilesPanel ps={ps} tabId={tabId} doc={doc} readOnly={readOnly} selection={[...selection]} describe={(r) => describe(r)} apply={apply} onUse={(params) => { setProfilesOpen(false); createFeature("frame", { params }); }} onClose={() => setProfilesOpen(false)} />
          </Suspense>
        )}
        {r7Layer}
        {cutOpen && !draft && !sketching && result?.members && (
          <CutListPanel studio={tab?.name ?? "Component"} configuration={activeConfig} list={studioCutList(result, ps, tab?.name ?? "Component", (id) => names.body?.(id))} onClose={() => setCutOpen(false)} />
        )}
        {!sketching && (
          <ContextChip
            ctx={sctx}
            readOnly={readOnly}
            localReason={isLocal ? NEEDS_SERVER : null}
            onUpdate={() => {
              const u = sctx.update();
              if (u && apply(u.op, "Update context")) {
                toast({ title: "Context updated", description: u.lost ? `${u.lost} reference${u.lost === 1 ? " is" : "s are"} gone from the other parts: pick ${u.lost === 1 ? "it" : "them"} again.` : `${u.moved} reference${u.moved === 1 ? "" : "s"} moved with the other parts.`, tone: u.lost ? "warning" : "neutral" });
              }
            }}
            onDelete={(id) => {
              if (apply(setContextOp(tabId, id, null), "Delete context")) sctx.show(null);
            }}
          />
        )}
        {replay.active && replayExplanation && !sketching && !draft && (
          <>
            <span hidden {...HIDES_CHAT} />
            <ReplayOverlay
            index={rbIndex}
            total={features.length}
            playing={replay.playing}
            speaking={replaySpeaking}
            engine={replayEngine}
            voiceLabel={replayVoiceLabel}
            voiceHint={replayVoiceHint}
            voiceOn={replayVoiceOn}
            cameraOn={replayCameraOn}
            userMovedCamera={replayUserMovedCam}
            speed={replay.speed}
            explanation={replayExplanation}
            onPlayPause={replay.playing ? replay.pause : replay.play}
            onPrev={replay.stepPrev}
            onNext={replay.stepNext}
            onToggleVoice={() => {
              const next = !replayVoiceOn;
              setReplayVoiceOn(next);
              saveReplayVoicePref(next);
              if (!next) {
                replaySpeakerRef.current?.stop();
                setReplaySpeaking(false);
              }
            }}
            onToggleCamera={() => {
              const next = !replayCameraOn;
              setReplayCameraOn(next);
              saveReplayCameraPref(next);
              if (next) applyReplayCamera(rbIndex, result, true);
            }}
            onCycleSpeed={replay.cycleSpeed}
            onRecenter={() => applyReplayCamera(rbIndex, result, true)}
            onStop={() => {
              replay.stop();
              if (replayCameraOn) requestAnimationFrame(() => viewport.current?.fit());
            }}
          />
          </>
        )}
        {!sketching && !draft && !phone && !replay.active && (
          <ActionDock
            cmds={cmdIndex}
            selection={selection}
            hasFilterBelow={features.length > 0}
            suggestedCommandId={stripHint?.tool ? `feature.${stripHint.tool}` : null}
            isSketchFeature={isSketchId}
          />
        )}
        {/* A phone keeps it only as the picking prompt, above the bottom-docked dialog; the filter is in the long-press menu. */}
        {!sketching && !replay.active && (draft ? !!activeField : !phone && features.length > 0) && <FilterIsland filter={filter} onChange={setFilter} picking={pickingInfo} bottom={phone || dialogDocked ? insets?.bottom : undefined} />}
        {simpleDesign.overlay}
        {!simple && miniAt && miniItems.length > 0 && (
          <MiniToolbar
            at={miniAt}
            items={miniItems}
            onMore={(at) => openContextMenuAt(at.x, at.y, menuFor({ kind: "refs", refs: [...selection] }))}
            onDismiss={() => setMiniAt(null)}
            // Into the composer as @mentions, not sent: the person says what should change (ai/ask.ts).
            onAsk={phone ? () => {
              setMiniAt(null);
              api.ask?.([...selection]);
            } : undefined}
          />
        )}
        {hint && <PickHint hint={hint} onClose={() => setHint(null)} />}
        {partEdit && !draft && !sketching && (
          <PartProperties
            name={partEdit.name}
            draft={partEdit.draft}
            partMassG={massInvalid ? undefined : massGrams(bodies.find((b) => b.id === partEdit.id)?.mass?.volume, densityOf(partEdit.draft))}
            systemMassG={validSystemMassG}
            unweighed={unweighed}
            readOnly={readOnly}
            validateName={(n) => (n.trim() ? partNameTaken(n, partEdit.id, bodies, parts) : null)}
            onChange={(nextProps) => setPartEdit((cur) => (cur ? { ...cur, draft: nextProps } : cur))}
            onDone={() => {
              if (!readOnly) {
                const nextName = (partEdit.draft.name ?? partEdit.name).trim();
                const clash = nextName ? partNameTaken(nextName, partEdit.id, bodies, parts) : null;
                if (clash) {
                  toast({ title: "Name not changed", description: `${clash}.`, tone: "warning" });
                  return;
                }
                const body = bodies.find((b) => b.id === partEdit.id);
                const kernel = body?.kernelName ?? body?.name;
                const value = serializePartProps(withPartName(partEdit.draft, partEdit.draft.name ?? partEdit.name, kernel));
                const prev = serializePartProps(parts[partEdit.id] ?? {});
                if (JSON.stringify(value) !== JSON.stringify(prev)) {
                  apply({ op: "set_entry", tab: tabId, collection: PARTS_COLLECTION, id: partEdit.id, value });
                }
              }
              setPartEdit(null);
            }}
            onCancel={() => setPartEdit(null)}
          />
        )}
      </div>
      {sketchFeature && sketching && overlay && (
        <Sketcher
          key={`${sketchFeature.id}:${sketching.nonce ?? 0}`}
          ctx={overlay}
          frame={frameOf(sketchFeature) ?? PRINCIPAL_PLANES["plane:top"]}
          featureName={sketchFeature.name}
          planeLabel={planeLabel(sketchFeature)}
          isNew={sketching.isNew}
          initial={sketchOf(sketchFeature, undefined, projectionsNow?.[sketchFeature.id]).sketch}
          initialConstruction={sketchOf(sketchFeature).construction}
          theme={theme}
          variables={scope}
          units={doc.units === "in" ? "in" : "mm"}
          references={sketchReferences}
          bounds={sketchBoundsNow?.[sketchFeature.id]}
          bodies={ctxProjection.length ? [...(shown?.bodies ?? result?.bodies ?? []), ...ctxProjection] : shown?.bodies ?? result?.bodies}
          onProjectMode={setProjectMode}
          projectFromHit={projectFromHit}
          onMeasureMode={setSketchMeasure}
          measurePicks={sketchMeasureRefs.length}
          onMeasureClear={clearSketchMeasure}
          toolbarHost={toolbarHost}
          statusHost={statusHost}
          resumeFrom={sketchKept ? { sketch: sketchKept.sketch, construction: sketchKept.construction } : undefined}
          onEdit={drafts.onEdit(sketchFeature, sketching.isNew)}
          onFinish={(sk, cons) => {
            drafts.finished(sketchFeature, sk, cons);
            apply({ op: "batch", ops: [
              { op: "set_param", tab: tabId, feature: sketchFeature.id, key: "geometry", value: { t: "json", v: sk } },
              { op: "set_param", tab: tabId, feature: sketchFeature.id, key: "construction", value: { t: "json", v: cons } },
            ] });
            setFinished({ id: sketchFeature.id, name: sketchFeature.name });
            if (resume?.sketch === sketchFeature.id) {
              const pts = holePoints(sk).map((id) => `spoint:${sketchFeature.id}:${id}`);
              setPendingCreate({ kind: resume.kind, args: pts.length ? { params: { points: pts } } : {} });
            }
            setResume(null);
            setSketching(null);
          }}
          onCancel={({ deleteFeature: drop }) => {
            drafts.done(sketchFeature.id);
            // A new sketch cancelled with nothing in it goes again, and the bar returns to where it was (C3).
            if (drop && sketching.isNew && apply({ op: "delete_feature", tab: tabId, feature: sketchFeature.id })) setRollbackRaw(sketching.rollbackBefore);
            setResume(null);
            setSketching(null);
          }}
        />
      )}
    </>
  );

  return <StudioLayout className="ps-studio" toolbar={toolbar} left={left} canvas={canvas} status={status} progress={busy && !sketching ? <ProgressBar label="Rebuilding" /> : undefined} phoneChrome={sketching ? "rows" : "chip"} toolbarPinned={!!sketching} />;
}

/** Waits until the Component is not rebuilding, including the 60 ms regen debounce (the Assistant's tools). */
function waitForRegen(busyRef: { current: boolean }, waiters: { current: Array<() => void> }): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now();
    const poll = () => {
      if (Date.now() - start < 90) {
        window.setTimeout(poll, 20);
        return;
      }
      if (!busyRef.current) {
        resolve();
        return;
      }
      const t = window.setTimeout(resolve, 45_000);
      waiters.current.push(() => {
        window.clearTimeout(t);
        resolve();
      });
    };
    poll();
  });
}

/** The measurement, in CSS pixels relative to the view, so it stays on the selection as the camera moves. */
function MeasureChip({ overlay, anchor, text }: { overlay: OverlayContext; anchor: readonly [number, number, number]; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const host = overlay.dom.parentElement;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const p = overlay.project([anchor[0], anchor[1], anchor[2]]);
      el.hidden = !p.visible;
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, calc(-100% - 10px))`;
    };
    place();
    return overlay.onCameraChange(place);
  }, [overlay, anchor, text]);
  if (!host) return null;
  return createPortal(<div ref={ref} className="ps-measure" role="status">{text}</div>, host);
}

/**
 * Runs `fn` once no menu is on screen. A menu leaves after its exit
 * animation and hands focus back to where it was as it goes; anything that
 * takes focus (an inline rename) must come after that.
 */
function afterMenus(fn: () => void, frames = 40) {
  requestAnimationFrame(() => {
    if (frames > 0 && document.querySelector('[role="menu"]')) afterMenus(fn, frames - 1);
    else requestAnimationFrame(fn);
  });
}

// gc-core through the local kernel; named so the component reads plainly.
function localExpr(text: string, variables: Record<string, string>) {
  return local.expr(text, variables);
}
function local_docApply(d: Document, op: Op): Document {
  return local.docApply<Document, Op>(d, op).doc;
}
function local_orderKeyBetween(a: string | null, b: string | null): string {
  return local.orderKeyBetween(a, b);
}

