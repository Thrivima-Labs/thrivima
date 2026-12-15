/**
 * References in the Component: what each selection field accepts, which
 * viewport hits it asks for, which sketches the model has used up, and the
 * words a chip shows instead of an internal ref (plan §2.6 copy rules).
 *
 * Ref shapes (C1): "plane:top", "axis:x", "face:<fid>.<name>", "edge:<face>|<face>",
 * "vertex:…", "body:<id>", "feature:<id>", "region:<sketch>:<id>",
 * "spoint:<sketch>:<id>", "sline:<sketch>:<id>". Face names start with the id
 * of the feature that made the face (gc-features persistent naming).
 */
import type { Feature, ParamValue } from "../doc/types";
import { describeCurve } from "./r6/curves";
import type { PickKind } from "../viewport/types";
import type { Select } from "./catalog";
import { ENTITY_KIND, pointMap, type Sketch } from "./sketch/sketchModel";

export function acceptsRef(select: Select, ref: string): boolean {
  const kind = ref.split(":")[0];
  switch (select) {
    // gc-features fillets and chamfers every edge of a picked face.
    case "edges": return kind === "edge" || kind === "face";
    case "faces":
    case "planar_faces": return kind === "face";
    // ctx: a face of another part captured in context (R6).
    case "plane": return kind === "face" || kind === "plane" || kind === "feature" || kind === "ctx";
    case "bodies": return kind === "body";
    case "features": return kind === "feature" || kind === "body";
    case "sketch_regions": return kind === "region" || kind === "face";
    case "sketch_points": return kind === "spoint" || kind === "ctx";
    case "axis": return kind === "axis" || kind === "sline" || kind === "edge" || kind === "face";
    // curve: curves of 3D sketches, helices and composite curves; ctx: edges of other parts (R6).
    case "path": return kind === "sline" || kind === "edge" || kind === "curve" || kind === "ctx";
    case "vertices": return kind === "vertex";
    case "surfaces": return kind === "body" || kind === "face";
    // Component Mate: a face, edge or vertex of a part, a plane, or a sketch point (gc-features regen/mate.rs).
    case "connector": return kind === "face" || kind === "edge" || kind === "vertex" || kind === "plane" || kind === "feature" || kind === "spoint";
  }
}

/** What a field picks on sketch planes rather than on the model, if anything. */
export type SketchPick = "region" | "point" | "line";

export function sketchPickOf(select: Select | null): SketchPick | null {
  switch (select) {
    case "sketch_regions": return "region";
    case "sketch_points": return "point";
    case "axis":
    case "path": return "line";
    default: return null;
  }
}

const set = (...k: PickKind[]): ReadonlySet<PickKind> => new Set(k);
const FILTERS: Record<Select, ReadonlySet<PickKind>> = {
  // An edge near the cursor wins over the face it bounds (C1 picking).
  edges: set("edge", "face"),
  faces: set("face"),
  planar_faces: set("face"),
  plane: set("face", "plane"),
  bodies: set("body"),
  features: set("body", "face"),
  // Faces also tell how deep the solid is under the cursor, so a sketch
  // entity behind it is never picked (PS-3). The sketch kinds are what S1's
  // unified picking returns once it lands.
  sketch_regions: set("face", "sketch-region"),
  sketch_points: set("face", "sketch-point"),
  axis: set("edge", "face", "sketch-curve"),
  path: set("edge", "face", "sketch-curve"),
  vertices: set("vertex"),
  // fieldRefs.ts turns a face of a surface part into the whole surface.
  surfaces: set("face"),
  // An edge or corner near the cursor wins over its face: a hole's rim, a corner.
  connector: set("vertex", "edge", "face", "plane"),
};
const SELECTING = set("face", "edge", "plane");

/** The viewport pick filter (C1) while `select` takes the picks; null is plain selection. */
export function pickFilterFor(select: Select | null): ReadonlySet<PickKind> {
  return select ? FILTERS[select] : SELECTING;
}

const SKETCH_REF = /^(?:region|spoint|sline):([^:]+):/;

/** The sketch feature a sketch-entity ref lives on ("region:<sketch>:<id>"), or null. */
export function sketchOfRef(ref: string): string | null {
  return SKETCH_REF.exec(ref)?.[1] ?? null;
}

export function refsIn(params: Record<string, ParamValue>): string[] {
  return Object.values(params).flatMap((v) => (v?.t === "refs" ? v.v : []));
}

/**
 * Sketches that a feature in `users` builds on (a region, point or line of
 * it). The Component hides them by default once used (PS-12, SK-16).
 */
export function consumedSketches(users: Iterable<Feature>): Set<string> {
  const out = new Set<string>();
  for (const f of users) {
    if (f.suppressed || f.kind === "sketch") continue;
    for (const r of refsIn(f.params)) {
      const s = sketchOfRef(r);
      if (s) out.add(s);
    }
  }
  return out;
}

/** The id of the feature that made a face, from its persistent name ("face:<fid>.end"). */
export function featureOfFace(ref: string): string | null {
  const name = ref.startsWith("face:") ? ref.slice(5) : ref;
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : null;
}

/** Face refs of `bodies` that feature `fid` made: its preview tint (plan §2.6). */
export function facesOfFeature(bodies: readonly { faces?: { ref: string }[] }[], fid: string): string[] {
  const prefix = `face:${fid}.`;
  return bodies.flatMap((b) => (b.faces ?? []).filter((f) => f.ref.startsWith(prefix)).map((f) => f.ref));
}

export interface RefNames {
  /** A feature's name, or undefined when it is not in the document. */
  feature(id: string): string | undefined;
  /** Position of a feature in the tree, for choosing the newest of several. */
  order(id: string): number;
  /** A captured in-context reference's label ("NEMA 17 · circle Ø3"), R6. */
  context?(ctx: string, key: string): string | undefined;
  /** 1-based number of a region within its sketch, when known. */
  region?(sketch: string, region: string): number | undefined;
  body?(id: string): string | undefined;
  /** What a sketch curve is, with its size ("circle Ø20 mm"), when the sketch is known. */
  entity?(sketch: string, id: string): string | undefined;
}

const mm = (v: number) => `${+v.toFixed(2)} mm`;

/** A sketch curve as a list names it: its kind and size, so a circle is not "line (3 of 8)". */
export function sketchEntityNoun(s: Sketch, id: string): string | undefined {
  const e = s.entities.find((x) => x.id === id);
  if (!e) return undefined;
  const P = pointMap(s);
  const d = (a: string, b: string) => {
    const p = P.get(a), q = P.get(b);
    return p && q ? Math.hypot(p.x - q.x, p.y - q.y) : null;
  };
  switch (e.type) {
    case "line": {
      const l = d(e.p1, e.p2);
      return l != null ? `line ${mm(l)}` : "line";
    }
    case "circle": return `circle Ø${mm(2 * e.r)}`;
    case "arc": {
      const r = d(e.center, e.start);
      return r != null ? `arc R${mm(r)}` : "arc";
    }
    default: return ENTITY_KIND[e.type].toLowerCase();
  }
}

const capital = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * A chip label people can read: "Top plane", "Sketch 1 · region 2",
 * "End face of Extrude 1", "Edge of Fillet 1". Never an internal id (PS-16).
 */
export function describeRef(ref: string, names: RefNames): string {
  const colon = ref.indexOf(":");
  const kind = colon < 0 ? ref : ref.slice(0, colon);
  const rest = colon < 0 ? "" : ref.slice(colon + 1);
  switch (kind) {
    case "plane": return `${capital(rest)} plane`;
    case "axis": return `${rest.toUpperCase()} axis`;
    case "region":
    case "spoint":
    case "sline": {
      const [sketch, ...id] = rest.split(":");
      const owner = names.feature(sketch) ?? "Sketch";
      if (kind === "spoint") return `${owner} · point`;
      if (kind === "sline") return `${owner} · ${names.entity?.(sketch, id.join(":")) ?? "curve"}`;
      const n = names.region?.(sketch, id.join(":"));
      return n ? `${owner} · region ${n}` : `${owner} · region`;
    }
    case "face": {
      const fid = featureOfFace(rest);
      const owner = fid ? names.feature(fid) : undefined;
      if (!owner) return "Face";
      const which = rest.slice(fid!.length + 1);
      const side = which === "start" ? "Start face" : which === "end" ? "End face" : "Face";
      return `${side} of ${owner}`;
    }
    case "edge":
    case "vertex": {
      // Edges and vertices are named after the faces that meet there; they belong to the newest of their features.
      const noun = kind === "edge" ? "Edge" : "Vertex";
      const owners = rest.split("#")[0].split("|").map(featureOfFace).filter((f): f is string => !!f && names.feature(f) != null);
      if (!owners.length) return noun;
      const newest = owners.reduce((a, b) => (names.order(b) > names.order(a) ? b : a));
      return `${noun} of ${names.feature(newest)}`;
    }
    // A part a later feature consumed (a surface knitted or trimmed away) is named after the feature that made it.
    case "body": return names.body?.(rest) ?? names.feature(rest.split(".")[0]) ?? "Part";
    case "curve": return describeCurve(ref, names.feature) ?? "Curve";
    case "ctx": {
      const [ctx, ...key] = rest.split(":");
      return names.context?.(ctx, key.join(":")) ?? "In-context reference";
    }
    case "feature": return names.feature(rest) ?? "Feature";
    default: return "Reference";
  }
}

/** A field's count ("3 edges", "2 edges, 1 face"), counting each kind of reference on its own. */
export function refCount(refs: readonly string[], select: Select, plural: (n: number, one: string, other: string) => string): string {
  if (select !== "edges") {
    const [one, other] = refNoun(select);
    return plural(refs.length, one, other);
  }
  const faces = refs.filter((r) => r.startsWith("face:")).length;
  const edges = refs.length - faces;
  return [edges ? plural(edges, "edge", "edges") : "", faces ? plural(faces, "face", "faces") : ""].filter(Boolean).join(", ");
}

/** Singular and plural nouns for a field's count chip ("3 edges"). */
export function refNoun(select: Select): [one: string, other: string] {
  switch (select) {
    case "edges": return ["edge or face", "edges and faces"];
    case "faces":
    case "planar_faces": return ["face", "faces"];
    case "plane": return ["plane", "planes"];
    case "bodies": return ["part", "parts"];
    case "features": return ["feature", "features"];
    case "sketch_regions": return ["region", "regions"];
    case "sketch_points": return ["point", "points"];
    case "axis": return ["axis", "axes"];
    case "path": return ["curve", "curves"];
    case "vertices": return ["vertex", "vertices"];
    case "surfaces": return ["surface or face", "surfaces and faces"];
    case "connector": return ["face, edge or point", "faces, edges or points"];
  }
}

/** The neutral prompt of an empty selection field (plan §2.5 RefField). */
export function refPrompt(select: Select): string {
  switch (select) {
    case "sketch_regions": return "Select sketch regions or faces";
    case "sketch_points": return "Select sketch points, click a face to place one, or drag a placed point";
    case "edges": return "Select edges, or faces for all their edges";
    case "faces": return "Select faces";
    case "planar_faces": return "Select planar faces";
    case "bodies": return "Select parts";
    case "features": return "Select features in the list, or parts";
    case "plane": return "Select a plane, a planar face, or a plane feature";
    case "axis": return "Select an edge, a face or a sketch line";
    case "path": return "Select sketch curves or edges";
    case "vertices": return "Select vertices";
    case "surfaces": return "Select surfaces, or faces of parts";
    case "connector": return "Select a face, an edge (a hole's rim), a vertex or a plane";
  }
}

/** What a field still needs, shown in red only after Done was tried. */
export function missingRefs(select: Select, min: number, max: number | null): string {
  const [one, other] = select === "sketch_regions" ? ["region or face", "regions or faces"] : refNoun(select);
  if (min > 1) return `Select at least ${min} ${other}.`;
  if (max === 1) return `Select ${/^[aeiou]/.test(one) ? "an" : "a"} ${one}.`;
  return `Select at least one ${one}.`;
}
