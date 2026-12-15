/**
 * Deleting a part by deleting its history. The kernel has no "remove this
 * body" step, and people expect a deleted part to leave no features behind,
 * so the features that exist only for the part go: the one that created it,
 * those that only shaped it (bosses, fillets, cuts on it alone), those that
 * only used it (a sketch on its face, a move of it alone), and the sketches
 * and planes nothing else uses.
 *
 * A feature that also shaped another part stays (deleting it would change
 * that part); its references to the deleted part are removed where it has
 * others left. When the feature that created the part also made other parts
 * (an import, a pattern, a split), deleting it would take those too, so the
 * plan is refused instead.
 *
 * Provenance comes from what the rebuild already gives: body ids start with
 * the creating feature's id, face names with the id of the feature that made
 * the face, and feature params hold refs.
 */
import { featureOfFace, sketchOfRef } from "./refs";
import type { Feature, Op } from "./types";

export interface PartDeleteBody {
  id: string;
  faces?: readonly { ref: string }[];
  edges?: readonly { ref: string }[];
}

export interface PartDeletePlan {
  /** Feature ids to delete, in tree order. */
  features: string[];
  /** Kept features that lose their refs to the deleted parts (one set_param each). */
  trims: { feature: string; key: string; refs: string[] }[];
  /** Kept features left pointing at the deleted parts (a sketch on its face that another part uses): they will need fixing. */
  broken: string[];
  /** Why the plan cannot be carried out, or null. */
  refused: string | null;
}

/** The feature id a body id names: "<fid>" or "<fid>.<n>". */
export const creatorOf = (bodyId: string): string => {
  const dot = bodyId.indexOf(".");
  return dot > 0 ? bodyId.slice(0, dot) : bodyId;
};

/** Face names inside an edge or vertex ref ("edge:a.end|a.side"), as face refs. */
function facesIn(ref: string): string[] {
  const colon = ref.indexOf(":");
  const kind = ref.slice(0, colon);
  if (kind === "face") return [ref];
  if (kind !== "edge" && kind !== "vertex") return [];
  return ref.slice(colon + 1).split(/[|&]/).filter(Boolean).map((n) => `face:${n}`);
}

const refsOf = (f: Feature): { key: string; refs: string[] }[] =>
  Object.entries(f.params).flatMap(([key, v]) => (v?.t === "refs" ? [{ key, refs: v.v }] : []));

export function planPartDelete(
  ordered: readonly Feature[],
  bodies: readonly PartDeleteBody[],
  partIds: readonly string[],
  name: (featureId: string) => string = (id) => id,
): PartDeletePlan {
  const target = new Set(partIds);
  const plan: PartDeletePlan = { features: [], trims: [], broken: [], refused: null };
  const missing = partIds.filter((id) => !bodies.some((b) => b.id === id));
  if (missing.length) return { ...plan, refused: `No part ${missing.join(", ")} in this Component.` };
  if (!target.size) return { ...plan, refused: "No part given." };

  const bodyOfFace = new Map<string, string>();
  for (const b of bodies) for (const f of b.faces ?? []) bodyOfFace.set(f.ref, b.id);
  const bodyOfRef = (ref: string): string | undefined => {
    if (ref.startsWith("body:")) {
      const id = ref.slice(5);
      return bodies.some((b) => b.id === id) ? id : undefined;
    }
    for (const face of facesIn(ref)) {
      const b = bodyOfFace.get(face);
      if (b) return b;
    }
    return undefined;
  };
  const known = new Set(ordered.map((f) => f.id));
  const featureDeps = (ref: string): string[] => {
    const out: string[] = [];
    const [kind, rest = ""] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
    if (kind === "feature" || kind === "plane") out.push(rest);
    const sk = sketchOfRef(ref);
    if (sk) out.push(sk);
    for (const face of facesIn(ref)) {
      const fid = featureOfFace(face);
      if (fid) out.push(fid);
    }
    return out.filter((id) => known.has(id));
  };

  // What each live feature made (created, or gave faces to) and which parts its refs point at.
  const made = new Map<string, Set<string>>();
  const uses = new Map<string, Set<string>>();
  const dependents = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v);
  for (const b of bodies) {
    add(made, creatorOf(b.id), b.id);
    for (const f of b.faces ?? []) {
      const fid = featureOfFace(f.ref);
      if (fid) add(made, fid, b.id);
    }
  }
  const live = ordered.filter((f) => !f.suppressed);
  for (const f of live) {
    for (const { refs } of refsOf(f)) {
      for (const r of refs) {
        const b = bodyOfRef(r);
        if (b) add(uses, f.id, b);
        for (const d of featureDeps(r)) if (d !== f.id) add(dependents, d, f.id);
      }
    }
  }
  const within = (s: Set<string> | undefined) => !!s?.size && [...s].every((b) => target.has(b));

  // A creator of a deleted part that made other parts too cannot go without them.
  for (const id of target) {
    const c = creatorOf(id);
    const others = [...(made.get(c) ?? [])].filter((b) => !target.has(b));
    if (others.length) {
      const what = others.length === 1 ? `part ${others[0]}` : `${others.length} other parts`;
      return { ...plan, refused: `${name(c)} made ${id} together with ${what}; deleting its history would delete those too. Hide the part instead, or delete ${name(c)} itself.` };
    }
  }

  const gone = new Set<string>();
  for (const f of live) {
    const m = made.get(f.id);
    if (m?.size ? within(m) : within(uses.get(f.id))) gone.add(f.id);
  }
  // Helpers (sketches, planes, a feature that only used the part) go when everything that used them goes;
  // the features that made the part go regardless, and what still needs them is reported.
  const makers = new Set([...gone].filter((id) => made.get(id)?.size));
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of live) {
      const deps = dependents.get(f.id);
      const allGone = !!deps?.size && [...deps].every((d) => gone.has(d));
      if (gone.has(f.id)) {
        if (!makers.has(f.id) && deps?.size && !allGone) {
          gone.delete(f.id);
          changed = true;
        }
      } else if (!made.get(f.id)?.size && allGone) {
        gone.add(f.id);
        changed = true;
      }
    }
  }

  plan.features = ordered.filter((f) => gone.has(f.id)).map((f) => f.id);
  // Kept features drop refs into what goes; one left with an empty list still needs it.
  const goesWith = (r: string) => {
    const b = bodyOfRef(r);
    return (b !== undefined && target.has(b)) || featureDeps(r).some((d) => gone.has(d));
  };
  for (const f of live) {
    if (gone.has(f.id)) continue;
    let broken = false;
    for (const { key, refs } of refsOf(f)) {
      const kept = refs.filter((r) => !goesWith(r));
      if (kept.length === refs.length) continue;
      if (kept.length) plan.trims.push({ feature: f.id, key, refs: kept });
      else broken = true;
    }
    if (broken) plan.broken.push(f.id);
  }
  if (!plan.features.length) plan.refused = "Nothing in the feature tree made only this part.";
  return plan;
}

/** The plan as ops: drop refs from kept features first, then delete (one undo step as a batch). */
export function partDeleteOps(tab: string, plan: PartDeletePlan): Op[] {
  return [
    ...plan.trims.map((t): Op => ({ op: "set_param", tab, feature: t.feature, key: t.key, value: { t: "refs", v: t.refs } })),
    ...plan.features.map((id): Op => ({ op: "delete_feature", tab, feature: id })),
  ];
}
