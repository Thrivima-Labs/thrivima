/**
 * Feature classes (docs/design/feature-icon-language.md): every feature kind
 * belongs to one of six coloured classes or to the neutral reference class,
 * so a column of features reads by what each one does (adds, cuts, patterns)
 * before the glyph is studied. Colour is never the only cue: each feature has
 * its own glyph, and the tree, the tooltip and the @ list name the type.
 *
 * The colours are tokens (--fc-<class> in styles/tokens.css, checked by
 * tools/check-contrast.mjs and tools/check-feature-palette.mjs); a container
 * opts in with `featureClassName(c)` and featureClass.css.
 */
import "./featureClass.css";

export type FeatureClass = "sketch" | "add" | "cut" | "pattern" | "modify" | "assembly" | "reference";

export interface FeatureClassInfo {
  id: FeatureClass;
  /** One or two words, as the tooltip and the @ list show it: "Adds material". */
  label: string;
  /** What the legend says about the class. */
  hint: string;
  /** Kinds named in the legend, in the user's words. */
  examples: string;
}

/** In legend order: the order a part is usually built in. */
export const FEATURE_CLASSES: readonly FeatureClassInfo[] = [
  { id: "sketch", label: "Sketch", hint: "Profiles and curves other features build on.", examples: "Sketch, 3D sketch, helix" },
  { id: "add", label: "Adds material", hint: "Grows or creates solids and surfaces.", examples: "Extrude, revolve, sweep, loft, rib" },
  { id: "cut", label: "Removes material", hint: "Takes material away.", examples: "Hole, extrude cut, subtract, delete face" },
  { id: "pattern", label: "Pattern or copy", hint: "Repeats or mirrors what is already there.", examples: "Linear and circular pattern, mirror, transform" },
  { id: "modify", label: "Modifies shape", hint: "Changes faces and edges that exist.", examples: "Fillet, chamfer, shell, draft, thread" },
  { id: "assembly", label: "Mate", hint: "Places one part against another.", examples: "Mate" },
  { id: "reference", label: "Reference or imported", hint: "Planes, imported parts and code: grey, because they do not shape the part by themselves.", examples: "Plane, import, derived part, OpenSCAD" },
];

const INFO = new Map(FEATURE_CLASSES.map((c) => [c.id, c]));
export const featureClassInfo = (c: FeatureClass): FeatureClassInfo => INFO.get(c)!;

const KIND_CLASS: Record<string, FeatureClass> = {
  sketch: "sketch", sketch3d: "sketch", helix: "sketch", composite_curve: "sketch",
  extrude: "add", revolve: "add", sweep: "add", loft: "add", rib: "add", thicken: "add", pipe: "add", frame: "add",
  coil: "add", spring: "add", dome: "add", surface_extrude: "add", surface_loft: "add", boundary_surface: "add", fill: "add",
  sheet_metal: "add", flange: "add", hem: "add", gusset: "add", end_cap: "add", weld_bead: "add",
  hole: "cut", delete_face: "cut", remove_parts: "cut",
  linear_pattern: "pattern", circular_pattern: "pattern", curve_pattern: "pattern", mirror: "pattern", transform: "pattern",
  fillet: "modify", chamfer: "modify", shell: "modify", draft: "modify", thread: "modify", offset_face: "modify", move_face: "modify",
  replace_face: "modify", deform: "modify", offset_surface: "modify", surface_fillet: "modify", knit: "modify", trim: "modify", extend_surface: "modify",
  match_surface: "modify", fair_surface: "modify", untrim: "modify", unstitch: "modify", reverse_normal: "modify", blend_surface: "add",
  split: "modify", trim_extend: "modify", sketched_bend: "modify", jog: "modify", unfold: "modify", fold: "modify", sheet_form: "modify",
  convert_sheet_metal: "modify", wrap: "modify", boolean: "add",
  mate: "assembly",
  plane: "reference", import: "reference", derived: "reference", scad: "reference", script: "reference", canvas: "reference", decal: "reference",
};

/**
 * The class of a feature, refined by its `operation` choice the way its glyph
 * is (featureKindIcon): an extrude that removes, and a subtract or intersect
 * boolean, take material away. Unknown kinds are neutral.
 */
export function featureClass(kind: string, operation?: string): FeatureClass {
  if (operation === "remove" || operation === "subtract" || operation === "intersect") return "cut";
  return Object.hasOwn(KIND_CLASS, kind) ? KIND_CLASS[kind] : "reference";
}

/** The CSS class that gives a container its class colour (`--fc`, featureClass.css). */
export const featureClassName = (c: FeatureClass): string => `fc fc-${c}`;

// ------------------------------------------------------------------ key parameters

/** The parameter shapes this needs (doc/types.ts ParamValue), kept structural so ui/ does not import the document model. */
export type FactParam = { t: "expr" | "text" | "choice"; v: string } | { t: "bool"; v: boolean } | { t: "refs"; v: string[] } | { t: "json"; v: unknown };

export interface FactSource {
  kind: string;
  params: Readonly<Record<string, FactParam | undefined>>;
}

export interface FactOptions {
  /** A parameter's catalogue default, for keys the feature never set. */
  defaults?: (key: string) => FactParam | undefined;
  /** Instances the last rebuild made (a pattern's or a hole's), when known. */
  instances?: number;
}

const END_WORDS: Record<string, string> = { through_all: "through all", through_all_both: "through all, both sides", up_to_face: "up to face", up_to_next: "up to next", up_to_body: "up to part", up_to_vertex: "up to point" };

/**
 * A feature's key parameters in a few words, as the tree's tooltip and the
 * Assistant's references show them: "Ø6 · through", "10 mm", "6 × 20 mm".
 * Expressions stay as written ("#width / 2"): the user wrote them that way.
 */
export function featureFacts(f: FactSource, o: FactOptions = {}): string[] {
  const param = (k: string) => f.params[k] ?? o.defaults?.(k);
  const text = (k: string): string | undefined => {
    const p = param(k);
    return p && (p.t === "expr" || p.t === "text" || p.t === "choice") && p.v.trim() ? p.v.trim() : undefined;
  };
  const flag = (k: string) => {
    const p = param(k);
    return p?.t === "bool" && p.v;
  };
  const out: string[] = [];
  const push = (s: string | undefined | false) => s && out.push(s);
  const end = (depth: string | undefined) => {
    const e = text("end") ?? "blind";
    if (e === "blind") push(depth && len(depth));
    else if (e === "symmetric") push(depth && `${len(depth)} · symmetric`);
    else push(END_WORDS[e] ?? e.replace(/_/g, " "));
  };
  switch (f.kind) {
    case "extrude":
    case "surface_extrude":
      end(text("depth"));
      break;
    case "revolve":
      push(text("angle") && angle(text("angle")!));
      if (flag("symmetric")) push("symmetric");
      break;
    case "fillet":
      push(text("radius") && `R${bare(text("radius")!)}`);
      break;
    case "chamfer":
      push(text("distance") && len(text("distance")!));
      break;
    case "shell":
      push(text("thickness") && `${len(text("thickness")!)} wall`);
      if (flag("outward")) push("outward");
      break;
    case "thicken":
      push(text("thickness") && len(text("thickness")!));
      break;
    case "draft":
      push(text("angle") && angle(text("angle")!));
      break;
    case "hole": {
      const type = text("type") ?? "clearance";
      const style = text("style") ?? "simple";
      push(type === "drilled" ? text("diameter") && `Ø${bare(text("diameter")!)}` : text("size") && `${text("size")}${type === "tapped" || type === "tapered_tapped" ? " tapped" : ""}`);
      if (style !== "simple") push(style);
      const e = text("end") ?? "through_all";
      push(e === "through_all" ? "through" : e === "blind" ? text("depth") && `${len(text("depth")!)} deep` : END_WORDS[e] ?? e.replace(/_/g, " "));
      const pts = param("points");
      // A whole sketch counts as one ref, so only plain point refs are counted.
      const n = o.instances ?? (pts?.t === "refs" && pts.v.length > 1 && !pts.v.some((r) => r.startsWith("feature:")) ? pts.v.length : undefined);
      if (n && n > 1) push(`${n} holes`);
      break;
    }
    case "linear_pattern": {
      const count = text("count");
      const byExtent = text("distance_type") === "extent";
      push(count && (byExtent ? text("extent") && `${count} over ${len(text("extent")!)}` : text("spacing") && `${count} × ${len(text("spacing")!)}`));
      break;
    }
    case "circular_pattern": {
      const count = text("count");
      const equal = param("equal_spacing")?.t === "bool" ? flag("equal_spacing") : true;
      push(count && (equal ? `${count} over ${angle(text("angle") ?? "360 deg")}` : text("step") && `${count} × ${angle(text("step")!)}`));
      break;
    }
    case "curve_pattern": {
      const count = text("count");
      push(count && (text("distance_type") === "spacing" ? text("spacing") && `${count} × ${len(text("spacing")!)}` : `${count} along the curve`));
      break;
    }
    case "sheet_form": {
      const ft = text("form_type") ?? "louver";
      push(ft);
      const l = text("length"), w = text("width"), h = text("height");
      if (l && w) push(`${bare(l)}×${bare(w)} mm`);
      if (h) push(`${len(h)} high`);
      break;
    }
    case "mate":
    case "boolean":
      push(text(f.kind === "mate" ? "type" : "operation")?.replace(/_/g, " "));
      break;
  }
  return out;
}

/** "10 mm" stays; a bare number gets no unit it did not have. */
const len = (s: string) => s.replace(/\s+/g, " ");
/** After Ø and R the unit goes when it is millimetres: "Ø6", as drawings write it. */
const bare = (s: string) => len(s).replace(/^(-?[\d.]+)\s*mm$/, "$1");
const angle = (s: string) => len(s).replace(/^(-?[\d.]+)\s*(deg|°)$/, "$1°");
