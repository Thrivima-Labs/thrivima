/**
 * Top-Level Physics Simulation Studio (`sim` tab) powered by MuJoCo 4.1 WASM.
 *
 * Features:
 * - Native Three.js Viewport displaying linked Assembly CAD parts + `SimProp` meshes
 * - Zero-React-rerender 60 FPS pose updates via `overlay.place(poses)`
 * - Dedicated single-threaded MuJoCo 4.1 Web Worker with 30 s scrubbable ring buffer
 * - Interactive 3D spring-damper perturbation (`Ctrl+Drag` or Perturb tool)
 * - 3D physics overlays (ground grid, contact normal force arrows, COM marker & drop line, Python `extra_geoms`)
 * - Live joint sliders, actuator programs, mobile base WASD/QE drive, SVG telemetry sparklines & saved run history
 * - Keep Pose (drives linked Assembly to settled joints in 1 undoable op), `.mjz` export, and MuJoCo Live handoff
 * - Multi-viewer room roles + Python Live Bridge (`SimCollabPanel`)
 * - Embedded AI Assistant (`useAgentSurfacePanel`) executing real MuJoCo simulations in-browser
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  Activity,
  AlertTriangle,
  Archive,
  Box as BoxIcon,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  ExternalLink,
  FastForward,
  Gamepad2,
  Gauge,
  Grid3x3,
  Hand,
  Layers,
  Link2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  StepForward,
  Trash2,
  Upload,
  Users,
  ToyBrick,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { assemblyData, type AssemblySolve, type M16 } from "@graphicad/ai-core/src/assembly";
import { MATERIALS } from "@graphicad/ai-core/src/materials";
import {
  buildLinkFeedback,
  collectSimFeedbackForDoc,
  colorToRgba,
  compileAssemblyToMjcf,
  computeSimCadHash,
  defaultProgramUnit,
  matrixFromQuatPos,
  mjcfName,
  normalizeSimConfig,
  readSimTab,
  SIM_COLLECTIONS,
  writeScenePropsThreeData,
  type SimActuatorMode,
  type SimCadLinkEntry,
  type SimCollisionMode,
  type SimCompileOutput,
  type SimConfig,
  type SimProgram,
  type SimProp,
  type SimPropShape,
  type SimRunSummary,
  type SimPartMesh,
  type SimTelemetry,
  type SimUnmatedMode,
} from "@graphicad/ai-core/src/sim";
import {
  encodeU8Base64,
  parseTerrainMeshBytes,
  presetMetaOf,
  rasterizeMeshToTerrain,
  TERRAIN_PRESETS,
  type SimTerrainConfig,
  type SimTerrainPreset,
} from "@graphicad/ai-core/src/simTerrain";
import { compileAssemblyToUsd } from "@graphicad/ai-core/src/usdExport";
import type { Drive } from "@graphicad/ai-core/src/library/drivetrain/kinematics";
import { phrase } from "../../i18n";
import type { DocSession, SimWsControlAction, SimWsIncoming, SimWsStatePayload } from "../../doc/session";
import { orderedTabs, type CameraState, type Op } from "../../doc/types";
import { local, type AssemblyDrive } from "../../kernel/local";
import type { RegenBatchItem, RegenBody, RegenResult } from "../../partstudio/regen";
import { PARTS_COLLECTION, parsePartProps } from "../../partstudio/partProps";
import { setAnalysisState } from "../../partstudio/analysis/state";
import { loadLinked, isLinked, partSourceKey, type PartSource } from "../assembly/crossDoc";
import { hashText, kindSignature, staleSources, wantKey } from "../assembly/sourceLoad";
import { mul as mulM } from "../assembly/kinematics";
import { boxOf, IDENT, toViewMatrix, type Instance, type SolveResult } from "../assembly/model";
import { useExportCommands } from "../exports";
import { offWhen } from "../offWhen";
import { useAgentSurfacePanel } from "../../ai/AssistantPanel";
import { simSurface, type SimSurfaceHost } from "../../ai/agent/sim/surface";
import { VoiceLauncher } from "../../ai/voice/VoiceLauncher";
import type { Mention } from "../../ai/agent/mentions";
import { Viewport, type OverlayContext, type ViewBody, type ViewportHandle } from "../../viewport/Viewport";
import type { NavPreset } from "../../viewport/navigation";
import { presetFor } from "../../viewport/materials";
import {
  Badge,
  Button,
  EmptyState,
  friendlyError,
  IconButton,
  Input,
  isEditableTarget,
  NumberInput,
  ResizableDock,
  Segmented,
  Select,
  Slider,
  Spinner,
  StatusBar,
  StatusItem,
  StudioLayout,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  Toggle,
  Toolbar,
  useCommands,
  useDock,
  type Command,
  type ToolbarGroup,
} from "../../ui";
import { buildPartMaterialOp, buildSimFeaLoadOp } from "./simCadFeedback";
import type { SimWorkerJointInfo } from "./simWorker";
import {
  downloadMjz,
  downloadRlBundle,
  openInMuJoCoLive,
  SimWorkerClient,
  type SimLiveContact,
  type SimLiveFrame,
  type SimModelMeta,
} from "./simClient";
import { SimOverlayLayer } from "./SimOverlayLayer";
import { SimTelemetryChart } from "./SimTelemetryChart";
import { SimCollabPanel, type SimCameraMode, type SimCollabState } from "./SimCollabPanel";
import "./sim.css";

export interface SimTabProps {
  session: DocSession;
  tabId: string;
  docId: string;
  branch?: string;
  mode: "local" | "server";
  theme: "dark" | "light";
  navPreset: NavPreset;
  regenFor: (tab: string, configuration?: string | null, preview?: Op[], signal?: AbortSignal) => Promise<RegenResult>;
  regenBatchFor?: (
    items: readonly RegenBatchItem[],
    onItem: (key: string, result: RegenResult) => void,
    onError: (key: string, err: unknown) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
  onOpenTab?: (tabId: string) => void;
}

const SPEED_OPTIONS = [0.1, 0.25, 0.5, 1, 2] as const;

const GRAVITY_PRESETS: { id: string; label: string; z: number }[] = [
  { id: "earth", label: "Earth (-9.81)", z: -9.81 },
  { id: "moon", label: "Moon (-1.62)", z: -1.62 },
  { id: "mars", label: "Mars (-3.72)", z: -3.72 },
  { id: "zero", label: "Zero-G (0)", z: 0 },
];

// check-ui-allow raw-hex: 3D scene prop material presets stored in document SimProp.color (not UI chrome)
const PROP_COLOR_SWATCHES = ["#e07a5f", "#3d85c6", "#e6b450", "#7a9e7e", "#8d7b68", "#a882dd", "#d95f76", "#64748b"] as const;

const EMPTY_SET = new Set<string>();
/** The interactive scene, with its renderer: loaded only by a simulation that has one. */
const PlayView = lazy(() => import("./play/PlayView"));
const READ_ONLY_MSG = "You can view this simulation but not change it.";
const LIVE_TEL_MAX = 180;

function gravityPresetId(g: [number, number, number]): string {
  if (Math.abs(g[0]) > 1e-4 || Math.abs(g[1]) > 1e-4) return "custom";
  for (const p of GRAVITY_PRESETS) {
    if (Math.abs(g[2] - p.z) < 0.02) return p.id;
  }
  return "custom";
}

function defaultPropDraft(shape: SimPropShape = "box"): Omit<SimProp, "id"> {
  if (shape === "table") {
    return { name: "Workbench", shape, size: [400, 300, 200], pos: [0, 0, 0], dynamic: false, mass_kg: 5 };
  }
  if (shape === "ramp") {
    return { name: "Ramp", shape, size: [300, 200, 100], pos: [200, 0, 0], dynamic: false, mass_kg: 2 };
  }
  if (shape === "sphere") {
    return { name: "Ball", shape, size: [50, 50, 50], pos: [120, 0, 120], dynamic: true, mass_kg: 0.25 };
  }
  if (shape === "cylinder") {
    return { name: "Cylinder", shape, size: [50, 50, 80], pos: [120, 0, 80], dynamic: true, mass_kg: 0.35 };
  }
  return { name: "Cube", shape: "box", size: [50, 50, 50], pos: [120, 0, 120], dynamic: true, mass_kg: 0.25 };
}

function makeLocalId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

interface HudReadout {
  simTime: number;
  rtf: number;
  playing: boolean;
  contactCount: number;
  historyLen: number;
  historyIdx: number;
  diverged: boolean;
  diagnostic?: string;
  qpos: number[];
  qfrc: number[];
  ctrl: number[];
  sensors?: Record<string, number[]>;
}

interface PropDraft {
  editingId: string | null;
  name: string;
  shape: SimPropShape;
  size: [number, number, number];
  pos: [number, number, number];
  rot_deg: [number, number, number];
  dynamic: boolean;
  mass_kg: number;
  color: string;
}

interface ProgramDraft {
  editingId: string | null;
  name: string;
  joint: string;
  mode: SimActuatorMode;
  wave: "constant" | "sine" | "keyframes";
  constant: number;
  sineAmp: number;
  sineFreq: number;
  sineOffset: number;
  keyframesText: string;
  kp: number;
  kv: number;
  forceLimit: number;
}

export function SimStudio({
  session,
  tabId,
  docId,
  branch = "main",
  mode,
  theme,
  navPreset,
  regenFor,
  regenBatchFor,
  onOpenTab,
}: SimTabProps) {
  const dock = useDock();
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);

  const doc = session.doc();
  const tab = doc.tabs[tabId];
  const simData = useMemo(() => readSimTab(tab), [tab]);
  const { config: rawConfig, props: rawSimProps, programs: rawPrograms, runs, scene: rawScene } = simData;

  // Keep config / props / programs referentially stable by content so WASM doc re-parses
  // (e.g. saving a run, server WS op echoes, or unrelated tab edits) never spuriously recompile
  // MJCF, re-solve the assembly, or rebuild Three.js meshes.
  const simStableRef = useRef<{
    cfgSig: string; cfg: SimConfig;
    propsSig: string; props: SimProp[];
    progSig: string; programs: SimProgram[];
  }>({
    cfgSig: "", cfg: rawConfig,
    propsSig: "", props: rawSimProps,
    progSig: "", programs: rawPrograms,
  });
  const config = useMemo(() => {
    const sig = JSON.stringify(rawConfig);
    if (sig !== simStableRef.current.cfgSig) {
      simStableRef.current.cfgSig = sig;
      simStableRef.current.cfg = rawConfig;
    }
    return simStableRef.current.cfg;
  }, [rawConfig]);
  const simProps = useMemo(() => {
    const sig = JSON.stringify(rawSimProps);
    if (sig !== simStableRef.current.propsSig) {
      simStableRef.current.propsSig = sig;
      simStableRef.current.props = rawSimProps;
    }
    return simStableRef.current.props;
  }, [rawSimProps]);
  const programs = useMemo(() => {
    const sig = JSON.stringify(rawPrograms);
    if (sig !== simStableRef.current.progSig) {
      simStableRef.current.progSig = sig;
      simStableRef.current.programs = rawPrograms;
    }
    return simStableRef.current.programs;
  }, [rawPrograms]);

  const cadHash = useMemo(() => computeSimCadHash(doc, tabId), [doc, tabId]);
  const cadLinks = useMemo(() => collectSimFeedbackForDoc(doc).cadLinks(tabId), [doc, tabId]);
  const cadStale = cadLinks.stale;

  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  const editReason = readOnly ? READ_ONLY_MSG : null;

  const assemblyTabs = useMemo(
    () => orderedTabs(doc).filter((t) => t.kind.type === "assembly"),
    [doc],
  );

  // Resolve active assembly tab (configured one, or fallback to first assembly if one exists).
  const activeAsmTabId = config.assembly_tab && doc.tabs[config.assembly_tab]?.kind.type === "assembly"
    ? config.assembly_tab
    : assemblyTabs[0]?.id ?? "";

  // Key ALL upstream CAD data (assembly collections, instances, drives, Part Studio metadata,
  // and BOM properties) on `(cadHash, activeAsmTabId)` instead of raw `doc` object references.
  // Because `session.apply()` re-parses `doc` from gc-wasm on every op (and again on WS echo),
  // gating on `cadHash` prevents 10-20s redundant assembly solves and 3D Viewport rebuilds
  // whenever only Sim config, programs, props, or saved runs change!
  const cadSnapKey = `${activeAsmTabId}:${cadHash}`;
  const docLatestRef = useRef(doc);
  docLatestRef.current = doc;
  const upstreamCad = useMemo(() => {
    const d = docLatestRef.current;
    const asmTabNow = activeAsmTabId ? d.tabs[activeAsmTabId] : undefined;
    const asmCols = ((asmTabNow?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections ?? {});
    const asmDataNow = assemblyData(asmCols);
    const asmDrivesNow = (asmCols.drives ?? {}) as Record<string, Drive>;
    const liveInsts = Object.values(asmDataNow.instances).filter((i) => !i.suppressed);
    const srcMap = new Map<string, PartSource>();
    for (const inst of liveInsts) {
      const s = inst.source as PartSource;
      if (!s?.tab) continue;
      const k = partSourceKey(s);
      if (!srcMap.has(k)) srcMap.set(k, s);
    }
    const srcList = [...srcMap.entries()];
    const psTabs: Record<string, (typeof d.tabs)[string]> = {};
    for (const [, src] of srcList) {
      const t = d.tabs[src.tab];
      if (t) psTabs[src.tab] = t;
    }
    const bomOut: Record<string, Record<string, unknown>> = {};
    for (const t of Object.values(d.tabs)) {
      if (t.kind.type === "bom") {
        const colls = (t.kind as { collections?: Record<string, Record<string, unknown>> }).collections;
        Object.assign(bomOut, colls?.properties ?? {});
      }
    }
    return {
      asmTab: asmTabNow,
      asmCollections: asmCols,
      asmData: asmDataNow,
      asmDrives: asmDrivesNow,
      liveInstances: liveInsts,
      sourceList: srcList,
      partStudioTabs: psTabs,
      bomProps: bomOut,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cadSnapKey]);

  const { asmTab, asmData, asmDrives, liveInstances, sourceList, partStudioTabs, bomProps } = upstreamCad;

  const applyOp = useCallback(
    (op: Op, label?: string) => !readOnly && session.apply(op, label ? { label } : undefined),
    [readOnly, session],
  );
  const setEntry = useCallback(
    (collection: string, id: string, value: unknown, label?: string) =>
      applyOp({ op: "set_entry", tab: tabId, collection, id, value }, label),
    [applyOp, tabId],
  );
  const updateConfig = useCallback(
    (patch: Partial<SimConfig>, label = "Updated simulation settings") => {
      const next = normalizeSimConfig(patch, { ...config, assembly_tab: activeAsmTabId });
      setEntry(SIM_COLLECTIONS.config, "main", next, label);
    },
    [config, activeAsmTabId, setEntry],
  );

  // Auto-bind assembly_tab on first open if blank and an assembly exists.
  const autoBoundRef = useRef(false);
  useEffect(() => {
    if (!readOnly && !config.assembly_tab && assemblyTabs.length > 0 && !autoBoundRef.current) {
      autoBoundRef.current = true;
      updateConfig({ assembly_tab: assemblyTabs[0].id }, `Linked ${assemblyTabs[0].name}`);
    }
  }, [readOnly, config.assembly_tab, assemblyTabs, updateConfig]);

  // ------------------------------------------------------------------ 1. Load Assembly part meshes
  const [parts, setParts] = useState<Record<string, RegenResult>>({});
  const [loadingParts, setLoadingParts] = useState(false);
  const [partsProgress, setPartsProgress] = useState<{ done: number; total: number } | null>(null);
  const [initialPartsLoaded, setInitialPartsLoaded] = useState(false);

  // Live upstream CAD auto-sync: compute a geometry+variable signature per Component tab
  // so edits to Component variables/features or Document variables immediately re-regen only changed tabs.
  const kindSigsRef = useRef(new WeakMap<object, string>());
  const wantSources = useMemo(() => {
    const d = docLatestRef.current;
    const vars = hashText(JSON.stringify(d.variables ?? null));
    const m = new Map<string, string>();
    for (const [k, src] of sourceList) {
      m.set(k, isLinked(src) ? "linked" : `${kindSignature(partStudioTabs[src.tab]?.kind, kindSigsRef.current)}|${vars}`);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cadSnapKey]);
  const sourcesWant = useMemo(() => wantKey(wantSources), [wantSources]);
  const askedRef = useRef(new Map<string, string>());
  const regenForRef = useRef(regenFor);
  regenForRef.current = regenFor;
  const regenBatchForRef = useRef(regenBatchFor);
  regenBatchForRef.current = regenBatchFor;

  useEffect(() => {
    askedRef.current.clear();
    setInitialPartsLoaded(false);
    setPartsProgress(null);
    return () => {
      askedRef.current.clear();
    };
  }, [doc.id]);

  useEffect(() => {
    if (!sourceList.length) {
      setLoadingParts(false);
      setPartsProgress(null);
      setInitialPartsLoaded(true);
      return;
    }
    const stale = new Set(staleSources(sourceList.map(([k]) => k), wantSources, askedRef.current));
    if (!stale.size) {
      setLoadingParts(false);
      setPartsProgress(null);
      setInitialPartsLoaded(true);
      return;
    }
    const ac = new AbortController();
    setLoadingParts(true);
    const total = stale.size;
    let done = 0;
    setPartsProgress({ done: 0, total });
    const localItems: RegenBatchItem[] = [];
    const promises: Promise<void>[] = [];
    const askedAt = new Map<string, string>();
    for (const k of stale) {
      const sig = wantSources.get(k)!;
      askedAt.set(k, sig);
      askedRef.current.set(k, sig);
    }

    // Accumulate batch results and commit in a single state update once the batch completes,
    // avoiding N repeated full MJCF compiles, Three.js rebuilds, and queued MuJoCo WASM reloads
    // on multi-studio assemblies (e.g. 20+ part studios / hundreds of instances).
    const batchAcc: Record<string, RegenResult> = {};
    let hadUpdates = false;
    const onOk = (key: string, res: RegenResult) => {
      if (ac.signal.aborted) return;
      if (askedRef.current.get(key) !== askedAt.get(key)) return;
      batchAcc[key] = res;
      hadUpdates = true;
      done++;
      setPartsProgress({ done, total });
    };
    const onErr = (key: string) => {
      if (askedRef.current.get(key) === askedAt.get(key)) askedRef.current.delete(key);
      if (ac.signal.aborted) return;
      done++;
      setPartsProgress({ done, total });
    };

    const batchFn = regenBatchForRef.current;
    const singleFn = regenForRef.current;
    for (const [key, src] of sourceList) {
      if (!stale.has(key)) continue;
      if (isLinked(src)) {
        promises.push(loadLinked(src).then((r) => onOk(key, r), () => onErr(key)));
      } else if (doc.tabs[src.tab]?.kind.type === "part_studio") {
        if (batchFn && stale.size > 1) {
          localItems.push({ key, tab: src.tab, configuration: src.configuration ?? null });
        } else {
          promises.push(singleFn(src.tab, src.configuration ?? null, undefined, ac.signal).then((r) => onOk(key, r), () => onErr(key)));
        }
      }
    }
    if (localItems.length && batchFn) {
      promises.push(batchFn(localItems, onOk, onErr, ac.signal));
    }
    Promise.allSettled(promises).finally(() => {
      if (ac.signal.aborted) return;
      if (hadUpdates) {
        setParts((prev) => ({ ...prev, ...batchAcc }));
      }
      setPartsProgress(null);
      setLoadingParts(false);
      setInitialPartsLoaded(true);
    });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesWant, doc.id]);

  // ------------------------------------------------------------------ 2. Solve assembly + compile MJCF
  const asmSolve: AssemblySolve | null = useMemo(() => {
    if (!liveInstances.length) return null;
    try {
      return local.assemblySolve<AssemblySolve>(asmData);
    } catch {
      return null;
    }
  }, [asmData, liveInstances.length]);

  // O(1) lookup index per (sourceKey -> partId -> RegenBody) so 750+ instance assemblies avoid O(N*M) scans.
  const bodyIndex = useMemo(() => {
    const idx = new Map<string, Map<string, RegenBody>>();
    for (const [k, res] of Object.entries(parts)) {
      const byId = new Map<string, RegenBody>();
      for (const b of res.bodies) byId.set(b.id, b);
      idx.set(k, byId);
    }
    return idx;
  }, [parts]);

  const waitingForInitialParts = sourceList.length > 0 && !initialPartsLoaded;

  const partMeshesMap = useMemo(() => {
    const map = new Map<string, SimPartMesh>();
    if (waitingForInitialParts) return map;
    const boxCache = new Map<string, ReturnType<typeof boxOf> | null>();
    for (const inst of liveInstances) {
      const src = inst.source as PartSource;
      const sk = partSourceKey(src);
      const body: RegenBody | undefined = bodyIndex.get(sk)?.get(inst.source.part);
      if (body?.kind === "surface" && !body.positions.length) continue;

      const srcTab = partStudioTabs[inst.source.tab];
      const studioMeta =
        srcTab?.kind.type === "part_studio"
          ? parsePartProps((srcTab.kind.collections?.[PARTS_COLLECTION]?.[inst.source.part] ?? {}) as Record<string, unknown>)
          : null;
      const bomMeta = bomProps[`${inst.source.tab}:${inst.source.part}`] ?? {};
      const material = studioMeta?.material || (typeof bomMeta.material === "string" ? bomMeta.material : "");
      const density =
        studioMeta?.density ??
        (typeof bomMeta.density === "number" ? bomMeta.density : undefined) ??
        (material ? MATERIALS[material] ?? null : null);

      const bodyRgb: [number, number, number] | null = body?.color
        ? [body.color[0], body.color[1], body.color[2]]
        : null;
      const cacheKey = `${sk}/${inst.source.part}`;
      let box = boxCache.get(cacheKey);
      if (box === undefined) {
        box = body?.positions?.length ? boxOf(body.positions, IDENT) : null;
        boxCache.set(cacheKey, box);
      }

      map.set(inst.id, {
        positions: body?.positions ?? [],
        indices: body?.indices ?? null,
        color: bodyRgb ?? studioMeta?.color ?? null,
        density,
        box,
        name: inst.name,
        ...(material ? { material } : {}),
      });
    }
    return map;
  }, [liveInstances, bodyIndex, partStudioTabs, bomProps, waitingForInitialParts]);

  const effectiveConfig = useMemo(
    () => normalizeSimConfig({ ...config, assembly_tab: activeAsmTabId }),
    [config, activeAsmTabId],
  );

  const compiled: SimCompileOutput | null = useMemo(() => {
    if (waitingForInitialParts) return null;
    if (!liveInstances.length && !simProps.length) return null;
    try {
      return compileAssemblyToMjcf(asmData, partMeshesMap, effectiveConfig, simProps, programs, {
        robotName: asmTab?.name ?? tab?.name ?? "simulation",
        solve: asmSolve,
        drives: asmDrives,
        // Live SimStudio renders full CAD meshes in Three.js directly and only feeds lean
        // convex-hull workerMeshFiles to MuJoCo WASM; build full export STLs on-demand on export.
        includeExportMeshes: false,
      });
    } catch {
      return null;
    }
  }, [asmData, partMeshesMap, effectiveConfig, simProps, programs, asmTab?.name, tab?.name, asmSolve, asmDrives, liveInstances.length, waitingForInitialParts]);

  // The optional "Try it" scene: opened with the tab that has one, and when the Assistant has just made one. Its code,
  // its renderer and its worker load only then.
  const sceneKey = JSON.stringify(rawScene);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scene = useMemo(() => rawScene, [sceneKey]);
  const [playing, setPlaying] = useState(!!scene);
  const hadScene = useRef(!!scene);
  useEffect(() => {
    if (!!scene !== hadScene.current) setPlaying(!!scene);
    hadScene.current = !!scene;
  }, [scene]);
  const compileForPlay = useCallback(
    (cfg: SimConfig, props: SimProp[]) => {
      try {
        return compileAssemblyToMjcf(asmData, partMeshesMap, cfg, props, programs, { robotName: "scene", solve: asmSolve, drives: asmDrives, includeExportMeshes: false });
      } catch {
        return null;
      }
    },
    [asmData, partMeshesMap, programs, asmSolve, asmDrives],
  );

  // ------------------------------------------------------------------ 3. Viewport ViewBody[] (CAD parts + SimProps)
  const propRenderList = useMemo(() => writeScenePropsThreeData(simProps), [simProps]);

  const viewBodies: ViewBody[] = useMemo(() => {
    const out: ViewBody[] = [];

    // CAD Assembly instances
    for (const inst of liveInstances) {
      if (inst.hidden) continue;
      const src = inst.source as PartSource;
      const sk = partSourceKey(src);
      const b = bodyIndex.get(sk)?.get(inst.source.part);
      if (!b || !b.positions.length) continue;

      const srcTab = partStudioTabs[inst.source.tab];
      const studioMeta =
        srcTab?.kind.type === "part_studio"
          ? parsePartProps((srcTab.kind.collections?.[PARTS_COLLECTION]?.[inst.source.part] ?? {}) as Record<string, unknown>)
          : null;
      const bodyRgb: [number, number, number] | null = b.color ? [b.color[0], b.color[1], b.color[2]] : null;
      const color = studioMeta?.color ?? bodyRgb ?? null;
      const preset = presetFor(studioMeta?.material) ?? "cad-satin";

      const solvedT = asmSolve?.transforms?.[inst.id] ?? inst.transform;
      const liftedT: M16 = [...solvedT];
      if (compiled?.groundOffsetM) liftedT[11] += compiled.groundOffsetM * 1000;

      out.push({
        id: inst.id,
        name: inst.name,
        ...(b.hash ? { hash: b.hash } : {}),
        positions: b.positions,
        normals: b.normals,
        indices: b.indices,
        faces: b.faces,
        edges: b.edges,
        kind: b.kind ?? "solid",
        geometryKey: `${partSourceKey(src)}/${inst.source.part}`,
        appearance: { preset, ...(color ? { tint: color } : {}) },
        matrix: toViewMatrix(liftedT),
      });
    }

    // Scene Props (exact MuJoCo primitive meshes from writeScenePropsThreeData)
    for (const pr of propRenderList) {
      const tint: [number, number, number] = [pr.rgba[0], pr.rgba[1], pr.rgba[2]];
      const mat = toViewMatrix(pr.transformMm);
      for (const g of pr.geoms) {
        out.push({
          id: g.name,
          owner: pr.bodyName,
          name: pr.name,
          positions: g.positions,
          normals: g.normals,
          indices: g.indices,
          kind: "solid",
          appearance: { preset: "cad-satin", tint },
          matrix: mat,
        });
      }
    }

    return out;
  }, [liveInstances, bodyIndex, partStudioTabs, asmSolve, compiled?.groundOffsetM, propRenderList]);

  // ------------------------------------------------------------------ 4. Viewport + Overlay Layer
  const viewportRef = useRef<ViewportHandle>(null);
  const [overlay, setOverlay] = useState<OverlayContext | null>(null);
  const overlayLayerRef = useRef<SimOverlayLayer | null>(null);

  const [showContacts, setShowContacts] = useState(true);
  const [showCom, setShowCom] = useState(true);
  const [showFloor, setShowFloor] = useState(effectiveConfig.floor);
  const [perturbMode, setPerturbMode] = useState(false);

  const showContactsRef = useRef(showContacts);
  showContactsRef.current = showContacts;
  const showComRef = useRef(showCom);
  showComRef.current = showCom;

  useEffect(() => {
    setShowFloor(effectiveConfig.floor);
  }, [effectiveConfig.floor]);

  useEffect(() => {
    if (!overlay) return;
    const layer = new SimOverlayLayer(overlay, theme);
    layer.setFloorVisible(showFloor);
    layer.setTerrain(effectiveConfig.terrain ?? null);
    overlayLayerRef.current = layer;
    return () => {
      layer.dispose();
      overlayLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay]);

  useEffect(() => {
    overlayLayerRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    overlayLayerRef.current?.setFloorVisible(showFloor);
  }, [showFloor]);

  useEffect(() => {
    overlayLayerRef.current?.setTerrain(effectiveConfig.terrain ?? null);
  }, [effectiveConfig.terrain]);

  const terrainFileInputRef = useRef<HTMLInputElement>(null);
  const handleTerrainFileImport = useCallback(
    async (file: File | null | undefined) => {
      if (!file || readOnly) return;
      const lower = file.name.toLowerCase();
      try {
        if (lower.endsWith(".stl") || lower.endsWith(".obj")) {
          const buf = new Uint8Array(await file.arrayBuffer());
          const parsed = parseTerrainMeshBytes(buf, file.name);
          const terrain = rasterizeMeshToTerrain(parsed, {
            grid: 64,
            source_name: file.name,
            color: "#9a765c",
          });
          updateConfig({ terrain, floor: true }, `Imported 3D terrain ${file.name}`);
        } else if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".webp")) {
          const url = URL.createObjectURL(file);
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error("Could not decode heightmap image."));
              el.src = url;
            });
            const grid = 64;
            const canvas = document.createElement("canvas");
            canvas.width = grid;
            canvas.height = grid;
            const ctx2d = canvas.getContext("2d");
            if (!ctx2d) throw new Error("2D canvas unavailable.");
            ctx2d.drawImage(img, 0, 0, grid, grid);
            const pixels = ctx2d.getImageData(0, 0, grid, grid).data;
            const u8 = new Uint8Array(grid * grid);
            for (let row = 0; row < grid; row++) {
              // Flip Y so image top is +Y and bottom is -Y (row 0 = -Y in MuJoCo hfield).
              const imgRow = grid - 1 - row;
              for (let col = 0; col < grid; col++) {
                const px = (imgRow * grid + col) * 4;
                u8[row * grid + col] = Math.round(0.299 * pixels[px] + 0.587 * pixels[px + 1] + 0.114 * pixels[px + 2]);
              }
            }
            const terrain: SimTerrainConfig = {
              preset: "custom",
              size_x_mm: 20_000,
              size_y_mm: 20_000,
              max_height_mm: 800,
              grid,
              color: "#a86c48",
              friction: [0.9, 0.01, 0.002],
              heights_u8_b64: encodeU8Base64(u8),
              source_name: file.name,
            };
            updateConfig({ terrain, floor: true }, `Imported heightmap ${file.name}`);
          } finally {
            URL.revokeObjectURL(url);
          }
        }
      } catch (err) {
        console.warn("Terrain import failed:", err);
      }
    },
    [readOnly, updateConfig],
  );

  // ------------------------------------------------------------------ 5. Body lookup maps for zero-rerender 60 FPS poses
  const compiledRef = useRef<SimCompileOutput | null>(compiled);
  compiledRef.current = compiled;
  const propRenderRef = useRef(propRenderList);
  propRenderRef.current = propRenderList;

  const bodyLookup = useMemo(() => {
    const byName = new Map(compiled?.bodyMap.map((b) => [b.bodyName, b]) ?? []);
    const propGeomsByBody = new Map<string, string[]>();
    for (const pr of propRenderList) {
      propGeomsByBody.set(
        pr.bodyName,
        pr.geoms.map((g) => g.name),
      );
    }
    const bodyNameOfViewportId = new Map<string, string>();
    for (const b of compiled?.bodyMap ?? []) {
      for (const instId of b.instanceIds) bodyNameOfViewportId.set(instId, b.bodyName);
    }
    for (const pr of propRenderList) {
      bodyNameOfViewportId.set(pr.bodyName, pr.bodyName);
      for (const g of pr.geoms) bodyNameOfViewportId.set(g.name, pr.bodyName);
    }
    return { byName, propGeomsByBody, bodyNameOfViewportId };
  }, [compiled, propRenderList]);
  const bodyLookupRef = useRef(bodyLookup);
  bodyLookupRef.current = bodyLookup;

  const modelMetaRef = useRef<SimModelMeta | null>(null);
  const [modelMeta, setModelMeta] = useState<SimModelMeta | null>(null);
  const [workerState, setWorkerState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [liveLoading, setLiveLoading] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [manualOverrides, setManualOverrides] = useState<boolean>(false);

  const [hud, setHud] = useState<HudReadout>({
    simTime: 0,
    rtf: 0,
    playing: false,
    contactCount: 0,
    historyLen: 0,
    historyIdx: 0,
    diverged: false,
    qpos: [],
    qfrc: [],
    ctrl: [],
  });
  const lastBodyPosesRef = useRef<Float32Array | null>(null);
  const lastAppliedPosesRef = useRef<Float32Array | null>(null);
  const lastFrameRef = useRef<SimLiveFrame | null>(null);
  const lastHudUpdateRef = useRef(0);

  // Live telemetry ring buffer (updated at ~10 Hz while running).
  const liveTelRef = useRef<SimTelemetry>({ t: [], joints: {}, total_contact_force_n: [], com_z_mm: [] });
  const [liveTelVersion, setLiveTelVersion] = useState(0);

  // Selected saved run for telemetry inspection (null = show live telemetry).
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);
  const inspectedRun = useMemo(
    () => (inspectedRunId ? runs.find((r) => r.id === inspectedRunId) ?? null : null),
    [inspectedRunId, runs],
  );

  // ------------------------------------------------------------------ 6. Multi-Viewer Collab & Python Bridge State
  const [collab, setCollab] = useState<SimCollabState>(() => ({
    role: mode === "local" ? "local" : "controller",
    queuePosition: 0,
    controller: null,
    queue: [],
    spectators: [],
    spectatorCount: 0,
    maxSpectators: 8,
    bridgeConnected: false,
    fullReason: null,
  }));
  const collabRef = useRef(collab);
  collabRef.current = collab;
  const [cameraMode, setCameraMode] = useState<SimCameraMode>("free");
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;
  const [activeRobotCamId, setActiveRobotCamId] = useState<string | null>(null);
  const activeRobotCamIdRef = useRef<string | null>(null);
  activeRobotCamIdRef.current = activeRobotCamId;
  const simSeqRef = useRef(0);
  const lastBroadcastMsRef = useRef(0);

  // Invalidate dirty-pose diff cache whenever viewport bodies or overlay instance changes.
  useEffect(() => {
    lastAppliedPosesRef.current = null;
  }, [viewBodies, overlay]);

  const applyPosesToViewport = useCallback(
    (bodyPoses: ArrayLike<number>, bodyNamesList: readonly string[], forceAll = false) => {
      if (!overlay?.place || !bodyPoses.length) return;
      const { byName, propGeomsByBody } = bodyLookupRef.current;
      const nbody = Math.min(bodyNamesList.length, Math.floor(bodyPoses.length / 7));
      const prev = !forceAll && lastAppliedPosesRef.current && lastAppliedPosesRef.current.length === nbody * 7
        ? lastAppliedPosesRef.current
        : null;
      const poses: Record<string, Float32Array> = {};
      let updatedBodies = 0;
      for (let b = 1; b < nbody; b++) {
        const name = bodyNamesList[b];
        const o = b * 7;
        const x = bodyPoses[o];
        const y = bodyPoses[o + 1];
        const z = bodyPoses[o + 2];
        const qw = bodyPoses[o + 3];
        const qx = bodyPoses[o + 4];
        const qy = bodyPoses[o + 5];
        const qz = bodyPoses[o + 6];
        if (!Number.isFinite(x) || !Number.isFinite(qw)) continue;
        if (
          prev &&
          Math.abs(x - prev[o]) < 1e-6 &&
          Math.abs(y - prev[o + 1]) < 1e-6 &&
          Math.abs(z - prev[o + 2]) < 1e-6 &&
          Math.abs(qw - prev[o + 3]) < 1e-6 &&
          Math.abs(qx - prev[o + 4]) < 1e-6 &&
          Math.abs(qy - prev[o + 5]) < 1e-6 &&
          Math.abs(qz - prev[o + 6]) < 1e-6
        ) {
          continue;
        }
        updatedBodies++;
        const bWorldMm = matrixFromQuatPos([qw, qx, qy, qz], [x * 1000, y * 1000, z * 1000]);
        const entry = byName.get(name);
        if (entry && !entry.isProp) {
          for (const instId of entry.instanceIds) {
            const loc = entry.localTransforms[instId] ?? IDENT;
            poses[instId] = toViewMatrix(mulM(bWorldMm, loc));
          }
        } else {
          const geomIds = propGeomsByBody.get(name);
          if (geomIds) {
            const mat = toViewMatrix(bWorldMm);
            for (const gid of geomIds) poses[gid] = mat;
          }
        }
      }
      if (!lastAppliedPosesRef.current || lastAppliedPosesRef.current.length !== nbody * 7) {
        lastAppliedPosesRef.current = new Float32Array(nbody * 7);
      }
      for (let i = 0; i < nbody * 7; i++) lastAppliedPosesRef.current[i] = bodyPoses[i];
      if (updatedBodies > 0) overlay.place(poses);
    },
    [overlay],
  );

  // Record a point into the live telemetry buffer.
  const recordLiveTelemetry = useCallback((frame: SimLiveFrame, meta: SimModelMeta | null) => {
    const tel = liveTelRef.current;
    // Reset buffer if simulation restarted near t = 0.
    if (tel.t.length > 0 && frame.simTime < tel.t[tel.t.length - 1] - 0.05) {
      liveTelRef.current = { t: [], joints: {}, total_contact_force_n: [], com_z_mm: [] };
    }
    const cur = liveTelRef.current;
    if (cur.t.length > 0 && Math.abs(frame.simTime - cur.t[cur.t.length - 1]) < 0.02) return;

    cur.t.push(Math.round(frame.simTime * 1000) / 1000);
    const contactSum = frame.contacts.reduce((s, c) => s + (c.force || 0), 0);
    cur.total_contact_force_n.push(Math.round(contactSum * 100) / 100);
    cur.com_z_mm.push(Math.round(frame.com[2] * 1000 * 10) / 10);

    if (meta) {
      for (const j of meta.joints) {
        const label = j.mateName ?? j.name;
        const series = (cur.joints[label] ??= { pos: [], torque: [] });
        const rawPos = frame.qpos[j.qposAdr] ?? 0;
        const posCad = j.kind === "slide" ? rawPos * 1000 : (rawPos * 180) / Math.PI;
        series.pos.push(Math.round(posCad * 100) / 100);
        series.torque.push(Math.round((frame.qfrc[j.dofAdr] ?? 0) * 1000) / 1000);
      }
    }

    if (cur.t.length > LIVE_TEL_MAX) {
      cur.t.shift();
      cur.total_contact_force_n.shift();
      cur.com_z_mm.shift();
      for (const s of Object.values(cur.joints)) {
        s.pos.shift();
        s.torque.shift();
      }
    }
    setLiveTelVersion((v) => v + 1);
  }, []);

  // ------------------------------------------------------------------ 7. Dedicated MuJoCo 4.1 Worker Lifecycle
  const workerRef = useRef<SimWorkerClient | null>(null);

  // Handle incoming live frames from the local worker.
  const handleWorkerFrame = useCallback(
    (frame: SimLiveFrame) => {
      // If spectating another controller or Python Bridge, ignore local idle frames.
      const col = collabRef.current;
      if (mode === "server" && (col.bridgeConnected || col.role === "spectator" || col.role === "queued")) {
        return;
      }

      lastBodyPosesRef.current = frame.bodyPoses;
      lastFrameRef.current = frame;
      const meta = modelMetaRef.current;
      if (meta) {
        applyPosesToViewport(frame.bodyPoses, meta.bodyNames);
        // Live robot camera POV tracking (locks Three.js viewport camera onto selected MuJoCo <camera>).
        const camId = activeRobotCamIdRef.current;
        const cEntry = camId ? compiledRef.current?.cameraMap?.find((c) => c.id === camId) : undefined;
        if (cEntry) {
          const bIdx = cEntry.bodyName === "world" ? 0 : meta.bodyNames.indexOf(cEntry.bodyName);
          if (bIdx >= 0 && bIdx * 7 + 6 < frame.bodyPoses.length) {
            const o = bIdx * 7;
            const bodyPosMm = new THREE.Vector3(
              frame.bodyPoses[o] * 1000,
              frame.bodyPoses[o + 1] * 1000,
              frame.bodyPoses[o + 2] * 1000,
            );
            const bodyQuat = new THREE.Quaternion(
              frame.bodyPoses[o + 4],
              frame.bodyPoses[o + 5],
              frame.bodyPoses[o + 6],
              frame.bodyPoses[o + 3],
            );
            const localPos = new THREE.Vector3(cEntry.posMm[0], cEntry.posMm[1], cEntry.posMm[2]);
            const camLocalQuat = new THREE.Quaternion(cEntry.quat[1], cEntry.quat[2], cEntry.quat[3], cEntry.quat[0]);
            const worldEye = localPos.clone().applyQuaternion(bodyQuat).add(bodyPosMm);
            const worldQuat = bodyQuat.clone().multiply(camLocalQuat);
            // MuJoCo camera looks along local -Z
            const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(worldQuat).normalize();
            const target = worldEye.clone().addScaledVector(forward, 1000);
            viewportRef.current?.setCamera([worldEye.x, worldEye.y, worldEye.z, target.x, target.y, target.z], false);
          }
        }
      }
      overlayLayerRef.current?.updateContacts(frame.contacts, showContactsRef.current);
      overlayLayerRef.current?.updateCom(frame.com, showComRef.current);
      if (meta && compiledRef.current?.cableMap?.length) {
        overlayLayerRef.current?.updateCables(compiledRef.current.cableMap, frame.bodyPoses, meta.bodyNames);
      }

      // Broadcast to spectators when Controlling and at least one spectator is listening (<= 45 Hz).
      if (mode === "server" && col.role === "controller" && col.spectatorCount > 0 && session.sendSim) {
        const now = performance.now();
        if (now - lastBroadcastMsRef.current >= 22) {
          lastBroadcastMsRef.current = now;
          simSeqRef.current += 1;
          const cam = viewportRef.current?.getCamera?.();
          const payload: SimWsStatePayload = {
            time: frame.simTime,
            playing: frame.playing,
            body_poses: Array.from(frame.bodyPoses),
            qpos: Array.from(frame.qpos),
            ctrl: Array.from(frame.ctrl),
            com: frame.com,
            contacts: frame.contacts.map((c) => ({
              pos: c.pos,
              normal: c.normal,
              force: c.force,
              geom_a: c.geomA,
              geom_b: c.geomB,
            })),
            ...(cam ? { camera: cam } : {}),
          };
          session.sendSim({ t: "sim_state", tab: tabId, seq: simSeqRef.current, payload });
        }
      }

      // Throttle React HUD + telemetry state updates to ~12 Hz so 3D stays 60 FPS with zero React jitter.
      const now = performance.now();
      if (!frame.playing || frame.diverged || now - lastHudUpdateRef.current >= 80) {
        lastHudUpdateRef.current = now;
        if (frame.playing || frame.simTime > 0) recordLiveTelemetry(frame, meta);
        setHud({
          simTime: frame.simTime,
          rtf: frame.rtf,
          playing: frame.playing,
          contactCount: frame.contacts.length,
          historyLen: frame.historyLen,
          historyIdx: frame.historyIdx,
          diverged: frame.diverged,
          diagnostic: frame.diagnostic,
          qpos: Array.from(frame.qpos),
          qfrc: Array.from(frame.qfrc),
          ctrl: Array.from(frame.ctrl),
          ...(frame.sensors ? { sensors: frame.sensors } : {}),
        });
      }
    },
    [applyPosesToViewport, mode, recordLiveTelemetry, session, tabId],
  );

  const handleWorkerFrameRef = useRef(handleWorkerFrame);
  handleWorkerFrameRef.current = handleWorkerFrame;

  // Spawn worker on mount, terminate on unmount (100% OS RAM reclamation!).
  // Coalesce high-frequency worker frames to display rAF so heavy high-poly assemblies never
  // build up a main-thread postMessage backlog on slower GPUs.
  useEffect(() => {
    const client = new SimWorkerClient();
    workerRef.current = client;
    let pendingFrame: SimLiveFrame | null = null;
    let rafId = 0;
    const flushFrame = () => {
      rafId = 0;
      const f = pendingFrame;
      pendingFrame = null;
      if (f) handleWorkerFrameRef.current(f);
    };
    const offFrame = client.onFrame((f) => {
      // Immediately flush terminal frames (paused/diverged) or coalesce playing frames on rAF.
      if (!f.playing || f.diverged) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        pendingFrame = null;
        handleWorkerFrameRef.current(f);
        return;
      }
      pendingFrame = f;
      if (!rafId) rafId = requestAnimationFrame(flushFrame);
    });
    const offErr = client.onError((err) => {
      setWorkerError(err);
      setWorkerState("error");
    });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      offFrame();
      offErr();
      client.dispose();
      workerRef.current = null;
    };
  }, []);

  // Compile key for reloading MuJoCo XML when scene/props/config/geometry/CAD hash change.
  const modelKey = useMemo(() => {
    if (!compiled) return "";
    const wFiles = compiled.workerMeshFiles ?? compiled.meshFiles;
    const meshSig = Object.entries(wFiles)
      .map(([fname, d]) => {
        let h = d.byteLength;
        const step = Math.max(1, Math.floor(d.byteLength / 64));
        for (let i = 0; i < d.byteLength; i += step) h = Math.imul(h ^ d[i], 0x01000193) >>> 0;
        return `${fname}:${d.byteLength}:${h.toString(36)}`;
      })
      .join(",");
    return `${cadHash}:${compiled.runnableXml.length}:${meshSig}:${compiled.runnableXml}`;
  }, [compiled, cadHash]);

  useEffect(() => {
    const client = workerRef.current;
    if (!client || !compiled || !modelKey) {
      setWorkerState("idle");
      return;
    }
    let cancelled = false;
    setWorkerState("loading");
    setWorkerError(null);
    liveTelRef.current = { t: [], joints: {}, total_contact_force_n: [], com_z_mm: [] };
    setLiveTelVersion((v) => v + 1);

    client
      .load(compiled, programs)
      .then(({ meta, frame }) => {
        if (cancelled) return;
        lastAppliedPosesRef.current = null;
        modelMetaRef.current = meta;
        setModelMeta(meta);
        setWorkerState("ready");
        setManualOverrides(false);
        handleWorkerFrameRef.current(frame);
      })
      .catch((e) => {
        if (cancelled) return;
        setWorkerError(friendlyError(e));
        setWorkerState("error");
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelKey]);

  // Keep programs synced to running worker without reloading the model when only waveforms change.
  useEffect(() => {
    workerRef.current?.setPrograms(programs);
  }, [programs]);

  // Re-apply overlay visibility immediately when toggled while paused.
  useEffect(() => {
    const f = lastFrameRef.current;
    if (!f) return;
    overlayLayerRef.current?.updateContacts(f.contacts, showContacts);
    overlayLayerRef.current?.updateCom(f.com, showCom);
  }, [showContacts, showCom]);

  // ------------------------------------------------------------------ 8. Multi-Viewer WS Channel Subscription
  const status = session.status();
  useEffect(() => {
    if (mode !== "server" || !session.sendSim || !session.onSimMessage) return;
    if (status === "live") {
      session.sendSim({ t: "sim_join", tab: tabId });
    }
    const off = session.onSimMessage((msg: SimWsIncoming) => {
      if (msg.tab && msg.tab !== tabId) return;
      if (msg.t === "sim_roles") {
        const myClient = session.clientId?.() ?? -1;
        const queue = msg.queue ?? [];
        const spectators = msg.spectators ?? [];
        const qIdx = queue.findIndex((p) => p.client === myClient);
        let role: SimCollabState["role"];
        if (msg.role) role = msg.role;
        else if (msg.controller && msg.controller.client === myClient) role = "controller";
        else if (qIdx >= 0) role = "queued";
        else role = "spectator";
        const bridgeConnected = Boolean(msg.bridge_connected ?? msg.controller?.is_bridge);
        setCollab({
          role,
          queuePosition: qIdx >= 0 ? qIdx + 1 : 0,
          controller: msg.controller ?? null,
          queue,
          spectators,
          spectatorCount: msg.spectator_count ?? spectators.length,
          maxSpectators: msg.max_spectators ?? 8,
          bridgeConnected,
          fullReason: null,
        });
        // If we stopped being controller, pause local worker so we don't fight incoming stream.
        if (role !== "controller" || bridgeConnected) {
          workerRef.current?.pause();
        }
      } else if (msg.t === "sim_full") {
        setCollab((prev) => ({
          ...prev,
          fullReason: msg.reason ?? msg.error ?? "This simulation room has reached its spectator limit.",
          ...(msg.max_spectators != null ? { maxSpectators: msg.max_spectators } : {}),
        }));
      } else if (msg.t === "sim_state") {
        // Acknowledge for latest-wins backpressure.
        session.sendSim?.({ t: "sim_state_ack", tab: tabId, seq: msg.seq });

        const p = msg.payload;
        const meta = modelMetaRef.current;
        const names = meta?.bodyNames ?? compiledRef.current?.bodyMap.map((b) => b.bodyName) ?? [];
        if (p.body_poses?.length) {
          // Python/server body_poses includes body 0 (world) at index 0.
          const posesArr = new Float32Array(p.body_poses);
          lastBodyPosesRef.current = posesArr;
          const namesWithWorld = names[0] === "world" ? names : ["world", ...names];
          applyPosesToViewport(posesArr, namesWithWorld);
        }
        const liveContacts: SimLiveContact[] = (p.contacts ?? []).map((c) => ({
          pos: c.pos,
          normal: c.normal,
          force: c.force,
          geomA: c.geom_a ?? c.geomA ?? "",
          geomB: c.geom_b ?? c.geomB ?? "",
        }));
        overlayLayerRef.current?.updateContacts(liveContacts, showContactsRef.current);
        if (p.com) overlayLayerRef.current?.updateCom(p.com, showComRef.current);
        if (p.extra_geoms !== undefined) overlayLayerRef.current?.updateExtraGeoms(p.extra_geoms);
        if (p.camera && cameraModeRef.current === "follow") {
          viewportRef.current?.setCamera(p.camera as CameraState, false);
        }

        const now = performance.now();
        if (now - lastHudUpdateRef.current >= 80) {
          lastHudUpdateRef.current = now;
          setHud((prev) => ({
            ...prev,
            simTime: p.time ?? prev.simTime,
            playing: Boolean(p.playing),
            contactCount: liveContacts.length,
            qpos: p.qpos ?? prev.qpos,
            ctrl: p.ctrl ?? prev.ctrl,
          }));
        }
      } else if (msg.t === "sim_control") {
        // If we are Controller and a viewer/bridge sends a control action, apply it cleanly.
        if (collabRef.current.role !== "controller") return;
        const act = typeof msg.action === "string" ? ({ kind: msg.action } as SimWsControlAction) : msg.action;
        if (!act) return;
        if (act.kind === "play") workerRef.current?.play();
        else if (act.kind === "pause") workerRef.current?.pause();
        else if (act.kind === "reset") workerRef.current?.reset();
        else if (act.kind === "step") workerRef.current?.step(act.steps ?? 1);
        else if (act.kind === "set_ctrl" && typeof act.index === "number" && typeof act.value === "number") {
          workerRef.current?.setCtrl(act.index, act.value);
        }
      }
    });
    return () => {
      off();
      session.sendSim?.({ t: "sim_leave", tab: tabId });
    };
  }, [mode, session, status, tabId, applyPosesToViewport]);

  // ------------------------------------------------------------------ 9. Playback & Bridge-Forwarded Actions
  const sendBridgeControl = useCallback(
    (action: SimWsControlAction) => {
      session.sendSim?.({ t: "sim_control", tab: tabId, action });
    },
    [session, tabId],
  );

  const canControlLocally = mode === "local" || (collab.role === "controller" && !collab.bridgeConnected);
  const canForwardToBridge = mode === "server" && collab.bridgeConnected;
  const canDriveSim = canControlLocally || canForwardToBridge;

  const doPlay = useCallback(() => {
    if (canForwardToBridge) return sendBridgeControl({ kind: "play" });
    if (canControlLocally) workerRef.current?.play();
  }, [canControlLocally, canForwardToBridge, sendBridgeControl]);

  const doPause = useCallback(() => {
    if (canForwardToBridge) return sendBridgeControl({ kind: "pause" });
    if (canControlLocally) workerRef.current?.pause();
  }, [canControlLocally, canForwardToBridge, sendBridgeControl]);

  const doTogglePlay = useCallback(() => {
    if (hud.playing) doPause();
    else doPlay();
  }, [hud.playing, doPause, doPlay]);

  const doStep = useCallback(() => {
    if (canForwardToBridge) return sendBridgeControl({ kind: "step", steps: 1 });
    if (canControlLocally) workerRef.current?.step(1);
  }, [canControlLocally, canForwardToBridge, sendBridgeControl]);

  const doReset = useCallback(() => {
    setManualOverrides(false);
    if (canForwardToBridge) return sendBridgeControl({ kind: "reset" });
    if (canControlLocally) {
      liveTelRef.current = { t: [], joints: {}, total_contact_force_n: [], com_z_mm: [] };
      setLiveTelVersion((v) => v + 1);
      workerRef.current?.reset();
    }
  }, [canControlLocally, canForwardToBridge, sendBridgeControl]);

  const doSetSpeed = useCallback((rate: number) => {
    setSpeed(rate);
    workerRef.current?.setSpeed(rate);
  }, []);

  const doSetCtrl = useCallback(
    (index: number, value: number) => {
      setManualOverrides(true);
      if (canForwardToBridge) {
        sendBridgeControl({ kind: "set_ctrl", index, value });
        return;
      }
      if (canControlLocally) workerRef.current?.setCtrl(index, value);
    },
    [canControlLocally, canForwardToBridge, sendBridgeControl],
  );

  const doClearManualCtrl = useCallback(() => {
    setManualOverrides(false);
    workerRef.current?.clearManualCtrl();
  }, []);

  const doRunBatch = useCallback(async () => {
    const client = workerRef.current;
    if (!client || !compiled || workerState !== "ready") return;
    setBatchRunning(true);
    try {
      const out = await client.runBatch({ duration: effectiveConfig.duration, programs });
      const freshDoc = session.doc();
      const freshHash = computeSimCadHash(freshDoc, tabId);
      const freshAsmTab = activeAsmTabId ? freshDoc.tabs[activeAsmTabId] : undefined;
      const freshAsmData = freshAsmTab?.kind.type === "assembly"
        ? assemblyData(((freshAsmTab.kind as { collections?: Record<string, Record<string, unknown>> }).collections) ?? {})
        : asmData;
      const linkFeedback = buildLinkFeedback(compiled, out, freshDoc, freshAsmData);
      const runSummary: SimRunSummary = {
        id: makeLocalId("run"),
        timestamp: Date.now(),
        ...out,
        cad_hash: freshHash,
        link_feedback: linkFeedback,
      };
      if (!readOnly) {
        setEntry(SIM_COLLECTIONS.runs, runSummary.id, runSummary, `Ran ${effectiveConfig.duration} s simulation`);
      }
      setInspectedRunId(runSummary.id);
      toast({
        tone: runSummary.diverged ? "danger" : runSummary.stability.tipped_over ? "warning" : "success",
        title: runSummary.diverged
          ? "Simulation diverged"
          : runSummary.stability.tipped_over
            ? "Robot tipped over"
            : `Simulated ${runSummary.duration.toFixed(2)} s`,
        description: runSummary.diagnostic ?? `${runSummary.steps} steps · ${runSummary.contacts.length} contact pairs`,
      });
    } catch (e) {
      toast({ tone: "danger", title: "Simulation run failed", description: friendlyError(e) });
    } finally {
      setBatchRunning(false);
    }
  }, [compiled, workerState, effectiveConfig.duration, programs, readOnly, setEntry, session, tabId, activeAsmTabId, asmData]);

  // ------------------------------------------------------------------ 10. Keep Pose (commit settled joints to linked Assembly)
  const doKeepPose = useCallback(
    (sourceRun?: SimRunSummary | null) => {
      if (readOnly || !asmTab) return;
      const meta = modelMetaRef.current;
      const targets: Record<string, number> = {};

      if (sourceRun?.final_joints) {
        const mates = Object.values(asmData.mates ?? {});
        for (const [key, val] of Object.entries(sourceRun.final_joints)) {
          if (typeof val !== "number" || !Number.isFinite(val)) continue;
          const m = mates.find(
            (x) => !x.suppressed && (x.id === key || x.name.toLowerCase() === key.toLowerCase()),
          );
          if (m) targets[m.id] = val;
        }
      } else if (meta && hud.qpos.length > 0) {
        for (const j of meta.joints) {
          if (!j.mateId) continue;
          const raw = hud.qpos[j.qposAdr];
          if (!Number.isFinite(raw)) continue;
          let vCad = j.kind === "slide" ? raw * 1000 : (raw * 180) / Math.PI;
          const mate = asmData.mates?.[j.mateId];
          const dof = mate?.kind === "slider" ? "tz" : "rz";
          const lim = mate?.limits?.find((l) => l.dof === dof);
          if (lim?.min != null && vCad < lim.min) vCad = lim.min;
          if (lim?.max != null && vCad > lim.max) vCad = lim.max;
          targets[j.mateId] = Math.round(vCad * 1000) / 1000;
        }
      }

      if (!Object.keys(targets).length) {
        toast({ title: "No driven joints to apply", description: "This assembly has no movable joint mates to update." });
        return;
      }

      try {
        const drives: AssemblyDrive[] = Object.entries(targets).map(([mate, value]) => ({ mate, value }));
        const solved = local.assemblyDrive<SolveResult>(asmData, drives);
        const ops: Op[] = [];
        for (const inst of Object.values(asmData.instances) as Instance[]) {
          const nextT = solved.transforms?.[inst.id];
          if (!nextT) continue;
          const changed = nextT.some((v, idx) => Math.abs(v - (inst.transform[idx] ?? 0)) > 1e-6);
          if (changed) {
            ops.push({
              op: "set_entry",
              tab: asmTab.id,
              collection: "instances",
              id: inst.id,
              value: { ...inst, transform: nextT },
            });
          }
        }
        if (!ops.length) {
          toast({ title: "Pose already matches assembly" });
          return;
        }
        const ok = applyOp(ops.length === 1 ? ops[0] : { op: "batch", ops }, `Kept simulated pose in ${asmTab.name}`);
        if (ok) {
          toast({
            tone: "success",
            title: `Kept pose in ${asmTab.name}`,
            description: `Updated ${Object.keys(targets).length} joint${Object.keys(targets).length === 1 ? "" : "s"} as one undoable step.`,
          });
        }
      } catch (e) {
        toast({ tone: "danger", title: "Could not apply pose", description: friendlyError(e) });
      }
    },
    [readOnly, asmTab, asmData, hud.qpos, applyOp],
  );

  // ------------------------------------------------------------------ 11. Export .mjz & MuJoCo Live Handoff
  const compileForExport = useCallback((): SimCompileOutput | null => {
    if (!liveInstances.length && !simProps.length) return null;
    try {
      return compileAssemblyToMjcf(asmData, partMeshesMap, effectiveConfig, simProps, programs, {
        robotName: asmTab?.name ?? tab?.name ?? "simulation",
        solve: asmSolve,
        drives: asmDrives,
        includeExportMeshes: true,
      });
    } catch {
      return compiled;
    }
  }, [asmData, partMeshesMap, effectiveConfig, simProps, programs, asmTab?.name, tab?.name, asmSolve, asmDrives, liveInstances.length, compiled]);

  const doExportMjz = useCallback(() => {
    const bundle = compileForExport();
    if (!bundle) return;
    downloadMjz(bundle, tab?.name ?? "simulation");
    toast({ title: "Downloaded .mjz archive", description: "Contains scene.xml, robot.xml, and meshes/*.stl." });
  }, [compileForExport, tab?.name]);

  const doOpenMuJoCoLive = useCallback(async () => {
    const bundle = compileForExport();
    if (!bundle) return;
    setLiveLoading(true);
    try {
      const res = await openInMuJoCoLive(bundle, tab?.name ?? "simulation");
      if (res.mode === "live") {
        toast({ tone: "success", title: "Opened in MuJoCo Live", description: "Ephemeral scene bundle uploaded." });
      } else {
        toast({
          title: "Downloaded .mjz bundle",
          description: "MuJoCo Live bundle upload is unavailable offline; drop the .mjz archive onto live.mujoco.org.",
        });
      }
    } finally {
      setLiveLoading(false);
    }
  }, [compileForExport, tab?.name]);

  const doExportUsd = useCallback(
    (format: "usda" | "usdz") => {
      if (!liveInstances.length && !simProps.length) return;
      try {
        const usd = compileAssemblyToUsd(asmData, partMeshesMap, effectiveConfig, simProps, programs, {
          robotName: asmTab?.name ?? tab?.name ?? "robot",
          solve: asmSolve,
          drives: asmDrives,
        });
        const blob =
          format === "usdz"
            ? new Blob([new Uint8Array(usd.usdz)], { type: "model/vnd.usdz+zip" })
            : new Blob([usd.usda], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${usd.stem}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast({
          tone: "success",
          title: `Exported ${usd.stem}.${format}`,
          description: `OpenUSD stage with ${usd.stats.links} links, ${usd.stats.joints} joints & UsdPhysics ready for NVIDIA Isaac Sim.`,
        });
      } catch (e) {
        toast({ tone: "danger", title: "OpenUSD export failed", description: friendlyError(e) });
      }
    },
    [asmData, partMeshesMap, effectiveConfig, simProps, programs, asmTab?.name, tab?.name, asmSolve, asmDrives, liveInstances.length],
  );

  const doExportRl = useCallback(() => {
    const bundle = compileForExport();
    if (!bundle) return;
    downloadRlBundle(bundle, asmTab?.name ?? tab?.name ?? "robot");
    toast({
      tone: "success",
      title: "Downloaded RL Experiment Bundle (.zip)",
      description: "Contains Gymnasium env.py (with domain randomization), train_ppo.py (SB3), train_mjx.py (JAX GPU), and MJCF.",
    });
  }, [compileForExport, asmTab?.name, tab?.name]);

  useExportCommands([
    {
      id: "export.mjz",
      label: "MuJoCo scene archive (.mjz)",
      icon: Archive,
      keywords: ["mujoco", "mjcf", "sim", "zip", "physics"],
      disabledReason: compiled ? null : "Link an assembly or add a prop before exporting",
      run: doExportMjz,
    },
    {
      id: "export.rlBundle",
      label: "RL Training Bundle (.zip — Gymnasium / PPO / MJX)",
      icon: Archive,
      keywords: ["rl", "reinforcement", "gymnasium", "ppo", "mjx", "jax", "train", "policy"],
      disabledReason: compiled ? null : "Link an assembly or add a prop before exporting",
      run: doExportRl,
    },
    {
      id: "export.usda",
      label: "OpenUSD for NVIDIA Isaac Sim (.usda)",
      icon: Archive,
      keywords: ["usd", "openusd", "usda", "isaac", "nvidia", "omniverse", "robot"],
      disabledReason: compiled ? null : "Link an assembly or add a prop before exporting",
      run: () => doExportUsd("usda"),
    },
    {
      id: "export.usdz",
      label: "OpenUSD Package for Isaac / AR (.usdz)",
      icon: Archive,
      keywords: ["usdz", "usd", "openusd", "isaac", "nvidia", "omniverse", "ar"],
      disabledReason: compiled ? null : "Link an assembly or add a prop before exporting",
      run: () => doExportUsd("usdz"),
    },
    {
      id: "export.mujocoLive",
      label: "Open in MuJoCo Live",
      icon: ExternalLink,
      keywords: ["mujoco", "live", "browser", "physics"],
      disabledReason: compiled ? null : "Link an assembly or add a prop before opening MuJoCo Live",
      run: () => void doOpenMuJoCoLive(),
    },
  ]);

  // ------------------------------------------------------------------ 12. Interactive 3D Spring-Damper Perturbation (Ctrl+Drag)
  const perturbModeRef = useRef(perturbMode);
  perturbModeRef.current = perturbMode;
  const canDriveRef = useRef({ local: canControlLocally, bridge: canForwardToBridge });
  canDriveRef.current = { local: canControlLocally, bridge: canForwardToBridge };

  useEffect(() => {
    if (!overlay) return;
    const dom = overlay.dom;
    let activeDrag: {
      pointerId: number;
      bodyIndex: number;
      plane: THREE.Plane;
    } | null = null;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const hitPt = new THREE.Vector3();
    const camDir = new THREE.Vector3();

    const bodyPosMm = (bIdx: number): [number, number, number] => {
      const poses = lastBodyPosesRef.current;
      if (poses && bIdx * 7 + 2 < poses.length) {
        return [poses[bIdx * 7] * 1000, poses[bIdx * 7 + 1] * 1000, poses[bIdx * 7 + 2] * 1000];
      }
      return [0, 0, 0];
    };

    const projectPointer = (e: PointerEvent, plane: THREE.Plane): THREE.Vector3 | null => {
      const rect = dom.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      raycaster.setFromCamera(ndc, overlay.camera());
      return raycaster.ray.intersectPlane(plane, hitPt) ? hitPt : null;
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!e.ctrlKey && !perturbModeRef.current) return;
      if (!canDriveRef.current.local && !canDriveRef.current.bridge) return;
      if (overlay.overViewControls?.(e)) return;
      const hit = overlay.bodyUnder?.(e);
      if (!hit) return;
      const meta = modelMetaRef.current;
      const bName = bodyLookupRef.current.bodyNameOfViewportId.get(hit.body);
      if (!meta || !bName) return;
      const bIdx = meta.bodyNames.indexOf(bName);
      if (bIdx < 1) return;

      e.stopPropagation();
      e.preventDefault();
      try {
        dom.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic events
      }
      overlay.camera().getWorldDirection(camDir);
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        camDir.clone().negate(),
        new THREE.Vector3(hit.point[0], hit.point[1], hit.point[2]),
      );
      activeDrag = { pointerId: e.pointerId, bodyIndex: bIdx, plane };

      if (canDriveRef.current.local) {
        workerRef.current?.play();
        workerRef.current?.setPerturb({
          bodyIndex: bIdx,
          targetWorldM: [hit.point[0] / 1000, hit.point[1] / 1000, hit.point[2] / 1000],
        });
      }
      overlayLayerRef.current?.updatePerturb(bodyPosMm(bIdx), hit.point);
    };

    const onMove = (e: PointerEvent) => {
      if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
      e.stopPropagation();
      const target = projectPointer(e, activeDrag.plane);
      if (!target) return;
      const from = bodyPosMm(activeDrag.bodyIndex);
      overlayLayerRef.current?.updatePerturb(from, [target.x, target.y, target.z]);
      if (canDriveRef.current.local) {
        workerRef.current?.setPerturb({
          bodyIndex: activeDrag.bodyIndex,
          targetWorldM: [target.x / 1000, target.y / 1000, target.z / 1000],
        });
      } else if (canDriveRef.current.bridge) {
        const fx = ((target.x - from[0]) / 1000) * 60;
        const fy = ((target.y - from[1]) / 1000) * 60;
        const fz = ((target.z - from[2]) / 1000) * 60;
        sendBridgeControl({
          kind: "perturb",
          body_index: activeDrag.bodyIndex,
          force: [fx, fy, fz],
          duration: 0.15,
        });
      }
    };

    const onUp = (e: PointerEvent) => {
      if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
      e.stopPropagation();
      try {
        dom.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      const bIdx = activeDrag.bodyIndex;
      activeDrag = null;
      overlayLayerRef.current?.updatePerturb(null, null);
      if (canDriveRef.current.local) {
        workerRef.current?.setPerturb(null);
      } else if (canDriveRef.current.bridge) {
        sendBridgeControl({ kind: "perturb", body_index: bIdx, clear: true });
      }
    };

    dom.addEventListener("pointerdown", onDown, true);
    dom.addEventListener("pointermove", onMove, true);
    dom.addEventListener("pointerup", onUp, true);
    dom.addEventListener("pointercancel", onUp, true);
    return () => {
      dom.removeEventListener("pointerdown", onDown, true);
      dom.removeEventListener("pointermove", onMove, true);
      dom.removeEventListener("pointerup", onUp, true);
      dom.removeEventListener("pointercancel", onUp, true);
    };
  }, [overlay, sendBridgeControl]);

  // ------------------------------------------------------------------ 13. Universal Keyboard + Gamepad Teleop (Mobile Drive & Custom Keybindings)
  const pressedKeysRef = useRef(new Set<string>());
  const toggleStatesRef = useRef(new Map<string, boolean>());
  const simConfigRef = useRef(config);
  simConfigRef.current = config;

  useEffect(() => {
    const matchJoint = (ref: string, j: SimWorkerJointInfo): boolean => {
      const k = ref.trim().toLowerCase();
      if (!k) return false;
      return (
        j.name.toLowerCase() === k ||
        (j.mateName?.toLowerCase() === k) ||
        (j.mateId?.toLowerCase() === k) ||
        mjcfName(k, "joint").toLowerCase() === j.name.toLowerCase()
      );
    };

    const applyDriveAndBindings = (gpFwd = 0, gpTurn = 0) => {
      const meta = modelMetaRef.current;
      if (!meta) return;
      const cfg = simConfigRef.current;
      const keys = pressedKeysRef.current;
      const boost = keys.has("ShiftLeft") || keys.has("ShiftRight") ? 1.8 : keys.has("AltLeft") || keys.has("AltRight") ? 0.35 : 1.0;

      // 1. Mobile drive: explicit `drive_config`, linked Drive (`hasMobileDrive`), or auto-detected wheel velocity joints.
      const dc = cfg.drive_config ?? null;
      const hasDrive = !!dc || !!compiledRef.current?.hasMobileDrive;
      if (hasDrive) {
        let fwd = (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
        let turn = (keys.has("KeyA") || keys.has("ArrowLeft") || keys.has("KeyQ") ? 1 : 0) - (keys.has("KeyD") || keys.has("ArrowRight") || keys.has("KeyE") ? 1 : 0);
        if (Math.abs(gpFwd) > 0.12) fwd = gpFwd;
        if (Math.abs(gpTurn) > 0.12) turn = gpTurn;
        if (dc?.invert_forward) fwd = -fwd;
        if (dc?.invert_turn) turn = -turn;

        const maxSpd = (dc?.max_speed ?? 8) * boost;
        const turnRate = dc?.turn_rate ?? 0.75;

        if (dc) {
          const leftJ = meta.joints.filter((j) => j.actuatorIndex >= 0 && dc.left_wheels.some((r) => matchJoint(r, j)));
          const rightJ = meta.joints.filter((j) => j.actuatorIndex >= 0 && dc.right_wheels.some((r) => matchJoint(r, j)));
          const steerJ = meta.joints.filter((j) => j.actuatorIndex >= 0 && (dc.steer_joints ?? []).some((r) => matchJoint(r, j)));
          if (dc.kind === "ackermann" && steerJ.length > 0) {
            const steerAngle = turn * Math.min(0.8, turnRate);
            for (const s of steerJ) doSetCtrl(s.actuatorIndex, steerAngle);
            for (const w of [...leftJ, ...rightJ]) doSetCtrl(w.actuatorIndex, fwd * maxSpd);
          } else {
            const leftCmd = (fwd - turn * turnRate) * maxSpd;
            const rightCmd = (fwd + turn * turnRate) * maxSpd;
            for (const w of leftJ) doSetCtrl(w.actuatorIndex, leftCmd);
            for (const w of rightJ) doSetCtrl(w.actuatorIndex, rightCmd);
          }
        } else {
          const wheelJoints = meta.joints.filter((j) => j.actuatorIndex >= 0 && j.actuatorMode === "velocity");
          if (wheelJoints.length) {
            if (fwd === 0 && turn === 0) {
              for (const w of wheelJoints) doSetCtrl(w.actuatorIndex, 0);
            } else {
              wheelJoints.forEach((w, idx) => {
                const isLeft = /left|_l\b|\bl_|_fl|_rl|\bfl\b|\brl\b/i.test(w.mateName ?? w.name) ||
                  (!/right|_r\b|\br_|_fr|_rr|\bfr\b|\brr\b/i.test(w.mateName ?? w.name) && idx % 2 === 0);
                const target = (fwd + (isLeft ? -turn : turn) * turnRate) * maxSpd;
                doSetCtrl(w.actuatorIndex, target);
              });
            }
          }
        }
      }

      // 2. Custom per-joint keybindings (velocity hold & position jog).
      for (const kb of cfg.keybindings ?? []) {
        const j = meta.joints.find((x) => x.actuatorIndex >= 0 && matchJoint(kb.joint, x));
        if (!j) continue;
        const posDown = keys.has(kb.positive_key);
        const negDown = kb.negative_key ? keys.has(kb.negative_key) : false;
        const dir = (posDown ? 1 : 0) - (negDown ? 1 : 0);
        if (kb.action === "velocity") {
          doSetCtrl(j.actuatorIndex, dir * kb.value * boost);
        } else if (kb.action === "position_step" && dir !== 0) {
          const cur = hud.ctrl[j.actuatorIndex] ?? hud.qpos[j.qposAdr] ?? 0;
          let next = cur + dir * kb.value * boost;
          if (j.ctrlRange) next = Math.max(j.ctrlRange[0], Math.min(j.ctrlRange[1], next));
          doSetCtrl(j.actuatorIndex, next);
        }
      }
    };

    const driveKeySet = new Set([
      "KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE",
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "ShiftLeft", "ShiftRight", "AltLeft", "AltRight",
    ]);

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target as Element | null)) return;
      if (e.metaKey || e.ctrlKey) return;
      if (e.code === "KeyP") {
        e.preventDefault();
        doTogglePlay();
        return;
      }
      if (e.key === ".") {
        e.preventDefault();
        doStep();
        return;
      }
      if (e.code === "KeyR") {
        e.preventDefault();
        doReset();
        return;
      }
      const cfg = simConfigRef.current;
      const bindings = cfg.keybindings ?? [];
      const hasDrive = !!cfg.drive_config || !!compiledRef.current?.hasMobileDrive;

      // Toggle bindings trigger on initial press.
      if (!e.repeat) {
        for (const kb of bindings) {
          if (kb.action === "toggle" && kb.positive_key === e.code) {
            const j = modelMetaRef.current?.joints.find((x) => x.actuatorIndex >= 0 && matchJoint(kb.joint, x));
            if (j) {
              e.preventDefault();
              const on = !toggleStatesRef.current.get(kb.id);
              toggleStatesRef.current.set(kb.id, on);
              if (!hud.playing) doPlay();
              doSetCtrl(j.actuatorIndex, on ? kb.value : (kb.low_value ?? 0));
            }
          }
        }
      }

      const isBound = bindings.some((kb) => kb.action !== "toggle" && (kb.positive_key === e.code || kb.negative_key === e.code));
      if ((hasDrive && driveKeySet.has(e.code)) || isBound) {
        if (e.code.startsWith("Arrow") || isBound) e.preventDefault();
        if (!pressedKeysRef.current.has(e.code)) {
          pressedKeysRef.current.add(e.code);
          if (!hud.playing) doPlay();
          applyDriveAndBindings();
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (pressedKeysRef.current.delete(e.code)) {
        applyDriveAndBindings();
      }
    };

    // Poll position-jog bindings & HTML5 Gamepad at 30 Hz when active.
    let gpActive = false;
    const poll = window.setInterval(() => {
      const cfg = simConfigRef.current;
      const keys = pressedKeysRef.current;
      const hasJogHeld = (cfg.keybindings ?? []).some(
        (kb) => kb.action === "position_step" && (keys.has(kb.positive_key) || (kb.negative_key ? keys.has(kb.negative_key) : false)),
      );
      let gpFwd = 0, gpTurn = 0, anyGp = false;
      const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
      for (const pad of pads) {
        if (!pad) continue;
        const ly = -(pad.axes[1] ?? 0);
        const lx = -(pad.axes[0] ?? 0);
        if (Math.abs(ly) > 0.14 || Math.abs(lx) > 0.14) {
          gpFwd = ly;
          gpTurn = lx;
          anyGp = true;
          break;
        }
      }
      if (hasJogHeld || anyGp || gpActive) {
        if (anyGp && !hud.playing) doPlay();
        applyDriveAndBindings(gpFwd, gpTurn);
        gpActive = anyGp;
      }
    }, 33);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [doPlay, doReset, doStep, doTogglePlay, doSetCtrl, hud.playing]);

  // ------------------------------------------------------------------ 14. Commands & AI Assistant Dock
  const commands: Command[] = [
    {
      id: "sim.playPause",
      label: hud.playing ? "Pause simulation" : "Play simulation",
      group: "view",
      icon: hud.playing ? Pause : Play,
      shortcut: "KeyP",
      enabled: () => workerState === "ready" && canDriveSim,
      disabledReason: () => (!canDriveSim ? "Spectating another controller" : "Load a simulation scene first"),
      run: doTogglePlay,
    },
    {
      id: "sim.step",
      label: "Step physics",
      group: "view",
      icon: StepForward,
      shortcut: "Period",
      enabled: () => workerState === "ready" && canDriveSim,
      disabledReason: () => (!canDriveSim ? "Spectating another controller" : "Load a simulation scene first"),
      run: doStep,
    },
    {
      id: "sim.reset",
      label: "Reset simulation",
      group: "view",
      icon: RotateCcw,
      shortcut: "KeyR",
      enabled: () => workerState === "ready" && canDriveSim,
      disabledReason: () => (!canDriveSim ? "Spectating another controller" : "Load a simulation scene first"),
      run: doReset,
    },
    {
      id: "sim.runBatch",
      label: "Run batch simulation",
      group: "feature",
      icon: FastForward,
      enabled: () => workerState === "ready" && !batchRunning && canControlLocally,
      disabledReason: () => (batchRunning ? "Batch simulation is running" : "Ready simulation required"),
      run: () => void doRunBatch(),
    },
    {
      id: "sim.keepPose",
      label: "Keep pose in assembly",
      group: "feature",
      icon: Save,
      enabled: () => !readOnly && !!asmTab && (modelMeta?.joints.length ?? 0) > 0,
      disabledReason: () => editReason ?? (!asmTab ? "No linked assembly" : "No movable joints in assembly"),
      run: () => doKeepPose(inspectedRun),
    },
  ];
  useCommands("tab", commands, [hud.playing, workerState, canDriveSim, batchRunning, canControlLocally, readOnly, asmTab?.id, modelMeta?.joints.length, inspectedRun?.id]);

  const simAgentHost: SimSurfaceHost = useMemo(
    () => ({
      tabId,
      tabName: () => session.doc().tabs[tabId]?.name ?? "Simulation",
      doc: () => session.doc(),
      apply: (op, label) => applyOp(op, label),
      readOnlyReason: () => editReason,
      regenTab: (t, cfg, preview, signal) => regenFor(t, cfg, preview, signal),
      nextId: () => makeLocalId(""),
      undo: () => session.undo(),
      onPlaySim: () => doPlay(),
      onPauseSim: () => doPause(),
      onResetSim: () => doReset(),
      onOpenTab: onOpenTab ? (id) => onOpenTab(id) : undefined,
      mentions: (): Mention[] => [
        ...simProps.map((p): Mention => ({ ref: `prop:${p.id}`, label: p.name, kind: "part", group: "Scene props" })),
        ...programs.map((pr): Mention => ({ ref: `program:${pr.id}`, label: pr.name, kind: "feature", group: "Actuator programs" })),
      ],
      stats: () => ({ props: simProps.length, programs: programs.length, runs: runs.length }),
    }),
    [tabId, session, applyOp, editReason, regenFor, doPlay, doPause, doReset, onOpenTab, simProps, programs, runs.length],
  );
  const agentSurface = useMemo(() => simSurface(simAgentHost), [simAgentHost]);
  useAgentSurfacePanel(agentSurface, [simProps.length, programs.length, runs.length, readOnly], {
    description: "Open the Physics Assistant: place props, write joint programs, run MuJoCo simulations, and keep settled poses",
  });

  // ------------------------------------------------------------------ 15. Scene Prop, Program & Closed-Loop CAD Link State
  const [dockTab, setDockTab] = useState<"scene" | "actuators" | "collab">("scene");
  const [propDraft, setPropDraft] = useState<PropDraft | null>(null);
  const [progDraft, setProgDraft] = useState<ProgramDraft | null>(null);
  const [selectedBodyName, setSelectedBodyName] = useState<string | null>(null);
  const [cadLinksOpen, setCadLinksOpen] = useState(true);
  const [varDrafts, setVarDrafts] = useState<Record<string, string>>({});

  const selectedLink = useMemo(
    () => (selectedBodyName ? cadLinks.links.find((l) => l.bodyName === selectedBodyName) ?? null : null),
    [cadLinks.links, selectedBodyName],
  );
  const selectedViewportIds = useMemo(
    () => (selectedLink ? new Set(selectedLink.instanceIds) : EMPTY_SET),
    [selectedLink],
  );
  const selectedCompiledBody = useMemo(
    () => (selectedLink ? bodyLookup.byName.get(selectedLink.bodyName) ?? null : null),
    [selectedLink, bodyLookup.byName],
  );

  // Deduplicated Component tabs with editable variables for the inline closed-loop CAD parameter editor.
  const componentVarGroups = useMemo(() => {
    const seen = new Set<string>();
    const out: { tabId: string; tabName: string; variables: { name: string; expr: string }[] }[] = [];
    for (const l of cadLinks.links) {
      if (!l.partStudioTabId || seen.has(l.partStudioTabId) || !l.variables.length) continue;
      seen.add(l.partStudioTabId);
      out.push({ tabId: l.partStudioTabId, tabName: l.partStudioName || "Component", variables: l.variables });
    }
    return out;
  }, [cadLinks.links]);

  const materialOptions = useMemo(() => {
    const base = Object.keys(MATERIALS).map((m) => ({ value: m, label: m }));
    const cur = selectedLink?.material?.trim();
    if (cur && !(cur in MATERIALS)) {
      return [{ value: "__default__", label: "Default (PLA)" }, { value: cur, label: cur }, ...base];
    }
    return [{ value: "__default__", label: "Default (PLA)" }, ...base];
  }, [selectedLink?.material]);

  const commitCadVar = useCallback(
    (key: string, scope: { kind: "doc" } | { kind: "tab"; tabId: string; tabName: string }, name: string, currentExpr: string) => {
      const next = (varDrafts[key] ?? currentExpr).trim();
      setVarDrafts((prev) => {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      if (readOnly || !next || next === currentExpr) return;
      if (scope.kind === "doc") {
        applyOp({ op: "set_doc_variable", name, expr: next }, `Set ${name} = ${next}`);
      } else {
        applyOp({ op: "set_variable", tab: scope.tabId, name, expr: next }, `Set ${scope.tabName}.${name} = ${next}`);
      }
    },
    [varDrafts, readOnly, applyOp],
  );

  const changeLinkMaterial = useCallback(
    (link: SimCadLinkEntry, value: string) => {
      if (readOnly || !link.partStudioTabId || !link.partId) return;
      const mat = value === "__default__" ? "" : value;
      const op = buildPartMaterialOp(doc, link.partStudioTabId, link.partId, mat);
      if (op) applyOp(op, `Set ${link.partName} material to ${mat || "default"}`);
    },
    [readOnly, doc, applyOp],
  );

  const sendLinkLoadToFea = useCallback(
    (link: SimCadLinkEntry) => {
      if (readOnly || !link.partStudioTabId || !link.feedback) return;
      const inst = link.instanceIds
        .map((id) => asmData.instances[id])
        .find((x) => x && x.source.tab === link.partStudioTabId);
      const pKey = inst ? partSourceKey(inst.source as PartSource) : link.partStudioTabId;
      const body = parts[pKey]?.bodies.find((b) => b.id === link.partId) ?? null;
      const built = buildSimFeaLoadOp({
        simTabId: tabId,
        runId: cadLinks.latestRunId,
        link: link.feedback,
        body,
      });
      const ok = applyOp(built.op, `Sent ${built.forceN} N sim load to ${link.partStudioName || "Component"} FEA`);
      if (ok) {
        toast({
          tone: "success",
          title: `Sent ${built.forceN} N load to FEA`,
          description: `Added to ${link.partName} in ${link.partStudioName || "Component"}.`,
        });
        setAnalysisState({ mode: "stress", on: true });
        dock.open("analysis");
        onOpenTab?.(link.partStudioTabId);
      }
    },
    [readOnly, asmData.instances, parts, tabId, cadLinks.latestRunId, applyOp, dock, onOpenTab],
  );

  const openNewProp = (shape: SimPropShape = "box") => {
    const d = defaultPropDraft(shape);
    setPropDraft({
      editingId: null,
      name: `${d.name} ${simProps.length + 1}`,
      shape,
      size: [...d.size],
      pos: [...d.pos],
      rot_deg: [0, 0, 0],
      dynamic: d.dynamic,
      mass_kg: d.mass_kg ?? 0.25,
      color: PROP_COLOR_SWATCHES[simProps.length % PROP_COLOR_SWATCHES.length],
    });
  };

  const openEditProp = (p: SimProp) => {
    setPropDraft({
      editingId: p.id,
      name: p.name,
      shape: p.shape,
      size: [...p.size],
      pos: [...p.pos],
      rot_deg: p.rot_deg ? [...p.rot_deg] : [0, 0, 0],
      dynamic: p.dynamic,
      mass_kg: p.mass_kg ?? 0.25,
      color: p.color ?? PROP_COLOR_SWATCHES[0],
    });
  };

  const savePropDraft = () => {
    if (!propDraft || readOnly) return;
    const id = propDraft.editingId ?? makeLocalId("prop");
    const prop: SimProp = {
      id,
      name: propDraft.name.trim() || "Prop",
      shape: propDraft.shape,
      size: [Math.max(1, propDraft.size[0]), Math.max(1, propDraft.size[1]), Math.max(1, propDraft.size[2])],
      pos: [...propDraft.pos],
      ...(propDraft.rot_deg.some((v) => Math.abs(v) > 1e-4) ? { rot_deg: [...propDraft.rot_deg] } : {}),
      dynamic: propDraft.dynamic,
      ...(propDraft.dynamic ? { mass_kg: Math.max(0.001, propDraft.mass_kg) } : {}),
      color: propDraft.color,
    };
    setEntry(SIM_COLLECTIONS.props, id, prop, `${propDraft.editingId ? "Updated" : "Added"} prop ${prop.name}`);
    setPropDraft(null);
  };

  const deleteProp = (p: SimProp) => {
    if (readOnly) return;
    setEntry(SIM_COLLECTIONS.props, p.id, null, `Removed prop ${p.name}`);
  };

  const openNewProgram = () => {
    const firstJoint = compiled?.jointMap.find((j) => j.kind !== "fixed");
    setProgDraft({
      editingId: null,
      name: firstJoint ? `${firstJoint.mateName} program` : "Actuator program",
      joint: firstJoint?.mateId ?? "",
      mode: "position",
      wave: "sine",
      constant: 30,
      sineAmp: 30,
      sineFreq: 0.5,
      sineOffset: 0,
      keyframesText: "0:0, 1:45, 2:0",
      kp: 25,
      kv: 2,
      forceLimit: firstJoint?.effort ?? 10,
    });
  };

  const openEditProgram = (pr: SimProgram) => {
    const wave: ProgramDraft["wave"] = pr.keyframes?.length ? "keyframes" : pr.sine ? "sine" : "constant";
    setProgDraft({
      editingId: pr.id,
      name: pr.name,
      joint: pr.joint,
      mode: pr.mode,
      wave,
      constant: pr.constant ?? 0,
      sineAmp: pr.sine?.amp ?? 30,
      sineFreq: pr.sine?.freq_hz ?? 0.5,
      sineOffset: pr.sine?.offset ?? 0,
      keyframesText: pr.keyframes?.map((k) => `${k.t}:${k.value}`).join(", ") ?? "0:0, 1:45",
      kp: pr.kp ?? 25,
      kv: pr.kv ?? 2,
      forceLimit: pr.force_limit ?? 10,
    });
  };

  const saveProgramDraft = () => {
    if (!progDraft || readOnly || !progDraft.joint) return;
    const jInfo = compiled?.jointMap.find((j) => j.mateId === progDraft.joint || j.jointName === progDraft.joint);
    const unit = defaultProgramUnit(jInfo?.kind === "prismatic" ? "slider" : "revolute", progDraft.mode);
    const id = progDraft.editingId ?? makeLocalId("prog");
    const prog: SimProgram = {
      id,
      name: progDraft.name.trim() || jInfo?.mateName || "Program",
      joint: progDraft.joint,
      mode: progDraft.mode,
      unit,
      kp: progDraft.kp > 0 ? progDraft.kp : undefined,
      kv: progDraft.kv >= 0 ? progDraft.kv : undefined,
      force_limit: progDraft.forceLimit > 0 ? progDraft.forceLimit : undefined,
    };
    if (progDraft.wave === "constant") {
      prog.constant = progDraft.constant;
    } else if (progDraft.wave === "sine") {
      prog.sine = {
        amp: progDraft.sineAmp,
        freq_hz: Math.max(0.01, progDraft.sineFreq),
        offset: progDraft.sineOffset,
      };
    } else {
      const kfs = progDraft.keyframesText
        .split(",")
        .map((pair) => pair.trim().split(":").map(Number))
        .filter((p) => p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([t, value]) => ({ t: Math.max(0, t), value }))
        .sort((a, b) => a.t - b.t);
      prog.keyframes = kfs.length ? kfs : [{ t: 0, value: 0 }];
    }
    setEntry(SIM_COLLECTIONS.programs, id, prog, `${progDraft.editingId ? "Updated" : "Added"} program ${prog.name}`);
    setProgDraft(null);
  };

  // The studio's own playback stops while the scene plays: one simulation at a time.
  const playOpen = playing && !!scene && !!compiled;
  useEffect(() => {
    if (playOpen && hud.playing) workerRef.current?.pause();
  }, [playOpen, hud.playing]);

  // ------------------------------------------------------------------ 16. Toolbar definition
  const toolbarGroups: ToolbarGroup[] = [
    ...(scene
      ? ([
          {
            id: "scene",
            label: "Scene",
            priority: 1 as const,
            items: [
              {
                id: "sim.tryIt",
                label: "Try it",
                icon: ToyBrick,
                pressed: playOpen,
                description: "Push the model along and watch its gears",
                onClick: () => setPlaying((v) => !v),
              },
            ],
          },
        ] satisfies ToolbarGroup[])
      : []),
    {
      id: "playback",
      label: "Playback",
      priority: 1,
      items: [
        {
          id: "sim.play",
          label: hud.playing ? "Pause" : "Play",
          icon: hud.playing ? Pause : Play,
          shortcut: "P",
          variant: hud.playing ? "default" : "primary",
          disabled: workerState !== "ready" || !canDriveSim,
          disabledReason: !canDriveSim ? "Spectating another controller" : "Wait for simulation model to load",
          onClick: doTogglePlay,
        },
        {
          id: "sim.step",
          label: "Step",
          icon: StepForward,
          shortcut: ".",
          disabled: workerState !== "ready" || !canDriveSim,
          disabledReason: !canDriveSim ? "Spectating another controller" : "Wait for simulation model to load",
          onClick: doStep,
        },
        {
          id: "sim.reset",
          label: "Reset",
          icon: RotateCcw,
          shortcut: "R",
          disabled: workerState !== "ready" || !canDriveSim,
          disabledReason: !canDriveSim ? "Spectating another controller" : "Wait for simulation model to load",
          onClick: doReset,
        },
        {
          id: "sim.batch",
          label: batchRunning ? "Running…" : `Run ${effectiveConfig.duration} s`,
          icon: FastForward,
          disabled: workerState !== "ready" || batchRunning || !canControlLocally,
          disabledReason: batchRunning ? "Simulation batch is running" : "Requires local control of a loaded scene",
          onClick: () => void doRunBatch(),
        },
      ],
    },
    {
      id: "overlays",
      label: "Overlays",
      priority: 2,
      items: [
        {
          id: "sim.overlay.contacts",
          label: "Contacts",
          icon: Zap,
          pressed: showContacts,
          description: "Show contact normal force arrows",
          onClick: () => setShowContacts((v) => !v),
        },
        {
          id: "sim.overlay.com",
          label: "COM",
          icon: Crosshair,
          pressed: showCom,
          description: "Show Center-of-Mass sphere and vertical drop line",
          onClick: () => setShowCom((v) => !v),
        },
        {
          id: "sim.overlay.floor",
          label: "Floor",
          icon: Grid3x3,
          pressed: showFloor,
          description: "Toggle ground floor reference grid at z = 0",
          onClick: () => setShowFloor((v) => !v),
        },
        {
          id: "sim.tool.perturb",
          label: "Pull body",
          icon: Hand,
          pressed: perturbMode,
          description: "Drag any body with a 3D spring-damper force (or hold Ctrl+Drag anytime)",
          onClick: () => setPerturbMode((v) => !v),
        },
      ],
    },
    {
      id: "handoff",
      label: "Handoff",
      priority: 3,
      items: [
        {
          id: "sim.keepPose",
          label: "Keep pose",
          icon: Save,
          disabled: readOnly || !asmTab || (modelMeta?.joints.length ?? 0) === 0,
          disabledReason: editReason ?? (!asmTab ? "Link an assembly first" : "No movable joints to commit"),
          description: "Write settled joint values back to the linked Assembly as one undoable step",
          onClick: () => doKeepPose(inspectedRun),
        },
        {
          id: "sim.exportMjz",
          label: "Export .mjz",
          icon: Archive,
          disabled: !compiled,
          disabledReason: "Link an assembly or add a prop first",
          onClick: doExportMjz,
        },
        {
          id: "sim.mujocoLive",
          label: liveLoading ? "Uploading…" : "MuJoCo Live",
          icon: ExternalLink,
          disabled: !compiled || liveLoading,
          disabledReason: !compiled ? "Link an assembly or add a prop first" : "Uploading scene bundle",
          onClick: () => void doOpenMuJoCoLive(),
        },
      ],
    },
  ];

  const effortLimits = useMemo(() => {
    const out: Record<string, number> = {};
    for (const j of modelMeta?.joints ?? []) {
      out[j.mateName ?? j.name] = j.effort;
    }
    return out;
  }, [modelMeta]);

  const displayedTelemetry = useMemo(
    () => (inspectedRun ? inspectedRun.telemetry : { ...liveTelRef.current }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inspectedRun, liveTelVersion],
  );

  // ------------------------------------------------------------------ 17. Render
  const leftDock = (
    <ResizableDock side="left" label="Simulation" phoneLabel="Setup" persistKey="sim.left" defaultWidth={296} minWidth={250} maxWidth={440} collapsible>
      <div className="sim-dock">
        <Tabs value={dockTab} onValueChange={(v) => setDockTab(v as typeof dockTab)} className="sim-dock-tabs">
          <TabsList size="sm" fill>
            <TabsTrigger value="scene" icon={Layers}>Scene</TabsTrigger>
            <TabsTrigger value="actuators" icon={SlidersHorizontal} count={modelMeta?.joints.length || null}>Actuators</TabsTrigger>
            <TabsTrigger value="collab" icon={Users} count={collab.spectatorCount > 0 ? collab.spectatorCount : null}>Collab</TabsTrigger>
          </TabsList>

          {/* -------------------------------- SCENE & PROPS TAB */}
          <TabsContent value="scene" className="sim-dock-scroll">
            {selectedLink && (() => {
              const liveMassKg = selectedCompiledBody?.mass_kg ?? selectedLink.feedback?.mass_kg ?? null;
              const massLabel =
                liveMassKg == null
                  ? "—"
                  : liveMassKg >= 1
                    ? `${liveMassKg.toFixed(2)} kg`
                    : `${(liveMassKg * 1000).toFixed(1)} g`;
              const fb = selectedLink.feedback;
              return (
                <div className="sim-section-card sim-link-inspector" data-selected-link={selectedLink.bodyName}>
                  <div className="sim-section-head">
                    <div className="sim-link-head-title">
                      <Link2 size={14} aria-hidden="true" />
                      <h3 className="sim-section-title sim-row-name">{selectedLink.partName}</h3>
                    </div>
                    <IconButton
                      size={24}
                      icon={X}
                      label="Deselect link"
                      onClick={() => setSelectedBodyName(null)}
                    />
                  </div>

                  <div className="sim-kv">
                    <span className="sim-kv-label">Component</span>
                    <span className="sim-kv-val sim-row-name">{selectedLink.partStudioName || "Linked part"}</span>
                  </div>

                  <div className="sim-field-group">
                    <span className="sim-field-label">Material (live mass & inertia)</span>
                    <Select
                      size={24}
                      aria-label={`Material of ${selectedLink.partName}`}
                      value={selectedLink.material || "__default__"}
                      disabled={readOnly || !selectedLink.partStudioTabId || !selectedLink.partId}
                      onValueChange={(v) => changeLinkMaterial(selectedLink, v)}
                      options={materialOptions}
                    />
                  </div>

                  <div className="sim-kv">
                    <span className="sim-kv-label">Mass</span>
                    <span className="sim-kv-val num">{massLabel}</span>
                  </div>
                  <div className="sim-kv">
                    <span className="sim-kv-label">Peak contact force</span>
                    <span className="sim-kv-val num">
                      {fb ? `${fb.peak_contact_force_n.toFixed(1)} N` : "No run yet"}
                    </span>
                  </div>

                  {fb && fb.adjacent_joints.length > 0 && (
                    <div className="sim-field-group">
                      <span className="sim-field-label">Adjacent joint peak torques</span>
                      <div className="sim-list">
                        {fb.adjacent_joints.map((aj) => (
                          <div key={aj.joint} className="sim-kv">
                            <span className="sim-kv-label sim-row-name">{aj.joint}</span>
                            <span className="sim-btn-row">
                              <span className="sim-kv-val num">{`${aj.peak_torque.toFixed(2)} N·m`}</span>
                              {aj.saturated && (
                                <Badge size="sm" tone="danger">Sat</Badge>
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {fb && fb.warnings.length > 0 && (
                    <div className="sim-alert sim-alert--warn">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{fb.warnings.join(" · ")}</span>
                    </div>
                  )}

                  <div className="sim-btn-row">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Wrench}
                      disabled={!selectedLink.partStudioTabId || !onOpenTab}
                      disabledReason={!selectedLink.partStudioTabId ? "Not backed by a local Component tab" : "Tab navigation unavailable"}
                      onClick={() => selectedLink.partStudioTabId && onOpenTab?.(selectedLink.partStudioTabId)}
                    >
                      Edit Component
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={ExternalLink}
                      disabled={!cadLinks.assemblyTabId || !onOpenTab}
                      disabledReason="No linked Assembly tab"
                      onClick={() => cadLinks.assemblyTabId && onOpenTab?.(cadLinks.assemblyTabId)}
                    >
                      Edit Assembly
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={Gauge}
                      disabled={readOnly || !selectedLink.partStudioTabId || !fb}
                      disabledReason={
                        editReason ??
                        (!selectedLink.partStudioTabId
                          ? "Not backed by a local Component tab"
                          : "Run a batch simulation first to capture link loads")
                      }
                      onClick={() => sendLinkLoadToFea(selectedLink)}
                    >
                      Send load to FEA
                    </Button>
                  </div>
                </div>
              );
            })()}

            <div className="sim-section-card">
              <h3 className="sim-section-title">Physics world</h3>
              <div className="sim-field-group">
                <span className="sim-field-label">Linked assembly</span>
                <Select
                  aria-label="Linked assembly"
                  value={activeAsmTabId}
                  onValueChange={(id) => updateConfig({ assembly_tab: id }, "Changed linked assembly")}
                  disabled={readOnly || assemblyTabs.length === 0}
                  placeholder={assemblyTabs.length ? "Choose an assembly…" : "No assembly tabs yet"}
                  options={assemblyTabs.map((t) => ({ value: t.id, label: t.name }))}
                />
              </div>

              <div className="sim-field-group">
                <span className="sim-field-label">Gravity preset</span>
                <Select
                  aria-label="Gravity preset"
                  value={gravityPresetId(effectiveConfig.gravity)}
                  disabled={readOnly}
                  onValueChange={(id) => {
                    const p = GRAVITY_PRESETS.find((x) => x.id === id);
                    if (p) updateConfig({ gravity: [0, 0, p.z] }, `Set gravity to ${p.label}`);
                  }}
                  options={[
                    ...GRAVITY_PRESETS.map((p) => ({ value: p.id, label: p.label })),
                    ...(gravityPresetId(effectiveConfig.gravity) === "custom" ? [{ value: "custom", label: "Custom" }] : []),
                  ]}
                />
              </div>

              <div className="sim-grid-2">
                <div className="sim-field-group">
                  <span className="sim-field-label">Gravity Z</span>
                  <NumberInput
                    size={24}
                    aria-label="Gravity Z"
                    suffix="m/s²"
                    step={0.5}
                    disabled={readOnly}
                    value={effectiveConfig.gravity[2]}
                    onChange={() => {}}
                    onCommit={(_, v) => v != null && updateConfig({ gravity: [effectiveConfig.gravity[0], effectiveConfig.gravity[1], v] })}
                  />
                </div>
                <div className="sim-field-group">
                  <span className="sim-field-label">Timestep</span>
                  <NumberInput
                    size={24}
                    aria-label="Timestep"
                    unit="s"
                    step={0.0005}
                    min={0.0005}
                    max={0.02}
                    disabled={readOnly}
                    value={effectiveConfig.timestep}
                    onChange={() => {}}
                    onCommit={(_, v) => v != null && updateConfig({ timestep: v })}
                  />
                </div>
                <div className="sim-field-group">
                  <span className="sim-field-label">Batch duration</span>
                  <NumberInput
                    size={24}
                    aria-label="Batch duration"
                    unit="s"
                    step={0.5}
                    min={0.1}
                    max={60}
                    disabled={readOnly}
                    value={effectiveConfig.duration}
                    onChange={() => {}}
                    onCommit={(_, v) => v != null && updateConfig({ duration: v })}
                  />
                </div>
                <div className="sim-field-group">
                  <span className="sim-field-label">Joint damping</span>
                  <NumberInput
                    size={24}
                    aria-label="Joint damping"
                    step={0.05}
                    min={0}
                    disabled={readOnly}
                    value={effectiveConfig.joint_damping}
                    onChange={() => {}}
                    onCommit={(_, v) => v != null && updateConfig({ joint_damping: v })}
                  />
                </div>
              </div>

              <div className="sim-field-group">
                <span className="sim-field-label">Collision mode</span>
                <Segmented
                  aria-label="Collision mode"
                  size={24}
                  disabled={readOnly}
                  value={effectiveConfig.collision_mode}
                  onValueChange={(v) => updateConfig({ collision_mode: v as SimCollisionMode })}
                  options={[
                    { value: "auto", label: "Auto" },
                    { value: "mesh", label: "Mesh" },
                    { value: "box", label: "Box" },
                  ]}
                />
              </div>

              <div className="sim-field-group">
                <span className="sim-field-label">Unmated parts</span>
                <Segmented
                  aria-label="Unmated parts"
                  size={24}
                  disabled={readOnly}
                  value={effectiveConfig.unmated_mode ?? "auto"}
                  onValueChange={(v) => updateConfig({ unmated_mode: v as SimUnmatedMode })}
                  options={[
                    { value: "auto", label: "Auto" },
                    { value: "fixed", label: "Fixed" },
                    { value: "free", label: "Dynamic" },
                  ]}
                />
              </div>

              <Toggle
                size="sm"
                label="Floating base (6-DOF)"
                checked={effectiveConfig.floating_base}
                disabled={readOnly}
                onCheckedChange={(checked) => updateConfig({ floating_base: checked })}
              />
              <Toggle
                size="sm"
                label="Ground floor at z = 0"
                checked={effectiveConfig.floor}
                disabled={readOnly}
                onCheckedChange={(checked) => updateConfig({ floor: checked })}
              />
            </div>

            {asmTab && (
              <div className="sim-section-card">
                <div className="sim-section-head">
                  <button
                    type="button"
                    className="sim-collapse-btn"
                    aria-expanded={cadLinksOpen}
                    onClick={() => setCadLinksOpen((o) => !o)}
                  >
                    {cadLinksOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    <span className="sim-section-title">CAD & Assembly Links</span>
                  </button>
                  <Badge
                    size="sm"
                    tone={loadingParts ? "accent" : cadStale ? "warning" : "success"}
                  >
                    {loadingParts ? "Syncing" : cadStale ? "CAD changed" : "Synced"}
                  </Badge>
                </div>

                {cadLinksOpen && (
                  <>
                    <div className="sim-btn-row">
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={ExternalLink}
                        disabled={!cadLinks.assemblyTabId || !onOpenTab}
                        disabledReason={!cadLinks.assemblyTabId ? "No linked Assembly tab" : "Tab navigation unavailable"}
                        onClick={() => cadLinks.assemblyTabId && onOpenTab?.(cadLinks.assemblyTabId)}
                      >
                        Open Assembly
                      </Button>
                      {cadStale && (
                        <Button
                          size="sm"
                          variant="primary"
                          icon={RefreshCw}
                          disabled={workerState !== "ready" || batchRunning || !canControlLocally}
                          disabledReason={batchRunning ? "Simulation batch is running" : !canControlLocally ? "Requires local simulation control" : "Wait for physics scene to load"}
                          onClick={() => void doRunBatch()}
                        >
                          Re-run sim
                        </Button>
                      )}
                    </div>

                    {(cadLinks.docVariables.length > 0 || componentVarGroups.length > 0) && (
                      <div className="sim-field-group">
                        <span className="sim-field-label">CAD Parameters (Closed-Loop)</span>

                        {cadLinks.docVariables.length > 0 && (
                          <div className="sim-var-group">
                            <span className="sim-row-sub">Document variables</span>
                            {cadLinks.docVariables.map((v) => {
                              const k = `doc:${v.name}`;
                              return (
                                <div key={k} className="sim-var-row">
                                  <span className="sim-var-name num" title={v.name}>{v.name}</span>
                                  <Input
                                    size={24}
                                    aria-label={`Document variable ${v.name}`}
                                    disabled={readOnly}
                                    value={varDrafts[k] ?? v.expr}
                                    onChange={(e) => setVarDrafts((p) => ({ ...p, [k]: e.target.value }))}
                                    onBlur={() => commitCadVar(k, { kind: "doc" }, v.name, v.expr)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        commitCadVar(k, { kind: "doc" }, v.name, v.expr);
                                        (e.currentTarget as HTMLInputElement).blur();
                                      }
                                    }}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {componentVarGroups.map((g) => (
                          <div key={g.tabId} className="sim-var-group">
                            <div className="sim-row-top">
                              <span className="sim-row-sub">{g.tabName}</span>
                              {onOpenTab && (
                                <IconButton
                                  size={24}
                                  icon={ExternalLink}
                                  label={`Open ${g.tabName}`}
                                  onClick={() => onOpenTab(g.tabId)}
                                />
                              )}
                            </div>
                            {g.variables.map((v) => {
                              const k = `tab:${g.tabId}:${v.name}`;
                              return (
                                <div key={k} className="sim-var-row">
                                  <span className="sim-var-name num" title={`${g.tabName}.${v.name}`}>{v.name}</span>
                                  <Input
                                    size={24}
                                    aria-label={`${g.tabName} variable ${v.name}`}
                                    disabled={readOnly}
                                    value={varDrafts[k] ?? v.expr}
                                    onChange={(e) => setVarDrafts((p) => ({ ...p, [k]: e.target.value }))}
                                    onBlur={() => commitCadVar(k, { kind: "tab", tabId: g.tabId, tabName: g.tabName }, v.name, v.expr)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        commitCadVar(k, { kind: "tab", tabId: g.tabId, tabName: g.tabName }, v.name, v.expr);
                                        (e.currentTarget as HTMLInputElement).blur();
                                      }
                                    }}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="sim-field-group">
                      <span className="sim-field-label">Robot links ({cadLinks.links.length})</span>
                      {cadLinks.links.length === 0 ? (
                        <p className="sim-muted">Insert parts into the linked Assembly to inspect CAD links.</p>
                      ) : (
                        <div className="sim-list">
                          {cadLinks.links.map((link) => {
                            const isSel = selectedBodyName === link.bodyName;
                            const fb = link.feedback;
                            const peakTorque = fb?.adjacent_joints.reduce((mx, j) => Math.max(mx, j.peak_torque), 0) ?? 0;
                            const anySat = fb?.adjacent_joints.some((j) => j.saturated) ?? false;
                            return (
                              <div key={link.bodyName} className={`sim-row-card sim-link-row${isSel ? " is-selected" : ""}`}>
                                <div className="sim-row-top">
                                  <button
                                    type="button"
                                    className="sim-link-select-btn"
                                    aria-pressed={isSel}
                                    onClick={() => setSelectedBodyName(isSel ? null : link.bodyName)}
                                  >
                                    <span className="sim-row-name">{link.partName}</span>
                                    {link.partStudioName && (
                                      <span className="sim-row-sub">{link.partStudioName}</span>
                                    )}
                                  </button>
                                  {link.partStudioTabId && onOpenTab && (
                                    <IconButton
                                      size={24}
                                      icon={ExternalLink}
                                      label={`Open ${link.partStudioName || link.partName}`}
                                      onClick={() => onOpenTab(link.partStudioTabId)}
                                    />
                                  )}
                                </div>
                                <div className="sim-btn-row">
                                  <Badge size="sm" tone="neutral">{link.material || "PLA"}</Badge>
                                  {fb && fb.peak_contact_force_n > 0 && (
                                    <Badge size="sm" tone="accent">{`${fb.peak_contact_force_n.toFixed(1)} N`}</Badge>
                                  )}
                                  {fb && peakTorque > 0 && (
                                    <Badge size="sm" tone={anySat ? "danger" : "neutral"}>
                                      {`${peakTorque.toFixed(1)} N·m`}
                                    </Badge>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">Terrain &amp; Environment</h3>
                <div className="sim-btn-row">
                  <input
                    ref={terrainFileInputRef}
                    type="file"
                    accept=".stl,.obj,.png,.jpg,.jpeg,.webp"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      void handleTerrainFileImport(f);
                    }}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={Upload}
                    {...offWhen(editReason)}
                    onClick={() => terrainFileInputRef.current?.click()}
                  >
                    Import STL/OBJ/DEM
                  </Button>
                </div>
              </div>
              <p className="sim-muted" style={{ margin: "2px 0 6px" }}>
                Interactive MuJoCo heightfield terrain. Wheels &amp; legs physically interact with craters, slopes, and imported 3D scenes.
              </p>
              <div className="sim-btn-row" style={{ flexWrap: "wrap", gap: 4 }}>
                <Button
                  size="sm"
                  variant={!effectiveConfig.terrain ? "primary" : "secondary"}
                  {...offWhen(editReason)}
                  onClick={() => updateConfig({ terrain: null, gravity: [0, 0, -9.81], floor: true }, "Set flat floor")}
                >
                  Flat Floor
                </Button>
                {TERRAIN_PRESETS.map((p) => (
                  <Button
                    key={p.preset}
                    size="sm"
                    variant={effectiveConfig.terrain?.preset === p.preset ? "primary" : "secondary"}
                    {...offWhen(editReason)}
                    onClick={() => {
                      const meta = presetMetaOf(p.preset as SimTerrainPreset);
                      updateConfig(
                        {
                          terrain: {
                            preset: p.preset,
                            size_x_mm: 20_000,
                            size_y_mm: 20_000,
                            max_height_mm: meta.defaultMaxHeightMm,
                            grid: 64,
                            seed: 42,
                            friction: [...meta.defaultFriction],
                            color: meta.defaultColor,
                          },
                          gravity: [0, 0, meta.defaultGravityZ],
                          floor: true,
                        },
                        `Set ${meta.label}`,
                      );
                    }}
                  >
                    {p.label.replace(" Terrain", "").replace(" Surface", "").replace(" Test Track", "")}
                  </Button>
                ))}
              </div>
              {effectiveConfig.terrain && (
                <div className="sim-row-sub" style={{ marginTop: 6, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>
                    {effectiveConfig.terrain.source_name
                      ? `Imported: ${effectiveConfig.terrain.source_name}`
                      : presetMetaOf(effectiveConfig.terrain.preset).label}{" "}
                    ({(effectiveConfig.terrain.size_x_mm / 1000).toFixed(0)}×{(effectiveConfig.terrain.size_y_mm / 1000).toFixed(0)} m, ±{(effectiveConfig.terrain.max_height_mm / 1000).toFixed(2)} m)
                  </span>
                </div>
              )}
            </div>

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">
                  Cameras &amp; Sensors ({(effectiveConfig.cameras?.length ?? 0) + (effectiveConfig.sensors?.length ?? 0)})
                </h3>
                <div className="sim-btn-row" style={{ gap: 4 }}>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={Camera}
                    {...offWhen(editReason)}
                    onClick={() => {
                      const prev = effectiveConfig.cameras ?? [];
                      const n = prev.length + 1;
                      updateConfig(
                        {
                          cameras: [
                            ...prev,
                            {
                              id: `cam_front_${n}`,
                              name: n === 1 ? "Front Mast Cam" : `Camera ${n}`,
                              pos_mm: [120, 0, 180],
                              rot_deg: [90, 0, -90],
                              fovy: 65,
                            },
                          ],
                        },
                        "Added robot camera",
                      );
                    }}
                  >
                    + Cam
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    {...offWhen(editReason)}
                    onClick={() => {
                      const prev = effectiveConfig.sensors ?? [];
                      const hasImu = prev.some((s) => s.id === "imu_accel");
                      const suffix = hasImu ? `_${prev.length + 1}` : "";
                      updateConfig(
                        {
                          sensors: [
                            ...prev,
                            { id: `imu_accel${suffix}`, name: `IMU Accel${suffix}`, kind: "accelerometer", pos_mm: [0, 0, 50] },
                            { id: `imu_gyro${suffix}`, name: `IMU Gyro${suffix}`, kind: "gyro", pos_mm: [0, 0, 50] },
                          ],
                        },
                        "Added IMU (accelerometer + gyro)",
                      );
                    }}
                  >
                    + IMU
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    {...offWhen(editReason)}
                    onClick={() => {
                      const prev = effectiveConfig.sensors ?? [];
                      const n = prev.filter((s) => s.kind === "lidar").length + 1;
                      updateConfig(
                        {
                          sensors: [
                            ...prev,
                            {
                              id: `lidar_${n}`,
                              name: n === 1 ? "Front 2D LiDAR" : `LiDAR ${n}`,
                              kind: "lidar",
                              pos_mm: [150, 0, 120],
                              rays: 9,
                              fov_deg: 120,
                            },
                          ],
                        },
                        "Added 2D LiDAR fan sensor",
                      );
                    }}
                  >
                    + LiDAR
                  </Button>
                </div>
              </div>

              {(effectiveConfig.cameras?.length ?? 0) > 0 && (
                <div className="sim-list" style={{ marginTop: 6 }}>
                  {effectiveConfig.cameras!.map((cam) => {
                    const active = activeRobotCamId === cam.id;
                    return (
                      <div key={cam.id} className="sim-row-card">
                        <div className="sim-row-top">
                          <span className="sim-row-name">{cam.name}</span>
                          <div className="sim-btn-row" style={{ gap: 4 }}>
                            <Button
                              size="sm"
                              variant={active ? "primary" : "secondary"}
                              onClick={() => setActiveRobotCamId(active ? null : cam.id)}
                            >
                              {active ? "Exit POV" : "POV"}
                            </Button>
                            <IconButton
                              size={24}
                              icon={Trash2}
                              label={`Remove ${cam.name}`}
                              {...offWhen(editReason)}
                              onClick={() => {
                                if (active) setActiveRobotCamId(null);
                                updateConfig(
                                  { cameras: (effectiveConfig.cameras ?? []).filter((c) => c.id !== cam.id) },
                                  `Removed camera ${cam.name}`,
                                );
                              }}
                            />
                          </div>
                        </div>
                        <span className="sim-row-sub">
                          {cam.body || "Root body"} · FOV {cam.fovy ?? 60}° · [{cam.pos_mm.join(", ")}] mm
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {(effectiveConfig.sensors?.length ?? 0) > 0 && (
                <div className="sim-list" style={{ marginTop: 6 }}>
                  {effectiveConfig.sensors!.map((sen) => {
                    const entry = compiled?.sensorMap?.find((m) => m.id === sen.id);
                    const readings = entry && hud.sensors
                      ? entry.mjcfNames.flatMap((n) => hud.sensors?.[n] ?? [])
                      : [];
                    const formatted = readings.length
                      ? readings.slice(0, 6).map((v) => v.toFixed(2)).join(", ") + (readings.length > 6 ? " …" : "")
                      : "—";
                    return (
                      <div key={sen.id} className="sim-row-card">
                        <div className="sim-row-top">
                          <span className="sim-row-name">{sen.name}</span>
                          <div className="sim-btn-row" style={{ gap: 4 }}>
                            <Badge size="sm" tone="neutral">{sen.kind}</Badge>
                            <IconButton
                              size={24}
                              icon={Trash2}
                              label={`Remove ${sen.name}`}
                              {...offWhen(editReason)}
                              onClick={() =>
                                updateConfig(
                                  { sensors: (effectiveConfig.sensors ?? []).filter((s) => s.id !== sen.id) },
                                  `Removed sensor ${sen.name}`,
                                )
                              }
                            />
                          </div>
                        </div>
                        <span className="sim-row-sub num">Live: [{formatted}]</span>
                      </div>
                    );
                  })}
                </div>
              )}

              {(effectiveConfig.cameras?.length ?? 0) === 0 && (effectiveConfig.sensors?.length ?? 0) === 0 && (
                <p className="sim-muted" style={{ margin: "4px 0 0" }}>
                  Mount cameras (live POV), IMU (accelerometer/gyro), 2D LiDAR, force/torque, or touch sensors.
                </p>
              )}
            </div>

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">Scene props ({simProps.length})</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={Plus}
                  {...offWhen(editReason)}
                  onClick={() => openNewProp("box")}
                >
                  Add prop
                </Button>
              </div>

              {propDraft && (
                <div className="sim-form-box">
                  <Input
                    size={24}
                    aria-label="Prop name"
                    value={propDraft.name}
                    onChange={(e) => setPropDraft({ ...propDraft, name: e.target.value })}
                    placeholder="Prop name"
                  />
                  <Select
                    size={24}
                    aria-label="Prop shape"
                    value={propDraft.shape}
                    onValueChange={(shape) => {
                      const s = shape as SimPropShape;
                      const def = defaultPropDraft(s);
                      setPropDraft({ ...propDraft, shape: s, size: [...def.size], dynamic: def.dynamic });
                    }}
                    options={[
                      { value: "box", label: "Box" },
                      { value: "cylinder", label: "Cylinder" },
                      { value: "sphere", label: "Sphere" },
                      { value: "ramp", label: "Ramp" },
                      { value: "table", label: "Table" },
                      { value: "conveyor", label: "Factory Conveyor" },
                      { value: "bin", label: "Factory Parts Bin" },
                      { value: "pallet", label: "Factory Pallet" },
                      { value: "wall", label: "Factory Safety Wall" },
                    ]}
                  />
                  <span className="sim-field-label">Size X / Y / Z (mm)</span>
                  <div className="sim-grid-3">
                    {([0, 1, 2] as const).map((axis) => (
                      <NumberInput
                        key={axis}
                        size={24}
                        aria-label={`Size ${["X", "Y", "Z"][axis]}`}
                        min={1}
                        step={10}
                        value={propDraft.size[axis]}
                        onChange={(_, v) => {
                          if (v == null) return;
                          const next: [number, number, number] = [...propDraft.size];
                          next[axis] = v;
                          setPropDraft({ ...propDraft, size: next });
                        }}
                      />
                    ))}
                  </div>
                  <span className="sim-field-label">Position X / Y / Z (mm)</span>
                  <div className="sim-grid-3">
                    {([0, 1, 2] as const).map((axis) => (
                      <NumberInput
                        key={axis}
                        size={24}
                        aria-label={`Position ${["X", "Y", "Z"][axis]}`}
                        step={10}
                        value={propDraft.pos[axis]}
                        onChange={(_, v) => {
                          if (v == null) return;
                          const next: [number, number, number] = [...propDraft.pos];
                          next[axis] = v;
                          setPropDraft({ ...propDraft, pos: next });
                        }}
                      />
                    ))}
                  </div>
                  <div className="sim-grid-2">
                    <Toggle
                      size="sm"
                      label="Dynamic"
                      checked={propDraft.dynamic}
                      onCheckedChange={(dynamic) => setPropDraft({ ...propDraft, dynamic })}
                    />
                    {propDraft.dynamic && (
                      <NumberInput
                        size={24}
                        aria-label="Mass kg"
                        unit="kg"
                        min={0.01}
                        step={0.1}
                        value={propDraft.mass_kg}
                        onChange={(_, v) => v != null && setPropDraft({ ...propDraft, mass_kg: v })}
                      />
                    )}
                  </div>
                  <div className="sim-swatch-row" role="radiogroup" aria-label="Prop color">
                    {PROP_COLOR_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className={`sim-swatch-btn${propDraft.color === hex ? " is-active" : ""}`}
                        style={{ backgroundColor: hex }}
                        aria-label={`Color ${hex}`}
                        aria-checked={propDraft.color === hex}
                        role="radio"
                        onClick={() => setPropDraft({ ...propDraft, color: hex })}
                      />
                    ))}
                  </div>
                  <div className="sim-btn-row">
                    <Button size="sm" variant="primary" onClick={savePropDraft}>
                      {propDraft.editingId ? "Update prop" : "Add prop"}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setPropDraft(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {simProps.length === 0 && !propDraft ? (
                <p className="sim-muted">Add boxes, balls, ramps, or workbenches to test grasping, pushing, and drop impacts.</p>
              ) : (
                <div className="sim-list">
                  {simProps.map((p) => {
                    const rgba = colorToRgba(p.color);
                    const cssRgb = `rgb(${Math.round(rgba[0] * 255)}, ${Math.round(rgba[1] * 255)}, ${Math.round(rgba[2] * 255)})`;
                    return (
                      <div key={p.id} className="sim-row-card">
                        <div className="sim-row-top">
                          <span className="sim-row-title">
                            <span className="sim-color-dot" style={{ backgroundColor: cssRgb }} aria-hidden="true" />
                            <span className="sim-row-name">{p.name}</span>
                          </span>
                          <div className="sim-btn-row">
                            <Badge size="sm" tone={p.dynamic ? "accent" : "neutral"}>
                              {p.dynamic ? `${p.mass_kg ?? 0.25} kg` : "Static"}
                            </Badge>
                            <IconButton
                              size={24}
                              icon={Pencil}
                              label={`Edit ${p.name}`}
                              {...offWhen(editReason)}
                              onClick={() => openEditProp(p)}
                            />
                            <IconButton
                              size={24}
                              icon={Trash2}
                              label={`Remove ${p.name}`}
                              {...offWhen(editReason)}
                              onClick={() => deleteProp(p)}
                            />
                          </div>
                        </div>
                        <span className="sim-row-sub num">
                          {p.shape} · {p.size.join(" / ")} mm · ({p.pos.join(", ")})
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </TabsContent>

          {/* -------------------------------- ACTUATORS & TELEMETRY TAB */}
          <TabsContent value="actuators" className="sim-dock-scroll">
            {(compiled?.hasMobileDrive || config.drive_config) && (
              <div className="sim-hint-banner">
                <Gamepad2 size={15} aria-hidden="true" />
                <span>
                  Keyboard &amp; gamepad drive active: <strong>WASD</strong> / <strong>Arrow keys</strong> (Shift = boost, Alt = slow, P = play/pause, R = reset).
                </span>
              </div>
            )}

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">Keyboard &amp; Mobile Drive</h3>
                {!config.drive_config && (modelMeta?.joints.length ?? 0) >= 2 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    {...offWhen(editReason)}
                    onClick={() => {
                      const rotary = (modelMeta?.joints ?? []).filter((j) => j.kind === "hinge");
                      const left = rotary.filter((j, idx) => /left|_l\b|\bl_|_fl|_rl|\bfl\b|\brl\b/i.test(j.mateName ?? j.name) || (!/right|_r\b|\br_|_fr|_rr|\bfr\b|\brr\b/i.test(j.mateName ?? j.name) && idx % 2 === 0)).map((j) => j.mateName ?? j.name);
                      const right = rotary.filter((j) => !left.includes(j.mateName ?? j.name)).map((j) => j.mateName ?? j.name);
                      updateConfig({
                        floating_base: true,
                        drive_config: { kind: "skid_steer", left_wheels: left, right_wheels: right, max_speed: 8, turn_rate: 0.75 },
                      }, "Enable keyboard mobile drive");
                    }}
                  >
                    Auto-enable WASD drive
                  </Button>
                )}
                {config.drive_config && (
                  <Button size="sm" variant="ghost" {...offWhen(editReason)} onClick={() => updateConfig({ drive_config: null }, "Disable custom drive")}>
                    Clear
                  </Button>
                )}
              </div>
              {config.drive_config ? (
                <div className="sim-list" style={{ gap: 8 }}>
                  <div className="sim-row-sub">
                    <strong>{config.drive_config.kind}</strong> · Left: {config.drive_config.left_wheels.join(", ") || "—"} · Right: {config.drive_config.right_wheels.join(", ") || "—"}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <Toggle
                      size="sm"
                      label="Invert W/S"
                      checked={!!config.drive_config.invert_forward}
                      onCheckedChange={(v) => updateConfig({ drive_config: { ...config.drive_config!, invert_forward: v } }, "Invert drive forward")}
                    />
                    <Toggle
                      size="sm"
                      label="Invert A/D"
                      checked={!!config.drive_config.invert_turn}
                      onCheckedChange={(v) => updateConfig({ drive_config: { ...config.drive_config!, invert_turn: v } }, "Invert drive turn")}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      {...offWhen(editReason)}
                      onClick={() => updateConfig({
                        drive_config: {
                          ...config.drive_config!,
                          left_wheels: config.drive_config!.right_wheels,
                          right_wheels: config.drive_config!.left_wheels,
                        },
                      }, "Swap left/right wheels")}
                    >
                      Swap L/R
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="sim-muted">
                  Click <strong>Auto-enable WASD drive</strong> (or ask the Assistant) to map wheel joints for W/A/S/D, Arrow keys, and Gamepad driving — or bind custom keys to arm/gripper joints via Assistant.
                </p>
              )}
              {(config.keybindings?.length ?? 0) > 0 && (
                <div className="sim-list" style={{ marginTop: 8 }}>
                  {config.keybindings!.map((kb) => (
                    <div key={kb.id} className="sim-row-sub">
                      <strong>{kb.positive_key}{kb.negative_key ? ` / ${kb.negative_key}` : ""}</strong> → {kb.label ?? kb.joint} ({kb.action})
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">Live joint control</h3>
                {manualOverrides && (
                  <Button size="sm" variant="ghost" onClick={doClearManualCtrl}>
                    Resume programs
                  </Button>
                )}
              </div>

              {!modelMeta?.joints.length ? (
                <p className="sim-muted">No actuated joints found in the linked assembly.</p>
              ) : (
                <div className="sim-list">
                  {modelMeta.joints.map((j) => {
                    const isSlide = j.kind === "slide";
                    const posSi = hud.qpos[j.qposAdr] ?? 0;
                    const posCad = isSlide ? posSi * 1000 : (posSi * 180) / Math.PI;
                    const trq = hud.qfrc[j.dofAdr] ?? 0;
                    const ctrlVal = j.actuatorIndex >= 0 ? (hud.ctrl[j.actuatorIndex] ?? posSi) : posSi;
                    const lo = j.ctrlRange ? j.ctrlRange[0] : isSlide ? -0.5 : -Math.PI;
                    const hi = j.ctrlRange ? j.ctrlRange[1] : isSlide ? 0.5 : Math.PI;
                    const label = j.mateName ?? j.name;
                    const saturated = j.effort > 0 && Math.abs(trq) >= j.effort * 0.95;

                    return (
                      <div key={j.name} className="sim-joint-row">
                        <div className="sim-joint-meta">
                          <span className="sim-joint-name" title={label}>{label}</span>
                          <span className="sim-joint-readout num">
                            {posCad.toFixed(1)} {j.unit} · {trq.toFixed(2)} N·m
                          </span>
                        </div>
                        {j.actuatorIndex >= 0 && (
                          <Slider
                            aria-label={`Command ${label}`}
                            min={lo}
                            max={hi}
                            step={(hi - lo) / 200 || 0.01}
                            value={Math.max(lo, Math.min(hi, ctrlVal))}
                            disabled={!canDriveSim}
                            onValueChange={(v) => doSetCtrl(j.actuatorIndex, v)}
                          />
                        )}
                        {saturated && (
                          <Badge size="sm" tone="danger">
                            Torque saturated ({j.effort} N·m limit)
                          </Badge>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">Actuator programs ({programs.length})</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={Plus}
                  disabled={readOnly || !(compiled?.jointMap.some((j) => j.kind !== "fixed"))}
                  disabledReason={editReason ?? "Add movable joint mates in the assembly first"}
                  onClick={openNewProgram}
                >
                  Add
                </Button>
              </div>

              {progDraft && (
                <div className="sim-form-box">
                  <Input
                    size={24}
                    aria-label="Program name"
                    value={progDraft.name}
                    onChange={(e) => setProgDraft({ ...progDraft, name: e.target.value })}
                    placeholder="Program name"
                  />
                  <Select
                    size={24}
                    aria-label="Target joint"
                    value={progDraft.joint}
                    onValueChange={(joint) => setProgDraft({ ...progDraft, joint })}
                    options={(compiled?.jointMap ?? [])
                      .filter((j) => j.kind !== "fixed")
                      .map((j) => ({ value: j.mateId, label: `${j.mateName} (${j.kind})` }))}
                  />
                  <div className="sim-grid-2">
                    <Select
                      size={24}
                      aria-label="Control mode"
                      value={progDraft.mode}
                      onValueChange={(m) => setProgDraft({ ...progDraft, mode: m as SimActuatorMode })}
                      options={[
                        { value: "position", label: "Position" },
                        { value: "velocity", label: "Velocity" },
                        { value: "torque", label: "Torque" },
                      ]}
                    />
                    <Select
                      size={24}
                      aria-label="Waveform"
                      value={progDraft.wave}
                      onValueChange={(w) => setProgDraft({ ...progDraft, wave: w as ProgramDraft["wave"] })}
                      options={[
                        { value: "constant", label: "Constant" },
                        { value: "sine", label: "Sine wave" },
                        { value: "keyframes", label: "Keyframes" },
                      ]}
                    />
                  </div>
                  {progDraft.wave === "constant" && (
                    <NumberInput
                      size={24}
                      aria-label="Setpoint value"
                      value={progDraft.constant}
                      onChange={(_, v) => v != null && setProgDraft({ ...progDraft, constant: v })}
                    />
                  )}
                  {progDraft.wave === "sine" && (
                    <div className="sim-grid-3">
                      <NumberInput
                        size={24}
                        aria-label="Amplitude"
                        value={progDraft.sineAmp}
                        onChange={(_, v) => v != null && setProgDraft({ ...progDraft, sineAmp: v })}
                      />
                      <NumberInput
                        size={24}
                        aria-label="Frequency Hz"
                        unit="Hz"
                        min={0.05}
                        step={0.1}
                        value={progDraft.sineFreq}
                        onChange={(_, v) => v != null && setProgDraft({ ...progDraft, sineFreq: v })}
                      />
                      <NumberInput
                        size={24}
                        aria-label="Offset"
                        value={progDraft.sineOffset}
                        onChange={(_, v) => v != null && setProgDraft({ ...progDraft, sineOffset: v })}
                      />
                    </div>
                  )}
                  {progDraft.wave === "keyframes" && (
                    <Input
                      size={24}
                      aria-label="Keyframes t:value pairs"
                      value={progDraft.keyframesText}
                      onChange={(e) => setProgDraft({ ...progDraft, keyframesText: e.target.value })}
                      placeholder="0:0, 1:45, 2:0"
                    />
                  )}
                  <div className="sim-btn-row">
                    <Button size="sm" variant="primary" onClick={saveProgramDraft}>
                      Save program
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setProgDraft(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {programs.length === 0 && !progDraft ? (
                <p className="sim-muted">Drive joints automatically with sine waves, constant targets, or time keyframes.</p>
              ) : (
                <div className="sim-list">
                  {programs.map((pr) => (
                    <div key={pr.id} className="sim-row-card">
                      <div className="sim-row-top">
                        <span className="sim-row-title">
                          <span className="sim-row-name">{pr.name}</span>
                        </span>
                        <div className="sim-btn-row">
                          <Badge size="sm" tone="neutral">{pr.mode}</Badge>
                          <IconButton
                            size={24}
                            icon={Pencil}
                            label={`Edit ${pr.name}`}
                            {...offWhen(editReason)}
                            onClick={() => openEditProgram(pr)}
                          />
                          <IconButton
                            size={24}
                            icon={Trash2}
                            label={`Delete ${pr.name}`}
                            {...offWhen(editReason)}
                            onClick={() => setEntry(SIM_COLLECTIONS.programs, pr.id, null, `Removed program ${pr.name}`)}
                          />
                        </div>
                      </div>
                      <span className="sim-row-sub">
                        {pr.sine
                          ? `Sine amp ${pr.sine.amp} ${pr.unit ?? ""} @ ${pr.sine.freq_hz} Hz`
                          : pr.keyframes?.length
                            ? `${pr.keyframes.length} keyframes (${pr.unit ?? ""})`
                            : `Constant ${pr.constant ?? 0} ${pr.unit ?? ""}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="sim-section-card">
              <div className="sim-section-head">
                <h3 className="sim-section-title">Telemetry</h3>
                {inspectedRun && (
                  <Button size="sm" variant="ghost" onClick={() => setInspectedRunId(null)}>
                    Show live
                  </Button>
                )}
              </div>
              <SimTelemetryChart
                telemetry={displayedTelemetry}
                effortLimits={effortLimits}
                caption={inspectedRun ? `Saved run (${inspectedRun.duration.toFixed(2)} s)` : "Live stream"}
              />
            </div>

            <div className="sim-section-card">
              <h3 className="sim-section-title">Saved runs ({runs.length})</h3>
              {runs.length === 0 ? (
                <p className="sim-muted">Click Run batch or ask the AI Assistant to run a physics check and save telemetry here.</p>
              ) : (
                <div className="sim-list">
                  {runs.slice(0, 10).map((r) => {
                    const activeRun = inspectedRunId === r.id;
                    const saturatedCount = r.joint_peaks?.filter((j) => j.saturated).length ?? 0;
                    const runStale = Boolean(r.cad_hash && r.cad_hash !== cadHash);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className={`sim-run-btn${activeRun ? " is-active" : ""}`}
                        onClick={() => setInspectedRunId(activeRun ? null : r.id)}
                      >
                        <div className="sim-row-top">
                          <span className="sim-row-title num">
                            {r.duration.toFixed(2)} s · {r.steps} steps
                          </span>
                          <div className="sim-btn-row">
                            {runStale && (
                              <Badge size="sm" tone="warning">
                                CAD updated
                              </Badge>
                            )}
                            <Badge
                              size="sm"
                              tone={r.diverged ? "danger" : r.stability?.tipped_over ? "warning" : "success"}
                              icon={r.diverged || r.stability?.tipped_over ? AlertTriangle : CheckCircle2}
                            >
                              {r.diverged ? "Diverged" : r.stability?.tipped_over ? "Tipped" : "Stable"}
                            </Badge>
                          </div>
                        </div>
                        <span className="sim-row-sub">
                          {r.contacts?.length ?? 0} contact pairs
                          {saturatedCount > 0 ? ` · ${saturatedCount} saturated` : ""}
                          {r.stability ? ` · max tilt ${r.stability.max_base_tilt_deg.toFixed(1)}°` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </TabsContent>

          {/* -------------------------------- COLLAB & PYTHON TAB */}
          <TabsContent value="collab" className="sim-dock-scroll">
            <SimCollabPanel
              mode={mode}
              docId={docId}
              tabId={tabId}
              branch={branch}
              canEdit={!readOnly}
              collab={collab}
              cameraMode={cameraMode}
              onCameraModeChange={setCameraMode}
              onRequestControl={() => session.sendSim?.({ t: "sim_request_control", tab: tabId })}
              onLeaveQueue={() => session.sendSim?.({ t: "sim_leave_queue", tab: tabId })}
              onReleaseControl={() => session.sendSim?.({ t: "sim_release_control", tab: tabId })}
              onStealControl={() => session.sendSim?.({ t: "sim_steal_control", tab: tabId })}
              onMaxSpectatorsChange={(max) => {
                setCollab((prev) => ({ ...prev, maxSpectators: max }));
                session.sendSim?.({ t: "sim_config", tab: tabId, max_spectators: max });
              }}
            />
          </TabsContent>
        </Tabs>
      </div>
    </ResizableDock>
  );

  const canvas = (
    <div className="sim-canvas-wrap">
      <Viewport
        ref={viewportRef}
        bodies={viewBodies}
        hidden={EMPTY_SET}
        selected={selectedViewportIds}
        pickingEnabled={!perturbMode}
        onPick={(hit) => {
          if (perturbMode) return;
          if (!hit?.body) {
            setSelectedBodyName(null);
            return;
          }
          const bName = bodyLookup.bodyNameOfViewportId.get(hit.body);
          if (bName && cadLinks.links.some((l) => l.bodyName === bName)) {
            setSelectedBodyName(bName);
            setDockTab("scene");
          } else {
            setSelectedBodyName(null);
          }
        }}
        navPreset={navPreset}
        theme={theme}
        originPlanes="never"
        showViewControls
        loading={loadingParts}
        onReady={setOverlay}
      />

      {!compiled && !loadingParts && !waitingForInitialParts && (
        <div className="sim-empty-center">
          <EmptyState
            icon={BoxIcon}
            title={assemblyTabs.length ? "Select an assembly or add a prop" : "No assembly in this document yet"}
            description={
              assemblyTabs.length
                ? "Link an Assembly tab in the Scene panel or drop a dynamic prop to start MuJoCo 4.1 physics simulation."
                : "Create an Assembly tab with parts and mates, or add a standalone Scene Prop to test MuJoCo physics."
            }
            primary={
              !readOnly
                ? {
                    label: "Add test cube",
                    icon: Plus,
                    onClick: () => {
                      const d = defaultPropDraft("box");
                      const id = makeLocalId("prop");
                      setEntry(SIM_COLLECTIONS.props, id, { id, ...d, name: "Test Cube 1" }, "Added Test Cube 1");
                    },
                  }
                : undefined
            }
          />
        </div>
      )}

      {(workerState === "loading" || waitingForInitialParts) && (
        <div className="sim-banner" role="status">
          <Spinner size={16} label={waitingForInitialParts ? "Syncing CAD geometry" : "Compiling MuJoCo physics"} />
          <span>
            {waitingForInitialParts
              ? partsProgress && partsProgress.total > 1
                ? `Syncing CAD geometry (${partsProgress.done}/${partsProgress.total})…`
                : "Syncing CAD geometry…"
              : "Compiling MuJoCo 4.1 physics scene…"}
          </span>
        </div>
      )}

      {(workerError || hud.diverged) && (
        <div className="sim-banner sim-banner--danger" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{workerError ?? hud.diagnostic ?? "Simulation diverged"}</span>
          {workerError && /memory|allocate/i.test(workerError) && effectiveConfig.collision_mode !== "box" && !readOnly && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => updateConfig({ collision_mode: "box", unmated_mode: "fixed" }, "Switched simulation to Box collision mode")}
            >
              Switch to Box mode
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={doReset}>
            Reset
          </Button>
        </div>
      )}

      {compiled && (
        <div className="sim-playback-bar" role="region" aria-label={phrase("Simulation playback")}>
          <div className="sim-playback-controls">
            <IconButton
              size={28}
              icon={hud.playing ? Pause : Play}
              label={hud.playing ? "Pause" : "Play"}
              shortcut="P"
              disabled={workerState !== "ready" || !canDriveSim}
              disabledReason={!canDriveSim ? "Spectating another controller" : "Loading MuJoCo physics"}
              onClick={doTogglePlay}
            />
            <IconButton
              size={28}
              icon={StepForward}
              label="Step"
              shortcut="."
              disabled={workerState !== "ready" || !canDriveSim}
              disabledReason={!canDriveSim ? "Spectating another controller" : "Loading MuJoCo physics"}
              onClick={doStep}
            />
            <IconButton
              size={28}
              icon={RotateCcw}
              label="Reset"
              shortcut="R"
              disabled={workerState !== "ready" || !canDriveSim}
              disabledReason={!canDriveSim ? "Spectating another controller" : "Loading MuJoCo physics"}
              onClick={doReset}
            />
          </div>

          <div className="sim-speed-group" role="group" aria-label="Playback speed">
            {SPEED_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                className={`sim-speed-btn${speed === r ? " is-active" : ""}`}
                aria-pressed={speed === r}
                onClick={() => doSetSpeed(r)}
              >
                {`${r}x`}
              </button>
            ))}
          </div>

          <div className="sim-playback-scrubber">
            <Slider
              aria-label="30-second simulation history scrubber"
              min={0}
              max={Math.max(1, hud.historyLen - 1)}
              step={1}
              value={Math.max(0, Math.min(Math.max(0, hud.historyLen - 1), hud.historyIdx))}
              disabled={!canControlLocally || hud.historyLen <= 1}
              onValueChange={(idx) => workerRef.current?.seek(idx)}
            />
          </div>

          <div className="sim-playback-readouts">
            <span className="sim-time-pill num">t = {hud.simTime.toFixed(2)} s</span>
            <Badge size="sm" tone={hud.rtf >= 0.85 || !hud.playing ? "neutral" : "warning"}>
              {`${(hud.playing ? hud.rtf : speed).toFixed(2)}x RTF`}
            </Badge>
            <Badge size="sm" tone={hud.contactCount > 0 ? "accent" : "neutral"} icon={Zap}>
              {hud.contactCount}
            </Badge>
          </div>
        </div>
      )}
      <VoiceLauncher drawing={false} />
      {playOpen && scene && (
        <Suspense fallback={null}>
          <PlayView
            scene={scene}
            config={effectiveConfig}
            props={simProps}
            programs={programs}
            bodies={viewBodies}
            compile={compileForPlay}
            onClose={() => setPlaying(false)}
          />
        </Suspense>
      )}
    </div>
  );

  const statusBar = (
    <StatusBar
      left={
        <>
          <StatusItem
            icon={Activity}
            live
            tone={
              workerState === "error" || hud.diverged
                ? "danger"
                : workerState === "loading"
                  ? "busy"
                  : collab.bridgeConnected
                    ? "accent"
                    : "neutral"
            }
          >
            {collab.bridgeConnected
              ? "Python Bridge Live"
              : workerState === "ready"
                ? "MuJoCo 4.1 WASM ready"
                : workerState === "loading"
                  ? "Loading MuJoCo 4.1…"
                  : workerState === "error"
                    ? "Physics error"
                    : "No scene loaded"}
          </StatusItem>
          {modelMeta && (
            <StatusItem numeric muted>
              {`${Math.max(0, modelMeta.nbody - 1)} bodies · ${modelMeta.joints.length} joints · dt ${(modelMeta.timestep * 1000).toFixed(1)} ms`}
            </StatusItem>
          )}
          {asmTab && (
            loadingParts ? (
              <StatusItem tone="busy" muted>
                {partsProgress && partsProgress.total > 1
                  ? `Syncing CAD (${partsProgress.done}/${partsProgress.total})…`
                  : "Syncing CAD…"}
              </StatusItem>
            ) : cadStale ? (
              <StatusItem
                tone="warning"
                icon={RefreshCw}
                title="CAD geometry, materials, or assembly mates changed since the last saved run. Click to re-run."
                onClick={workerState === "ready" && !batchRunning && canControlLocally ? () => void doRunBatch() : undefined}
              >
                CAD changed — re-run
              </StatusItem>
            ) : (
              <StatusItem tone="success" muted title="MuJoCo physics model is synced with the latest CAD geometry and materials.">
                Synced with CAD
              </StatusItem>
            )
          )}
        </>
      }
      center={
        compiled && compiled.warnings.length > 0 ? (
          <StatusItem tone="warning" icon={AlertTriangle}>
            {`${compiled.warnings.length} compiler warning${compiled.warnings.length === 1 ? "" : "s"}`}
          </StatusItem>
        ) : undefined
      }
      right={<StatusItem muted>Ctrl+Drag any body to pull</StatusItem>}
    />
  );

  return (
    <StudioLayout
      className="sim-studio"
      toolbar={<Toolbar aria-label={phrase("Simulation tools")} persistKey="sim" groups={playOpen ? toolbarGroups.filter((g) => g.id === "scene") : toolbarGroups} />}
      left={leftDock}
      canvas={canvas}
      status={statusBar}
    />
  );
}
