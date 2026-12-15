/**
 * Insert curve (feat/sketch-depth), loaded on demand: an airfoil, an
 * equation curve, text, an SVG drawing, or the section of the model at the
 * sketch plane. The generated geometry shows as a ghost while the values
 * change, with what it measures (its deviation from the true curve, its
 * points, the change in degrees of freedom); Done inserts it as one undo step.
 */
import { phrase } from "../../../i18n";
import { useEffect, useMemo, useState } from "react";
import { Field } from "../../../ui/components/Field";
import { FloatingPanel } from "../../../ui/components/FloatingPanel";
import { Input } from "../../../ui/components/Input";
import { NumberInput } from "../../../ui/components/NumberInput";
import { Segmented } from "../../../ui/components/Segmented";
import { Textarea } from "../../../ui/components/Textarea";
import type { LengthUnit } from "../../../ui/format";
import { entityPolyline } from "../scene";
import { pointMap, type Frame, type Sketch, type SolveResult } from "../sketchModel";
import type { P } from "./build";
import { hiddenIds } from "./meta";
import { airfoil, equationCurve, text as strokeText } from "./generators";
import { FONT_NAME } from "./strokeFont";
import { importSvg } from "./svgImport";
import { sectionToSketch, type MeshInput } from "./section";
import { copyEntities, pasteClip } from "./modify2";
import { api } from "../../../api/http";
import { uploadBlob } from "../../../import/upload";
import { SketchInsertCurve } from "../icons/depth";
import { sketchUnits } from "./prefs";

export type InsertKind = "airfoil" | "equation" | "text" | "svg" | "dxf" | "section";

export interface InsertPanelProps {
  sketch: Sketch;
  frame: Frame;
  meshes: readonly MeshInput[];
  solve(s: Sketch): SolveResult | null;
  parseValue?(text: string, kind: "length" | "angle"): { value: number; expr?: string } | { error: string };
  onPreview(lines: P[][]): void;
  onInsert(r: { sketch: Sketch; construction: string[]; label: string; summary: string }): void;
  onCancel(): void;
  onHelp(): void;
  /** Opens on this kind (commands and the e2e pick one). */
  initial?: InsertKind;
}

type Draft = Record<string, string>;
const DEFAULTS_MM: Record<InsertKind, Draft> = {
  airfoil: { naca: "2412", chord: "100", x: "0", y: "0", angle: "0", tol: "0.01", te: "closed" },
  equation: { x: "20*cos(t)", y: "10*sin(t)", t0: "0", t1: "6.283185307", ox: "0", oy: "0", tol: "0.01" },
  text: { text: "THRIVIMA", height: "8", x: "0", y: "0", angle: "0" },
  svg: { svg: "", width: "", x: "0", y: "0" },
  dxf: { x: "0", y: "0" },
  section: { mode: "curves", tol: "0.01" },
};
const DEFAULTS_IN: Record<InsertKind, Draft> = {
  airfoil: { naca: "2412", chord: "4", x: "0", y: "0", angle: "0", tol: "0.001", te: "closed" },
  equation: { x: "20*cos(t)", y: "10*sin(t)", t0: "0", t1: "6.283185307", ox: "0", oy: "0", tol: "0.001" },
  text: { text: "THRIVIMA", height: "0.5", x: "0", y: "0", angle: "0" },
  svg: { svg: "", width: "", x: "0", y: "0" },
  dxf: { x: "0", y: "0" },
  section: { mode: "curves", tol: "0.001" },
};
export const defaultInsertDrafts = (unit: LengthUnit): Record<InsertKind, Draft> => (unit === "in" ? DEFAULTS_IN : DEFAULTS_MM);
const KINDS: { value: InsertKind; label: string }[] = [
  { value: "airfoil", label: "Airfoil" },
  { value: "equation", label: "Equation" },
  { value: "text", label: "Text" },
  { value: "svg", label: "SVG" },
  { value: "dxf", label: "DXF" },
  { value: "section", label: "Section" },
];
const n = (t: string | undefined) => {
  const v = Number.parseFloat(t ?? "");
  return Number.isFinite(v) ? v : null;
};
const UNIT_SCALE_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, ft: 304.8 };
/** Parse a typed length in `unit` (or with an explicit unit suffix) to millimetres. */
export function parseInsertLength(text: string | undefined, unit: LengthUnit, parseValue?: InsertPanelProps["parseValue"]): number | null {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  if (parseValue) {
    const r = parseValue(trimmed, "length");
    return "error" in r ? null : r.value;
  }
  const m = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)\s*(mm|cm|m|in|ft|")?$/i.exec(trimmed.replace(/[−‒–—]/g, "-"));
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return null;
  const suffix = m[2]?.toLowerCase();
  return suffix ? v * UNIT_SCALE_MM[suffix] : unit === "in" ? v * 25.4 : v;
}
/** Parse a typed angle (degrees, optionally with `°` or `deg`). */
export function parseInsertAngle(text: string | undefined, parseValue?: InsertPanelProps["parseValue"]): number | null {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  if (parseValue) {
    const r = parseValue(trimmed, "angle");
    return "error" in r ? null : r.value;
  }
  const v = Number.parseFloat(trimmed.replace(/°|\bdeg\b/gi, ""));
  return Number.isFinite(v) ? v : null;
}
const mm = (v: number) => `${+v.toFixed(4)} mm`;

interface Outcome {
  sketch: Sketch;
  construction: string[];
  made: string[];
  label: string;
  /** Measured numbers, in words, for the panel and the toast. */
  facts: string[];
}

/** A DXF as the server's reader (gc-dxf, the app's DXF import) answers it: each layer's sketch geometry. */
type DxfRead = { name: string; unit: string; layers: { name: string; entities: number; open_ends?: number; geometry?: Sketch }[]; skipped?: Record<string, number> } | { error: string } | { loading: string };

/** The open document's id, from the route (#/d/<id>/…): the DXF reader runs on the server, per document. */
const docIdOfRoute = () => /#\/d\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null;

export default function InsertPanel(p: InsertPanelProps) {
  const [kind, setKind] = useState<InsertKind>(p.initial ?? "airfoil");
  const [dxf, setDxf] = useState<DxfRead | null>(null);
  const readDxf = async (file: File) => {
    const doc = docIdOfRoute();
    if (!doc) return setDxf({ error: "DXF is read on the server: open a document saved there." });
    setDxf({ loading: file.name });
    try {
      const { hash } = await uploadBlob(doc, file, () => {});
      const r = await api<Exclude<DxfRead, { error: string } | { loading: string }>>("POST", `/documents/${encodeURIComponent(doc)}/blobs/${hash}/dxf`, { layers: "single" });
      setDxf({ ...r, name: file.name });
    } catch (e) {
      setDxf({ error: e instanceof Error ? e.message : String(e) });
    }
  };
  const lenUnit = sketchUnits();
  const [drafts, setDrafts] = useState<Record<InsertKind, Draft>>(() => defaultInsertDrafts(lenUnit));
  const d = drafts[kind];
  const set = (k: string, v: string) => setDrafts((all) => ({ ...all, [kind]: { ...all[kind], [k]: v } }));

  const outcome = useMemo((): Outcome | { error: string } => {
    const s = p.sketch;
    const len = (t: string | undefined) => parseInsertLength(t, lenUnit, p.parseValue);
    const ang = (t: string | undefined) => parseInsertAngle(t, p.parseValue);
    switch (kind) {
      case "airfoil": {
        const chord = len(d.chord);
        if (chord == null) return { error: "Enter the chord." };
        const r = airfoil(s, { code: d.naca, chord, origin: [len(d.x) ?? 0, len(d.y) ?? 0], angle: ang(d.angle) ?? 0, tol: len(d.tol) ?? 0.01, trailingEdge: d.te === "open" ? "open" : "closed" });
        if ("error" in r) return r;
        return { sketch: r.sketch, construction: r.construction, made: r.made, label: `Airfoil ${r.report.detail.code}`, facts: [`Deviation ${mm(r.report.deviation)} (tolerance ${mm(r.report.tolerance)})`, `${r.report.points} fit points`, `Thickest ${mm(r.report.detail.max_thickness_mm as number)} at ${Math.round((r.report.detail.at_chord as number) * 100)} % chord`] };
      }
      case "equation": {
        const t0 = n(d.t0), t1 = n(d.t1);
        if (t0 == null || t1 == null) return { error: "Enter the range of t." };
        const r = equationCurve(s, { x: d.x, y: d.y, t0, t1, origin: [len(d.ox) ?? 0, len(d.oy) ?? 0], tol: len(d.tol) ?? 0.01 });
        if ("error" in r) return r;
        return { sketch: r.sketch, construction: [], made: r.made, label: "Equation curve", facts: [`Deviation ${mm(r.report.deviation)} (tolerance ${mm(r.report.tolerance)})`, `${r.report.points} fit points`, r.report.detail.closed === "yes" ? "Closed: a region" : "Open"] };
      }
      case "text": {
        const h = len(d.height);
        if (h == null) return { error: "Enter the height." };
        const r = strokeText(s, { text: d.text, at: [len(d.x) ?? 0, len(d.y) ?? 0], height: h, angle: ang(d.angle) ?? 0 });
        if ("error" in r) return r;
        return { sketch: r.sketch, construction: [], made: r.made, label: "Text", facts: [`${r.made.length} strokes, ${mm(r.report.detail.width_mm as number)} wide`, r.report.detail.missing ? `No glyph for: ${r.report.detail.missing}` : `Every character drawn`] };
      }
      case "svg": {
        if (!d.svg.trim()) return { error: "Paste SVG, or open an .svg file." };
        const w = d.width.trim() ? len(d.width) : null;
        const r = importSvg(s, d.svg, { at: [len(d.x) ?? 0, len(d.y) ?? 0], ...(w ? { width: w } : {}) });
        if (!r.ok) return { error: r.error };
        const counts = Object.entries(r.report.entities).map(([k, v]) => `${v} ${k}${v > 1 ? "s" : ""}`).join(", ");
        const skipped = Object.entries(r.report.skipped).map(([k, v]) => `${v} ${k}`).join(", ");
        return { sketch: r.sketch, construction: [], made: r.made, label: "Insert SVG", facts: [counts, `${mm(r.report.size[0])} × ${mm(r.report.size[1])}`, r.report.arcDeviation ? `Arcs as Béziers within ${mm(r.report.arcDeviation)}` : "Arcs kept as arcs", ...(skipped ? [`Skipped: ${skipped}`] : [])] };
      }
      case "dxf": {
        if (!dxf) return { error: "Open a DXF file." };
        if ("loading" in dxf) return { error: `Reading ${dxf.loading}…` };
        if ("error" in dxf) return { error: dxf.error };
        const layers = dxf.layers.filter((l) => l.geometry && l.geometry.entities.length);
        if (!layers.length) return { error: "The DXF has no geometry the sketch can take." };
        const pts = layers.flatMap((l) => l.geometry!.points);
        const box = { x0: Math.min(...pts.map((q) => q.x)), y0: Math.min(...pts.map((q) => q.y)), x1: Math.max(...pts.map((q) => q.x)), y1: Math.max(...pts.map((q) => q.y)) };
        const offset: P = [(len(d.x) ?? 0) - (box.x0 + box.x1) / 2, (len(d.y) ?? 0) - (box.y0 + box.y1) / 2];
        let cur = s;
        const made: string[] = [];
        for (const l of layers) {
          const g = l.geometry!;
          const clip = copyEntities({ points: g.points, entities: g.entities, constraints: g.constraints ?? [] }, [...g.entities.map((x) => x.id)]);
          if ("error" in clip) return clip;
          const r = pasteClip(cur, clip, { offset });
          if ("error" in r) return r;
          cur = r.sketch;
          made.push(...r.made);
        }
        const counts = layers.map((l) => `${l.name}: ${l.entities}`).join(", ");
        return { sketch: cur, construction: [], made, label: `Insert DXF ${dxf.name}`, facts: [`${made.length} curves from ${layers.length} layer${layers.length > 1 ? "s" : ""} (${counts})`, `Read in ${dxf.unit}`, `${mm(box.x1 - box.x0)} × ${mm(box.y1 - box.y0)}`, ...(dxf.skipped && Object.keys(dxf.skipped).length ? [`Skipped: ${Object.entries(dxf.skipped).map(([k, v]) => `${v} ${k}`).join(", ")}`] : [])] };
      }
      case "section": {
        if (!p.meshes.length) return { error: "There is no body to cut." };
        const r = sectionToSketch(s, p.meshes, p.frame, { tol: len(d.tol) ?? 0.01, mode: d.mode === "spline" ? "spline" : "curves" });
        if (!r.ok) return { error: r.error };
        const counts = Object.entries(r.report.entities).map(([k, v]) => `${v} ${k}${v > 1 ? "s" : ""}`).join(", ");
        return { sketch: r.sketch, construction: [], made: r.made, label: d.mode === "spline" ? "Fit curves to section" : "Intersection curve", facts: [counts, `Deviation from the section ${mm(r.report.deviation)} (tolerance ${mm(r.report.tolerance)})`] };
      }
    }
  }, [kind, d, p.sketch, p.meshes, p.frame, p.parseValue, dxf, lenUnit]);

  // DOF before and after, from the real solver.
  const dof = useMemo(() => {
    if ("error" in outcome) return null;
    const a = p.solve(p.sketch), b = p.solve(outcome.sketch);
    return a && b ? { before: a.dof, after: b.dof } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome]);

  useEffect(() => {
    if ("error" in outcome) return p.onPreview([]);
    const hidden = hiddenIds(outcome.sketch);
    const P0 = pointMap(outcome.sketch);
    p.onPreview(outcome.made.filter((id) => !hidden.has(id)).flatMap((id) => {
      const e = outcome.sketch.entities.find((x) => x.id === id);
      return e ? [entityPolyline(e, P0) as P[]] : [];
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome]);
  useEffect(() => () => p.onPreview([]), []); // eslint-disable-line react-hooks/exhaustive-deps

  const facts = "error" in outcome ? [] : [...outcome.facts, ...(dof ? [`DOF ${dof.before} → ${dof.after}`] : [])];
  const done = () => {
    if ("error" in outcome) return;
    p.onInsert({ sketch: outcome.sketch, construction: outcome.construction, label: outcome.label, summary: facts.join(" · ") });
  };

  const num = (k: string, label: string, unit?: string) => (
    <Field label={label} orientation="horizontal">
      <NumberInput value={d[k]} unit={unit} onChange={(t) => set(k, t)} aria-label={label} data-field={k} />
    </Field>
  );
  const txt = (k: string, label: string, hint?: string) => (
    <Field label={label} hint={hint} orientation="horizontal">
      <Input value={d[k]} onChange={(e) => set(k, e.currentTarget.value)} aria-label={label} data-field={k} spellCheck={false} />
    </Field>
  );

  return (
    <div className="sk-panel-area">
      <FloatingPanel title={phrase("Insert curve")} icon={SketchInsertCurve} persistKey="sketch-insert" className="sk-insert-panel" width={340} onDone={done} onCancel={p.onCancel} onHelp={p.onHelp} doneDisabledReason={"error" in outcome ? outcome.error : undefined}>
        <div className="sk-insert-form">
          <Segmented value={kind} onValueChange={(v) => setKind(v as InsertKind)} options={KINDS} size={28} aria-label={phrase("What to insert")} />
          {kind === "airfoil" && (
            <>
              {txt("naca", "NACA", "4 digits: camber %, its place in tenths, thickness %")}
              {num("chord", "Chord", lenUnit)}
              {num("x", "Leading edge X", lenUnit)}
              {num("y", "Leading edge Y", lenUnit)}
              {num("angle", "Chord angle", "°")}
              <Field label="Trailing edge" orientation="horizontal">
                <Segmented value={d.te} onValueChange={(v) => set("te", v)} options={[{ value: "closed", label: "Closed" }, { value: "open", label: "Open" }]} size={28} aria-label={phrase("Trailing edge")} />
              </Field>
              {num("tol", "Tolerance", lenUnit)}
            </>
          )}
          {kind === "equation" && (
            <>
              {txt("x", "x(t)", "radians; sin cos tan sqrt exp ln pi …")}
              {txt("y", "y(t)")}
              {num("t0", "t from")}
              {num("t1", "t to")}
              {num("ox", "Origin X", lenUnit)}
              {num("oy", "Origin Y", lenUnit)}
              {num("tol", "Tolerance", lenUnit)}
            </>
          )}
          {kind === "text" && (
            <>
              {txt("text", "Text", `${FONT_NAME}: single-stroke lines and arcs, not filled`)}
              {num("height", "Cap height", lenUnit)}
              {num("x", "Start X", lenUnit)}
              {num("y", "Start Y", lenUnit)}
              {num("angle", "Angle", "°")}
            </>
          )}
          {kind === "svg" && (
            <>
              <Field label="SVG" hint="Paste the file's text, or open it">
                <Textarea value={d.svg} onChange={(e) => set("svg", e.currentTarget.value)} rows={4} aria-label={phrase("SVG text")} data-field="svg" spellCheck={false} />
              </Field>
              <input
                type="file"
                accept=".svg,image/svg+xml"
                aria-label={phrase("Open an SVG file")}
                className="sk-insert-file"
                onChange={async (e) => {
                  const f = e.currentTarget.files?.[0];
                  if (f) set("svg", await f.text());
                }}
              />
              {num("width", "Width (optional)", lenUnit)}
              {num("x", "Centre X", lenUnit)}
              {num("y", "Centre Y", lenUnit)}
            </>
          )}
          {kind === "dxf" && (
            <>
              <Field label="DXF file" hint="Read by the server's DXF reader, as Import does; every layer comes in">
                <input
                  type="file"
                  accept=".dxf,image/vnd.dxf,application/dxf"
                  aria-label={phrase("Open a DXF file")}
                  className="sk-insert-file"
                  data-field="dxf"
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    if (f) void readDxf(f);
                  }}
                />
              </Field>
              {num("x", "Centre X", lenUnit)}
              {num("y", "Centre Y", lenUnit)}
            </>
          )}
          {kind === "section" && (
            <>
              <Field label="Make" orientation="horizontal">
                <Segmented value={d.mode} onValueChange={(v) => set("mode", v)} options={[{ value: "curves", label: "Lines and arcs" }, { value: "spline", label: "Fitted splines" }]} size={28} aria-label={phrase("Section as")} />
              </Field>
              {num("tol", "Tolerance", lenUnit)}
            </>
          )}
          <ul className="sk-insert-facts" aria-live="polite" data-testid="insert-facts">
            {"error" in outcome ? <li className="is-error">{outcome.error}</li> : facts.map((f) => <li key={f}>{f}</li>)}
          </ul>
        </div>
      </FloatingPanel>
    </div>
  );
}
