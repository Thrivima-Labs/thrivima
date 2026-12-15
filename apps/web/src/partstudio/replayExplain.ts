/**
 * Educational CAD narration generator for Feature Tree Replay.
 *
 * Translates each parametric feature step (kind, parameters, sketch entities,
 * upstream/downstream dependency graph, build stage, and before/after solid
 * geometry delta) into both a concise on-canvas caption and a natural spoken
 * explanation of *what* was built and *why* (design intent).
 */
import type { Feature, ParamValue } from "../doc/types";
import { featureFacts } from "../ui/icons/featureClass";
import type { HighlightStyle } from "../viewport/types";
import type { FeatureDef } from "./catalog";
import { defaultsOf, featureTypeWord, operationOf } from "./featureType";
import type { RegenResult } from "./regen";
import { relationsOf, STAGES, stagesOf, type StageId } from "./stages";

export interface ReplayStepExplanation {
  stageLabel: string;
  stageId: StageId | "start";
  title: string;
  /** Short readable subtitle shown on the canvas card. */
  caption: string;
  /** Natural spoken sentence(s) optimized for TTS pronunciation. */
  speech: string;
  /** Highlight style for the geometry produced/modified by this feature. */
  highlightStyle: HighlightStyle;
}

export interface ExplainStepInput {
  feature: Feature;
  index: number;
  total: number;
  def?: FeatureDef;
  allFeatures: readonly Feature[];
  prevResult?: RegenResult | null;
  nextResult?: RegenResult | null;
  tabName?: string;
  units?: string;
}

function unitWord(u: string | undefined): string {
  if (u === "in") return "inches";
  if (u === "cm") return "centimeters";
  if (u === "m") return "meters";
  return "millimeters";
}

/** Convert compact CAD shorthand (`Ø6`, `R3`, `45°`, `×`) into clear spoken English. */
export function speakableText(s: string, units = "mm"): string {
  const u = unitWord(units);
  return s
    .replace(/Ø\s*(\d+(?:\.\d+)?)\s*(mm|in|cm|m)?/gi, (_, n, unit) => `${n} ${unitWord(unit || units)} diameter`)
    .replace(/\bR\s*(\d+(?:\.\d+)?)\s*(mm|in|cm|m)?\b/g, (_, n, unit) => `${n} ${unitWord(unit || units)} radius`)
    .replace(/(\d+(?:\.\d+)?)\s*°/g, "$1 degrees")
    .replace(/(\d+(?:\.\d+)?)\s*mm\b/gi, "$1 millimeters")
    .replace(/(\d+(?:\.\d+)?)\s*in\b/gi, "$1 inches")
    .replace(/\s*×\s*/g, " by ")
    .replace(/\s*·\s*/g, ", ")
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:u)\b/g, `$1 ${u}`);
}

function exprOf(p: ParamValue | undefined): string | null {
  if (!p) return null;
  if (p.t === "expr" || p.t === "text" || p.t === "choice") return String(p.v).trim() || null;
  return null;
}

function refCount(p: ParamValue | undefined): number {
  return p?.t === "refs" ? p.v.length : 0;
}

function planeLabel(ref: string | null, byId: ReadonlyMap<string, Feature>): string {
  if (!ref) return "a reference plane";
  if (ref === "plane:top") return "the Top plane";
  if (ref === "plane:front") return "the Front plane";
  if (ref === "plane:right") return "the Right plane";
  if (ref.startsWith("feature:")) return byId.get(ref.slice(8))?.name ?? "a custom plane";
  if (ref.startsWith("face:")) {
    const owner = ref.slice(5).split(".")[0];
    const f = byId.get(owner);
    return f ? `a face of ${f.name}` : "an existing part face";
  }
  return "a work plane";
}

function sketchEntitySummary(f: Feature): string {
  const sk = f.params.sketch;
  if (!sk || sk.t !== "json" || !sk.v || typeof sk.v !== "object") return "a 2D profile";
  const v = sk.v as { entities?: Record<string, { type?: string; kind?: string; construction?: boolean }>; constraints?: Record<string, unknown> };
  const ents = Object.values(v.entities ?? {}).filter((e) => !e.construction);
  if (!ents.length) return "a 2D layout sketch";
  const counts = new Map<string, number>();
  for (const e of ents) {
    const k = String(e.type ?? e.kind ?? "curve").toLowerCase();
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const parts: string[] = [];
  const label = (k: string, n: number) => {
    const map: Record<string, [string, string]> = {
      line: ["line", "lines"],
      circle: ["circle", "circles"],
      arc: ["arc", "arcs"],
      spline: ["spline", "splines"],
      ellipse: ["ellipse", "ellipses"],
      point: ["point", "points"],
    };
    const [one, many] = map[k] ?? [k, `${k}s`];
    return `${n} ${n === 1 ? one : many}`;
  };
  for (const [k, n] of counts) {
    if (k === "point" && counts.size > 1) continue;
    parts.push(label(k, n));
  }
  const cCount = Object.keys(v.constraints ?? {}).length;
  const geom = parts.slice(0, 3).join(", ") || `${ents.length} curves`;
  return cCount > 0 ? `${geom} with ${cCount} geometric constraints` : geom;
}

function envelopeOf(res: RegenResult | null | undefined): [number, number, number] | null {
  if (!res?.bodies.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of res.bodies) {
    const p = b.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  if (!Number.isFinite(minX)) return null;
  return [Math.round(maxX - minX), Math.round(maxY - minY), Math.round(maxZ - minZ)];
}

function totalVolume(res: RegenResult | null | undefined): number {
  if (!res?.bodies.length) return 0;
  return res.bodies.reduce((s, b) => s + (b.mass?.volume ?? 0), 0);
}

/** Opening narration when replay starts at step -1 (empty model). */
export function explainReplayStart(tabName: string, total: number): ReplayStepExplanation {
  const name = tabName || "this component";
  return {
    stageLabel: "Start",
    stageId: "start",
    title: name,
    caption: `Walking through ${total} parametric features to show how ${name} is constructed and why each step exists.`,
    speech: `Let's walk through how ${name} was designed, step by step, across ${total} features.`,
    highlightStyle: "select",
  };
}

/** Build a clear educational caption + spoken narration for feature `index` of `total`. */
export function explainReplayStep(input: ExplainStepInput): ReplayStepExplanation {
  const { feature: f, index, total, def, allFeatures, prevResult, nextResult, tabName, units = "mm" } = input;
  const byId = new Map(allFeatures.map((x) => [x.id, x]));
  const rels = relationsOf(allFeatures);
  const stages = stagesOf(allFeatures, { relations: rels });
  const stageId: StageId = stages.get(f.id) ?? "add";
  const stageLabel = STAGES.find((s) => s.id === stageId)?.label ?? "Step";

  const op = operationOf(f);
  const typeWord = featureTypeWord(f, def);
  const facts = featureFacts(f, { defaults: defaultsOf(def) });
  const factLine = facts.length ? facts.join(" · ") : "";

  const upstream = (rels.uses.get(f.id) ?? []).map((id) => byId.get(id)?.name).filter((n): n is string => !!n);
  const downstream = (rels.usedBy.get(f.id) ?? []).map((id) => byId.get(id)?.name).filter((n): n is string => !!n);

  const prevVol = totalVolume(prevResult);
  const nextVol = totalVolume(nextResult);
  const volDelta = nextVol - prevVol;
  const env = envelopeOf(nextResult);

  if (f.suppressed) {
    const caption = `${f.name} is currently suppressed, so it is skipped during rebuild.`;
    return {
      stageLabel,
      stageId,
      title: f.name,
      caption,
      speech: `Step ${index + 1}, ${f.name}. This feature is suppressed, so it is temporarily turned off in the model.`,
      highlightStyle: "reference",
    };
  }

  let what = "";
  let why = "";
  let highlightStyle: HighlightStyle = op === "remove" || f.kind === "hole" || f.kind === "shell" || f.kind === "split" ? "preview-remove" : "preview-add";

  switch (f.kind) {
    case "sketch": {
      const planeRef = f.params.plane?.t === "refs" ? f.params.plane.v[0] : null;
      const pName = planeLabel(planeRef, byId);
      const geom = sketchEntitySummary(f);
      what = `Draws ${geom} on ${pName}`;
      why = downstream.length
        ? `to define the 2D profile driving ${downstream.slice(0, 2).join(" and ")}.`
        : "to lay out construction geometry and profile boundaries.";
      highlightStyle = "select";
      break;
    }
    case "extrude": {
      const depth = exprOf(f.params.depth);
      const fromSketch = upstream[0] ? ` from ${upstream[0]}` : "";
      if (op === "remove") {
        what = `Cuts ${depth ? depth : "material"}${fromSketch} into the solid`;
        why = "removing material to carve out a pocket, slot, or clearance opening.";
      } else if (op === "intersect") {
        what = `Intersects the solid with an extrusion${fromSketch}`;
        why = "keeping only the overlapping volume to sculpt the outer profile.";
      } else if (stageId === "base" || prevVol === 0) {
        what = `Extrudes the base profile${fromSketch}${depth ? ` by ${depth}` : ""}`;
        why = env
          ? `creating the primary solid body (${env[0]} × ${env[1]} × ${env[2]} ${units}) that subsequent features build on.`
          : "creating the primary solid body that subsequent features build on.";
      } else {
        what = `Extrudes${fromSketch}${depth ? ` by ${depth}` : ""} to add material`;
        why = "forming a boss, flange, or structural wall merged into the part.";
      }
      break;
    }
    case "revolve": {
      const angle = exprOf(f.params.angle) ?? "360°";
      if (op === "remove") {
        what = `Revolves a cut profile ${angle} around an axis`;
        why = "machining a rotational groove, bore, or turned recess.";
      } else {
        what = `Revolves${upstream[0] ? ` ${upstream[0]}` : " the profile"} ${angle} around its axis`;
        why = "creating an axisymmetric body such as a shaft, hub, or cylindrical housing.";
      }
      break;
    }
    case "hole": {
      const dia = exprOf(f.params.diameter);
      const count = Math.max(1, refCount(f.params.points) || refCount(f.params.targets));
      const through = exprOf(f.params.end_type) === "through_all" || facts.some((x) => /through/i.test(x));
      what = `Creates ${count > 1 ? `${count} ` : ""}${dia ? `Ø${dia} ` : ""}${through ? "through " : ""}hole${count > 1 ? "s" : ""}`;
      why = "providing accurate mounting, fastener, or alignment bores with standard hole callouts.";
      break;
    }
    case "fillet": {
      const r = exprOf(f.params.radius);
      const n = refCount(f.params.edges) || refCount(f.params.entities);
      what = `Rounds ${n ? `${n} edge${n === 1 ? "" : "s"}` : "sharp edges"} with a ${r ? `R${r}` : ""} fillet`;
      why = "reducing stress concentrations, easing machining or molding, and removing sharp corners.";
      highlightStyle = "select";
      break;
    }
    case "chamfer": {
      const d = exprOf(f.params.distance) ?? exprOf(f.params.size);
      const n = refCount(f.params.edges) || refCount(f.params.entities);
      what = `Bevels ${n ? `${n} edge${n === 1 ? "" : "s"}` : "edges"}${d ? ` by ${d}` : ""}`;
      why = "deburring sharp edges and creating a lead-in chamfer for easy assembly.";
      highlightStyle = "select";
      break;
    }
    case "shell": {
      const th = exprOf(f.params.thickness);
      what = `Hollows out the solid${th ? ` to ${th} walls` : ""}`;
      why = "saving weight and material while preserving the outer structural envelope.";
      break;
    }
    case "linear_pattern":
    case "circular_pattern":
    case "curve_pattern": {
      const cnt = exprOf(f.params.count);
      const kindWord = f.kind === "circular_pattern" ? "circular" : f.kind === "curve_pattern" ? "curve-driven" : "linear";
      what = `Repeats ${upstream[0] ?? "the feature"} in a ${kindWord} pattern${cnt ? ` (${cnt} instances)` : ""}`;
      why = "keeping repeated geometry parametric so editing the seed updates every copy automatically.";
      break;
    }
    case "mirror": {
      what = `Mirrors ${upstream[0] ?? "geometry"} across a symmetry plane`;
      why = "guaranteeing exact symmetry while halving the modeling work and keeping edits linked.";
      break;
    }
    case "sweep": {
      what = `Sweeps a cross-section profile along a 3D guide path`;
      why = "forming a constant-section tube, channel, or curved reinforcement.";
      break;
    }
    case "loft": {
      what = `Blends smoothly between multiple cross-section profiles`;
      why = "creating an organic or tapered transition that a straight extrude cannot capture.";
      break;
    }
    case "rib": {
      const th = exprOf(f.params.thickness);
      what = `Adds a structural rib${th ? ` (${th} thick)` : ""}`;
      why = "stiffening the part against bending without adding heavy solid mass.";
      break;
    }
    case "draft": {
      const ang = exprOf(f.params.angle);
      what = `Applies ${ang ? `${ang} ` : ""}draft taper to side walls`;
      why = "allowing the part to release cleanly from a mold or die.";
      highlightStyle = "select";
      break;
    }
    case "plane": {
      const off = exprOf(f.params.offset) ?? exprOf(f.params.distance);
      what = `Constructs a reference work plane${off ? ` offset by ${off}` : ""}`;
      why = downstream.length
        ? `positioning the sketch plane needed for ${downstream.slice(0, 2).join(" and ")}.`
        : "creating a datum plane for downstream features.";
      highlightStyle = "select";
      break;
    }
    case "boolean": {
      what = `${typeWord}s bodies together`;
      why = op === "subtract" ? "carving one body's shape cleanly out of another." : "combining separate solids into one unified part.";
      break;
    }
    case "sheet_metal":
    case "flange":
    case "hem":
    case "jog":
    case "sketched_bend":
    case "sheet_form": {
      what = `${typeWord}${factLine ? ` (${factLine})` : ""}`;
      why = "forming sheet-metal geometry that unfolds cleanly into an accurate flat pattern for laser cutting and bending.";
      break;
    }
    default: {
      what = `${typeWord}${factLine ? ` (${factLine})` : ""}`;
      if (volDelta < -1) why = "removing material to refine the part geometry.";
      else if (volDelta > 1) why = "adding geometry to build out the design.";
      else why = downstream.length ? `supporting ${downstream[0]}.` : "refining the parametric model.";
      break;
    }
  }

  const caption = `${what} — ${why}`;
  const finale =
    index === total - 1
      ? ` That completes ${tabName || "the component"} in ${total} parametric features.`
      : "";
  const speech = speakableText(`Step ${index + 1} of ${total}: ${f.name}. ${what}, ${why}${finale}`, units);

  return {
    stageLabel,
    stageId,
    title: f.name,
    caption,
    speech,
    highlightStyle,
  };
}
