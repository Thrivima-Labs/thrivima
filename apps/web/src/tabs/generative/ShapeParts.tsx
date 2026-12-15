/**
 * Shape-study pieces of the generative dialog (same lazy chunk): the lattice
 * with its frozen handles, a candidate card for a solid, and the morph
 * frames, made here from the source tessellation and the per-vertex lattice
 * displacement (frame(t) = p + t·D(p): the field is linear in the offsets,
 * so the frames are exact for the tessellation's vertices).
 */
import { phrase } from "../../i18n";
import { CircleAlert, CircleCheck, CircleX } from "lucide-react";
import { f32, u32 } from "../../api/http";
import { Badge, Button } from "../../ui";
import { familyOf, GLOSSARY, plain, recommend, verdictOf, VERDICT_LABEL, type Pickable } from "@graphicad/ai-core/src/verdict";
import type { WireMesh } from "./render";

export interface ShapeStudy {
  study_id: string; status: string; message?: string; phase: string; progress: number; solves_used: number; planned_solves: number; elapsed_ms?: number | null;
  source_mass_g: number; target_safety_factor: number; material: string; variables: number; max_move_mm: number; element_mm: number;
  cage: { dims: number[]; origin_mm: number[]; size_mm: number[]; handles: number };
  symmetry: { mode: string; axis?: string; position_mm?: number; found?: boolean };
  pinned_handles: { handle: number[]; pinned_by: string[] }[];
  candidates?: ShapeCand[]; eval_calls?: number; wall_ms?: number; source_safety_factor?: number;
  cma?: { sigma: number[]; sigma_monotone: boolean; lambda: number };
}
export interface ShapeCand {
  id: string; rank: number; algorithm: string; kind: "solid"; mass_g: number; mass_reduction_pct: number; safety_factor: number; safety_factor_at_mm: number[];
  target_safety_factor: number; safe: boolean; feasible: boolean; rejected: boolean; max_move_mm: number; stl_triangles: number; flags: string[];
  dihedral: { median_deg: number; p90_deg: number; over_20_pct: number }; solid: { valid: boolean; shells: number; self_intersections: number };
  pinned_move_mm: number; thinnest_member_mm: number; overhang_pct: number;
}

const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const CHIP = { safe: ["success", CircleCheck], marginal: ["warning", CircleAlert], not_safe: ["danger", CircleX] } as const;

/** The candidate's safety factor against the target: a word in the label, a glyph and a colour, never colour alone. */
export function SfBadge({ c }: { c: Pickable }) {
  const v = verdictOf(c.safety_factor, c.target_safety_factor);
  const [tone, icon] = CHIP[v];
  return (
    <Badge tone={tone} size="sm" icon={icon} aria-label={`${VERDICT_LABEL[v]}: safety factor ${fmt(c.safety_factor, 2)}, target ${fmt(c.target_safety_factor, 2)}`}>
      SF {fmt(c.safety_factor, 2)} {c.safe ? "≥" : "<"} {fmt(c.target_safety_factor, 2)}
    </Badge>
  );
}

/** Which one to pick, and why, above the grid. */
export function Pick({ cands }: { cands: Pickable[] }) {
  const r = recommend(cands);
  const first = cands.find((c) => c.id === r.pick);
  const v = first ? verdictOf(first.safety_factor, first.target_safety_factor) : "not_safe";
  const [tone, icon] = CHIP[v];
  return (
    <p className="gen-pick" role="status" aria-label={`${VERDICT_LABEL[v]}. ${r.text}`} data-pick={r.pick ?? ""}>
      <Badge tone={tone} variant="solid" icon={icon}>{VERDICT_LABEL[v]}</Badge> {r.text}
    </p>
  );
}

/** The lattice seen from the front (x across, z up), one panel per y layer; frozen handles filled. */
export function CagePanel({ s }: { s: ShapeStudy }) {
  const [nx, ny, nz] = s.cage.dims;
  const frozen = new Set(s.pinned_handles.map((p) => p.handle.join(",")));
  const by = [...new Set(s.pinned_handles.flatMap((p) => p.pinned_by))];
  const cell = 26;
  const w = (nx - 1) * cell + 20;
  const h = (nz - 1) * cell + 20;
  const sym = s.symmetry.axis ? `mirror across ${s.symmetry.axis} = ${fmt(s.symmetry.position_mm ?? 0, 1)} mm (${s.symmetry.mode})` : "no mirror";
  return (
    <figure className="gen-cage" data-testid="gen-cage" data-frozen={frozen.size} data-handles={s.cage.handles}>
      <div className="gen-cage-layers">
        {Array.from({ length: ny }, (_, j) => (
          <svg key={j} width={w} height={h + 14} role="img" aria-label={`Handles in y layer ${j + 1} of ${ny}`}>
            {Array.from({ length: nx * nz }, (_, q) => {
              const i = q % nx, k = Math.floor(q / nx);
              const on = frozen.has(`${i},${j},${k}`);
              return <circle key={q} cx={10 + i * cell} cy={10 + (nz - 1 - k) * cell} r={6} className={on ? "gen-cage-frozen" : "gen-cage-free"} />;
            })}
            <text x={w / 2} y={h + 12} textAnchor="middle">y {j + 1}</text>
          </svg>
        ))}
      </div>
      <figcaption className="gen-note">
        {`Cage ${nx} × ${ny} × ${nz} over ${fmt(s.cage.size_mm[0], 0)} × ${fmt(s.cage.size_mm[1], 0)} × ${fmt(s.cage.size_mm[2], 0)} mm`} ({GLOSSARY.cage}) · {frozen.size} of {s.cage.handles} handles frozen (filled){by.length ? ` by ${by.length} pinned face${by.length > 1 ? "s" : ""}` : ""} · {s.variables} variables, each ±{fmt(s.max_move_mm, 1)} mm · {sym}
      </figcaption>
    </figure>
  );
}

export interface CardActions {
  apply: () => void;
  morph: () => void;
  stl: () => void;
  busy: string | null;
  readOnlyReason: string | null;
  thumb?: string;
  applied?: { tab: string; name: string };
  open: () => void;
}

export function ShapeCard({ c, a, lightest, sourceMass }: { c: ShapeCand; a: CardActions; lightest: boolean; sourceMass: number }) {
  return (
    <li className="gen-card" data-testid={`gen-card-${c.id}`} data-kind="solid" data-rank={c.rank} data-mass-g={c.mass_g} data-sf={c.safety_factor} data-safe={c.safe ? "true" : "false"} data-rejected={c.rejected ? "true" : "false"} data-valid={c.solid.valid ? "true" : "false"} data-triangles={c.stl_triangles} data-flags={c.flags.length}>
      <div className="gen-thumb">{a.thumb ? <img src={a.thumb} alt={`${c.algorithm}, ${fmt(c.mass_g)} g`} /> : <span className="gen-note">{phrase("Drawing…")}</span>}</div>
      <div className="gen-card-head"><strong>#{c.rank}</strong> <span>{familyOf(undefined, c.algorithm)}{lightest ? ": the lightest that passed" : ""}</span></div>
      <div className="gen-nums">
        <span>{fmt(c.mass_g)} g ({fmt(c.mass_reduction_pct)} % lighter)</span>
        <SfBadge c={c} />
        <Badge tone={c.solid.valid ? "success" : "danger"} size="sm" icon={c.solid.valid ? CircleCheck : CircleX}>{c.solid.valid ? "Solid, valid" : "Solid, INVALID"}</Badge>
      </div>
      <p className="gen-note">
        {plain(sourceMass)} g to {plain(c.mass_g)} g at safety factor {fmt(c.safety_factor, 2)} (target {fmt(c.target_safety_factor, 2)}). It bent the solid with handle moves of up to {fmt(c.max_move_mm, 1)} mm; the pinned faces moved {fmt(c.pinned_move_mm, 3)} mm.
      </p>
      <details className="gen-detail">
        <summary>{phrase("Engineering detail")}</summary>
        <p className="gen-meta">
          {c.algorithm} · SF at ({c.safety_factor_at_mm.map((v) => Math.round(v)).join(", ")}) mm · largest handle move {fmt(c.max_move_mm, 1)} mm · STL {c.stl_triangles.toLocaleString()} triangles at 0.12 mm, dihedral p90 {fmt(c.dihedral.p90_deg)}° · pinned faces moved {fmt(c.pinned_move_mm, 3)} mm · thinnest {fmt(c.thinnest_member_mm, 2)} mm (p1) · overhang {fmt(c.overhang_pct)} %
        </p>
      </details>
      {c.flags.length > 0 && <ul className="gen-flags">{c.flags.map((f) => <li key={f}>{f}</li>)}</ul>}
      {a.applied && (
        <p className="gen-applied" role="status">
          {phrase("Added as")} {a.applied.name}: the source's features plus one deform feature (one undo removes it).{" "}
          <Button type="button" variant="secondary" size="lg" onClick={a.open} data-testid={`gen-open-${c.id}`}>{phrase("Open tab")}</Button>
        </p>
      )}
      <div className="gen-card-actions">
        <Button type="button" variant="primary" size="lg" onClick={a.apply} loading={a.busy === `apply-${c.id}`} disabled={!!a.readOnlyReason || c.rejected || !c.solid.valid} disabledReason={a.readOnlyReason ?? "Rejected: the rebuilt solid is not valid"} data-testid={`gen-apply-${c.id}`}>{phrase("Apply")}</Button>
        <Button type="button" variant="secondary" size="lg" onClick={a.morph} loading={a.busy === `morph-${c.id}`} data-testid={`gen-morph-${c.id}`}>{phrase("Morph")}</Button>
        <Button type="button" variant="ghost" size="lg" onClick={a.stl} data-testid={`gen-stl-${c.id}`}>STL</Button>
      </div>
    </li>
  );
}

export interface LatticeMorph { positions: string; indices: string; displacement: string; triangles: number; bytes: { positions: number; indices: number; displacement: number } }

/** Frames at t = 0, 1/(n−1), …, 1 from one response: p + t·D(p). */
export function shapeFrames(m: LatticeMorph, n = 21): WireMesh[] {
  const p = f32(m.positions);
  const d = f32(m.displacement);
  const idx = u32(m.indices);
  return Array.from({ length: n }, (_, k) => {
    const t = k / (n - 1);
    const q = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) q[i] = p[i] + t * d[i];
    return { positions: "", indices: "", raw: { positions: q, indices: idx }, triangles: m.triangles, bytes: { positions: m.bytes.positions + m.bytes.displacement, indices: m.bytes.indices } };
  });
}
