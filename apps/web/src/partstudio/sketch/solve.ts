/**
 * The session's solve: gc-sketch, with tangency at a shared endpoint told in
 * a form the solver's analysis reads correctly (plan 4.7 M4 task 16).
 *
 * gc-sketch writes a line–arc tangency as "the centre is one radius from the
 * line". When the line also ends on the arc (a shared endpoint, a coincidence
 * or a point on the circle), that equation and the endpoint's own one have
 * the same gradient at the solution: the Jacobian loses a rank, so the sketch
 * reads "redundant" and the tangency removes no degree of freedom, though
 * nothing in it is redundant. The same holds for two arcs that touch at a
 * shared point.
 *
 * For solving and analysis only, such a tangency is restated as what it means
 * at that point: the line is perpendicular to the radius there (two arcs: the
 * radii to it are parallel). Both forms have the same solutions near the
 * drawn geometry, and the stored sketch keeps the tangent constraint, so the
 * server's regeneration is unchanged. The solver is not changed (§6.3).
 */
import { local } from "../../kernel/local";
import { pointMap, type SConstraint, type SEntity, type Sketch, type SolveResult } from "./sketchModel";
import { pinProjected } from "./sketchProject";

const CLASSIC: ReadonlySet<SEntity["type"]> = new Set(["line", "circle", "arc"]);

/** Temporary radius lines of a restated tangency: never stored, never drawn. */
const TMP = "~tan";

type Round = Extract<SEntity, { type: "circle" | "arc" }>;

/**
 * `s` with each tangency at a shared point restated (same constraint
 * indices, so `unsatisfied` still names the user's constraints).
 */
export function restateTangents(s: Sketch): Sketch {
  if (!s.constraints.some((c) => c.type === "tangent")) return s;
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  const same = coincidence(s);
  const onCircle = new Map<string, Set<string>>();
  for (const c of s.constraints) if (c.type === "point_on_circle") (onCircle.get(c.circle) ?? onCircle.set(c.circle, new Set()).get(c.circle)!).add(same(c.p));

  /** A point of `round`'s rim, as a class of coincident points, or null. */
  const rim = (r: Round): Set<string> => {
    const out = new Set(onCircle.get(r.id) ?? []);
    if (r.type === "arc") {
      out.add(same(r.start));
      out.add(same(r.end));
    }
    return out;
  };
  /** The id (of the point `cand` names) where `cand` meets the rim of `r`. */
  const shared = (r: Round, cands: string[]): string | null => {
    const on = rim(r);
    return cands.find((p) => on.has(same(p))) ?? null;
  };

  const P = pointMap(s);
  const extra: SEntity[] = [];
  let n = 0;
  const radiusLine = (r: Round, p: string): string => {
    const id = `${TMP}${n++}`;
    extra.push({ type: "line", id, p1: r.center, p2: p });
    return id;
  };

  const constraints = s.constraints.map((c): SConstraint => {
    if (c.type !== "tangent") return c;
    const a = byId.get(c.a), b = byId.get(c.b);
    if (!a || !b) return c;
    // gc-sketch states tangencies with ellipses and splines at the shared point itself.
    if (!CLASSIC.has(a.type) || !CLASSIC.has(b.type)) return c;
    if (a.type === "line" || b.type === "line") {
      const line = a.type === "line" ? a : (b as Extract<SEntity, { type: "line" }>);
      const round = a.type === "line" ? b : a;
      if (round.type !== "circle" && round.type !== "arc") return c;
      const p = shared(round, [line.p1, line.p2]);
      if (!p) return c;
      return { type: "perpendicular", a: line.id, b: radiusLine(round, p) };
    }
    const ra = a as Round, rb = b as Round;
    const onA = rim(ra);
    const p = [...rim(rb)].find((q) => onA.has(q));
    if (!p) return c;
    // gc-sketch's tangency between two arcs is the outside one: restate it
    // only while the centres sit on either side of the point.
    const pc = P.get(p), ca = P.get(ra.center), cb = P.get(rb.center);
    if (!pc || !ca || !cb || (ca.x - pc.x) * (cb.x - pc.x) + (ca.y - pc.y) * (cb.y - pc.y) >= 0) return c;
    return { type: "parallel", a: radiusLine(ra, p), b: radiusLine(rb, p) };
  });
  if (!extra.length) return s;
  return { ...s, entities: [...s.entities, ...extra], constraints };
}

/** Union of points tied by coincident constraints: returns each point's representative. */
function coincidence(s: Sketch): (id: string) => string {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const c of s.constraints) {
    if (c.type !== "coincident") continue;
    const ra = find(c.a), rb = find(c.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  return find;
}

/**
 * The last solve, by what the solver reads. An edit is often solved twice as it is (a tool's
 * verdict, then the commit's), and a big sketch's analysis is most of a second (a pattern of 36
 * six-curve arms: 0.45 s), all on the UI thread.
 */
let last: { key: string; r: SolveResult } | null = null;

/** The solver's result for `s`, with tangencies at shared points analysed correctly. */
export function solveSketch(s0: Sketch): SolveResult {
  // Projected circles keep the model's radius (F5); the pin is never stored.
  const s = pinProjected(s0);
  const restated = restateTangents(s);
  const key = JSON.stringify([restated.points, restated.entities, restated.constraints]);
  let r: SolveResult;
  if (last?.key === key) r = last.r;
  else {
    r = local.sketchSolve<SolveResult>(restated);
    last = { key, r };
  }
  if (restated === s0) return r;
  const entities = r.sketch.entities.filter((e) => !e.id.startsWith(TMP));
  return { ...r, sketch: { ...r.sketch, entities, constraints: s0.constraints } };
}
