/**
 * R7-D: direct-editing tools beyond the generated `add_delete_face`,
 * `add_move_face`, `add_offset_face`, `add_replace_face` and `add_dome`:
 * feature recognition as data, hole resizing driven by it, removing
 * recognised features, and Press pull (Fusion's: one command that picks the
 * edit from what is selected). The plans are pure and exported, so the Part
 * Studio's commands build exactly the same features (one code path).
 */
import type { ToolDef, ToolResult } from "./engine";
import { adjacentFaces, faceRows, FACE_KINDS, predicateError, queryFaces, recognitionSummary, recognizedFeatures, type FacePredicate, type RecognizedFeature } from "./faceQuery";
import type { JsonSchema } from "./schema";
import type { BodyView, RegenView } from "./types";

/** One feature to add, as `add_<kind>` takes it. */
export interface PlannedFeature {
  kind: string;
  name: string;
  params: Record<string, unknown>;
}

export type Plan = { ok: true; chosen: string; steps: PlannedFeature[]; note?: string } | { ok: false; error: string };

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

/** Resize holes to `to` mm: one Offset face per current diameter (a bore offset by -Δ/2 grows the hole by Δ). */
export function planHoleResize(holes: readonly RecognizedFeature[], to: number): Plan {
  const list = holes.filter((h) => h.kind === "hole" && h.params.diameter != null);
  if (!list.length) return { ok: false, error: "No recognised holes match; call recognize_features to see the holes and their ids." };
  if (!(to > 0)) return { ok: false, error: "The new diameter must be above 0 mm." };
  const byD = new Map<number, string[]>();
  for (const h of list) {
    const d = Math.round(h.params.diameter! * 1000) / 1000;
    byD.set(d, [...(byD.get(d) ?? []), ...h.main_faces]);
  }
  const steps: PlannedFeature[] = [];
  for (const [d, faces] of byD) {
    if (Math.abs(d - to) < 1e-6) continue;
    steps.push({ kind: "offset_face", name: `Holes Ø${fmt(d)} → Ø${fmt(to)}`, params: { faces, distance: `${fmt(-(to - d) / 2)} mm` } });
  }
  if (!steps.length) return { ok: false, error: `The holes are already Ø${fmt(to)} mm.` };
  return { ok: true, chosen: "offset_face", steps };
}

/** Remove recognised features (heal), all in one Delete face. */
export function planRemove(features: readonly RecognizedFeature[], opts: { mode?: string; partial?: boolean } = {}): Plan {
  if (!features.length) return { ok: false, error: "Nothing recognised matches; call recognize_features to see what is there." };
  const kinds = [...new Set(features.map((f) => f.kind))];
  const faces = [...new Set(features.flatMap((f) => f.faces))];
  return {
    ok: true,
    chosen: "delete_face",
    // Recognised features are removed as far as they heal; the warning names the faces kept (the panel and the tool alike).
    steps: [{ kind: "delete_face", name: `Delete ${features.length} ${kinds.join(" and ")}${features.length > 1 ? "s" : ""}`, params: { faces, mode: opts.mode ?? "heal", ...((opts.mode ?? "heal") === "heal" ? { partial: opts.partial !== false } : {}) } }],
  };
}

/**
 * Press pull: offset flat and round faces by `distance`; a straight fillet
 * with a new `radius` is deleted and made again on the edge it rounded.
 */
export function planPressPull(bodies: readonly BodyView[], faces: readonly string[], args: { distance?: number; radius?: number }): Plan {
  if (!faces.length) return { ok: false, error: "Select faces to press or pull." };
  const rows = faceRows(bodies);
  const picked = faces.map((r) => rows.find((x) => x.ref === r));
  const missing = faces.filter((_, i) => !picked[i]);
  if (missing.length) return { ok: false, error: `${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not on any part; use find_faces for current refs.` };
  const fillets = picked.filter((f) => f!.class === "fillet");
  if (fillets.length && fillets.length === picked.length && args.radius != null) {
    if (!(args.radius > 0)) return { ok: false, error: "The new radius must be above 0 mm." };
    const steps: PlannedFeature[] = [];
    const edges: string[] = [];
    for (const f of fillets) {
      const axis = f!.axis?.dir;
      if (f!.type !== "cylinder" || !axis) return { ok: false, error: `${f!.ref} is not a straight fillet; delete it (add_delete_face) and add a new fillet on the edge instead.` };
      // The faces it was tangent to are the neighbours square to its axis (the ends are along it).
      const sides = adjacentFaces(bodies, f!.ref)
        .map((r) => rows.find((x) => x.ref === r))
        .filter((x) => x && !(x.normal && Math.abs(x.normal[0] * axis[0] + x.normal[1] * axis[1] + x.normal[2] * axis[2]) > 0.9) && x.group !== f!.group);
      if (sides.length !== 2) return { ok: false, error: `Could not tell which two faces ${f!.ref} rounds; delete it and fillet the edge again.` };
      edges.push(`edge:${sides.map((s) => s!.ref.slice(5)).sort().join("|")}`);
    }
    steps.push({ kind: "delete_face", name: "Delete fillet", params: { faces: fillets.map((f) => f!.ref), mode: "heal" } });
    steps.push({ kind: "fillet", name: `Fillet r${fmt(args.radius)}`, params: { edges, radius: `${fmt(args.radius)} mm` } });
    return { ok: true, chosen: "refillet", steps, note: "The fillet was removed and made again with the new radius." };
  }
  if (args.distance == null) {
    return { ok: false, error: fillets.length === picked.length ? "Give radius (the fillet's new radius) or distance." : "Give distance: positive pulls the faces out (adds material), negative presses them in." };
  }
  return { ok: true, chosen: "offset_face", steps: [{ kind: "offset_face", name: "Press pull", params: { faces: [...faces], distance: `${fmt(args.distance)} mm` } }] };
}

// ------------------------------------------------------------------ tools

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const num = (description: string): JsonSchema => ({ type: "number", description });

/** The face-query predicate's schema (find_faces shares it). */
export const FACE_PREDICATE_SCHEMA: Record<string, JsonSchema> = {
  kind: { type: "string", enum: [...FACE_KINDS], description: "What the face is part of: fillet, chamfer, hole, boss (recognised on any part, imported ones too), or planar / cylindrical" },
  role: { type: "string", description: "Role in a recognised feature: bore, bottom, tip, counterbore, countersink, floor, side, top" },
  group: { type: "string", description: 'A recognised feature id from recognize_features (the part after "/", e.g. "hole3")' },
  normal: { type: ["string", "array"], description: 'Synonym of facing: "+Z", "-X", "top" or [x, y, z]' },
  max_area: num("Largest area, mm²"),
  min_radius: num("Smallest radius, mm (a fillet's radius; half a hole's or boss's diameter)"),
  max_radius: num("Largest radius, mm"),
  diameter: num("Exact diameter, mm (holes, bosses, round faces)"),
  min_diameter: num("Smallest diameter, mm"),
  max_diameter: num("Largest diameter, mm"),
  through: { type: "boolean", description: "Holes only: through (true) or blind (false)" },
  convex: { type: "boolean", description: "Fillets: convex rounds (true) or concave fillets (false)" },
  adjacent_to: { type: "string", description: "Only faces sharing an edge with this face ref" },
};

/** Run another engine tool by name (validated and committed the usual way). */
type Run = (name: string, args: unknown) => Promise<ToolResult>;

export function directTools(regen: () => RegenView | null, kernelReason: () => string | null, run: Run): ToolDef[] {
  const view = (): RegenView | { error: string } => regen() ?? { error: kernelReason() ?? "Nothing is rebuilt yet, so there are no faces." };
  async function apply(plan: Plan, extra: Record<string, unknown> = {}): Promise<ToolResult> {
    if (!plan.ok) return { ok: false, error: plan.error };
    const added: unknown[] = [];
    for (const s of plan.steps) {
      const r = await run(`add_${s.kind}`, { ...s.params, name: s.name });
      if (!r.ok) return { ...r, ...(added.length ? { added_before_failure: added } : {}), plan: plan.steps };
      added.push(r.feature ?? r.summary);
    }
    return { ok: true, chosen: plan.chosen, features: added, ...(plan.note ? { note: plan.note } : {}), ...extra };
  }
  const select = (args: Record<string, unknown>, v: RegenView): RecognizedFeature[] => {
    const all = recognizedFeatures(v.bodies, args as never);
    const ids = Array.isArray(args.ids) ? (args.ids as string[]) : null;
    return ids ? all.filter((g) => ids.includes(g.id) || ids.includes(g.id.split("/")[1])) : all;
  };
  const filters: Record<string, JsonSchema> = {
    body: { type: "string", description: "Only this part (id or body:<id>)" },
    kind: { type: "string", enum: ["hole", "fillet", "chamfer", "boss"], description: "Only this kind" },
    min_diameter: num("Smallest diameter, mm (fillets: twice the radius)"),
    max_diameter: num("Largest diameter, mm"),
    min_radius: num("Smallest radius, mm"),
    max_radius: num("Largest radius, mm"),
  };
  return [
    {
      name: "recognize_features",
      description:
        "Holes (diameter, depth, through or blind, counterbore, countersink, what screw they fit), fillets (radius, convex or concave), chamfers (width, angle) and bosses (diameter, height) recognised on the parts, imported STEP parts included, with their face refs. Use the ids with set_hole_diameter and remove_features, or the face refs with add_delete_face, add_offset_face and add_move_face.",
      parameters: obj(filters),
      async run(args) {
        const v = view();
        if ("error" in v) return { ok: false, error: v.error };
        const features = recognizedFeatures(v.bodies, args as never);
        return {
          ok: true,
          summary: recognitionSummary(features),
          features: features.map((g) => ({ ...g, faces: g.faces.length > 12 ? [...g.faces.slice(0, 12), `… ${g.faces.length - 12} more`] : g.faces })),
        };
      },
    },
    {
      name: "set_hole_diameter",
      description:
        "Change the diameter of recognised holes (\"set every M3 clearance hole to Ø3.4\"): adds one Offset face feature per current diameter on the holes' bores, so it stays editable in the tree. Pick the holes by ids from recognize_features, or by diameter range.",
      parameters: obj({ ...filters, kind: { type: "string", enum: ["hole"], description: "Always hole" }, ids: { type: "array", items: { type: "string" }, description: 'Hole ids from recognize_features ("<body>/hole3" or "hole3")' }, to: { type: "number", exclusiveMinimum: 0, description: "The new diameter, mm" } }, ["to"]),
      mutates: true,
      async run(args) {
        const v = view();
        if ("error" in v) return { ok: false, error: v.error };
        const holes = select({ ...args, kind: "hole" }, v);
        return apply(planHoleResize(holes, Number(args.to)), { holes: holes.map((h) => ({ id: h.id, diameter: h.params.diameter })) });
      },
    },
    {
      name: "remove_features",
      description:
        "Delete recognised holes, fillets, chamfers or bosses and heal the part (\"remove the cosmetic fillets under 1 mm\"): one Delete face feature with all their faces. Pick by ids or by kind and size.",
      parameters: obj({ ...filters, ids: { type: "array", items: { type: "string" }, description: "Feature ids from recognize_features" }, mode: { type: "string", enum: ["heal", "cap", "open"], description: "Default heal" }, partial: { type: "boolean", description: "Default true: skip the faces that cannot heal and name them in a warning; false fails instead" } }),
      mutates: true,
      async run(args) {
        const v = view();
        if ("error" in v) return { ok: false, error: v.error };
        if (!args.ids && !args.kind) return { ok: false, error: "Give ids, or kind (with a size range), so not everything is removed by accident." };
        const features = select(args, v);
        return apply(planRemove(features, { mode: args.mode as string | undefined, partial: args.partial as boolean | undefined }), { removed: features.map((f) => f.id) });
      },
    },
    {
      name: "press_pull",
      description:
        "Direct push/pull edit on faces: flat and round faces move along their normals by distance (positive adds material: Offset face); a straight fillet given a radius is rebuilt with that radius (Delete face + Fillet). Says which operation it chose.",
      parameters: obj({ faces: { type: "array", items: { type: "string" }, minItems: 1, description: "Face refs (find_faces)" }, distance: num("Positive pulls out (adds material), negative presses in, mm"), radius: { type: "number", exclusiveMinimum: 0, description: "New radius when the faces are fillets, mm" } }, ["faces"]),
      mutates: true,
      async run(args) {
        const v = view();
        if ("error" in v) return { ok: false, error: v.error };
        return apply(planPressPull(v.bodies, args.faces as string[], { distance: args.distance as number | undefined, radius: args.radius as number | undefined }));
      },
    },
  ];
}

/** find_faces through the shared engine; `error` when the predicate is malformed. */
export function findFacesBy(bodies: readonly BodyView[], q: FacePredicate): { error: string } | ReturnType<typeof queryFaces> {
  const e = predicateError(q);
  return e ? { error: e } : queryFaces(bodies, q);
}
