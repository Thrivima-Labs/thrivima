/**
 * R7-F: the Analysis panel (modelled on SolidWorks' Draft Analysis,
 * Curvature, Thickness Analysis and Zebra Stripes). Draft, curvature, thickness and deviation come from the server's
 * kernel (the same request and JSON as the agents' tools) and colour the
 * model per vertex with a legend and a probe; zebra stripes are a client
 * shader, with the selected edge's G0/G1/G2 read out from the kernel.
 * A view mode: nothing in the document changes.
 */
import { phrase } from "../../i18n";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Camera, Gauge, ServerOff } from "lucide-react";
import { Button, Checkbox, EmptyState, formatLength, NumberInput, Segmented, Select, Slider, Spinner } from "../../ui";
import { f32, u32 } from "../../api/http";
import { why } from "../disabled";
import { AnalysisLayer, tokenColor, type CombLine, type OverlayBody, type ProbeHit } from "./analysisLayer";
import { analysisState, setAnalysisState, type AnalysisMode } from "./state";
import { modelKeyOf } from "../../shell/verdictBandState";
import { saveScreenshot, type AnalysisContext } from "./useAnalysisPanels";
import "./analysis.css";

// Structural analysis (FEA): its own chunk, loaded when the Stress mode is picked.
const FeaSection = lazy(() => import("./FeaSection"));

type CurvMode = "gaussian" | "mean" | "min" | "max";
type Json = Record<string, unknown>;
interface BodyOut { id: string; name?: string; faces: Json[]; mesh?: Json; [k: string]: unknown }

const MODES: { value: AnalysisMode; label: string }[] = [
  { value: "draft", label: "Draft" },
  { value: "curvature", label: "Curvature" },
  { value: "thickness", label: "Thickness" },
  { value: "deviation", label: "Deviation" },
  { value: "zebra", label: "Zebra stripes" },
  { value: "comb", label: "Curvature comb" },
  { value: "stress", label: "Stress (FEA)" },
];
const PULLS = [
  { value: "plane:top", label: "Top plane (+Z)" },
  { value: "plane:front", label: "Front plane (+Y)" },
  { value: "plane:right", label: "Right plane (+X)" },
  { value: "selection", label: "Selected face or edge" },
];
const RAMP = ["--analysis-ramp-1", "--analysis-ramp-2", "--analysis-ramp-3", "--analysis-ramp-4", "--analysis-ramp-5"];
const DRAFT_CLASSES: [string, string, string][] = [
  ["positive", "--analysis-positive", "Positive draft"],
  ["negative", "--analysis-negative", "Negative draft"],
  ["requires_draft", "--analysis-requires", "Requires draft"],
  ["straddle", "--analysis-straddle", "Straddle"],
];

function ramp(t: number, stops: THREE_Color[]): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = stops[i], b = stops[i + 1];
  return [a.r + (b.r - a.r) * f, a.g + (b.g - a.g) * f, a.b + (b.b - a.b) * f];
}
type THREE_Color = ReturnType<typeof tokenColor>;

export default function AnalysisPanel(c: AnalysisContext) {
  const st = useSyncExternalStore(analysisState.subscribe, analysisState.get);
  const mode = st.mode;
  const [pull, setPull] = useState("plane:top");
  const [flip, setFlip] = useState(false);
  const [minAngle, setMinAngle] = useState(1);
  const [undercut, setUndercut] = useState(true);
  const [curv, setCurv] = useState<CurvMode>("max");
  const [minWall, setMinWall] = useState<number | null>(null);
  const [devA, setDevA] = useState<string>("");
  const [devB, setDevB] = useState<string>("");
  const [zebra, setZebra] = useState({ count: 16, width: 0.5, direction: "vertical" as "horizontal" | "vertical" });
  const [combCurves, setCombCurves] = useState(5);
  const [combScale, setCombScale] = useState(1);
  const [out, setOut] = useState<Json | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<ProbeHit | null>(null);
  const [cont, setCont] = useState<Json | null>(null);
  const layer = useRef<AnalysisLayer | null>(null);
  const bodies = c.result?.bodies ?? [];
  const selRef = [...c.selection].find((r) => r.startsWith("face:") || r.startsWith("edge:")) ?? null;
  const edge = [...c.selection].find((r) => r.startsWith("edge:")) ?? st.edge;

  // The overlay lives as long as the panel.
  useEffect(() => {
    if (!c.overlay) return;
    const l = new AnalysisLayer(c.overlay);
    layer.current = l;
    return () => {
      l.dispose();
      layer.current = null;
    };
  }, [c.overlay]);

  const direction = pull === "selection" ? selRef : pull;
  const request = useMemo((): Json | null => {
    switch (mode) {
      case "draft": return direction ? { kind: "draft", direction, flip, min_angle_deg: minAngle, undercut } : null;
      case "curvature": return { kind: "curvature" };
      case "thickness": return { kind: "thickness", ...(minWall ? { min_thickness: minWall } : {}) };
      case "deviation": return devA && devB && devA !== devB ? { kind: "deviation", part: devA, other: devB } : null;
      case "comb": return selRef ? { kind: "comb", ...(selRef.startsWith("edge:") ? { edge: selRef } : { face: selRef, curves: combCurves }) } : null;
      default: return null;
    }
  }, [mode, direction, flip, minAngle, undercut, minWall, devA, devB, selRef, combCurves]);
  const resultKey = modelKeyOf(bodies);

  // Run the analysis when its inputs or the model change.
  useEffect(() => {
    setOut(null);
    setError(null);
    setProbe(null);
    if (!request || !c.regen.analyze || !st.on || c.offline) return;
    const ac = new AbortController();
    setBusy(true);
    const t = setTimeout(() => {
      c.regen.analyze!({ tab: c.tabId, mesh: true, ...request }, ac.signal)
        .then((o) => setOut(o))
        .catch((e) => !ac.signal.aborted && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => !ac.signal.aborted && setBusy(false));
    }, 150);
    return () => {
      clearTimeout(t);
      ac.abort();
      setBusy(false);
    };
  }, [request ? JSON.stringify(request) : "", resultKey, st.on, c.tabId, c.offline]);

  // Edge continuity for the zebra readout.
  useEffect(() => {
    setCont(null);
    if (mode !== "zebra" || !edge || !c.regen.analyze || c.offline) return;
    const ac = new AbortController();
    c.regen.analyze({ tab: c.tabId, kind: "continuity", edge }, ac.signal).then(setCont, (e) => !ac.signal.aborted && setCont({ error: e instanceof Error ? e.message : String(e) }));
    return () => ac.abort();
  }, [mode, edge, resultKey, c.tabId]);

  // Colour scale for the current mode: [lo, hi] and a value → colour function.
  const scale = useMemo(() => {
    // A result for the mode just left is not drawn in the new one.
    if (!out || out.kind !== mode) return null;
    const bs = (out.bodies as BodyOut[]) ?? [];
    const val = (b: BodyOut): Float32Array => {
      const m = b.mesh as Json | undefined;
      if (!m) return new Float32Array(0);
      if (mode === "curvature") {
        const kmin = f32(String(m.kmin)), kmax = f32(String(m.kmax));
        return kmin.map((a, i) => (curv === "gaussian" ? a * kmax[i] : curv === "mean" ? (a + kmax[i]) / 2 : curv === "min" ? a : kmax[i]));
      }
      return f32(String(m.values ?? ""));
    };
    const values = bs.map(val);
    let lo = Infinity, hi = -Infinity;
    for (const v of values) for (const x of v) if (Number.isFinite(x) && !(mode === "thickness" && x < 0)) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const signed = mode === "curvature" || mode === "deviation";
    if (signed) { const m = Math.max(Math.abs(lo), Math.abs(hi), 1e-9); lo = -m; hi = m; }
    return { bodies: bs, values, lo, hi, signed };
  }, [out, curv, mode]);

  const colorsFor = (b: BodyOut, values: Float32Array): Float32Array => {
    const n = values.length;
    const col = new Float32Array(n * 3);
    const stops = RAMP.map(tokenColor);
    if (mode === "draft") {
      const pos = tokenColor("--analysis-positive"), neg = tokenColor("--analysis-negative"), req = tokenColor("--analysis-requires"), und = tokenColor("--analysis-undercut");
      const under = (b.mesh as Json)?.undercut ? f32(String((b.mesh as Json).undercut)) : null;
      for (let i = 0; i < n; i++) {
        const a = values[i];
        const k = (under?.[i] ?? 0) >= 0.5 ? und : a >= minAngle - 1e-6 ? pos : a <= -minAngle + 1e-6 ? neg : req;
        col.set([k.r, k.g, k.b], i * 3);
      }
      return col;
    }
    const none = tokenColor("--analysis-none");
    const { lo, hi } = scale!;
    for (let i = 0; i < n; i++) {
      const v = values[i];
      if (!Number.isFinite(v) || (mode === "thickness" && v < 0)) { col.set([none.r, none.g, none.b], i * 3); continue; }
      // Thin walls are the warning colour (the ramp's hot end).
      const t = mode === "thickness" ? 1 - (v - lo) / Math.max(hi - lo, 1e-9) : (v - lo) / Math.max(hi - lo, 1e-9);
      col.set(ramp(t, stops), i * 3);
    }
    return col;
  };

  // Draw.
  useEffect(() => {
    const l = layer.current;
    if (!l) return;
    // The FEA section draws its own field (and animates it).
    if (mode === "stress") return;
    if (!st.on) return l.clear();
    if (mode === "zebra") return l.showZebra(zebra);
    if (mode === "comb") {
      if (!out || out.kind !== "comb") return l.clear();
      return l.showComb((out.combs as CombLine[]) ?? [], Number(out.scale ?? 0) * combScale);
    }
    if (!scale) return l.clear();
    const list: OverlayBody[] = scale.bodies.flatMap((b, k) => {
      if (!b.mesh) return [];
      const m = b.mesh as Json;
      const values = scale.values[k];
      return [{ id: b.id, positions: f32(String(m.positions)), normals: f32(String(m.normals)), indices: u32(String(m.indices)), faces: (m.faces as [string, number, number][]) ?? [], values, colors: colorsFor(b, values) }];
    });
    l.show(list);
  }, [scale, mode, st.on, c.theme, minAngle, resultKey, out, combScale]);
  useEffect(() => {
    if (mode === "zebra" && st.on) layer.current?.updateZebra(zebra);
  }, [zebra]);
  // Zebra follows the parts as they rebuild and as the theme changes.
  useEffect(() => {
    if (mode === "zebra" && st.on) layer.current?.showZebra(zebra);
  }, [resultKey, c.theme]);

  // Probe: the value under the pointer.
  useEffect(() => {
    const dom = c.overlay?.dom;
    if (!dom || mode === "zebra" || mode === "stress") return;
    const move = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect();
      setProbe(layer.current?.probe(e.clientX - r.left, e.clientY - r.top) ?? null);
    };
    const leave = () => setProbe(null);
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerleave", leave);
    return () => {
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerleave", leave);
    };
  }, [c.overlay, mode]);

  if (c.offline) return <EmptyState size="sm" icon={ServerOff} title={phrase("Analysis needs a Thrivima server")} description={c.offline} />;
  if (!bodies.length) return <EmptyState size="sm" icon={Gauge} title={phrase("No parts yet")} description="Extrude a sketch to make a part; draft, curvature, thickness and zebra stripes show on it here." />;
  const L = (mm: number) => formatLength(mm, c.units);
  const select = (ref: string) => c.setSelection(new Set([ref]));
  const partOptions = bodies.map((b) => ({ value: b.id, label: b.name ?? b.id }));

  return (
    <div className="ps-analysis" aria-busy={busy}>
      <div className="ps-analysis-row">
        <Select aria-label={phrase("Analysis mode")} value={mode} onValueChange={(v) => setAnalysisState({ mode: v as AnalysisMode, on: true })} options={MODES} size={28} />
        <Checkbox checked={st.on} onCheckedChange={(on) => setAnalysisState({ on })} label="Show on model" />
      </div>

      {mode === "draft" && (
        <section className="ps-analysis-params" aria-label={phrase("Draft settings")}>
          <label className="ps-analysis-field"><span>{phrase("Pull direction")}</span>
            <Select value={pull} onValueChange={setPull} options={PULLS.map((p) => (p.value === "selection" ? { ...p, label: selRef ? `Selected: ${c.describe(selRef)}` : p.label, disabled: !selRef } : p))} size={28} />
          </label>
          <div className="ps-analysis-row">
            <label className="ps-analysis-field"><span>{phrase("Min draft")}</span><NumberInput value={minAngle} unit="°" min={0} max={89} step={0.5} onChange={(_, v) => v != null && setMinAngle(v)} /></label>
            <Checkbox checked={flip} onCheckedChange={setFlip} label="Flip" />
            <Checkbox checked={undercut} onCheckedChange={setUndercut} label="Undercut" />
          </div>
          {pull === "selection" && !selRef && <p className="ps-analysis-hint">{phrase("Select a planar face (its normal), a round face (its axis) or a straight edge.")}</p>}
        </section>
      )}
      {mode === "curvature" && (
        <Segmented aria-label={phrase("Curvature")} value={curv} onValueChange={(v) => setCurv(v as CurvMode)} fullWidth options={[{ value: "max", label: "Max" }, { value: "min", label: "Min" }, { value: "mean", label: "Mean" }, { value: "gaussian", label: "Gaussian" }]} />
      )}
      {mode === "thickness" && (
        <label className="ps-analysis-field"><span>{phrase("Thinnest allowed")}</span><NumberInput value={minWall ?? ""} unit="mm" min={0} step={0.1} onChange={(_, v) => setMinWall(v && v > 0 ? v : null)} /></label>
      )}
      {mode === "deviation" && (
        <section className="ps-analysis-params" aria-label={phrase("Deviation parts")}>
          <label className="ps-analysis-field"><span>{phrase("Part")}</span><Select value={devA || undefined} onValueChange={setDevA} options={partOptions} size={28} placeholder={phrase("Choose a part")} /></label>
          <label className="ps-analysis-field"><span>{phrase("Compared with")}</span><Select value={devB || undefined} onValueChange={setDevB} options={partOptions.filter((o) => o.value !== devA)} size={28} placeholder={phrase("Choose a part")} /></label>
          {bodies.length < 2 && <p className="ps-analysis-hint">Deviation compares two parts; this Component has one.</p>}
        </section>
      )}
      {mode === "zebra" && (
        <section className="ps-analysis-params" aria-label={phrase("Zebra stripes")}>
          <label className="ps-analysis-field"><span>{phrase("Stripes")}</span><Slider value={zebra.count} min={4} max={40} step={1} showValue onValueChange={(count) => setZebra({ ...zebra, count })} /></label>
          <label className="ps-analysis-field"><span>{phrase("Width")}</span><Slider value={zebra.width} min={0.1} max={0.9} step={0.05} showValue formatValue={(v) => `${Math.round(v * 100)}%`} onValueChange={(width) => setZebra({ ...zebra, width })} /></label>
          <Segmented aria-label={phrase("Stripe direction")} value={zebra.direction} onValueChange={(d) => setZebra({ ...zebra, direction: d as "horizontal" | "vertical" })} fullWidth options={[{ value: "horizontal", label: "Horizontal" }, { value: "vertical", label: "Vertical" }]} />
          <div className="ps-analysis-cont" aria-live="polite">
            <h4>{phrase("Edge continuity")}</h4>
            {!edge ? <p className="ps-analysis-hint">{phrase("Select an edge to read how its faces meet (G0, G1, G2).")}</p>
              : !cont ? <Spinner size={12} label="Measuring the edge" />
              : cont.error ? <p className="ps-analysis-error">{String(cont.error)}</p>
              : <dl>
                  <div><dt>{phrase("Edge")}</dt><dd>{c.describe(String(cont.edge))}</dd></div>
                  <div><dt>{phrase("Continuity")}</dt><dd><strong className={`ps-analysis-class ps-analysis-class--${String(cont.class).toLowerCase()}`}>{String(cont.class)}</strong></dd></div>
                  <div><dt>{phrase("Meaning")}</dt><dd>{String(cont.meaning ?? "")}</dd></div>
                  {cont.radius_a_mm !== undefined && <div><dt>{phrase("Radius each side")}</dt><dd className="num">{cont.radius_a_mm == null ? "flat" : L(Number(cont.radius_a_mm))} · {cont.radius_b_mm == null ? "flat" : L(Number(cont.radius_b_mm))}</dd></div>}
                  {cont.max_angle_deg !== undefined && <div><dt>{phrase("Normal angle")}</dt><dd className="num">{Number(cont.max_angle_deg).toFixed(3)}°</dd></div>}
                </dl>}
          </div>
        </section>
      )}
      {mode === "comb" && (
        <section className="ps-analysis-params" aria-label={phrase("Curvature comb")}>
          {!selRef ? <p className="ps-analysis-hint">{phrase("Select an edge, or a face for combs along its iso-curves. Combs of two faces meet at their seam: without a step there the seam is curvature-continuous (G2).")}</p>
            : <>
                {selRef.startsWith("face:") && <label className="ps-analysis-field"><span>{phrase("Curves each way")}</span><Slider value={combCurves} min={1} max={15} step={1} showValue onValueChange={setCombCurves} /></label>}
                {/* check-ui-allow glyph-icon: the multiplication sign of a scale factor in a value label (1.5×), not an icon */}
                <label className="ps-analysis-field"><span>{phrase("Tooth length")}</span><Slider value={combScale} min={0.1} max={4} step={0.1} showValue formatValue={(v) => `${v.toFixed(1)}×`} onValueChange={setCombScale} /></label>
                {out && out.kind === "comb" && <dl className="ps-analysis-cont">
                  <div><dt>{phrase("Curvature")}</dt><dd className="num">{Number(out.k_min).toFixed(4)} … {Number(out.k_max).toFixed(4)} /mm</dd></div>
                  <div><dt>{phrase("Smallest radius")}</dt><dd className="num">{Math.max(Math.abs(Number(out.k_min)), Math.abs(Number(out.k_max))) > 1e-9 ? L(1 / Math.max(Math.abs(Number(out.k_min)), Math.abs(Number(out.k_max)))) : "flat"}</dd></div>
                </dl>}
              </>}
        </section>
      )}

      {mode === "stress" && (
        <Suspense fallback={<p className="ps-analysis-wait"><Spinner size={12} label="Loading structural analysis" /></p>}>
          {/* Keyed: a run, an open item or an error belongs to the Component it was made on. */}
          <FeaSection key={`${c.doc.id}:${c.tabId}`} c={c} layer={layer} on={st.on} />
        </Suspense>
      )}
      {busy && <p className="ps-analysis-wait"><Spinner size={12} label="Analysing" /></p>}
      {error && <p className="ps-analysis-error" role="alert">{error}</p>}
      {out && out.kind === mode && scale && mode !== "comb" && <Legend mode={mode} lo={scale.lo} hi={scale.hi} curv={curv} units={c.units} out={out} />}
      {out && mode !== "zebra" && mode !== "comb" && (
        <div className="ps-analysis-probe" aria-live="polite">
          {probe ? <ProbeText mode={mode} curv={curv} hit={probe} describe={c.describe} units={c.units} /> : <span className="ps-analysis-hint">{phrase("Hover over the model to probe it.")}</span>}
        </div>
      )}
      {out && out.kind === mode && <Findings mode={mode} out={out} units={c.units} describe={c.describe} select={select} />}

      <div className="ps-analysis-row ps-analysis-actions">
        <Button size="sm" variant="ghost" icon={Camera} onClick={() => void saveScreenshot(c.viewport.current, `${c.doc.name}-${mode}`)} {...why(!st.on && "Turn on Show on model first.")}>{phrase("Save image")}</Button>
      </div>
    </div>
  );
}

function Legend({ mode, lo, hi, curv, units, out }: { mode: AnalysisMode; lo: number; hi: number; curv: CurvMode; units: AnalysisContext["units"]; out: Json }) {
  if (mode === "draft") {
    const s = (out.summary ?? {}) as Record<string, number>;
    return (
      <ul className="ps-analysis-legend" aria-label={phrase("Legend")}>
        {DRAFT_CLASSES.map(([k, token, label]) => <li key={k}><span className="ps-analysis-swatch" style={{ background: `var(${token})` }} />{label}<span className="num">{s[k] ?? 0}</span></li>)}
        <li><span className="ps-analysis-swatch" style={{ background: "var(--analysis-undercut)" }} />{phrase("Undercut")}<span className="num">{s.undercut_faces ?? 0}</span></li>
      </ul>
    );
  }
  const fmt = (v: number) => (mode === "curvature" ? `${v.toFixed(curv === "gaussian" ? 4 : 3)} /mm${curv === "gaussian" ? "²" : ""}` : formatLength(v, units));
  const grad = `linear-gradient(to right, ${(mode === "thickness" ? [...RAMP].reverse() : RAMP).map((t) => `var(${t})`).join(", ")})`;
  const caption = mode === "curvature" ? "concave · flat · convex" : mode === "thickness" ? "thin · thick" : "inside · on · outside";
  return (
    <div className="ps-analysis-scale" aria-label={phrase("Legend")}>
      <div className="ps-analysis-gradient" style={{ background: grad }} />
      <div className="ps-analysis-scale-labels num"><span>{fmt(lo)}</span><span>{caption}</span><span>{fmt(hi)}</span></div>
    </div>
  );
}

function ProbeText({ mode, curv, hit, describe, units }: { mode: AnalysisMode; curv: CurvMode; hit: ProbeHit; describe(r: string): string; units: AnalysisContext["units"] }) {
  const where = hit.face ? describe(hit.face) : "";
  const v = hit.value;
  let text: string;
  if (mode === "draft") text = `Draft ${v.toFixed(2)}°`;
  else if (mode === "curvature") text = curv === "gaussian" ? `Gaussian ${v.toFixed(5)} /mm²` : Math.abs(v) < 1e-9 ? "Flat" : `R ${formatLength(1 / Math.abs(v), units)} ${v > 0 ? "(convex)" : "(concave)"}`;
  else if (mode === "thickness") text = v < 0 ? "No opposite wall" : `Wall ${formatLength(v, units)}`;
  else text = `Deviation ${formatLength(v, units)}`;
  return <span><strong className="num">{text}</strong>{where && <> {phrase("on")} {where}</>}</span>;
}

function Findings({ mode, out, units, describe, select }: { mode: AnalysisMode; out: Json; units: AnalysisContext["units"]; describe(r: string): string; select(r: string): void }) {
  const bodies = (out.bodies as BodyOut[]) ?? [];
  const L = (mm: number) => formatLength(mm, units);
  const Face = ({ r, note }: { r: string; note: string }) => <li><button type="button" className="ps-analysis-face" onClick={() => select(r)}>{describe(r)}</button><span className="num">{note}</span></li>;
  if (mode === "draft") {
    const need = bodies.flatMap((b) => b.faces).filter((f) => f.class === "requires_draft" || f.class === "straddle" || f.undercut_area_mm2);
    return need.length ? (
      <section className="ps-analysis-findings"><h4>Faces to fix ({need.length})</h4>
        <ul>{need.map((f) => <Face key={String(f.ref)} r={String(f.ref)} note={f.undercut_area_mm2 ? `undercut ${Number(f.undercut_area_mm2).toFixed(1)} mm²` : `${String(f.class).replace("_", " ")}, ${Number(f.min_deg).toFixed(2)}° to ${Number(f.max_deg).toFixed(2)}°`} />)}</ul>
      </section>
    ) : <p className="ps-analysis-ok">{phrase("Every face has at least the minimum draft and nothing is undercut.")}</p>;
  }
  if (mode === "curvature") return (
    <section className="ps-analysis-findings"><h4>{phrase("Smallest radius")}</h4>
      <ul>{bodies.map((b) => b.min_radius_face ? <Face key={b.id} r={String(b.min_radius_face)} note={`R ${L(Number(b.min_radius_mm))} ${b.min_radius_convex ? "convex" : "concave"}`} /> : <li key={b.id}>{b.name}: flat faces only</li>)}</ul>
      {bodies[0] && <Histogram rows={(bodies[0].histogram as Json[]) ?? []} />}
    </section>
  );
  if (mode === "thickness") return (
    <section className="ps-analysis-findings"><h4>{phrase("Thinnest wall")}</h4>
      <ul>{bodies.map((b) => b.at_face ? <Face key={b.id} r={String(b.at_face)} note={`${L(Number(b.min_mm))}${b.below_min ? " — below the minimum" : ""}`} /> : <li key={b.id}>{b.name}: no opposite wall found</li>)}</ul>
    </section>
  );
  if (mode === "deviation") return (
    <dl className="ps-analysis-stats"><div><dt>{phrase("Max")}</dt><dd className="num">{L(Number(out.max_mm))}</dd></div><div><dt>{phrase("Mean")}</dt><dd className="num">{L(Number(out.mean_mm))}</dd></div><div><dt>RMS</dt><dd className="num">{L(Number(out.rms_mm))}</dd></div></dl>
  );
  return null;
}

function Histogram({ rows }: { rows: Json[] }) {
  const max = Math.max(1e-9, ...rows.map((r) => Number(r.area_mm2)));
  return (
    <ul className="ps-analysis-hist" aria-label={phrase("Surface area by radius of curvature")}>
      {rows.map((r, i) => (
        <li key={i}>
          <span>{r.flat ? "flat" : r.to_mm == null ? `> ${r.from_mm} mm` : `${r.from_mm}–${r.to_mm} mm`}</span>
          <span className="ps-analysis-bar"><span style={{ width: `${(Number(r.area_mm2) / max) * 100}%` }} /></span>
          <span className="num">{Number(r.area_mm2).toFixed(0)} mm²</span>
        </li>
      ))}
    </ul>
  );
}
