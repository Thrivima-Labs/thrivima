/**
 * Key values labelled on the model while a feature dialog previews (addendum
 * UX-E): the extrude depth as an arrow from the profile, the fillet radius
 * and chamfer distance at the first edge, the hole size at the first point,
 * the shell thickness at the first face. Labels are HTML anchored to 3D
 * points (ValueLabels.tsx); this module only decides where and what.
 */
import type { Feature, ParamValue } from "../doc/types";
import { formatLength, plural, type LengthUnit } from "../ui";
import { standardsNow } from "./hole/standards";
import { locate } from "./measure";
import type { PatternData } from "./fieldLayout";
import { patternLabels } from "./patternGuide";
import { curveStartLabel } from "./helixStart";
import { parseCurveRef } from "./r6/curves";
import { refCount } from "./references";
import type { FeatureStatus, RegenBody } from "./regen";
import type { Frame, Region, Sketch } from "./sketch/sketchModel";

type V3 = [number, number, number];

export interface ValueLabel {
  id: string;
  /** Where the label sits. */
  at: V3;
  /** With `from`: an arrow from `from` to `at` (the extrude depth). */
  from?: V3;
  text: string;
  /**
   * The label is a handle (plan §4.6 item 19): dragging it sets parameter
   * `key` in mm, from `value`, along `dir` (the arrow) or sideways.
   */
  drag?: { key: string; value: number; dir?: V3; flip?: { key: string; on: boolean } };
}

export interface LabelSources {
  /** The model the draft's references point into (before the feature). */
  bodies: readonly RegenBody[];
  frameOf(sketchId: string): Frame | null;
  regionsOf(sketchId: string): Region[] | undefined;
  sketchOf(sketchId: string): Sketch | null;
  /** A length expression in mm, or null when it does not evaluate. */
  length(text: string): number | null;
  units: LengthUnit;
  /** A helix or spiral feature's curve (its polyline from the start), or undefined for another feature. */
  helixCurve?(featureId: string): ArrayLike<number> | undefined;
}

const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const onPlane = (f: Frame, p: [number, number]): V3 => add(add(f.origin, f.x, p[0]), f.y, p[1]);

const refs = (v: ParamValue | undefined): string[] => (v?.t === "refs" ? v.v : []);
const choice = (v: ParamValue | undefined, d: string) => (v?.t === "choice" ? v.v : d);
const text = (v: ParamValue | undefined): string => (v?.t === "expr" || v?.t === "text" ? v.v : "");

/** A point on, and the normal of, a profile ref: a sketch region, a planar face, or a thin wall's sketch curve. */
function profileAnchor(ref: string, s: LabelSources): { at: V3; n: V3 } | null {
  const m = /^region:([^:]+):(.+)$/.exec(ref);
  if (m) {
    const frame = s.frameOf(m[1]);
    const region = s.regionsOf(m[1])?.find((r) => r.id === m[2]);
    return frame && region ? { at: onPlane(frame, region.inside), n: frame.n } : null;
  }
  const c = /^sline:([^:]+):(.+)$/.exec(ref);
  if (c) {
    const frame = s.frameOf(c[1]);
    const sk = s.sketchOf(c[1]);
    const e = sk?.entities.find((x) => x.id === c[2]);
    const pt = (id: string) => sk?.points.find((x) => x.id === id);
    const ends = e?.type === "line" ? [pt(e.p1), pt(e.p2)] : e && "center" in e ? [pt(e.center)] : [];
    const ps = ends.filter((x): x is NonNullable<typeof x> => !!x);
    if (!frame || !ps.length) return null;
    const mid: [number, number] = [ps.reduce((a, q) => a + q.x, 0) / ps.length, ps.reduce((a, q) => a + q.y, 0) / ps.length];
    return { at: onPlane(frame, mid), n: frame.n };
  }
  const face = locate(ref, s.bodies)?.face;
  return face?.origin && face.normal ? { at: face.origin, n: face.normal } : null;
}

/** The middle of an edge, or a face's centre: where a fillet or chamfer label goes. */
function edgeAnchor(ref: string, s: LabelSources): V3 | null {
  const l = locate(ref, s.bodies);
  if (l?.edge) {
    const pts = l.edge.points;
    const n = pts.length / 3;
    if (!n) return null;
    const i = Math.floor((n - 1) / 2);
    return [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
  }
  return l?.face?.origin ?? null;
}

function pointAnchor(ref: string, s: LabelSources): V3 | null {
  const m = /^spoint:([^:]+):(.+)$/.exec(ref);
  if (!m) return null;
  const frame = s.frameOf(m[1]);
  const p = s.sketchOf(m[1])?.points.find((x) => x.id === m[2]);
  return frame && p ? onPlane(frame, [p.x, p.y]) : null;
}

/**
 * The hole a standard size drills (gc-core's resolver, R8-A: tap drill,
 * clearance for the fit, forming drill, reamed taper); null when unknown or
 * while the tables load.
 */
export function holeDiameter(standard: string, size: string, type: string, fit: string): number | null {
  const k = standardsNow();
  if (!k) return null;
  try {
    const r = k.resolveHole({ standard, size, type, fit, end: "through_all" }, null, true);
    return r.ok ? (r.drill as number) : null;
  } catch {
    return null;
  }
}

/** "+Z", "−Y" for a direction along a world axis (within 1°), "±Z" with `both`; "" for an oblique one. */
export function axisWord(dir: V3, both = false): string {
  const k = [0, 1, 2].reduce((a, b) => (Math.abs(dir[b]) > Math.abs(dir[a]) ? b : a), 0);
  const len = Math.hypot(...dir);
  if (!(len > 0) || Math.abs(dir[k]) / len < Math.cos(Math.PI / 180)) return "";
  return `${both ? "±" : dir[k] > 0 ? "+" : "\u2212"}${"XYZ"[k]}`;
}

/** The labels for a feature's draft, or none when it has nothing to show yet. */
export function previewLabels(f: Pick<Feature, "kind" | "params"> & { id?: string; status?: FeatureStatus }, s: LabelSources): ValueLabel[] {
  const L = (mm: number) => formatLength(mm, s.units);
  const p = f.params;
  switch (f.kind) {
    case "extrude": {
      // A thin wall from open curves alone has no region: its first curve anchors the arrow.
      const thin = choice(p.thin, "off") !== "off";
      const first = refs(p.profiles)[0] ?? (thin ? refs(p.thin_curves)[0] : undefined);
      const anchor = first ? profileAnchor(first, s) : null;
      if (!anchor) return [];
      const end = choice(p.end, "blind");
      const flip = p.flip?.t === "bool" && p.flip.v;
      // Opposite direction is against the normal for every operation (flip_rule 2), except
      // in a Remove saved before the stamp: there it meant along it (gc-features extrude_flip_legacy).
      const rule = p.flip_rule?.t === "json" && typeof p.flip_rule.v === "number" ? p.flip_rule.v : 1;
      const against = rule < 2 && choice(p.operation, "new") === "remove" ? !flip : flip;
      const dir: V3 = against ? [-anchor.n[0], -anchor.n[1], -anchor.n[2]] : anchor.n;
      // The world axis it goes along, so a face sketch's "Opposite direction" reads as +Y or −Y (usability run).
      const axis = axisWord(dir);
      const both = axisWord(dir, true);
      const tag = (t: string, a: string) => (a ? `${t} · ${a}` : t);
      // A start offset moves where it begins: along the sketch normal (offset_rule 2), so Opposite direction
      // turns the extrude about it; saved before the stamp, along the extrude (gc-features regen.rs).
      const offset = text(p.start_offset).trim() ? s.length(text(p.start_offset)) ?? 0 : 0;
      const offsetRule = p.offset_rule?.t === "json" && typeof p.offset_rule.v === "number" ? p.offset_rule.v : 1;
      const at0 = add(anchor.at, offsetRule >= 2 ? anchor.n : dir, offset);
      if (end === "through_all") return [{ id: "depth", at: at0, text: tag("Through all", axis) }];
      if (end === "through_all_both") return [{ id: "depth", at: at0, text: tag("Through all, both sides", both) }];
      if (end === "up_to_face") return [{ id: "depth", at: at0, text: tag("Up to face", axis) }];
      const d = s.length(text(p.depth));
      if (d == null || !(d > 0)) return [];
      if (end === "symmetric") return [{ id: "depth", from: add(at0, dir, -d / 2), at: add(at0, dir, d / 2), text: tag(`${L(d)} symmetric`, both) }];
      return [{ id: "depth", from: at0, at: add(at0, dir, d), text: tag(L(d), axis), drag: { key: "depth", value: d, dir, flip: { key: "flip", on: flip } } }];
    }
    case "fillet":
    case "chamfer": {
      const first = refs(p.edges)[0];
      const at = first ? edgeAnchor(first, s) : null;
      const fillet = f.kind === "fillet";
      const v = s.length(text(fillet ? p.radius : p.distance));
      if (!at || v == null) return [];
      const picked = refs(p.edges);
      const count = picked.length > 1 ? refCount(picked, "edges", plural) : "";
      const type = choice(p.type, fillet ? "constant" : "equal");
      const more = count ? ` · ${count}` : "";
      if (fillet && type === "variable") {
        // The rebuild says where each contour starts and ends (gc-features regen/blend.rs): Radius at the start, End radius at the end.
        const v2 = s.length(text(p.radius2));
        const ends = (f.status?.data as { ends?: { start: V3; end: V3 }[] } | undefined)?.ends?.[0];
        if (ends && v2 != null) {
          return [
            { id: "fillet", at: ends.start, text: `R${L(v)}${more}`, drag: { key: "radius", value: v } },
            { id: "fillet-end", at: ends.end, text: `R${L(v2)}`, drag: { key: "radius2", value: v2 } },
          ];
        }
        return [{ id: f.kind, at, text: `R${L(v)} → R${v2 == null ? "?" : L(v2)}${more}`, drag: { key: "radius", value: v } }];
      }
      if (!fillet && type === "two") {
        const v2 = s.length(text(p.distance2));
        return [{ id: f.kind, at, text: `${L(v)} × ${v2 == null ? "?" : L(v2)}${more}`, drag: { key: "distance", value: v } }];
      }
      if (!fillet && type === "angle") {
        return [{ id: f.kind, at, text: `${L(v)} × ${text(p.angle) || "45 deg"}${more}`, drag: { key: "distance", value: v } }];
      }
      return [{ id: f.kind, at, text: `${fillet ? "R" : ""}${L(v)}${more}`, drag: { key: fillet ? "radius" : "distance", value: v } }];
    }
    case "hole": {
      const pts = refs(p.points);
      const at = pts[0] ? pointAnchor(pts[0], s) : null;
      if (!at) return [];
      const type = choice(p.type, "clearance");
      const named = text(p.size) || "M5";
      // The drill diameter the kernel will cut (gc-core's standards tables), beside the size's name.
      const dia = holeDiameter(choice(p.standard, "iso"), named, type, choice(p.fit, "normal"));
      const size = type === "drilled" ? (() => {
        const d = s.length(text(p.diameter));
        return d == null ? null : `⌀${L(d)}`;
      })() : `${named} ${type === "tapped" || type === "tapered_tapped" ? "tapped" : "clearance"}${dia ? ` · ⌀${L(dia)}` : ""}`;
      if (!size) return [];
      return [{ id: "hole", at, text: pts.length > 1 ? `${size} · ${plural(pts.length, "hole", "holes")}` : size }];
    }
    case "shell": {
      const first = refs(p.faces)[0];
      const at = first ? edgeAnchor(first, s) : null;
      const t = s.length(text(p.thickness));
      return at && t != null ? [{ id: "shell", at, text: `${L(t)} wall` }] : [];
    }
    case "linear_pattern":
    case "circular_pattern":
    case "curve_pattern":
      return patternLabels(f.status?.data as PatternData | undefined, s.units);
    // Where a helix starts and which way it turns (book phase 3, 3D-33): a sweep along it starts there.
    case "helix": {
      const l = f.id ? curveStartLabel(s.helixCurve?.(f.id)) : null;
      return l ? [l] : [];
    }
    case "sweep":
    case "pipe": {
      const hx = refs(p.path).map((r) => parseCurveRef(r)?.feature).find((id) => !!id && !!s.helixCurve?.(id));
      const l = hx ? curveStartLabel(s.helixCurve?.(hx)) : null;
      return l ? [l] : [];
    }
    default:
      return [];
  }
}
