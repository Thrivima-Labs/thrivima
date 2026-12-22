/**
 * An FEA result read two ways: the verdict a designer acts on (safe or not
 * against their own target, what it would carry, where it is weakest, what
 * to change) and, collapsed under Engineering detail, every number the
 * server sent. Pure (it renders `out`), so FeaReadout.test.ts can check
 * without a browser that no value of the run became unreachable.
 */
import { phrase } from "../../i18n";
import { CircleAlert, CircleCheck, CircleHelp, CircleX } from "lucide-react";
import { Badge, Button } from "../../ui";
import { FAILURE_MODE, GLOSSARY, MESH_ERROR_OK_PCT, feaWords, plain, trustOf, type FeaAdviceAction, type Verdict } from "@graphicad/ai-core/src/verdict";

type Json = Record<string, unknown>;

/** Chip per verdict: a word and a glyph as well as a colour (solid badges, 4.86:1 or more in both themes). */
export const VERDICT_CHIP = {
  safe: { tone: "success", icon: CircleCheck },
  marginal: { tone: "warning", icon: CircleAlert },
  not_safe: { tone: "danger", icon: CircleX },
  unproven: { tone: "warning", icon: CircleHelp },
} as const satisfies Record<Verdict, { tone: string; icon: unknown }>;

/** 3 significant figures, the way the panel has always printed its numbers. */
export function fmt(v: unknown, digits = 3): string {
  const n = Number(v);
  return Number.isFinite(n) ? String(Number(n.toPrecision(digits))) : "—";
}
export function at(v: unknown): string {
  return Array.isArray(v) ? `(${v.map((x) => Number(x).toFixed(1)).join(", ")}) mm` : "";
}
const o = (v: unknown) => (v ?? {}) as Json;

/** The strength the material allows in the layer plane and across layers, MPa (the legend's "× allowable"). */
export function allowables(out: Json): { xy: number; z: number } {
  const m = o(out.material);
  return { xy: Number(o(m.yield_xy_mpa).value), z: Number(o(m.yield_z_mpa).value) };
}

export function wordsOf(out: Json, target: number, place: string | null) {
  const sf = o(out.min_safety_factor);
  const applied = o(out.equilibrium).applied_n as number[] | undefined;
  return feaWords({
    trust: trustOf(out),
    sf: Number(sf.value), target, governedBy: String(sf.governed_by ?? ""), heightMm: Number(o(out.critical_layer_band).height_mm),
    deflectionMm: Number(o(out.max_deflection).mm), appliedN: applied ? Math.hypot(...applied) : undefined, place,
  });
}

export interface VerdictProps {
  out: Json;
  target: number;
  place: string | null;
  advice: { text: string; action: FeaAdviceAction; button?: string };
  onAdvice?(a: FeaAdviceAction): void;
  /** Hands the part, its supports and loads to a shape study; offered when the part needs to change. */
  onReshape?(): void;
  busy?: boolean;
}

/** Whether the mesh and the set-up carry the number, and what to do when they do not. */
function Trust({ out }: { out: Json }) {
  const t = trustOf(out);
  if (!t) return null;
  const rows = t.reasons.filter((r) => r.level !== "good");
  return (
    <div className={`ps-fea-trust is-${t.level}`} data-trust={t.level}>
      <p>{t.summary}{rows[0] ? ` ${rows[0].fix}` : ""}</p>
      {rows.length > 1 && <ul>{rows.slice(1).map((r) => <li key={r.code}>{r.text} {r.fix}</li>)}</ul>}
    </div>
  );
}

const Gloss = ({ children }: { children: string }) => <span className="ps-legend-examples ps-fea-gloss">{children}</span>;

export function FeaVerdict({ out, target, place, advice, onAdvice, onReshape, busy }: VerdictProps) {
  const sf = o(out.min_safety_factor), band = o(out.critical_layer_band), vm = o(out.max_von_mises), mesh = o(out.mesh);
  const w = wordsOf(out, target, place);
  const chip = VERDICT_CHIP[w.verdict];
  const mode = FAILURE_MODE[String(sf.governed_by)];
  const allow = allowables(out).xy;
  const err = Math.abs(Number(mesh.volume_error_pct));
  return (
    <section className="ps-fea-verdict" data-verdict={w.verdict} aria-label={`Verdict: ${w.sentence}`}>
      <p className="ps-fea-headline">
        <Badge tone={chip.tone} variant="solid" icon={chip.icon} aria-label={`${w.label}: safety factor ${plain(Number(sf.value))}, target ${plain(target)}`}>{w.label}</Badge>
        <strong>{w.headline}</strong>
      </p>
      <p>{w.consequence}</p>
      <Trust out={out} />
      <dl className="ps-analysis-stats ps-fea-numbers" aria-label={phrase("Results")}>
        <div><dt>{phrase("Lowest safety factor")}</dt><dd className="num"><strong>{fmt(sf.value, 3)}</strong> (your target {plain(target)}){mode ? `, ${mode.term}` : ""}<Gloss>{mode ? `${GLOSSARY.safety_factor}. ${mode.term}: ${mode.gloss}` : GLOSSARY.safety_factor}</Gloss></dd></div>
        <div><dt>{phrase("Weakest layer")}</dt><dd className="num">{fmt(band.height_mm, 3)} mm of print height ({fmt(band.from_mm, 3)}–{fmt(band.to_mm, 3)} mm)<Gloss>{GLOSSARY.layer_band}</Gloss></dd></div>
        <div><dt>{phrase("Where")}</dt><dd>{w.where || "—"} <span className="num ps-legend-examples">{at(band.at_mm)}</span></dd></div>
        <div><dt>{phrase("Max stress (von Mises)")}</dt><dd className="num">{fmt(vm.mpa)} MPa{allow > 0 ? `, ${plain(Number(vm.mpa) / allow, 2)}× the ${plain(allow)} MPa allowed` : ""}<Gloss>{GLOSSARY.von_mises}</Gloss></dd></div>
        <div><dt>{phrase("Max deflection")}</dt><dd className="num">{fmt(o(out.max_deflection).mm)} mm<Gloss>{GLOSSARY.deflection}</Gloss></dd></div>
        <div><dt>{phrase("Mesh error")}</dt><dd className="num">{err < 0.01 ? "under 0.01" : plain(err, 1)} % ({err <= MESH_ERROR_OK_PCT ? `under ${MESH_ERROR_OK_PCT} % is fine` : `over ${MESH_ERROR_OK_PCT} %: try a smaller element size`})</dd></div>
      </dl>
      <div className="ps-fea-advice">
        <p><strong>{phrase("What to change:")}</strong> {advice.text}</p>
        {advice.button && onAdvice && <Button size="lg" variant="secondary" loading={busy} onClick={() => onAdvice(advice.action)}>{advice.button}</Button>}
        {onReshape && (w.verdict === "not_safe" || w.verdict === "marginal") && <Button size="lg" variant="ghost" onClick={onReshape} title={phrase("Bends the part to reach your target with these supports and loads")}>{phrase("Reshape it for these loads")}</Button>}
      </div>
    </section>
  );
}

/** Engineering detail lists the server's own keys (the names the agents and the REST reply use). */
const name = (k: string) => k;
function show(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "number") return String(Number.isInteger(v) ? v : Number(v.toPrecision(6)));
  if (Array.isArray(v)) return v.map(show).join(", ");
  if (typeof v === "object") {
    const x = v as Json;
    if ("value" in x) return `${show(x.value)}${x.source ? ` (${String(x.source)})` : ""}`;
    return Object.entries(x).map(([k, y]) => `${name(k)} ${show(y)}`).join("; ");
  }
  return String(v);
}

function Rows({ title, of, gloss }: { title: string; of: Json; gloss?: Record<string, string> }) {
  const e = Object.entries(of).filter(([, v]) => v !== undefined);
  return e.length ? (
    <>
      <h4>{title}</h4>
      <dl className="ps-analysis-stats">
        {e.map(([k, v]) => <div key={k}><dt>{name(k)}{gloss?.[k] && <Gloss>{gloss[k]}</Gloss>}</dt><dd className="num">{show(v)}</dd></div>)}
      </dl>
    </>
  ) : null;
}

/** Every number of the run, collapsed: the engineer's view. Nothing the panel ever showed is missing from it. */
export function FeaDetail({ out }: { out: Json }) {
  const mesh = o(out.mesh), t = o(out.timings_ms);
  const vErr = Number(mesh.volume_error_pct);
  const { sentence, notes, worst_elements, material, mesh: _m, timings_ms: _t, solver, equilibrium, min_safety_factor, critical_layer_band, max_von_mises, max_deflection, field: _f, legends: _l, setup: _s, ...rest } = out;
  return (
    <details className="ps-fea-notes ps-fea-detail">
      <summary>{phrase("Engineering detail")}</summary>
      <p><a href="#ps-fea-how">{phrase("How these numbers are made")}</a></p>
      <p className="num">{String(sentence ?? "")}</p>
      <dl className="ps-analysis-stats">
        <div><dt>{phrase("Mesh")}</dt><dd className="num">{String(mesh.tets)} tetrahedra, {fmt(out.element_size_mm)} mm{out.element_size_auto ? " (auto)" : ""}</dd></div>
        <div><dt>{phrase("Mesh volume vs part")}</dt><dd className="num">{vErr >= 0 ? "+" : ""}{fmt(vErr, 2)} %</dd></div>
        <div><dt>{phrase("Solved in")}</dt><dd className="num">{fmt(Number(t.total) / 1000, 3)} s{out.reused ? " (reused)" : ""}</dd></div>
      </dl>
      <Rows title={phrase("Weakest spot")} of={o(min_safety_factor)} gloss={{ governed_by: FAILURE_MODE[String(o(min_safety_factor).governed_by)]?.gloss ?? "" }} />
      <Rows title={phrase("Critical layer band")} of={o(critical_layer_band)} gloss={{ height_mm: GLOSSARY.layer_band }} />
      <Rows title={phrase("Largest stress")} of={o(max_von_mises)} gloss={{ mpa: GLOSSARY.von_mises }} />
      <Rows title={phrase("Largest movement")} of={o(max_deflection)} />
      <Rows title={phrase("Mesh")} of={mesh} gloss={{ tets: GLOSSARY.tetrahedra, element_size: GLOSSARY.element_size, volume_error_pct: GLOSSARY.mesh_error }} />
      <Rows title={phrase("Solver")} of={o(solver)} gloss={{ relative_residual: GLOSSARY.residual }} />
      <Rows title={phrase("Equilibrium")} of={o(equilibrium)} gloss={{ imbalance_n: GLOSSARY.equilibrium }} />
      <Rows title={phrase("Timings, ms")} of={t} />
      <Rows title={phrase("Material")} of={o(material)} />
      <Rows title={phrase("Run")} of={rest} />
      {Array.isArray(worst_elements) && <Rows title={phrase("Five worst elements")} of={Object.fromEntries((worst_elements as Json[]).map((x, i) => [`#${i + 1}`, x]))} />}
      <h4 id="ps-fea-how">{phrase("How these numbers are made")}</h4>
      <ul>{((notes as string[] | undefined) ?? []).map((n, i) => <li key={i}>{n}</li>)}</ul>
    </details>
  );
}
