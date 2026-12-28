/**
 * Assembly tab: instances of Component parts positioned by mates.
 * Data lives in the document as entity collections (instances, connectors,
 * mates, relations, groups) edited with SetEntry ops; the mate solver runs
 * locally in WASM so previews, dragging and animation never wait on the network.
 *
 * Adding a mate shows feedback at every step (UX-F): the face under the
 * cursor pre-highlights with a connector triad and a hint naming it, picks
 * stay highlighted in their own colours, the moving part glides into its
 * mated pose before Done, and Done flashes both parts, lists the mate and
 * offers Undo. A mate that cannot be made turns the picks red and says why.
 *
 * Connectors snap to the face center, an edge midpoint, a corner or a circle
 * center near the cursor (mateFrame.ts). While the second face is under the
 * cursor, a ghost shows where the part will land; every mate keeps a triad in
 * the view (viewport/mateTriads.ts) so its axis and turn stay readable.
 */
import { phrase } from "../../i18n";
import {
  Activity, Anchor, Ban, Car, Layers, CircleAlert, CircleHelp, Copy, Eraser, Eye, EyeOff, FileUp, FlipVertical2, Boxes, Focus, Gamepad2, Link2, Link2Off, ShieldAlert, Bot, Palette, Pause, Pencil, Play, Redo2, RotateCw, Scan, Tags, TextCursorInput, Trash2, Undo2, Cpu, ChevronRight, Sparkles, SquareMenu, ImagePlus, Wand2,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { DocSession } from "../../doc/session";
import { useInContext } from "./inContext";
import { useDesignInContext } from "./incontext/useDesignInContext";
import { withPart, type VariantPart } from "./incontext/variants";
import { orderedTabs, type Op } from "../../doc/types";
import { local } from "../../kernel/local";
import { solveAssemblyAsync } from "./solveClient";
import { openHelp } from "../../learn/help";
import type { RegenBatchItem, RegenBody, RegenResult } from "../../partstudio/regen";
import { displayPartName, PARTS_COLLECTION, parsePartProps } from "../../partstudio/partProps";
import { Measure as MeasureIcon } from "../../partstudio/icons";
import { spanOf, spanText, type SpanKind } from "../../partstudio/MeasurePanel";
import { nextMeasureRefs } from "../../partstudio/sketchMeasure";
import { downloadPartFiles } from "../../partstudio/exportBody";
import {
  describeAssemblyMeasureRef, highlightRefOf, measureAssemblyPair, measureAssemblySingle, normalizeAssemblyPick, parseAssemblyMeasureRef,
  type AssemblyMeasureContext,
} from "./assemblyMeasure";
import { AssemblyMeasureOverlay } from "./AssemblyMeasureOverlay";
import { assemblyPartFiles, instanceExportMenu } from "./instanceExport";
import {
  Badge, EmptyState, IconButton, ProgressBar, Spinner, InlineEdit, NumberInput, openContextMenuAt, Panel, plural, ResizableDock, Segmented, Select, Slider, StatusBar, StatusItem, StudioLayout,
  Tabs, TabsContent, TabsList, TabsTrigger, toast, Toolbar, Tooltip, useCommands, usePersistentState, type Command, type MenuItem, type ToolbarGroup,
  lastToast, runCommand, usePhone,
} from "../../ui";
import { cardInsets } from "../../viewport/phoneFraming";
import { ASK_PRESETS, buildViewContext, presetMessage, type AskPreset, type ViewContextInput } from "@graphicad/ai-core";
import { askAssistant, askPrompt } from "../../ai/ask";
import { assemblyMentions, assemblyRefExists } from "./asmMentions";
import { useAgentSurfacePanel } from "../../ai/AssistantPanel";
import { assemblySurface, type AsmSurfaceHost } from "../../ai/agent/assembly/surface";
import { base64Of } from "../../ai/ads/adStore";
import { publishVerdictBand, type VerdictCell } from "../../shell/verdictBandState";
import { renderShot } from "../../ai/ads/productShot";
import { VoiceLauncher } from "../../ai/voice/VoiceLauncher";
import { Part } from "../../ui/icons/cad/core";
import { focusViewport } from "../../viewport/active";
import { MateTriadLayer } from "../../viewport/mateTriads";
import { useSectionView } from "../../section/useSectionView";
import { useAppearance } from "../../appearance/useAppearance";
import { useInstanceSource } from "./useInstanceSource";
import { opacityOf, opacityOp } from "../../appearance/opacity";
import { sectionHides } from "../../viewport/section";
import { Viewport, type OverlayContext, type ViewBody, type ViewportHandle } from "../../viewport/Viewport";
import type { StageMode } from "../../viewport/showcaseStage";
import { ShowcaseBar } from "./ShowcaseBar";
import type { Appearance, PickHit, MateVisibility } from "../../viewport/types";
import { presetFor } from "../../viewport/materials";
import type { NavPreset } from "../../viewport/navigation";
import { inGyro } from "../../viewport/orientationGyro";
import { MateDialog, type LimitsMap, type MateResultView } from "./MateDialog";
import { MateMarkers, type MarkerSpec } from "./MateMarkers";
import { useAssemblyMassPanel } from "./AssemblyMassPanel";
import {
  ANIMATABLE, applyM, boxOf, boxSize, connectorOnEdge, connectorOnFace, copyName, displayName, dofBadge, dot, edgeKindLabel, faceKindLabel, faceOf, guessMateKind, IDENT,
  insertPlacement, MATE_KINDS, MEASURABLE_DOFS, mateKindInfo, newId, pickLabel, placed, rotateM, sameTransform, sub, toViewMatrix,
  type Box, type Connector, type Dof, type ExplodeStepEntry, type Folder, type Instance, type M16, type Mate, type MateKind, type MateLimit, type Relation, type SolveResult, type Vec3,
} from "./model";
import { solveDraftMate } from "./draftSolve";
import { IMPORT_LOCAL_REASON, importDocument, requestImport } from "../../import/bus";
import { buildTree, revealKeys, rangeSelection, rowInstances, type RigidGroup, type SubChildRow, type TreeRow } from "./instanceTree";
import { InstanceList } from "./InstanceList";
import { DockSplit } from "./DockSplit";
import { JointsPanel, jointRange, type JointView, type Pose } from "./JointsPanel";
import { isHardware } from "../hardware";
import { proposeLinks, type Proposal } from "./proposeLinks";
import { LinksReview } from "./LinksReview";
import { proposeAutoMates, RELAX_ORDER, type AutoMateProposal } from "./autoMate";
import { AutoMatePanel } from "./AutoMatePanel";
import { InterferencePanel } from "./InterferencePanel";
import { useRobotTools } from "./robotTools";
import { useMotionStudy } from "./motion/useMotionStudy";
import { dragIsland, islandAssembly } from "./dragIsland";
import { DRAG_LABEL } from "../../collab/dragHistory";
import { PRIMARY, primaryLimit, type RobotMate } from "./robot";
import type { Clash, InterferenceMesh } from "../../kernel/interference";
import { attachOf, frameMoved, keepConnector, movedConnectors, partAxis, resolveAttach, type AttachedConnector, type ConnectorAttach } from "./connectorAttach";
import { ExplodeStepPopover, formatSize, InsertPopover, RELATION_KINDS, RelationPopover } from "./popovers";
import { asBuiltMenu, buildCam, CamReadouts, camSketches, usableRange, useCamReadouts, type CamSpec } from "./camJoints";
import { animationPairs, motionRecord } from "@graphicad/ai-core/src/jointTools";
import { genevaOffsetDeg } from "@graphicad/ai-core/src/assembly";
import { insertSources, type AssemblyInsertContext } from "./insertSources";
import { geometryKind, isLinked, loadLinked, matesAtFault, partSourceKey, type PartSource } from "./crossDoc";
import { hashText, kindSignature, staleSources, wantKey } from "./sourceLoad";
import {
  asmKey as asmRefKey, docReader, expandSubassembly, flattenMeshes, flattenPairs, foldClashes, insertProblem, isLinkedRef, leafDraws, leavesFor, mergeSubassembly, sourceLook, subassemblyInstance,
  type Expanded, type LeafDraw, type LoadedLeaf, type SourceRef,
} from "./subassembly";
import { subConnectorFrame, SUBCONN_PREFIX, type InstanceLike } from "@graphicad/ai-core/src/subassembly";
import { drawList, leafPose, type DrawLeaf } from "@graphicad/ai-core/src/drawList";
// Registers the standard parts library as an insert source (insertSources.ts).
import "../../library/assemblySource";
import { nextOrder, orderedSteps, reorder } from "./explode";
import { ExplodePanel } from "./ExplodePanel";
import { PathDriveLayer, type PathDriveView } from "./pathDriveLayer";
import { mul as mulM } from "./kinematics";
import { planPathDrive } from "./pathDrivePlan";
import { PathDrivePanel, PathDriveRows } from "./PathDrives";
import { closestS, frameAt, normalizePathDrive, pathCouplings, resolvePath, type PathDrive, type PathDriveKind, type Resolved } from "@graphicad/ai-core/src/pathDrive";
import { PathChain, PathConveyor } from "../icons";
import { useDialogInsets } from "./useDialogInsets";
import { usePoseAnimation } from "./usePoseAnimation";
import { partProperties } from "../bomData";
import { bomPartKey } from "@graphicad/ai-core/src/bomRows";
import { isHardwareInstance } from "./robotLinks";
import { download, MIME, safeFileName, useExportCommands } from "../exports";
import { DragParts, ExplodeStep, InsertPart } from "../icons";
import { copyText, isMenuKey, menuPointFor, sectionedMenu } from "../menus";
import { binaryStl, threeMfModel, zip3mf, type ExportMesh } from "../meshFiles";
import {
  collectMateTriads, frameToWorld, invertRigid, SNAP_LABEL, SNAP_SHORT, snapConnector, transformPoint, transformsDiffer, worldToPart,
  type MateWorld, type PendingMarker, type SnapKind,
} from "../mateFrame";
import { offWhen } from "../offWhen";
import { collectSimFeedbackForDoc } from "@graphicad/ai-core/src/sim";
import { buildCreateSimTabOp, mapAssemblySimJointPeaks } from "../sim/simCadFeedback";
import { useUndoToast } from "../undoToast";
import "./assembly.css";
// R7-J: leader → follower teleoperation, loaded when a tab is paired or its Teleop tab opens.
import type { TeleopHost } from "./teleop/types";
const TeleopLive = lazy(() => import("./teleop/TeleopRuntime"));
const TeleopPanel = lazy(() => import("./teleop/TeleopRuntime").then((m) => ({ default: m.TeleopPanel })));
// Mobile bases (base/): the configurator and the Drive tab, loaded when used.
import type { DriveHost } from "./base/types";
const MobileBaseDialog = lazy(() => import("./base/MobileBaseDialog"));
const DrivePanel = lazy(() => import("./base/DrivePanel"));
// Board & enclosure (electronics): a server feature, loaded when first opened.
const EnclosurePanel = lazy(() => import("./enclosure/EnclosurePanel"));

const READ_ONLY = "You can view this assembly but not change it.";

/** Calm tints for "Colour by instance": clear of the selection ambers, the second-pick magenta, error red and preview green. */
const INSTANCE_TINTS: [number, number, number][] = [
  [0.42, 0.56, 0.72], [0.3, 0.6, 0.6], [0.55, 0.5, 0.74], [0.45, 0.68, 0.84], [0.48, 0.5, 0.55], [0.5, 0.62, 0.58],
];

/** Key of a part source in the regenerated-parts cache: the tab plus its configuration; another document's parts by document and version (crossDoc.ts). */
const srcKey = (s: PartSource) => partSourceKey(s);

export interface AssemblyTabProps {
  session: DocSession;
  tabId: string;
  theme: "dark" | "light";
  navPreset: NavPreset;
  regenFor: (tab: string, configuration?: string | null) => Promise<RegenResult>;
  /** A Component rebuilt with unsaved ops on top: the Assistant checks the parts it models from here with it. */
  regenPreviewFor?: (tab: string, configuration: string | null, ops: Op[], signal?: AbortSignal) => Promise<RegenResult>;
  /** Optional batched streaming loader for all local part studios in an assembly open. */
  regenBatchFor?: (
    items: readonly RegenBatchItem[],
    onItem: (key: string, result: RegenResult) => void,
    onError: (key: string, err: unknown) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
  /** The branch this tab is open on (server documents); the Board & enclosure panel works on it. */
  branch?: string;
  /** Switch to another tab in the same document (e.g. linked Simulation or Component tab). */
  onOpenTab?: (tabId: string) => void;
}

/** One pick of the mate dialog: a face (or an existing connector when editing), its connector in the instance's own coordinates. */
interface DraftPick {
  instance: string;
  /** Viewport ref of the face ("<instance>/face:…"), or `connector:<id>` for a stored connector. */
  ref: string;
  type?: string;
  frame: { origin: Vec3; x: Vec3; z: Vec3 };
  /** Where a face pick's connector snapped (center, edge, corner, circle). */
  snap?: SnapKind;
  connectorId?: string;
  /** What the connector is made from, so it follows design changes (F22). */
  attach?: ConnectorAttach;
}
interface MateDraft {
  editing: string | null;
  kind: MateKind;
  kindChosen: boolean;
  /** Why the picks chose the type, while the user has not chosen one (UX-C). */
  guessed: string | null;
  name: string;
  nameEdited: boolean;
  flip: boolean;
  /** Offset [x, y, z] in A's local frame (mm). */
  offset: Vec3;
  /** Euler rotation [rx, ry, rz] in A's local frame (deg). */
  rotation: Vec3;
  /** Target angle between Z axes (deg) for `angle` mates. */
  targetAngle: number;
  picks: [DraftPick | null, DraftPick | null];
  active: 0 | 1 | null;
  /** The joint sits on the first pick and nothing moves (Fusion's as-built joint). */
  asBuilt: boolean;
  /** Motion limits per measurable DOF. */
  limits: LimitsMap;
}
interface HoverFace {
  instance: string;
  ref: string;
  type?: string;
  frame: { origin: Vec3; x: Vec3; z: Vec3 };
  snap?: SnapKind;
  attach?: ConnectorAttach;
  valid: boolean;
}

/** Interaction triads, as `data-triads` reports them to tests and agents: picks, the hover, the shown mate's ends. */
interface TriadSpec { key: string; style: "preselect" | "select" | "select-2" | "error" }

const NUMERIC_COLLATOR = new Intl.Collator(undefined, { numeric: true });

export function AssemblyStudio({ session, tabId, theme, navPreset, regenFor, regenPreviewFor, regenBatchFor, branch, onOpenTab }: AssemblyTabProps) {
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const doc = session.doc();
  const tab = doc.tabs[tabId];
  const data = (tab?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections ?? {};
  // The document is immutable, so each list keeps its identity until its collection changes. A new `instances` array
  // per render would rebuild every body in the view on each hover, and a click landing before the next frame would
  // then hit the parts at their unplaced poses.
  const instances = useMemo(
    () => Object.values((data.instances ?? {}) as Record<string, Instance>).sort((a, b) => NUMERIC_COLLATOR.compare(displayName(a.name), displayName(b.name))),
    [data.instances],
  );
  // By id: rows, mates and picks look instances up many times a render, and a scan each time is 1,600 squared.
  const instById = useMemo(() => new Map(instances.map((i) => [i.id, i])), [instances]);
  // Previews that write nothing (design in context): an iteration tried on from its panel, a variant held up for
  // comparison (blink). Drawing and loading read `viewInstances`; solving, editing and exports read `instances`.
  const [tryOnParts, setTryOnParts] = useState<Record<string, VariantPart> | null>(null);
  const [blinkParts, setBlinkParts] = useState<Record<string, VariantPart> | null>(null);
  const previewParts = blinkParts ?? tryOnParts;
  const viewInstances = useMemo(() => (previewParts ? instances.map((i) => (previewParts[i.id] ? withPart(i, previewParts[i.id]) : i)) : instances), [instances, previewParts]);
  const folders = (data.folders ?? EMPTY_MAP) as Record<string, Folder>;
  const storedConnectors = (data.connectors ?? EMPTY_MAP) as Record<string, AttachedConnector>;
  const mates = useMemo(() => Object.values((data.mates ?? {}) as Record<string, Mate>).sort((a, b) => a.id.localeCompare(b.id)), [data.mates]);
  const mateById = useMemo(() => new Map(mates.map((m) => [m.id, m])), [mates]);
  const relations = useMemo(() => Object.values((data.relations ?? {}) as Record<string, Relation>), [data.relations]);
  // Conveyor belts and chains: one entity each, solved as an inextensible loop through their nodes' joints.
  const pathDrives = useMemo(
    () => Object.values((data.path_drives ?? {}) as Record<string, PathDrive>).map(normalizePathDrive).sort((a, b) => NUMERIC_COLLATOR.compare(a.name, b.name)),
    [data.path_drives],
  );
  // Rigid groups (links): members keep their relative poses, so the solver moves each as one body.
  const groups = useMemo(() => Object.values((data.groups ?? {}) as Record<string, RigidGroup>).sort((a, b) => NUMERIC_COLLATOR.compare(a.name, b.name)), [data.groups]);
  const groupOf = useMemo(() => {
    const m = new Map<string, RigidGroup>();
    for (const g of groups) if (!g.suppressed) for (const id of g.instances) if (!m.has(id)) m.set(id, g);
    return m;
  }, [groups]);
  // Named poses (the Joints panel): mate id → value, in the order they were saved.
  // Order keys compare by code point (fractional keys), not by locale.
  const poses = useMemo(() => Object.values((data.poses ?? {}) as Record<string, Pose>).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : (a.order ?? a.id) > (b.order ?? b.id) ? 1 : 0)), [data.poses]);
  // In play order: the solver explodes them in the order it is given.
  const explodeSteps = useMemo(() => orderedSteps(Object.values((data.explode_steps ?? {}) as Record<string, ExplodeStepEntry>)), [data.explode_steps]);
  // Mobile-base drives (base/): the Drive tab and the robot export read them.
  const drives = (data.drives ?? EMPTY_MAP) as Record<string, DriveHost["assembly"]["drives"][number]>;
  const hasDrive = Object.keys(drives).length > 0;
  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  const editReason = readOnly ? READ_ONLY : null;
  const units: "mm" | "in" = doc.units === "in" ? "in" : "mm";

  const viewport = useRef<ViewportHandle>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState<OverlayContext | null>(null);
  const [parts, setParts] = useState<Record<string, RegenResult>>({});
  /** Sources whose rebuild failed (a broken iteration tried on); their cards say they cannot be used. */
  const [failedSources, setFailedSources] = useState<ReadonlySet<string>>(() => new Set());
  /** Poses while dragging or animating a mate's value (display only). */
  const [motion, setMotion] = useState<Record<string, M16> | null>(null);
  const [solve, setSolve] = useState<SolveResult | null>(null);
  /** How long the last full solve took (shown in the status bar: performance with hundreds of instances). */
  const [solveMs, setSolveMs] = useState<number | null>(null);
  const [mode, setMode] = useState<"select" | "move">("select");
  const [draft, setDraft] = useState<MateDraft | null>(null);
  const [lastKind, setLastKind] = usePersistentState<MateKind>("assembly.mateKind", "fastened", (v): v is MateKind => MATE_KINDS.some((k) => k.id === v));
  const [asBuiltPref, setAsBuiltPref] = usePersistentState<boolean | null>("assembly.asBuilt", null, (v): v is boolean | null => v === null || typeof v === "boolean");
  const [hoverFace, setHoverFace] = useState<HoverFace | null>(null);
  const [hoverBody, setHoverBody] = useState<string | null>(null);
  // While the Section panel waits for a flat face: the face under the pointer.
  const [sectionHover, setSectionHover] = useState<string | null>(null);
  // Measure tool (assemblyMeasure.ts): pick any faces, edges, vertices or parts for world-space distance, ΔX/ΔY/ΔZ and angle.
  const [measuring, setMeasuring] = useState(false);
  const [measureRefs, setMeasureRefs] = useState<string[]>([]);
  const [measureHover, setMeasureHover] = useState<string | null>(null);
  const [measureKind, setMeasureKind] = useState<SpanKind>("min");
  const [chipHover, setChipHover] = useState<0 | 1 | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedMate, setSelectedMate] = useState<string | null>(null);
  const [hoverMate, setHoverMate] = useState<string | null>(null);
  const [flash, setFlash] = useState<[string, string] | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [explode, setExplode] = useState(0);
  const [stageMode, setStageMode] = useState<StageMode>("cad");
  const [turntable, setTurntable] = useState(false);
  const [showcaseAnimId, setShowcaseAnimId] = useState<string | null>(null);
  const animationsList = useMemo(
    () => Object.values((data.trajectories ?? {}) as Record<string, { id: string; name: string }>).map((t) => ({ id: t.id, name: t.name })),
    [data.trajectories],
  );
  // R7-J: the follower drawn beside this leader, and its pose committed with the leader's.
  const [followerView, setFollowerView] = useState<ViewBody[] | null>(null);
  const teleopCommit = useRef<((leader: Record<string, number>) => Op[]) | null>(null);
  const teleopBus = useRef<Record<string, unknown>>({});
  // An empty assembly opens on its parts (plan 4.9 task 8): the only next step there is to insert one.
  const [insertOpen, setInsertOpen] = useState(() => !readOnly && instances.length === 0 && orderedTabs(doc).some((t) => t.kind.type === "part_studio"));
  const [colourByInstance, setColourByInstance] = usePersistentState<boolean>("assembly.colourByInstance", false, (v): v is boolean => typeof v === "boolean");
  const [driving, setDriving] = useState<{ mate: string; value: number; playing: boolean } | null>(null);
  const [baseOpen, setBaseOpen] = useState(false);
  const [listView, setListView] = usePersistentState<"folders" | "links">("assembly.listView", "links", (v): v is "folders" | "links" => v === "folders" || v === "links");
  /** List rows the user opened or closed (flipped from their default). */
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
  const [listFilter, setListFilter] = useState("");
  const [dockTab, setDockTab] = useState<DockTab>("mates");
  const [colourByLink, setColourByLink] = usePersistentState<boolean>("assembly.colourByLink", false, (v): v is boolean => typeof v === "boolean");
  // Joints panel: drag one joint and let the others move as the mates allow (reach), or hold them (the default).
  const [freeOthers, setFreeOthers] = usePersistentState<boolean>("assembly.freeOthers", false, (v): v is boolean => typeof v === "boolean");
  /** Which mates draw their triads, labels and markers (F26); "auto" shows all of a few, else the selected one. */
  const [mateLabels, setMateLabels] = usePersistentState<"auto" | "all" | "selected" | "none">("assembly.mateLabels", "auto", (v): v is "auto" | "all" | "selected" | "none" => v === "auto" || v === "all" || v === "selected" || v === "none");
  const labelMode = mateLabels === "auto" ? (mates.length > 8 ? "selected" : "all") : mateLabels;
  const [review, setReview] = useState<{ busy: string | null; error: string | null; proposal: Proposal | null; accepted: Set<number>; hover: number | null } | null>(null);
  const [clash, setClash] = useState<{
    scope: "all" | "selection"; ids: string[] | null; busy: boolean; error: string | null; clashes: Clash[] | null; ms: number | null; picked: number | null; live: boolean;
  } | null>(null);
  const reviewLinkOf = useMemo(() => {
    const m = new Map<string, number>();
    review?.proposal?.links.forEach((l, k) => review.accepted.has(k) && l.instances.forEach((id) => m.set(id, k)));
    return m;
  }, [review]);
  const [enclosureOpen, setEnclosureOpen] = useState(false);
  const clashIds = useMemo(() => new Set((clash?.clashes ?? []).flatMap((c) => [c.a, c.b])), [clash?.clashes]);

  const undoToast = useUndoToast();

  const set = useCallback((ops: Op[], label?: string) => !readOnly && ops.length > 0 && session.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, label ? { label } : undefined), [session, readOnly]);
  const entry = (collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab: tabId, collection, id, value: value as never } as Op);
  // Pose write-backs go onto each instance as it is when applied, and skip instances that are gone: a solve or a drag
  // that began before a collaborator deleted or renamed one must neither re-create it nor revert the rename.
  const setPoses = useCallback((poses: Record<string, M16>, extra: Op[] = [], label?: string) => {
    const now = ((session.doc().tabs[tabId]?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections?.instances ?? {}) as Record<string, Instance>;
    const ops = Object.entries(poses).flatMap(([id, t]) =>
      now[id] ? [{ op: "set_entry", tab: tabId, collection: "instances", id, value: { ...now[id], transform: t } as never } as Op] : []);
    return set([...ops, ...extra], label);
  }, [session, tabId, set]);
  const nameOf = (id: string | undefined) => displayName((id ? instById.get(id) : undefined)?.name ?? "a part");

  // ------------------------------------------------------------- part geometry
  // Each (tab, configuration) pair is regenerated once, however many instances use it; another document's parts are
  // rebuilt by that document (crossDoc.ts), at the version the instance pins.
  const sources = useMemo(() => {
    const m = new Map<string, [string, string | null, PartSource]>();
    // Previewed sources load like the others, so a card tried on twice costs one rebuild.
    for (const i of viewInstances) if (i.kind !== "assembly") m.set(srcKey(i.source), [i.source.tab, i.source.configuration ?? null, i.source]);
    return [...m.entries()];
  }, [viewInstances]);
  // Micro-batch streaming regen results: flush the first part immediately (16 ms) for instant visual
  // feedback, then coalesce subsequent streaming chunks (120 ms) so opening a 1,000+ part assembly
  // triggers ~8-10 React/scene updates instead of 60+.
  const pendingPartsRef = useRef<{ ok: Map<string, RegenResult>; fail: Set<string>; timer: ReturnType<typeof setTimeout> | null; flushedOnce: boolean }>({
    ok: new Map(),
    fail: new Set(),
    timer: null,
    flushedOnce: false,
  });
  const flushParts = useCallback(() => {
    const q = pendingPartsRef.current;
    q.flushedOnce = true;
    if (q.timer !== null) {
      clearTimeout(q.timer);
      q.timer = null;
    }
    if (q.ok.size) {
      const batch = q.ok;
      q.ok = new Map();
      setParts((p) => {
        const next = { ...p };
        for (const [k, r] of batch) next[k] = r;
        return next;
      });
      setFailedSources((f) => {
        let next: Set<string> | null = null;
        for (const k of batch.keys()) {
          if (f.has(k)) {
            next ??= new Set(f);
            next.delete(k);
          }
        }
        return next ?? f;
      });
    }
    if (q.fail.size) {
      const fails = q.fail;
      q.fail = new Set();
      setFailedSources((f) => {
        let next: Set<string> | null = null;
        for (const k of fails) {
          if (!f.has(k)) {
            next ??= new Set(f);
            next.add(k);
          }
        }
        return next ?? f;
      });
    }
  }, []);
  const schedulePartFlush = useCallback(() => {
    const q = pendingPartsRef.current;
    if (q.timer !== null) return;
    const delay = !q.flushedOnce ? 16 : sources.length > 64 ? 120 : 16;
    q.timer = setTimeout(flushParts, delay);
  }, [flushParts, sources.length]);
  const queuePartResult = useCallback((k: string, r: RegenResult) => {
    const q = pendingPartsRef.current;
    q.ok.set(k, r);
    q.fail.delete(k);
    schedulePartFlush();
  }, [schedulePartFlush]);
  const queuePartError = useCallback((k: string) => {
    const q = pendingPartsRef.current;
    if (!q.ok.has(k)) q.fail.add(k);
    schedulePartFlush();
  }, [schedulePartFlush]);
  useEffect(() => () => {
    const q = pendingPartsRef.current;
    if (q.timer !== null) {
      clearTimeout(q.timer);
      q.timer = null;
    }
  }, []);

  // Document variables drive Components too (F18). A Component's collections (part names, materials, colours) never
  // change its geometry, so writing them (materials for 85 imported parts) rebuilds nothing. Each source has its own
  // signature (sourceLoad.ts): an edit to one Component reloads that Component, not the whole assembly.
  const kindSigs = useRef(new WeakMap<object, string>());
  const want = useMemo(() => {
    const vars = hashText(JSON.stringify(doc.variables ?? null));
    const m = new Map<string, string>();
    for (const [k, [t, , src]] of sources) m.set(k, isLinked(src) ? "linked" : `${kindSignature(doc.tabs[t]?.kind, kindSigs.current)}|${vars}`);
    return m;
  }, [sources, doc.tabs, doc.variables]);
  const wantRef = useRef(want);
  wantRef.current = want;
  /** The signature each source was last asked for at (loaded, failed or on its way). */
  const askedRef = useRef(new Map<string, string>());
  const failReasons = useRef(new Map<string, string>());
  /** Loads on their way, with the sources each has not answered yet. */
  const loadsRef = useRef(new Map<AbortController, Set<string>>());
  useEffect(() => () => {
    for (const c of loadsRef.current.keys()) c.abort();
    loadsRef.current.clear();
    // What was asked is forgotten with it: StrictMode runs the effects again after this, and they must ask again.
    askedRef.current.clear();
  }, []);
  const [retryTick, setRetryTick] = useState(0);
  const sourcesWant = wantKey(want);
  useEffect(() => {
    const asked = askedRef.current;
    const stale = new Set(staleSources(sources.map(([k]) => k), want, asked));
    if (!stale.size) return;
    // Earlier loads keep running: their sources that did not change are still wanted, and a result whose source
    // changed since is dropped below (its newer request is this one).
    // An older load whose unanswered sources are all asked again here is superseded: cancelling it saves the
    // server building them twice (a variable change makes every source stale at once).
    for (const [old, left] of loadsRef.current) {
      if ([...left].every((k) => stale.has(k))) {
        old.abort();
        loadsRef.current.delete(old);
      }
    }
    const ac = new AbortController();
    const left = new Set(stale);
    loadsRef.current.set(ac, left);
    const askedAt = new Map<string, string>();
    for (const k of stale) {
      askedAt.set(k, want.get(k)!);
      asked.set(k, want.get(k)!);
    }
    const current = (k: string) => wantRef.current.get(k) === askedAt.get(k);
    const ok = (k: string, r: RegenResult) => {
      left.delete(k);
      if (!current(k) || ac.signal.aborted) return;
      failReasons.current.delete(k);
      queuePartResult(k, r);
    };
    const fail = (k: string, e?: unknown) => {
      left.delete(k);
      if (!current(k) || ac.signal.aborted) return;
      failReasons.current.set(k, e instanceof Error ? e.message : String(e ?? "Regeneration failed"));
      queuePartError(k);
    };
    const localItems: RegenBatchItem[] = [];
    const runs: Promise<unknown>[] = [];
    for (const [k, [t, cfg, src]] of sources) {
      if (!stale.has(k)) continue;
      if (isLinked(src)) runs.push(loadLinked(src).then((r) => ok(k, r), (e) => fail(k, e)));
      else if (regenBatchFor && sources.length > 1) localItems.push({ key: k, tab: t, configuration: cfg });
      else runs.push(regenFor(t, cfg).then((r) => ok(k, r), (e) => fail(k, e)));
    }
    if (localItems.length && regenBatchFor) runs.push(regenBatchFor(localItems, ok, fail, ac.signal));
    void Promise.allSettled(runs).then(() => {
      loadsRef.current.delete(ac);
      // The last results show at once instead of waiting out the streaming delay.
      if (!ac.signal.aborted) flushParts();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesWant, retryTick]);
  /** Asks again for sources that failed (the toast's Retry, and once on its own for a passing fault). */
  const retrySources = useCallback((keys: readonly string[]) => {
    if (!keys.length) return;
    for (const k of keys) askedRef.current.delete(k);
    setFailedSources((f) => {
      const next = new Set(f);
      for (const k of keys) next.delete(k);
      return next;
    });
    setRetryTick((n) => n + 1);
  }, []);
  const autoRetried = useRef(new Set<string>());
  const toldFailed = useRef("");
  const failedRef = useRef(failedSources);
  failedRef.current = failedSources;
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (retryTimer.current !== null) clearTimeout(retryTimer.current);
    retryTimer.current = null;
  }, []);
  useEffect(() => {
    const failed = sources.map(([k]) => k).filter((k) => failedSources.has(k));
    if (!failed.length) return;
    if (failed.some((k) => !autoRetried.current.has(k))) {
      // A dropped connection or a busy server fails a whole chunk at once: one quiet retry before telling anyone.
      // The timer is not tied to this effect's run: edits arriving every few seconds must not keep putting it off.
      retryTimer.current ??= setTimeout(() => {
        retryTimer.current = null;
        const fresh = [...failedRef.current].filter((k) => !autoRetried.current.has(k));
        for (const k of fresh) autoRetried.current.add(k);
        retrySources(fresh);
      }, 4000);
      return;
    }
    const sig = failed.join("\u0001");
    if (toldFailed.current === sig) return;
    toldFailed.current = sig;
    const first = sources.find(([k]) => k === failed[0]);
    const name = first ? (doc.tabs[first[1][0]]?.name ?? "A Component") : "A Component";
    const why = failReasons.current.get(failed[0]);
    toast({
      tone: "warning",
      title: failed.length === 1 ? `${name} did not load` : `${failed.length} parts did not load`,
      description: failed.length === 1 ? why : `${name}${why ? `: ${why}` : ""}, and ${failed.length - 1} more.`,
      action: { label: "Retry", run: () => retrySources(failed) },
    });
  }, [failedSources, sources, doc.tabs, retrySources]);
  const bodyOf = (inst: Instance | undefined): RegenBody | undefined => (inst ? parts[srcKey(inst.source)]?.bodies.find((x) => x.id === inst.source.part) : undefined);
  /** Like bodyOf, but null once the source has loaded (or failed) without the part, and undefined while it loads. */
  const bodyFor = useCallback((inst: Instance): RegenBody | null | undefined => {
    const k = srcKey(inst.source);
    if (failedSources.has(k)) return null;
    const r = parts[k];
    return r ? (r.bodies.find((x) => x.id === inst.source.part) ?? null) : undefined;
  }, [parts, failedSources]);

  // ------------------------------------------------------------- sub-assemblies (subassembly.ts)
  // A sub-assembly's children are read where they live (this document, or another at its pinned version), its parts
  // rebuilt like any part, and merged into one body in its own frame under `parts`, so everything that reads a part
  // (drawing, picks, face mates, mass, URDF/MJCF) reads the sub-assembly as one rigid body. Its own mates stay fixed.
  const [subs, setSubs] = useState<Record<string, { exp: Expanded; leaves: LoadedLeaf[] }>>({});
  const subSources = useMemo(() => {
    const m = new Map<string, SourceRef>();
    for (const i of instances) if (i.kind === "assembly") m.set(srcKey(i.source), i.source as SourceRef);
    return [...m.entries()];
  }, [instances]);
  const readAsm = useMemo(() => docReader(() => session.doc()), [session]);
  // Another assembly tab of this document changing (a child moved, a part edited) rebuilds the sub-assemblies; this
  // tab's own changes never do (it can't contain itself).
  const subDeps = subSources.length
    ? JSON.stringify([subSources.map(([k]) => k), Object.values(doc.tabs).filter((t) => t.id !== tabId).map((t) => (t.kind.type === "assembly"
      ? [t.id, (t.kind as { collections?: Record<string, unknown> }).collections?.instances ?? null, (t.kind as { collections?: Record<string, unknown> }).collections?.connectors ?? null]
      : [t.id, geometryKind(t.kind)])), doc.variables])
    : "";
  const subTold = useRef(new Set<string>());
  useEffect(() => {
    if (!subSources.length) return;
    let alive = true;
    const host = { key: asmRefKey({ document: doc.id, tab: tabId }), name: tab?.name ?? "This assembly" };
    for (const [k, src] of subSources) {
      void (async () => {
        const exp = await expandSubassembly(src, readAsm, { stack: [host] });
        if (!alive) return;
        if (!exp.ok) {
          setSubs((s) => ({ ...s, [k]: { exp, leaves: [] } }));
          setParts((p) => ({ ...p, [k]: { bodies: [], features: {}, planes: {}, message: exp.error } as RegenResult }));
          if (!subTold.current.has(`${k}|${exp.error}`)) {
            subTold.current.add(`${k}|${exp.error}`);
            toast({ tone: exp.cycle ? "danger" : "warning", title: exp.cycle ? "Sub-assembly contains itself" : "Sub-assembly not shown", description: exp.error });
          }
          return;
        }
        let leaves: LoadedLeaf[];
        if (regenBatchFor && exp.leaves.filter((l) => !isLinkedRef(l.source)).length > 1) {
          const batchResults = new Map<string, RegenResult>();
          const localLeaves = exp.leaves.filter((l) => !isLinkedRef(l.source));
          const uniqueLocal = new Map<string, RegenBatchItem>();
          for (const leaf of localLeaves) {
            const lk = `${leaf.source.tab}\u0000${leaf.source.configuration ?? ""}`;
            if (!uniqueLocal.has(lk)) uniqueLocal.set(lk, { key: lk, tab: leaf.source.tab, configuration: leaf.source.configuration ?? null });
          }
          const batchDone = regenBatchFor(
            [...uniqueLocal.values()],
            (lk, r) => batchResults.set(lk, r),
            () => undefined,
          );
          const linkedLeaves = await Promise.all(
            exp.leaves.filter((l) => isLinkedRef(l.source)).map(async (leaf) => {
              const r = await loadLinked(leaf.source as PartSource).catch(() => null);
              return [leaf, r] as const;
            }),
          );
          await batchDone;
          const linkedMap = new Map(linkedLeaves);
          leaves = exp.leaves.map((leaf) => {
            const r = isLinkedRef(leaf.source)
              ? linkedMap.get(leaf)
              : batchResults.get(`${leaf.source.tab}\u0000${leaf.source.configuration ?? ""}`);
            return { leaf, body: r?.bodies.find((b) => b.id === leaf.source.part) ?? null };
          });
        } else {
          leaves = await Promise.all(exp.leaves.map(async (leaf): Promise<LoadedLeaf> => {
            const r = await (isLinkedRef(leaf.source) ? loadLinked(leaf.source as PartSource) : regenFor(leaf.source.tab, leaf.source.configuration ?? null)).catch(() => null);
            return { leaf, body: r?.bodies.find((b) => b.id === leaf.source.part) ?? null };
          }));
        }
        if (!alive) return;
        setSubs((s) => ({ ...s, [k]: { exp, leaves } }));
        setParts((p) => ({ ...p, [k]: { bodies: [mergeSubassembly(exp.name, leaves)], features: {}, planes: {} } as RegenResult }));
      })();
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subDeps]);
  const subOf = (inst: Instance | undefined) => (inst?.kind === "assembly" ? subs[srcKey(inst.source)] : undefined);
  /**
   * What the view draws of an instance: a sub-assembly without the children hidden in this use of it (they still count
   * for mates, mass and exports).
   */
  const drawnBodies = useMemo(() => {
    const out = new Map<string, RegenBody>();
    for (const i of instances) {
      const sub = i.kind === "assembly" && i.hidden_children?.length ? subs[srcKey(i.source)] : undefined;
      if (sub?.exp.ok) out.set(i.id, mergeSubassembly(sub.exp.name, leavesFor(sub.leaves, i.hidden_children), { drawn: true }));
    }
    return out;
  }, [instances, subs]);
  const drawnBodyOf = (inst: Instance | undefined) => (inst && drawnBodies.get(inst.id)) || bodyOf(inst);
  /**
   * What the view draws of each sub-assembly: its parts one by one, at every depth, from the draw list capture_view
   * draws from too (ai-core drawList.ts), so each keeps its own material. Poses are composed when drawing, so a
   * moving instance re-expands nothing. `pending`: a sub-assembly not expanded yet.
   */
  const subDraws = useMemo(() => {
    const list = drawList(viewInstances as unknown as InstanceLike[], (i) => (i.kind === "assembly" ? subs[srcKey(i.source as PartSource)]?.exp : undefined));
    const byOwner = new Map<string, DrawLeaf[]>();
    for (const l of list.leaves) if (l.path) (byOwner.get(l.owner) ?? byOwner.set(l.owner, []).get(l.owner)!).push(l);
    const out = new Map<string, LeafDraw[]>();
    for (const i of viewInstances) {
      const leaves = byOwner.get(i.id);
      const sub = i.kind === "assembly" ? subs[srcKey(i.source)] : undefined;
      if (leaves && sub?.exp.ok) out.set(i.id, leafDraws(i.id, leaves, sub.leaves));
    }
    return { out, pending: list.pending.length > 0 };
  }, [viewInstances, subs]);
  // Still opening: a part source or a sub-assembly not loaded yet. A big nested assembly rebuilds many Components
  // before anything of it can be drawn, so the view keeps its opening frame open until it is all there.
  const loading = subDraws.pending || sources.some(([k]) => !parts[k] && !failedSources.has(k));
  // The Components still rebuilding for this assembly, by name: a big import can take minutes, and the view is
  // blank until its parts arrive, so the wait is said out loud (status line, progress bar, canvas note).
  const waitingFor = useMemo(() => {
    const names = new Set<string>();
    for (const [k, [tab]] of sources) if (!parts[k] && !failedSources.has(k)) names.add(doc.tabs[tab]?.name ?? "a Component");
    return [...names];
  }, [sources, parts, failedSources, doc]);
  const waitingWords = waitingFor.length === 1 ? waitingFor[0] : waitingFor.length ? plural(waitingFor.length, "Component", "Components") : subDraws.pending ? "the sub-assemblies" : "";

  // ------------------------------------------------------------- connectors attached to geometry (F22)
  // Each attached connector is found again on its part as regenerated now; the stored numbers are the fallback.
  // Keep exact previous `connectors` object identity when no connector changed so streaming parts
  // don't force asmKey to re-serialize thousands of instances and mates.
  const prevResolvedConnRef = useRef<{ connectors: Record<string, AttachedConnector>; lostKey: string } | null>(null);
  const resolvedConn = useMemo(() => {
    const out: Record<string, AttachedConnector> = {};
    const lost = new Set<string>();
    const byId = new Map(instances.map((i) => [i.id, i]));
    const prev = prevResolvedConnRef.current?.connectors;
    let same = !!prev && Object.keys(prev).length === Object.keys(storedConnectors).length;
    for (const c of Object.values(storedConnectors)) {
      let nextC: AttachedConnector;
      if (!c.attach && !c.ref) {
        nextC = c;
      } else {
        const inst = byId.get(c.instance);
        // A child's own connector in a sub-assembly (subconn:<path>:<id>), in the sub-assembly's frame.
        const subRef = [c.attach?.ref, c.ref].find((r) => r?.startsWith(SUBCONN_PREFIX));
        if (subRef) {
          const sub = subOf(inst);
          const f = sub ? subConnectorFrame(sub.exp, subRef) : null;
          if (f) nextC = frameMoved(c, { origin: f.origin, x: f.x_axis, z: f.z_axis }) ? { ...c, ...f } : c;
          else {
            if (sub) lost.add(c.id);
            nextC = c;
          }
        } else {
          const loaded = inst && parts[srcKey(inst.source)];
          const r = loaded ? resolveAttach(c, bodyOf(inst)) : { state: "unattached" as const };
          if (r.state === "ok") nextC = frameMoved(c, r.frame) ? { ...c, origin: r.frame.origin, x_axis: r.frame.x, z_axis: r.frame.z } : c;
          else {
            if (r.state === "lost") lost.add(c.id);
            nextC = c;
          }
        }
      }
      const prevC = prev?.[c.id];
      nextC = keepConnector(prevC, nextC);
      if (same && prevC !== nextC) same = false;
      out[c.id] = nextC;
    }
    const lostKey = [...lost].sort().join(",");
    if (same && prevResolvedConnRef.current?.lostKey === lostKey) {
      return { connectors: prev!, lost };
    }
    prevResolvedConnRef.current = { connectors: out, lostKey };
    return { connectors: out, lost };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedConnectors, parts, instances, subs]);
  const connectors = resolvedConn.connectors as Record<string, Connector>;
  // Connectors whose geometry moved are written back, so the solver (and everyone else reading the document) sees the new place.
  useEffect(() => {
    if (readOnly) return;
    const moved = movedConnectors(resolvedConn.connectors, storedConnectors);
    if (moved.length) set(moved.map((c) => entry("connectors", c.id, c)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedConn]);

  const asmJson = useCallback((over?: { transforms?: Record<string, M16>; connectors?: Connector[]; mates?: Mate[]; pin?: string }) => ({
    // `pin` holds one instance still for this solve only (a draft mate's part that stays), as if it were fixed.
    instances: instances.map((i) => ({ ...i, transform: over?.transforms?.[i.id] ?? i.transform, ...(over?.pin === i.id ? { fixed: true } : {}) })),
    connectors: over?.connectors ?? Object.values(connectors),
    mates: over?.mates ?? mates,
    relations,
    groups: Object.values((data.groups ?? {}) as Record<string, unknown>),
    explode_steps: explodeSteps,
    path_drives: pathDrives,
  }), [instances, connectors, mates, relations, data.groups, explodeSteps, pathDrives]);

  // ------------------------------------------------------------- solve (commits instances the mates moved)
  const asmKey = useMemo(
    () => JSON.stringify([instances.map((i) => [i.id, i.fixed, i.suppressed, i.transform]), connectors, mates, relations, data.groups ?? null, pathDrives]),
    [instances, connectors, mates, relations, data.groups, pathDrives],
  );
  useEffect(() => {
    if (!instances.length) return setSolve(null);
    const ac = new AbortController();
    const t0 = performance.now();
    void solveAssemblyAsync<SolveResult>(asmJson(), ac.signal)
      .then((r) => {
        if (ac.signal.aborted) return;
        setSolveMs(performance.now() - t0);
        setSolve(r);
        // Do not commit transforms from a conflicting solve: a stalled LM step can
        // creep slightly on every call and trigger an infinite solve → commit loop.
        if (r.status === "conflicting" || r.status === "error") return;
        const cur = live.current.instances;
        const moved = cur.filter((i) => r.transforms[i.id] && !sameTransform(r.transforms[i.id], i.transform));
        if (moved.length && !readOnly) live.current.setPoses(Object.fromEntries(moved.map((i) => [i.id, r.transforms[i.id]])));
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
        setSolve({ status: "error", dof: 0, transforms: {}, mates: [], error: String(e) });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asmKey]);

  // Steps can go from under the slider (Undo, a collaborator): it never points past the last one.
  useEffect(() => {
    if (explode > explodeSteps.length) setExplode(explodeSteps.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [explodeSteps.length]);
  const exploded = useMemo(() => {
    if (!explode) return null;
    try {
      return local.assemblyExplode<Record<string, M16>>(asmJson(), explode);
    } catch {
      return null;
    }
  }, [explode, asmJson]);

  // ------------------------------------------------------------- mate draft and its live preview
  /** A draft mate solved so the first pick moves to the second, which stays (draftSolve.ts). */
  const solveDraft = useCallback((conns: Connector[], list: Mate[], mateId: string, moves: string, stays: string): SolveResult =>
    solveDraftMate((pin) => {
      const full = asmJson({ connectors: conns, mates: list, pin });
      if (full.path_drives.length) return local.assemblySolve<SolveResult>(full);
      const isl = dragIsland(moves, full as never);
      for (const id of dragIsland(stays, full as never)) isl.add(id);
      return local.assemblySolve<SolveResult>(islandAssembly(full as never, isl));
    }, {
      mateId, moves, stays, fixed: (id) => !!instById.get(id)?.fixed,
    }), [instById, asmJson]);

  /** As-built: B's connector is A's, where A is now, in B's own coordinates, so the mate holds the parts where they are. */
  function asBuiltPick(pa: DraftPick, pb: DraftPick): DraftPick {
    const ta = instById.get(pa.instance)?.transform ?? IDENT;
    const tb = instById.get(pb.instance)?.transform ?? IDENT;
    const inv = invertRigid(tb);
    const o = transformPoint(inv, applyM(ta, pa.frame.origin));
    const x = rotateM(inv, rotateM(ta, pa.frame.x));
    const z = rotateM(inv, rotateM(ta, pa.frame.z));
    return { instance: pb.instance, ref: pb.ref, type: pb.type, frame: { origin: o, x, z } };
  }
  const draftParts = useMemo(() => {
    if (!draft?.picks[0] || !draft.picks[1]) return null;
    const [pa0, pb0] = draft.picks as [DraftPick, DraftPick];
    // As-built, Flip reverses the joint's axis (which way is positive) and never moves a part: both connectors turn together.
    const pa = draft.asBuilt && draft.flip && !pa0.connectorId
      ? { ...pa0, frame: { ...pa0.frame, z: [-pa0.frame.z[0], -pa0.frame.z[1], -pa0.frame.z[2]] as Vec3 }, attach: pa0.attach ? { ...pa0.attach, flip: !pa0.attach.flip || undefined } : undefined }
      : pa0;
    const pb = draft.asBuilt && !pb0.connectorId ? asBuiltPick(pa, pb0) : pb0;
    const ca: Connector = { id: pa.connectorId ?? "dt-draft-a", instance: pa.instance, origin: pa.frame.origin, x_axis: pa.frame.x, z_axis: pa.frame.z };
    const cb: Connector = { id: pb.connectorId ?? "dt-draft-b", instance: pb.instance, origin: pb.frame.origin, x_axis: pb.frame.x, z_axis: pb.frame.z };
    const old = draft.editing ? mates.find((m) => m.id === draft.editing) : undefined;
    const rotOff: Vec3 = [draft.rotation[0], draft.rotation[1], draft.kind === "angle" ? draft.rotation[2] : 0];
    const hasRotOff = !draft.asBuilt && rotOff.some((v) => v !== 0);
    const mate: Mate = {
      id: draft.editing ?? "dt-draft-mate", name: draft.name, kind: draft.kind, a: ca.id, b: cb.id,
      offset: draft.asBuilt ? [0, 0, 0] : [draft.offset[0], draft.offset[1], draft.offset[2]],
      angle_offset: draft.asBuilt ? 0 : (draft.kind === "angle" ? draft.targetAngle : draft.rotation[2]),
      ...(hasRotOff ? { rotation_offset: rotOff } : {}),
      flip: draft.asBuilt ? false : draft.flip, limits: limitsMapToList(draft.kind, draft.limits, old?.limits ?? []), suppressed: false,
    };
    return { ca, cb, mate, pa, pb };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, mates, instances]);

  const preview = useMemo((): { result: MateResultView; transforms: Record<string, M16> | null; moving: string | null } | null => {
    if (!draft) return null;
    if (!draftParts) {
      return { result: { state: "picking", prompt: draft.picks[0] ? "Now pick where it attaches: a face or edge on the part that stays." : "Pick a face or edge on the part that moves." }, transforms: null, moving: null };
    }
    const { ca, cb, mate } = draftParts;
    const ia = instById.get(ca.instance);
    const ib = instById.get(cb.instance);
    if (ia?.fixed && ib?.fixed) {
      return {
        result: {
          state: "error", message: `${displayName(ia.name)} and ${displayName(ib.name)} are both fixed, so neither can move to meet this mate.`,
          fix: readOnly ? undefined : { label: `Unfix ${displayName(ia.name)}`, run: () => set([entry("instances", ia.id, { ...ia, fixed: false })]) },
        },
        transforms: null, moving: null,
      };
    }
    const conns = { ...connectors, [ca.id]: ca, [cb.id]: cb };
    const list = mates.filter((m) => m.id !== mate.id).concat(mate);
    let r: SolveResult;
    try {
      r = solveDraft(Object.values(conns), list, mate.id, ca.instance, cb.instance);
    } catch (e) {
      return { result: { state: "error", message: `This mate could not be solved: ${String((e as Error).message ?? e).replace(/^Error:\s*/, "")}` }, transforms: null, moving: null };
    }
    const mr = r.mates.find((m) => m.id === mate.id);
    const moved = instances.filter((i) => r.transforms[i.id] && !sameTransform(r.transforms[i.id], i.transform, 1e-6));
    const moving = moved.find((i) => i.id === ca.instance) ?? moved.find((i) => i.id === cb.instance) ?? moved[0];
    const info = mateKindInfo(draft.kind);
    if (mr?.status === "invalid") {
      return { result: { state: "error", message: mr.message ? plainSolverMessage(mr.message) : "The picks do not make a valid mate. Pick other faces." }, transforms: null, moving: null };
    }
    if (mr?.status === "unsatisfied" || r.status === "conflicting") {
      const held = [ia, ib].find((i) => i && !i.fixed);
      // Automatically find the strongest relaxed mate kind that solves cleanly without conflict.
      let fix: { label: string; run: () => void } | undefined;
      if (!readOnly) {
        for (const relaxed of RELAX_ORDER[draft.kind] ?? []) {
          try {
            const trialMate: Mate = { ...mate, kind: relaxed, limits: [] };
            const trialList = mates.filter((m) => m.id !== mate.id).concat(trialMate);
            const tr = solveDraft(Object.values(conns), trialList, mate.id, ca.instance, cb.instance);
            const tmr = tr.mates.find((m) => m.id === mate.id);
            if (tr.status !== "conflicting" && tmr && tmr.status !== "unsatisfied" && tmr.status !== "invalid") {
              fix = {
                label: `Switch to ${mateKindInfo(relaxed).label}`,
                run: () => setDraft((d) => (d ? { ...d, kind: relaxed, kindChosen: true, guessed: null, name: d.nameEdited || d.editing ? d.name : defaultName(relaxed) } : d)),
              };
              break;
            }
          } catch {
            // Try next relaxed kind.
          }
        }
      }
      return {
        result: {
          state: "error",
          message: `${held ? displayName(held.name) : "The part"} is held by its other mates, so a ${info.label.toLowerCase()} mate here cannot be met. Try another type, or suppress the mate that holds it.`,
          fix,
        },
        transforms: null, moving: null,
      };
    }
    const movingName = moving ? displayName(moving.name) : null;
    const dof = moving ? r.instance_dof?.[moving.id] : undefined;
    const result: MateResultView = mr?.status === "redundant"
      ? { state: "warning", free: info.free, moving: movingName, message: " Other mates already hold these parts this way." }
      : { state: "ok", free: info.free, moving: movingName, instanceDof: dof };
    return { result, transforms: moved.length ? Object.fromEntries(moved.map((i) => [i.id, r.transforms[i.id]])) : null, moving: moving?.id ?? null };
  }, [draft, draftParts, instances, connectors, mates, solveDraft, readOnly, set]);

  const [autoMate, setAutoMate] = useState<{
    proposals: AutoMateProposal[];
    accepted: Set<string>;
    kindOverrides: Record<string, MateKind>;
    scope: "selected" | "all";
    maxGapMm: number;
    asBuilt: boolean;
    hover: string | null;
    previewId: string | null;
  } | null>(null);

  const autoMatePreviewTransforms = useMemo((): Record<string, M16> | null => {
    if (!autoMate?.previewId) return null;
    const m = autoMate.proposals.find((x) => x.id === autoMate.previewId);
    if (!m) return null;
    const kind = autoMate.kindOverrides[m.id] ?? m.kind;
    const ca: Connector = { id: "dt-am-a", instance: m.a.instance, origin: m.a.frame.origin, x_axis: m.a.frame.x, z_axis: m.a.frame.z };
    const cb: Connector = { id: "dt-am-b", instance: m.b.instance, origin: m.b.frame.origin, x_axis: m.b.frame.x, z_axis: m.b.frame.z };
    const mate: Mate = { id: "dt-am-m", name: m.name, kind, a: ca.id, b: cb.id, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false };
    try {
      const r = solveDraft(Object.values({ ...connectors, [ca.id]: ca, [cb.id]: cb }), mates.concat(mate), mate.id, ca.instance, cb.instance);
      const moved = instances.filter((i) => r.transforms[i.id] && !sameTransform(r.transforms[i.id], i.transform, 1e-6));
      return moved.length ? Object.fromEntries(moved.map((i) => [i.id, r.transforms[i.id]])) : null;
    } catch {
      return null;
    }
  }, [autoMate, connectors, mates, instances, solveDraft]);

  const committedPose = useCallback((id: string) => instById.get(id)?.transform, [instances]);
  const animated = usePoseAnimation(preview?.transforms ?? autoMatePreviewTransforms ?? null, committedPose);

  // ------------------------------------------------------------- landing preview of the candidate under the cursor
  // With the other pick set, the face under the cursor is solved as a draft mate and the parts it would move are
  // ghosted at the result. The solids stay put, so the face about to be clicked does not slide out from under the cursor.
  const candidate = draft && draft.active != null && hoverFace?.valid && !draft.picks.some((p) => p?.ref === hoverFace.ref) ? hoverFace : null;
  const landing = useMemo((): { ghost: Record<string, M16> | null; blocked: boolean; picks: [DraftPick, DraftPick] | null } => {
    const none = { ghost: null, blocked: false, picks: null };
    if (!draft || draft.active == null || !candidate || explode) return none;
    const picks = [...draft.picks] as [DraftPick | null, DraftPick | null];
    picks[draft.active] = { instance: candidate.instance, ref: candidate.ref, type: candidate.type, frame: candidate.frame, snap: candidate.snap };
    const [pa0, pb0] = picks;
    if (!pa0 || !pb0) return none;
    const pa = draft.asBuilt && draft.flip && !pa0.connectorId
      ? { ...pa0, frame: { ...pa0.frame, z: [-pa0.frame.z[0], -pa0.frame.z[1], -pa0.frame.z[2]] as Vec3 } }
      : pa0;
    const pb = draft.asBuilt && !pb0.connectorId ? asBuiltPick(pa, pb0) : pb0;
    const ca: Connector = { id: pa.connectorId ?? "dt-ghost-a", instance: pa.instance, origin: pa.frame.origin, x_axis: pa.frame.x, z_axis: pa.frame.z };
    const cb: Connector = { id: pb.connectorId ?? "dt-ghost-b", instance: pb.instance, origin: pb.frame.origin, x_axis: pb.frame.x, z_axis: pb.frame.z };
    const old = draft.editing ? mates.find((m) => m.id === draft.editing) : undefined;
    const rotOff: Vec3 = [draft.rotation[0], draft.rotation[1], draft.kind === "angle" ? draft.rotation[2] : 0];
    const hasRotOff = !draft.asBuilt && rotOff.some((v) => v !== 0);
    const mate: Mate = {
      id: "dt-ghost-mate", name: "Preview", kind: draft.kind, a: ca.id, b: cb.id,
      offset: draft.asBuilt ? [0, 0, 0] : [draft.offset[0], draft.offset[1], draft.offset[2]],
      angle_offset: draft.asBuilt ? 0 : (draft.kind === "angle" ? draft.targetAngle : draft.rotation[2]),
      ...(hasRotOff ? { rotation_offset: rotOff } : {}),
      flip: draft.asBuilt ? false : draft.flip, limits: old?.limits ?? [], suppressed: false,
    };
    try {
      const r = solveDraft(Object.values({ ...connectors, [ca.id]: ca, [cb.id]: cb }), mates.filter((m) => m.id !== draft.editing).concat(mate), mate.id, pa.instance, pb.instance);
      const st = r.mates.find((m) => m.id === mate.id)?.status;
      if (r.error || r.status === "conflicting" || st === "unsatisfied" || st === "invalid") return { ghost: null, blocked: true, picks: null };
      const moved = instances.filter((i) => r.transforms[i.id] && transformsDiffer(r.transforms[i.id], i.transform));
      return { ghost: moved.length ? Object.fromEntries(moved.map((i) => [i.id, r.transforms[i.id]])) : null, blocked: false, picks: [pa, pb] };
    } catch {
      return { ghost: null, blocked: true, picks: null };
    }
  }, [draft, candidate, explode, mates, connectors, instances, solveDraft]);

  // ------------------------------------------------------------- what is drawn
  const poseOf = useCallback((inst: Instance): M16 => motion?.[inst.id] ?? animated?.[inst.id] ?? exploded?.[inst.id] ?? inst.transform, [motion, animated, exploded]);
  const poseOfId = (id: string): M16 => {
    const inst = instById.get(id);
    return inst ? poseOf(inst) : IDENT;
  };
  const props = useMemo(() => partProperties(doc), [doc]);
  // Screws, nuts, spacers: they ride on links, and the DOF and "links can move" counts leave them out (R5F-30).
  const hardwareIds = useMemo(() => new Set(instances.filter((i) => isHardwareInstance(doc, i, props[bomPartKey(i.source as never)])).map((i) => i.id)), [instances, doc, props]);
  // Cache each instance's world box by `(body, transform)` so progressive part
  // loads do not re-transform every vertex of all 500+ already-loaded instances.
  const worldBoxCache = useRef(new Map<string, { body: RegenBody; transform: M16; box: string | null }>());
  const worldBoxes = useMemo(() => {
    const out: Record<string, string> = {};
    const cache = worldBoxCache.current;
    const seen = new Set<string>();
    // What the view draws: a sub-assembly without the children hidden in this use of it.
    for (const inst of instances) {
      seen.add(inst.id);
      const b = drawnBodyOf(inst);
      if (!b || !b.positions.length) {
        cache.delete(inst.id);
        continue;
      }
      const hit = cache.get(inst.id);
      if (hit && hit.body === b && hit.transform === inst.transform) {
        if (hit.box) out[inst.id] = hit.box;
        continue;
      }
      const box = boxOf(b.positions, inst.transform);
      const encoded = box ? [...box.min, ...box.max].map((v) => Math.round(v * 100) / 100).join(",") : null;
      cache.set(inst.id, { body: b, transform: inst.transform, box: encoded });
      if (encoded) out[inst.id] = encoded;
    }
    for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instances, parts, drawnBodies]);
  // Faces and edges keep their topology refs, prefixed with the instance so picks say which copy they are on.
  // Cached per `(inst.id, body)` so arriving parts preserve the exact array references and `sameGeometry` skips GPU rebuilds.
  const shapeCache = useRef(new Map<string, { body: RegenBody; shape: Pick<ViewBody, "faces" | "edges"> }>());
  const shapes = useMemo(() => {
    const out = new Map<string, Pick<ViewBody, "faces" | "edges">>();
    const cache = shapeCache.current;
    const seen = new Set<string>();
    for (const inst of viewInstances) {
      seen.add(inst.id);
      const b = drawnBodyOf(inst);
      if (!b) {
        cache.delete(inst.id);
        continue;
      }
      const hit = cache.get(inst.id);
      if (hit && hit.body === b) {
        out.set(inst.id, hit.shape);
        continue;
      }
      const shape: Pick<ViewBody, "faces" | "edges"> = {
        faces: b.faces?.map((f) => ({ ...f, ref: `${inst.id}/${f.ref}` })),
        edges: b.edges?.map((e) => ({ ref: `${inst.id}/${e.ref}`, points: e.points })),
      };
      cache.set(inst.id, { body: b, shape });
      out.set(inst.id, shape);
    }
    for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parts, drawnBodies, viewInstances.map((i) => `${i.id}:${srcKey(i.source)}:${i.source.part}:${(i.hidden_children ?? []).join(",")}`).join("|")]);
  // Transparency (appearance/useAppearance.tsx): the right-click Appearance menu and its dock panel.
  const appearance = useAppearance({
    noun: "instance", readOnly, selected: [...selected],
    items: instances.map((i) => ({ id: i.id, name: displayName(i.name), group: `${srcKey(i.source)}/${i.source.part}/${i.source.configuration ?? ""}`, visible: !i.hidden && !i.suppressed, opacity: opacityOf(i) })),
    commit(ids, opacity, label) {
      const raw = ((doc.tabs[tabId]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.instances ?? {}) as Record<string, unknown>;
      const op = readOnly ? null : opacityOp(tabId, "instances", raw, ids, opacity);
      if (op) session.apply(op as Op, { label });
    },
  });
  /** An instance's look with its display opacity (or the one being dragged in the Appearance panel). */
  const withInstanceOpacity = (inst: Instance, a: Appearance): Appearance => {
    const o = appearance.preview?.[inst.id] ?? opacityOf(inst);
    return o < 1 ? { ...a, opacity: o } : a;
  };
  /** The part's name as its Component shows it (a renamed part keeps its new name); else the instance's. */
  const partNameOf = (inst: Instance, body: RegenBody): string => {
    if (isLinked(inst.source) || inst.source.version !== undefined) return displayName(inst.name);
    const tab = doc.tabs[inst.source.tab];
    const parts = tab?.kind.type === "part_studio" ? tab.kind.collections?.[PARTS_COLLECTION] : undefined;
    return displayPartName(body.name, parsePartProps(parts?.[inst.source.part])) || displayName(inst.name);
  };
  const partFiles = (list: readonly Instance[]) => assemblyPartFiles(list, bodyOf, partNameOf, (i) => srcKey(i.source));
  /** How `inst` draws, or the part `src` inside it (a sub-assembly's): the part's own look, the instance's review tint, link tint and opacity. */
  const appearanceOf = (inst: Instance, k: number, color?: readonly number[] | null, src: PartSource = inst.source): Appearance => withInstanceOpacity(inst, baseAppearanceOf(inst, k, color, src));
  const baseAppearanceOf = (inst: Instance, k: number, color: readonly number[] | null | undefined, src: PartSource): Appearance => {
    // While links are reviewed, each proposed link shows in its own tint and the rest is grey.
    if (review?.proposal) {
      const l = reviewLinkOf.get(inst.id);
      return { preset: "cad-satin", tint: l == null ? [0.55, 0.56, 0.58] : LINK_TINTS[l % LINK_TINTS.length] };
    }
    const link = colourByLink && !colourByInstance ? groupOf.get(inst.id) : undefined;
    if (link) return { preset: "cad-satin", tint: LINK_TINTS[groups.indexOf(link) % LINK_TINTS.length] };
    // Each part keeps its own look, by its own source however deep it sits: its BOM material, else the material and
    // colour set on it in its Component, drawn as that Component draws it, else the colour its file gave it
    // (imports), else CAD satin (plan 4.9 task 10). Tints are an opt-in.
    if (!colourByInstance) return sourceLook(doc, props, src, color);
    const material = props[bomPartKey(src as never)]?.material as string | undefined;
    return { preset: presetFor(material) ?? "cad-satin", tint: INSTANCE_TINTS[k % INSTANCE_TINTS.length] };
  };
  const matrixCache = useRef(new WeakMap<M16, Float32Array>());
  const cachedViewMatrix = (m: M16): Float32Array => {
    let f = matrixCache.current.get(m);
    if (!f) {
      f = toViewMatrix(m);
      matrixCache.current.set(m, f);
    }
    return f;
  };
  const bodies: ViewBody[] = useMemo(() => {
    const out: ViewBody[] = [];
    viewInstances.forEach((inst, k) => {
      if (inst.suppressed || inst.hidden) return;
      // While a preview swaps a part, its old shape stays as a faint outline so the change reads at a glance.
      const was = previewParts?.[inst.id] ? instances[k] : undefined;
      const old = was && !was.suppressed && !was.hidden ? drawnBodyOf(was) : undefined;
      if (old && was) out.push({ id: `${inst.id}#was`, name: displayName(inst.name), positions: old.positions, normals: old.normals, indices: old.indices, geometryKey: `${srcKey(was.source)}/${was.source.part}`, kind: old.kind, matrix: cachedViewMatrix(poseOf(inst)), ghost: true, role: "preview-remove" });
      const pose = poseOf(inst);
      // A sub-assembly, part by part: each its own body in its own look, answering to the instance (ViewBody owner).
      const subParts = subDraws.out.get(inst.id);
      if (subParts) {
        const ghostPose = !motion && landing.ghost?.[inst.id];
        const showGhost = ghostPose && transformsDiffer(ghostPose, pose) ? ghostPose : null;
        const label = displayName(inst.name);
        for (const d of subParts) {
          const look = {
            positions: d.body.positions, normals: d.body.normals, indices: d.body.indices, kind: d.body.kind,
            geometryKey: `${srcKey(d.leaf.source as PartSource)}/${d.leaf.source.part}`, appearance: appearanceOf(inst, k, d.body.color, d.leaf.source as PartSource),
          };
          out.push({ id: d.leaf.id, owner: inst.id, name: label, ...look, faces: d.faces, edges: d.edges, matrix: toViewMatrix(leafPose(pose, d.leaf)) });
          if (showGhost) out.push({ id: `${d.leaf.id}#ghost`, name: label, ...look, matrix: toViewMatrix(leafPose(showGhost, d.leaf)), ghost: true, role: "preview-add" });
        }
        return;
      }
      const b = drawnBodyOf(inst);
      if (!b) return;
      const hiddenKids = inst.kind === "assembly" && inst.hidden_children?.length ? `~${inst.hidden_children.join(",")}` : "";
      const look = { ...(b.hash ? { hash: b.hash } : {}), positions: b.positions, normals: b.normals, indices: b.indices, geometryKey: `${srcKey(inst.source)}/${inst.source.part}${hiddenKids}`, appearance: appearanceOf(inst, k, b.color), kind: b.kind };
      out.push({ id: inst.id, name: displayName(inst.name), ...look, ...shapes.get(inst.id), matrix: cachedViewMatrix(pose) });
      // Where the part will land if the candidate under the cursor is picked. No faces or edges: it is never picked or highlighted.
      const ghost = !motion && landing.ghost?.[inst.id];
      if (ghost && transformsDiffer(ghost, pose)) out.push({ id: `${inst.id}#ghost`, name: displayName(inst.name), ...look, matrix: cachedViewMatrix(ghost), ghost: true, role: "preview-add" });
    });
    return followerView ? [...out, ...followerView] : out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewInstances, instances, previewParts, parts, drawnBodies, subDraws, shapes, poseOf, props, colourByInstance, landing.ghost, motion, review, reviewLinkOf, colourByLink, groupOf, groups, followerView, appearance.preview]);
  // Ghosts and the teleop follower are drawn, never picked.
  const pickModel = useMemo(() => (bodies.some((b) => b.ghost || b.id.startsWith("teleop:")) ? bodies.filter((b) => !b.ghost && !b.id.startsWith("teleop:")) : null), [bodies]);

  /** A connector's frame in the world, as the instance is drawn now. */
  const worldFrame = (instanceId: string, f: { origin: Vec3; x: Vec3; z: Vec3 }) => {
    const inst = instById.get(instanceId);
    const m = inst ? poseOf(inst) : IDENT;
    return { origin: applyM(m, f.origin), x: rotateM(m, f.x), z: rotateM(m, f.z) };
  };
  const connectorFrame = (c: Connector) => ({ origin: c.origin, x: c.x_axis, z: c.z_axis });

  // ------------------------------------------------------------- insert
  const partTabs = useMemo(() => orderedTabs(doc).filter((t) => t.kind.type === "part_studio"), [doc]);
  const framing = useRef<string | null>(null);
  const insert = (tabRef: string, part: string, name: string) => {
    const id = newId("i");
    const body = parts[tabRef]?.bodies.find((b) => b.id === part);
    const own = body ? boxOf(body.positions, IDENT) : null;
    let all: Box | null = null;
    for (const inst of instances) {
      // A copy whose geometry is still loading takes the room of the part being inserted when it is the same part, so the two never overlap.
      const same = srcKey(inst.source) === tabRef && inst.source.part === part;
      const b = inst.suppressed ? undefined : bodyOf(inst) ?? (same ? body : undefined);
      if (b) all = boxOf(b.positions, inst.transform, all);
    }
    const nm = copyName(name, instances.map((i) => i.name));
    framing.current = id;
    const ok = set([entry("instances", id, { id, name: nm, kind: "part", source: { document: doc.id, tab: tabRef, part }, transform: insertPlacement(own, all), fixed: instances.length === 0, suppressed: false, hidden: false })]);
    if (ok) {
      setSelected(new Set([id]));
      toast({ title: `Inserted ${nm}`, description: own ? `Size ${formatSize(boxSize(own), units)}${instances.length === 0 ? " · fixed in place, so other parts mate to it" : ""}` : undefined });
    }
  };
  /**
   * Inserts the assembly `source` as a sub-assembly: refused (with the chain of names) when it would contain this
   * assembly, placed beside what is there, one SetEntry under instances (merges as one entity).
   */
  const insertSubassembly = async (source: SourceRef, name: string): Promise<boolean> => {
    if (readOnly) return false;
    const problem = await insertProblem({ document: doc.id, tab: tabId, name: tab?.name ?? "This assembly" }, source, readAsm);
    if (problem) {
      toast({ tone: "danger", title: `Can't insert ${name}`, description: problem });
      return false;
    }
    const all0 = live.current.instances;
    // Its size, from its children as they are built now (the parts load once and stay cached), places it beside the rest.
    let own: Box | null = null;
    const exp = await expandSubassembly(source, readAsm);
    if (exp.ok) {
      const leaves = await Promise.all(exp.leaves.map(async (leaf): Promise<LoadedLeaf> => {
        const r = await (isLinkedRef(leaf.source) ? loadLinked(leaf.source as PartSource) : regenFor(leaf.source.tab, leaf.source.configuration ?? null)).catch(() => null);
        return { leaf, body: r?.bodies.find((b) => b.id === leaf.source.part) ?? null };
      }));
      const merged = mergeSubassembly(exp.name, leaves);
      own = merged.positions.length ? boxOf(merged.positions, IDENT) : null;
    }
    let all: Box | null = null;
    for (const inst of all0) {
      const b = inst.suppressed ? undefined : live.current.bodyOf(inst);
      if (b) all = boxOf(b.positions, inst.transform, all);
    }
    const id = newId("i");
    const nm = copyName(name, all0.map((i) => i.name));
    framing.current = id;
    const ok = set([entry("instances", id, subassemblyInstance(id, nm, source, insertPlacement(own, all), all0.length === 0))]);
    if (ok) {
      setSelected(new Set([id]));
      toast({ title: `Inserted ${nm}`, description: `A sub-assembly, moved as one body${isLinkedRef(source) ? `, from ${source.document_name ?? "another document"}` : ""}. Mate it by its faces or its parts' connectors.` });
    }
    return !!ok;
  };
  /** Other assembly tabs of this document, and why each can't go in (it contains this one). */
  const [subChoices, setSubChoices] = useState<{ id: string; name: string; reason: string | null }[]>([]);
  const asmTabsKey = useMemo(
    () => orderedTabs(doc).filter((t) => t.kind.type === "assembly" && t.id !== tabId).map((t) => `${t.id}:${t.name}`).join("|"),
    [doc, tabId],
  );
  useEffect(() => {
    if (!insertOpen) return;
    let alive = true;
    void Promise.all(orderedTabs(session.doc()).filter((t) => t.kind.type === "assembly" && t.id !== tabId).map(async (t) => ({
      id: t.id, name: t.name, reason: await insertProblem({ document: doc.id, tab: tabId, name: tab?.name ?? "This assembly" }, { document: doc.id, tab: t.id }, readAsm),
    }))).then((r) => alive && setSubChoices(r));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insertOpen, asmTabsKey]);
  // ------------------------------------------------------------- insert sources (insertSources.ts): the standard parts library
  const live = useRef({ instances, parts, selected, set, setPoses, doc, bodyOf, insertSubassembly });
  live.current = { instances, parts, selected, set, setPoses, doc, bodyOf, insertSubassembly };
  const insertCtx = useMemo((): AssemblyInsertContext => {
    const bodyIn = (inst: Instance) => live.current.parts[srcKey(inst.source)]?.bodies.find((x) => x.id === inst.source.part);
    return {
      docId: doc.id, tabId, readOnlyReason: readOnly ? READ_ONLY : null,
      instances: () => live.current.instances,
      geometry: (id) => {
        const inst = live.current.instances.find((i) => i.id === id);
        const body = inst && bodyIn(inst);
        return inst && body ? { body, holes: live.current.parts[srcKey(inst.source)]?.holes ?? [] } : null;
      },
      featureName: (t, f) => {
        const k = live.current.doc.tabs[t]?.kind;
        return (k?.type === "part_studio" && k.features[f]?.name) || f;
      },
      placement: (own) => {
        let all: Box | null = null;
        for (const inst of live.current.instances) {
          const b = inst.suppressed ? undefined : bodyIn(inst);
          if (b) all = boxOf(b.positions, inst.transform, all);
        }
        return insertPlacement(own, all);
      },
      selection: () => [...live.current.selected],
      insertSubassembly: (source, name) => live.current.insertSubassembly(source, name),
      commit: (ops, select) => {
        if (!live.current.set(ops)) return false;
        if (select?.length) {
          setSelected(new Set(select));
          framing.current = select[0];
        }
        return true;
      },
    };
  }, [doc.id, tabId, readOnly]);
  useEffect(() => {
    const detach = insertSources().map((s) => s.attach?.(insertCtx));
    return () => detach.forEach((d) => d?.());
  }, [insertCtx]);
  // A new instance stays in view (DT-5), and so does an exploded view shown from the Explode panel: the view refits
  // only when a part would be off screen ("*" checks every part, at the pose it is drawn in).
  useEffect(() => {
    const id = framing.current;
    const ov = viewport.current?.overlay();
    if (!id || !ov) return;
    let box: Box | null = null;
    if (id === "*") {
      for (const inst of instances) {
        const b = inst.hidden || inst.suppressed ? undefined : bodyOf(inst);
        if (b) box = boxOf(b.positions, poseOf(inst), box);
      }
    } else {
      const inst = instById.get(id);
      const b = bodyOf(inst);
      if (!inst || !b) return;
      box = boxOf(b.positions, inst.transform);
    }
    framing.current = null;
    if (!box) return;
    const w = ov.dom.clientWidth, h = ov.dom.clientHeight;
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]] as Vec3);
    const off = corners.some((c) => {
      const p = ov.project(c);
      return !p.visible || p.x < 8 || p.y < 8 || p.x > w - 8 || p.y > h - 8;
    });
    if (off) viewport.current?.fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodies]);

  // ------------------------------------------------------------- mate tool
  const defaultName = (kind: MateKind) => `${mateKindInfo(kind).label} ${mates.length + 1}`;
  /** A whole part as a pick: its main axis when it is round (a servo horn), else its centre. */
  const axisPick = (inst: Instance): DraftPick | null => {
    const b = bodyOf(inst);
    const ax = b ? partAxis(b) : null;
    return ax ? { instance: inst.id, ref: `${inst.id}/${ax.ref}`, type: "cylinder", frame: ax.frame, attach: { ref: ax.ref } } : null;
  };
  const wholePartPick = (inst: Instance): DraftPick | null => {
    const ax = axisPick(inst);
    if (ax) return ax;
    const b = bodyOf(inst);
    const box = b ? boxOf(b.positions, IDENT) : null;
    if (!box) return null;
    const c: Vec3 = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2) as Vec3;
    return { instance: inst.id, ref: `body:${inst.id}`, frame: { origin: c, x: [1, 0, 0], z: [0, 0, 1] } };
  };
  /** A row clicked in the Instances list while the mate dialog waits for a pick fills that pick with the whole part. */
  const pickFromList = (inst: Instance) => {
    if (!draft || draft.active == null) return false;
    const other = draft.picks[draft.active ? 0 : 1];
    if (other?.instance === inst.id) {
      toast({ tone: "warning", title: "Pick another part", description: "A mate joins two different parts." });
      return true;
    }
    const pick = wholePartPick(inst);
    if (!pick) return true;
    const slot = draft.active;
    setDraft((d) => {
      if (!d) return d;
      const picks: [DraftPick | null, DraftPick | null] = slot === 0 ? [pick, d.picks[1]] : [d.picks[0], pick];
      return { ...d, picks, active: !picks[0] ? 0 : !picks[1] ? 1 : null };
    });
    return true;
  };
  const startMate = (kind: MateKind = lastKind, first?: DraftPick | null, asBuiltNow?: boolean) => {
    if (readOnly) return;
    setMeasuring(false);
    setMeasureRefs([]);
    setMeasureHover(null);
    setMode("select");
    setSelected(new Set());
    setSelectedMate(null);
    // "Add joint on its axis" keeps the parts where they are (as-built); Add mate moves the first pick to meet the
    // second (solveDraft), unless the user ticked "Keep the parts where they are" last time.
    const asBuilt = asBuiltNow ?? asBuiltPref ?? false;
    setDraft({
      editing: null, kind, kindChosen: kind !== lastKind, guessed: null, name: defaultName(kind), nameEdited: false, flip: false, offset: [0, 0, 0], rotation: [0, 0, 0], targetAngle: 0, picks: [first ?? null, null],
      active: first ? 1 : 0, asBuilt, limits: {},
    });
  };
  const editMate = (id: string) => {
    const m = mates.find((x) => x.id === id);
    const a = m && connectors[m.a];
    const b = m && connectors[m.b];
    if (!m || !a || !b || readOnly) return;
    setMode("select");
    setSelected(new Set());
    setSelectedMate(id);
    const pick = (c: Connector): DraftPick => ({ instance: c.instance, ref: `connector:${c.id}`, frame: connectorFrame(c), connectorId: c.id });
    const limMap: LimitsMap = {};
    for (const l of m.limits ?? []) limMap[l.dof] = { min: l.min ?? null, max: l.max ?? null };
    const rz = m.kind === "angle" ? (m.rotation_offset?.[2] ?? 0) : (m.angle_offset ?? 0) + (m.rotation_offset?.[2] ?? 0);
    setDraft({
      editing: id, kind: m.kind, kindChosen: true, guessed: null, name: m.name, nameEdited: true, flip: m.flip,
      offset: [m.offset[0] ?? 0, m.offset[1] ?? 0, m.offset[2] ?? 0],
      rotation: [m.rotation_offset?.[0] ?? 0, m.rotation_offset?.[1] ?? 0, rz],
      targetAngle: m.kind === "angle" ? (m.angle_offset ?? 0) : 0,
      picks: [pick(a), pick(b)],
      active: null, asBuilt: false, limits: limMap,
    });
  };
  const cancelMate = () => {
    setDraft(null);
    setHoverFace(null);
    setChipHover(null);
  };
  const updateDraft = (patch: Partial<MateDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const chooseKind = (kind: MateKind) =>
    setDraft((d) => (d ? { ...d, kind, kindChosen: true, guessed: null, name: d.nameEdited ? d.name : d.editing ? d.name : defaultName(kind) } : d));

  /**
   * A face or edge under the cursor as a pick, with its implicit connector.
   * On a face it snaps to the face center (on the axis for round faces), or to
   * an edge midpoint, a corner or a circle center when the cursor comes within
   * about 32 px of one. On an edge it sits at a circle's centre or the middle
   * of a straight edge. B's connector faces the other way, so flat faces meet
   * face to face.
   */
  const faceHit = (hit: PickHit | null, slot: 0 | 1): HoverFace | null => {
    if (!hit?.body || (hit.kind !== "face" && hit.kind !== "edge")) return null;
    const inst = instById.get(hit.body);
    const body = bodyOf(inst);
    if (!inst || !body) return null;
    const local = hit.ref.slice(hit.body.length + 1);
    let c: { origin: Vec3; x: Vec3; z: Vec3 };
    let type: string | undefined;
    let snap: SnapKind | undefined;
    let snapInfo: { snap?: SnapKind; edge?: string; end?: 0 | 1 } | undefined;
    let turned = false;
    if (hit.kind === "face") {
      const fi = faceOf(body, local);
      if (!fi) return null;
      // Edges are in part coordinates; the hit is in the assembly. The tolerance shrinks in millimetres as you zoom in.
      const tol = (viewport.current?.overlay()?.worldPerPixel() ?? 0.3) * 32;
      const snapped = snapConnector(fi, body.edges ?? [], worldToPart(hit.point, poseOf(inst)), tol);
      c = snapped?.frame ?? connectorOnFace(fi);
      snap = snapped?.snap;
      snapInfo = snapped ?? undefined;
      type = fi.type;
    } else {
      const e = body.edges?.find((x) => x.ref === local);
      const ce = e ? connectorOnEdge(e.points) : null;
      if (!ce) return null;
      type = ce.circular ? "circle" : "line";
      // An edge has no outside: its axis points at the viewer, so the part arrives from the side the user sees.
      const cam = viewport.current?.overlay()?.camera();
      let z = ce.z;
      if (cam) {
        const eye = transformPoint(invertRigid(poseOf(inst)), [cam.position.x, cam.position.y, cam.position.z]);
        if (dot(sub(eye, ce.origin), z) < 0) {
          z = [-z[0], -z[1], -z[2]];
          turned = true;
        }
      }
      c = { origin: ce.origin, x: ce.x, z };
    }
    const frame = slot === 1 ? { origin: c.origin, x: c.x, z: [-c.z[0], -c.z[1], -c.z[2]] as Vec3 } : c;
    const other = draft?.picks[slot === 1 ? 0 : 1];
    const attach = attachOf(local, snapInfo, turned !== (slot === 1));
    return { instance: inst.id, ref: hit.ref, type, frame, snap, attach, valid: !other || other.instance !== inst.id };
  };
  /** Which field a canvas pick fills: the active one; with both set, the one on the part that was clicked, else the second. */
  const slotFor = (d: MateDraft, instance: string): 0 | 1 => (d.active != null ? d.active : d.picks[0]?.instance === instance ? 0 : 1);

  const onMatePick = (hit: PickHit | null) => {
    if (!draft) return;
    const slot = slotFor(draft, hit?.body ?? "");
    const h = faceHit(hit, slot);
    if (!h) {
      if (hit?.body && (hit.kind === "face" || hit.kind === "edge") && !hit.body.endsWith("#ghost")) {
        toast({ tone: "warning", title: "That face has no connector", description: "The part is still loading, or this face has no axis to mate to." });
      }
      return;
    }
    if (!h.valid) {
      toast({ tone: "warning", title: "Pick a face on another part", description: "A mate joins two different parts." });
      return;
    }
    const pick: DraftPick = { instance: h.instance, ref: h.ref, type: h.type, frame: h.frame, snap: h.snap, attach: h.attach };
    // The hint named what was under the cursor; the pick may move away (the preview), so it waits for the next move.
    setHoverFace(null);
    setDraft((d) => {
      if (!d) return d;
      const picks: [DraftPick | null, DraftPick | null] = slot === 0 ? [pick, d.picks[1]] : [d.picks[0], pick];
      const active = !picks[0] ? 0 : !picks[1] ? 1 : null;
      // Round picks choose a type that turns, until the user chooses one (UX-C); flat faces suit every type.
      const guess = guessMateKind(pickTypeOf(picks[0]), pickTypeOf(picks[1]));
      const auto = !d.kindChosen && !d.editing && guess?.strong ? guess : null;
      const kind = auto ? auto.kind : d.kind;
      return { ...d, picks, active, kind, guessed: auto ? auto.reason : d.guessed, name: d.nameEdited || d.editing ? d.name : defaultName(kind) };
    });
  };
  const pickTypeOf = (p: DraftPick | null) => (p && !p.connectorId && p.type ? { type: p.type } : null);

  const commitMate = () => {
    if (!draft || !draftParts || !preview || (preview.result.state !== "ok" && preview.result.state !== "warning")) return;
    const { ca, cb, mate, pa, pb } = draftParts;
    const editing = draft.editing;
    const old = editing ? mates.find((m) => m.id === editing) : undefined;
    const ids = { a: draft.picks[0]?.connectorId ?? newId("c"), b: draft.picks[1]?.connectorId ?? newId("c"), mate: editing ?? newId("m") };
    // A connector keeps what it is attached to (F22): a stored one its own record, a new pick the face or edge it came from.
    const withAttach = (c: Connector, p: DraftPick | null | undefined) =>
      p?.connectorId ? { ...storedConnectors[p.connectorId], ...c } : p?.attach ? { ...c, attach: p.attach, ref: p.attach.ref } : c;
    const cA = withAttach({ ...ca, id: ids.a }, pa), cB = withAttach({ ...cb, id: ids.b }, pb);
    // An edit keeps what the dialog does not show (a joint's calibration offset).
    const m: Mate = { ...(old ?? {}), ...mate, id: ids.mate, a: ids.a, b: ids.b, name: draft.name.trim() || defaultName(draft.kind) };
    const moved = Object.entries(preview.transforms ?? {}).flatMap(([id, t]) => {
      const inst = instById.get(id);
      return inst ? [{ inst, t }] : [];
    });
    // Only delete replaced connectors if no other remaining mate references them.
    const connUsedElsewhere = (cid: string, excludeMateId: string) => mates.some((x) => x.id !== excludeMateId && (x.a === cid || x.b === cid));
    const dropOldA = !!old && old.a !== ids.a && old.a !== ids.b && !connUsedElsewhere(old.a, old.id);
    const dropOldB = !!old && old.b !== ids.b && old.b !== ids.a && old.b !== old.a && !connUsedElsewhere(old.b, old.id);
    // The mate and the poses it puts the parts in are one step, so one Undo takes both back.
    const ops = [
      ...(dropOldA ? [entry("connectors", old.a, null)] : []),
      ...(dropOldB ? [entry("connectors", old.b, null)] : []),
      entry("connectors", ids.a, cA),
      entry("connectors", ids.b, cB),
      entry("mates", ids.mate, m),
      ...moved.map(({ inst, t }) => entry("instances", inst.id, { ...inst, transform: t })),
    ];
    if (!set(ops)) return;
    const prevA = draft.picks[0]?.connectorId ? storedConnectors[ids.a] : undefined;
    const prevB = draft.picks[1]?.connectorId ? storedConnectors[ids.b] : undefined;
    const restore = [
      ...(old ? [entry("mates", old.id, old)] : [entry("mates", ids.mate, null)]),
      ...(dropOldA && storedConnectors[old.a] ? [entry("connectors", old.a, storedConnectors[old.a])] : []),
      ...(dropOldB && storedConnectors[old.b] ? [entry("connectors", old.b, storedConnectors[old.b])] : []),
      entry("connectors", ids.a, prevA ?? null),
      ...(ids.b !== ids.a ? [entry("connectors", ids.b, prevB ?? null)] : []),
      ...moved.map(({ inst }) => entry("instances", inst.id, inst)),
    ];
    const label = mateKindInfo(m.kind).label;
    undoToast(`${label} mate ${editing ? "changed" : "added"} · ${nameOf(cA.instance)} ↔ ${nameOf(cB.instance)}`, () => set(restore));
    if (!editing) setLastKind(m.kind);
    setFlash([cA.instance, cB.instance]);
    // The new mate stays selected, so its parts and connectors stay highlighted after the flash.
    setSelectedMate(ids.mate);
    cancelMate();
  };
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(t);
  }, [flash]);

  // ------------------------------------------------------------- canvas picking and hover
  const onPick = (hit: PickHit | null, mods: { shift: boolean; ctrl: boolean }) => {
    if (draft) return onMatePick(hit);
    if (section.pick(hit)) return;
    if (measuring) {
      const ref = normalizeAssemblyPick(hit);
      setMeasureRefs((prev) => nextMeasureRefs(prev, ref, mods.shift || mods.ctrl));
      return;
    }
    setSelectedMate(null);
    if (!hit?.body) {
      if (!mods.shift && !mods.ctrl) setSelected(new Set());
      return;
    }
    const id = hit.body;
    setSelected((s) => {
      if (!mods.shift && !mods.ctrl) return new Set([id]);
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  const onHover = (hit: PickHit | null) => {
    if (draft) {
      const slot = slotFor(draft, hit?.body ?? "");
      const next = hit?.body?.endsWith("#ghost") ? null : faceHit(hit, slot);
      // Sliding across one snap target is still that target: keep the object, so the landing preview is not solved again.
      setHoverFace((h) => {
        if (!h || !next || h.ref !== next.ref || h.snap !== next.snap || h.valid !== next.valid) return next;
        const d = Math.hypot(h.frame.origin[0] - next.frame.origin[0], h.frame.origin[1] - next.frame.origin[1], h.frame.origin[2] - next.frame.origin[2]);
        return d < 0.5 ? h : next;
      });
      setHoverBody(null);
    } else {
      setHoverFace(null);
      if (measuring && !section.picking) {
        setHoverBody(null);
        setSectionHover(null);
        setMeasureHover(normalizeAssemblyPick(hit));
      } else {
        setMeasureHover(null);
        setHoverBody(section.picking ? null : hit?.body ?? null);
        setSectionHover(section.picking && hit?.kind === "face" ? hit.ref : null);
      }
    }
  };
  // Box selection of whole parts: a window takes the parts wholly inside it, a crossing every part it touches (plan 2.6).
  const localBoxes = useMemo(() => {
    const m = new Map<RegenBody, Box | null>();
    return (b: RegenBody) => {
      if (!m.has(b)) m.set(b, boxOf(b.positions, IDENT));
      return m.get(b)!;
    };
  }, [parts]);
  const onBoxSelect = (refs: string[], boxMode: "window" | "crossing", mods: { shift: boolean; ctrl: boolean }, rect?: { left: number; top: number; right: number; bottom: number }) => {
    if (draft || measuring) return;
    const ov = viewport.current?.overlay();
    let ids: string[];
    if (boxMode === "window" && rect && ov) {
      ids = instances.filter((i) => {
        const b = i.hidden || i.suppressed ? undefined : bodyOf(i);
        const box = b ? localBoxes(b) : null;
        if (!box) return false;
        const pose = poseOf(i);
        let cut = 0;
        for (let k = 0; k < 8; k++) {
          const w = applyM(pose, [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]]);
          if (sectionHides(section.view, i.id, w)) cut++;
          const p = ov.project(w);
          if (!p.visible || p.x < rect.left || p.x > rect.right || p.y < rect.top || p.y > rect.bottom) return false;
        }
        // A part the section cuts away entirely shows nothing to select.
        return cut < 8;
      }).map((i) => i.id);
    } else {
      const known = new Set(instances.map((i) => i.id));
      ids = [...new Set(refs.map((r) => r.replace(/^body:/, "").split("/")[0]))].filter((id) => known.has(id));
    }
    setSelectedMate(null);
    setSelected((s) => (mods.shift || mods.ctrl ? new Set([...s, ...ids]) : new Set(ids)));
  };
  const trackPointer = (e: React.PointerEvent) => {
    const r = canvasRef.current?.getBoundingClientRect();
    if (r && draft) setPointer({ x: e.clientX - r.left, y: e.clientY - r.top });
  };

  // ------------------------------------------------------------- drag to move
  // A press on a part becomes a drag once the pointer moves, in select and drag modes alike, so a click still selects.
  // The listener stays up for the life of the canvas: rebinding it when the preview lands would drop the pointer mid-drag.
  const insetsLive = useRef<ReturnType<typeof useDialogInsets>>(undefined);
  // While the tool is dragged with IK (robotTools.tsx), a press on a part is its, not this drag's.
  const ikOn = useRef(false);
  /** Whether moved parts can be slid by the view alone (skipping React renders during pointer drag / mate drive). */
  const slides = (id: string) => !clash?.live && !subDraws.out.has(id);
  const slidesAll = (ids: Iterable<string>) => {
    if (clash?.live) return false;
    for (const id of ids) if (subDraws.out.has(id)) return false;
    return true;
  };
  const dragLive = useRef({ instances, asmJson, set, setPoses, entry, readOnly, mode, mating: !!draft, driving: !!driving, slides, slidesAll, solveStatus: solve?.status ?? null });
  dragLive.current = { instances, asmJson, set, setPoses, entry, readOnly, mode, mating: !!draft, driving: !!driving, slides, slidesAll, solveStatus: solve?.status ?? null };
  const sectionPickingRef = useRef(false);
  const measuringRef = useRef(false);
  useEffect(() => {
    if (!overlay) return;
    const dom = overlay.dom;
    const ray = new THREE.Raycaster();
    const ndc = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const under = (e: PointerEvent): { inst: Instance; point: THREE.Vector3 } | null => {
      const { instances } = dragLive.current;
      // The view's own answer when it has one: it passes through what a section view cuts away, and stops at a filled cut face.
      if (overlay.bodyUnder) {
        const b = overlay.bodyUnder(e);
        const inst = b ? instances.find((i) => i.id === b.body && !i.hidden && !i.suppressed) : undefined;
        return inst && b ? { inst, point: new THREE.Vector3(...b.point) } : null;
      }
      ray.setFromCamera(ndc(e), overlay.camera());
      const meshes: THREE.Object3D[] = [];
      overlay.scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.visible && !o.userData.mateMarker) meshes.push(o);
      });
      for (const h of ray.intersectObjects(meshes, false)) {
        let id: string | undefined;
        for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
          if (typeof o.userData.bodyId === "string") {
            id = o.userData.bodyId;
            break;
          }
        }
        // Ghosts ("<id>#ghost") match no instance, so they are never grabbed.
        const inst = id ? instances.find((i) => i.id === id && !i.hidden && !i.suppressed) : undefined;
        if (inst) return { inst, point: h.point };
      }
      return null;
    };
    // A phone's view has a View button and no orientation gyro: that corner is the parts', like the rest (inGyro).
    const onCube = (e: PointerEvent) => inGyro(dom, e.clientX, e.clientY, insetsLive.current);
    let press: { pointerId: number; x: number; y: number; toggle: boolean; inst: Instance; base: M16; grab: Vec3; plane: THREE.Plane } | null = null;
    type WholeAsm = ReturnType<typeof asmJson>;
    let drag: {
      last: Record<string, M16> | null;
      island: Set<string> | null;
      baseAsm: WholeAsm | null;
      canSlide: boolean;
      wasOk: boolean;
      at: PointerEvent | null;
      frame: number;
      slid?: boolean;
    } | null = null;
    const down = (e: PointerEvent) => {
      const live = dragLive.current;
      if (e.button !== 0 || live.readOnly || live.mating || live.driving || ikOn.current || onCube(e) || overlay.overViewControls?.(e) || sectionPickingRef.current || measuringRef.current) return;
      const hit = under(e);
      if (!hit) return;
      // The camera orbit listens on the same canvas: claiming the press keeps a drag on a part from also spinning the view.
      e.stopPropagation();
      e.preventDefault();
      if (viewport.current) focusViewport(viewport.current);
      const n = new THREE.Vector3();
      overlay.camera().getWorldDirection(n);
      const transform = live.instances.find((i) => i.id === hit.inst.id)?.transform ?? hit.inst.transform;
      press = {
        pointerId: e.pointerId, x: e.clientX, y: e.clientY, toggle: e.shiftKey || e.ctrlKey || e.metaKey, inst: hit.inst,
        // The pose at the press. The drag slides it and does not twist it: a point-only target leaves rotation free and the part tumbles.
        base: transform.slice(),
        grab: transformPoint(invertRigid(transform), [hit.point.x, hit.point.y, hit.point.z]),
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point),
      };
      drag = null;
      dom.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!press) return;
      if (!drag) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) return;
        // A path drive ties parts the mates do not show, so with one the whole assembly is solved as before.
        const whole = dragLive.current.asmJson();
        const island = whole.path_drives.length ? null : dragIsland(press.inst.id, whole as never);
        const baseAsm = island ? (islandAssembly(whole as never, island) as unknown as WholeAsm) : whole;
        // A fixed part is the ground for mates. The drag still places it; the flag is unchanged, so it stays put once released.
        baseAsm.instances = baseAsm.instances.map((i) => (i.id === press!.inst.id && i.fixed ? { ...i, fixed: false } : i));
        const canSlide = !!overlay.place && (island ? dragLive.current.slidesAll(island) : dragLive.current.slidesAll(baseAsm.instances.map((i) => i.id)));
        drag = { last: null, island, baseAsm, canSlide, wasOk: dragLive.current.solveStatus !== "conflicting", at: null, frame: 0 };
        dom.style.cursor = "grabbing";
      }
      // A mouse reports several moves between frames; only the last one is drawn, so only it is solved.
      drag.at = e;
      if (!drag.frame) drag.frame = requestAnimationFrame(step);
    };
    const step = () => {
      if (!press || !drag?.at) return;
      const e = drag.at;
      drag.frame = 0;
      drag.at = null;
      ray.setFromCamera(ndc(e), overlay.camera());
      const p = new THREE.Vector3();
      if (!ray.ray.intersectPlane(press.plane, p)) return;
      try {
        const worldGrab = transformPoint(press.base, press.grab);
        const next = press.base.slice();
        next[3] += p.x - worldGrab[0];
        next[7] += p.y - worldGrab[1];
        next[11] += p.z - worldGrab[2];
        if (drag.island?.size === 1) {
          // Nothing holds the part: it goes where the pointer is, with no solve.
          drag.last = { [press.inst.id]: next };
        } else if (drag.baseAsm) {
          const prev = drag.last;
          const asm = prev
            ? { ...drag.baseAsm, instances: drag.baseAsm.instances.map((i) => (prev[i.id] ? { ...i, transform: prev[i.id] } : i)) }
            : drag.baseAsm;
          const r = local.assemblyDrag<SolveResult>(asm, press.inst.id, { type: "transform", transform: next }, false);
          // Reject a diverged drag step when the assembly started consistent so a drag cannot corrupt valid mates.
          if (drag.wasOk && r.status === "conflicting") return;
          drag.last = { ...drag.last, ...r.transforms };
        }
        // Slide moved meshes directly in Three.js when possible: avoiding a full 1,600-body React/Viewport
        // pass and pausing dense model edges keeps mated drags fluid too.
        if (drag.canSlide && overlay.place && drag.last) {
          const placed: Record<string, Float32Array> = {};
          for (const [id, m] of Object.entries(drag.last)) placed[id] = toViewMatrix(m);
          drag.slid = true;
          overlay.place(placed);
          return;
        }
        setMotion(drag.last);
      } catch {
        /* keep the last pose */
      }
    };
    const up = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.pointerId) return;
      if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
      // The last move may still be waiting for its frame: the part is dropped where the pointer is, not one frame back.
      if (drag?.frame) cancelAnimationFrame(drag.frame);
      if (drag?.at) step();
      const done = drag?.last ?? null;
      const slid = !!drag?.slid;
      const clicked = press;
      press = null;
      drag = null;
      dom.style.cursor = "";
      setMotion(null);
      const live = dragLive.current;
      if (!done) {
        // A click: the press was claimed from the view, so it selects here.
        setSelectedMate(null);
        setSelected((s) => {
          if (!clicked.toggle) return new Set([clicked.inst.id]);
          const n = new Set(s);
          if (n.has(clicked.inst.id)) n.delete(clicked.inst.id);
          else n.add(clicked.inst.id);
          return n;
        });
        return;
      }
      const saved = live.setPoses(Object.fromEntries(live.instances.filter((i) => done[i.id] && !sameTransform(done[i.id], i.transform)).map((i) => [i.id, done[i.id]])), [], DRAG_LABEL);
      // Saved, the body takes its new matrix from the document; otherwise it goes back where it was.
      if (slid && !saved) overlay.place?.(null);
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerup", up);
    dom.addEventListener("pointercancel", up);
    return () => {
      if (drag?.frame) cancelAnimationFrame(drag.frame);
      drag = null;
      press = null;
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerup", up);
      dom.removeEventListener("pointercancel", up);
      dom.style.cursor = "";
    };
  }, [overlay]);

  // ------------------------------------------------------------- driving a mate's value (animate)
  const driveSlidRef = useRef(false);
  const drive = (mate: string, value: number) => {
    try {
      const whole = asmJson();
      const m = mateById.get(mate);
      const ia = m ? connectors[m.a]?.instance : undefined;
      const ib = m ? connectors[m.b]?.instance : undefined;
      // Start the island from a non-fixed endpoint so the walk does not cross through a fixed ground part.
      const seed = ia && !instById.get(ia)?.fixed ? ia : ib && !instById.get(ib)?.fixed ? ib : ia ?? ib;
      const island = seed && !whole.path_drives.length ? dragIsland(seed, whole as never) : null;
      const asm = island ? islandAssembly(whole as never, island) : whole;
      const r = local.assemblyDrive<SolveResult>(asm, [{ mate, value }], false);
      const ids = Object.keys(r.transforms);
      if (overlay?.place && slidesAll(ids)) {
        const placed: Record<string, Float32Array> = {};
        for (const id of ids) placed[id] = toViewMatrix(r.transforms[id]);
        driveSlidRef.current = true;
        overlay.place(placed);
        return;
      }
      setMotion(r.transforms);
    } catch {
      /* out of range: keep the last pose */
    }
  };
  useEffect(() => {
    if (!driving?.playing) return;
    const m = mates.find((x) => x.id === driving.mate);
    if (!m) return;
    const rot = m.kind === "revolute" || m.kind === "pin_slot";
    const span = rot ? 360 : 100;
    let raf = 0;
    const t0 = performance.now();
    const v0 = driving.value;
    const lim = primaryLimit(m);
    const lo = lim?.min, hi = lim?.max;
    const tick = (now: number) => {
      const v = v0 + ((now - t0) / 4000) * span;
      // With both limits it swings between them (F23); without, it turns all the way round.
      const wrapped = lo != null && hi != null && hi > lo
        ? lo + Math.abs(((((v - lo) % (2 * (hi - lo))) + 2 * (hi - lo)) % (2 * (hi - lo))) - (hi - lo)) * -1 + (hi - lo)
        : rot ? ((((v + 180) % 360) + 360) % 360) - 180 : (((v + 100) % 200) + 200) % 200 - 100;
      drive(m.id, wrapped);
      setDriving((d) => (d && d.playing ? { ...d, value: Math.round(wrapped * 10) / 10 } : d));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driving?.playing, driving?.mate]);
  const stopDriving = () => {
    setDriving(null);
    setMotion(null);
    if (driveSlidRef.current) {
      driveSlidRef.current = false;
      overlay?.place?.(null);
    }
  };
  // Clear driving state and restore poses if the driven mate is deleted or suppressed (e.g. via Undo or context menu).
  useEffect(() => {
    if (driving && !mates.some((m) => m.id === driving.mate && !m.suppressed)) {
      stopDriving();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driving, mates]);

  // ------------------------------------------------------------- editing
  const selInst = instances.filter((i) => selected.has(i.id));
  // Section view: the Section panel, its commands, and the planes the viewport cuts with (section/useSectionView.tsx).
  const section = useSectionView({
    session, tabId, readOnly, bodies, scopeNoun: "instances",
    selected: selInst.map((i) => i.id),
    nameOf: (id) => nameOf(id),
  });
  sectionPickingRef.current = section.picking;
  measuringRef.current = measuring;
  const stopMeasure = () => {
    setMeasuring(false);
    setMeasureRefs([]);
    setMeasureHover(null);
  };
  const startMeasure = (initial?: string[]) => {
    if (!instances.length) return;
    if (draft) cancelMate();
    if (section.picking) section.setPicking(false);
    setMode("select");
    setSelectedMate(null);
    setMeasureHover(null);
    setMeasureKind("min");
    setMeasureRefs(initial ?? (selInst.length === 2 ? selInst.map((i) => `body:${i.id}`) : []));
    setMeasuring(true);
  };
  const toggleMeasure = () => {
    if (measuring) stopMeasure();
    else startMeasure();
  };
  useEffect(() => {
    if (section.picking && measuring) stopMeasure();
  }, [section.picking, measuring]);
  useEffect(() => {
    if (!overlay) return;
    if (section.picking) overlay.dom.style.cursor = "crosshair";
    else if (overlay.dom.style.cursor === "crosshair") overlay.dom.style.cursor = "";
  }, [section.picking, overlay]);
  const mateOf = (id: string | null) => (id ? mateById.get(id) : undefined);
  const mateInstances = (m: Mate) => [connectors[m.a]?.instance, connectors[m.b]?.instance] as const;

  /** Deletes instances with the connectors, mates, relations, groups, explode steps and path drives that reference them, as one undoable step. */
  const deleteInstances = (list: Instance[]) => {
    if (readOnly || !list.length) return;
    const gone = new Set(list.map((i) => i.id));
    const goneConnectors = Object.values(connectors).filter((c) => gone.has(c.instance)).map((c) => c.id);
    const cset = new Set(goneConnectors);
    const goneMates = mates.filter((m) => cset.has(m.a) || cset.has(m.b)).map((m) => m.id);
    const mset = new Set(goneMates);
    const goneRelations = relations.filter((r) => mset.has(r.mate_a) || (r.mate_b != null && mset.has(r.mate_b))).map((r) => r.id);
    const affectedGroups = groups.filter((g) => g.instances.some((id) => gone.has(id)));
    const groupOps = affectedGroups.map((g) => {
      const rest = g.instances.filter((id) => !gone.has(id));
      return entry("groups", g.id, rest.length >= 2 ? { ...g, instances: rest } : null);
    });
    const affectedExplode = explodeSteps.filter((s) => s.instances.some((id) => gone.has(id)));
    const explodeOps = affectedExplode.map((s) => {
      const rest = s.instances.filter((id) => !gone.has(id));
      return entry("explode_steps", s.id, rest.length > 0 ? { ...s, instances: rest } : null);
    });
    const affectedPaths = pathDrives.filter((pd) => pd.nodes.some((n) => n.instance && gone.has(n.instance)) || pd.attached.some((a) => gone.has(a.instance)));
    const pathOps = affectedPaths.map((pd) => {
      const nodes = pd.nodes.filter((n) => !n.instance || !gone.has(n.instance));
      const attached = pd.attached.filter((a) => !gone.has(a.instance));
      if (nodes.length < 2) return entry("path_drives", pd.id, null);
      const driver = pd.driver && nodes.some((n) => n.id === pd.driver) ? pd.driver : undefined;
      const tensioner = pd.tensioner && nodes.some((n) => n.id === pd.tensioner) ? pd.tensioner : undefined;
      return entry("path_drives", pd.id, { ...pd, nodes, attached, driver, tensioner });
    });
    const ok = set([
      ...goneRelations.map((id) => entry("relations", id, null)),
      ...goneMates.map((id) => entry("mates", id, null)),
      ...goneConnectors.map((id) => entry("connectors", id, null)),
      ...groupOps,
      ...explodeOps,
      ...pathOps,
      ...list.map((i) => entry("instances", i.id, null)),
    ]);
    if (!ok) return;
    setSelected(new Set());
    // Undo puts back exactly what went: the solver may have committed a move since, so session.undo() could pick that instead.
    const restore = [
      ...list.map((i) => entry("instances", i.id, i)),
      ...goneConnectors.map((id) => entry("connectors", id, storedConnectors[id] ?? connectors[id])),
      ...mates.filter((m) => mset.has(m.id)).map((m) => entry("mates", m.id, m)),
      ...relations.filter((r) => goneRelations.includes(r.id)).map((r) => entry("relations", r.id, r)),
      ...affectedGroups.map((g) => entry("groups", g.id, g)),
      ...affectedExplode.map((s) => entry("explode_steps", s.id, s)),
      ...affectedPaths.map((pd) => entry("path_drives", pd.id, pd)),
    ];
    undoToast(
      list.length === 1 ? `Deleted ${displayName(list[0].name)}` : `Deleted ${plural(list.length, "instance", "instances")}`,
      () => set(restore),
      goneMates.length ? `${plural(goneMates.length, "mate", "mates")} went with ${list.length === 1 ? "it" : "them"}.` : undefined,
    );
  };
  const deleteMate = (m: Mate) => {
    const goneRelations = relations.filter((r) => r.mate_a === m.id || r.mate_b === m.id);
    const shared = (cid: string) => mates.some((x) => x.id !== m.id && (x.a === cid || x.b === cid));
    const dropA = !shared(m.a);
    const dropB = m.b !== m.a && !shared(m.b);
    const ops = [
      ...goneRelations.map((r) => entry("relations", r.id, null)),
      entry("mates", m.id, null),
      ...(dropA ? [entry("connectors", m.a, null)] : []),
      ...(dropB ? [entry("connectors", m.b, null)] : []),
    ];
    if (!set(ops)) return;
    if (selectedMate === m.id) setSelectedMate(null);
    undoToast(`Deleted ${m.name}`, () => set([
      ...(dropA && (storedConnectors[m.a] ?? connectors[m.a]) ? [entry("connectors", m.a, storedConnectors[m.a] ?? connectors[m.a])] : []),
      ...(dropB && (storedConnectors[m.b] ?? connectors[m.b]) ? [entry("connectors", m.b, storedConnectors[m.b] ?? connectors[m.b])] : []),
      entry("mates", m.id, m),
      ...goneRelations.map((r) => entry("relations", r.id, r)),
    ]));
  };
  const patchMate = (m: Mate, patch: Partial<Mate>) => set([entry("mates", m.id, { ...m, ...patch })]);
  const setFixed = (list: Instance[], fixed: boolean) => set(list.map((i) => entry("instances", i.id, { ...i, fixed })));
  const setHidden = (list: Instance[], hidden: boolean) => set(list.map((i) => entry("instances", i.id, { ...i, hidden })));
  const rename = (inst: Instance, name: string) => set([entry("instances", inst.id, { ...inst, name })]);

  /** Esc backs out one level: the mate dialog, then measure, then drag mode or a mate's motion, then the selection (plan section 2.6). */
  const escape = () => {
    if (robotTools.escape()) return;
    if (posePlaying) stopPose();
    else if (draft) cancelMate();
    else if (measuring) stopMeasure();
    else if (driving) stopDriving();
    else if (mode !== "select") setMode("select");
    else {
      setSelected(new Set());
      setSelectedMate(null);
    }
  };

  const configsOf = (t: string) => {
    const k = doc.tabs[t]?.kind;
    return k?.type === "part_studio" ? Object.keys(k.configurations ?? {}).filter((c) => c !== "") : [];
  };
  const solvedMate = useMemo(() => new Map((solve?.mates ?? []).map((m) => [m.id, m])), [solve]);
  const mateStatus = (id: string) => solvedMate.get(id);
  // Where each instance's part comes from, and switching its version (useInstanceSource.tsx).
  const source = useInstanceSource({
    session, tabId, readOnly, instances, selected: selInst.map((i) => i.id),
    bodyOf: (i) => bodyOf(i) ?? null,
    regenOwn: (t) => regenFor(t),
    matesAtFault: (id) => matesAtFault(id, mates, connectors, (m) => mateStatus(m)?.status),
    nameOf: (id) => nameOf(id),
  });

  // ------------------------------------------------------------- rigid groups and fixing (the step after an import)
  /** A rigid group of `list` (Fusion's Rigid Group): its parts leave any other group, and groups left with one part go. */
  const makeGroup = (list: Instance[], name?: string) => {
    if (readOnly || list.length < 2) return;
    const ids = new Set(list.map((i) => i.id));
    const id = newId("g");
    const others = groups.filter((g) => g.instances.some((m) => ids.has(m)));
    const ops: Op[] = [];
    for (const g of others) {
      const rest = g.instances.filter((m) => !ids.has(m));
      ops.push(entry("groups", g.id, rest.length >= 2 ? { ...g, instances: rest } : null));
    }
    const nm = name ?? groupName(list);
    const g: RigidGroup = { id, name: nm, instances: [...ids] };
    ops.push(entry("groups", id, g));
    if (!set(ops)) return;
    undoToast(`Made ${nm} rigid · ${plural(list.length, "part", "parts")}`, () => set([entry("groups", id, null), ...others.map((o) => entry("groups", o.id, o))]),
      "Its parts now move as one. Add joints between links to make them turn.");
  };
  /** "Upper_arm_SO101": the biggest part that is not hardware names the group. */
  const groupName = (list: Instance[]) => {
    const vol = (i: Instance) => {
      const b = bodyOf(i);
      const box = b ? boxOf(b.positions, IDENT) : null;
      return box ? boxSize(box).reduce((a, v) => a * Math.max(v, 0.01), 1) : 0;
    };
    const best = [...list].sort((a, b) => vol(b) - vol(a))[0];
    const base = best ? displayName(best.name).replace(/ \(\d+\)$/, "") : `Link ${groups.length + 1}`;
    return copyName(base, groups.map((g) => g.name));
  };
  const dissolveGroups = (list: RigidGroup[]) => {
    if (readOnly || !list.length) return;
    if (!set(list.map((g) => entry("groups", g.id, null)))) return;
    undoToast(list.length === 1 ? `Dissolved ${list[0].name}` : `Dissolved ${list.length} groups`, () => set(list.map((g) => entry("groups", g.id, g))));
  };
  // Hardware flags live with the BOM's part properties (hardware.ts), in the first BOM tab.
  const bomTab = useMemo(() => orderedTabs(doc).find((t) => t.kind.type === "bom"), [doc]);
  const hardwareReason = editReason ?? (bomTab ? null : "Add a BOM tab first: it keeps the parts' hardware flags");
  const isHw = (i: Instance) => isHardware(props[bomPartKey(i.source as never)], displayName(i.name));
  const markHardware = (list: Instance[], hardware: boolean) => {
    if (!bomTab || readOnly) return;
    const bomProps = ((bomTab.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.properties ?? {}) as Record<string, Record<string, unknown>>;
    const keys = [...new Set(list.map((i) => bomPartKey(i.source as never)))];
    const ops = keys.map((k) => ({ op: "set_entry", tab: bomTab.id, collection: "properties", id: k, value: { ...(bomProps[k] ?? {}), hardware, ...(hardware ? { purchased: true } : {}) } } as Op));
    if (set(ops)) undoToast(`${hardware ? "Marked" : "Unmarked"} ${plural(keys.length, "part", "parts")} as hardware`, () => set(keys.map((k) => ({ op: "set_entry", tab: bomTab.id, collection: "properties", id: k, value: (bomProps[k] ?? null) as never } as Op))));
  };
  const fixList = (list: Instance[], fixed: boolean, label: string) => {
    const change = list.filter((i) => i.fixed !== fixed);
    if (!change.length || !set(change.map((i) => entry("instances", i.id, { ...i, fixed })))) return;
    undoToast(label, () => set(change.map((i) => entry("instances", i.id, i))));
  };
  const groupMenu = (g: RigidGroup): MenuItem[] => {
    const members = instances.filter((i) => g.instances.includes(i.id));
    const fixed = members.some((i) => i.fixed);
    return sectionedMenu(
      [{ label: "Select its parts", icon: Boxes, onSelect: () => setSelected(new Set(g.instances)) }],
      [
        { label: fixed ? "Unfix" : "Fix in place", icon: Anchor, onSelect: () => fixList(members, !fixed, `${fixed ? "Unfixed" : "Fixed"} ${g.name}`), ...offWhen(editReason) },
        { label: "Zoom to", icon: Scan, onSelect: () => { setSelected(new Set(g.instances)); requestAnimationFrame(() => viewport.current?.zoomToSelection()); } },
        { label: "Isolate", icon: Focus, onSelect: () => setHidden(instances.filter((i) => !g.instances.includes(i.id) && !i.hidden), true), ...offWhen(editReason) },
        ...robotTools.groupMenuItems(g),
      ],
      [
        { label: "Rename", icon: TextCursorInput, shortcut: "F2", onSelect: () => setRenaming(g.id), ...offWhen(editReason) },
        { label: "Dissolve group", icon: Link2Off, danger: true, onSelect: () => dissolveGroups([g]), ...offWhen(editReason) },
      ],
    );
  };
  /** The menu of a folder, link or repeat row in the Instances list. */
  const containerMenu = (r: TreeRow): MenuItem[] => {
    const list = instances.filter((i) => rowInstances(r).includes(i.id));
    if (r.kind === "group") {
      const g = groups.find((x) => x.id === r.id);
      if (g) return groupMenu(g);
    }
    const allFixed = list.every((i) => i.fixed);
    return sectionedMenu(
      [{
        label: r.kind === "folder" ? `Make “${r.name}” rigid` : "Make rigid group", icon: Link2,
        onSelect: () => makeGroup(list, r.kind === "folder" ? copyName(r.name, groups.map((g) => g.name)) : undefined),
        ...offWhen(editReason ?? (list.length < 2 ? "A rigid group needs two parts or more" : null)),
      }],
      [
        { label: "Select all in it", icon: Boxes, onSelect: () => setSelected(new Set(list.map((i) => i.id))) },
        { label: allFixed ? "Unfix" : "Fix in place", icon: Anchor, onSelect: () => fixList(list, !allFixed, `${allFixed ? "Unfixed" : "Fixed"} ${plural(list.length, "part", "parts")}`), ...offWhen(editReason) },
        { label: list.every((i) => i.hidden) ? "Show" : "Hide", icon: list.every((i) => i.hidden) ? Eye : EyeOff, onSelect: () => setHidden(list, !list.every((i) => i.hidden)), ...offWhen(editReason) },
        list.every(isHw)
          ? { label: "Mark as made parts", icon: Tags, onSelect: () => markHardware(list, false), ...offWhen(hardwareReason) }
          : { label: "Mark as hardware", icon: Tags, onSelect: () => markHardware(list, true), ...offWhen(hardwareReason) },
      ],
      [{ label: r.kind !== "instance" && r.kind !== "subchild" && r.expanded ? "Close" : "Open", onSelect: () => toggleRow(r.key) }],
    );
  };

  // R7-J: whether this tab is in a teleoperation pairing (then the runtime loads), and whether its Teleop tab shows.
  const paired = Object.values(doc.tabs).some((t) => t.kind.type === "assembly"
    && Object.values(((t.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.teleop ?? {}) as Record<string, { leader?: string; follower?: string }>).some((p) => p?.leader === t.id && (p.leader === tabId || p.follower === tabId)));
  // The Teleop tab shows where there is something to pair with: another assembly, or a pairing already.
  const teleopTab = paired || Object.values(doc.tabs).some((t) => t.kind.type === "assembly" && t.id !== tabId);
  useEffect(() => {
    if ((dockTab === "drive" && !hasDrive) || (dockTab === "teleop" && !teleopTab)) {
      setDockTab("mates");
    }
  }, [dockTab, hasDrive, teleopTab]);
  // ------------------------------------------------------------- joints: sliders, limits and named poses
  const jointMates = useMemo(() => mates.filter((m) => ANIMATABLE.has(m.kind) && !m.suppressed), [mates]);
  /** Values while a slider moves or a pose plays; null shows the solved pose. */
  const [jointDraft, setJointDraft] = useState<Record<string, number> | null>(null);
  const [posePlaying, setPosePlaying] = useState<string | null>(null);
  // Values just committed, until the solve of the committed pose catches up: the next drive holds the joints where they
  // really are even when it comes before that render.
  const committedValues = useRef<Record<string, number> | null>(null);
  useEffect(() => {
    committedValues.current = null;
  }, [solve]);
  const currentJointValues = (): Record<string, number> => ({
    ...Object.fromEntries(jointMates.map((m) => [m.id, mateStatus(m.id)?.values?.[0]?.value ?? 0])),
    ...(committedValues.current ?? {}),
  });
  /**
   * Drives the joints to `values` from `from` in steps no joint turns more than 10° (or slides 10 mm) in: the solver
   * converges on each, and a gear or belt partner never turns the wrong way round. Returns the last result.
   */
  const driveSteps = (values: Record<string, number>, from: Record<string, number>, transforms?: Record<string, M16>): SolveResult | null => {
    const span = Math.max(0, ...Object.keys(values).map((id) => Math.abs(values[id] - (from[id] ?? values[id]))));
    const steps = Math.max(1, Math.ceil(span / 10));
    let r: SolveResult | null = null;
    let t = transforms;
    for (let k = 1; k <= steps; k++) {
      const v = Object.fromEntries(Object.keys(values).map((id) => [id, (from[id] ?? values[id]) + (values[id] - (from[id] ?? values[id])) * (k / steps)]));
      r = driveAll(v, t);
      if (!r) return null;
      t = r.transforms;
    }
    return r;
  };
  const lastDrive = useRef<SolveResult | null>(null);
  // While a joint is driven, the others show where its relations put them.
  const driven = lastDrive.current?.mates;
  const jointViews: JointView[] = jointMates.map((m) => {
    const st = mateStatus(m.id);
    const lim = primaryLimit(m);
    return {
      mate: m, value: jointDraft?.[m.id] ?? (motion ? driven?.find((x) => x.id === m.id)?.values?.[0]?.value : undefined) ?? st?.values?.[0]?.value ?? 0, rotation: (PRIMARY[m.kind] ?? "rz").startsWith("r"),
      min: lim?.min ?? null, max: lim?.max ?? null, atLimit: !!st?.at_limit?.length, calibration: (m as RobotMate).calibration,
    };
  });
  /** Every listed joint driven to its value at once, from `from` (the last frame) so rotations stay continuous. */
  const driveAll = (values: Record<string, number>, from?: Record<string, M16>): SolveResult | null => {
    const drives = jointMates.filter((m) => values[m.id] != null).map((m) => ({ mate: m.id, value: values[m.id] }));
    if (!drives.length) return null;
    const asm = asmJson({ transforms: from });
    try {
      return local.assemblyDrive<SolveResult>(asm, drives);
    } catch {
      /* a WASM build without assembly_drive: drive them one after another */
    }
    try {
      let t = from;
      let r: SolveResult | null = null;
      for (const d of drives) {
        r = local.assemblyAnimate<SolveResult>(asmJson({ transforms: t }), d.mate, d.value);
        t = r.transforms;
      }
      return r;
    } catch {
      return null;
    }
  };
  const driveJoint = (mate: string, value: number) => {
    // The joints the user moved are driven and the others held where they are, except those a relation (a belt) drives.
    const moved = { ...(jointDraft ?? {}), [mate]: value };
    const coupled = coupledJoints(Object.keys(moved));
    const now = currentJointValues();
    const held = freeOthers ? {} : Object.fromEntries(Object.entries(now).filter(([id]) => !coupled.has(id)));
    // A big jump (a typed value) goes in steps of at most 15°: a gear or belt partner then never turns more than half a
    // turn at once, which the solver's shortest-way rotation would take the wrong way round.
    const r = driveSteps({ ...held, ...moved }, { ...now, ...(jointDraft ?? {}) }, lastDrive.current?.transforms);
    if (!r) return;
    lastDrive.current = r;
    setJointDraft(moved);
    setMotion(r.transforms);
  };
  /** The joints the relations (belts, gears) and path drives tie to `ids`, `ids` included: they follow, the rest are held. */
  const coupledJoints = (ids: Iterable<string>): Set<string> => {
    const coupled = new Set(ids);
    const pairs: [string, string][] = [...relations.map((r): [string, string] => [r.mate_a, r.mate_b ?? ""]), ...pathCouplings(pathDrives)];
    for (let grew = true; grew;) {
      grew = false;
      for (const ends of pairs) {
        if (ends.some((e) => coupled.has(e)) && ends.some((e) => e && !coupled.has(e))) {
          ends.forEach((e) => e && coupled.add(e));
          grew = true;
        }
      }
    }
    return coupled;
  };

  // ------------------------------------------------------------- path drives (conveyor belts, chains)
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [openPaths, setOpenPaths] = useState<Set<string>>(() => new Set());
  const [pathRpm, setPathRpm] = usePersistentState<number>("assembly.pathRpm", 30, (v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);
  const [pathTravel, setPathTravel] = useState(0);
  const [pathPlaying, setPathPlaying] = useState(false);
  /** The belt being run from the panel: its driving joint, where it started, and the last frame. */
  const pathRun = useRef<{ id: string; mate: string | null; base: number; last: number; held: Record<string, number>; transforms?: Record<string, M16>; result?: SolveResult; travel: number } | null>(null);
  const pathResults = solve?.path_drives;
  const pathOf = (id: string | null) => pathDrives.find((d) => d.id === id) ?? null;
  const pathName = (d: PathDrive, i: number) => (d.nodes[i]?.instance ? nameOf(d.nodes[i].instance!) : d.nodes[i]?.id ?? "");
  /** The drive's route with the parts where the view shows them. */
  const resolvedPath = (d: PathDrive, shown?: Record<string, M16> | null): Resolved | null => {
    try {
      return resolvePath(d, (id) => shown?.[id] ?? instById.get(id)?.transform, (i) => pathName(d, i));
    } catch {
      return null;
    }
  };
  /** The selection in the order it was picked, as the route's nodes. */
  const pathReason = (kind: PathDriveKind): string | null => {
    if (editReason) return editReason;
    const n = [...selected].filter((id) => instances.some((i) => i.id === id)).length;
    return n >= 2 ? null : kind === "chain" ? "Select the sprockets, idlers and rails in order first (ctrl-click), two or more" : "Select the pulleys in order first (ctrl-click), two or more";
  };
  const createPathDrive = (kind: PathDriveKind) => {
    const picked = [...selected].map((id) => instById.get(id)).filter((i): i is Instance => !!i);
    const boxOfInst = (i: Instance) => {
      const b = bodyOf(i);
      return b ? boxOf(b.positions, IDENT) : null;
    };
    const id = newId("pd");
    const base = kind === "chain" ? "Chain" : "Conveyor belt";
    const plan = planPathDrive(kind, picked.map((instance) => ({ instance, box: boxOfInst(instance), faces: bodyOf(instance)?.faceInfo })), { doc, mates, connectors, instances, id, name: copyName(base, pathDrives.map((d) => d.name)) });
    if ("error" in plan) {
      toast({ title: `No ${kind === "chain" ? "chain" : "conveyor belt"}`, description: plan.error, tone: "warning" });
      return;
    }
    if (set([entry("path_drives", id, plan.drive)])) {
      setSelectedPath(id);
      setOpenPaths((s) => new Set([...s, id]));
      setSelectedMate(null);
      setDockTab("mates");
      toast({ title: `Added ${plan.drive.name}`, description: `Through ${picked.map((i) => displayName(i.name)).join(", ")}. Drive a node's joint, or run it from its panel.` });
    }
  };
  const deletePathDrive = (d: PathDrive) => {
    if (set([entry("path_drives", d.id, null)])) {
      if (selectedPath === d.id) setSelectedPath(null);
      undoToast(`Deleted ${d.name}`, () => set([entry("path_drives", d.id, d)]));
    }
  };
  /** Item poses carried `delta` mm along a drive without a driving joint (pathDrive.ts, as the solver does). */
  const carried = (d: PathDrive, delta: number): Record<string, M16> => {
    const r = resolvedPath(d);
    if (!r) return {};
    const out: Record<string, M16> = {};
    for (const a of d.attached) {
      const t = instById.get(a.instance)?.transform;
      if (!t) continue;
      const q = [t[3] - r.plane.o[0], t[7] - r.plane.o[1], t[11] - r.plane.o[2]];
      const s = closestS(r.path, [q[0] * r.plane.u[0] + q[1] * r.plane.u[1] + q[2] * r.plane.u[2], q[0] * r.plane.v[0] + q[1] * r.plane.v[1] + q[2] * r.plane.v[2]]);
      out[a.instance] = mulM(frameAt(r, s + delta), mulM(invertRigid(frameAt(r, s)), t));
    }
    return out;
  };
  /** Runs drive `d`'s belt `mm` from the assembled pose: its driving joint turns by mm / r (the others it couples follow). */
  const pathTravelTo = (d: PathDrive, mm: number) => {
    let run = pathRun.current;
    if (!run || run.id !== d.id) {
      const di = d.driver ? d.nodes.findIndex((n) => n.id === d.driver) : d.nodes.findIndex((n) => n.mate);
      const mate = di >= 0 ? d.nodes[di].mate ?? null : null;
      const now = currentJointValues();
      const coupled = mate ? coupledJoints([mate]) : new Set<string>();
      const held = Object.fromEntries(Object.entries(now).filter(([id]) => !coupled.has(id)));
      run = pathRun.current = { id: d.id, mate: mate && jointMates.some((m) => m.id === mate) ? mate : null, base: mate ? now[mate] ?? 0 : 0, last: mate ? now[mate] ?? 0 : 0, held, travel: 0 };
    }
    const tpr = pathResults?.find((x) => x.id === d.id)?.travel_per_rad;
    if (run.mate && tpr) {
      const target = run.base + ((mm / tpr) * 180) / Math.PI;
      const r = driveSteps({ ...run.held, [run.mate]: target }, { ...run.held, [run.mate]: run.last }, run.transforms);
      if (!r) return;
      run.last = target;
      run.transforms = r.transforms;
      run.result = r;
      setMotion(r.transforms);
    } else {
      setMotion({ ...Object.fromEntries(instances.map((i) => [i.id, i.transform])), ...carried(d, mm) });
    }
    run.travel = mm;
    setPathTravel(mm);
  };
  /** Where the belt was run to becomes the assembly's pose, as one undoable step. */
  const pathTravelEnd = () => {
    const run = pathRun.current;
    pathRun.current = null;
    setPathTravel(0);
    const done = motion;
    setMotion(null);
    if (!run || readOnly) return;
    const d = pathOf(run.id);
    const placed = run.transforms ?? done ?? {};
    const moved = instances.filter((i) => placed[i.id] && !sameTransform(placed[i.id], i.transform));
    // Without a driving joint the pattern itself is the state: it keeps where the belt was run to.
    const extra = d && !run.mate && Math.abs(run.travel) > 1e-9 ? [entry("path_drives", d.id, { ...d, phase: d.phase + run.travel })] : [];
    if (moved.length || extra.length) setPoses(Object.fromEntries(moved.map((i) => [i.id, placed[i.id]])), extra);
  };
  const pathAnim = useRef(0);
  const pathPlayingId = useRef<string | null>(null);
  const pathLive = useRef({ pathDrives, pathTravelTo, pathTravelEnd });
  pathLive.current = { pathDrives, pathTravelTo, pathTravelEnd };
  const stopPathRun = () => {
    if (pathAnim.current) {
      cancelAnimationFrame(pathAnim.current);
      pathAnim.current = 0;
    }
    pathPlayingId.current = null;
    setPathPlaying(false);
    pathLive.current.pathTravelEnd();
  };
  const togglePathRun = (d: PathDrive) => {
    if (pathPlaying) {
      stopPathRun();
      return;
    }
    const r = resolvedPath(d);
    const di = d.driver ? d.nodes.findIndex((n) => n.id === d.driver) : d.nodes.findIndex((n) => n.mate);
    const rd = r && di >= 0 ? r.radius[di] : r?.radius[0] ?? 0;
    // v = ω·r at the driving node.
    const v = ((2 * Math.PI * pathRpm) / 60) * rd;
    const t0 = performance.now();
    pathPlayingId.current = d.id;
    setPathPlaying(true);
    const tick = (now: number) => {
      const cur = pathLive.current.pathDrives.find((x) => x.id === d.id && !x.suppressed);
      if (!cur || pathPlayingId.current !== d.id) {
        stopPathRun();
        return;
      }
      pathLive.current.pathTravelTo(cur, (v * (now - t0)) / 1000);
      pathAnim.current = requestAnimationFrame(tick);
    };
    pathAnim.current = requestAnimationFrame(tick);
  };
  useEffect(() => {
    if (pathPlaying && pathPlayingId.current && !pathDrives.some((x) => x.id === pathPlayingId.current && !x.suppressed)) {
      stopPathRun();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathPlaying, pathDrives]);
  useEffect(() => () => {
    cancelAnimationFrame(pathAnim.current);
    pathPlayingId.current = null;
  }, []);

  // The belts and chains in the view, with the parts where the view shows them and the pattern at the belt's phase.
  const pathLayer = useRef<PathDriveLayer | null>(null);
  const pathUnwrap = useRef(new Map<string, { raw: number; out: number }>());
  useEffect(() => {
    if (!overlay) return;
    const l = new PathDriveLayer(overlay);
    pathLayer.current = l;
    return () => {
      l.dispose();
      pathLayer.current = null;
    };
  }, [overlay]);
  useEffect(() => {
    const l = pathLayer.current;
    if (!l) return;
    const shown = motion ?? exploded ?? null;
    const results = pathRun.current?.result?.path_drives ?? (motion ? lastDrive.current?.path_drives : undefined) ?? pathResults;
    const views: PathDriveView[] = [];
    for (const d of pathDrives) {
      if (d.suppressed) continue;
      const resolved = resolvedPath(d, shown);
      if (!resolved) continue;
      const res = results?.find((x) => x.id === d.id);
      const run = pathRun.current?.id === d.id && !pathRun.current.mate ? pathRun.current.travel : 0;
      const raw = (res?.phase ?? d.phase) + run;
      // The solver's phase comes from the driving joint's angle, which wraps each turn: carry it on round instead.
      const period = res?.travel_per_rad ? 2 * Math.PI * Math.abs(res.travel_per_rad) : 0;
      const prev = pathUnwrap.current.get(d.id);
      let phase = raw;
      if (prev && period > 0) {
        let delta = raw - prev.raw;
        delta -= period * Math.round(delta / period);
        phase = prev.out + delta;
      }
      pathUnwrap.current.set(d.id, { raw, out: phase });
      views.push({ drive: d, resolved, phase, selected: selectedPath === d.id });
    }
    l.update(views, theme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathDrives, motion, exploded, solve, theme, overlay, selectedPath, pathTravel, instances]);

  /** The pose the sliders reached becomes the assembly's, as one undoable step. */
  const commitJoints = () => {
    const done = lastDrive.current?.transforms;
    const reached = lastDrive.current?.mates;
    if (reached) committedValues.current = Object.fromEntries(reached.flatMap((m) => (m.values?.[0] ? [[m.id, m.values[0].value]] : [])));
    lastDrive.current = null;
    setJointDraft(null);
    setMotion(null);
    if (!done || readOnly) return;
    const moved = instances.filter((i) => done[i.id] && !sameTransform(done[i.id], i.transform));
    // R7-J: a paired follower's pose goes with the leader's, as one undoable step.
    const follower = moved.length && teleopCommit.current ? teleopCommit.current(committedValues.current ?? {}) : [];
    if (moved.length) setPoses(Object.fromEntries(moved.map((i) => [i.id, done[i.id]])), follower);
  };
  const [newPose, setNewPose] = useState<string | null>(null);
  const savePose = () => {
    const id = newId("p");
    const names = ["Home", "Rest", "Ready"];
    const name = copyName(names.find((n) => !poses.some((p) => p.name === n)) ?? `Pose ${poses.length + 1}`, poses.map((p) => p.name));
    const order = local.orderKeyBetween(poses.length ? poses[poses.length - 1].order ?? null : null, null);
    if (set([entry("poses", id, { id, name, values: currentJointValues(), order })])) {
      setNewPose(id);
      toast({ title: `Saved ${name}`, description: `${plural(jointMates.length, "joint", "joints")}. Rename it, or click it to come back here.` });
    }
  };
  const poseAnim = useRef(0);
  const stopPose = () => {
    cancelAnimationFrame(poseAnim.current);
    poseAnim.current = 0;
    setPosePlaying(null);
    commitJoints();
  };
  /** Moves every joint to each pose in turn, then commits where it ended. */
  const goToPose = (list: Pose[], all = false) => {
    if (readOnly || !list.length || !jointMates.length) return;
    cancelAnimationFrame(poseAnim.current);
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let from = { ...currentJointValues(), ...(jointDraft ?? {}) };
    // What the view shows now: each frame drives on from it.
    let shown = { ...from };
    let idx = 0;
    let t0 = performance.now();
    setPosePlaying(all ? "*" : list[0].id);
    const tick = (now: number) => {
      const target = { ...from, ...Object.fromEntries(Object.entries(list[idx].values).filter(([id]) => jointMates.some((m) => m.id === id))) };
      const span = Math.max(0, ...Object.keys(target).map((id) => Math.abs(target[id] - from[id])));
      const dur = reduce ? 0 : Math.min(2400, 500 + span * 8);
      const k = dur ? Math.min(1, (now - t0) / dur) : 1;
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      const vals = Object.fromEntries(Object.keys(target).map((id) => [id, from[id] + (target[id] - from[id]) * e]));
      const r = driveSteps(vals, shown, lastDrive.current?.transforms);
      if (r) {
        lastDrive.current = r;
        shown = vals;
        setMotion(r.transforms);
        setJointDraft(vals);
      }
      if (k >= 1) {
        idx++;
        from = target;
        t0 = now;
        if (idx >= list.length) {
          poseAnim.current = 0;
          setPosePlaying(null);
          commitJoints();
          return;
        }
      }
      poseAnim.current = requestAnimationFrame(tick);
    };
    poseAnim.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(poseAnim.current), []);

  // ------------------------------------------------------------- meshes for the clash and contact checks (lazy WASM worker)
  const meshIds = useRef({ map: new WeakMap<Float32Array, number>(), next: 1 });
  const meshKey = (b: RegenBody) => {
    // A key names one exact mesh: the array itself, numbered the first time it is seen.
    const ids = meshIds.current;
    let k = ids.map.get(b.positions);
    if (k == null) {
      k = ids.next++;
      ids.map.set(b.positions, k);
    }
    return `${tabId}/m${k}`;
  };
  const checkMeshes = (list: Instance[], pose: (i: Instance) => M16): InterferenceMesh[] =>
    list.flatMap((i) => {
      const b = i.suppressed ? undefined : bodyOf(i);
      if (!b || b.kind === "surface") return [];
      return [{ id: i.id, geometry: meshKey(b), positions: b.positions, indices: b.indices ? new Uint32Array(b.indices) : null, transform: pose(i) }];
    });

  // ------------------------------------------------------------- robot tools (robotTools.tsx): zeros, materials, IK, reach, trajectories, export
  const failedInst = instances.some((i) => !i.suppressed && i.kind !== "assembly" && failedSources.has(srcKey(i.source)));
  const pendingInst = instances.some((i) => !i.suppressed && i.kind !== "assembly" && !parts[srcKey(i.source)] && !failedSources.has(srcKey(i.source)));
  const loadingReason = failedInst
    ? "One or more parts failed to load."
    : pendingInst || subDraws.pending
      ? "The parts are still loading."
      : null;
  const robotTools = useRobotTools({
    tabId, tabName: tab?.name ?? "robot", doc, theme, readOnly, editReason, instances, groups, mates, connectors, data, poses, jointMates, solve, props, hardware: hardwareIds, overlay, viewport,
    insets: insetsLive.current, selected, setSelected, bodyOf, loadingReason, currentJointValues, jointDraft, driveSteps,
    showDrive: (r, values) => {
      lastDrive.current = r;
      setMotion(r.transforms);
      setJointDraft(values);
    },
    lastTransforms: () => lastDrive.current?.transforms, commitJoints, goToPose: (list) => goToPose(list), set: (ops) => set(ops), entry, undoToast, checkMeshes, nameOf: (id) => nameOf(id),
    orderKeyBetween: local.orderKeyBetween,
  });
  ikOn.current = robotTools.ik;
  // Mass properties: the dock panel and the centre-of-gravity marker (AssemblyMassPanel.tsx).
  useAssemblyMassPanel({ doc, instances, bodyOf, props, selected, overlay, theme, units, loadingReason });
  // Motion study (motion/useMotionStudy.tsx): motors on joints, torque, collisions and cycle time, in the right dock.
  useMotionStudy({
    tabId, doc, readOnly, editReason, instances, groups, mates, connectors, data, jointMates, solve, props, bodyOf, loadingReason,
    set: (ops) => set(ops), entry, undoToast, orderKeyBetween: local.orderKeyBetween, nameOf: (id) => nameOf(id), checkMeshes,
    showDrive: (r, values) => {
      lastDrive.current = r;
      setMotion(r.transforms);
      setJointDraft(values);
    },
    clearDrive: () => {
      lastDrive.current = null;
      setMotion(null);
      setJointDraft(null);
    },
  });

  // ------------------------------------------------------------- "Group into links": proposed rigid groups, reviewed before they are made
  const proposeGroups = async () => {
    if (readOnly) return;
    setDraft(null);
    setReview({ busy: "Finding which parts touch…", error: null, proposal: null, accepted: new Set(), hover: null });
    try {
      const { checkInterference } = await import("../../kernel/interference");
      const live = instances.filter((i) => !i.suppressed);
      const r = await checkInterference(checkMeshes(live, (i) => i.transform), { clashes: false, contacts: CONTACT_MM });
      const parts = live.map((i) => {
        const b = bodyOf(i);
        const box = b ? boxOf(b.positions, IDENT) : null;
        return { id: i.id, name: displayName(i.name), hardware: isHw(i), volume: b?.mass?.volume ?? (box ? boxSize(box).reduce((a, v) => a * Math.max(v, 0.01), 1) : 0), fixed: i.fixed };
      });
      const joints = jointMates.flatMap((m) => {
        const a = connectors[m.a]?.instance, b = connectors[m.b]?.instance;
        return a && b ? [[a, b] as [string, string]] : [];
      });
      const proposal = proposeLinks({ parts, contacts: r.contacts, joints, groups: groups.filter((g) => !g.suppressed), byContact: joints.length > 0 });
      // Development builds keep the inputs for inspecting a proposal from the console.
      if (import.meta.env.DEV) (window as unknown as { __gcLinks?: unknown }).__gcLinks = { parts, contacts: r.contacts, joints, proposal };
      setReview({ busy: null, error: proposal.links.length ? null : "No parts touch each other, so there is nothing to group.", proposal, accepted: new Set(proposal.links.map((_, k) => k)), hover: null });
      setContactMs(r.ms);
    } catch (e) {
      setReview({ busy: null, error: `The contact check failed: ${String((e as Error)?.message ?? e)}`, proposal: null, accepted: new Set(), hover: null });
    }
  };
  const [contactMs, setContactMs] = useState<number | null>(null);
  const acceptReview = () => {
    const p = review?.proposal;
    if (!p) return;
    const chosen = p.links.filter((_, k) => review.accepted.has(k));
    const taken = new Set(chosen.flatMap((l) => l.instances));
    // Groups the accepted links overlap give way to them; the rest stay.
    const replaced = groups.filter((g) => !chosen.some((l) => l.keep === g.id) && g.instances.some((id) => taken.has(id)));
    const made = chosen.map((l) => ({ id: l.keep ?? newId("g"), name: l.name, instances: l.instances }));
    const ops = [...replaced.map((g) => entry("groups", g.id, null)), ...made.map((g) => entry("groups", g.id, g))];
    setReview(null);
    if (!set(ops)) return;
    if (!listFilter) setListView("links");
    undoToast(`Made ${plural(made.length, "link", "links")} · ${plural(taken.size, "part", "parts")}`, () => set([
      ...made.map((g) => entry("groups", g.id, groups.find((o) => o.id === g.id) ?? null)),
      ...replaced.map((g) => entry("groups", g.id, g)),
    ]), jointMates.length ? "Each link now moves as one body." : "Next: add a joint at each servo (Add mate, keep the parts where they are), then group again to merge what is left.");
  };
  const reviewTint = (k: number) => tintCss(LINK_TINTS[k % LINK_TINTS.length]);

  // ------------------------------------------------------------- Auto-mate: automated coaxial, bolt-pattern, slider & planar mating
  const computeAutoMates = useCallback((scope: "selected" | "all", maxGapMm: number, asBuilt: boolean): AutoMateProposal[] => {
    const liveInsts = instances.filter((i) => !i.suppressed);
    const bodyMap = new Map<string, Pick<RegenBody, "positions" | "faceInfo">>();
    for (const inst of liveInsts) {
      const b = bodyOf(inst);
      if (b) bodyMap.set(inst.id, b);
    }
    const existingMates = mates
      .filter((m) => !m.suppressed)
      .flatMap((m) => {
        const ca = connectors[m.a]?.instance, cb = connectors[m.b]?.instance;
        return ca && cb ? [{ aInstance: ca, bInstance: cb, kind: m.kind }] : [];
      });
    const scopeIds = scope === "selected" && selInst.length >= 2 ? new Set(selInst.map((i) => i.id)) : undefined;
    return proposeAutoMates({
      instances: liveInsts.map((i) => ({
        id: i.id,
        name: displayName(i.name),
        fixed: i.fixed,
        suppressed: i.suppressed,
        transform: i.transform,
        hardware: isHw(i),
      })),
      bodies: bodyMap,
      existingMates,
      rigidGroups: groups.filter((g) => !g.suppressed),
      scopeIds,
      maxGapMm,
      asBuilt,
      validate: (cand, acc) => {
        const extraConns: Connector[] = [];
        const extraMates: Mate[] = [];
        const addPair = (p: AutoMateProposal, idx: number) => {
          const cidA = `am_ca_${idx}`;
          const cidB = `am_cb_${idx}`;
          extraConns.push(
            { id: cidA, instance: p.a.instance, origin: p.a.frame.origin, x_axis: p.a.frame.x, z_axis: p.a.frame.z },
            { id: cidB, instance: p.b.instance, origin: p.b.frame.origin, x_axis: p.b.frame.x, z_axis: p.b.frame.z },
          );
          extraMates.push({ id: `am_m_${idx}`, name: p.name, kind: p.kind, a: cidA, b: cidB, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false });
        };
        acc.forEach((p, idx) => addPair(p, idx));
        const trialId = `am_m_${acc.length}`;
        addPair(cand, acc.length);
        try {
          const r = solveDraft(Object.values(connectors).concat(extraConns), mates.concat(extraMates), trialId, cand.a.instance, cand.b.instance);
          const mr = r.mates.find((m) => m.id === trialId);
          if (r.status === "conflicting" || !mr || mr.status === "unsatisfied" || mr.status === "invalid") return "conflict";
          if (mr.status === "redundant") return "redundant";
          return "ok";
        } catch {
          return "conflict";
        }
      },
    });
  }, [instances, bodyOf, mates, connectors, selInst, groups, isHw, solveDraft]);

  const openAutoMate = (forceScope?: "selected" | "all") => {
    if (readOnly) return;
    setDraft(null);
    setReview(null);
    const scope = forceScope ?? (selInst.length >= 2 ? "selected" : "all");
    const maxGapMm = 15;
    const asBuilt = false;
    const proposals = computeAutoMates(scope, maxGapMm, asBuilt);
    setAutoMate({
      proposals,
      accepted: new Set(proposals.filter((p) => p.confidence === "high" || proposals.length <= 4).map((p) => p.id)),
      kindOverrides: {},
      scope,
      maxGapMm,
      asBuilt,
      hover: null,
      previewId: null,
    });
  };
  const openAutoMateRef = useRef(openAutoMate);
  openAutoMateRef.current = openAutoMate;

  const refreshAutoMate = (next: { scope: "selected" | "all"; maxGapMm: number; asBuilt: boolean }) => {
    const proposals = computeAutoMates(next.scope, next.maxGapMm, next.asBuilt);
    setAutoMate({
      ...next,
      proposals,
      accepted: new Set(proposals.filter((p) => p.confidence === "high" || proposals.length <= 4).map((p) => p.id)),
      kindOverrides: {},
      hover: null,
      previewId: null,
    });
  };

  const applyAutoMates = () => {
    if (!autoMate || readOnly) return;
    const chosen = autoMate.proposals.filter((p) => autoMate.accepted.has(p.id));
    if (!chosen.length) return;
    const ops: Op[] = [];
    const addedConns: string[] = [];
    const addedMates: string[] = [];
    const movedBefore: Instance[] = [];
    const nextConns: Record<string, Connector> = { ...connectors };
    const nextMates: Mate[] = [...mates];
    for (const p of chosen) {
      const kind = autoMate.kindOverrides[p.id] ?? p.kind;
      const caId = newId("c");
      const cbId = newId("c");
      const mId = newId("m");
      const ca: AttachedConnector = { id: caId, instance: p.a.instance, origin: p.a.frame.origin, x_axis: p.a.frame.x, z_axis: p.a.frame.z, ...(p.a.attach ? { attach: p.a.attach } : {}) };
      const cb: AttachedConnector = { id: cbId, instance: p.b.instance, origin: p.b.frame.origin, x_axis: p.b.frame.x, z_axis: p.b.frame.z, ...(p.b.attach ? { attach: p.b.attach } : {}) };
      const label = `${mateKindInfo(kind).label} (${p.a.instanceName} – ${p.b.instanceName})`;
      const mate: Mate = { id: mId, name: label, kind, a: caId, b: cbId, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false };
      ops.push(entry("connectors", caId, ca), entry("connectors", cbId, cb), entry("mates", mId, mate));
      addedConns.push(caId, cbId);
      addedMates.push(mId);
      nextConns[caId] = ca;
      nextConns[cbId] = cb;
      nextMates.push(mate);
    }
    try {
      const r = local.assemblySolve<SolveResult>(asmJson({ connectors: Object.values(nextConns), mates: nextMates }));
      for (const inst of instances) {
        if (r.transforms[inst.id] && !sameTransform(r.transforms[inst.id], inst.transform, 1e-6)) {
          ops.push(entry("instances", inst.id, { ...inst, transform: r.transforms[inst.id] }));
          movedBefore.push(inst);
        }
      }
    } catch {
      // Solve effect will still update poses after commit.
    }
    const descriptions = chosen.slice(0, 3).map((c) => `${mateKindInfo(autoMate.kindOverrides[c.id] ?? c.kind).label}: ${c.a.instanceName} ↔ ${c.b.instanceName}`).join(" · ");
    setAutoMate(null);
    if (!set(ops, `Auto-mated ${plural(chosen.length, "pair", "pairs")}`)) return;
    // Revert the exact added mates/connectors and restored poses (never bare session.undo(), which can hit a later async solver pose commit).
    const restore: Op[] = [
      ...addedMates.map((id) => entry("mates", id, null)),
      ...addedConns.map((id) => entry("connectors", id, null)),
      ...movedBefore.map((inst) => entry("instances", inst.id, inst)),
    ];
    undoToast(`Added ${plural(chosen.length, "mate", "mates")}`, () => set(restore), descriptions);
  };

  // ------------------------------------------------------------- interference (F24)
  const clashRun = useRef(0);
  const runInterference = async (scope: "all" | "selection", ids: string[] | null, live = clash?.live ?? false, poses?: Record<string, M16> | null) => {
    const run = ++clashRun.current;
    setClash((c) => ({ scope, ids, busy: true, error: null, clashes: c?.clashes ?? null, ms: c?.ms ?? null, picked: null, live }));
    try {
      const { checkInterference } = await import("../../kernel/interference");
      const visible = instances.filter((i) => !i.suppressed && !i.hidden);
      const shown = Object.fromEntries(visible.map((i) => [i.id, poses?.[i.id] ?? poseOf(i)]));
      // Only pairs that can clash: different links (parts of one link never move apart, so their overlaps are modelling),
      // boxes that touch, not set aside in the document (clashPairs.ts).
      const pairs = robotTools.pairsFor(shown, ids);
      const t0 = performance.now();
      // Sub-assemblies are checked part by part (their own parts never against each other) and reported as themselves.
      const meshes = flattenMeshes(visible, (i) => shown[i.id], (i) => bodyOf(i), (i) => subOf(i)?.leaves, meshKey);
      const flatPairs = flattenPairs(pairs, meshes);
      const r = flatPairs.length ? await checkInterference(meshes, { clashes: true, pairs: flatPairs }) : { clashes: [] as Clash[], ms: performance.now() - t0 };
      if (run !== clashRun.current) return;
      const list = foldClashes(r.clashes).sort((x, y) => y.volume_estimate - x.volume_estimate);
      setClash((c) => (c ? { ...c, busy: false, clashes: list, ms: r.ms } : c));
    } catch (e) {
      if (run === clashRun.current) setClash((c) => (c ? { ...c, busy: false, error: `The check failed: ${String((e as Error)?.message ?? e)}` } : c));
    }
  };
  const openInterference = () => {
    const ids = selInst.length ? selInst.map((i) => i.id) : null;
    void runInterference(ids ? "selection" : "all", ids);
  };
  // Live: re-check a moment after the joints or a drag stop moving.
  useEffect(() => {
    if (!clash?.live || !motion) return;
    const t = setTimeout(() => void runInterference(clash.scope, clash.ids, true, motion), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [motion, clash?.live]);

  // ------------------------------------------------------------- export (C6): meshes placed as the assembly stands
  const exportMeshes = (): ExportMesh[] => {
    const out: ExportMesh[] = [];
    for (const inst of instances) {
      if (inst.suppressed) continue;
      const b = bodyOf(inst);
      if (!b || b.kind === "surface") continue;
      out.push({ name: displayName(inst.name), positions: placed(b.positions, inst.transform), indices: b.indices ?? null });
    }
    return out;
  };
  const solids = instances.filter((i) => !i.suppressed && bodyOf(i) && bodyOf(i)?.kind !== "surface").length;
  const meshReason = !instances.length
    ? "Insert a part first."
    : failedInst
      ? "One or more parts failed to load."
      : pendingInst || subDraws.pending
        ? "The parts are still loading."
        : !solids
          ? "The assembly has no solid parts to export."
          : null;
  const baseName = safeFileName(tab?.name ?? "Assembly", "Assembly");
  // Listed by the header Export menu (C6, D-17).
  useExportCommands([
    {
      id: "export.stl", label: "STL", keywords: ["mesh", "print", "assembly"], disabledReason: meshReason,
      run: () => download(new Blob([binaryStl(exportMeshes()) as BlobPart], { type: MIME.stl }), `${baseName}.stl`),
    },
    {
      id: "export.3mf", label: "3MF", keywords: ["mesh", "print", "slicer", "assembly"], disabledReason: meshReason,
      run: () => download(new Blob([zip3mf(threeMfModel(exportMeshes())) as BlobPart], { type: MIME.threeMf }), `${baseName}.3mf`),
    },
    {
      // Each distinct part once, in its own frame, its count in the name: the print list (instanceExport.ts).
      id: "export.parts.stlZip", label: "Each part as STL (.zip)", keywords: ["parts", "separate", "individual", "each", "print", "stl", "zip"], disabledReason: meshReason,
      run: () => downloadPartFiles(partFiles(instances), "stl-zip", `${baseName} parts`),
    },
    {
      id: "export.parts.3mf", label: "Each part in one 3MF", keywords: ["parts", "separate", "individual", "each", "print", "3mf", "slicer", "plate"], disabledReason: meshReason,
      run: () => downloadPartFiles(partFiles(instances), "3mf", `${baseName} parts`),
    },
    {
      id: "export.urdf", label: "URDF (robot)", keywords: ["robot", "ros", "lerobot", "mujoco", "pybullet", "urdf", "joints", "links"], disabledReason: robotTools.exportReason,
      run: () => robotTools.openExport("urdf"),
    },
    {
      id: "export.mjcf", label: "MJCF (MuJoCo robot)", keywords: ["robot", "mujoco", "mjcf", "simulation", "joints", "links"], disabledReason: robotTools.exportReason,
      run: () => robotTools.openExport("mjcf"),
    },
    {
      // Exact B-rep with the product structure (stepExport.ts): the server writes it.
      id: "export.step", label: "STEP (assembly)", keywords: ["step", "stp", "ap214", "cad", "assembly", "product structure"],
      disabledReason: importDocument() ? meshReason : "Requires a Thrivima server",
      run: () => import("./stepExport").then((m) => m.exportAssemblyStep(tabId)),
    },
  ]);

  // ------------------------------------------------------------- commands (C4, tab scope; UX-D)
  const insertFileReason = editReason ?? (importDocument() ? null : IMPORT_LOCAL_REASON);
  const insertFromFile = () => void requestImport({ target: { kind: "assembly", tabId } });
  const mateReason = editReason ?? (instances.length < 2 ? "Insert two parts first: a mate joins two parts" : null);
  // R6: Edit in context and New part in context (inContext.ts).
  const inContext = useInContext(session, tabId, selInst, editReason);
  // Iterations & variants (design in context, ADR 0012): a dock panel, its commands, menu entries and highlights.
  /** A picture of `ids` as drawn now, cropped to them at the card's 8:5 with a margin, for the iteration cards. */
  const captureParts = async (ids: readonly string[]): Promise<Blob | null> => {
    const vp = viewport.current, ov = vp?.overlay();
    if (!vp || !ov) return null;
    const w = ov.dom.clientWidth, h = ov.dom.clientHeight;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const inst = viewInstances.find((i) => i.id === id);
      const b = inst && drawnBodyOf(inst);
      const box = inst && b ? boxOf(b.positions, poseOf(inst)) : null;
      if (!box) continue;
      for (let k = 0; k < 8; k++) {
        const p = ov.project([k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]]);
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
      }
    }
    const full = await vp.captureThumbnail(w, h).catch(() => null);
    if (!full || !Number.isFinite(x0)) return full;
    const cw = Math.max(x1 - x0, ((y1 - y0) * 8) / 5) * 1.24, ch = (cw * 5) / 8;
    const sx = Math.max(0, Math.min(w - cw, (x0 + x1) / 2 - cw / 2)), sy = Math.max(0, Math.min(h - ch, (y0 + y1) / 2 - ch / 2));
    const img = await createImageBitmap(full);
    const out = document.createElement("canvas");
    out.width = 160;
    out.height = 100;
    const g = out.getContext("2d");
    if (!g) return full;
    g.drawImage(img, (sx * img.width) / w, (sy * img.height) / h, (Math.min(cw, w) * img.width) / w, (Math.min(ch, h) * img.height) / h, 0, 0, 160, 100);
    return new Promise((resolve) => out.toBlob((b2) => resolve(b2 ?? full), "image/jpeg", 0.8));
  };
  const dic = useDesignInContext({
    doc, asmTab: tabId, collections: data, instances, selected: selInst, readOnly, editReason, apply: set, bodyFor, poseOf, connectors, mates,
    setTryOn: setTryOnParts, setBlink: setBlinkParts, onOpenTab: (t) => void runCommand(`tab.open.${t}`), capture: captureParts,
  });
  const commands: Command[] = [
    ...inContext.commands,
    ...dic.commands,
    {
      // The keyboard's right-click (Shift+F10, the Menu key) on the canvas: the selection's menu, Ask AI included.
      id: "edit.contextMenu", label: "Open the context menu", group: "edit", icon: SquareMenu, shortcut: "Shift+F10", keys: ["ContextMenu"],
      description: "The menu for the selected instances (or the canvas), at the middle of the view.",
      enabled: () => {
        const a = document.activeElement as HTMLElement | null;
        return !a || a === document.body || !!a.closest(".viewport-frame, canvas");
      },
      run: () => {
        const r = canvasRef.current?.getBoundingClientRect();
        if (!r) return;
        const first = instances.find((i) => selected.has(i.id));
        openContextMenuAt(r.left + r.width / 2, r.top + r.height / 2, first ? instanceMenu(first, null) : canvasMenu());
      },
    },
    {
      id: "edit.undo", label: "Undo", group: "edit", icon: Undo2, shortcut: "Mod+Z", description: "Undoes the last change to this assembly",
      enabled: () => !readOnly && session.canUndo(), disabledReason: () => editReason ?? (session.canUndo() ? null : "Nothing to undo"), run: () => session.undo(),
    },
    {
      id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], description: "Redoes the change Undo took back",
      enabled: () => !readOnly && session.canRedo(), disabledReason: () => editReason ?? (session.canRedo() ? null : "Nothing to redo"), run: () => session.redo(),
    },
    {
      id: "edit.delete", label: selectedMate ? "Delete mate" : selInst.length > 1 ? "Delete instances" : "Delete instance", group: "edit", shortcut: "Delete", keys: ["Backspace"], icon: Trash2,
      description: "Deletes the selected instances (with their mates) or the selected mate; Undo brings them back",
      enabled: () => !readOnly && (selInst.length > 0 || !!selectedMate), disabledReason: () => editReason ?? (selInst.length || selectedMate ? null : "Select an instance or a mate first"),
      run: () => {
        const m = mateOf(selectedMate);
        if (m) deleteMate(m);
        else deleteInstances(selInst);
      },
    },
    {
      id: "edit.rename", label: "Rename", group: "edit", shortcut: "F2", icon: TextCursorInput, description: "Renames the selected instance in place",
      enabled: () => !readOnly && (selInst.length === 1 || !!selectedMate), disabledReason: () => editReason ?? "Select one instance or mate first",
      run: () => setRenaming(selectedMate ?? selInst[0]?.id ?? null),
    },
    {
      id: "select.clear", label: draft ? "Cancel the mate" : measuring ? "Close measure" : mode === "move" ? "Stop dragging parts" : driving ? "Stop the motion" : "Clear selection", group: "select", shortcut: "Escape",
      icon: Eraser, description: "Backs out one level: the mate dialog, then measure, dragging or a mate's motion, then the selection",
      enabled: () => !!draft || measuring || mode !== "select" || !!driving || selected.size > 0 || !!selectedMate, disabledReason: () => "Nothing is selected", run: escape,
    },
    {
      id: "assembly.insert", label: "Insert part", group: "feature", icon: InsertPart, keywords: ["assembly", "add", "instance", "part"],
      description: "Opens the list of Component parts to insert into this assembly",
      enabled: () => !readOnly, disabledReason: () => editReason, run: () => setInsertOpen(true),
    },
    {
      id: "assembly.insertFile", label: "Insert from file…", group: "feature", icon: FileUp, keywords: ["assembly", "import", "step", "stp", "iges", "igs", "cad", "upload"],
      description: "Brings in a STEP, IGES or STL file's parts as Components and places every instance where the file puts it",
      enabled: () => !insertFileReason, disabledReason: () => insertFileReason, run: insertFromFile,
    },
    ...insertSources().map((src): Command => ({
      id: `assembly.source.${src.id}`, label: src.label, group: "feature", icon: src.icon, keywords: ["assembly", "insert", ...(src.keywords ?? [])], description: src.description,
      enabled: () => !src.reason?.(insertCtx), disabledReason: () => src.reason?.(insertCtx) ?? null, run: () => src.open(insertCtx),
    })),
    {
      id: "assembly.mate", label: "Add mate", group: "feature", icon: mateKindInfo(lastKind).icon, keywords: ["assembly", "constraint", "joint", ...MATE_KINDS.map((k) => k.label.toLowerCase())],
      description: "Opens the mate dialog: pick a face on the part that moves, then where it attaches on the part that stays",
      params: { kind: { type: "string", description: "Mate type", enum: MATE_KINDS.map((k) => k.id) } },
      enabled: () => !mateReason, disabledReason: () => mateReason,
      run: (args) => startMate(typeof (args as { kind?: unknown })?.kind === "string" ? ((args as { kind: MateKind }).kind) : lastKind),
    },
    ...MATE_KINDS.filter((k) => k.common).map((k): Command => ({
      id: `assembly.mate.${k.id}`, label: `Add ${k.label.toLowerCase()} mate`, group: "feature", icon: k.icon, keywords: ["assembly", "mate", k.label.toLowerCase()],
      description: `${k.description}. Opens the mate dialog with this type`, enabled: () => !mateReason, disabledReason: () => mateReason, run: () => startMate(k.id),
    })),
    {
      id: "assembly.drag", label: "Drag parts", group: "feature", icon: DragParts, keywords: ["assembly", "move"],
      description: "Drag a part in the view. Mates hold, and a fixed part stays fixed where you drop it",
      enabled: () => !readOnly, disabledReason: () => editReason,
      run: () => {
        if (mode !== "move") stopMeasure();
        setMode(mode === "move" ? "select" : "move");
      },
    },
    {
      id: "assembly.measure", label: "Measure", group: "view", icon: MeasureIcon, shortcut: "M",
      keywords: ["measure", "distance", "angle", "gap", "clearance", "length", "area", "diameter", "radius", "ruler", "inspect"],
      description: "Measure distance, ΔX/ΔY/ΔZ, angle, area, length or diameter between faces, edges, vertices or parts",
      enabled: () => instances.length > 0, disabledReason: () => "Insert a part first",
      run: toggleMeasure,
    },
    {
      id: "assembly.fix", label: selInst.length && selInst.every((i) => i.fixed) ? "Unfix" : "Fix", group: "feature", icon: Anchor,
      description: "Fixes the selected instances in place, or frees them", enabled: () => !readOnly && selInst.length > 0,
      disabledReason: () => editReason ?? "Select an instance first", run: () => setFixed(selInst, !selInst.every((i) => i.fixed)),
    },
    {
      id: "assembly.groupLinks", label: "Group into links", group: "feature", icon: Link2, keywords: ["rigid", "group", "robot", "import", "contact", "fasteners", "links"],
      description: "Proposes rigid groups from what touches (fasteners join what they hold, joints split links); you review them first",
      enabled: () => !readOnly && instances.length > 1, disabledReason: () => editReason ?? "Insert two parts or more first", run: () => void proposeGroups(),
    },
    {
      id: "assembly.makeRigid", label: "Make rigid group", group: "feature", icon: Boxes, keywords: ["rigid", "group", "link", "weld"],
      description: "The selected parts keep their places relative to each other and move as one",
      enabled: () => !readOnly && selInst.length > 1, disabledReason: () => editReason ?? "Select two parts or more first", run: () => makeGroup(selInst),
    },
    {
      id: "assembly.fixAll", label: "Fix all", group: "feature", icon: Anchor, keywords: ["ground", "anchor", "lock"], description: "Fixes every part where it is",
      enabled: () => !readOnly && instances.length > 0, disabledReason: () => editReason ?? "Insert parts first", run: () => fixList(instances, true, "Fixed every part"),
    },
    {
      id: "assembly.unfixAll", label: "Unfix all", group: "feature", icon: Anchor, keywords: ["ground", "anchor", "free"], description: "Frees every fixed part",
      enabled: () => !readOnly && instances.some((i) => i.fixed), disabledReason: () => editReason ?? "Nothing is fixed", run: () => fixList(instances, false, "Unfixed every part"),
    },
    {
      id: "assembly.conveyor", label: "Conveyor belt", group: "feature", icon: PathConveyor, keywords: ["conveyor", "belt", "path", "pulley", "drum", "idler", "cleats", "transport"],
      description: "A belt through the selected pulleys or idlers, in the order picked; parts attached to it ride along as the driving pulley turns",
      enabled: () => !pathReason("belt"), disabledReason: () => pathReason("belt"), run: () => createPathDrive("belt"),
    },
    {
      id: "assembly.chain", label: "Chain on rail", group: "feature", icon: PathChain, keywords: ["chain", "sprocket", "chainring", "cassette", "bicycle", "rail", "links", "tensioner", "derailleur"],
      description: "A roller chain through the selected sprockets, idlers and rails, in the order picked, in whole links with a tensioner",
      enabled: () => !pathReason("chain"), disabledReason: () => pathReason("chain"), run: () => createPathDrive("chain"),
    },
    {
      id: "assembly.autoMate", label: "Auto-mate", group: "feature", icon: Wand2, keywords: ["mate", "auto", "smart", "coaxial", "fasten", "joint", "snap", "align"],
      description: "Automatically detects coaxial shafts/holes, multi-bolt patterns, orthogonal guide rails, and facing planes to propose conflict-free mates",
      enabled: () => !editReason && instances.length > 1, disabledReason: () => editReason ?? "Insert two parts or more first", run: () => openAutoMate(),
    },
    {
      id: "assembly.interference", label: "Check interference", group: "feature", icon: ShieldAlert, keywords: ["clash", "collision", "overlap", "interference"],
      description: "Finds parts that overlap, in the whole assembly or the selection",
      enabled: () => instances.length > 1, disabledReason: () => "Insert two parts or more first", run: openInterference,
    },
    {
      id: "assembly.enclosure", label: "Board & enclosure", group: "feature", icon: Cpu, keywords: ["pcb", "board", "enclosure", "case", "electronics", "lid", "standoff", "panel", "dxf"],
      description: "Imports a PCB, builds an enclosure around it, checks clearances and exports a panel",
      enabled: () => session.kind === "remote", disabledReason: () => "Board and enclosure need a Thrivima server", run: () => setEnclosureOpen(true),
    },
    {
      id: "assembly.exportUrdf", label: "Export URDF", group: "feature", icon: Bot, keywords: ["robot", "ros", "lerobot", "urdf", "export"],
      description: "Writes the robot: links from rigid groups, joints from revolute and slider mates with their limits, one mesh per link",
      enabled: () => !robotTools.exportReason, disabledReason: () => robotTools.exportReason, run: () => robotTools.openExport("urdf"),
    },
    ...robotTools.commands,
    {
      id: "assembly.mobileBase", label: "Mobile base", group: "feature", icon: Car, keywords: ["robot", "drive", "drivetrain", "chassis", "wheels", "mecanum", "omni", "swerve", "tank", "differential", "robocon", "base"],
      description: "Builds a robot base from library parts: plate, gearmotors, bearings, wheels or tracks and screws, with wheel joints and a drive you can steer in the Drive tab",
      enabled: () => !editReason && !!importDocument(), disabledReason: () => editReason ?? (importDocument() ? null : "Mobile bases are built from library parts, which need a Thrivima server"), run: () => setBaseOpen(true),
    },
    {
      id: "assembly.drive", label: "Drive the base", group: "feature", icon: Gamepad2, keywords: ["drive", "odometry", "mobile base", "wheels", "joystick", "keyboard", "teleop"],
      description: "Opens the Drive tab: drive the base at a velocity or with the keyboard or a gamepad, with odometry and wheel speeds",
      enabled: () => hasDrive, disabledReason: () => (hasDrive ? null : "Build a mobile base first"), run: () => setDockTab("drive"),
    },
    {
      id: "assembly.teleop", label: "Teleoperation", group: "feature", icon: Gamepad2, keywords: ["teleop", "leader", "follower", "lerobot", "so-101", "pair", "mirror"],
      description: "Opens the Teleop panel: pair this assembly with another so its joints drive the other's, calibrate the pairing, record what the follower does",
      enabled: () => teleopTab, disabledReason: () => (teleopTab ? null : "Add a second assembly to pair this one with"), run: () => setDockTab("teleop"),
    },
    {
      id: "assembly.mateLabels.all", label: "Show every mate's labels", group: "view", icon: Tags, keywords: ["triads", "connectors", "markers"],
      description: "Every mate draws its connector triads and labels", enabled: () => labelMode !== "all", disabledReason: () => "Every mate's labels are shown",
      run: () => setMateLabels("all"),
    },
    {
      id: "assembly.mateLabels.selected", label: "Show the selected mate's labels only", group: "view", icon: Tags, keywords: ["triads", "connectors", "markers", "clutter", "hide"],
      description: "Only the selected or hovered mate draws its triads and labels; joints keep their markers", enabled: () => labelMode !== "selected", disabledReason: () => "Only the selected mate's labels are shown",
      run: () => setMateLabels("selected"),
    },
    {
      id: "assembly.mateLabels.none", label: "Hide mate labels", group: "view", icon: Tags, keywords: ["triads", "connectors", "markers", "clutter"],
      description: "No mate triads, labels or markers in the view", enabled: () => labelMode !== "none", disabledReason: () => "Mate labels are hidden",
      run: () => setMateLabels("none"),
    },
    {
      id: "assembly.colourByLink", label: colourByLink ? "Stop colouring by link" : "Colour by link", group: "view", icon: Palette, keywords: ["rigid", "group", "tint"],
      description: "Gives each rigid group its own tint", enabled: () => groups.length > 0, disabledReason: () => "Make a rigid group first", run: () => setColourByLink(!colourByLink),
    },
    {
      id: "assembly.colourByInstance", label: colourByInstance ? "Colour by material" : "Colour by instance", group: "view", icon: Palette,
      description: "Switches between each part's own material and a distinct tint per instance", run: () => setColourByInstance(!colourByInstance),
    },
  ];
  useCommands("tab", commands, [readOnly, selInst.length, mode, !!draft, measuring, selected.size > 0, selectedMate, lastKind, mateReason, colourByInstance, !!driving, robotTools.exportReason, labelMode, colourByLink, groups.length, instances.length,
    robotTools.ik, robotTools.reachStatus, robotTools.trajOpen, jointMates.length, ...dic.commandDeps]);

  // ------------------------------------------------------------- context menus (UX-B, UX-C)
  const help = (topic: string): MenuItem => ({ label: "How this tool works", icon: CircleHelp, onSelect: () => openHelp(topic) });
  // ------------------------------------------------- Assistant: Ask AI about this item (questions only here)
  /** The model context: picked instances (and faces), the instance tree, mates, variables, units, camera. */
  const viewContextInput = (refs: readonly string[]): ViewContextInput => {
    const last = lastToast();
    const label = (r: string) => {
      const id = r.startsWith("instance:") ? r.slice(9) : r;
      const inst = instById.get(id);
      return inst ? `${displayName(inst.name)}${inst.kind === "assembly" ? " (sub-assembly)" : ""}` : r;
    };
    return {
      tab: { kind: "assembly", name: tab?.name ?? "Assembly" },
      document: doc.name,
      picked: refs.map((r) => ({ ref: r, label: label(r) })),
      variables: Object.entries(doc.variables ?? {}).map(([name, expr]) => ({ name, expr: String(expr) })),
      // The tree an assembly has: its instances (and mates, named after what they join).
      features: [
        ...instances.map((i) => ({ name: displayName(i.name), kind: i.kind === "assembly" ? "sub-assembly" : "part instance", suppressed: !!i.suppressed || !!i.hidden })),
        ...mates.map((m) => {
          const r = solve?.mates.find((x) => x.id === m.id);
          const bad = r && (r.status === "unsatisfied" || r.status === "invalid");
          return { name: m.name ?? `${m.kind} mate`, kind: `${m.kind} mate`, suppressed: !!m.suppressed, ...(bad ? { status: "error" as const, message: r.message ?? r.status } : r?.status === "redundant" ? { status: "warning" as const, message: "redundant" } : {}) };
        }),
      ],
      units,
      camera: viewport.current?.cameraPose?.() ?? null,
      lastMessage: last && Date.now() - last.at < 10 * 60_000 ? { tone: last.tone, title: last.title, ...(last.description ? { description: last.description } : {}) } : null,
      counts: { bodies: instances.length, faces: 0 },
      ...(solveMs != null ? { solveMs } : {}),
    };
  };
  const ctxRef = useRef(viewContextInput);
  ctxRef.current = viewContextInput;
  const selRef = useRef(selected);
  selRef.current = selected;
  // @ in the Assistant (ai/agent/mentions.ts): instances and mates as they are when the list opens.
  const mentionsRef = useRef(() => assemblyMentions(instances, mates, selected));
  mentionsRef.current = () => assemblyMentions(instances, mates, selected);
  // The Assistant edits the assembly, typed or spoken (ai/agent/assembly): mates, joints, poses, animations, explode
  // steps; it plays animations and shows the exploded view here, and pictures the view with Google AI.
  const explodeLive = useRef({ value: explode, steps: explodeSteps.length });
  explodeLive.current = { value: explode, steps: explodeSteps.length };
  const explodeAnim = useRef(0);
  useEffect(() => () => cancelAnimationFrame(explodeAnim.current), []);
  const showExploded = useCallback((fraction: number) => {
    cancelAnimationFrame(explodeAnim.current);
    const { value: from, steps: n } = explodeLive.current;
    const to = Math.max(0, Math.min(1, fraction)) * n;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t0 = performance.now(), ms = reduce ? 0 : 900;
    const tick = (now: number) => {
      const k = ms ? Math.min(1, (now - t0) / ms) : 1;
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      setExplode(from + (to - from) * e);
      if (k < 1) explodeAnim.current = requestAnimationFrame(tick);
    };
    explodeAnim.current = requestAnimationFrame(tick);
  }, []);
  const asmLive = useRef({ instances, mates, worldBoxes, bodies, name: tab?.name ?? "Assembly" });
  asmLive.current = { instances, mates, worldBoxes, bodies, name: tab?.name ?? "Assembly" };
  const asmHost = useMemo((): AsmSurfaceHost => ({
    tabId,
    tabName: () => asmLive.current.name,
    doc: () => session.doc(),
    apply: (op, label) => !readOnly && session.apply(op, { label }),
    readOnlyReason: () => editReason,
    regenFor: (t, configuration) => regenFor(t, configuration),
    ...(regenPreviewFor ? { regenPreviewFor } : {}),
    selection: () => [...selRef.current],
    nextId: () => newId(""),
    playAnimation: (id, loop) => window.dispatchEvent(new CustomEvent("graphicad:play-trajectory", { detail: { id, loop } })),
    stopAnimation: () => window.dispatchEvent(new CustomEvent("graphicad:play-trajectory", { detail: { stop: true } })),
    showExploded,
    openAutoMate: (scope) => openAutoMateRef.current(scope),
    onOpenTab,
    undo: () => session.undo(),
    reveal: (ids) => {
      const have = new Set(asmLive.current.instances.map((i) => i.id));
      const keep = ids.filter((id) => have.has(id));
      if (keep.length) setSelected(new Set(keep));
    },
    context: () => ctxRef.current([...selRef.current].map((id) => `instance:${id}`)),
    mentions: () => mentionsRef.current(),
    mentionExists: (ref) => assemblyRefExists(asmLive.current.instances, asmLive.current.mates, ref),
    selectMate: (id) => {
      if (!asmLive.current.mates.some((m) => m.id === id)) return;
      setSelected(new Set());
      setSelectedMate(id);
    },
    picture: async () => {
      const live = asmLive.current;
      if (!live.instances.length) return null;
      // The parts as placed now (pose and explode included) in their own colours, alone on white, from the side the
      // user looks at them.
      const shown = live.bodies.filter((b) => !b.ghost && b.positions.length);
      if (!shown.length) return null;
      const blob = await renderShot(
        shown.map((b) => ({ body: { positions: b.positions, indices: b.indices, matrix: b.matrix ?? null }, look: { tint: b.appearance?.tint ?? (b.color ? ([b.color[0], b.color[1], b.color[2]] as const) : null) } })),
        viewport.current?.cameraPose?.() ?? null,
      );
      const boxes = Object.values(live.worldBoxes).map((b) => b.split(",").map(Number));
      const size = boxes.length
        ? ([0, 1, 2].map((k) => Math.round(Math.max(...boxes.map((b) => b[k + 3])) - Math.min(...boxes.map((b) => b[k])))) as [number, number, number])
        : undefined;
      return { part: `asm:${tabId}`, name: live.name, size, reference: { mimeType: "image/png", data: await base64Of(blob) } };
    },
    stats: () => ({ instances: asmLive.current.instances.length, mates: asmLive.current.mates.length, selected: selRef.current.size }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [tabId, session, readOnly, editReason, regenFor, showExploded, onOpenTab]);
  const askSurface = useMemo(() => assemblySurface(asmHost), [asmHost, instances.length, mates.length, selected.size]);
  useAgentSurfacePanel(askSurface, [instances.length, mates.length, selected.size, readOnly], {
    description: "Open the assistant: change the assembly by asking (mates, joints, poses, animations, the exploded view) or ask about it; each request is one undo step",
    context: () => ctxRef.current([...selRef.current].map((id) => `instance:${id}`)),
  });
  /** "Ask AI about this item" on instances: a preset asks at once; capture happens only now. */
  const askAbout = (list: readonly Instance[], preset?: AskPreset) => {
    void runCommand("panel.assistant");
    setSelected(new Set(list.map((i) => i.id)));
    const refs = list.map((i) => `instance:${i.id}`);
    const labels = list.map((i) => ({ label: displayName(i.name) }));
    // Your own question names the instances with @ (the model gets their refs in <references>).
    const all = mentionsRef.current();
    const mentions = refs.map((r) => all.find((m) => m.ref === r)).filter((m): m is NonNullable<typeof m> => !!m);
    const own = !preset && mentions.length === refs.length && refs.length > 0;
    askAssistant({
      prompt: preset ? presetMessage(preset, labels) : own ? `${mentions.map((m) => `@${m.label}`).join(" ")} ` : askPrompt(labels.length === 1 ? labels[0].label : `${labels.length} instances`, refs),
      ...(own ? { mentions } : {}),
      capture: { outline: true },
      context: () => buildViewContext(ctxRef.current(refs), { preset, perf: preset === "slow", capturedAt: new Date().toISOString() }),
      contextLabel: preset === "slow" ? "Model context + rebuild profile" : "Model context",
      send: !!preset,
    });
  };
  const askMenu = (list: readonly Instance[]): MenuItem => ({
    kind: "submenu",
    label: "Ask AI about this item",
    icon: Sparkles,
    items: [
      ...ASK_PRESETS.map((p) => ({ label: p.label, onSelect: () => askAbout(list, p.id) })),
      { kind: "separator" as const },
      { label: "Ask your own question…", onSelect: () => askAbout(list) },
    ],
  });

  const instanceMenu = (inst: Instance, hit: PickHit | null): MenuItem[] => {
    // A right-click on an unselected instance selects it; on a selected one it keeps the selection.
    const list = selected.has(inst.id) ? selInst : [inst];
    if (!selected.has(inst.id)) setSelected(new Set([inst.id]));
    const dof = solve?.instance_dof?.[inst.id];
    const free = !inst.fixed && (dof == null || dof > 0);
    const face = (hit?.kind === "face" || hit?.kind === "edge") && hit.body === inst.id ? faceHit(hit, 0) : null;
    const guess = face ? guessMateKind(face.type ? { type: face.type } : null, null) : null;
    const suggested: MenuItem[] = [];
    if (free && instances.length > 1 && !readOnly) {
      const k = guess?.strong ? guess.kind : lastKind;
      suggested.push({
        label: face ? `Add ${mateKindInfo(k).label.toLowerCase()} mate here` : "Add mate", icon: mateKindInfo(k).icon,
        onSelect: () => startMate(k, face ? { instance: face.instance, ref: face.ref, type: face.type, frame: face.frame, snap: face.snap, attach: face.attach } : null),
      });
    }
    const axis = !face && list.length === 1 ? axisPick(inst) : null;
    if (axis && !readOnly && instances.length > 1) {
      suggested.push({ label: "Add joint on its axis", icon: mateKindInfo("revolute").icon, onSelect: () => startMate("revolute", axis, true) });
    }
    if (list.length === 2) suggested.push({ label: "Measure distance", icon: MeasureIcon, shortcut: "M", onSelect: () => startMeasure(list.map((i) => `body:${i.id}`)) });
    if (list.length > 1 && !readOnly) suggested.push({ label: "Auto-mate selected parts…", icon: Wand2, onSelect: () => openAutoMate("selected") });
    if (list.length > 1 && !readOnly) suggested.push({ label: "Make rigid group", icon: Boxes, onSelect: () => makeGroup(list) });
    if (list.length === 2 && !readOnly) {
      suggested.push(asBuiltMenu({
        a: list[0], b: list[1], disabled: editReason, newId, mates, set, entry,
        done: (title, description) => toast({ title, description }),
      }));
    }
    if (list.length > 1 && !readOnly) suggested.push({ label: "Add explode step", icon: ExplodeStep, onSelect: () => openExplodeFor(list) });
    if (face && hit) suggested.push(...insertSources().flatMap((s) => s.menuItems?.(insertCtx, { instance: inst.id, ref: hit.ref, point: hit.point }) ?? []));
    const configs = list.length === 1 && !isLinked(inst.source) && inst.kind !== "assembly" ? configsOf(inst.source.tab) : [];
    const own: MenuItem[] = [
      { label: list.every((i) => i.fixed) ? "Unfix" : "Fix in place", icon: Anchor, onSelect: () => setFixed(list, !list.every((i) => i.fixed)), ...offWhen(editReason) },
      { label: "Zoom to", icon: Scan, onSelect: () => viewport.current?.zoomToSelection() },
      { label: "Measure", icon: MeasureIcon, shortcut: "M", onSelect: () => startMeasure(list.length === 2 ? list.map((i) => `body:${i.id}`) : []) },
      ...(list.length === 1 ? inContext.menuFor(inst) : []),
      ...dic.menuFor(),
      { label: "Isolate", icon: Focus, onSelect: () => setHidden(instances.filter((i) => !list.includes(i) && !i.hidden), true), ...offWhen(editReason) },
      ...(() => {
        const m = appearance.menu([inst.id, ...list.filter((i) => i.id !== inst.id).map((i) => i.id)]);
        return m ? [m] : [];
      })(),
      ...(list.length === 1 ? [source.menu(inst)].filter((m): m is MenuItem => !!m) : []),
      ...(() => {
        const m = instanceExportMenu(list, partFiles(list), bodyOf, toast);
        return m ? [m] : [];
      })(),
      ...robotTools.instanceMenuItems(list),
      ...(configs.length
        ? [{
            kind: "submenu" as const, label: "Configuration", icon: Part,
            items: [{ value: "", label: "Default configuration" }, ...configs.map((c) => ({ value: c, label: c }))].map((c) => ({
              kind: "radio" as const, group: "cfg", label: c.label, value: c.value, checked: (inst.source.configuration ?? "") === c.value,
              onSelect: () => set([entry("instances", inst.id, { ...inst, source: { ...inst.source, configuration: c.value || null } })]),
            })),
          }]
        : []),
    ];
    const generic: MenuItem[] = [
      { label: "Rename", icon: TextCursorInput, shortcut: "F2", onSelect: () => setRenaming(inst.id), ...offWhen(editReason ?? (list.length > 1 ? "Select one instance to rename it" : null)) },
      { label: "Copy name", icon: Copy, onSelect: () => copyText(displayName(inst.name)) },
      askMenu(list),
      { label: "Generate image", icon: ImagePlus, onSelect: () => void runCommand("assistant.advertise") },
      { label: list.every((i) => i.hidden) ? "Show" : "Hide", icon: list.every((i) => i.hidden) ? Eye : EyeOff, onSelect: () => setHidden(list, !list.every((i) => i.hidden)), ...offWhen(editReason) },
      help("tool:assembly"),
      { label: list.length > 1 ? `Delete ${list.length} instances` : "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: () => deleteInstances(list), ...offWhen(editReason) },
    ];
    return sectionedMenu(suggested, own, generic);
  };
  const mateMenu = (m: Mate): MenuItem[] => {
    setSelectedMate(m.id);
    setSelected(new Set());
    const st = mateStatus(m.id);
    const suggested: MenuItem[] = [];
    if (st && (st.status === "unsatisfied" || st.status === "invalid")) suggested.push({ label: `Edit mate: ${mateProblem(st.status, st.message)}`, icon: Pencil, onSelect: () => editMate(m.id), ...offWhen(editReason) });
    if (ANIMATABLE.has(m.kind) && !m.suppressed) suggested.push({ label: "Animate", icon: Play, onSelect: () => setDriving({ mate: m.id, value: st?.values?.[0]?.value ?? 0, playing: true }) });
    const own: MenuItem[] = [
      { label: "Edit", icon: Pencil, onSelect: () => editMate(m.id), ...offWhen(editReason) },
      { label: "Flip", icon: FlipVertical2, onSelect: () => patchMate(m, { flip: !m.flip }), ...offWhen(editReason) },
      { label: "Rotate 90°", icon: RotateCw, onSelect: () => patchMate(m, { angle_offset: (m.angle_offset + 90) % 360 }), ...offWhen(editReason) },
      { label: m.suppressed ? "Unsuppress" : "Suppress", icon: Ban, onSelect: () => patchMate(m, { suppressed: !m.suppressed }), ...offWhen(editReason) },
    ];
    const generic: MenuItem[] = [
      { label: "Rename", icon: TextCursorInput, shortcut: "F2", onSelect: () => setRenaming(m.id), ...offWhen(editReason) },
      { label: "Copy name", icon: Copy, onSelect: () => copyText(m.name) },
      help("tool:mate"),
      { label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: () => deleteMate(m), ...offWhen(editReason) },
    ];
    return sectionedMenu(suggested, own, generic);
  };
  const canvasMenu = (): MenuItem[] => {
    const loose = instances.filter((i) => !i.fixed && (solve?.instance_dof?.[i.id] ?? 6) > 0);
    const suggested: MenuItem[] = [];
    if (!instances.length) suggested.push({ label: "Insert part", icon: InsertPart, onSelect: () => setInsertOpen(true), ...offWhen(editReason) });
    else if (loose.length && instances.length > 1) suggested.push({ label: `Add mate: ${plural(loose.length, "part", "parts")} can still move`, icon: mateKindInfo(lastKind).icon, onSelect: () => startMate(), ...offWhen(mateReason) });
    const own: MenuItem[] = [
      { label: "Insert part", icon: InsertPart, onSelect: () => setInsertOpen(true), ...offWhen(editReason) },
      { label: "Add mate", icon: mateKindInfo(lastKind).icon, onSelect: () => startMate(), ...offWhen(mateReason) },
      { label: measuring ? "Stop measuring" : "Measure", icon: MeasureIcon, shortcut: "M", onSelect: toggleMeasure, ...offWhen(!instances.length ? "Insert a part first" : null) },
      { label: mode === "move" ? "Stop dragging parts" : "Drag parts", icon: DragParts, onSelect: () => { if (mode !== "move") stopMeasure(); setMode(mode === "move" ? "select" : "move"); }, ...offWhen(editReason) },
      { label: colourByInstance ? "Colour by material" : "Colour by instance", icon: Palette, onSelect: () => setColourByInstance(!colourByInstance) },
      { label: "Fit view", icon: Scan, shortcut: "F", onSelect: () => viewport.current?.fit() },
      ...(instances.length ? [{ label: "Generate image", icon: ImagePlus, onSelect: () => void runCommand("assistant.advertise") }] : []),
      ...(instances.some((i) => i.hidden) ? [{ label: "Show all parts", icon: Eye, onSelect: () => setHidden(instances.filter((i) => i.hidden), false), ...offWhen(editReason) }] : []),
    ];
    return sectionedMenu(suggested, own, [help("tool:assembly")]);
  };
  const onCanvasMenu = (hit: PickHit | null, at: { x: number; y: number }) => {
    if (draft) return;
    const inst = hit?.body ? instById.get(hit.body) : undefined;
    openContextMenuAt(at.x, at.y, inst ? instanceMenu(inst, hit) : canvasMenu());
  };
  const [explodeOpen, setExplodeOpen] = useState(false);
  /** Shows the view exploded up to step `upTo` (0: assembled), refitting if a part would leave the view. */
  const showExplode = (upTo: number) => {
    setExplode(Math.max(0, upTo));
    framing.current = "*";
  };
  const moveStep = (id: string, dir: -1 | 1) => {
    const keys = reorder(explodeSteps, id, dir, local.orderKeyBetween);
    if (keys) set(explodeSteps.filter((s) => s.order !== keys[s.id]).map((s) => entry("explode_steps", s.id, { ...s, order: keys[s.id] })));
  };
  const deleteStep = (step: ExplodeStepEntry) => {
    const i = explodeSteps.findIndex((s) => s.id === step.id);
    if (!set([entry("explode_steps", step.id, null)])) return;
    if (explode > explodeSteps.length - 1) setExplode(Math.max(0, explodeSteps.length - 1));
    undoToast(`Deleted step ${i + 1}`, () => set([entry("explode_steps", step.id, step)]));
  };
  const openExplodeFor = (list: Instance[]) => {
    setSelected(new Set(list.map((i) => i.id)));
    setExplodeOpen(true);
  };

  // ------------------------------------------------------------- measurement (assemblyMeasure.ts)
  const measureCtx: AssemblyMeasureContext = useMemo(
    () => ({ instById, poseOf, bodyOf, subLeavesOf: (id) => subDraws.out.get(id) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [instById, poseOf, parts, drawnBodies, subDraws.out],
  );
  const validMeasureRefs = useMemo(
    () =>
      measureRefs.filter((r) => {
        const p = parseAssemblyMeasureRef(r);
        const inst = p ? instById.get(p.instanceId) : undefined;
        return !!inst && !inst.suppressed && !inst.hidden;
      }),
    [measureRefs, instById],
  );
  const asmMeasurePair = useMemo(
    () => (measuring && !draft && validMeasureRefs.length === 2 ? measureAssemblyPair(validMeasureRefs[0], validMeasureRefs[1], measureCtx) : null),
    [measuring, draft, validMeasureRefs, measureCtx],
  );
  const asmPreviewPair = useMemo(
    () =>
      measuring && !draft && validMeasureRefs.length === 1 && measureHover && measureHover !== validMeasureRefs[0]
        ? measureAssemblyPair(validMeasureRefs[0], measureHover, measureCtx)
        : null,
    [measuring, draft, validMeasureRefs, measureHover, measureCtx],
  );
  const asmSingleRef = measuring && !draft ? (validMeasureRefs.length === 1 ? validMeasureRefs[0] : validMeasureRefs.length === 0 ? measureHover : null) : null;
  const asmSingle = useMemo(
    () => (asmSingleRef ? measureAssemblySingle(asmSingleRef, measureCtx, units) : null),
    [asmSingleRef, measureCtx, units],
  );
  const asmMeasureNames = useMemo(
    () => validMeasureRefs.map((r) => describeAssemblyMeasureRef(r, measureCtx)),
    [validMeasureRefs, measureCtx],
  );
  const asmHoverName = useMemo(
    () => (measuring && !draft && measureHover ? describeAssemblyMeasureRef(measureHover, measureCtx) : null),
    [measuring, draft, measureHover, measureCtx],
  );
  // Quick distance between two selected parts even outside Measure mode.
  const quickSelIds = !measuring && !draft && selInst.length === 2 ? `${selInst[0].id}|${selInst[1].id}` : "";
  const quickSelPair = useMemo(
    () => (quickSelIds ? measureAssemblyPair(`body:${selInst[0].id}`, `body:${selInst[1].id}`, measureCtx) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [quickSelIds, measureCtx],
  );

  // ------------------------------------------------------------- highlights, triads, markers
  const highlights = useMemo(() => {
    const out: { refs: string[]; style: "select" | "select-2" | "error" | "preselect" }[] = [];
    if (draft) {
      const err = preview?.result.state === "error";
      if (draft.picks[0]) out.push({ refs: [draft.picks[0].ref], style: err ? "error" : "select" });
      if (draft.picks[1]) out.push({ refs: [draft.picks[1].ref], style: err ? "error" : "select-2" });
      // Stored connectors (editing) have no face: the whole part shows the pick colour.
      for (const [k, p] of draft.picks.entries()) if (p?.connectorId) out.push({ refs: [`body:${p.instance}`], style: err ? "error" : k ? "select-2" : "select" });
      return out;
    }
    if (measuring) {
      if (validMeasureRefs[0]) out.push({ refs: [highlightRefOf(validMeasureRefs[0])], style: "select" });
      if (validMeasureRefs[1]) out.push({ refs: [highlightRefOf(validMeasureRefs[1])], style: "select-2" });
      return out;
    }
    if (flash) out.push({ refs: [`body:${flash[0]}`], style: "select" }, { refs: [`body:${flash[1]}`], style: "select-2" });
    // Interference: every clashing part in the error colour, the pair picked in the list in the pick colours.
    const picked = clash?.picked != null ? clash.clashes?.[clash.picked] : undefined;
    if (picked) out.push({ refs: [`body:${picked.a}`], style: "select" }, { refs: [`body:${picked.b}`], style: "select-2" });
    const clashing = [...clashIds].filter((id) => id !== picked?.a && id !== picked?.b).map((id) => `body:${id}`);
    if (clashing.length) out.push({ refs: clashing, style: "error" });
    const hovered = review?.hover != null ? review.proposal?.links[review.hover] : undefined;
    if (hovered) out.push({ refs: hovered.instances.map((id) => `body:${id}`), style: "select" });
    const amFocusId = autoMate?.hover ?? autoMate?.previewId ?? null;
    const amFocus = amFocusId ? autoMate?.proposals.find((x) => x.id === amFocusId) : undefined;
    if (amFocus) {
      out.push(
        { refs: [`${amFocus.a.instance}/${amFocus.a.faceRef}`], style: "select" },
        { refs: [`${amFocus.b.instance}/${amFocus.b.faceRef}`], style: "select-2" },
      );
    }
    const m = mateOf(hoverMate) ?? mateOf(selectedMate);
    if (m) {
      const [a, b] = mateInstances(m);
      if (a) out.push({ refs: [`body:${a}`], style: "select" });
      if (b) out.push({ refs: [`body:${b}`], style: "select-2" });
    }
    // An iteration tried on that clashes (both parts red); a blinked variant's differing parts (outlined).
    out.push(...dic.highlights);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, measuring, validMeasureRefs, preview?.result.state, flash, hoverMate, selectedMate, mates, connectors, clash?.picked, clash?.clashes, clashIds, review?.hover, review?.proposal, autoMate?.hover, autoMate?.previewId, autoMate?.proposals, dic.highlights]);
  // While a field waits for a pick, the face or edge under the cursor pre-highlights (UX-F step 2); one already picked keeps its pick colour.
  const freshHover = candidate;
  const hoverRefForView = draft
    ? chipHover != null ? draft.picks[chipHover]?.ref ?? null : freshHover?.ref ?? null
    : section.picking ? sectionHover : measuring ? (measureHover ? highlightRefOf(measureHover) : null) : hoverBody ? `body:${hoverBody}` : null;

  // Triads (viewport/mateTriads.ts): every mate's connectors, the picks and the hover while adding one, and where the parts will land.
  const triadLayer = useRef<MateTriadLayer | null>(null);
  useEffect(() => {
    if (!overlay) return;
    const layer = new MateTriadLayer(overlay);
    triadLayer.current = layer;
    return () => {
      layer.dispose();
      triadLayer.current = null;
    };
  }, [overlay]);
  // Framing and the view controls keep clear of the mate dialog, so the picks' triads and their labels are never under it.
  const sideInsets = useDialogInsets(canvasRef, ".dt-mate-dialog", !!draft);
  // A phone docks the mate dialog along the bottom: its height is the inset, not the whole width (phoneFraming.ts).
  const phone = usePhone();
  const [dockedInsets, setDockedInsets] = useState<typeof sideInsets>(undefined);
  useLayoutEffect(() => {
    const host = canvasRef.current;
    const card = phone && draft ? host?.querySelector<HTMLElement>(".dt-mate-dialog") : null;
    if (!host || !card) return setDockedInsets(undefined);
    const measure = () => {
      const next = cardInsets(host.getBoundingClientRect(), card.getBoundingClientRect(), true);
      setDockedInsets((prev) => (prev && prev.bottom === next.bottom && prev.left === next.left && prev.right === next.right ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    ro.observe(card);
    return () => ro.disconnect();
  }, [phone, !!draft]);
  const insets = phone ? dockedInsets : sideInsets;
  insetsLive.current = insets;
  // Opening the dialog over the parts frames them once in the room it leaves, so the picks and their triads are not
  // under it. Only in answer to Add mate: the camera never moves by itself while the dialog stays open.
  const framedForDialog = useRef(false);
  useEffect(() => {
    if (!draft) {
      framedForDialog.current = false;
      return;
    }
    const ov = viewport.current?.overlay();
    const card = canvasRef.current?.querySelector<HTMLElement>(".dt-mate-dialog");
    if (!insets || framedForDialog.current || !ov || !card) return;
    framedForDialog.current = true;
    const host = ov.dom.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const covered = instances.some((inst) => {
      const b = inst.hidden || inst.suppressed ? undefined : bodyOf(inst);
      const box = b ? boxOf(b.positions, poseOf(inst)) : null;
      if (!box) return false;
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 8; k++) {
        const p = ov.project([k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]]);
        x0 = Math.min(x0, host.left + p.x); x1 = Math.max(x1, host.left + p.x); y0 = Math.min(y0, host.top + p.y); y1 = Math.max(y1, host.top + p.y);
      }
      return x0 < c.right && c.left < x1 && y0 < c.bottom && c.top < y1;
    });
    if (covered) viewport.current?.fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!draft, insets]);
  const pickErr = !!draft && preview?.result.state === "error";
  const snapTag = (which: "A" | "B", snap?: SnapKind) => (snap ? `${which} · ${SNAP_SHORT[snap]}` : which);
  /** B's connector is stored facing into its face; drawn, its axis points out like A's. */
  const shownFrame = (slot: 0 | 1, f: DraftPick["frame"]) => (slot ? { origin: f.origin, x: f.x, z: [-f.z[0], -f.z[1], -f.z[2]] as Vec3 } : f);
  const triadSpecs: TriadSpec[] = [];
  const pending: PendingMarker[] = [];
  if (draft) {
    draft.picks.forEach((p0, k) => {
      if (!p0) return;
      const slot = k as 0 | 1;
      // As-built, the connectors are where the joint will be: A's (flipped when asked), and B's on top of it.
      const p = draftParts && draft.asBuilt ? (slot ? draftParts.pb : draftParts.pa) : p0;
      triadSpecs.push({ key: `pick-${k}`, style: pickErr ? "error" : slot ? "select-2" : "select" });
      const w = frameToWorld(draft.asBuilt && draftParts ? p.frame : shownFrame(slot, p.frame), poseOfId(p.instance));
      if (w) pending.push({ id: `pick-${k}`, frame: w, role: slot ? "b" : "a", label: snapTag(slot ? "B" : "A", p.snap) });
    });
    if (freshHover && draft.active != null) {
      triadSpecs.push({ key: "hover", style: "preselect" });
      const w = frameToWorld(shownFrame(draft.active, freshHover.frame), poseOfId(freshHover.instance));
      if (w) pending.push({ id: "hover", frame: w, role: draft.active ? "b" : "a", label: snapTag(draft.active ? "B" : "A", freshHover.snap) });
    }
  } else {
    const m = mateOf(hoverMate) ?? mateOf(selectedMate);
    if (m && connectors[m.a]) triadSpecs.push({ key: "mate-a", style: "select" });
    if (m && connectors[m.b]) triadSpecs.push({ key: "mate-b", style: "select-2" });
  }
  // F26: with many mates only the selected (or hovered) one draws its triads and labels, unless the user chose otherwise.
  const labelled = (m: Mate) => labelMode === "all" || (labelMode !== "none" && (m.id === selectedMate || m.id === hoverMate));
  const matesWorld: MateWorld[] = mates.filter((m) => m.id !== draft?.editing && labelled(m)).flatMap((m) => {
    const visible = (c: Connector | undefined) => {
      const i = c && instById.get(c.instance);
      return !!i && !i.hidden && !i.suppressed;
    };
    const ca = connectors[m.a], cb = connectors[m.b];
    if (!visible(ca) && !visible(cb)) return [];
    const af = visible(ca) ? connectorFrame(ca) : null;
    return [{
      id: m.id, name: m.name, suppressed: m.suppressed, status: mateStatus(m.id)?.status, selected: !draft && (selectedMate === m.id || hoverMate === m.id),
      // Flip is a half-turn about the connector's X, applied before the part's pose, as the solver does it.
      a: af ? frameToWorld(m.flip ? { origin: af.origin, x: af.x, z: [-af.z[0], -af.z[1], -af.z[2]] } : af, poseOfId(ca.instance)) : null,
      b: visible(cb) ? frameToWorld(connectorFrame(cb), poseOfId(cb.instance)) : null,
    }];
  });
  const landingFrames = (() => {
    if (!landing.ghost || !landing.picks) return null;
    const [pa, pb] = landing.picks;
    const a = frameToWorld(pa.frame, landing.ghost[pa.instance] ?? poseOfId(pa.instance));
    const b = frameToWorld(pb.frame, landing.ghost[pb.instance] ?? poseOfId(pb.instance));
    return a && b ? { a, b } : null;
  })();
  const triadDraws = collectMateTriads({ mates: matesWorld, pending, preview: landingFrames })
    .map((d) => (pickErr && d.pending && d.id.startsWith("pick-") ? { ...d, error: true } : d));
  const triadKey = JSON.stringify(triadDraws);
  useEffect(() => {
    triadLayer.current?.set(triadDraws, theme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triadKey, theme, overlay]);

  const markers: MarkerSpec[] = draft || mode === "move" || labelMode === "none"
    ? []
    : mates.filter((m) => labelMode === "all" || m.id === selectedMate || m.id === hoverMate || ANIMATABLE.has(m.kind)).flatMap((m) => {
        const a = connectors[m.a];
        if (!a) return [];
        const st = mateStatus(m.id)?.status;
        const state: MarkerSpec["state"] = m.suppressed ? "suppressed" : st === "unsatisfied" || st === "invalid" ? "error" : selectedMate === m.id ? "selected" : hoverMate === m.id ? "hover" : "normal";
        return [{ id: m.id, at: worldFrame(a.instance, connectorFrame(a)).origin, icon: mateKindInfo(m.kind).icon, label: m.name, state, joint: { kind: m.kind, flip: m.flip, frame: worldFrame(a.instance, connectorFrame(a)) } }];
      });

  // ------------------------------------------------------------- closed-loop simulation feedback
  const simFeedback = useMemo(() => collectSimFeedbackForDoc(doc).forAssembly(tabId), [doc, tabId]);
  const primarySim = simFeedback[0] ?? null;
  const simJointPeaks = useMemo(() => mapAssemblySimJointPeaks(simFeedback, jointMates), [simFeedback, jointMates]);
  const openOrCreateSim = () => {
    if (primarySim) {
      onOpenTab?.(primarySim.simTabId);
      return;
    }
    if (readOnly) return;
    const created = buildCreateSimTabOp(doc, tabId, hasDrive, local.orderKeyBetween);
    if (session.apply(created.op, { label: `Created ${created.tabName}` })) {
      onOpenTab?.(created.tabId);
    }
  };

  // ------------------------------------------------------------- toolbar
  const lastInfo = mateKindInfo(lastKind);
  const toolbarGroups: ToolbarGroup[] = [
    {
      id: "parts",
      label: "Parts",
      items: [
        {
          id: "insert", label: "Insert", icon: InsertPart, priority: 1, kind: "custom",
          render: (compact) => (
            <InsertPopover open={insertOpen} onOpenChange={setInsertOpen} compact={compact} disabledReason={editReason} units={units}
              partTabs={partTabs} parts={parts} load={(t) => regenFor(t).then((r) => setParts((p) => ({ ...p, [t]: r })))} onInsert={insert}
              onInsertFile={insertFromFile} insertFileReason={insertFileReason}
              subassemblies={subChoices} onInsertSubassembly={(t, name) => void insertSubassembly({ document: doc.id, tab: t }, name).then((ok) => ok && setInsertOpen(false))}
              sources={insertSources().map((src) => ({ id: src.id, label: src.label, icon: src.icon, reason: src.reason?.(insertCtx) ?? null, open: () => src.open(insertCtx) }))} />
          ),
        },
        {
          id: "fix", label: selInst.length && selInst.every((i) => i.fixed) ? "Unfix" : "Fix", icon: Anchor, priority: 2, kind: "split", remember: false, menuLabel: "Fix options",
          description: "A fixed part stays where it is; the others move to meet their mates",
          ...offWhen(editReason ?? (selInst.length ? null : "Select an instance first")),
          onClick: () => setFixed(selInst, !selInst.every((i) => i.fixed)),
          items: [
            { id: "fix-sel", label: "Fix selection", icon: Anchor, onSelect: () => fixList(selInst, true, `Fixed ${plural(selInst.length, "part", "parts")}`), ...offWhen(editReason ?? (selInst.length ? null : "Select instances first")) },
            { id: "unfix-sel", label: "Unfix selection", icon: Anchor, onSelect: () => fixList(selInst, false, `Unfixed ${plural(selInst.length, "part", "parts")}`), ...offWhen(editReason ?? (selInst.some((i) => i.fixed) ? null : "Select fixed instances first")) },
            { id: "fix-all", label: "Fix all", icon: Anchor, onSelect: () => fixList(instances, true, "Fixed every part"), ...offWhen(editReason ?? (instances.length ? null : "Insert parts first")) },
            { id: "unfix-all", label: "Unfix all", icon: Anchor, onSelect: () => fixList(instances, false, "Unfixed every part"), ...offWhen(editReason ?? (instances.some((i) => i.fixed) ? null : "Nothing is fixed")) },
          ],
        },
        {
          id: "delete", label: "Delete", icon: Trash2, shortcut: "Delete", priority: 2,
          description: "Deletes the selected instances with their mates, or the selected mate. Undo brings them back",
          ...offWhen(editReason ?? (selInst.length || selectedMate ? null : "Select an instance or a mate first")),
          onClick: () => {
            const m = mateOf(selectedMate);
            if (m) deleteMate(m);
            else deleteInstances(selInst);
          },
        },
        {
          id: "iterations", label: "Iterations", icon: Layers, priority: 3, shortcut: "I", pressed: dic.isOpen,
          description: "The selected part's iterations and configurations, tried on in place with a fit check, and the assembly's variants",
          onClick: dic.toggle,
        },
        ...(selInst.length === 1 && !isLinked(selInst[0].source) && selInst[0].kind !== "assembly" && configsOf(selInst[0].source.tab).length > 0
          ? [{
              id: "configuration", label: "Configuration", priority: 3 as const, kind: "custom" as const,
              render: () => (
                <Select size={28} aria-label={phrase("Configuration")} disabled={readOnly} value={selInst[0].source.configuration || "__default"}
                  options={[{ value: "__default", label: "Default configuration" }, ...configsOf(selInst[0].source.tab).map((c) => ({ value: c, label: c }))]}
                  onValueChange={(v) => set([entry("instances", selInst[0].id, { ...selInst[0], source: { ...selInst[0].source, configuration: v === "__default" ? null : v } })])} />
              ),
            }]
          : []),
      ],
    },
    {
      id: "links",
      label: "Links",
      items: [
        {
          id: "group-links", label: "Group into links", icon: Link2, priority: 1,
          description: "Proposes rigid groups from what touches: fasteners join the parts they hold, and joints split links. You review them before anything changes",
          ...offWhen(editReason ?? (instances.length < 2 ? "Insert two parts or more first" : null)), onClick: () => void proposeGroups(),
        },
        {
          id: "make-rigid", label: "Make rigid", icon: Boxes, priority: 3,
          description: "The selected parts keep their places relative to each other and move as one",
          ...offWhen(editReason ?? (selInst.length < 2 ? "Select two parts or more (or right-click a folder)" : null)), onClick: () => makeGroup(selInst),
        },
      ],
    },
    {
      id: "mates",
      label: "Mates",
      items: [
        {
          id: "add-mate", label: "Add mate", icon: lastInfo.icon, priority: 1, kind: "split", remember: false, pressed: !!draft,
          menuLabel: "Mate types",
          description: `Pick a face on the part that moves, then where it attaches; the second part stays (${lastInfo.label.toLowerCase()}). The connector snaps to the center, an edge, a corner, or a circle, and a ghost previews where the part will land`,
          ...offWhen(mateReason), onClick: () => (draft ? cancelMate() : startMate()),
          items: MATE_KINDS.filter((k) => k.common).map((k) => ({ id: `mate-${k.id}`, label: k.label, icon: k.icon, onSelect: () => startMate(k.id), ...offWhen(mateReason) })),
        },
        {
          id: "auto-mate", label: "Auto-mate", icon: Wand2, priority: 1, pressed: !!autoMate,
          description: "Automatically detects coaxial holes/shafts, bolt patterns, guide rails, and facing planes to propose solver-verified mates",
          ...offWhen(editReason ?? (instances.length < 2 ? "Insert two parts or more first" : null)),
          onClick: () => (autoMate ? setAutoMate(null) : openAutoMate()),
        },
        {
          id: "relation", label: "Relation", icon: RELATION_KINDS[0].icon, priority: 2, kind: "custom",
          render: (compact) => (
            <RelationPopover compact={compact} mates={mates.filter((m) => ANIMATABLE.has(m.kind)).map((m) => ({ id: m.id, name: m.name, kind: m.kind }))}
              cam={{
                sketches: (driver) => camSketches(doc, data, driver), onCreate: (spec) => void createCam(spec),
                animations: Object.values((data.trajectories ?? {}) as Record<string, { id: string; name: string }>).map((t) => ({ id: t.id, name: t.name })),
                onLink: (driver, follower, animation) => createLink(driver, follower, animation),
              }}
              disabledReason={editReason ?? (mates.filter((m) => ANIMATABLE.has(m.kind)).length < 1 ? "Add a revolute or slider mate first: a relation links their motion" : null)}
              onCreate={(kind, a, b, reverse) => {
                const id = newId("r");
                let finalKind = kind;
                if (kind.type === "geneva" && b) {
                  const qa0 = mateStatus(a)?.values?.[0]?.value ?? 0;
                  const qb0 = mateStatus(b)?.values?.[0]?.value ?? 0;
                  const offset = genevaOffsetDeg(kind.slots ?? 6, kind.crank_ratio, kind.phase ?? 0, qa0, qb0, reverse);
                  finalKind = { ...kind, ...(offset !== 0 ? { offset } : {}) };
                }
                set([entry("relations", id, { id, kind: finalKind, mate_a: a, mate_b: b, reverse })]);
              }} />
          ),
        },
        {
          id: "conveyor", label: "Conveyor belt", icon: PathConveyor, priority: 3,
          description: "A belt through the selected pulleys or idlers, in the order picked: its length and wrap are worked out, the pulleys turn together (ω·r the same at each), and parts attached to it ride along",
          ...offWhen(pathReason("belt")), onClick: () => createPathDrive("belt"),
        },
        {
          id: "chain", label: "Chain on rail", icon: PathChain, priority: 3,
          description: "A roller chain through the selected sprockets, idlers and rails, in the order picked: whole links (an even count), a tensioner to take up the slack, and every sprocket turning by its tooth count",
          ...offWhen(pathReason("chain")), onClick: () => createPathDrive("chain"),
        },
      ],
    },
    {
      id: "motion",
      label: "Motion",
      items: [
        {
          id: "measure", label: "Measure", icon: MeasureIcon, shortcut: "M", priority: 2, pressed: measuring,
          description: "Measure distance, ΔX/ΔY/ΔZ, angle, area, length or diameter between faces, edges, vertices or parts",
          ...offWhen(!instances.length ? "Insert a part first" : null), onClick: toggleMeasure,
        },
        {
          id: "interference", label: "Interference", icon: ShieldAlert, priority: 2,
          description: "Finds parts that overlap, in the whole assembly or the selection, and lists the pairs",
          ...offWhen(instances.length < 2 ? "Insert two parts or more first" : null), onClick: openInterference,
        },
        {
          id: "enclosure", label: "Board & enclosure", icon: Cpu, priority: 3,
          description: "Imports a PCB, builds an enclosure around it, checks clearances and exports a panel",
          ...offWhen(session.kind !== "remote" ? "Board and enclosure need a Thrivima server" : null), onClick: () => setEnclosureOpen(true),
        },
        { id: "drag", label: "Drag parts", icon: DragParts, priority: 2, pressed: mode === "move", description: "Drag a part in the view. Mates hold, and a fixed part stays fixed where you drop it.", ...offWhen(editReason), onClick: () => { if (mode !== "move") stopMeasure(); setMode(mode === "move" ? "select" : "move"); } },
        {
          id: "explode", label: "Explode", priority: 3, kind: "custom",
          render: () => (
            <div className="dt-explode">
              <span className="dt-explode-label" id={`${tabId}-explode`}>{phrase("Explode")}</span>
              <Slider aria-labelledby={`${tabId}-explode`} min={0} max={Math.max(1, explodeSteps.length)} step={0.01} value={explode} onValueChange={setExplode}
                formatValue={(v) => `${Math.round((v / Math.max(1, explodeSteps.length)) * 100)} %`} disabled={!explodeSteps.length} />
            </div>
          ),
        },
        {
          id: "explode-step", label: "Add explode step", icon: ExplodeStep, priority: 3, kind: "custom",
          render: (compact) => (
            <ExplodeStepPopover compact={compact} open={explodeOpen} onOpenChange={setExplodeOpen} unit={units} disabledReason={editReason ?? (selInst.length ? null : "Select the instances to move first")}
              onCreate={(translate) => {
                const id = newId("e");
                set([entry("explode_steps", id, { id, instances: selInst.map((i) => i.id), translate, order: nextOrder(explodeSteps, local.orderKeyBetween) })]);
                setDockTab("explode");
                showExplode(explodeSteps.length + 1);
              }} />
          ),
        },
      ],
    },
    {
      ...robotTools.toolbar,
      items: [
        ...robotTools.toolbar.items,
        primarySim
          ? {
              id: "simulation",
              label: "Simulation",
              icon: Activity,
              priority: 2,
              description: primarySim.diverged
                ? `${primarySim.simTabName}: last simulation diverged — open Simulation`
                : primarySim.tippedOver
                  ? `${primarySim.simTabName}: tipped over in last run — open Simulation`
                  : primarySim.stale
                    ? `${primarySim.simTabName}: CAD changed since last sim — open Simulation`
                    : primarySim.runId
                      ? `${primarySim.simTabName}: up to date — open Simulation`
                      : `Open ${primarySim.simTabName}`,
              ...offWhen(!onOpenTab ? "Tab navigation unavailable" : null),
              onClick: openOrCreateSim,
            }
          : {
              id: "simulate",
              label: "Simulate",
              icon: Activity,
              priority: 2,
              description: "Create a MuJoCo 4.1 physics simulation tab linked to this assembly",
              ...offWhen(editReason ?? (!onOpenTab ? "Tab navigation unavailable" : null)),
              onClick: openOrCreateSim,
            },
      ],
    },
  ];

  // ------------------------------------------------------------- status
  // Bodies the solver moves: each rigid group is one, every other unfixed instance one more.
  const bodyCount = new Set(instances.filter((i) => !i.suppressed).map((i) => groupOf.get(i.id)?.id ?? i.id)).size;
  // What can move, counted as the solver sees it: a rigid group is one link, however many parts it holds.
  const fixedGroups = new Set(instances.filter((i) => i.fixed).flatMap((i) => (groupOf.get(i.id) ? [groupOf.get(i.id)!.id] : [])));
  const looseCount = new Set(instances.filter((i) => !i.fixed && !i.suppressed && !hardwareIds.has(i.id) && (solve?.instance_dof?.[i.id] ?? 0) > 0 && !fixedGroups.has(groupOf.get(i.id)?.id ?? ""))
    .map((i) => groupOf.get(i.id)?.id ?? i.id)).size;
  const hardwareDof = instances.filter((i) => hardwareIds.has(i.id) && !groupOf.get(i.id) && !i.suppressed).reduce((n, i) => n + (solve?.instance_local_dof?.[i.id] ?? 0), 0);
  const looseWord = groups.length ? ["link", "links"] as const : ["part", "parts"] as const;
  const redundant = solve?.mates.filter((m) => m.status === "redundant").length ?? 0;
  const failing = solve?.mates.filter((m) => m.status === "unsatisfied" || m.status === "invalid") ?? [];
  const kindWord = draft ? mateKindInfo(draft.kind).label.toLowerCase() : "";
  const snapped = (which: "A" | "B", snap: SnapKind) => `Connector ${which} snaps to ${SNAP_LABEL[snap]}.`;
  const statusText = robotTools.ikStatus && !draft
    ? robotTools.ikStatus
    : draft
    ? draft.active != null
      ? landing.blocked
        ? `Those two faces can't take a ${kindWord} mate · Esc cancels`
        : freshHover?.snap
          ? `${snapped(draft.active ? "B" : "A", freshHover.snap)} ${landing.ghost ? "The green part shows where it will land. " : ""}Click to pick it · Esc cancels`
          : `Pick a face or edge on the ${draft.active === 0 ? "part that moves" : "part it attaches to"}. The connector snaps to the center, an edge, a corner, or a circle · Esc cancels`
      : preview?.result.state === "error"
        ? "This mate cannot be made: change the picks or the type · Esc cancels"
        : `${mateKindInfo(draft.kind).label} mate: Enter adds it · Esc cancels`
    : measuring
      ? validMeasureRefs.length === 0
        ? "Measure: click a face, edge, vertex or part · Esc closes"
        : validMeasureRefs.length === 1
          ? "Measure: click a second item for distance & angle (click empty space to clear) · Esc closes"
          : "Measure: click another item for a new measurement, Shift-click to chain · Esc closes"
    : loading && waitingWords
      ? `Rebuilding ${waitingWords}: ${plural(instances.length, "part waits", "parts wait")} for it`
    : mode === "move"
      ? "Drag a part. Mates hold, and a fixed part stays fixed where you drop it · Esc stops"
      : driving
        ? `Animating ${mateOf(driving.mate)?.name ?? "the mate"} · Esc stops`
        : solve?.error
          ? "The mates could not be solved"
          : !instances.length
            ? "Insert a part to start"
            : failing.length
              ? `${plural(failing.length, "mate cannot", "mates cannot")} be met: ${mates.filter((m) => failing.some((f) => f.id === m.id)).map((m) => m.name).join(", ")}`
              : solve?.status === "fully_constrained"
                ? "Fully defined"
                : redundant
                  ? `Over-defined: ${plural(redundant, "mate repeats", "mates repeat")} what others hold`
                  : `Under-defined · ${Math.max(0, (solve?.dof ?? 0) - hardwareDof)} DOF${looseCount ? ` · ${plural(looseCount, looseWord[0], looseWord[1])} can move` : ""}`;
  const tone = (draft && preview?.result.state === "error") || (!draft && (solve?.error || failing.length)) ? "danger"
    : !draft && !measuring && loading && waitingWords ? "busy"
    : draft || mode !== "select" || driving || robotTools.ik ? "accent" : redundant ? "warning" : solve?.status === "fully_constrained" ? "success" : "neutral";
  const one = selInst.length === 1 ? selInst[0] : null;
  const oneBox = one ? (() => {
    const b = bodyOf(one);
    return b ? boxOf(b.positions, IDENT) : null;
  })() : null;

  // ------------------------------------------------------------- render
  const draftInfo = draft ? mateKindInfo(draft.kind) : null;
  const guessed = draft && draft.guessed && !draft.kindChosen ? { kind: draft.kind, reason: draft.guessed } : null;
  const doneReason = !draft ? undefined
    : !draft.picks[0] ? "Pick a face on the part that moves"
      : !draft.picks[1] ? "Pick where it attaches, on the part that stays"
        : preview?.result.state === "error" ? "This mate cannot be made: see the message in the dialog"
          : undefined;
  const pickHint = draft && draft.active != null && hoverFace && pointer && !draft.picks.some((p) => p?.ref === hoverFace.ref)
    ? hoverFace.valid
      ? `${hitKindLabel(hoverFace.type)} · ${nameOf(hoverFace.instance)}${hoverFace.snap ? ` · ${SNAP_SHORT[hoverFace.snap]}` : ""}`
      : "Pick a face on another part"
    : null;
  const shownMate = mateOf(selectedMate);
  // The hint's size, read after it renders, so near the canvas's right or bottom edge it moves to the other side of the cursor.
  const hintRef = useRef<HTMLDivElement>(null);
  const hintSize = useRef({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = hintRef.current;
    if (!el) return;
    const next = { w: el.offsetWidth, h: el.offsetHeight };
    if (next.w !== hintSize.current.w || next.h !== hintSize.current.h) {
      hintSize.current = next;
      if (pointer) el.style.transform = hintTransform(pointer, next, canvasRef.current);
    }
  });

  // ------------------------------------------------------------- the Instances list (F21) and the dock's lower tabs
  const big = instances.length > LARGE;
  const treeRows = useMemo(() => buildTree({
    instances, folders, groups: groups.filter((g) => !g.suppressed), view: groups.length ? listView : "folders", expanded: openRows,
    foldersOpen: !big, filter: listFilter, repeatMin: big ? 3 : Infinity,
    subChildren: (id) => {
      const sub = subOf(instById.get(id));
      return sub?.exp.ok ? sub.exp.children : undefined;
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [instances, folders, groups, listView, openRows, big, listFilter, subs]);
  const toggleRow = (key: string) => setOpenRows((s) => {
    const n = new Set(s);
    if (n.has(key)) n.delete(key);
    else n.add(key);
    return n;
  });
  const anchor = useRef<string | null>(null);
  /** Click, shift-click (a range from the last row clicked) and ctrl-click, on any row. */
  const selectRow = (row: TreeRow, mods: { shift: boolean; ctrl: boolean }) => {
    const ids = rowInstances(row);
    if (measuring && row.kind === "instance" && ids[0]) {
      setMeasureRefs((prev) => nextMeasureRefs(prev, `body:${ids[0]}`, mods.shift || mods.ctrl));
      return;
    }
    setSelectedMate(null);
    if (mods.shift && anchor.current) {
      const range = rangeSelection(treeRows, anchor.current, row.key);
      setSelected((s) => new Set(mods.ctrl ? [...s, ...range] : range));
      return;
    }
    anchor.current = row.key;
    setSelected((s) => {
      if (!mods.ctrl) return new Set(ids);
      const n = new Set(s);
      const all = ids.every((id) => n.has(id));
      for (const id of ids) {
        if (all) n.delete(id);
        else n.add(id);
      }
      return n;
    });
  };
  // A part picked in the view opens its folders, so its row shows and scrolls into view.
  const [revealKey, setRevealKey] = useState<string | null>(null);
  const fromList = useRef(false);
  useEffect(() => {
    if (fromList.current) {
      fromList.current = false;
      return;
    }
    if (selected.size !== 1) return;
    const [id] = selected;
    const keys = revealKeys(id, { instances, folders, groups: groups.filter((g) => !g.suppressed), view: groups.length ? listView : "folders" });
    setOpenRows((s) => {
      const n = new Set(s);
      // Opening means flipping a closed default (big lists) or clearing a closed flip (small ones).
      for (const k of keys) {
        const repeat = k.startsWith("r:");
        if (repeat || big) n.add(k);
        else n.delete(k);
      }
      return n;
    });
    setRevealKey(`i:${id}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const instanceRow = (row: { instance: Instance; key: string; sub?: { expanded: boolean } }, style: React.CSSProperties, focusKey: string | null) => {
    const i = row.instance;
    const isSub = i.kind === "assembly";
    const own = solve?.instance_local_dof?.[i.id];
    const chain = solve?.instance_dof?.[i.id];
    const badge = dofBadge(i, own ?? chain, own != null ? chain : undefined);
    const isSel = selected.has(i.id);
    const link = groupOf.get(i.id);
    return (
      <li key={row.key} data-row-key={row.key} style={style}
        className={`list-row dt-row ${isSel ? "is-selected" : ""} ${i.suppressed ? "is-suppressed" : ""}${isSub ? " is-subassembly" : ""}`} data-instance={i.id} data-subassembly={isSub ? i.source.tab : undefined}
        data-pose={poseOf(i).map((v) => Math.round(v * 1000) / 1000).join(",")} data-box={worldBoxes[i.id]} data-link={link?.id}
        onMouseEnter={() => setHoverBody(i.id)} onMouseLeave={() => setHoverBody(null)}
        onContextMenu={(e) => {
          e.preventDefault();
          openContextMenuAt(e.clientX, e.clientY, instanceMenu(i, null));
        }}
        onClick={(e) => {
          if (draft && pickFromList(i)) return;
          fromList.current = true;
          selectRow(row as TreeRow, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
        }}>
        {row.sub && (
          <IconButton className="dt-disclosure" size={24} icon={ChevronRight} label={`${row.sub.expanded ? "Close" : "Open"} ${displayName(i.name)}`} aria-expanded={row.sub.expanded}
            onClick={(e) => { e.stopPropagation(); toggleRow(`s:${i.id}`); }} />
        )}
        <IconButton className={`eye ${i.hidden ? "off" : ""}`} size={24} icon={i.hidden ? EyeOff : Eye} label={`${i.hidden ? "Show" : "Hide"} ${displayName(i.name)}`}
          {...offWhen(editReason)} onClick={(e) => { e.stopPropagation(); setHidden([i], !i.hidden); }} />
        {renaming === i.id ? (
          <InlineEdit className="dt-grow" value={displayName(i.name)} ariaLabel="Instance name" editing onEditingChange={(on) => !on && setRenaming(null)}
            onCommit={(v) => { rename(i, v); setRenaming(null); }} />
        ) : (
          <button type="button" className="dt-row-main" aria-current={isSel ? "true" : undefined} tabIndex={focusKey === row.key || (!focusKey && treeRows[0]?.key === row.key) ? 0 : -1}
            onDoubleClick={() => !readOnly && setRenaming(i.id)}
            onKeyDown={(e) => {
              if (isMenuKey(e)) {
                e.preventDefault();
                const p = menuPointFor(e.currentTarget);
                openContextMenuAt(p.x, p.y, instanceMenu(i, null));
              }
            }}>
            {isSub ? <Boxes size={16} strokeWidth={1.75} absoluteStrokeWidth aria-label={phrase("Sub-assembly")} className="dt-row-glyph" />
              : <Part size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />}
            <span className="ui-truncate">{displayName(i.name)}</span>
            {isSub && parts[srcKey(i.source)]?.message && <CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-label={parts[srcKey(i.source)]!.message!} className="dt-row-warn" />}
            {link && listView !== "links" && <Link2 size={14} strokeWidth={1.75} absoluteStrokeWidth aria-label={`In ${link.name}`} className="dt-row-link" />}
          </button>
        )}
        {source.updateAvailable(i) && (
          <Tooltip content="Its document has a newer version than the one this instance is pinned to. Click to update to it.">
            <button type="button" className="dt-update-badge" data-update-available aria-label={`Update ${displayName(i.name)} to the latest version`} {...offWhen(editReason)}
              onClick={(e) => { e.stopPropagation(); source.update(i); }}>
              {phrase("Update available")}
            </button>
          </Tooltip>
        )}
        {badge.text && (
          <Tooltip content={badge.title}>
            <span className="dt-dof" data-dof={i.fixed ? "fixed" : own ?? chain ?? ""} data-chain-dof={chain ?? undefined}>
              {i.fixed ? <Badge size="sm" tone="neutral" icon={Anchor}>{phrase("Fixed")}</Badge>
                : badge.tone === "success" ? <Badge size="sm" tone="success">{badge.text}</Badge>
                  : <span className="dt-meta num">{badge.text}</span>}
            </span>
          </Tooltip>
        )}
      </li>
    );
  };

  /** Shows or hides one child of a sub-assembly in this use of it (one SetEntry of the instance). */
  const setChildHidden = (inst: Instance, path: string, hide: boolean) => {
    const now = (inst.hidden_children ?? []).filter((h) => h !== path && !h.startsWith(`${path}/`));
    const next = hide ? [...now, path] : now;
    const { hidden_children: _, ...rest } = inst;
    void _;
    set([entry("instances", inst.id, next.length ? { ...rest, hidden_children: next } : rest)]);
  };
  /** A child's connector as a mate pick: on the sub-assembly (it moves as one), in its frame, kept attached to the child. */
  const subConnectorPick = (inst: Instance, ref: string): DraftPick | null => {
    const sub = subOf(inst);
    const c = sub?.exp.ok ? sub.exp.connectors.find((x) => x.ref === ref) : undefined;
    return c ? { instance: inst.id, ref: `${inst.id}/${c.ref}`, frame: { origin: c.origin, x: c.x_axis, z: c.z_axis }, attach: { ref: c.ref } } : null;
  };
  const pickSubConnector = (inst: Instance, ref: string) => {
    const pick = subConnectorPick(inst, ref);
    if (!pick) return;
    if (!draft || draft.active == null) return startMate(lastKind, pick);
    if (draft.picks[draft.active ? 0 : 1]?.instance === inst.id) {
      toast({ tone: "warning", title: "Pick another part", description: "A mate joins two different parts." });
      return;
    }
    const slot = draft.active;
    setDraft((d) => {
      if (!d) return d;
      const picks: [DraftPick | null, DraftPick | null] = slot === 0 ? [pick, d.picks[1]] : [d.picks[0], pick];
      return { ...d, picks, active: !picks[0] ? 0 : !picks[1] ? 1 : null };
    });
  };
  const subChildMenu = (r: SubChildRow): MenuItem[] => {
    const inst = instById.get(r.instanceId);
    const sub = subOf(inst);
    if (!inst) return [];
    const conns = sub?.exp.ok ? sub.exp.connectors.filter((c) => c.path === r.path) : [];
    return [
      ...conns.map((c, k): MenuItem => ({ label: draft ? `Use connector ${k + 1} in the mate` : `Mate to connector ${k + 1}`, icon: mateKindInfo(draft?.kind ?? lastKind).icon, onSelect: () => pickSubConnector(inst, c.ref), ...offWhen(editReason) })),
      ...(conns.length ? [{ kind: "separator" } as MenuItem] : []),
      { label: r.hidden ? "Show" : "Hide", icon: r.hidden ? Eye : EyeOff, onSelect: () => setChildHidden(inst, r.path, !r.hidden), ...offWhen(editReason) },
      { label: `Select ${displayName(inst.name)}`, icon: Boxes, onSelect: () => setSelected(new Set([inst.id])) },
    ];
  };
  const subChildRow = (r: SubChildRow, style: React.CSSProperties) => {
    const inst = instById.get(r.instanceId);
    const conns = subOf(inst)?.exp;
    const n = conns?.ok ? conns.connectors.filter((c) => c.path === r.path).length : 0;
    return (
      <li key={r.key} data-row-key={r.key} style={style} className={`list-row dt-row dt-subchild${r.hidden ? " is-hidden" : ""}`} data-subchild={r.path} data-sub-of={r.instanceId}
        onContextMenu={(e) => {
          e.preventDefault();
          openContextMenuAt(e.clientX, e.clientY, subChildMenu(r));
        }}>
        <IconButton className={`eye ${r.hidden ? "off" : ""}`} size={24} icon={r.hidden ? EyeOff : Eye} label={`${r.hidden ? "Show" : "Hide"} ${r.name}`}
          {...offWhen(editReason)} onClick={(e) => { e.stopPropagation(); if (inst) setChildHidden(inst, r.path, !r.hidden); }} />
        <button type="button" className="dt-row-main" tabIndex={-1} title={n ? `${r.name}: right-click to mate to its ${n === 1 ? "connector" : `${n} connectors`}` : r.name}
          onClick={() => inst && setSelected(new Set([inst.id]))}
          onKeyDown={(e) => {
            if (isMenuKey(e)) {
              e.preventDefault();
              const p = menuPointFor(e.currentTarget);
              openContextMenuAt(p.x, p.y, subChildMenu(r));
            }
          }}>
          {r.child === "assembly" ? <Boxes size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
            : <Part size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />}
          <span className="ui-truncate">{displayName(r.name)}</span>
          {n > 0 && <span className="dt-meta num" aria-label={`${n} connectors`}>{n}</span>}
        </button>
      </li>
    );
  };

  // Rigid groups, listed first on the Mates tab: a group holds instances together as mates do.
  const groupList = groups.length ? (
    <ul className="list dt-list dt-group-list" aria-label={phrase("Rigid groups")}>
      {groups.map((g) => {
        const fixed = g.instances.some((id) => instById.get(id)?.fixed);
        return (
          <li key={g.id} className={`list-row dt-row dt-group-row${g.instances.length && g.instances.every((id) => selected.has(id)) ? " is-selected" : ""}`} data-group={g.id}
            onContextMenu={(e) => {
              e.preventDefault();
              openContextMenuAt(e.clientX, e.clientY, groupMenu(g));
            }}>
            {renaming === g.id ? (
              <InlineEdit className="dt-grow" value={g.name} ariaLabel="Group name" editing onEditingChange={(on) => !on && setRenaming(null)}
                onCommit={(v) => { set([entry("groups", g.id, { ...g, name: v.trim() || g.name })]); setRenaming(null); }} />
            ) : (
              <button type="button" className="dt-row-main dt-mate-row" title={phrase("Selects its parts")}
                onClick={() => { setSelectedMate(null); setSelected(new Set(g.instances)); }} onDoubleClick={() => !readOnly && setRenaming(g.id)}
                onKeyDown={(e) => {
                  if (isMenuKey(e)) {
                    e.preventDefault();
                    const p = menuPointFor(e.currentTarget);
                    openContextMenuAt(p.x, p.y, groupMenu(g));
                  } else if (e.key === "F2" && !readOnly) setRenaming(g.id);
                }}>
                <Link2 size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                <span className="dt-mate-text">
                  <span className="ui-truncate dt-mate-name">{g.name}</span>
                  <span className="ui-truncate dt-mate-parts">Rigid group · {plural(g.instances.length, "part", "parts")}{fixed ? " · fixed" : ""}</span>
                </span>
              </button>
            )}
            {!readOnly && <IconButton className="dt-row-action" size={24} icon={Link2Off} label={`Dissolve ${g.name}`} description="Its parts move on their own again" onClick={() => dissolveGroups([g])} />}
          </li>
        );
      })}
    </ul>
  ) : null;

  // ------------------------------------------------------------- mobile bases (base/, on demand)
  const driveHost: DriveHost = {
    tabId, doc: () => session.doc() as unknown as ReturnType<DriveHost["doc"]>,
    assembly: { instances, connectors: Object.values(connectors), mates, groups, drives: Object.values(drives) },
    editReason, serverReason: importDocument() ? null : "Mobile bases are built from library parts, which the Thrivima server makes.",
    apply: (ops) => !!set(ops), undo: () => session.undo(), undoToast, setMotion, openDrivePanel: () => setDockTab("drive"),
  };

  // ------------------------------------------------------------- R7-J: teleoperation (teleop/TeleopRuntime.tsx, on demand)
  const teleopHost: TeleopHost = {
    session, tabId, theme, editReason, joints: jointViews, poses, parts, regenFor, setFollowerView, commitHook: teleopCommit, bus: teleopBus, overlay, canvas: canvasRef.current,
    openPanel: () => setDockTab("teleop"),
    driveJoint: (mate, value) => {
      driveJoint(mate, value);
      commitJoints();
    },
    undoToast,
  };
  // Cams (camJoints.tsx): added from the Relation dialog, read in the Joints panel.
  const createCam = async (spec: CamSpec) => {
    const id = newId("r");
    const name = `Cam ${relations.filter((r) => (r.kind as { type: string }).type === "cam").length + 1}`;
    const out = await buildCam({
      doc, collections: data, asm: asmJson(), spec, id, name,
      planesOf: (i) => parts[srcKey(i.source)]?.planes, positionsOf: (i) => bodyOf(i)?.positions,
    });
    if (!out.relation) {
      toast({ tone: "danger", title: "Cam not added", description: out.error });
      return;
    }
    if (!set([entry("relations", id, out.relation)])) return;
    const rep = out.report, u = rep?.unit === "deg" ? "°" : " mm";
    toast({ title: `Added ${name}`, description: rep ? `Stroke ${Math.round(rep.stroke * 100) / 100}${u} · r ${Math.round(rep.r_min * 100) / 100}–${Math.round(rep.r_max * 100) / 100} mm` : undefined });
  };
  // Motion link (jointTools.ts motionRecord): one joint follows another along a saved animation's keyframes.
  const createLink = (driver: string, follower: string, animation: string) => {
    const an = (data.trajectories ?? {})[animation] as { name: string; keyframes: { values: Record<string, number> }[] } | undefined;
    const dm = mates.find((m) => m.id === driver);
    if (!an || !dm) return;
    const rec = motionRecord(dm as never, animationPairs(an.keyframes, driver, follower));
    if (!rec.kind) {
      toast({ tone: "danger", title: "Motion link not added", description: rec.error });
      return;
    }
    const id = newId("r");
    const name = `Motion link ${relations.filter((r) => (r.kind as { type: string }).type === "motion_link").length + 1}`;
    if (set([entry("relations", id, { id, name, kind: rec.kind, mate_a: driver, mate_b: follower, reverse: false, suppressed: false })])) {
      toast({ title: `Added ${name}`, description: `${rec.kind.a.length} samples from ${an.name}${rec.kind.period ? `, repeating every ${rec.kind.period}°` : ""}` });
    }
  };
  const hasCams = relations.some((r) => (r.kind as { type: string }).type === "cam");
  const camReadouts = useCamReadouts(relations as never, () => asmJson(), hasCams ? instances.map((i) => i.transform.join(",")).join(";") : "");
  const findLimits = async (j: JointView) => {
    const msg = await usableRange({
      collections: data, joint: j, transforms: Object.fromEntries(instances.map((i) => [i.id, i.transform])),
      drive: (asm, drives) => local.assemblyDrive<SolveResult>(asm, drives) as never,
    });
    toast({ title: `${j.mate.name}: usable range`, description: msg });
  };
  const jointsPanel = (
    <JointsPanel joints={jointViews} poses={poses} editReason={editReason} playing={posePlaying}
      extra={<CamReadouts cams={camReadouts} joints={jointViews} />} freeOthers={freeOthers} onFreeOthers={setFreeOthers} onFindLimits={(j) => void findLimits(j)}
      onDrive={driveJoint} onCommit={commitJoints} onEditLimits={(id) => { setDockTab("joints"); editMate(id); }}
      onSavePose={savePose} onGoTo={(pose) => goToPose([pose])} onPlayAll={() => goToPose(poses, true)} onStop={stopPose}
      onUpdatePose={(pose) => set([entry("poses", pose.id, { ...pose, values: currentJointValues() })])}
      onRenamePose={(pose, name) => set([entry("poses", pose.id, { ...pose, name: name.trim() || pose.name })])}
      onDeletePose={(pose) => {
        if (set([entry("poses", pose.id, null)])) undoToast(`Deleted ${pose.name}`, () => set([entry("poses", pose.id, pose)]));
      }}
      startRename={newPose} onRenameStarted={() => setNewPose(null)}
      onSetZero={robotTools.setZero} onCalibration={robotTools.setCalibration}
      simJointPeaks={simJointPeaks} onOpenSim={onOpenTab}
      menuExtra={(j) => (teleopBus.current.store as { jointMenu?: ((j: JointView) => MenuItem[]) | null } | undefined)?.jointMenu?.(j) ?? []}
      missing={(pose) => Object.keys(pose.values).filter((id) => !jointViews.some((j) => j.mate.id === id)).length} />
  );


  const asmBandKey = [instances.length, mates.length, clash?.busy ? 1 : 0, clash?.clashes?.length ?? -1, clash?.error ?? ""].join("|");
  useEffect(() => {
    const cells: VerdictCell[] = [
      {
        id: "assembly",
        topic: "Assembly",
        words: instances.length === 0 ? "Empty assembly" : `${plural(instances.length, "part", "parts")}`,
        numbers: plural(mates.length, "mate", "mates"),
        tone: instances.length === 0 ? "none" : "ok",
        rank: 2,
      },
    ];
    if (instances.length >= 2) {
      const openClash = () => void runCommand("assembly.interference");
      cells.push(
        clash?.busy
          ? { id: "clashes", topic: "Clashes", words: "Checking clashes…", numbers: `${instances.length} parts`, tone: "busy", rank: 1, hint: "Open Interference check", open: openClash }
          : clash?.error
            ? { id: "clashes", topic: "Clashes", words: "Check failed", numbers: clash.error, tone: "warn", rank: 1, hint: "Retry interference check", open: openClash }
            : clash?.clashes != null
              ? clash.clashes.length > 0
                ? { id: "clashes", topic: "Clashes", words: plural(clash.clashes.length, "clash found", "clashes found"), numbers: "Interference", tone: "bad", act: true, rank: 1, hint: "Inspect clashing parts", open: openClash }
                : { id: "clashes", topic: "Clashes", words: "No clashes", numbers: "Clearance ok", tone: "ok", rank: 1, hint: "Re-run interference check", open: openClash }
              : { id: "clashes", topic: "Clashes", words: "Clashes not checked", numbers: "Run interference", tone: "none", act: true, rank: 1, hint: "Check for overlapping parts", open: openClash },
      );
    }
    publishVerdictBand({ mode: "Assembly", cells });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asmBandKey]);
  useEffect(() => () => publishVerdictBand(null), []);

  return (
    <StudioLayout
      className="dt-assembly"
      progress={loading && instances.length > 0 ? <ProgressBar size={2} label="Loading the parts" /> : undefined}
      toolbar={<Toolbar aria-label={phrase("Assembly tools")} persistKey="assembly" groups={toolbarGroups} />}
      left={
        <ResizableDock side="left" label="Instances and mates" phoneLabel="Parts" persistKey="assembly.left" collapsible defaultWidth={288} minWidth={220}>
          <DockSplit persistKey="assembly.split" label="Resize the Instances and Mates sections" top={
            <Panel title={phrase("Instances")} count={instances.length} className="dt-instances" grow
              actions={groups.length ? (
                <Segmented size={24} aria-label={phrase("List instances by")} value={listView} onValueChange={(v) => setListView(v as "folders" | "links")}
                  options={[{ value: "folders", label: "Folders" }, { value: "links", label: "Links" }]} />
              ) : undefined}>
              <InstanceList rows={treeRows} total={instances.length} filter={listFilter} onFilter={setListFilter} selected={selected}
                renderInstance={instanceRow} renderSubChild={subChildRow} onToggle={toggleRow} onSelectRow={selectRow} revealKey={revealKey}
                onRowMenu={(r, at) => openContextMenuAt(at.x, at.y, containerMenu(r))}
                containerBadge={(r) => (r.kind === "group" && groups.find((g) => g.id === r.id) && rowInstances(r).some((id) => instById.get(id)?.fixed)
                  ? <Badge size="sm" tone="neutral" icon={Anchor}>{phrase("Fixed")}</Badge> : null)}
                emptyNote={<p className="dt-panel-note">{phrase("Insert a part from a Component to start.")}</p>} />
            </Panel>
          } bottom={
            <Tabs className="dt-asm-tabs" value={dockTab} onValueChange={(v) => setDockTab(v as DockTab)}>
              <TabsList aria-label={phrase("Mates, joints, explode steps and teleoperation")} fill size="sm">
                {/* With the Teleop or Drive tab there, empty counts give way so the names fit. */}
                <TabsTrigger value="mates" count={(mates.length + relations.length + groups.length + pathDrives.length) || (teleopTab || hasDrive ? undefined : 0)}>{phrase("Mates")}</TabsTrigger>
                <TabsTrigger value="joints" count={jointViews.length || (teleopTab || hasDrive ? undefined : 0)}>{phrase("Joints")}</TabsTrigger>
                <TabsTrigger value="explode" count={explodeSteps.length || (teleopTab || hasDrive ? undefined : 0)}>{phrase("Explode")}</TabsTrigger>
                {hasDrive && (
                  <Tooltip content="Drive: steer the mobile base, with odometry">
                    <TabsTrigger value="drive" icon={Car} className="dt-asm-tab-icon"><span className="ui-sr-only">{phrase("Drive")}</span></TabsTrigger>
                  </Tooltip>
                )}
                {teleopTab && (
                  <Tooltip content="Teleop: drive another assembly from this one">
                    <TabsTrigger value="teleop" icon={Gamepad2} className="dt-asm-tab-icon"><span className="ui-sr-only">{phrase("Teleop")}</span></TabsTrigger>
                  </Tooltip>
                )}
              </TabsList>
              <TabsContent value="mates" className="dt-tab-body dt-mates">
                {mates.length > 0 && (
                  <div className="dt-mates-show">
                    <Segmented size={24} fullWidth aria-label={phrase("Mates in the view")} value={labelMode} onValueChange={(v) => setMateLabels(v as MateVisibility)}
                      options={[{ value: "all", label: "Show all", icon: Eye }, { value: "selected", label: "Selected", icon: Focus }, { value: "none", label: "Hide all", icon: EyeOff }]} />
                  </div>
                )}
                {groupList}
                <PathDriveRows drives={pathDrives} results={pathResults} nameOf={(id) => nameOf(id)} selected={selectedPath} readOnly={readOnly}
                  onSelect={(id) => { setSelectedPath(id); if (id) setSelectedMate(null); }} onDelete={deletePathDrive}
                  open={openPaths} onToggle={(id) => setOpenPaths((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />
                {(() => {
                  const d = pathOf(selectedPath);
                  if (!d) return null;
                  const hasJoint = d.nodes.some((n) => n.mate && jointMates.some((m) => m.id === n.mate));
                  return (
                    <PathDrivePanel drive={d} result={pathResults?.find((x) => x.id === d.id)} resolved={resolvedPath(d)} nameOf={(id) => nameOf(id)} readOnly={readOnly}
                      attachable={[...selected].filter((id) => instances.some((i) => i.id === id) && !d.nodes.some((n) => n.instance === id) && !d.attached.some((a) => a.instance === id))}
                      onChange={(next) => set([entry("path_drives", d.id, next)])}
                      travel={pathRun.current?.id === d.id ? pathTravel : 0} onTravel={(mm) => pathTravelTo(d, mm)} onTravelEnd={pathTravelEnd}
                      playing={pathPlaying} onPlay={() => togglePathRun(d)} rpm={pathRpm} onRpm={setPathRpm}
                      runReason={readOnly ? READ_ONLY : hasJoint || d.attached.length ? null : "Give a node a revolute joint (or attach a part) to run the belt."} />
                  );
                })()}
            <ul className="list dt-list" aria-label={phrase("Mates")}>
              {mates.map((m) => {
                const st = mateStatus(m.id);
                const info = mateKindInfo(m.kind);
                const Icon = info.icon;
                const [a, b] = mateInstances(m);
                const editing = draft?.editing === m.id;
                // While a mate is edited, its row says what the edit would do: the dialog's error, word for word, or that it is being edited.
                const editError = editing && preview?.result.state === "error" ? preview.result.message : null;
                const bad = !!editError || (!editing && (st?.status === "unsatisfied" || st?.status === "invalid"));
                const problem = editError ?? (bad && st ? mateProblemSentence(st.status, st.message) : null);
                const isSel = selectedMate === m.id;
                return (
                  <li key={m.id} className={`list-row dt-row mate ${st?.status ?? ""} ${isSel ? "is-selected" : ""} ${m.suppressed ? "is-suppressed" : ""} ${editing ? "is-editing" : ""} ${bad ? "is-bad" : ""}`}
                    data-mate={m.id} data-problem={problem ?? undefined}
                    onMouseEnter={() => setHoverMate(m.id)} onMouseLeave={() => setHoverMate(null)}
                    onClick={() => { setSelected(new Set()); setSelectedMate((id) => (id === m.id ? null : m.id)); }}
                    onDoubleClick={() => editMate(m.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openContextMenuAt(e.clientX, e.clientY, mateMenu(m));
                    }}>
                    {renaming === m.id ? (
                      <InlineEdit className="dt-grow" value={m.name} ariaLabel="Mate name" editing onEditingChange={(on) => !on && setRenaming(null)}
                        onCommit={(v) => { patchMate(m, { name: v }); setRenaming(null); }} />
                    ) : (
                      <button type="button" className="dt-row-main dt-mate-row" aria-current={isSel ? "true" : undefined}
                        onFocus={() => setHoverMate(m.id)} onBlur={() => setHoverMate(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") editMate(m.id);
                          if (isMenuKey(e)) {
                            e.preventDefault();
                            const p = menuPointFor(e.currentTarget);
                            openContextMenuAt(p.x, p.y, mateMenu(m));
                          }
                        }}>
                        <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                        <span className="dt-mate-text">
                          <span className="ui-truncate dt-mate-name">{m.name}</span>
                          {/* A problem takes the parts' line, so the row keeps its height; the tooltip has it in full. */}
                          {problem ? (
                            <span className="ui-truncate dt-mate-problem" title={problem}>{problem}</span>
                          ) : (
                            <span className="ui-truncate dt-mate-parts">{nameOf(a)} ↔ {nameOf(b)}</span>
                          )}
                        </span>
                      </button>
                    )}
                    {editing && !bad ? (
                      <span className="dt-mate-state dt-mate-state--editing"><Pencil size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{phrase("Editing")}</span>
                    ) : editError ? (
                      <Tooltip content={editError}>
                        <span className="dt-mate-state dt-mate-state--bad"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{phrase("Can't be met")}</span>
                      </Tooltip>
                    ) : m.suppressed ? (
                      <span className="dt-mate-state"><Ban size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{phrase("Suppressed")}</span>
                    ) : bad ? (
                      <Tooltip content={mateProblem(st!.status, st!.message)}>
                        <span className="dt-mate-state dt-mate-state--bad"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{st!.status === "invalid" ? "Invalid" : "Not met"}</span>
                      </Tooltip>
                    ) : st?.status === "redundant" ? (
                      <span className="dt-mate-state dt-mate-state--warn">{phrase("Redundant")}</span>
                    ) : null}
                    {!readOnly && (
                      <IconButton className="dt-row-action" size={24} icon={FlipVertical2} label={`Flip ${m.name}`} pressed={!!m.flip}
                        description="Turns the joined parts over about the connector's red axis."
                        onClick={(e) => { e.stopPropagation(); patchMate(m, { flip: !m.flip }); }} />
                    )}
                  </li>
                );
              })}
              {relations.map((r) => {
                const k = RELATION_KINDS.find((x) => x.id === r.kind.type);
                const Icon = k?.icon ?? RELATION_KINDS[0].icon;
                const name = `${k?.label ?? "Linked"} relation`;
                const [ma, mb] = [mateOf(r.mate_a)?.name, r.mate_b ? mateOf(r.mate_b)?.name : undefined];
                const teeth = r.kind.teeth ? ` · ${r.kind.teeth[0]}:${r.kind.teeth[1]} teeth` : "";
                const linked = ma && mb ? `${ma} drives ${mb}${teeth}` : ma ?? "";
                const remove = () => {
                  if (set([entry("relations", r.id, null)])) undoToast(`Deleted ${name.toLowerCase()}`, () => set([entry("relations", r.id, r)]));
                };
                const menu = (): MenuItem[] => sectionedMenu([], [], [
                  { label: "Copy name", icon: Copy, onSelect: () => copyText(name) },
                  help("tool:assembly"),
                  { label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: remove, ...offWhen(editReason) },
                ]);
                return (
                  <li key={r.id} className="list-row dt-row dt-relation" data-relation={r.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openContextMenuAt(e.clientX, e.clientY, menu());
                    }}>
                    <button type="button" className="dt-row-main dt-mate-row"
                      onKeyDown={(e) => {
                        if (isMenuKey(e)) {
                          e.preventDefault();
                          const p = menuPointFor(e.currentTarget);
                          openContextMenuAt(p.x, p.y, menu());
                        } else if ((e.key === "Delete" || e.key === "Backspace") && !editReason) {
                          e.preventDefault();
                          remove();
                        }
                      }}>
                      <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                      <span className="dt-mate-text">
                        <span className="ui-truncate dt-mate-name">{name}</span>
                        {linked && <span className="ui-truncate dt-mate-parts">{linked}</span>}
                      </span>
                    </button>
                    {!readOnly && <IconButton className="dt-row-action" size={24} icon={Trash2} label={`Delete ${name}`} onClick={remove} />}
                  </li>
                );
              })}
            </ul>
            {shownMate && ANIMATABLE.has(shownMate.kind) && !shownMate.suppressed && (
              <MateDrive mate={shownMate} value={driving?.mate === shownMate.id ? driving.value : mateStatus(shownMate.id)?.values?.[0]?.value ?? 0}
                playing={driving?.mate === shownMate.id && driving.playing}
                onValue={(v) => { setDriving({ mate: shownMate.id, value: v, playing: false }); drive(shownMate.id, v); }}
                onPlay={() => setDriving((d) => ({ mate: shownMate.id, value: d?.mate === shownMate.id ? d.value : mateStatus(shownMate.id)?.values?.[0]?.value ?? 0, playing: !(d?.playing && d.mate === shownMate.id) }))}
                onStop={stopDriving} />
            )}
            {!mates.length && <p className="dt-panel-note">{phrase("Press Add mate, then click a face on each of two parts. The connector snaps to the center, an edge, a corner, or a circle. Blue is the mate axis.")}</p>}
            {mates.length > 0 && !shownMate && <p className="dt-panel-note">{phrase("Select a mate to highlight its parts. Flip turns them over about the red axis.")}</p>}
              </TabsContent>
              <TabsContent value="joints" className="dt-tab-body">
                {jointsPanel}
              </TabsContent>
              <TabsContent value="explode" className="dt-tab-body dt-explode-tab">
          <ExplodePanel steps={explodeSteps} nameOf={(id) => nameOf(id)} units={units} editReason={editReason} selection={selInst.map((i) => i.id)} shown={explode}
            onShow={showExplode} onChange={(st) => set([entry("explode_steps", st.id, st)])} onMove={moveStep} onDelete={deleteStep} />
              </TabsContent>
              <TabsContent value="drive" className="dt-tab-body">
                {dockTab === "drive" && <Suspense fallback={<p className="dt-panel-note">{phrase("Loading the drive…")}</p>}><DrivePanel host={driveHost} /></Suspense>}
              </TabsContent>
              <TabsContent value="teleop" className="dt-tab-body">
                {dockTab === "teleop" && <Suspense fallback={<p className="dt-panel-note">{phrase("Loading teleoperation…")}</p>}><TeleopPanel host={teleopHost} /></Suspense>}
              </TabsContent>
            </Tabs>
          } />
        </ResizableDock>
      }
      canvas={
        <div ref={canvasRef} className={`dt-asm-canvas${draft ? " is-mating" : measuring ? " is-measuring" : ""}`} onPointerMove={trackPointer} onPointerLeave={() => setPointer(null)}
          data-mate-step={draft ? (preview?.result.state === "error" ? "error" : draft.picks[1] && draft.picks[0] ? "preview" : draft.picks[0] ? "second" : "first") : undefined}
          // What the view shows, for tests and agents reading the page: the pre-highlighted ref, each highlight as style:ref, the connector triads.
          data-hover={hoverRefForView ?? undefined}
          data-highlights={highlights.flatMap((h) => h.refs.map((r) => `${h.style}:${r}`)).join(" ") || undefined}
          data-triads={triadSpecs.map((t) => `${t.key}:${t.style}`).join(" ") || undefined}
          data-ghost={bodies.filter((b) => b.ghost).map((b) => b.id).join(" ") || undefined}
          data-mate-triads={matesWorld.length} data-ik={robotTools.ik ? "on" : undefined}
          // The robot's tool (world mm and canvas px) and how far the last IK drag ended from its target (mm).
          data-tool-at={robotTools.toolAt?.map((v) => Math.round(v * 100) / 100).join(",") || undefined}
          data-tool-screen={robotTools.ik ? robotTools.toolScreen()?.join(",") : undefined}
          data-ik-error={robotTools.lastIkError() != null ? Math.round(robotTools.lastIkError()! * 1000) / 1000 : undefined}
          data-solve-ms={solveMs != null ? Math.round(solveMs * 10) / 10 : undefined} data-contact-ms={contactMs ?? undefined}
          data-placed={instances.length && instances.every((i) => i.suppressed || worldBoxes[i.id]) ? "all" : undefined}
          onKeyDown={(e) => {
            if (!isMenuKey(e) || draft) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            const inst = selInst[0];
            openContextMenuAt(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), inst ? instanceMenu(inst, null) : canvasMenu());
          }}>
          <VoiceLauncher drawing={false} />
          <Viewport ref={viewport} bodies={bodies} loading={loading} hidden={EMPTY} selected={draft || measuring ? EMPTY : selected} hover={hoverRefForView}
            highlights={section.highlights.length ? [...highlights, ...section.highlights] : highlights}
            section={section.view} onSectionClear={section.clear}
            sectionPicking={section.picking} onSectionPickFace={section.setPicking} onSectionFlip={section.flipSide} onSectionSlide={section.slide}
            pickFilter={section.picking && !draft ? SECTION_PICK : measuring && !draft ? MEASURE_PICK : FACES_EDGES} pickModel={pickModel} pickingEnabled onPick={(h, mods) => (mode === "move" ? undefined : onPick(h, mods))}
            onHover={onHover} onContextMenu={onCanvasMenu} onBoxSelect={mode === "move" ? undefined : onBoxSelect}
            onDoubleClick={draft || mode === "move" ? () => undefined : undefined}
            navPreset={navPreset} theme={theme} onReady={setOverlay} showViewControls insets={insets} originPlanes="never"
            stageMode={stageMode}
            onStageMode={(m) => {
              setStageMode(m);
              if (m === "cad" && turntable) {
                setTurntable(false);
                viewport.current?.setTurntable?.(false);
              }
            }}
            mateVisibility={mates.length ? (stageMode === "cad" ? labelMode : "none") : undefined} onMateVisibility={setMateLabels} />
          {stageMode !== "cad" && !draft && !measuring && (
            <ShowcaseBar
              stageMode={stageMode}
              onStageMode={(m) => {
                setStageMode(m);
                if (m === "cad" && turntable) {
                  setTurntable(false);
                  viewport.current?.setTurntable?.(false);
                }
              }}
              poses={poses}
              animations={animationsList}
              posePlaying={!!posePlaying}
              activeAnimId={showcaseAnimId}
              hasExplode={explodeSteps.length > 0}
              exploded={explode > 0.05}
              turntable={turntable}
              onPose={(id) => {
                const p = poses.find((x) => x.id === id);
                if (p) goToPose([p]);
              }}
              onPlayAnimation={(id) => {
                setShowcaseAnimId(id);
                window.dispatchEvent(new CustomEvent("graphicad:play-trajectory", { detail: { id, loop: true } }));
              }}
              onStopPlayback={() => {
                setShowcaseAnimId(null);
                stopPose();
                window.dispatchEvent(new CustomEvent("graphicad:play-trajectory", { detail: { stop: true } }));
              }}
              onToggleExplode={() => showExploded(explode > 0.05 ? 0 : 1)}
              onToggleTurntable={() => {
                const next = !turntable;
                setTurntable(next);
                viewport.current?.setTurntable?.(next);
              }}
            />
          )}
          {paired && <Suspense fallback={null}><TeleopLive host={teleopHost} /></Suspense>}
          {stageMode === "cad" && (
            <MateMarkers overlay={overlay} markers={markers} onSelect={(id) => { setSelected(new Set()); setSelectedMate(id); }} onHover={setHoverMate} onEdit={editMate}
              onMenu={(id, at) => {
                const m = mateOf(id);
                if (m) openContextMenuAt(at.x, at.y, mateMenu(m));
              }} />
          )}
          {pickHint && pointer && (
            <div ref={hintRef} className={`dt-pick-hint${hoverFace?.valid ? "" : " is-invalid"}`} style={{ transform: hintTransform(pointer, hintSize.current, canvasRef.current) }} role="status">
              {pickHint}
            </div>
          )}
          {measuring && !draft && (
            <AssemblyMeasureOverlay
              pair={asmMeasurePair}
              previewPair={asmPreviewPair}
              single={asmSingle}
              names={asmMeasureNames}
              hoverName={asmHoverName}
              units={units}
              overlay={overlay}
              theme={theme}
              active={measureKind}
              onActive={setMeasureKind}
              onClear={() => setMeasureRefs([])}
              onClose={stopMeasure}
            />
          )}
          {draft && draftInfo && (
            <MateDialog
              editing={!!draft.editing}
              kind={draft.kind}
              name={draft.name}
              picks={draft.picks.map((p, k) => (p ? {
                ref: p.ref,
                label: p.connectorId ? `Connector on ${nameOf(p.instance)}` : draft.asBuilt && k === 1 ? nameOf(p.instance) : pickLabel(p.type, nameOf(p.instance)),
              } : null)) as [never, never]}
              active={draft.active}
              flip={draft.flip}
              offset={draft.offset}
              rotation={draft.rotation}
              targetAngle={draft.targetAngle}
              result={preview?.result ?? { state: "picking", prompt: "" }}
              guessed={guessed}
              doneDisabledReason={doneReason}
              readOnly={readOnly}
              onKind={chooseKind}
              onName={(n) => updateDraft({ name: n, nameEdited: true })}
              onActivate={(i) => updateDraft({ active: i })}
              onRemove={(i) => setDraft((d) => (d ? { ...d, picks: (i === 0 ? [null, d.picks[1]] : [d.picks[0], null]) as MateDraft["picks"], active: i } : d))}
              onChipHover={setChipHover}
              onFlip={() => setDraft((d) => (d ? { ...d, flip: !d.flip } : d))}
              onSwap={() => setDraft((d) => (d ? { ...d, picks: [d.picks[1], d.picks[0]] } : d))}
              onRotate={(delta = 90) => setDraft((d) => (d ? { ...d, rotation: [d.rotation[0], d.rotation[1], (((d.rotation[2] + delta + 180) % 360) + 360) % 360 - 180] } : d))}
              onReset={() => updateDraft({ flip: false, offset: [0, 0, 0], rotation: [0, 0, 0], targetAngle: 0 })}
              onOffset={(v) => updateDraft({ offset: v })}
              onRotation={(v) => updateDraft({ rotation: v })}
              onTargetAngle={(deg) => updateDraft({ targetAngle: deg })}
              onDone={commitMate}
              onCancel={cancelMate}
              asBuilt={draft.asBuilt}
              onAsBuilt={(on) => {
                setAsBuiltPref(on);
                updateDraft({ asBuilt: on });
              }}
              limits={draft.limits}
              onLimits={(dof, l) => setDraft((d) => (d ? { ...d, limits: { ...d.limits, [dof]: l } } : d))}
            />
          )}
          {review && !draft && (
            <LinksReview proposal={review.proposal} busy={review.busy} error={review.error} accepted={review.accepted} tint={reviewTint} joints={jointMates.length}
              onToggle={(k) => setReview((r) => {
                if (!r) return r;
                const a = new Set(r.accepted);
                if (a.has(k)) a.delete(k);
                else a.add(k);
                return { ...r, accepted: a };
              })}
              onHover={(k) => setReview((r) => (r ? { ...r, hover: k } : r))}
              onZoom={(k) => {
                const l = review.proposal?.links[k];
                if (!l) return;
                setSelected(new Set(l.instances));
                requestAnimationFrame(() => viewport.current?.zoomToSelection());
              }}
              onDone={acceptReview} onCancel={() => setReview(null)} />
          )}
          {autoMate && !draft && !review && (
            <AutoMatePanel
              proposals={autoMate.proposals}
              accepted={autoMate.accepted}
              kindOverrides={autoMate.kindOverrides}
              scope={autoMate.scope}
              canScopeSelected={selInst.length >= 2}
              maxGapMm={autoMate.maxGapMm}
              asBuilt={autoMate.asBuilt}
              previewId={autoMate.previewId}
              readOnly={readOnly}
              onScope={(scope) => refreshAutoMate({ scope, maxGapMm: autoMate.maxGapMm, asBuilt: autoMate.asBuilt })}
              onMaxGap={(maxGapMm) => refreshAutoMate({ scope: autoMate.scope, maxGapMm, asBuilt: autoMate.asBuilt })}
              onAsBuilt={(asBuilt) => refreshAutoMate({ scope: autoMate.scope, maxGapMm: autoMate.maxGapMm, asBuilt })}
              onRefresh={() => refreshAutoMate({ scope: autoMate.scope, maxGapMm: autoMate.maxGapMm, asBuilt: autoMate.asBuilt })}
              onToggle={(id) =>
                setAutoMate((a) => {
                  if (!a) return a;
                  const next = new Set(a.accepted);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return { ...a, accepted: next };
                })
              }
              onKindChange={(id, kind) => setAutoMate((a) => (a ? { ...a, kindOverrides: { ...a.kindOverrides, [id]: kind } } : a))}
              onHover={(hover) => setAutoMate((a) => (a ? { ...a, hover } : a))}
              onPreview={(previewId) => setAutoMate((a) => (a ? { ...a, previewId } : a))}
              onZoom={(id) => {
                const m = autoMate.proposals.find((x) => x.id === id);
                if (!m) return;
                setSelected(new Set([m.a.instance, m.b.instance]));
                requestAnimationFrame(() => viewport.current?.zoomToSelection());
              }}
              onDone={applyAutoMates}
              onCancel={() => setAutoMate(null)}
            />
          )}
          {clash && !draft && !review && !autoMate && (
            <InterferencePanel scope={clash.scope} busy={clash.busy} error={clash.error} clashes={clash.clashes} ms={clash.ms} nameOf={nameOf} selectedPair={clash.picked} live={clash.live} units={units}
              scopeText={`${clash.scope === "all" ? "Whole assembly" : `${plural(clash.ids?.length ?? 0, "selected part", "selected parts")} against the rest`}${groups.length ? "; parts of one link are not compared" : ""}.`}
              onLive={(on) => setClash((c) => (c ? { ...c, live: on } : c))} onRun={() => void runInterference(clash.scope, clash.ids)}
              ignored={robotTools.ignored.size}
              onIgnoreShown={() => {
                robotTools.ignorePairs(clash.clashes ?? []);
                setClash((x) => (x ? { ...x, clashes: [], picked: null } : x));
              }}
              onShowIgnored={() => {
                robotTools.unignoreAll();
                setTimeout(() => void runInterference(clash.scope, clash.ids), 0);
              }}
              onPick={(k) => {
                const c = clash.clashes?.[k];
                if (!c) return;
                setClash((x) => (x ? { ...x, picked: k } : x));
                setSelected(new Set([c.a, c.b]));
                requestAnimationFrame(() => viewport.current?.zoomToSelection());
              }}
              onClose={() => setClash(null)} />
          )}
          {enclosureOpen && session.kind === "remote" && (
            <Suspense fallback={null}>
              <EnclosurePanel docId={doc.id} branch={branch ?? "main"} readOnlyReason={readOnly ? READ_ONLY : null} nameOf={nameOf}
                onSelect={(ids) => setSelected(new Set(ids))}
                onCheckInterference={(ids) => void runInterference("selection", ids)}
                onClose={() => setEnclosureOpen(false)} />
            </Suspense>
          )}
          {robotTools.panels}
          {!draft && dic.overlay}
          {baseOpen && <Suspense fallback={null}><MobileBaseDialog host={driveHost} onClose={() => setBaseOpen(false)} /></Suspense>}
          {loading && instances.length > 0 && bodies.length === 0 && !draft && <PartsLoadingNote waitingFor={waitingWords} parts={instances.length} />}
          {!instances.length && !draft && (
            <EmptyState className="dt-canvas-empty" icon={InsertPart} title={phrase("Insert your first part")}
              description={partTabs.length ? "Parts come from the Components in this document. The first one is fixed in place; mate the others to it." : "Model a part in a Component first, then insert it here."}
              primary={partTabs.length && !readOnly ? { label: "Insert part", onClick: () => setInsertOpen(true) } : undefined} />
          )}
          {(draft || mates.length > 0) && (
            <div className="mate-legend" aria-hidden="true">
              <span><i className="mate-swatch a" /> {phrase("Connector A")}</span>
              <span><i className="mate-swatch b" /> {phrase("Connector B")}</span>
              <span><i className="mate-swatch z" /> {phrase("Mate axis")}</span>
              <span><i className="mate-swatch x" /> {phrase("Lines up the turn")}</span>
            </div>
          )}
        </div>
      }
      status={
        <StatusBar
          aria-label={phrase("Assembly status")}
          left={<StatusItem live tone={tone}>{statusText}</StatusItem>}
          right={solveMs != null ? (
            <StatusItem title={`The mates of ${plural(instances.length, "instance", "instances")} in ${plural(bodyCount, "moving body", "moving bodies")} solve in this time`}>
              <span className="num">{plural(bodyCount, "body", "bodies")} · solved in {solveMs < 10 ? solveMs.toFixed(1) : Math.round(solveMs)} ms</span>
            </StatusItem>
          ) : undefined}
          center={
            measuring && asmMeasurePair ? (
              <StatusItem title={asmMeasureNames.join(" to ")}>
                <span className="num">
                  Min {spanText(asmMeasurePair.min, units)}
                  {asmMeasurePair.center ? ` · Centre ${spanText(asmMeasurePair.center, units)}` : ""}
                  {asmMeasurePair.angle != null ? ` · ${asmMeasurePair.angle.toFixed(2)}°` : ""}
                </span>
              </StatusItem>
            ) : measuring && asmPreviewPair ? (
              <StatusItem title={phrase("Hover preview distance")}>
                <span className="num">
                  Preview {spanText(asmPreviewPair.min, units)}
                  {asmPreviewPair.angle != null ? ` · ${asmPreviewPair.angle.toFixed(2)}°` : ""}
                </span>
              </StatusItem>
            ) : measuring && asmSingle ? (
              <StatusItem title={asmMeasureNames[0] ?? asmHoverName ?? undefined}>
                {asmMeasureNames[0] ?? asmHoverName} · <span className="num">{asmSingle.text}</span>
              </StatusItem>
            ) : robotTools.reachStatus ? <StatusItem title={phrase("The tool's reach: its joints swept through their limits")}>{robotTools.reachStatus}</StatusItem>
            : selInst.length === 2 && quickSelPair ? (
              <StatusItem onClick={() => startMeasure(selInst.map((i) => `body:${i.id}`))} title={phrase("Open Measure for these two parts")}>
                2 parts selected · <span className="num">Min {spanText(spanOf(quickSelPair, "min"), units)}</span>
              </StatusItem>
            )
            : selInst.length > 1 ? <StatusItem>{plural(selInst.length, "part", "parts")} selected</StatusItem>
            : one && oneBox ? <StatusItem title={`Overall size of ${displayName(one.name)}`}>{displayName(one.name)} · <span className="num">{formatSize(boxSize(oneBox), units)}</span></StatusItem>
              : solve?.warnings?.length ? <StatusItem tone="warning" title={solve.warnings.join("\n")}>{solve.warnings[0]}</StatusItem> : null
          }
        />
      }
    />
  );
}

const EMPTY: ReadonlySet<string> = new Set();
/** Parts this close (mm) touch, for "Group into links": a screw head on its part, a shank in its hole. */
const CONTACT_MM = 0.2;
/** Tints of proposed links: distinct hues clear of the selection colours. */
const LINK_TINTS: [number, number, number][] = [
  [0.36, 0.55, 0.94], [0.25, 0.71, 0.55], [0.88, 0.63, 0.23], [0.7, 0.43, 0.88], [0.88, 0.38, 0.49],
  [0.25, 0.73, 0.79], [0.6, 0.66, 0.23], [0.85, 0.51, 0.31], [0.5, 0.55, 1], [0.34, 0.76, 0.42],
];
const tintCss = (t: readonly number[]) => `rgb(${t.map((v) => Math.round(v * 255)).join(" ")})`;

/** Above this many instances (an imported robot) folders start closed and copies collapse into one row. */
const LARGE = 60;
type DockTab = "mates" | "joints" | "explode" | "teleop" | "drive";

/** `old` with all measurable DOF limits replaced from `map`. */
function limitsMapToList(kind: MateKind, map: LimitsMap, old: MateLimit[]): MateLimit[] {
  const dofs = MEASURABLE_DOFS[kind] ?? [];
  if (!dofs.length) return old;
  const dofSet = new Set<Dof>(dofs);
  const rest = old.filter((x) => !dofSet.has(x.dof));
  const next: MateLimit[] = [...rest];
  for (const dof of dofs) {
    const l = map[dof];
    if (!l || (l.min == null && l.max == null)) continue;
    const [lo, hi] = l.min != null && l.max != null && l.min > l.max ? [l.max, l.min] : [l.min, l.max];
    next.push({ dof, ...(lo != null ? { min: lo } : {}), ...(hi != null ? { max: hi } : {}) });
  }
  return next;
}
const EMPTY_MAP: Record<string, never> = {};
const FACES_EDGES = new Set(["face", "edge"] as const);
const MEASURE_PICK = new Set(["face", "edge", "vertex"] as const);
const SECTION_PICK = new Set(["face"] as const);

/** Where the cursor hint goes: below right of the cursor, or flipped to the left or above where it would leave the canvas. */
function hintTransform(at: { x: number; y: number }, size: { w: number; h: number }, canvas: HTMLElement | null): string {
  const w = canvas?.clientWidth ?? Infinity, h = canvas?.clientHeight ?? Infinity;
  const x = at.x + 16 + size.w > w - 8 ? at.x - 12 - size.w : at.x + 16;
  const y = at.y + 18 + size.h > h - 8 ? at.y - 12 - size.h : at.y + 18;
  return `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
}

/** "Planar face", "Circular edge"…: what a pick is, for the hint at the cursor. */
const hitKindLabel = (type: string | undefined) => (type === "circle" || type === "line" ? edgeKindLabel(type === "circle") : faceKindLabel(type));

/** A solver message in plain words. */
function plainSolverMessage(msg: string): string {
  if (/connector/i.test(msg)) return "One of the picks no longer exists. Pick the faces again.";
  return msg.replace(/^./, (c) => c.toUpperCase());
}
function mateProblem(status: string, message?: string): string {
  if (status === "invalid") return message ? plainSolverMessage(message) : "its picks are no longer valid";
  return "the other mates stop it from being met";
}
/** The same problem as a sentence, for the mate's row. */
function mateProblemSentence(status: string, message?: string): string {
  const p = mateProblem(status, message);
  return `${p.charAt(0).toUpperCase()}${p.slice(1)}${/[.!?]$/.test(p) ? "" : "."}`;
}

/** A selected revolute or slider mate's value: a field, a slider and Animate (plan 4.9 task 9). */
function MateDrive({ mate, value, playing, onValue, onPlay, onStop }: { mate: Mate; value: number; playing: boolean; onValue: (v: number) => void; onPlay: () => void; onStop: () => void }) {
  const rot = mate.kind === "revolute" || mate.kind === "pin_slot";
  // The slider and the field stop at the mate's limits (F23).
  const lim = primaryLimit(mate);
  const [min, max] = jointRange({ rotation: rot, min: lim?.min ?? null, max: lim?.max ?? null });
  const label = `${mate.name} ${rot ? "angle" : "position"}`;
  return (
    <div className="dt-drive" role="group" aria-label={`Drive ${mate.name}`}>
      <Slider aria-label={label} min={min} max={max} step={1} value={Math.max(min, Math.min(max, value))} onValueChange={onValue} />
      <NumberInput size={24} aria-label={label} className="dt-drive-value" value={Math.round(value * 10) / 10} unit={rot ? "°" : "mm"} step={rot ? 5 : 1}
        min={lim?.min} max={lim?.max} onChange={(_t, v) => v != null && Number.isFinite(v) && onValue(Math.max(min, Math.min(max, v)))} />
      <IconButton size={24} icon={playing ? Pause : Play} label={playing ? "Pause animation" : `Animate ${mate.name}`} pressed={playing} onClick={onPlay} />
      <IconButton size={24} icon={RotateCw} label="Back to the assembled pose" onClick={onStop} />
    </div>
  );
}

/**
 * Shown over a blank assembly while its parts are still rebuilding: what it waits for and for how long, so a
 * big import (hundreds of parts can take minutes on the server) never looks like nothing is happening. Its own
 * component, so the seconds tick without re-rendering the assembly.
 */
function PartsLoadingNote({ waitingFor, parts }: { waitingFor: string; parts: number }) {
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(t0);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.floor((now - t0) / 1000);
  const took = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  return (
    <div className="dt-canvas-empty">
      <div className="dt-parts-loading" role="status" aria-live="polite">
        <Spinner size={20} />
        <p className="dt-parts-loading-title">{waitingFor ? `Rebuilding ${waitingFor}…` : phrase("Loading the parts…")}</p>
        <p className="dt-parts-loading-desc">
          {`${plural(parts, "part", "parts")} will appear when it is done (${took} so far). A large STEP import can take several minutes the first time; later openings are quick.`}
        </p>
      </div>
    </div>
  );
}
