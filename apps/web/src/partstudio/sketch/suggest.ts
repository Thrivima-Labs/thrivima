/**
 * Intelligent suggestions, tier 1 (UX-C): deterministic rules on the sketch,
 * the selection and the solver's verdict, instant and offline. They feed the
 * Suggested group of context menus, the constraint bar and the status bar's
 * "Next step" chip. Each rule scores from 0 to 1; 0 is never suggested.
 *
 * Kept here, next to the commands they run, until the C4 registry carries
 * `suggest(ctx)` (S0, Round 2); then each rule moves onto its command.
 */
import type { IconComponent } from "../../ui/icons/types";
import { hasConstraint, type Selection } from "./constraints";
import { ConstraintIcons, type ConstraintKind } from "./icons/constraints";
import { SketchCloseProfile, SketchDimension } from "./icons/tools";
import type { Analysis } from "./scene";
import { anyCurvesOf, distanceTo } from "./curves";
import { isRef } from "./refs";
import { entityCenter, entityEnds, pointMap, type SConstraint, type Sketch } from "./sketchModel";

export type SuggestionAction =
  | { kind: "constraint"; constraint: ConstraintKind; make: SConstraint[] }
  | { kind: "dimension" }
  | { kind: "close-profile"; a: string; b: string };

export interface Suggestion {
  id: string;
  label: string;
  /** One sentence: why it is offered. */
  description: string;
  icon: IconComponent;
  score: number;
  action: SuggestionAction;
}

/** How close (in degrees) two directions must be for "nearly" parallel, perpendicular, horizontal or vertical. */
const NEAR_DEG = 8;

const dirDeg = (s: Sketch, id: string): number | null => {
  const e = s.entities.find((x) => x.id === id);
  if (e?.type !== "line") return null;
  const P = pointMap(s);
  const a = P.get(e.p1), b = P.get(e.p2);
  if (!a || !b) return null;
  return (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
};

/** Distance from `deg` to the nearest multiple of `step`, in degrees. */
const offBy = (deg: number, step: number) => {
  const m = ((deg % step) + step) % step;
  return Math.min(m, step - m);
};

/** The free ends of open chains: line and arc end points used once, joined through shared points and coincidences. */
export function openEnds(s: Sketch, construction: ReadonlySet<string>): string[][] {
  const pts = unionFind();
  for (const c of s.constraints) if (c.type === "coincident") pts.join(c.a, c.b);
  const chains = unionFind();
  const uses = new Map<string, number>();
  for (const e of s.entities) {
    const ends = entityEnds(e);
    if (construction.has(e.id) || ends.length < 2) continue;
    const [a, b] = ends.map(pts.find);
    for (const p of [a, b]) uses.set(p, (uses.get(p) ?? 0) + 1);
    chains.join(a, b);
  }
  const free = [...uses].filter(([, n]) => n === 1).map(([p]) => p);
  // An end that sits on another curve (a T), or on another free end, is joined there: the region
  // finder takes them within JOIN, so typed ends a hair off still close (2D-44). Offering to
  // close a split line's chain drew a stray line between its ends.
  const P = pointMap(s);
  const curves = free.length ? anyCurvesOf(s, (id) => !construction.has(id) && !isRef(id)) : [];
  const owns = (id: string, p: string) => entityEnds(s.entities.find((e) => e.id === id)!).some((q) => pts.find(q) === p);
  const met = (p: string) => {
    const q = P.get(p);
    if (!q) return false;
    return free.some((o) => o !== p && P.get(o) && Math.hypot(P.get(o)!.x - q.x, P.get(o)!.y - q.y) < JOIN) || curves.some((c) => !owns(c.id, p) && distanceTo(c, [q.x, q.y]) < JOIN);
  };
  const byChain = new Map<string, string[]>();
  for (const p of free) if (!met(p)) byChain.set(chains.find(p), [...(byChain.get(chains.find(p)) ?? []), p]);
  return [...byChain.values()];
}

/** Sketch units: ends this close to a curve or to each other meet (gc-sketch regions.rs SNAP). */
const JOIN = 2e-3;

function unionFind() {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    if (r !== a) parent.set(a, r);
    return r;
  };
  return { find, join: (a: string, b: string) => void (find(a) !== find(b) && parent.set(find(a), find(b))) };
}

export interface SuggestContext {
  sketch: Sketch;
  construction: ReadonlySet<string>;
  selection: Selection;
  analysis: Analysis;
}

/** The ranked suggestions for this moment, best first, at most `limit`. */
export function suggestions(ctx: SuggestContext, limit = 3): Suggestion[] {
  const { sketch: s, selection: sel, analysis } = ctx;
  const out: Suggestion[] = [];
  const offer = (kind: ConstraintKind, make: SConstraint[], score: number, why: string, label?: string) => {
    if (score <= 0 || make.every((c) => hasConstraint(s, c))) return;
    out.push({ id: `constraint:${kind}`, label: label ?? kindLabel(kind), description: why, icon: ConstraintIcons[kind], score, action: { kind: "constraint", constraint: kind, make } });
  };

  // Two lines nearly parallel or nearly perpendicular: that constraint.
  if (sel.lines.length === 2 && sel.n === 2) {
    const a = dirDeg(s, sel.lines[0].id), b = dirDeg(s, sel.lines[1].id);
    if (a != null && b != null) {
      const rel = a - b;
      const par = offBy(rel, 180), per = Math.abs(offBy(rel, 180) - 90);
      // A near-right angle is what the user meant far more often than equal lengths: it ranks first.
      if (par < NEAR_DEG) offer("parallel", [{ type: "parallel", a: sel.lines[0].id, b: sel.lines[1].id }], 1 - (par / NEAR_DEG) * 0.3, `The lines are ${par.toFixed(1)}° from parallel.`);
      if (per < NEAR_DEG) offer("perpendicular", [{ type: "perpendicular", a: sel.lines[0].id, b: sel.lines[1].id }], 1 - (per / NEAR_DEG) * 0.3, `The lines are ${per.toFixed(1)}° from perpendicular.`);
      const la = s.entities.find((e) => e.id === sel.lines[0].id), lb = s.entities.find((e) => e.id === sel.lines[1].id);
      if (la?.type === "line" && lb?.type === "line") {
        const P = pointMap(s);
        const L = (l: typeof la) => Math.hypot(P.get(l.p2)!.x - P.get(l.p1)!.x, P.get(l.p2)!.y - P.get(l.p1)!.y);
        const r = Math.min(L(la), L(lb)) / Math.max(L(la), L(lb), 1e-9);
        if (r > 0.9) offer("equal", [{ type: "equal", a: la.id, b: lb.id }], 0.45 + (r - 0.9) * 3, "The lines are nearly the same length.");
      }
    }
  }
  // One or more lines nearly level or upright.
  if (sel.lines.length >= 1 && sel.lines.length === sel.n) {
    for (const l of sel.lines) {
      const d = dirDeg(s, l.id);
      if (d == null) continue;
      const h = offBy(d, 180), v = Math.abs(offBy(d, 180) - 90);
      // With two lines picked, how they relate to each other comes first.
      const base = sel.lines.length > 1 ? 0.7 : 0.9;
      if (h < NEAR_DEG && h > 1e-6) offer("horizontal", [{ type: "horizontal", line: l.id }], base - (h / NEAR_DEG) * 0.3, `${sel.lines.length > 1 ? "A line" : "The line"} is ${h.toFixed(1)}° from horizontal.`);
      if (v < NEAR_DEG && v > 1e-6) offer("vertical", [{ type: "vertical", line: l.id }], base - (v / NEAR_DEG) * 0.3, `${sel.lines.length > 1 ? "A line" : "The line"} is ${v.toFixed(1)}° from vertical.`);
    }
  }
  // Two circles or arcs: equal, or concentric when their centres are close.
  if (sel.rounds.length === 2 && sel.n === 2) {
    const [a, b] = sel.rounds;
    const P = pointMap(s);
    const ea = entityCenter(a), eb = entityCenter(b);
    const ca = ea ? P.get(ea) : undefined, cb = eb ? P.get(eb) : undefined;
    const ra = radiusOf(s, a.id), rb = radiusOf(s, b.id);
    if (ca && cb && ra && rb) {
      const gap = Math.hypot(ca.x - cb.x, ca.y - cb.y) / Math.max(ra, rb);
      offer("concentric", [{ type: "concentric", a: a.id, b: b.id }], gap < 0.25 ? 0.95 - gap : 0.55, gap < 0.25 ? "Their centres nearly meet." : "Share one centre.");
      const ratio = Math.min(ra, rb) / Math.max(ra, rb);
      offer("equal", [{ type: "equal", a: a.id, b: b.id }], ratio > 0.85 ? 0.6 + ratio * 0.3 : 0.5, ratio > 0.85 ? "They are nearly the same size." : "Make them the same size.");
    }
  }
  // An open chain: close it. With a selection, only the chain it touches.
  const touched = new Set([...sel.pts, ...sel.ents.flatMap((e) => (e.type === "line" ? [e.p1, e.p2] : e.type === "arc" ? [e.start, e.end] : []))]);
  const ends = openEnds(s, ctx.construction).filter((e) => e.length === 2 && (!sel.n || e.some((p) => touched.has(p)) || chainHas(s, e, touched)));
  if (ends.length) {
    const [a, b] = ends[0];
    out.push({
      id: "close-profile",
      label: "Close the profile",
      description: "Its ends are open, so it makes no region to extrude. This joins them with a line.",
      icon: SketchCloseProfile,
      score: sel.n ? 0.4 : 0.85,
      action: { kind: "close-profile", a, b },
    });
  }
  // Freedom left: dimension something.
  if (analysis.status === "under_constrained" && analysis.dof > 0 && s.entities.length) {
    out.push({
      id: "dimension",
      label: `${analysis.dof} DOF left: add a dimension`,
      description: `The sketch can still move or resize in ${analysis.dof} ${analysis.dof === 1 ? "way" : "ways"}. Dimensions fix sizes and positions.`,
      icon: SketchDimension,
      score: sel.n ? 0.3 : 0.6,
      action: { kind: "dimension" },
    });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, limit);
}

/** Whether the chain ending at `ends` passes through any of `pts` (a selected curve in its middle). */
function chainHas(s: Sketch, ends: string[], pts: ReadonlySet<string>): boolean {
  if (!pts.size) return false;
  const next = new Map<string, string[]>();
  for (const e of s.entities) {
    const ends = entityEnds(e);
    if (ends.length < 2) continue;
    const [a, b] = ends;
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  const seen = new Set<string>();
  const todo = [ends[0]];
  while (todo.length) {
    const p = todo.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    if (pts.has(p)) return true;
    todo.push(...(next.get(p) ?? []));
  }
  return false;
}

function radiusOf(s: Sketch, id: string): number | null {
  const e = s.entities.find((x) => x.id === id);
  if (!e || (e.type !== "circle" && e.type !== "arc")) return null;
  if (e.type === "circle") return e.r;
  const P = pointMap(s);
  const c = P.get(e.center), a = P.get(e.start);
  return c && a ? Math.hypot(a.x - c.x, a.y - c.y) : null;
}

const kindLabel = (k: ConstraintKind) => k.charAt(0).toUpperCase() + k.slice(1).replace("-", " ");
