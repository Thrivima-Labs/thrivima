/**
 * Manufacture (CAM) tab, modelled on Fusion 360 Manufacture: a browser of
 * setups and their operations on the left, operation dialogs that preview
 * their toolpaths live, a simulation mode that removes stock with a playback
 * scrubber, a tool library, a post processor and a setup sheet.
 *
 * Toolpaths are never stored. They are regenerated in a worker (gc-cam) from
 * the part, the setup and the operation whenever any of them changes, so they
 * follow the model; an operation remembers what it was accepted from and
 * shows "Changed" when a model change moved its toolpath.
 */
import { phrase } from "../i18n";
import {
  CheckCheck, Copy, EyeOff, FileText, Pause, Sparkles, Pencil, Play, Plus, Redo2, RefreshCw, SkipBack, Square, Trash2, Undo2, Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import type { Color } from "three";
import {
  camData, camJob, camTools, fnv, formatTime, renumber, geometryHash, OP_KINDS, opLabel, orderedSetups, placeSetup, POSTS, sectionLevels, setupOperations, toolpathHash,
  type CamDeviation, type CamHost, type CamOpKind, type CamOperation, type CamOutput, type CamSetup, type CamSimEvent, type CamTool, type CamToolpath, type PlacedSetup, wcsMatrix, modelToWcs,
} from "@graphicad/ai-core";
import type { DocSession } from "../doc/session";
import { orderedTabs, type Op } from "../doc/types";
import { local } from "../kernel/local";
import { openHelp } from "../learn/help";
import { serverRegen } from "../partstudio/serverRegen";
import { download, safeFileName, useExportCommands } from "../tabs/exports";
import { offWhen } from "../tabs/offWhen";
import { useUndoToast } from "../tabs/undoToast";
import {
  Badge, Button, Dialog, EmptyState, friendlyError, IconButton, openContextMenuAt, Panel, ResizableDock, Select, Slider, StatusBar, StatusItem, StudioLayout, toast, Toolbar, Tooltip, useCommands,
  type Command, type IconComponent, type MenuItem, type ToolbarGroup,
} from "../ui";
import { effectiveShortcut } from "../ui/commands/keymap";
import { Viewport, type OverlayContext, type ViewBody, type ViewportHandle } from "../viewport/Viewport";
import type { NavPreset } from "../viewport/navigation";
import type { PickHit } from "../viewport/types";
import { CamLayer, opColors } from "./camLayer";
import { camKernel, type SimInfo } from "./camClient";
import { PostDialog, SetupDialog, ToolLibraryDialog } from "./CamDialogs";
import * as G from "./icons";
import { OpDialog } from "./OpDialog";
import { exactSections, LOCAL_PART_STUDIO, scadMesh, sourceGeometry, type SourceGeometry } from "./partSource";
import { stepSimPlayback } from "./simPlayback";
import { toRegenView } from "../tabs/manufacture/load";
import { readTabState } from "../tabs/scad/tabState";
import { setupSheetHtml } from "./setupSheet";
import { publishVerdictBand, type VerdictCell } from "../shell/verdictBandState";
import { useAgentSurfacePanel } from "../ai/AssistantPanel";
import { camSurface, type CamSurfaceHost } from "../ai/agent/cam/surface";
import { VoiceLauncher } from "../ai/voice/VoiceLauncher";
import "./cam.css";

export interface CamTabProps {
  session: DocSession;
  tabId: string;
  theme: "dark" | "light";
  navPreset: NavPreset;
  mode: "local" | "server";
  docId?: string;
  branch?: string;
}

const OP_ICONS: Record<CamOpKind, IconComponent> = {
  facing: G.CamFacing, adaptive: G.CamAdaptive, pocket: G.CamPocket, contour: G.CamContour, drill: G.CamDrill, chamfer: G.CamChamfer, parallel: G.CamParallel, waterline: G.CamWaterline,
};
const READ_ONLY = "You can view this document but not change it";
const EMPTY = new Set<string>();

type Draft =
  | { kind: "op"; op: CamOperation & { id: string }; isNew: boolean }
  | { kind: "setup"; setup: CamSetup & { id: string }; isNew: boolean };

interface Geo {
  key: string;
  state: "loading" | "ready" | "error";
  error?: string;
  src?: SourceGeometry;
  placed?: PlacedSetup;
  analysis?: CamOutput;
  sections?: { z: number; loops: number[][] }[];
}

interface SimState {
  info: SimInfo;
  index: number;
  playing: boolean;
  speed: number;
  time: number;
  events: CamSimEvent[];
  deviation: CamDeviation | null;
  busy: boolean;
  /** Moves per toolpath, to show where each starts on the scrubber. */
  starts: number[];
  /** Snapshot of the simulated toolpaths, decoupled from live regeneration. */
  tps: CamToolpath[];
  /** Snapshot of operation names matching `tps` for the legend and event list. */
  opNames: string[];
  /** Snapshot of total duration across `tps`. */
  totalTime: number;
}

/** Cell size for playback: fine enough to see a chamfer, small enough to redraw smoothly. */
const simCell = (p: PlacedSetup) => Math.max(0.1, Math.sqrt(((p.stock.max[0] - p.stock.min[0]) * (p.stock.max[1] - p.stock.min[1])) / 160000));
/** Cell size for comparing with the part: walls are only known to half a cell. */
const checkCell = (p: PlacedSetup) => Math.max(0.05, Math.sqrt(((p.stock.max[0] - p.stock.min[0]) * (p.stock.max[1] - p.stock.min[1])) / 1500000));

export function CamStudio({ session, tabId, theme, navPreset, mode, docId, branch }: CamTabProps) {
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const doc = session.doc();
  const tab = doc.tabs[tabId];
  const data = useMemo(() => camData((tab?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections), [tab]);
  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  const roReason = readOnly ? READ_ONLY : null;
  const regen = useMemo(() => (mode === "server" && docId ? serverRegen(docId, branch ?? "main") : null), [mode, docId, branch]);
  const setups = orderedSetups(data);
  const undoToast = useUndoToast();

  const [lib, setLib] = useState<{ tools: Record<string, CamTool>; materials: { id: string; name: string }[] } | null>(null);
  useEffect(() => {
    camKernel.library().then(setLib, (e) => toast({ tone: "danger", title: "The CAM kernel did not load", description: friendlyError(e) }));
  }, []);

  const [selSetup, setSelSetup] = useState<string | null>(null);
  const [selOp, setSelOp] = useState<string | null>(null);
  const setupId = selSetup && data.setups[selSetup] ? selSetup : (selOp && data.operations[selOp]?.setup) || setups[0]?.id || null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const activeSetupId = draft?.kind === "setup" ? draft.setup.id : draft?.kind === "op" ? draft.op.setup : setupId;
  const activeSetup: (CamSetup & { id: string }) | null = draft?.kind === "setup" ? draft.setup : activeSetupId ? data.setups[activeSetupId] ?? null : null;
  const [picking, setPicking] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [postOpen, setPostOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  const apply = useCallback((ops: Op[]) => !readOnly && ops.length > 0 && session.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }), [readOnly, session]);
  const entryOp = (collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab: tabId, collection, id, value } as Op);
  const newId = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

  // ---------------------------------------------------------------- the part, placed in the setup
  const sourceTab = activeSetup ? doc.tabs[activeSetup.source.tab] : undefined;
  const scadOverrides = sourceTab?.kind.type === "scad" ? readTabState(session, sourceTab.id).overrides : undefined;
  const sourceKey = activeSetup && sourceTab
    ? `${sourceTab.id}:${fnv([JSON.stringify(sourceTab.kind), JSON.stringify(doc.variables ?? {}), JSON.stringify(scadOverrides ?? {})])}:${activeSetup.source.part ?? ""}:${activeSetup.source.configuration ?? ""}`
    : "";
  const placeKey = activeSetup ? `${sourceKey}|${JSON.stringify({ wcs: activeSetup.wcs, stock: activeSetup.stock })}` : "";
  const [geo, setGeo] = useState<Geo | null>(null);
  const srcCache = useRef<{ key: string; src: SourceGeometry } | null>(null);
  useEffect(() => {
    if (!activeSetup || !placeKey) {
      setGeo(null);
      return;
    }
    let live = true;
    setGeo((g) => (g?.key === placeKey ? g : { key: placeKey, state: "loading", src: g?.src, placed: g?.placed, analysis: g?.analysis }));
    (async () => {
      const src = srcCache.current?.key === sourceKey ? srcCache.current.src : await sourceGeometry(doc, activeSetup, regen, scadOverrides);
      srcCache.current = { key: sourceKey, src };
      const placed = placeSetup(activeSetup, src.geometry);
      const analysis = await camKernel.analyze(placed.positions, placed.indices);
      let sections: { z: number; loops: number[][] }[] = [];
      if (src.exact && docId && mode === "server") {
        try {
          sections = await exactSections(docId, branch ?? "main", {
            tab: activeSetup.source.tab, part: src.body.id, configuration: activeSetup.source.configuration,
            wcs: { origin: placed.wcs.origin, x: placed.wcs.x, z: placed.wcs.z }, levels: sectionLevels(placed.part, analysis.levels.map((l) => l[0])),
          });
        } catch {
          // Mesh sections still work; the status bar says which are in use.
          sections = [];
        }
      }
      if (live) setGeo({ key: placeKey, state: "ready", src, placed, analysis, sections });
    })().catch((e) => live && setGeo({ key: placeKey, state: "error", error: friendlyError(e) }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey]);
  const placed = geo?.state === "ready" ? geo.placed : undefined;
  const geoHash = useMemo(() => (placed ? geometryHash(placed) : null), [placed]);

  // ---------------------------------------------------------------- toolpaths (worker, debounced)
  const ops = activeSetupId ? setupOperations(data, activeSetupId) : [];
  const toolsFor = useCallback((id: string): CamTool | undefined => data.tools[id] ?? lib?.tools[id], [data.tools, lib]);
  const jobKey = placed && activeSetupId && lib ? `${geo!.key}|${JSON.stringify(ops.map(({ generated: _g, name: _n, ...o }) => o))}|${JSON.stringify(ops.map((o) => toolsFor(o.tool)))}|${JSON.stringify(data.setups[activeSetupId] ?? null)}` : "";
  const [result, setResult] = useState<{ key: string; out: CamOutput; ms: number } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [regenTick, setRegenTick] = useState(0);
  useEffect(() => {
    if (!jobKey || !placed || !activeSetupId) {
      setGenerating(false);
      setResult(null);
      setGenError(null);
      return;
    }
    let live = true;
    setGenerating(true);
    const t = setTimeout(async () => {
      const t0 = performance.now();
      try {
        const job = camJob(data, activeSetupId, placed, { sections: geo?.sections, library: lib?.tools });
        const out = await camKernel.generate(job, placed.positions, placed.indices);
        if (!live) return;
        if (out.error) throw new Error(out.error);
        setResult({ key: jobKey, out, ms: performance.now() - t0 });
        setGenError(null);
      } catch (e) {
        if (live) setGenError(friendlyError(e));
      } finally {
        if (live) setGenerating(false);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobKey, regenTick]);
  const paths: Record<string, CamToolpath> = useMemo(() => Object.fromEntries((result?.out.toolpaths ?? []).map((t) => [t.op, t])), [result]);
  const stale = !!result && result.key !== jobKey;

  // An operation's badge: out of date (the part moved and it is regenerating), changed (its toolpath differs from the one accepted).
  const opState = (o: CamOperation & { id: string }): { outOfDate: boolean; changed: boolean } => {
    const tp = paths[o.id];
    const outOfDate = !!o.generated && !!geoHash && o.generated.geometry !== geoHash && (generating || stale);
    const changed = !!o.generated && !!tp && !stale && !generating && o.generated.toolpath !== toolpathHash(tp);
    return { outOfDate, changed };
  };
  const changedOps = ops.filter((o) => opState(o).changed);
  const acceptChanges = () => {
    if (!geoHash) return;
    apply(changedOps.map((o) => entryOp("operations", o.id, { ...strip(o), generated: { geometry: geoHash, toolpath: toolpathHash(paths[o.id]), at: Date.now() } })));
  };

  // ---------------------------------------------------------------- live preview of the operation being edited
  const [preview, setPreview] = useState<{ key: string; tp: CamToolpath | null; error?: string; ms: number } | null>(null);
  const draftOp = draft?.kind === "op" ? draft.op : null;
  const previewKey = draftOp && placed ? `${geo!.key}|${JSON.stringify(draftOp)}|${JSON.stringify(toolsFor(draftOp.tool))}` : "";
  useEffect(() => {
    if (!previewKey || !draftOp || !placed || !activeSetupId) {
      setPreview(null);
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      const t0 = performance.now();
      try {
        const d2 = { ...data, operations: { ...data.operations, [draftOp.id]: draftOp }, tools: { ...data.tools } };
        const t2 = toolsFor(draftOp.tool);
        if (t2 && !data.tools[draftOp.tool]) d2.tools[draftOp.tool] = { ...t2, id: draftOp.tool };
        const job = camJob(d2, activeSetupId, placed, { sections: geo?.sections, library: lib?.tools, only: [draftOp.id] });
        const out = await camKernel.generate(job, placed.positions, placed.indices);
        if (!live) return;
        if (out.error) throw new Error(out.error);
        setPreview({ key: previewKey, tp: out.toolpaths.find((x) => x.op === draftOp.id) ?? null, ms: performance.now() - t0 });
      } catch (e) {
        if (live) setPreview({ key: previewKey, tp: null, error: friendlyError(e), ms: 0 });
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  // ---------------------------------------------------------------- viewport and overlay
  const viewport = useRef<ViewportHandle>(null);
  const [overlay, setOverlay] = useState<OverlayContext | null>(null);
  const layer = useRef<CamLayer | null>(null);
  useEffect(() => {
    if (!overlay) return;
    layer.current = new CamLayer(overlay);
    return () => {
      layer.current?.dispose();
      layer.current = null;
    };
  }, [overlay]);
  const bodies: ViewBody[] = useMemo(() => {
    const b = geo?.src?.body;
    if (!b) return [];
    return [{ id: b.id, name: b.name, positions: b.positions, indices: b.indices, normals: b.normals, faces: b.faces, edges: b.edges, appearance: { preset: "aluminium-6061" }, kind: "solid" }];
  }, [geo?.src]);
  const hidden = useMemo(() => (simulating && bodies[0] ? new Set([bodies[0].id]) : EMPTY), [simulating, bodies]);
  const [sim, setSim] = useState<SimState | null>(null);
  const simRef = useRef<SimState | null>(null);
  simRef.current = sim;
  const colors = useRef<Color[]>([]);
  useEffect(() => {
    colors.current = opColors();
  }, [theme]);

  useEffect(() => {
    const l = layer.current;
    if (!l) return;
    l.setFrame(placed ? wcsMatrix(placed.wcs) : null);
    l.setStock(placed?.stock ?? null, !simulating);
    if (simulating && sim) {
      const tpList = sim.tps;
      const cur = sim.starts.findIndex((s, i) => sim.index >= s && (i + 1 >= sim.starts.length || sim.index < sim.starts[i + 1]));
      l.setToolpaths(cur >= 0 && tpList[cur] ? [{ op: tpList[cur].op, moves: tpList[cur].moves, dim: false, upTo: sim.index - sim.starts[cur] }] : []);
      return;
    }
    l.setSim(null);
    l.setTool(null);
    if (draftOp) {
      const tp = preview?.key === previewKey ? preview.tp : null;
      l.setToolpaths([...ops.filter((o) => o.id !== draftOp.id && paths[o.id] && !o.suppressed).map((o) => ({ op: o.id, moves: paths[o.id].moves, dim: true })), ...(tp ? [{ op: `draft:${draftOp.id}`, moves: tp.moves, dim: false }] : [])]);
    } else {
      l.setToolpaths(ops.filter((o) => paths[o.id] && !o.suppressed).map((o) => ({ op: o.id, moves: paths[o.id].moves, dim: !!selOp && selOp !== o.id })));
    }
    const marks = (selOp && paths[selOp] ? [paths[selOp]] : Object.values(paths)).flatMap((t) => t.warnings.filter((w) => (w.code === "gouge" || w.code === "collision" || w.code === "holder" || w.code === "rapid") && w.at).map((w) => w.at as [number, number, number]));
    l.setMarkers(marks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay, placed, paths, selOp, draftOp, preview, simulating, sim, theme]);

  // ---------------------------------------------------------------- simulation
  const simGenRef = useRef(0);
  const seekBusy = useRef(false);
  const want = useRef<{ index: number; gen: number } | null>(null);
  const seek = useCallback(async (index: number, gen = simGenRef.current) => {
    if (simGenRef.current !== gen) return;
    want.current = { index, gen };
    if (seekBusy.current) return;
    seekBusy.current = true;
    try {
      while (want.current != null) {
        const req = want.current;
        want.current = null;
        if (simGenRef.current !== req.gen) break;
        const f = await camKernel.simSeek(req.index, activeSetup?.machine?.rapid_rate ?? 5000);
        if (simGenRef.current !== req.gen) break;
        setSim((s) => {
          if (!s || simGenRef.current !== req.gen) return s;
          layer.current?.setSim(s.info, f.heights, f.ops, colors.current);
          const tp = f.frame.toolpath != null ? s.tps[f.frame.toolpath] : undefined;
          layer.current?.setTool(f.frame.pos, tp ? toolsFor(tp.tool) : undefined);
          return { ...s, index: f.frame.done, time: f.frame.time, events: f.frame.events };
        });
      }
    } finally {
      seekBusy.current = false;
    }
  }, [activeSetup?.machine?.rapid_rate, toolsFor]);
  const startSim = useCallback(async () => {
    if (!placed || !result) return;
    const activeOps = ops.filter((o) => !o.suppressed && paths[o.id]);
    const tps = activeOps.map((o) => paths[o.id]);
    if (!tps.length) return;
    const opNames = activeOps.map((o) => o.name);
    const totalTime = tps.reduce((t, p) => t + p.stats.time, 0);
    const tools = Object.fromEntries(tps.map((t) => [t.tool, toolsFor(t.tool)!]).filter((x) => x[1]));
    const gen = ++simGenRef.current;
    want.current = null;
    setSimulating(true);
    setDraft(null);
    try {
      const info = await camKernel.simNew({ stock: placed.stock, toolpaths: tps, tools, cell: simCell(placed) }, placed.positions, placed.indices);
      if (simGenRef.current !== gen) return;
      const starts: number[] = [];
      let acc = 0;
      for (const t of tps) {
        starts.push(acc);
        acc += t.moves.length;
      }
      setSim({ info, index: 0, playing: false, speed: 20, time: 0, events: [], deviation: null, busy: false, starts, tps, opNames, totalTime });
      await seek(0, gen);
    } catch (e) {
      if (simGenRef.current !== gen) return;
      setSimulating(false);
      setSim(null);
      toast({ tone: "danger", title: "The simulation did not start", description: friendlyError(e) });
    }
  }, [placed, result, ops, paths, toolsFor, seek]);
  const stopSim = useCallback(() => {
    simGenRef.current += 1;
    want.current = null;
    setSimulating(false);
    setSim(null);
    layer.current?.setSim(null);
    layer.current?.setTool(null);
  }, []);
  const togglePlay = useCallback(() => {
    const cur = simRef.current;
    if (!cur) return;
    const restart = !cur.playing && cur.index >= cur.info.total;
    setSim((x) => (x ? { ...x, playing: !x.playing, index: restart ? 0 : x.index } : x));
    if (restart) void seek(0);
  }, [seek]);
  // Invalidate and stop any active simulation whenever the active setup, toolpath job, or draft dialog changes.
  const simGuardRef = useRef({ activeSetupId, jobKey });
  useEffect(() => {
    const prev = simGuardRef.current;
    const changed = prev.activeSetupId !== activeSetupId || prev.jobKey !== jobKey;
    simGuardRef.current = { activeSetupId, jobKey };
    if (simulating && (changed || !!draft)) stopSim();
  }, [activeSetupId, jobKey, draft, simulating, stopSim]);
  // Playback: elapsed-time float move accumulator proportional to speed, without queuing overlapping seeks.
  useEffect(() => {
    if (!sim?.playing) return;
    let raf = 0;
    let last = performance.now();
    let accum = 0;
    const gen = simGenRef.current;
    const tick = (now: number) => {
      const s = simRef.current;
      if (!s || !s.playing || simGenRef.current !== gen) return;
      const dt = (now - last) / 1000;
      last = now;
      const step = stepSimPlayback(s.index, s.info.total, s.speed, dt, accum, seekBusy.current);
      accum = step.accum;
      if (step.nextIndex != null) void seek(step.nextIndex, gen);
      if (step.done) {
        setSim((cur) => (cur ? { ...cur, playing: false } : cur));
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sim?.playing, seek]);
  const compare = async () => {
    if (!sim || !placed) return;
    const gen = simGenRef.current;
    const tps = sim.tps;
    const total = sim.info.total;
    setSim((s) => (s ? { ...s, busy: true, playing: false } : s));
    try {
      // A finer grid than playback's, then playback's grid again where it was.
      const tools = Object.fromEntries(tps.map((t) => [t.tool, toolsFor(t.tool)!]).filter((x) => x[1]));
      const r = await camKernel.simulate({ stock: placed.stock, toolpaths: tps, tools, cell: checkCell(placed) }, placed.positions, placed.indices, 0.05);
      if (simGenRef.current !== gen) return;
      await camKernel.simNew({ stock: placed.stock, toolpaths: tps, tools, cell: simCell(placed) }, placed.positions, placed.indices);
      if (simGenRef.current !== gen) return;
      await seek(total, gen);
      if (simGenRef.current !== gen) return;
      const d = r.deviation;
      setSim((s) => (s ? { ...s, deviation: d, busy: false } : s));
    } catch (e) {
      if (simGenRef.current !== gen) return;
      setSim((s) => (s ? { ...s, busy: false } : s));
      toast({ tone: "danger", title: "Could not compare with the part", description: friendlyError(e) });
    }
  };

  // ---------------------------------------------------------------- picks
  const onPick = (hit: PickHit | null) => {
    if (!picking || !draft || !hit || !placed) return;
    if (draft.kind === "setup") {
      const face = geo?.src?.geometry.faces?.find((f) => f.ref === hit.ref);
      if (face?.type === "plane") setDraft({ ...draft, setup: { ...draft.setup, wcs: { ...draft.setup.wcs, z_face: face.ref } } });
      else toast({ title: "Pick a flat face", description: "The tool axis points out of a flat face." });
      setPicking(false);
      return;
    }
    const w = modelToWcs(placed.wcs, hit.point);
    const pt: [number, number] = [Math.round(w[0] * 1000) / 1000, Math.round(w[1] * 1000) / 1000];
    const geom = draft.op.geometry ?? [];
    setDraft({ ...draft, op: { ...draft.op, geometry: draft.op.kind === "drill" || draft.op.kind === "chamfer" || draft.op.kind === "contour" ? [...geom.filter((s) => s.type !== "silhouette" || draft.op.kind !== "drill"), { type: "point", point: pt }] : [{ type: "point", point: pt }] } });
  };

  // ---------------------------------------------------------------- edits
  const toolChoices = useMemo(() => {
    const own = Object.values(data.tools).map((t) => ({ id: t.id, tool: t as CamTool, library: false }));
    const libRows = Object.entries(lib?.tools ?? {}).filter(([id]) => !data.tools[id]).map(([id, tool]) => ({ id, tool, library: true }));
    return [...own, ...libRows];
  }, [data.tools, lib]);

  /** The usual tool for an operation: one the document already has of the right kind and size, else the starter library's. */
  const defaultTool = (kind: CamOpKind): string => {
    const pref: Record<CamOpKind, string> = { facing: "std-face-25", adaptive: "std-flat-6", pocket: "std-flat-6", contour: "std-flat-6", drill: "std-drill-34", chamfer: "std-chamfer-6", parallel: "std-ball-6", waterline: "std-ball-6" };
    const want = lib?.tools[pref[kind]];
    if (data.tools[pref[kind]]) return pref[kind];
    const own = want && Object.values(data.tools).find((t) => t.kind === want.kind && Math.abs(t.diameter - want.diameter) < 1e-6);
    return own ? own.id : pref[kind];
  };

  const newOp = async (kind: CamOpKind, targetSetupId: string | null = activeSetupId) => {
    if (!targetSetupId) return;
    const tool = defaultTool(kind);
    const t = toolsFor(tool);
    const setup = data.setups[targetSetupId];
    // Adaptive clearing runs at a light stepover, so its feed and depth come from a 10 % engagement.
    const ae = kind === "adaptive" && t ? t.diameter * 0.1 : undefined;
    const f = t ? await camKernel.feeds({ material: setup?.material ?? "aluminium-6061", tool: t, stepover: ae, max_rpm: setup?.machine?.max_rpm, adaptive: kind === "adaptive" }).catch(() => null) : null;
    const feeds = f && !("error" in f) ? f : null;
    const existing = setupOperations(data, targetSetupId);
    const op: CamOperation & { id: string } = {
      id: newId("op"),
      name: `${opLabel(kind)} ${existing.filter((o) => o.kind === kind).length + 1}`,
      setup: targetSetupId,
      order: local.orderKeyBetween(existing.at(-1)?.order ?? null, null),
      kind,
      tool,
      rpm: feeds?.rpm ?? 10000,
      feed: feeds?.feed ?? 800,
      plunge_feed: feeds?.plunge_feed ?? 250,
      coolant: "off",
      geometry: kind === "contour" || kind === "chamfer" ? [{ type: "silhouette" }] : [],
      ...(kind === "adaptive" ? { stepdown: feeds?.stepdown, stepover: feeds?.stepover } : {}),
      ...(kind === "pocket" ? { stepdown: Math.round((t?.diameter ?? 6) * 0.3 * 10) / 10, stepover: Math.round((t?.diameter ?? 6) * 0.45 * 10) / 10 } : {}),
      ...(kind === "contour" ? { stepdown: feeds?.stepdown, lead_radius: 1 } : {}),
      ...(kind === "facing" ? { stepdown: 1 } : {}),
      ...(kind === "parallel" ? { stepover: Math.round((t?.diameter ?? 6) * 0.08 * 100) / 100 } : {}),
      ...(kind === "chamfer" ? { chamfer_width: 0.5, tip_offset: 0.2 } : {}),
    };
    setSelSetup(targetSetupId);
    setSelOp(null);
    setDraft({ kind: "op", op, isNew: true });
    setPicking(kind !== "facing" && kind !== "parallel" && kind !== "waterline" && kind !== "contour" && kind !== "chamfer" && kind !== "drill");
  };
  const editOp = (id: string) => {
    const o = data.operations[id];
    if (!o) return;
    setSelSetup(o.setup);
    setSelOp(id);
    setDraft({ kind: "op", op: { ...o }, isNew: false });
    setPicking(false);
  };
  const commitDraft = () => {
    if (!draft) return;
    if (draft.kind === "op") {
      const o = draft.op;
      if (!data.setups[o.setup]) {
        setDraft(null);
        setPicking(false);
        return;
      }
      const tp = preview?.key === previewKey ? preview.tp : null;
      const ops2: Op[] = [];
      if (!data.tools[o.tool] && lib?.tools[o.tool]) ops2.push(entryOp("tools", o.tool, lib.tools[o.tool]));
      ops2.push(entryOp("operations", o.id, { ...strip(o), ...(tp && geoHash ? { generated: { geometry: geoHash, toolpath: toolpathHash(tp), at: Date.now() } } : {}) }));
      apply(ops2);
      setSelOp(o.id);
    } else {
      apply([entryOp("setups", draft.setup.id, strip(draft.setup))]);
      setSelSetup(draft.setup.id);
    }
    setDraft(null);
    setPicking(false);
  };
  const newSetup = () => {
    const sources = orderedTabs(doc).filter((t) => t.kind.type === "scad" || (t.kind.type === "part_studio" && mode === "server"));
    const first = sources.find((t) => t.kind.type === "part_studio") ?? sources[0];
    const setup: CamSetup & { id: string } = {
      id: newId("setup"),
      name: `Setup ${setups.length + 1}`,
      order: local.orderKeyBetween(setups.at(-1)?.order ?? null, null),
      source: { tab: first?.id ?? "", part: null },
      wcs: { origin: "stock_top_center" },
      stock: { mode: "relative", shape: "box", offsets: { side: 2, top: 1, bottom: 0 } },
      material: "aluminium-6061",
      post: "grbl",
      program: 1001,
      work_offset: 54,
      clearance: 10,
      retract: 2,
    };
    setDraft({ kind: "setup", setup, isNew: true });
    setPicking(false);
  };
  const deleteOp = (id: string) => {
    const o = data.operations[id];
    if (!o || readOnly) return;
    apply([entryOp("operations", id, null)]);
    if (selOp === id) setSelOp(null);
    setDraft((d) => (d?.kind === "op" && d.op.id === id ? null : d));
    if (draft?.kind === "op" && draft.op.id === id) setPicking(false);
    undoToast(`Deleted ${o.name}`, () => session.undo());
  };
  const deleteSetup = (id: string) => {
    const s = data.setups[id];
    if (!s || readOnly) return;
    apply([entryOp("setups", id, null), ...setupOperations(data, id).map((o) => entryOp("operations", o.id, null))]);
    if (selSetup === id) setSelSetup(null);
    if (selOp && data.operations[selOp]?.setup === id) setSelOp(null);
    setDraft((d) => {
      if (!d) return d;
      if (d.kind === "setup" && d.setup.id === id) return null;
      if (d.kind === "op" && d.op.setup === id) return null;
      return d;
    });
    if ((draft?.kind === "setup" && draft.setup.id === id) || (draft?.kind === "op" && draft.op.setup === id)) {
      setPicking(false);
    }
    undoToast(`Deleted ${s.name} and its operations`, () => session.undo());
  };
  const duplicateOp = (id: string) => {
    const o = data.operations[id];
    if (!o) return;
    const list = setupOperations(data, o.setup);
    const i = list.findIndex((x) => x.id === id);
    const nid = newId("op");
    apply([entryOp("operations", nid, { ...strip(o), name: `${o.name} copy`, order: local.orderKeyBetween(o.order, list[i + 1]?.order ?? null), generated: null })]);
    setSelOp(nid);
  };
  const setSuppressed = (id: string, on: boolean) => {
    const o = data.operations[id];
    if (o) apply([entryOp("operations", id, { ...strip(o), suppressed: on })]);
  };
  /** Move an operation before `beforeId` (null: to the end) of `setup`. */
  const moveOp = (id: string, setup: string, beforeId: string | null) => {
    const o = data.operations[id];
    if (!o || readOnly) return;
    const list = setupOperations(data, setup).filter((x) => x.id !== id);
    const i = beforeId ? list.findIndex((x) => x.id === beforeId) : list.length;
    const order = local.orderKeyBetween(list[i - 1]?.order ?? null, list[i]?.order ?? null);
    apply([entryOp("operations", id, { ...strip(o), setup, order })]);
  };
  const nudge = (id: string, dir: -1 | 1) => {
    const o = data.operations[id];
    if (!o) return;
    const list = setupOperations(data, o.setup);
    const i = list.findIndex((x) => x.id === id);
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    moveOp(id, o.setup, dir < 0 ? list[j].id : list[j + 1]?.id ?? null);
  };
  const calculate = async () => {
    if (draft?.kind !== "op") return;
    const opId = draft.op.id;
    const t = toolsFor(draft.op.tool);
    const s = data.setups[draft.op.setup];
    if (!t) return;
    try {
      const f = await camKernel.feeds({
        material: s?.material ?? "aluminium-6061",
        tool: t,
        stepover: Number(draft.op.stepover ?? 0) || undefined,
        max_rpm: s?.machine?.max_rpm,
        adaptive: draft.op.kind === "adaptive",
      });
      if ("error" in f) return toast({ tone: "danger", title: "No feeds for this material", description: f.error });
      setDraft((d) => (d?.kind === "op" && d.op.id === opId ? { ...d, op: { ...d.op, rpm: f.rpm, feed: f.feed, plunge_feed: f.plunge_feed } } : d));
      toast({ title: `${f.rpm} rpm, ${f.feed} mm/min`, description: f.note || "From the material's cutting speed and the tool's chip load" });
    } catch (e) {
      toast({ tone: "danger", title: "Could not calculate feeds and speeds", description: friendlyError(e) });
    }
  };

  // ---------------------------------------------------------------- post and setup sheet
  const [postId, setPostId] = useState<string>("grbl");
  useEffect(() => {
    if (activeSetup?.post) setPostId(activeSetup.post);
  }, [activeSetup?.post]);
  const [units, setUnits] = useState<"mm" | "inch">("mm");
  const [posted, setPosted] = useState<{ text: string; lines: number; warnings: string[]; file: string } | { error: string } | null>(null);
  const [posting, setPosting] = useState(false);
  const [check, setCheck] = useState<Parameters<typeof PostDialog>[0]["check"]>({ state: "idle" });
  const activeTps = ops.filter((o) => !o.suppressed && paths[o.id]).map((o) => paths[o.id]);
  const postReason = roReason && false ? roReason : !activeSetup ? "Add a setup first" : !placed ? geo?.error ?? "The part is still loading" : !activeTps.length ? "Add an operation first" : stale || generating ? "Toolpaths are being regenerated" : null;
  const runPost = useCallback(async () => {
    if (!activeSetup || !placed) return;
    setPosting(true);
    setCheck({ state: "idle" });
    try {
      const saved = data.posts[postId];
      const spec = saved ? (({ id: _i, name: _n, ...rest }) => rest)(saved) : { base: postId };
      const tools = Object.fromEntries(activeTps.map((t) => [t.tool, toolsFor(t.tool)!]).filter((x) => x[1]));
      const program = {
        name: activeSetup.name, number: activeSetup.program ?? 1001, units, work_offset: activeSetup.work_offset ?? 54, toolpaths: activeTps, tools,
        comment: `${tab?.name ?? "Manufacture"} / ${activeSetup.name}`, safe_z: placed.stock.max[2] + (activeSetup.clearance ?? 10),
        op_names: Object.fromEntries(ops.map((o) => [o.id, o.name])),
      };
      const out = await camKernel.post(spec, program) as { text: string; lines: number; warnings: string[]; extension?: string };
      const ext = out.extension ?? POSTS.find((p) => p.id === (saved?.base ?? postId))?.extension ?? "nc";
      setPosted({ ...out, file: `${safeFileName(`${activeSetup.name}`, "program")}.${ext}` });
    } catch (e) {
      setPosted({ error: friendlyError(e) });
    } finally {
      setPosting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSetup, placed, postId, units, result, data.posts]);
  useEffect(() => {
    if (postOpen) void runPost();
  }, [postOpen, runPost]);
  const checkProgram = async () => {
    if (!posted || "error" in posted || !placed || !activeTps.length) return;
    stopSim();
    setCheck({ state: "working" });
    try {
      const parsed = await camKernel.parseGcode(posted.text);
      const byNumber = new Map(activeTps.map((t) => [t.tool_number, t.tool]));
      const fallbackTool = activeTps[0].tool;
      const toolpaths: CamToolpath[] = parsed.segments.filter((s) => s.moves.length).map((s, i) => ({ op: `seg${i}`, tool: byNumber.get(s.tool) ?? fallbackTool, tool_number: s.tool, rpm: s.rpm, coolant: "off", moves: s.moves, warnings: [], stats: { cut_length: 0, rapid_length: 0, time: 0, moves: s.moves.length, min_z: 0, max_z: 0 }, ms: 0 }));
      const tools = Object.fromEntries(activeTps.map((t) => [t.tool, toolsFor(t.tool)!]).filter((x) => x[1]));
      const r = await camKernel.simulate({ stock: placed.stock, toolpaths, tools, cell: checkCell(placed) }, placed.positions, placed.indices, 0.05);
      setCheck({ state: "done", deviation: r.deviation, events: r.events.length, moves: r.total });
    } catch (e) {
      setCheck({ state: "error", error: friendlyError(e) });
    }
  };
  const [sheet, setSheet] = useState<{ html: string; name: string } | null>(null);
  const openSheet = async (targetSetupId: string | null = activeSetupId) => {
    const targetSetup = targetSetupId ? (draft?.kind === "setup" && draft.setup.id === targetSetupId ? draft.setup : data.setups[targetSetupId] ?? null) : null;
    if (!targetSetup || !targetSetupId) return;
    let targetPlaced: PlacedSetup;
    try {
      if (targetSetupId === activeSetupId && placed) {
        targetPlaced = placed;
      } else {
        const targetTab = doc.tabs[targetSetup.source.tab];
        const targetOverrides = targetTab?.kind.type === "scad" ? readTabState(session, targetTab.id).overrides : undefined;
        const src = await sourceGeometry(doc, targetSetup, regen, targetOverrides);
        targetPlaced = placeSetup(targetSetup, src.geometry);
      }
    } catch (e) {
      toast({ tone: "danger", title: "Could not open setup sheet", description: friendlyError(e) });
      return;
    }
    let image: string | undefined;
    try {
      const blob = await viewport.current?.captureThumbnail(640, 400);
      if (blob) image = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.readAsDataURL(blob);
      });
    } catch {
      image = undefined;
    }
    const targetOps = setupOperations(data, targetSetupId);
    const targetPaths = targetSetupId === activeSetupId ? paths : {};
    const targetPost = targetSetup.post ?? postId;
    const tools = Object.fromEntries(targetOps.map((o) => [o.tool, toolsFor(o.tool)!]).filter((x) => x[1]));
    setSheet({
      name: `${targetSetup.name} sheet`,
      html: setupSheetHtml({
        document: doc.name, tab: tab?.name ?? "Manufacture", setup: targetSetup, material: lib?.materials.find((m) => m.id === targetSetup.material)?.name ?? targetSetup.material ?? "",
        stock: targetPlaced.stock, part: targetPlaced.part, operations: targetOps, tools, toolpaths: targetPaths, cycleTime: targetSetupId === activeSetupId ? (result?.out.cycle_time ?? 0) : 0,
        post: POSTS.find((p) => p.id === (data.posts[targetPost]?.base ?? targetPost))?.name ?? targetPost, image, date: new Date(),
      }),
    });
    setSheetOpen(true);
  };

  // ---------------------------------------------------------------- auto program (ai-core auto_program)
  const [autoBusy, setAutoBusy] = useState(false);
  /** The agents' CAM tools on this tab: the same auto_program the Assistant and the MCP server run. */
  const camHost = (): CamHost => ({
    doc: () => session.doc() as never,
    async apply(op) {
      return session.apply(op as Op) ? { ok: true } : { ok: false, error: "The change was not applied" };
    },
    orderKeyBetween: (a, b) => local.orderKeyBetween(a, b),
    newId,
    async regenTab(t, configuration) {
      if (!regen) return null;
      const r = await regen.regen(session.doc(), t, null, configuration ?? null);
      return r.offline ? null : toRegenView(r);
    },
    cam: camKernel,
    scadMesh: async (t) => {
      const k = session.doc().tabs[t]?.kind;
      return k?.type === "scad" ? scadMesh(k.source, readTabState(session, t).overrides) : null;
    },
    ...(mode === "server" && docId ? { camSections: (req: Parameters<typeof exactSections>[2]) => exactSections(docId, branch ?? "main", req) } : {}),
  });
  const autoProgram = async () => {
    if (!activeSetupId || readOnly) return;
    setAutoBusy(true);
    try {
      const tool = camTools(camHost()).find((t) => t.name === "auto_program")!;
      const r = (await tool.run({ tab: tabId, setup: activeSetupId })) as Record<string, unknown> & { ok: boolean; error?: string; summary?: string; review?: string[]; warnings?: string[]; holes_not_programmed?: string[] };
      if (!r.ok) {
        toast({ tone: "danger", title: "Auto program did not finish", description: r.error });
        return;
      }
      setRegenTick((n) => n + 1);
      const notes = [...(r.warnings ?? []), ...(r.holes_not_programmed ?? []).map((h) => `Not programmed: ${h}`), ...(r.review ?? [])];
      undoToast(r.summary ?? "Programmed the setup", () => session.undo(), notes.length ? notes.slice(0, 4).join("\n") : "Review the toolpaths, then simulate and post.");
    } catch (e) {
      toast({ tone: "danger", title: "Auto program did not finish", description: friendlyError(e) });
    } finally {
      setAutoBusy(false);
    }
  };

  // ---------------------------------------------------------------- commands (C4)
  const noSetup = !activeSetupId ? "Add a setup first: it says which part to machine and where the stock is" : null;
  const partReason = geo?.state === "error" ? geo.error ?? "The part could not be loaded" : null;
  const opReason = (k: CamOpKind) => roReason ?? noSetup ?? partReason ?? (mode === "local" && sourceTab?.kind.type === "part_studio" ? LOCAL_PART_STUDIO : null) ?? (draft ? "Finish the open dialog first" : null) ?? (OP_KINDS.find((o) => o.kind === k)?.mesh3d && !placed ? "The part is still loading" : null);
  const simReason = !activeTps.length ? (noSetup ?? "Add an operation first") : stale || generating ? "Toolpaths are being regenerated" : null;
  const sheetReason = noSetup ?? (!placed ? partReason ?? "The part is still loading" : null);
  const commands: Command[] = [
    { id: "edit.undo", label: "Undo", group: "edit", icon: Undo2, description: "Undoes the last change to the document", shortcut: "Mod+Z", keys: [], enabled: () => !readOnly && session.canUndo(), run: () => session.undo() },
    { id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, description: "Does the last undone change again", shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], enabled: () => !readOnly && session.canRedo(), run: () => session.redo() },
    { id: "cam.setup.new", label: "New setup", group: "feature", icon: G.CamSetup, description: "Chooses the part, its work coordinates and the stock", keywords: ["cam", "stock", "wcs", "work offset", "fixture"], enabled: () => !readOnly && !draft, disabledReason: () => roReason ?? "Finish the open dialog first", run: newSetup },
    {
      id: "cam.setup.edit", label: "Edit setup", group: "feature", icon: Pencil, description: "Changes the setup's part, work coordinates, stock or machine",
      enabled: () => !!activeSetupId && !draft, disabledReason: () => noSetup ?? "Finish the open dialog first",
      run: () => activeSetupId && data.setups[activeSetupId] && setDraft({ kind: "setup", setup: { ...data.setups[activeSetupId] }, isNew: false }),
    },
    ...OP_KINDS.map((k): Command => ({
      id: `cam.op.${k.kind}`, label: k.label, group: "feature", icon: OP_ICONS[k.kind], description: k.description, keywords: ["cam", "toolpath", "milling", k.kind],
      enabled: () => !opReason(k.kind), disabledReason: () => opReason(k.kind), run: () => void newOp(k.kind),
    })),
    {
      id: "cam.auto", label: autoBusy ? "Programming…" : "Auto program", group: "feature", icon: Sparkles,
      description: "Programs the setup in one step for review: facing, adaptive roughing, a finishing contour, the holes by size (spot, drill, helical bore) with feeds and speeds for the material, then simulates it",
      keywords: ["cam", "automatic", "ai", "program", "holes", "drill", "rough", "finish", "toolpath"],
      enabled: () => !readOnly && !noSetup && !partReason && !draft && !autoBusy && !(mode === "local" && sourceTab?.kind.type === "part_studio"),
      disabledReason: () => roReason ?? noSetup ?? partReason ?? (mode === "local" && sourceTab?.kind.type === "part_studio" ? LOCAL_PART_STUDIO : null) ?? (draft ? "Finish the open dialog first" : "Programming…"),
      run: () => void autoProgram(),
    },
    { id: "cam.generate", label: "Regenerate toolpaths", group: "feature", icon: RefreshCw, description: "Generates every operation's toolpath again from the current model", keywords: ["cam", "update"], enabled: () => !noSetup && !partReason, disabledReason: () => noSetup ?? partReason, run: () => setRegenTick((n) => n + 1) },
    { id: "cam.accept", label: "Accept toolpath changes", group: "feature", icon: CheckCheck, description: "Marks the toolpaths that moved with the model as checked", enabled: () => !readOnly && changedOps.length > 0, disabledReason: () => roReason ?? "No toolpath changed since it was accepted", run: acceptChanges },
    { id: "cam.simulate", label: simulating ? "Stop simulation" : "Simulate", group: "view", icon: simulating ? Square : G.CamSimulate, description: "Removes stock along the toolpaths and checks for collisions and gouges", keywords: ["cam", "verify", "stock", "material removal"], enabled: () => simulating || !simReason, disabledReason: () => simReason, run: () => (simulating ? stopSim() : void startSim()) },
    { id: "cam.post", label: "Post process", group: "export", icon: G.CamPost, description: "Writes the setup's toolpaths as G-code for your machine", keywords: ["gcode", "g-code", "nc", "grbl", "linuxcnc", "fanuc", "haas"], enabled: () => !postReason, disabledReason: () => postReason, run: () => setPostOpen(true) },
    { id: "cam.sheet", label: "Setup sheet", group: "export", icon: G.CamSetupSheet, description: "A printable sheet of the setup, its tools and operations", keywords: ["print", "pdf", "operator"], enabled: () => !sheetReason, disabledReason: () => sheetReason, run: () => void openSheet() },
    { id: "cam.tools", label: "Tool library", group: "panel", icon: G.CamToolLibrary, description: "The tools this document uses, and the starter library", keywords: ["end mill", "drill", "cutter"], run: () => setToolsOpen(true) },
    {
      id: "cam.sim.play", label: sim?.playing ? "Pause simulation" : "Play simulation", group: "view", icon: sim?.playing ? Pause : Play, shortcut: "Space",
      description: "Plays or pauses the stock removal", enabled: () => simulating && !!sim, disabledReason: () => "Start the simulation first",
      run: togglePlay,
    },
    { id: "help.cam", label: "Help: Manufacture", group: "help", icon: FileText, description: "How setups, operations, simulation and posting work", run: () => openHelp("tool:cam") },
  ];
  useCommands("tab", commands, [readOnly, activeSetupId, !!draft, simulating, simReason, postReason, sheetReason, changedOps.length, partReason, lib, geo?.state, sourceTab?.kind.type, !!sim, sim?.playing, autoBusy]);
  /** Right-click on the canvas: what to do next with this setup. */
  const canvasMenu = (): MenuItem[] => {
    const item = (id: string): MenuItem | null => {
      const c = commands.find((x) => x.id === id);
      if (!c) return null;
      const reason = c.enabled && !c.enabled() ? c.disabledReason?.() ?? "Not available now" : null;
      return { id, label: c.label, icon: c.icon, shortcut: effectiveShortcut(c.id, c.shortcut), onSelect: () => c.run(), ...offWhen(reason) };
    };
    return [
      { kind: "submenu", label: "New operation", icon: Plus, items: OP_KINDS.map((k) => item(`cam.op.${k.kind}`)).filter((x): x is MenuItem => !!x) },
      { kind: "separator" },
      ...["cam.simulate", "cam.post", "cam.sheet", "cam.tools", "cam.generate"].map(item).filter((x): x is MenuItem => !!x),
    ];
  };
  useExportCommands([{ id: "export.gcode", label: "G-code (post process)", icon: G.CamPost, keywords: ["nc", "cnc", "cam"], disabledReason: postReason, run: () => setPostOpen(true) }]);

  const toolbarItem = (id: string, extra: { priority?: 1 | 2 | 3 | 4; keepLabel?: boolean; pressed?: boolean } = {}): ToolbarGroup["items"][number] => {
    const c = commands.find((x) => x.id === id)!;
    const reason = c.enabled && !c.enabled() ? c.disabledReason?.() ?? "Not available now" : null;
    return { id, label: c.label, icon: c.icon, description: c.description, onClick: () => c.run(), ...extra, ...offWhen(reason) };
  };
  const groups: ToolbarGroup[] = [
    { id: "setup", label: "Setup", priority: 1, items: [toolbarItem("cam.setup.new", { priority: 1, keepLabel: true }), toolbarItem("cam.auto", { priority: 1, keepLabel: true })] },
    { id: "2d", label: "2D", items: (["facing", "adaptive", "pocket", "contour", "drill", "chamfer"] as CamOpKind[]).map((k, i) => toolbarItem(`cam.op.${k}`, { priority: i < 4 ? 1 : 2 })) },
    { id: "3d", label: "3D", priority: 3, items: [toolbarItem("cam.op.parallel"), toolbarItem("cam.op.waterline")] },
    { id: "actions", label: "Actions", items: [toolbarItem("cam.simulate", { priority: 1, pressed: simulating }), toolbarItem("cam.post", { priority: 1 }), toolbarItem("cam.sheet", { priority: 2 }), toolbarItem("cam.tools", { priority: 2 })] },
  ];

  // ---------------------------------------------------------------- browser (left dock)
  const [dragId, setDragId] = useState<string | null>(null);
  const opReasonFor = (s: CamSetup & { id: string }, k: CamOpKind) => {
    if (s.id === activeSetupId) return opReason(k);
    const st = doc.tabs[s.source.tab];
    return roReason ?? (mode === "local" && st?.kind.type === "part_studio" ? LOCAL_PART_STUDIO : null) ?? (draft ? "Finish the open dialog first" : null);
  };
  const opMenu = (o: CamOperation & { id: string }): MenuItem[] => {
    const sameSetup = o.setup === activeSetupId;
    return [
      { id: "edit", label: "Edit", icon: Pencil, shortcut: "Enter", onSelect: () => editOp(o.id), ...offWhen(draft ? "Finish the open dialog first" : null) },
      { id: "suppress", label: o.suppressed ? "Unsuppress" : "Suppress", icon: EyeOff, shortcut: "S", onSelect: () => setSuppressed(o.id, !o.suppressed), ...offWhen(roReason) },
      { id: "duplicate", label: "Duplicate", icon: Copy, onSelect: () => duplicateOp(o.id), ...offWhen(roReason) },
      { kind: "separator" },
      { id: "up", label: "Move up", shortcut: "Alt+ArrowUp", onSelect: () => nudge(o.id, -1), ...offWhen(roReason) },
      { id: "down", label: "Move down", shortcut: "Alt+ArrowDown", onSelect: () => nudge(o.id, 1), ...offWhen(roReason) },
      { kind: "separator" },
      { id: "simulate", label: "Simulate", icon: G.CamSimulate, onSelect: () => void camLive.current.startSim(), ...offWhen(sameSetup ? simReason : null) },
      { id: "post", label: "Post process", icon: G.CamPost, onSelect: () => setPostOpen(true), ...offWhen(sameSetup ? postReason : null) },
      { kind: "separator" },
      { id: "delete", label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: () => deleteOp(o.id), ...offWhen(roReason) },
    ];
  };
  const setupMenu = (s: CamSetup & { id: string }): MenuItem[] => [
    { id: "edit", label: "Edit setup", icon: Pencil, onSelect: () => setDraft({ kind: "setup", setup: { ...s }, isNew: false }), ...offWhen(draft ? "Finish the open dialog first" : null) },
    { kind: "submenu", label: "New operation", icon: Plus, items: OP_KINDS.map((k) => ({ id: k.kind, label: k.label, icon: OP_ICONS[k.kind], onSelect: () => { setSelSetup(s.id); void newOp(k.kind, s.id); }, ...offWhen(opReasonFor(s, k.kind)) })) },
    { id: "sheet", label: "Setup sheet", icon: G.CamSetupSheet, onSelect: () => { setSelSetup(s.id); void openSheet(s.id); }, ...offWhen(s.id === activeSetupId ? sheetReason : null) },
    { kind: "separator" },
    { id: "delete", label: "Delete setup", icon: Trash2, danger: true, onSelect: () => deleteSetup(s.id), ...offWhen(roReason) },
  ];
  const onOpKey = (e: KeyboardEvent<HTMLElement>, o: CamOperation & { id: string }) => {
    if (e.key === "Enter") editOp(o.id);
    else if (e.key === "Delete" || e.key === "Backspace") deleteOp(o.id);
    else if ((e.key === "s" || e.key === "S") && !e.ctrlKey && !e.metaKey) setSuppressed(o.id, !o.suppressed);
    else if (e.altKey && e.key === "ArrowUp") nudge(o.id, -1);
    else if (e.altKey && e.key === "ArrowDown") nudge(o.id, 1);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = Array.from(e.currentTarget.closest("[role=tree]")?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? []);
      const i = rows.indexOf(e.currentTarget);
      rows[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      setSelSetup(o.setup);
      setSelOp(o.id);
      const r = e.currentTarget.getBoundingClientRect();
      openContextMenuAt(r.left + 24, r.bottom, opMenu(o));
    } else return;
    e.preventDefault();
  };
  const onDrop = (e: DragEvent, setup: string, beforeId: string | null) => {
    e.preventDefault();
    const id = dragId ?? e.dataTransfer.getData("text/x-cam-op");
    setDragId(null);
    if (id && id !== beforeId) moveOp(id, setup, beforeId);
  };
  const tree = (
    <div role="tree" aria-label={phrase("Setups and operations")} className="cam-tree">
      {setups.map((s) => {
        const list = setupOperations(data, s.id);
        const src = doc.tabs[s.source.tab];
        return (
          <div key={s.id} role="group" className="cam-tree-group">
            <div role="treeitem" aria-expanded aria-selected={activeSetupId === s.id && !selOp} tabIndex={0} className={`cam-row cam-row-setup${activeSetupId === s.id && !selOp ? " is-selected" : ""}`}
              onClick={() => { setSelSetup(s.id); setSelOp(null); }} onDoubleClick={() => !draft && setDraft({ kind: "setup", setup: { ...s }, isNew: false })}
              onContextMenu={(e) => { e.preventDefault(); setSelSetup(s.id); setSelOp(null); openContextMenuAt(e.clientX, e.clientY, setupMenu(s)); }}
              onKeyDown={(e) => { if (e.key === "Enter" && !draft) { setDraft({ kind: "setup", setup: { ...s }, isNew: false }); e.preventDefault(); } }}
              onDragOver={(e) => dragId && e.preventDefault()} onDrop={(e) => onDrop(e, s.id, null)}>
              <G.CamSetup size={16} aria-hidden="true" />
              <span className="cam-row-name">{s.name}</span>
              <span className="cam-row-meta">{src ? src.name : "Part missing"}</span>
            </div>
            {list.map((o) => {
              const st = opState(o);
              const tp = paths[o.id];
              const warn = tp?.warnings.filter((w) => w.code !== "tool_long") ?? [];
              const Icon = OP_ICONS[o.kind];
              const tool = toolsFor(o.tool);
              return (
                <div key={o.id} role="treeitem" aria-selected={selOp === o.id} tabIndex={0} draggable={!readOnly}
                  className={`cam-row cam-row-op${selOp === o.id ? " is-selected" : ""}${o.suppressed ? " is-suppressed" : ""}${dragId === o.id ? " is-dragging" : ""}`}
                  data-op={o.id} data-kind={o.kind}
                  onClick={() => { setSelOp(o.id); setSelSetup(o.setup); }} onDoubleClick={() => !draft && editOp(o.id)} onKeyDown={(e) => onOpKey(e, o)}
                  onContextMenu={(e) => { e.preventDefault(); setSelSetup(o.setup); setSelOp(o.id); openContextMenuAt(e.clientX, e.clientY, opMenu(o)); }}
                  onDragStart={(e) => { setDragId(o.id); e.dataTransfer.setData("text/x-cam-op", o.id); e.dataTransfer.effectAllowed = "move"; }}
                  onDragEnd={() => setDragId(null)} onDragOver={(e) => dragId && e.preventDefault()} onDrop={(e) => onDrop(e, s.id, o.id)}>
                  <Icon size={16} aria-hidden="true" />
                  <span className="cam-row-name">{o.name}</span>
                  <span className="cam-row-meta">{tool ? `T${tool.number}` : "No tool"}{tp ? ` · ${formatTime(tp.stats.time)}` : ""}</span>
                  {o.suppressed && <Badge size="sm" tone="neutral">{phrase("Suppressed")}</Badge>}
                  {st.outOfDate && <Badge size="sm" tone="warning">{phrase("Out of date")}</Badge>}
                  {st.changed && <Tooltip content="The model changed and so did this toolpath" description="Check it, then Accept toolpath changes"><Badge size="sm" tone="accent">{phrase("Changed")}</Badge></Tooltip>}
                  {warn.length > 0 && <Tooltip content={warn.map((w) => w.message).join("\n")}><Badge size="sm" tone={warn.some((w) => w.code === "gouge" || w.code === "collision" || w.code === "holder") ? "danger" : "warning"}>{`${warn.length} warning${warn.length === 1 ? "" : "s"}`}</Badge></Tooltip>}
                  <IconButton icon={EyeOff} size={24} label={o.suppressed ? `Unsuppress ${o.name}` : `Suppress ${o.name}`} pressed={!!o.suppressed} className="cam-row-btn"
                    {...offWhen(roReason)} onClick={(e) => { e.stopPropagation(); setSuppressed(o.id, !o.suppressed); }} />
                </div>
              );
            })}
            {!list.length && <p className="cam-tree-note">{phrase("No operations yet. Choose one in the toolbar, such as")} {opLabel("facing")} or {opLabel("adaptive")}.</p>}
          </div>
        );
      })}
    </div>
  );

  // ---------------------------------------------------------------- render
  const sourceOptions = orderedTabs(doc).filter((t) => t.kind.type === "part_studio" || t.kind.type === "scad").map((t) => ({
    value: t.id, label: t.name, disabledReason: t.kind.type === "part_studio" && mode === "local" ? LOCAL_PART_STUDIO : undefined,
  }));
  const [partChoices, setPartChoices] = useState<{ value: string; label: string }[]>([]);
  const setupDraftSource = draft?.kind === "setup" ? draft.setup.source.tab : null;
  useEffect(() => {
    if (!setupDraftSource || !regen || doc.tabs[setupDraftSource]?.kind.type !== "part_studio") {
      setPartChoices([]);
      return;
    }
    let live = true;
    regen.regen(doc, setupDraftSource).then((r) => live && setPartChoices(r.bodies.filter((b) => b.kind === "solid").map((b) => ({ value: b.id, label: b.name ?? b.id }))), () => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupDraftSource, regen]);

  const cycle = result && !stale ? result.out.cycle_time ?? 0 : null;
  const warnCount = Object.values(paths).reduce((n, t) => n + t.warnings.filter((w) => w.code !== "tool_long").length, 0);
  const statusText = genError ? `Toolpaths failed: ${genError}` : !activeSetupId ? "No setup" : geo?.state === "error" ? geo.error : geo?.state === "loading" ? "Loading the part…" : generating ? "Generating toolpaths…" : result ? `${ops.filter((o) => !o.suppressed).length} operations · cycle time ${formatTime(cycle ?? 0)} · ${Math.round(result.ms)} ms` : "";
  const previewStatus = draft?.kind === "op"
    ? preview?.key === previewKey
      ? preview.error ? { state: "error" as const, text: preview.error, warnings: [] } : preview.tp ? { state: "done" as const, text: `${preview.tp.moves.length.toLocaleString()} moves · ${Math.round(preview.tp.stats.cut_length).toLocaleString()} mm · ${formatTime(preview.tp.stats.time)} · ${Math.round(preview.ms)} ms`, warnings: preview.tp.warnings } : { state: "idle" as const, text: "No toolpath", warnings: [] }
      : { state: "working" as const, text: placed ? "Generating the preview…" : "Loading the part…", warnings: [] }
    : { state: "idle" as const, text: "", warnings: [] };
  const simOpNames = sim?.opNames ?? [];

  const activeOpsCount = ops.filter((o) => !o.suppressed).length;
  const camBandKey = [setups.length, activeOpsCount, generating ? 1 : 0, genError ?? "", warnCount, changedOps.length, cycle ?? -1].join("|");
  useEffect(() => {
    const cells: VerdictCell[] = [
      {
        id: "cam-setup",
        topic: "Manufacture",
        words: setups.length === 0 ? "No setup yet" : `${setups.length} ${setups.length === 1 ? "setup" : "setups"}`,
        numbers: `${activeOpsCount} ${activeOpsCount === 1 ? "operation" : "operations"}`,
        tone: setups.length === 0 ? "none" : "ok",
        rank: 2,
      },
    ];
    if (activeSetupId) {
      cells.push(
        generating
          ? { id: "cam-tp", topic: "Toolpaths", words: "Generating…", numbers: `${activeOpsCount} ops`, tone: "busy", rank: 1 }
          : genError
            ? { id: "cam-tp", topic: "Toolpaths", words: "Toolpaths failed", numbers: genError, tone: "bad", rank: 1 }
            : warnCount > 0
              ? { id: "cam-tp", topic: "Toolpaths", words: `${warnCount} ${warnCount === 1 ? "warning" : "warnings"}`, numbers: cycle != null ? `Cycle ${formatTime(cycle)}` : `${activeOpsCount} ops`, tone: "warn", rank: 1 }
              : changedOps.length > 0
                ? { id: "cam-tp", topic: "Toolpaths", words: `${changedOps.length} ${changedOps.length === 1 ? "op changed" : "ops changed"}`, numbers: cycle != null ? `Cycle ${formatTime(cycle)}` : "Review", tone: "warn", rank: 1 }
                : cycle != null
                  ? { id: "cam-tp", topic: "Toolpaths", words: "Toolpaths ready", numbers: `Cycle ${formatTime(cycle)}`, tone: "ok", rank: 1 }
                  : { id: "cam-tp", topic: "Toolpaths", words: "No toolpaths yet", numbers: "Add an operation", tone: "none", rank: 1 },
      );
    }
    publishVerdictBand({ mode: "Manufacture", cells });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camBandKey]);
  useEffect(() => () => publishVerdictBand(null), []);

  // AI Assistant surface for Manufacture (CAM) tabs.
  const camLive = useRef({
    doc,
    tab,
    data,
    setups,
    ops,
    activeSetupId,
    selOp,
    readOnly,
    mode,
    docId,
    branch,
    regen,
    session,
    newId,
    setSelSetup,
    setSelOp,
    setRegenTick,
    startSim,
    setPostOpen,
    warnCount,
  });
  camLive.current = {
    doc,
    tab,
    data,
    setups,
    ops,
    activeSetupId,
    selOp,
    readOnly,
    mode,
    docId,
    branch,
    regen,
    session,
    newId,
    setSelSetup,
    setSelOp,
    setRegenTick,
    startSim,
    setPostOpen,
    warnCount,
  };
  const totalCamOps = Object.keys(data.operations).length;
  const camAgentSurface = useMemo(() => {
    const h: CamSurfaceHost = {
      tabId,
      tabName: () => camLive.current.tab?.name ?? "Manufacture",
      doc: () => camLive.current.doc,
      apply: (op, label) => camLive.current.session.apply(op, label ? { label } : undefined),
      undo: () => camLive.current.session.undo(),
      readOnlyReason: () => (camLive.current.readOnly ? READ_ONLY : null),
      kernelReason: () => (camLive.current.regen ? null : "Machining Component parts requires a Thrivima server."),
      regenTab: async (t, cfg) => {
        const cur = camLive.current;
        if (!cur.regen) return { bodies: [], features: {}, planes: {}, offline: true };
        return cur.regen.regen(cur.doc, t, null, cfg);
      },
      genServer: () => (camLive.current.mode === "server" && camLive.current.docId ? { docId: camLive.current.docId, branch: camLive.current.branch ?? "main" } : null),
      activeSetupId: () => camLive.current.activeSetupId,
      selectedOpId: () => camLive.current.selOp,
      selection: () => {
        const cur = camLive.current;
        if (cur.selOp) return [`op:${cur.selOp}`];
        if (cur.activeSetupId) return [`setup:${cur.activeSetupId}`];
        return [];
      },
      nextId: () => camLive.current.newId(""),
      selectSetup: (id) => {
        camLive.current.setSelSetup(id);
        camLive.current.setSelOp(null);
      },
      selectOp: (id) => {
        const o = camLive.current.data.operations[id];
        if (o) camLive.current.setSelSetup(o.setup);
        camLive.current.setSelOp(id);
      },
      onCommitted: () => camLive.current.setRegenTick((n) => n + 1),
      onStartSim: () => void camLive.current.startSim(),
      onOpenPost: () => camLive.current.setPostOpen(true),
      mentions: () => {
        const cur = camLive.current;
        const out: { ref: string; label: string; kind: string; group: string; detail?: string }[] = [];
        for (const s of cur.setups) {
          out.push({ ref: `setup:${s.id}`, label: s.name, kind: "Setup", group: "Setups", detail: s.material });
          for (const o of setupOperations(cur.data, s.id)) {
            out.push({ ref: `op:${o.id}`, label: o.name, kind: opLabel(o.kind), group: "Operations", detail: s.name });
          }
        }
        return out;
      },
      stats: () => ({
        setups: camLive.current.setups.length,
        operations: Object.keys(camLive.current.data.operations).length,
        warnings: camLive.current.warnCount,
      }),
    };
    return camSurface(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, setups.length, totalCamOps, warnCount, readOnly]);
  useAgentSurfacePanel(camAgentSurface, [tabId, setups.length, totalCamOps, warnCount, readOnly], {
    description: "Open the Manufacture Assistant: create setups, recognize holes, auto-program, edit operations, simulate stock removal, and post G-code",
  });

  return (
    <StudioLayout
      className="cam-studio"
      toolbar={<Toolbar aria-label={phrase("Manufacture tools")} persistKey="cam" groups={groups} />}
      left={
        <ResizableDock side="left" label="Setups and operations" phoneLabel="Setups" persistKey="cam.left" collapsible defaultWidth={288} minWidth={220}>
          <Panel title={phrase("Setups")} count={setups.length} grow className="cam-browser"
            actions={<IconButton icon={Plus} size={24} label="New setup" {...offWhen(roReason ?? (draft ? "Finish the open dialog first" : null))} onClick={newSetup} />}>
            {setups.length ? tree : (
              <EmptyState size="sm" icon={G.ManufactureTab} title={phrase("Program a part")} description="A setup says which part to machine, where its work coordinates are and what stock it is cut from."
                primary={readOnly ? undefined : { label: "New setup", icon: G.CamSetup, onClick: newSetup }} />
            )}
          </Panel>
        </ResizableDock>
      }
      canvas={
        <div className="cam-canvas" data-cam-ops={ops.length} data-cam-generated={result && !stale && !generating ? Object.keys(paths).length : undefined} data-cam-sim={sim ? `${sim.index}/${sim.info.total}` : undefined}
          data-cam-exact={geo?.sections?.length ?? 0} data-cam-cycle={cycle != null ? Math.round(cycle) : undefined}
          data-cam-timings={result && !stale ? JSON.stringify({ total: Math.round(result.ms), ops: Object.fromEntries(Object.values(paths).map((t) => [data.operations[t.op]?.name ?? t.op, { ms: Math.round(t.ms), moves: t.moves.length, warnings: t.warnings.map((w) => w.code) }])) }) : undefined}
          data-cam-state={geo?.state ?? "none"}>
          <Viewport ref={viewport} bodies={bodies} hidden={hidden} selected={EMPTY} pickFilter={picking ? new Set(["face"]) : "none"} pickingEnabled={picking}
            onPick={(h) => onPick(h)} onContextMenu={(_h, at) => openContextMenuAt(at.x, at.y, canvasMenu())}
            navPreset={navPreset} theme={theme} onReady={setOverlay} showViewControls originPlanes="never" />
          <VoiceLauncher drawing={false} ptt={!simulating} />
          {!setups.length && <div className="cam-canvas-hint" role="note">{phrase("Add a setup to start: choose a part, then the stock it is cut from.")}</div>}
          {draft?.kind === "op" && (
            <OpDialog op={draft.op} icon={OP_ICONS[draft.op.kind]} editing={!draft.isNew} tools={toolChoices.filter((t) => (OP_KINDS.find((k) => k.kind === draft.op.kind)?.tools ?? []).includes(t.tool.kind))}
              holes={geo?.analysis?.holes ?? []} picking={picking} onPicking={setPicking} readOnly={readOnly}
              onChange={(patch) => setDraft({ ...draft, op: { ...draft.op, ...patch } as CamOperation & { id: string } })}
              onCalculate={() => void calculate()} calculateReason={roReason} onDone={commitDraft} onCancel={() => { setDraft(null); setPicking(false); }} status={previewStatus} />
          )}
          {draft?.kind === "setup" && (
            <SetupDialog setup={draft.setup} editing={!draft.isNew} sources={sourceOptions} parts={partChoices} materials={lib?.materials ?? []}
              posts={[...POSTS.map((p) => ({ value: p.id as string, label: p.name })), ...Object.values(data.posts).map((p) => ({ value: p.id, label: p.name }))]}
              zFaceLabel={draft.setup.wcs.z_face ? "Picked face" : null} picking={picking} onPicking={setPicking} readOnly={readOnly}
              onChange={(patch) => setDraft({ ...draft, setup: { ...draft.setup, ...patch } })} onDone={commitDraft} onCancel={() => { setDraft(null); setPicking(false); }}
              note={geo?.state === "error" ? geo.error ?? null : placed?.note ?? null} />
          )}
          {simulating && sim && (
            <div className="cam-sim" role="group" aria-label={phrase("Simulation")}>
              <div className="cam-sim-row">
                <IconButton icon={SkipBack} size={28} label="Back to the start" onClick={() => { setSim((x) => (x ? { ...x, playing: false } : x)); void seek(0); }} />
                <IconButton icon={sim.playing ? Pause : Play} size={28} label={sim.playing ? "Pause" : "Play"} shortcut={effectiveShortcut("cam.sim.play", "Space")}
                  onClick={togglePlay} />
                <Slider className="cam-sim-slider" aria-label={phrase("Position in the program")} min={0} max={Math.max(1, sim.info.total)} step={1} value={sim.index}
                  onValueChange={(v) => { setSim((x) => (x ? { ...x, index: v, playing: false } : x)); void seek(v); }} formatValue={(v) => `Move ${v} of ${sim.info.total}`} />
                <span className="cam-sim-time" aria-live="off" title={phrase("Cutting and rapid time; the cycle time adds tool changes")}>{`${formatTime(sim.time)} / ${formatTime(sim.totalTime)}`}</span>
                <Select size={28} className="cam-sim-speed" aria-label={phrase("Speed")} value={String(sim.speed)} onValueChange={(v) => setSim((x) => (x ? { ...x, speed: Number(v) } : x))}
                  options={[1, 5, 20, 100, 500].map((s) => ({ value: String(s), label: `${s}×` }))} /> {/* check-ui-allow glyph-icon: × is the multiplication sign in a speed ("20×"), text, not an icon */}
                <Button size="sm" variant="secondary" onClick={() => void compare()} disabled={sim.busy} disabledReason="Comparing…">{phrase("Compare with part")}</Button>
                <IconButton icon={Square} size={28} label="Stop simulation" onClick={stopSim} />
              </div>
              <div className="cam-sim-legend" aria-label={phrase("Operation colours")}>
                {simOpNames.map((n, i) => (
                  <span key={i} className="cam-sim-chip"><span className={`cam-swatch cam-op-${(i % 8) + 1}`} aria-hidden="true" />{n}</span>
                ))}
              </div>
              <div className="cam-sim-report" role="status" aria-live="polite">
                {sim.events.length ? (
                  <span className="cam-sim-alert">
                    {`${sim.events.length} ${sim.events.length === 1 ? "event" : "events"}: `}
                    {sim.events.slice(0, 4).map((e, i) => (
                      <button key={i} type="button" className="cam-link" onClick={() => { setSim((x) => (x ? { ...x, playing: false } : x)); void seek(e.index + 1); }}>
                        {`${e.kind === "gouge" ? "Gouge" : e.kind === "rapid" ? "Rapid through stock" : "Holder collision"} in ${sim.opNames[e.toolpath] ?? "an operation"}`}
                      </button>
                    ))}
                  </span>
                ) : <span>{phrase("No collisions or gouges so far")}</span>}
                {sim.deviation && (
                  <span>{` · Compared with the part: material left up to ${sim.deviation.max_excess.toFixed(3)} mm, gouges ${sim.deviation.max_gouge.toFixed(3)} mm, walls within ${sim.deviation.wall_max.toFixed(3)} mm`}</span>
                )}
              </div>
            </div>
          )}
          <ToolLibraryDialog open={toolsOpen} onOpenChange={setToolsOpen} tools={Object.values(data.tools)} library={lib?.tools ?? {}} readOnly={readOnly}
            inUse={new Set(Object.values(data.operations).map((o) => o.tool))}
            onAdd={(id, t) => apply([entryOp("tools", id, t)])} onChange={(id, t) => apply([entryOp("tools", id, strip({ ...t, id }))])}
            onDelete={(id) => { const t = data.tools[id]; apply([entryOp("tools", id, null)]); if (t) undoToast(`Deleted ${t.name}`, () => session.undo()); }}
            onImport={(r) => {
              const tools = renumber(r.tools, Object.values(data.tools).map((t) => t.number));
              apply(tools.map((t) => entryOp("tools", newId("tool"), t)));
              undoToast(`Imported ${tools.length} tool${tools.length === 1 ? "" : "s"}`, () => session.undo(), r.skipped.length ? `Skipped ${r.skipped.length}: ${r.skipped.slice(0, 3).map((s) => s.name).join(", ")}${r.skipped.length > 3 ? "…" : ""}` : undefined);
            }} />
          <PostDialog open={postOpen} onOpenChange={setPostOpen} posts={Object.values(data.posts)} post={postId} onPost={setPostId} units={units} onUnits={setUnits}
            result={posted} busy={posting} disabledReason={postReason}
            onDownload={() => posted && !("error" in posted) && download(new Blob([posted.text], { type: "text/plain" }), posted.file)}
            onCopy={() => posted && !("error" in posted) && void navigator.clipboard?.writeText(posted.text).then(() => toast({ title: "G-code copied" }))}
            check={check} onCheck={() => void checkProgram()} />
          <SheetDialog open={sheetOpen} onOpenChange={setSheetOpen} html={sheet?.html ?? null} name={sheet?.name ?? `${activeSetup?.name ?? "Setup"} sheet`} />
        </div>
      }
      status={
        <StatusBar aria-label={phrase("Manufacture status")}
          left={<StatusItem live tone={genError || geo?.state === "error" ? "danger" : undefined}>{statusText}</StatusItem>}
          right={
            <>
              {changedOps.length > 0 && <StatusItem tone="warning" icon={CheckCheck} onClick={acceptChanges} title={phrase("Accept the toolpaths that moved with the model")}>{`${changedOps.length} changed`}</StatusItem>}
              {warnCount > 0 && <StatusItem tone="warning">{`${warnCount} warning${warnCount === 1 ? "" : "s"}`}</StatusItem>}
              {placed && <StatusItem icon={Wrench} title={geo?.sections?.length ? "2D operations use exact sections from the geometry kernel" : "2D operations slice the mesh (no exact kernel here)"}>{geo?.sections?.length ? "Exact sections" : "Mesh sections"}</StatusItem>}
            </>
          }
        />
      }
    />
  );
}

/** An entry as stored: no id (it is the key). */
function strip<T extends { id: string }>(e: T): Omit<T, "id"> {
  const { id: _id, ...rest } = e;
  return rest;
}

export function SheetDialog({ open, onOpenChange, html, name }: { open: boolean; onOpenChange: (o: boolean) => void; html: string | null; name: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={phrase("Setup sheet")} size={800} description="Print it, or save it as PDF from the print dialog."
      footer={
        <>
          <Button variant="secondary" icon={FileText} onClick={() => html && download(new Blob([html], { type: "text/html" }), `${safeFileName(name, "setup-sheet")}.html`)} disabled={!html} disabledReason="The sheet is still being made">{phrase("Download HTML")}</Button>
          <Button variant="primary" onClick={() => frame.current?.contentWindow?.print()} disabled={!html} disabledReason="The sheet is still being made">{phrase("Print or save as PDF")}</Button>
        </>
      }>
      {html && <iframe ref={frame} className="cam-sheet" title={phrase("Setup sheet")} srcDoc={html} sandbox="allow-modals allow-same-origin" />}
    </Dialog>
  );
}
