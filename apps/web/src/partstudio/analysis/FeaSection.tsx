/**
 * Structural analysis (FEA) in the Analysis panel: set up a study (material,
 * how it is printed, fixtures and loads on the selected faces), run it on the
 * server, and read the result as colours with a numeric legend, a probe, the
 * critical layer band, an animated deformed shape and the print-orientation
 * study. Every set-up gesture is one of the agents' FEA tools (ai-core
 * fea.ts), so it is checked by the server and saved as one undo step; the
 * field arrives as base64 f32 arrays and animates as typed-array arithmetic.
 * Lazily loaded with the Stress mode.
 */
import { phrase } from "../../i18n";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { AlertTriangle, Anchor, ArrowDownToLine, Camera, Compass, Crosshair, Gauge, Pause, Play, RotateCcw, Sparkles, Trash2, WandSparkles, Weight } from "lucide-react";
import { Button, Checkbox, IconButton, NumberInput, Segmented, Select, Slider, Spinner, useDock } from "../../ui";
import { runTool } from "@graphicad/ai-core/src/engine";
import { describeFeaItem, feaSetupOf, feaTargetOf, feaTools, FEA_MATERIALS, type FeaEntry, type FeaHost } from "@graphicad/ai-core/src/fea";
import {
  barycentric, colorize, decodeField, deformedPositions, formatFieldValue, legendOf, probe as probeAt, rainbow, sweep,
  FEA_FIELD_INFO, type FeaFieldData, type FeaFieldName, type FeaRamp,
} from "@graphicad/ai-core/src/feaField";
import { reattachSetup, suggestSetup } from "@graphicad/ai-core/src/strength";
import { feaAdvice, GLOSSARY, plain, trustOf, type FeaAdviceAction } from "@graphicad/ai-core/src/verdict";
import { askAssistant } from "../../ai/ask";
import { feaTargetKey, requestGenerative } from "../../tabs/generative/GenerativeHost";
import { allowables, FeaDetail, FeaVerdict, fmt, wordsOf } from "./FeaReadout";
import { buildFeaBoundaryPlan, type Vec3 } from "./feaDiagnostics";
import { draggedForce, nextStep } from "./feaFlow";
import { consumeFeaAutoLoad, getRunningFea, getStoredFea, setStoredFea, startFeaRun, subscribeFeaStore } from "./feaStore";
import {
  buildFeaHistoryDetail,
  buildRestoreSetupOp,
  deleteFeaHistoryRun,
  fetchFeaHistory,
  fetchFeaHistoryDetail,
  getFeaHistoryField,
  getFeaHistoryList,
  getFeaHistoryThumb,
  recordLocalFeaRun,
  renameFeaHistoryRun,
  subscribeFeaHistory,
  type FeaHistoryDetail,
  type FeaHistorySummary,
} from "./feaHistory";
import { FeaHistorySection } from "./FeaHistorySection";
import { renderFeaPreviewImage } from "../../ai/agent/feaPreview";
import { displayPartName, partsMap } from "../partProps";
import { setAnalysisState } from "./state";
import { modelKeyOf, publishStrength } from "../../shell/verdictBandState";
import type { Op, PartStudio } from "../../doc/types";
import { VIEW_ONLY, why } from "../disabled";
import type { AnalysisLayer } from "./analysisLayer";
import { saveScreenshot, type AnalysisContext } from "./useAnalysisPanels";
import * as THREE from "three";

type Json = Record<string, unknown>;

const MATERIAL_LABEL: Record<string, string> = {
  pla: "PLA", petg: "PETG", abs: "ABS", asa: "ASA", pa: "PA (nylon)", resin: "Resin (SLA)", al6061: "Aluminium 6061-T6", steel1018: "Steel 1018",
};
const UPS = [
  { value: "+z", label: "Z up (as shown, on the bed)" },
  { value: "+y", label: "Y up (on its back)" },
  { value: "+x", label: "X up (on its side)" },
  { value: "-z", label: "Upside down" },
];
const DIRS = [
  { value: "into", label: "Into the face" },
  { value: "-z", label: "Down (−Z)" },
  { value: "+z", label: "Up (+Z)" },
  { value: "-x", label: "−X" },
  { value: "+x", label: "+X" },
  { value: "-y", label: "−Y" },
  { value: "+y", label: "+Y" },
];
const FIELDS: { value: FeaFieldName; label: string }[] = [
  { value: "safety_factor", label: "Safety factor" },
  { value: "von_mises", label: "Stress" },
  { value: "displacement", label: "Displacement" },
  { value: "layer_stress", label: "Across layers" },
];

/** The animation's scale slider: a factor of the default (10 % of the part's size for the largest movement). */
const SCALE_STEPS = { min: 0, max: 5, step: 0.1 };
/** One 0 → 1 → 0 cycle, ms. */
const CYCLE_MS = 2000;

/** The legend's two scales for a stress field: share of what the material allows (decides), or MPa (measures). */
type Units = "allow" | "mpa";
// check-ui-allow glyph-icon: the multiplication sign of a ratio ("× allowable"), not an icon
const UNIT_OPTIONS = [{ value: "allow", label: "× allowable" }, { value: "mpa", label: "MPa" }];
const RAMP_KEY = "graphicad.feaRamp";

/** An up vector the Printed-with menu can show ("+x"), or the vector itself. */
function upName(v: unknown): unknown {
  const u = (Array.isArray(v) ? v : []).map(Number);
  const i = u.findIndex((x) => Math.abs(Math.abs(x) - 1) < 1e-6);
  return i >= 0 && u.every((x, k) => k === i || Math.abs(x) < 1e-6) ? `${u[i] > 0 ? "+" : "-"}${"xyz"[i]}` : v;
}

function stableKey(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableKey).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableKey((v as Json)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** Recolor safety_factor vertices to isolate failing (< target) and marginal (< 1.5*target) zones cleanly. */
function colorizeUnsafeZones(sfValues: ArrayLike<number>, target: number): Float32Array {
  const c = new Float32Array(sfValues.length * 3);
  const marginal = target * 1.5;
  for (let i = 0; i < sfValues.length; i++) {
    const v = sfValues[i];
    if (v < target) {
      // Failing zone: crisp crimson red
      c[i * 3] = 0.92; c[i * 3 + 1] = 0.16; c[i * 3 + 2] = 0.16;
    } else if (v < marginal) {
      // Marginal zone: bright amber
      c[i * 3] = 0.96; c[i * 3 + 1] = 0.68; c[i * 3 + 2] = 0.12;
    } else {
      // Safe zone: cool muted neutral so problem areas pop unmistakably
      c[i * 3] = 0.62; c[i * 3 + 1] = 0.66; c[i * 3 + 2] = 0.72;
    }
  }
  return c;
}

/** Seconds so far and a way out: a fine mesh takes most of a minute. */
function Solving({ startedAt, onStop }: { startedAt: number; onStop(): void }) {
  const [s, setS] = useState(0);
  useEffect(() => {
    const tick = () => setS(Math.round((Date.now() - startedAt) / 1000));
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return (
    <div className="ps-analysis-wait ps-fea-solving">
      <Spinner size={12} label="Meshing and solving (up to 60 s)" /> <span className="num">{s} s</span>
      <Button size="sm" variant="ghost" onClick={onStop}>{phrase("Stop")}</Button>
    </div>
  );
}

/** The value a load's arrow stands for: newtons, or MPa for a pressure. */
const sizeOf = (e: FeaEntry | undefined) => Number(e?.type === "pressure" ? e.mpa : e?.force_n);
const dirOf = (e: FeaEntry) => (e.direction == null ? "into" : DIRS.some((d) => d.value === e.direction) ? String(e.direction) : "own");
const unitOf = (e: FeaEntry | undefined) => (e?.type === "pressure" ? "MPa" : "N");

export default function FeaSection({ c, layer, on }: { c: AnalysisContext; layer: RefObject<AnalysisLayer | null>; on: boolean }) {
  const dock = useDock();
  const tab = c.doc.tabs[c.tabId];
  const setup = feaSetupOf(tab);
  // Order-independent: an undo puts an entry back at the end of the collection, but the set-up is the same.
  const setupKey = stableKey(setup);
  const study = setup.study as FeaEntry | undefined;
  const items = Object.entries(setup).filter(([, e]) => e.kind !== "study");
  const faces = [...c.selection].filter((r) => r.startsWith("face:"));
  const stored = useSyncExternalStore(subscribeFeaStore, () => getStoredFea(c.doc.id, c.tabId), () => null);
  const historyRuns = useSyncExternalStore(subscribeFeaHistory, () => getFeaHistoryList(c.doc.id, c.tabId), () => []);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [viewingRun, setViewingRun] = useState<FeaHistoryDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const running = useSyncExternalStore(subscribeFeaStore, () => getRunningFea(c.doc.id, c.tabId), () => null);
  /** What a suggestion or a re-attach did, for the person to check. */
  const [notes, setNotes] = useState<string[]>([]);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; value: number; factor: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<Json | null>(() => stored?.out ?? null);
  const [ranKey, setRanKey] = useState<string | null>(() => (stored ? `${stored.setupKey}|${stored.resultKey}` : null));
  const [field, setField] = useState<FeaFieldData | null>(() => stored?.field ?? null);
  const [which, setWhich] = useState<FeaFieldName>("safety_factor");
  const [hover, setHover] = useState<{ value: number; face: string | null } | null>(null);
  const [hoverItemId, setHoverItemId] = useState<string | null>(null);
  const [showLoads, setShowLoads] = useState(true);
  const [showLayerPlane, setShowLayerPlane] = useState(true);
  const [isolateUnsafe, setIsolateUnsafe] = useState(false);
  const [focusedSpot, setFocusedSpot] = useState<{ at: Vec3; label: string } | null>(null);
  const [force, setForce] = useState(50);
  const [dir, setDir] = useState("into");
  const [scaleK, setScaleK] = useState(1);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [orient, setOrient] = useState<Json | null>(null);
  const [checking, setChecking] = useState(false);
  const [units, setUnits] = useState<Units>("allow");
  const [ramp, setRampState] = useState<FeaRamp>(() => (localStorage.getItem(RAMP_KEY) === "cvd" ? "cvd" : "rainbow"));
  const setRamp = (r: FeaRamp) => (setRampState(r), localStorage.setItem(RAMP_KEY, r));
  const orientSeq = useRef(0);
  const rerun = useRef(false);
  const materialId = useId();
  const target = feaTargetOf(tab);
  // Mirrored for the generative dialog, which opens on the same target.
  useEffect(() => localStorage.setItem(feaTargetKey(c.doc.id), String(target)), [target, c.doc.id]);
  const deformed = useRef<Float32Array | null>(null);
  const resultKey = modelKeyOf(c.result?.bodies ?? []);
  const currentKey = `${setupKey}|${resultKey}`;
  const stale = !!out && ranKey !== currentKey;
  const boundaryPlan = useMemo(() => buildFeaBoundaryPlan(setup, c.result?.bodies ?? []), [setupKey, resultKey, c.result?.bodies]);

  const refreshHistory = () => {
    setHistoryLoading(true);
    void fetchFeaHistory(c.regen.server, c.doc.id, c.tabId).finally(() => setHistoryLoading(false));
  };

  useEffect(() => {
    setViewingRun(null);
    refreshHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.doc.id, c.tabId, c.regen.server?.docId, c.regen.server?.branch]);

  // Sync automatically whenever the AI Assistant (or another trigger) publishes a solved FEA result into feaStore.
  useEffect(() => {
    if (stored) {
      setOut(stored.out);
      if (stored.field) setField(stored.field);
      setRanKey(`${stored.setupKey}|${stored.resultKey}`);
      setViewingRun(null);
    }
    // Asked for last: a new tab's set-up can arrive after the panel does, and the request must still be there.
    if (!stored?.field && study?.material && items.some(([, e]) => e.kind === "fixture") && items.some(([, e]) => e.kind === "load") && consumeFeaAutoLoad(c.doc.id, c.tabId)) {
      void run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored, setupKey, c.doc.id, c.tabId]);
  // The header's verdict band states the last check after this panel is closed (shell/verdictBand.ts).
  useEffect(() => {
    if (!out) return;
    const w = wordsOf(out, target, null), d = (out.max_deflection as Json | undefined)?.mm;
    publishStrength(`${c.doc.id}:${c.tabId}`, { tone: w.verdict === "safe" ? "ok" : w.verdict === "not_safe" ? "bad" : "warn", words: w.headline.split(" · ")[0], numbers: `SF ${fmt((out.min_safety_factor as Json).value)} · target ${plain(target)} · bends ${fmt(d)} mm`, modelKey: resultKey, stale });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [out, target, stale]);

  const host = useMemo((): FeaHost & { allowDestructive(): boolean } => {
    let n = 0;
    return {
      doc: () => c.doc,
      async apply(op: Op, change) {
        return c.apply(op, change.label) ? { ok: true } : { ok: false, error: "The change was not applied." };
      },
      newId: (p) => `${p}${Date.now().toString(36)}${(++n).toString(36)}`,
      readOnlyReason: () => (c.readOnly ? VIEW_ONLY : null),
      // A remove button is the user's own explicit gesture.
      allowDestructive: () => true,
      feaRequest: c.regen.fea ? (req) => c.regen.fea!(req) : undefined,
      currentTab: () => c.tabId,
    };
  }, [c.doc, c.readOnly, c.regen, c.tabId]);

  async function tool(name: string, args: Json): Promise<Json | null> {
    const def = feaTools(host).find((x) => x.name === name)!;
    setBusy(name);
    setError(null);
    try {
      // The tab this panel shows. Without it the tools take the document's first Component, so in a document with
      // several, setting a material on Component 2 checked and saved against Component 1 ("which part? This
      // Component has several: …" with Component 1's parts).
      const r = await runTool(host, def, { tab: c.tabId, ...args });
      if (!r.ok) {
        setError(String(r.error));
        return null;
      }
      return r as Json;
    } finally {
      setBusy(null);
    }
  }

  async function run() {
    if (!c.regen.fea) return;
    const job = startFeaRun(c.doc.id, c.tabId);
    setError(null);
    setNotes([]);
    setOrient(null);
    // Ensure the 3D heatmap overlay is visible immediately once solved.
    setAnalysisState({ mode: "stress", on: true });
    try {
      const r = await c.regen.fea({ tab: c.tabId, action: "run", setup, mesh: true, source: "panel", ...(field ? { known: field.hash } : {}) }, job.signal);
      const f = r.field as Json;
      const decoded = f && !f.unchanged ? decodeField(f) : field;
      if (decoded) setField(decoded);
      setOut(r);
      setViewingRun(null);
      setRanKey(currentKey);
      setFocusedSpot(null);
      setT(0);
      setPlaying(false);
      setStoredFea({ docId: c.doc.id, tabId: c.tabId, out: r, field: decoded, setupKey, resultKey, target, source: "panel" });
      // Persist study run to FEA history + capture compact thumbnail for future look-back.
      const partId = String((r.part as Json | undefined)?.id ?? study?.part ?? "");
      const bodyObj = (c.result?.bodies ?? []).find((b) => b.id === partId);
      const pMap = tab?.kind.type === "part_studio" ? partsMap(tab.kind as PartStudio) : {};
      const partName = bodyObj ? displayPartName(bodyObj.name, pMap[bodyObj.id]) : (typeof (r.part as Json | undefined)?.name === "string" ? String((r.part as Json).name) : undefined);
      let thumb: string | null = null;
      if (decoded) {
        try {
          thumb = renderFeaPreviewImage(decoded, "safety_factor", { t: 0, width: 240, height: 150 });
        } catch {
          thumb = null;
        }
      }
      recordLocalFeaRun({
        docId: c.doc.id,
        branch: c.regen.server?.branch,
        tabId: c.tabId,
        out: r,
        setup,
        target,
        source: "panel",
        field: decoded,
        partName,
        thumbnailDataUrl: thumb,
      });
      if (c.regen.server) void fetchFeaHistory(c.regen.server, c.doc.id, c.tabId);
      // What to change is quoted from the orientation study: read it now (stress re-read per orientation, no re-solve).
      void orientation(false);
    } catch (e) {
      if (job.signal.aborted) setNotes(["Stopped. The last result is kept."]);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      job.done();
    }
  }

  /** Fill in what is missing from the geometry, or put renamed faces back; each is one undo step and says what it chose. */
  async function assist(what: "suggest" | "reattach") {
    const reason = c.readOnly ? VIEW_ONLY : null;
    if (!tab || reason) return setError(reason);
    setBusy(what);
    setError(null);
    try {
      const r = what === "suggest" ? await suggestSetup(host, tab, force) : await reattachSetup(host, tab);
      if (r.ok) setNotes((r.assumptions as string[]) ?? []);
      else setError(String(r.error));
    } finally {
      setBusy(null);
    }
  }

  /** Change a fixture or load where it is: same id, one undo step, checked by the server like a new one. */
  function editItem(id: string, patch: Json) {
    const e = setup[id];
    if (!e) return Promise.resolve(null);
    const { kind, anchors: _a, ...rest } = { ...e, ...patch } as FeaEntry & { anchors?: unknown };
    // "50 N" and "20 kg" are names the panel and the Assistant gave from the size: they follow it.
    if (patch.force_n != null && /^[\d.,]+ (N|kg)$/.test(String(e.name))) rest.name = `${plain(Number(patch.force_n))} N`;
    if (rest.direction == null) delete rest.direction;
    return tool(kind === "fixture" ? "add_fea_fixture" : "add_fea_load", { ...(kind === "load" ? { type: "force" } : {}), id, ...rest });
  }

  /** `verify` (the button): re-solve the best one too. The automatic check after a run skips that. */
  async function orientation(verify = true) {
    if (!c.regen.fea) return;
    const seq = ++orientSeq.current;
    if (verify) setBusy("orientation");
    else setChecking(true);
    setError(null);
    try {
      const r = await c.regen.fea({ tab: c.tabId, action: "orientation", setup, ...(verify ? {} : { verify: false }) });
      if (seq === orientSeq.current) setOrient(r);
    } catch (e) {
      if (verify) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (verify) setBusy(null);
      else setChecking(false);
    }
  }

  // "Print it that way and re-run": the print direction is saved (one undo step), then the study re-runs on it.
  useEffect(() => {
    if (!rerun.current) return;
    rerun.current = false;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupKey]);

  async function rerunWith(study: Json) {
    // Raised first: the saved change re-renders before the tool's reply arrives.
    rerun.current = true;
    if (!(await tool("fea_material", study))) rerun.current = false;
  }

  async function onAdvice(a: FeaAdviceAction) {
    if (a === "orient") {
      const up = upName((orient?.best as Json | undefined)?.up);
      await rerunWith({ print: { up } });
    } else if (a === "refine") {
      const mm = displayOut && trustOf(displayOut)?.refine_to_mm;
      if (mm) await rerunWith({ element_size: mm });
    } else if (a === "study") requestGenerative("shape");
    else if (a === "material") document.getElementById(materialId)?.focus();
  }

  const displayOut = viewingRun ? viewingRun.result : out;
  const displayField = viewingRun ? getFeaHistoryField(viewingRun.id) : field;
  const displayTarget = viewingRun ? viewingRun.target_sf : target;
  const displayThumb = viewingRun && !displayField ? getFeaHistoryThumb(c.doc.id, c.tabId, viewingRun.id) : null;
  const legend = useMemo(() => (displayField ? legendOf(which, displayField.channels[which]) : null), [displayField, which]);

  // The weak point as a place: the face of the display mesh nearest the critical spot.
  const band = displayOut?.critical_layer_band as Json | undefined;
  const place = useMemo(() => {
    const p = band?.at_mm as number[] | undefined;
    if (!displayField || !p) return null;
    let best = -1, d = Infinity;
    for (let i = 0; i < displayField.positions.length; i += 3) {
      const e = (displayField.positions[i] - p[0]) ** 2 + (displayField.positions[i + 1] - p[1]) ** 2 + (displayField.positions[i + 2] - p[2]) ** 2;
      if (e < d) (d = e), (best = i / 3);
    }
    const k = displayField.indices.indexOf(best);
    const face = k < 0 ? null : displayField.faces.find(([, s, n]) => k >= s && k < s + n)?.[0];
    const name = face ? c.describe(face) : "";
    return name ? `near ${name.charAt(0).toLowerCase()}${name.slice(1)}` : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayField, band]);
  const scale = displayField ? displayField.deform.default_scale * scaleK : 0;

  // Clear the FEA overlay, boundary glyphs and test hook when FeaSection unmounts.
  useEffect(
    () => () => {
      layer.current?.clearFeaBoundary();
      layer.current?.clear();
      delete (window as unknown as { __gcFea?: unknown }).__gcFea;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Draw 3D load arrows, fixture face tints & anchor pins, and (when solved) the weakest print layer plane.
  useEffect(() => {
    const l = layer.current;
    if (!l) return;
    const bodies = c.result?.bodies ?? [];
    if (!bodies.length || (!showLoads && !showLayerPlane)) {
      l.clearFeaBoundary();
      return;
    }
    const atArr = (band?.at_mm ?? (displayOut?.min_safety_factor as Json | undefined)?.at_mm) as number[] | undefined;
    const criticalSpotMm: Vec3 | null =
      Array.isArray(atArr) && atArr.length === 3 ? [Number(atArr[0]), Number(atArr[1]), Number(atArr[2])] : null;
    const isPrinted = study?.material && !["al6061", "steel1018"].includes(String(study.material).toLowerCase());
    const layerHeight = band?.height_mm != null ? `Weakest print layer · ${fmt(band.height_mm, 3)} mm` : "Weakest print layer";
    l.showFeaBoundary(boundaryPlan, bodies, {
      showLoads,
      highlightId: hoverItemId,
      showLayerPlane: Boolean(showLayerPlane && displayOut && isPrinted && criticalSpotMm),
      criticalSpotMm,
      criticalLabel: layerHeight,
      drag: drag && { id: drag.id, factor: drag.factor, badge: `${plain(drag.value)} ${unitOf(setup[drag.id])}` },
    });
  }, [drag, boundaryPlan, c.result?.bodies, showLoads, showLayerPlane, hoverItemId, band, displayOut, study?.material, layer]);

  // Pull a load's arrow to change its size; press it to open it in the list. Ahead of the view's own listeners, so the camera stays put.
  const edit = useRef({ setup, editItem });
  edit.current = { setup, editItem };
  useEffect(() => {
    const dom = c.overlay?.dom;
    if (!dom || !showLoads) return;
    type Pull = NonNullable<ReturnType<AnalysisLayer["pickLoad"]>> & { x: number; y: number; from: number; value: number; moved: boolean };
    let pull: Pull | null = null, over: string | null = null;
    const px = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hoverOn = (id: string | null) => {
      if (id === over) return;
      setHoverItemId((cur) => (id ?? (cur === over ? null : cur)));
      dom.style.cursor = id ? "grab" : "";
      over = id;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const p = px(e);
      const hit = layer.current?.pickLoad(p.x, p.y, e.pointerType === "mouse" ? 9 : 22);
      if (!hit) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      dom.setPointerCapture?.(e.pointerId);
      const from = sizeOf(edit.current.setup[hit.id]);
      pull = { ...hit, ...p, from, value: from, moved: false };
    };
    const move = (e: PointerEvent) => {
      const p = px(e);
      if (!pull) {
        if (e.pointerType === "mouse" && !e.buttons) hoverOn(layer.current?.pickLoad(p.x, p.y)?.id ?? null);
        return;
      }
      e.stopImmediatePropagation();
      const by = { x: p.x - pull.x, y: p.y - pull.y };
      if (!pull.moved && Math.hypot(by.x, by.y) < 4) return;
      if (c.readOnly || !(pull.from > 0)) return;
      pull.moved = true;
      pull.value = draggedForce(pull.from, pull.tip, pull.tail, by);
      setDrag({ id: pull.id, value: pull.value, factor: pull.value / pull.from });
    };
    const up = (e: PointerEvent) => {
      if (!pull) return;
      e.stopImmediatePropagation();
      const { id, moved, value, from } = pull;
      pull = null;
      setOpenItem(id);
      if (!moved || e.type === "pointercancel" || value === from) return setDrag(null);
      const pressure = edit.current.setup[id]?.type === "pressure";
      void edit.current.editItem(id, pressure ? { mpa: value } : { force_n: value }).finally(() => setDrag(null));
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointermove", move, true);
    dom.addEventListener("pointerup", up, true);
    dom.addEventListener("pointercancel", up, true);
    (window as unknown as { __gcFeaArrow?: unknown }).__gcFeaArrow = (id: string) => layer.current?.arrowOnScreen(id);
    return () => {
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointermove", move, true);
      dom.removeEventListener("pointerup", up, true);
      dom.removeEventListener("pointercancel", up, true);
      dom.style.cursor = "";
      delete (window as unknown as { __gcFeaArrow?: unknown }).__gcFeaArrow;
    };
  }, [c.overlay, c.readOnly, showLoads, layer]);

  // Draw the field (a copy of the positions: the layer moves its buffer when animating).
  useEffect(() => {
    const l = layer.current;
    if (!l) return;
    if (!on || !displayField || !legend) {
      l.clear();
      if (viewingRun && focusedSpot) l.showMarker(focusedSpot.at, focusedSpot.label);
      return;
    }
    const colors = isolateUnsafe
      ? colorizeUnsafeZones(displayField.channels.safety_factor, displayTarget)
      : colorize(displayField.channels[which], legend, undefined, ramp);
    l.show([{ id: "fea", positions: new Float32Array(displayField.positions), normals: displayField.normals, indices: displayField.indices, faces: displayField.faces, values: displayField.channels[which], colors }]);
    l.hideParts(true);
    const sf = displayOut?.min_safety_factor as Json | undefined;
    const markerAt = focusedSpot?.at ?? ((band?.at_mm as [number, number, number] | undefined) ?? null);
    const markerLabel = focusedSpot?.label ?? `Weakest: safety factor ${fmt(sf?.value)}`;
    l.showMarker(markerAt, markerLabel);
    // The buffer always holds the positions drawn (t = 0: the undeformed ones).
    deformed.current = deformedPositions(displayField.positions, displayField.displacement, scale, t, new Float32Array(displayField.positions.length));
    if (t > 0) {
      l.setPositions("fea", deformed.current);
      l.showGhost({ positions: displayField.positions, indices: displayField.indices }, new THREE.Color("gray"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayField, which, legend, on, c.theme, ramp, band, isolateUnsafe, displayTarget, focusedSpot, viewingRun]);

  // Animation frames: positions only, from typed arrays.
  useEffect(() => {
    const l = layer.current;
    if (!l || !displayField || !on) return;
    const buf = deformed.current ?? (deformed.current = new Float32Array(displayField.positions.length));
    l.setPositions("fea", deformedPositions(displayField.positions, displayField.displacement, scale, t, buf));
    l.showGhost(t > 0 ? { positions: displayField.positions, indices: displayField.indices } : null, new THREE.Color("gray"));
  }, [t, scale, displayField, on]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const t0 = performance.now() - t * (CYCLE_MS / 2);
    const tick = (now: number) => {
      setT(sweep(((now - t0) % CYCLE_MS) / CYCLE_MS));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  // The value under the pointer (or finger).
  useEffect(() => {
    const dom = c.overlay?.dom;
    if (!dom || !displayField) return;
    const read = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect();
      const hit = layer.current?.probe(e.clientX - r.left, e.clientY - r.top);
      setHover(hit ? { value: hit.value, face: hit.face } : null);
    };
    const leave = () => setHover(null);
    dom.addEventListener("pointermove", read);
    dom.addEventListener("pointerdown", read);
    dom.addEventListener("pointerleave", leave);
    return () => {
      dom.removeEventListener("pointermove", read);
      dom.removeEventListener("pointerdown", read);
      dom.removeEventListener("pointerleave", leave);
    };
  }, [c.overlay, displayField, which]);

  // Test and e2e hook: the field and the probe maths the legend uses, read-only.
  useEffect(() => {
    (window as unknown as { __gcFea?: unknown }).__gcFea = displayField
      ? {
          hash: displayField.hash,
          legend,
          field: which,
          t,
          scale,
          defaultScale: displayField.deform.default_scale,
          vertex: (i: number) => displayField.channels[which][i],
          position: (i: number) => [...(deformed.current ?? displayField.positions).slice(i * 3, i * 3 + 3)],
          base: (i: number) => [...displayField.positions.slice(i * 3, i * 3 + 3)],
          displacement: (i: number) => [...displayField.displacement.slice(i * 3, i * 3 + 3)],
          probeVertex: (i: number) => {
            const tri = Array.from(displayField.indices).findIndex((v) => v === i);
            if (tri < 0) return null;
            const k = Math.floor(tri / 3);
            const corner = tri % 3;
            const w: [number, number, number] = [0, 0, 0];
            w[corner] = 1;
            const p = [0, 1, 2].map((j) => [...displayField.positions.slice(displayField.indices[k * 3 + j] * 3, displayField.indices[k * 3 + j] * 3 + 3)]);
            const bw = barycentric(p[corner], p[0], p[1], p[2]);
            return { weights: w, recomputed: bw, value: probeAt(displayField.channels[which], displayField.indices, k, w) };
          },
          vertices: displayField.positions.length / 3,
          bytes: displayField.bytes,
        }
      : undefined;
  }, [displayField, which, legend, t, scale]);

  if (!c.regen.fea) return <p className="ps-analysis-hint">{phrase("Structural analysis needs a Thrivima server.")}</p>;

  const material = study?.material ? String(study.material) : "";
  const print = (study?.print ?? {}) as Json;
  const up = typeof print.up === "string" ? print.up : "+z";
  const ro = c.readOnly ? VIEW_ONLY : null;
  const needMaterial = !material ? "Pick a material first." : null;
  const noFaces = faces.length ? null : "Select one or more faces of the part first.";
  const sf = displayOut?.min_safety_factor as Json | undefined;
  const info = FEA_FIELD_INFO[which];
  // A stress field reads as a share of what the material allows: von Mises against the in-plane strength, the stress across layers against the layer bond.
  const allow = displayOut ? (which === "von_mises" ? allowables(displayOut).xy : which === "layer_stress" ? allowables(displayOut).z : 0) : 0;
  const ratio = units === "allow" && allow > 0;
  // check-ui-allow glyph-icon: the multiplication sign of a ratio (0.21×), not an icon
  const tick = (v: number) => (ratio ? `${Math.abs(v / allow) < 5e-4 ? 0 : plain(v / allow, 2)}×` : formatFieldValue(v, "", which));
  const probeText = (v: number) => (ratio ? `${plain(v / allow, 2)} × allowable (${formatFieldValue(v, "MPa", which)})` : formatFieldValue(v, info.units, which));
  const orientBest = orient?.best as Json | undefined;
  const has = (k: FeaEntry["kind"]) => items.some(([, e]) => e.kind === k);
  const missing = boundaryPlan.warnings.filter((w) => w.code === "missing_face").length;
  const next = viewingRun ? null : nextStep({
    material: !!material, fixture: has("fixture"), load: has("load"), missing, running: !!running, result: !!out, stale,
    ...(out ? { verdict: wordsOf(out, target, null).verdict } : {}),
  });
  const advice = displayOut ? feaAdvice({
    trust: trustOf(displayOut),
    sf: Number(sf?.value), target: displayTarget, governedBy: String(sf?.governed_by ?? ""), checking: !viewingRun && checking,
    orientation: !viewingRun && orientBest ? { label: String(orientBest.label), sf: Number(orientBest.min_safety_factor), current: Number((orient?.current as Json).min_safety_factor) } : null,
  }) : null;
  const grad = `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((x) => {
    const [r, g, b] = rainbow(legend?.reversed ? 1 - x : x, ramp);
    return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
  }).join(", ")})`;

  const focusItemFaces = (entry: FeaEntry) => {
    const refs = Array.isArray(entry.faces) ? entry.faces.map(String) : [];
    if (!refs.length) return;
    c.setSelection(new Set(refs));
    c.viewport.current?.focusTarget?.({ refs, padding: 1.35 });
  };

  const focusSpot = (at: Vec3, label: string) => {
    setFocusedSpot({ at, label });
    const radius = Math.max(8, (boundaryPlan.bbox?.diagonal ?? 80) * 0.14);
    c.viewport.current?.focusTarget?.({ sphere: { center: at, radius }, padding: 1.4 });
  };

  const askAiToReinforce = () => {
    if (!out) return;
    const minSf = Number(sf?.value ?? 0);
    const mode = String(sf?.governed_by ?? "stress").replace(/_/g, " ");
    const vm = Number((out.max_von_mises as Json | undefined)?.mpa ?? 0);
    const atCoords = (band?.at_mm ?? sf?.at_mm) as number[] | undefined;
    const whereTxt = atCoords?.length === 3 ? ` near (${atCoords.map((x) => Number(x).toFixed(1)).join(", ")}) mm` : "";
    const placeTxt = place ? ` (${place})` : "";
    dock.open("assistant");
    askAssistant({
      prompt: `Structural FEA shows lowest safety factor ${fmt(minSf)} (target ${plain(target)}), governed by ${mode}, max von Mises ${fmt(vm)} MPa${whereTxt}${placeTxt}. Suggest concrete parametric geometry edits (ribs, fillets, thickness, or print orientation) to reach safety factor ≥ ${plain(target)} while keeping mass and printability reasonable.`,
      capture: { outline: false },
    });
  };

  const prevMetrics = viewingRun ? null : stored?.previous;
  const curMetrics = viewingRun ? null : stored?.metrics;
  const deltaPct = (cur: number, prev: number) => (Math.abs(prev) > 1e-9 ? Math.round(((cur - prev) / prev) * 100) : null);
  const worstElements = (Array.isArray(displayOut?.worst_elements) ? (displayOut!.worst_elements as Json[]) : []).slice(0, 5);

  const activeSummary = useMemo<FeaHistorySummary | null>(() => {
    if (!out) return historyRuns[0] ?? null;
    const built = buildFeaHistoryDetail({ docId: c.doc.id, branch: c.regen.server?.branch, tabId: c.tabId, out, setup, target, source: "panel" });
    return built ?? historyRuns[0] ?? null;
  }, [out, historyRuns, c.doc.id, c.regen.server?.branch, c.tabId, setup, target]);

  const handleSelectHistoryRun = async (run: FeaHistorySummary) => {
    if (viewingRun?.id === run.id) {
      setViewingRun(null);
      return;
    }
    setError(null);
    setFocusedSpot(null);
    setT(0);
    setPlaying(false);
    try {
      const detail = await fetchFeaHistoryDetail(c.regen.server, c.doc.id, c.tabId, run.id);
      if (detail) {
        setViewingRun(detail);
        if (getFeaHistoryField(detail.id)) setAnalysisState({ mode: "stress", on: true });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleRestoreSetup = (detail: FeaHistoryDetail) => {
    const op = buildRestoreSetupOp(c.tabId, setup, detail.setup);
    if (op) c.apply(op, `Restored FEA setup from ${detail.label || "past study"}`);
    setViewingRun(null);
  };

  return (
    <div className="ps-fea" aria-busy={!!busy || !!running}>
      {next && <p className="ps-fea-next" data-testid="fea-next">{next}</p>}
      {!viewingRun && !(has("fixture") && has("load") && material) && (
        <Button className="ps-fea-primary" icon={WandSparkles} size="xl" variant="secondary" onClick={() => void assist("suggest")} loading={busy === "suggest"} {...why(ro)}>{phrase("Suggest a set-up")}</Button>
      )}
      {notes.length > 0 && (
        <div className="ps-fea-trust" role="status" data-testid="fea-notes">
          <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          <button type="button" className="ps-analysis-face" onClick={() => setNotes([])}>{phrase("Got it")}</button>
        </div>
      )}
      {displayOut && advice && (
        <>
          <FeaVerdict out={displayOut} target={displayTarget} place={place} advice={advice} onAdvice={(a) => void onAdvice(a)} onReshape={viewingRun ? undefined : () => requestGenerative("shape")} busy={busy === "fea_material" || !!running} />
          {displayThumb && (
            <div className="ps-fea-hist-preview">
              <img src={displayThumb} alt={phrase("Saved FEA heatmap snapshot")} />
              <p className="ps-analysis-hint">{phrase("Saved heatmap preview. Restore setup and run again to inspect interactively in 3D.")}</p>
            </div>
          )}
          {prevMetrics && curMetrics && (
            <div className="ps-fea-delta" aria-label={phrase("Change from previous FEA run")}>
              <span className="ps-fea-delta-title">{stored?.previousOf ? `Vs ${stored.previousOf}` : phrase("Vs previous run")}</span>
              <div className="ps-fea-delta-row num">
                {(() => {
                  const dSf = deltaPct(curMetrics.minSafetyFactor, prevMetrics.minSafetyFactor);
                  const dVm = deltaPct(curMetrics.maxVonMisesMpa, prevMetrics.maxVonMisesMpa);
                  const dDf = deltaPct(curMetrics.maxDeflectionMm, prevMetrics.maxDeflectionMm);
                  return (
                    <>
                      <span className={curMetrics.minSafetyFactor >= prevMetrics.minSafetyFactor ? "is-better" : "is-worse"}>
                        SF {fmt(prevMetrics.minSafetyFactor)} → {fmt(curMetrics.minSafetyFactor)}{dSf != null ? ` (${dSf >= 0 ? "+" : ""}${dSf}%)` : ""}
                      </span>
                      <span className={curMetrics.maxVonMisesMpa <= prevMetrics.maxVonMisesMpa ? "is-better" : "is-worse"}>
                        {phrase("Stress")} {fmt(prevMetrics.maxVonMisesMpa)} → {fmt(curMetrics.maxVonMisesMpa)} MPa{dVm != null ? ` (${dVm >= 0 ? "+" : ""}${dVm}%)` : ""}
                      </span>
                      <span className={curMetrics.maxDeflectionMm <= prevMetrics.maxDeflectionMm ? "is-better" : "is-worse"}>
                        {phrase("Bend")} {fmt(prevMetrics.maxDeflectionMm)} → {fmt(curMetrics.maxDeflectionMm)} mm{dDf != null ? ` (${dDf >= 0 ? "+" : ""}${dDf}%)` : ""}
                      </span>
                    </>
                  );
                })()}
              </div>
            </div>
          )}
          <div className="ps-analysis-row">
            <Button size="sm" variant="secondary" icon={Sparkles} onClick={askAiToReinforce}>
              {phrase("Ask AI to reinforce weak spot")}
            </Button>
          </div>
        </>
      )}
      <section className="ps-analysis-params" aria-label={phrase("Study set-up")}>
        <label className="ps-analysis-field"><span>{phrase("Material")}</span>
          <Select id={materialId} value={material || undefined} placeholder={phrase("Choose a material")} size={32} onValueChange={(m) => void tool("fea_material", { material: m })}
            options={FEA_MATERIALS.map((k) => ({ value: k, label: MATERIAL_LABEL[k] }))} {...why(ro)} />
        </label>
        <label className="ps-analysis-field"><span>{phrase("Printed with")}</span>
          <Select value={up} size={32} onValueChange={(u) => void tool("fea_material", { print: { up: u } })} options={UPS} {...why(ro ?? needMaterial)} />
        </label>
        <div className="ps-analysis-row">
          <label className="ps-analysis-field"><span>{phrase("Infill")}</span>
            <NumberInput value={print.infill != null ? Math.round(Number(print.infill) * 100) : ""} unit="%" min={5} max={100} step={5} placeholder="solid"
              onChange={() => undefined} onCommit={(_, v) => void tool("fea_material", { print: { infill: v == null || v >= 100 ? null : v / 100, walls: v == null || v >= 100 ? null : Number(print.walls ?? 2) } })} {...why(ro ?? needMaterial)} />
          </label>
          <label className="ps-analysis-field"><span>{phrase("Element size")}</span>
            <NumberInput value={study?.element_size != null ? Number(study.element_size) : ""} unit="mm" min={0.2} step={0.5} placeholder="auto"
              onChange={() => undefined} onCommit={(_, v) => void tool("fea_material", { element_size: v && v > 0 ? v : null })} {...why(ro ?? needMaterial)} />
          </label>
        </div>
        <label className="ps-analysis-field"><span>{phrase("Target safety factor")}</span>
          <NumberInput value={target} min={0.1} max={20} step={0.5} onChange={() => undefined} onCommit={(_, v) => v != null && v > 0 && v !== target && void tool("fea_material", { target_safety_factor: v })} {...why(ro ?? needMaterial)} />
          <span className="ps-legend-examples">{GLOSSARY.target}</span>
        </label>
        {material && study && <p className="ps-analysis-hint">Library values are typical for the class, not your filament's datasheet; the agents' fea_material takes your own numbers.</p>}
      </section>

      <section className="ps-analysis-params" aria-label={phrase("Fixtures and loads")}>
        <div className="ps-analysis-row ps-fea-vis-row">
          <Checkbox checked={showLoads} onCheckedChange={setShowLoads} label="Show 3D loads & fixtures" />
          {out && <Checkbox checked={showLayerPlane} onCheckedChange={setShowLayerPlane} label="Weakest layer plane" />}
        </div>
        {boundaryPlan.netForceMagN > 1e-3 && (
          <p className="ps-fea-net num" title={phrase("Sum of all explicit force and pressure loads applied to this part")}>
            <span>{phrase("Net applied force")}</span>
            <strong>
              {fmt(boundaryPlan.netForceMagN)} N ({boundaryPlan.netForceN.map((x) => fmt(x, 2)).join(", ")})
            </strong>
          </p>
        )}
        {boundaryPlan.warnings.map((w, i) => (
          <div key={`${w.code}-${i}`} className="ps-fea-warn" role="alert">
            <AlertTriangle size={14} aria-hidden />
            <span>{w.message}{w.code === "missing_face" && <> <Button size="sm" variant="secondary" onClick={() => void assist("reattach")} loading={busy === "reattach"} {...why(ro)}>{phrase("Find it again")}</Button></>}</span>
          </div>
        ))}
        <ul className="ps-fea-items">
          {items.map(([id, e]) => {
            const hasFaces = Array.isArray(e.faces) && e.faces.length > 0;
            const kindClass = e.kind === "fixture" ? "is-fixture" : e.type === "gravity" || e.type === "acceleration" ? "is-body" : "is-load";
            return (
              <li
                key={id}
                className={`ps-fea-item ${kindClass}${hoverItemId === id ? " is-hover" : ""}`}
                onMouseEnter={() => setHoverItemId(id)}
                onMouseLeave={() => setHoverItemId((cur) => (cur === id ? null : cur))}
              >
                <button
                  type="button"
                  className="ps-fea-item-btn"
                  disabled={!hasFaces}
                  title={hasFaces ? "Click to select and focus these faces in the 3D view" : describeFeaItem(e)}
                  aria-expanded={openItem === id}
                  onClick={() => {
                    setOpenItem(openItem === id ? null : id);
                    focusItemFaces(e);
                  }}
                >
                  <span className={`ps-fea-dot ${kindClass}`} aria-hidden />
                  {e.kind === "fixture" ? <Anchor size={15} aria-hidden /> : e.type === "gravity" ? <Weight size={15} aria-hidden /> : <ArrowDownToLine size={15} aria-hidden />}
                  <span className="ps-fea-item-text">{describeFeaItem(e)}</span>
                </button>
                <IconButton size={32} icon={Trash2} label={`Remove ${String(e.name ?? id)}`} onClick={() => void tool("remove_fea_item", { items: [id], confirmed: true })} {...why(ro)} />
                {openItem === id && hasFaces && (
                  <div className="ps-fea-edit" role="group" aria-label={`Change ${String(e.name ?? id)}`}>
                    {e.kind === "load" && (
                      <div className="ps-analysis-row">
                        <label className="ps-analysis-field"><span>{e.type === "pressure" ? phrase("Pressure") : phrase("Force")}</span>
                          <NumberInput value={sizeOf(e)} unit={unitOf(e)} min={e.type === "pressure" ? undefined : 0.001} onChange={() => undefined}
                            onCommit={(_, v) => v != null && v !== sizeOf(e) && void editItem(id, e.type === "pressure" ? { mpa: v } : { force_n: v })} {...why(ro)} />
                        </label>
                        {e.type !== "pressure" && (
                          <label className="ps-analysis-field"><span>{phrase("Direction")}</span>
                            <Select value={dirOf(e)} size={32} onValueChange={(d) => d !== "own" && void editItem(id, { direction: d === "into" ? null : d })} options={dirOf(e) === "own" ? [...DIRS, { value: "own", label: "As set (a vector or a face)" }] : DIRS} {...why(ro)} />
                          </label>
                        )}
                      </div>
                    )}
                    <Button size="sm" variant="secondary" onClick={() => void editItem(id, { faces })} {...why(ro ?? noFaces)}>{phrase("Move it to the selected faces")}</Button>
                  </div>
                )}
              </li>
            );
          })}
          {!items.length && <li className="ps-analysis-hint">{phrase("No fixtures or loads yet: select faces of the part, then fix them or load them.")}</li>}
        </ul>
        <Button className="ps-fea-primary" icon={Anchor} size="xl" onClick={() => void tool("add_fea_fixture", { faces })} loading={busy === "add_fea_fixture"} {...why(ro ?? needMaterial ?? noFaces)}>
          {phrase("Fix")} {faces.length > 1 ? `${faces.length} faces` : "selected face"}
        </Button>
        <div className="ps-analysis-row">
          <label className="ps-analysis-field"><span>{phrase("Force")}</span><NumberInput value={force} unit="N" min={0.001} step={5} onChange={(_, v) => v != null && v > 0 && setForce(v)} /></label>
          <label className="ps-analysis-field"><span>{phrase("Direction")}</span><Select value={dir} size={32} onValueChange={setDir} options={DIRS} /></label>
        </div>
        <div className="ps-analysis-row">
          <Button className="ps-fea-primary" icon={ArrowDownToLine} size="xl" onClick={() => void tool("add_fea_load", { type: "force", faces, force_n: force, ...(dir !== "into" ? { direction: dir } : {}) })} loading={busy === "add_fea_load"} {...why(ro ?? needMaterial ?? noFaces)}>
            {phrase("Push")} {force} N
          </Button>
          <Button className="ps-fea-primary" icon={Weight} size="xl" variant="ghost" onClick={() => void tool("add_fea_load", { type: "gravity", name: "Own weight" })} {...why(ro ?? needMaterial)}>{phrase("Own weight")}</Button>
        </div>
      </section>

      <div className="ps-analysis-row">
        <Button className="ps-fea-primary" variant="primary" size="xl" icon={Gauge} onClick={() => void run()} loading={!!running}
          {...why(needMaterial ?? (items.some(([, e]) => e.kind === "fixture") ? null : "Fix at least one face first.") ?? (items.some(([, e]) => e.kind === "load") ? null : "Add a load first."))}>
          {out ? (stale ? "Run analysis again with the changes" : "Run analysis again") : "Run analysis"}
        </Button>
        {stale && <span className="ps-analysis-hint" role="status">{phrase("The set-up or the part changed since this result.")}</span>}
      </div>
      {running && <Solving startedAt={running.startedAt} onStop={() => running.stop.abort()} />}
      {error && <p className="ps-analysis-error" role="alert">{error}</p>}

      {displayOut && (
        <>
          {displayField && legend && (
            <>
              <Segmented aria-label={phrase("Field")} value={which} onValueChange={(v) => setWhich(v as FeaFieldName)} fullWidth options={FIELDS} />
              <div className="ps-analysis-scale ps-fea-legend" aria-label={`Legend: ${info.label}${ratio ? ", times what the material allows" : info.units ? `, ${info.units}` : ""}, ${tick(legend.min)} to ${tick(legend.max)}`} data-min={legend.min} data-max={legend.max} data-units={ratio ? "allowable" : info.units}>
                {allow > 0 && <Segmented aria-label={phrase("Legend units")} value={units} onValueChange={(v) => setUnits(v as Units)} size={28} options={UNIT_OPTIONS} />}
                <div className="ps-analysis-gradient" style={{ background: grad }} />
                <div className="ps-analysis-scale-labels num">
                  {legend.ticks.map((v, i) => <span key={i}>{tick(v)}</span>)}
                </div>
                <p className="ps-analysis-hint">
                  {ratio ? `${info.label} as a share of the ${plain(allow)} MPa the material allows ${which === "von_mises" ? "along the layers" : "across them"} (at 1 it yields): ` : `${info.label}${info.units ? ` (${info.units})` : ""}: `}
                  {which === "von_mises" ? GLOSSARY.von_mises : which === "layer_stress" ? `positive pulls the layers apart, ${GLOSSARY.layer_tension}` : info.help}.
                </p>
                <div className="ps-analysis-row">
                  <Checkbox checked={isolateUnsafe} onCheckedChange={setIsolateUnsafe} label={`Isolate unsafe (SF < ${plain(displayTarget)})`} />
                  <Checkbox checked={ramp === "cvd"} onCheckedChange={(v) => setRamp(v ? "cvd" : "rainbow")} label="Colour-blind safe" />
                </div>
                {isolateUnsafe && (
                  <p className="ps-fea-unsafe-key">
                    <span className="is-fail">Fail (&lt;{plain(displayTarget)})</span>
                    <span className="is-marg">Marginal ({plain(displayTarget)}–{plain(displayTarget * 1.5)})</span>
                    <span className="is-safe">Safe (≥{plain(displayTarget * 1.5)})</span>
                  </p>
                )}
              </div>
            </>
          )}
          {worstElements.length > 0 && (
            <section className="ps-analysis-params" aria-label={phrase("Top stress hotspots")}>
              <div className="ps-fea-hotspots-head">
                <h4>{phrase("Top hotspots (click to inspect)")}</h4>
                {focusedSpot && (
                  <button type="button" className="ps-analysis-face" onClick={() => setFocusedSpot(null)}>{phrase("Reset pin")}</button>
                )}
              </div>
              <ul className="ps-fea-hotspots">
                {worstElements.map((el, i) => {
                  const pt = Array.isArray(el.at_mm) && el.at_mm.length === 3 ? ([Number(el.at_mm[0]), Number(el.at_mm[1]), Number(el.at_mm[2])] as Vec3) : null;
                  const elSf = Number(el.safety_factor ?? 0);
                  const elVm = Number(el.von_mises_mpa ?? 0);
                  const label = `#${i + 1}: SF ${fmt(elSf)} · ${fmt(elVm)} MPa`;
                  return (
                    <li key={i}>
                      <button
                        type="button"
                        className="ps-fea-hotspot-btn"
                        disabled={!pt}
                        onClick={() => pt && focusSpot(pt, label)}
                      >
                        <Crosshair size={13} aria-hidden />
                        <span className="num"><strong>#{i + 1}</strong> SF {fmt(elSf)}</span>
                        <span className="num">{fmt(elVm)} MPa</span>
                        {pt && <span className="num ps-fea-coords">({pt.map((x) => x.toFixed(1)).join(", ")})</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {displayField && (
            <>
              <div className="ps-analysis-probe" aria-live="polite">
                {hover ? <span><strong className="num">{probeText(hover.value)}</strong>{hover.face ? <> {phrase("on")} {c.describe(hover.face)}</> : null}</span> : <span className="ps-analysis-hint">{phrase("Point at the part to read the value there.")}</span>}
              </div>

              <section className="ps-analysis-params" aria-label={phrase("Deformed shape")}>
                <div className="ps-analysis-row">
                  <Button className="ps-fea-primary" size="xl" icon={playing ? Pause : Play} onClick={() => setPlaying(!playing)} aria-pressed={playing}>{playing ? "Pause" : "Play"}</Button>
                  <IconButton size={32} icon={RotateCcw} label="Back to undeformed" onClick={() => { setPlaying(false); setT(0); }} />
                  <Button size="xl" variant="ghost" icon={Camera} onClick={() => void saveScreenshot(c.viewport.current, `${c.doc.name}-fea-${which}-t${t.toFixed(2)}`)}>{phrase("Save frame")}</Button>
                </div>
                <label className="ps-analysis-field"><span>{phrase("Deformation shown (t)")}</span>
                  <Slider value={t} min={0} max={1} step={0.01} showValue formatValue={(v) => v.toFixed(2)} onValueChange={(v) => { setPlaying(false); setT(v); }} aria-label={phrase("Animation time")} />
                </label>
                <label className="ps-analysis-field"><span>{phrase("Exaggeration")}</span>
                  <Slider value={scaleK} {...SCALE_STEPS} showValue formatValue={(v) => `${fmt(displayField.deform.default_scale * v)} times`} onValueChange={setScaleK} aria-label={phrase("Deformation scale")} />
                </label>
                <p className="ps-analysis-hint num">{t === 0
                  ? `Undeformed: slide to see it bend. Largest movement ${fmt(displayField.deform.max_displacement_mm)} mm.`
                  : `Largest movement ${fmt(displayField.deform.max_displacement_mm)} mm, drawn ${fmt(scale * t)} times larger (${fmt(displayField.deform.max_displacement_mm * scale * t)} mm on screen).`}</p>
              </section>
            </>
          )}

          {!viewingRun && displayField && (
            <section className="ps-analysis-params" aria-label={phrase("Print orientation")}>
              <Button size="xl" icon={Compass} onClick={() => void orientation()} loading={busy === "orientation"}>{phrase("Which way to print it?")}</Button>
              {orient && (
                <>
                  <p className="ps-fea-sentence">{String(orient.sentence)}</p>
                  <table className="ps-fea-table">
                    <thead><tr><th>{phrase("Orientation")}</th><th>{phrase("Safety factor")}</th><th>{phrase("Weakest at")}</th></tr></thead>
                    <tbody>
                      {(orient.candidates as Json[]).filter((r) => !r.same_layers_as).map((r) => (
                        <tr key={String(r.label)} aria-current={(orient.best as Json).label === r.label ? "true" : undefined}>
                          <td>{String(r.label)}{(orient.best as Json).label === r.label ? " (best)" : ""}</td><td className="num">{fmt(r.min_safety_factor)}</td><td className="num">{fmt(r.critical_height_mm)} mm</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(orient.verified as Json | null)?.difference_pct != null && <p className="ps-analysis-hint">{phrase("Re-solved in the best orientation: safety factor")} {fmt((orient.verified as Json).re_solved_safety_factor)} ({fmt((orient.verified as Json).difference_pct, 2)} % from the estimate).</p>}
                </>
              )}
            </section>
          )}
          <FeaDetail out={displayOut} />
        </>
      )}

      <FeaHistorySection
        docId={c.doc.id}
        tabId={c.tabId}
        runs={historyRuns}
        loading={historyLoading}
        readOnly={!!c.readOnly}
        viewingRun={viewingRun}
        activeSummary={activeSummary}
        onRefresh={refreshHistory}
        onSelectRun={(run) => void handleSelectHistoryRun(run)}
        onExitArchive={() => {
          setViewingRun(null);
          setFocusedSpot(null);
        }}
        onRenameRun={(runId, label) => renameFeaHistoryRun(c.regen.server, c.doc.id, c.tabId, runId, label)}
        onDeleteRun={async (runId) => {
          if (viewingRun?.id === runId) setViewingRun(null);
          await deleteFeaHistoryRun(c.regen.server, c.doc.id, c.tabId, runId);
        }}
        onRestoreSetup={handleRestoreSetup}
      />
    </div>
  );
}
