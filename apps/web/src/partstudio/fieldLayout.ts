/**
 * How a feature dialog arranges the catalogue's fields beyond one column:
 * a direction's "Opposite direction" switch sits on the direction's own row
 * as a toggle, and a secondary group (a pattern's second direction) folds
 * away until it is used. The catalogue stays the single schema; this is
 * presentation only.
 */
import type { ParamValue } from "../doc/types";
import { plural } from "../ui";
import type { FeatureDef, ParamSpec } from "./catalog";

/** A direction or axis field, and the bool that reverses it. */
const FLIP_OF: Record<string, string> = { direction: "opposite", direction2: "opposite2", axis: "opposite" };

/** The flip parameter shown beside refs field `key`, when the feature has one. */
export function flipOf(def: FeatureDef, key: string): ParamSpec | null {
  const flip = FLIP_OF[key];
  return (flip && def.params.find((p) => p.key === flip && p.kind.type === "bool")) || null;
}

export interface FieldSection {
  id: string;
  title: string;
  /** The field that says the section is in use; the section opens on its own when it has a value. */
  lead: string;
  keys: readonly string[];
}

/** A thin wall (extrude, revolve, sweep): folded until Thin is on. */
const THIN_SECTION: FieldSection = { id: "thin", title: "Thin", lead: "thin", keys: ["thin", "thickness", "thickness2", "thin_curves"] };

const SECTIONS: Record<string, FieldSection[]> = {
  linear_pattern: [{ id: "second", title: "Second direction", lead: "direction2", keys: ["direction2", "opposite2", "count2", "spacing2", "extent2"] }],
  // Where the extrude starts: folded until an offset is set (usability run: no start offset at all).
  extrude: [{ id: "start", title: "Start offset", lead: "start_offset", keys: ["start_offset"] }, THIN_SECTION],
  revolve: [THIN_SECTION],
  sweep: [THIN_SECTION],
  loft: [THIN_SECTION],
  // R8-A: the Hole wizard's less used drill and thread settings fold away until a relief is asked for.
  // Axis (Sketch / Surface normal) stays out, beside Angled entry: it decides where the hole goes (book survey 3d-c-05).
  hole: [{ id: "options", title: "Drill and thread options", lead: "thread_relief", keys: ["bottom", "tip_angle", "tap", "hand", "thread_relief", "taper_bore"] }],
  // Deform: the cage section stays short; how moves spread, mirror and refit fold away.
  deform: [{ id: "spread", title: "Falloff, symmetry and tolerance", lead: "symmetry", keys: ["falloff_mm", "falloff_profile", "symmetry", "refit_tolerance_mm"] }],
};

export interface FieldLayout {
  main: ParamSpec[];
  sections: { section: FieldSection; specs: ParamSpec[] }[];
}

/** Splits the visible fields into the main column and folded sections; flips go with their field. */
export function layoutFields(def: FeatureDef, visible: readonly ParamSpec[]): FieldLayout {
  const flips = new Set(visible.map((s) => flipOf(def, s.key)?.key).filter((k): k is string => !!k));
  const sections = SECTIONS[def.kind] ?? [];
  const inSection = new Map(sections.flatMap((sec) => sec.keys.map((k) => [k, sec] as const)));
  const shown = visible.filter((s) => !flips.has(s.key));
  return {
    main: shown.filter((s) => !inSection.has(s.key)),
    sections: sections.map((section) => ({ section, specs: shown.filter((s) => inSection.get(s.key) === section) })).filter((s) => s.specs.length),
  };
}

/** True when a section's lead field has a value (it opens without a click). */
export function sectionInUse(section: FieldSection, params: Record<string, ParamValue>): boolean {
  const v = params[section.lead];
  // A length lead is in use once it is not zero ("0 mm" is the default).
  if (v?.t === "expr") return !/^\s*[-+]?0*(\.0*)?\s*(mm)?\s*$/.test(v.v);
  // A choice lead is in use once it is not off (Thin).
  if (v?.t === "choice") return v.v !== "off";
  return v?.t === "refs" ? v.v.length > 0 : v?.t === "bool" ? v.v : v != null;
}

/** What a pattern's rebuild said about it (gc-features `pattern`). */
export interface PatternData {
  instances?: number;
  skipped?: string[];
  guide?: PatternGuide;
}

export type PatternGuide = (
  | { kind: "linear"; extent: boolean; dirs: { dir: V3; step: number; count: number }[] }
  | { kind: "circular"; origin: V3; axis: V3; step: number; count: number }
  /** `points`: where each instance sits on the curve, the original's first. */
  | { kind: "curve"; points: V3[]; count: number; length: number; closed: boolean }
  | { kind: "mirror"; origin: V3; normal: V3 }
) & { anchor?: V3; /** Instances Skip instances leaves out, by label. */ skip?: string[] };
type V3 = [number, number, number];

export const PATTERN_KINDS = new Set(["linear_pattern", "circular_pattern", "curve_pattern", "mirror"]);

/**
 * The dialog's line about a pattern's result: "6 instances", "4 of 6
 * instances: 2 miss the part", "Original and mirrored copy". Null until a
 * rebuild has said.
 */
export function patternSummary(kind: string, params: Record<string, ParamValue>, data: PatternData | undefined, count: (key: string) => number | null): string | null {
  if (!PATTERN_KINDS.has(kind) || data?.instances == null) return null;
  const skipped = data.skipped?.length ?? 0;
  if (kind === "mirror") return skipped ? "The mirrored copy misses the part" : "Original and mirrored copy";
  const grid = kind === "linear_pattern" && params.direction2?.t === "refs" && params.direction2.v.length > 0;
  const left = data.guide?.skip?.length ?? 0;
  const total = data.instances + skipped + left;
  const shape = grid ? `${count("count") ?? "?"} × ${count("count2") ?? "?"}` : null;
  const made = plural(data.instances, "instance", "instances");
  const out = left ? `, ${left} left out` : "";
  if (!skipped) return left ? `${data.instances} of ${total} instances${out}` : shape ? `${made} (${shape})` : made;
  return `${data.instances} of ${total} instances: ${plural(skipped, "misses", "miss")} the part${out}`;
}

/**
 * Every instance label of a pattern as the rebuild numbers them ("1" the
 * original, "2", … or "1×1", "2×1", … on a grid), for the instance list
 * that leaves instances out. Empty when there are too many to list.
 */
export function instanceLabels(guide: PatternGuide | undefined, max = 48): string[] {
  if (!guide || guide.kind === "mirror") return [];
  if (guide.kind === "linear") {
    const [a, b] = [guide.dirs[0]?.count ?? 1, guide.dirs[1]?.count];
    if (b == null) return a <= max ? Array.from({ length: a }, (_, i) => String(i + 1)) : [];
    if (a * b > max) return [];
    return Array.from({ length: a * b }, (_, k) => `${(k % a) + 1}×${Math.floor(k / a) + 1}`);
  }
  return guide.count <= max ? Array.from({ length: guide.count }, (_, i) => String(i + 1)) : [];
}

/** The labels Skip instances names, ranges spelled out (as gc-features `skip_labels` reads them). */
export function skipNames(text: string): string[] {
  // check-ui-allow glyph-icon: instance names are written "row×column"; × is text, not an icon
  return text.replace(/[xX*]/g, "×").replace(/\s*([×-])\s*/g, "$1").split(/[\s,;]+/).filter(Boolean).flatMap((t) => {
    const m = /^(\d+)-(\d+)$/.exec(t);
    if (!m) return [t];
    const [a, b] = [Number(m[1]), Number(m[2])];
    return b >= a && b - a < 1000 ? Array.from({ length: b - a + 1 }, (_, i) => String(a + i)) : [t];
  });
}

/** Skip instances with `label` toggled: added, or taken out. Ranges are spelled out so one number can go. */
export function toggleSkip(text: string, label: string): string {
  const names = skipNames(text);
  const next = names.includes(label) ? names.filter((n) => n !== label) : [...names, label];
  // check-ui-allow glyph-icon: the "row×column" separator, not an icon
  const key = (n: string) => n.split("×").reverse().map(Number);
  next.sort((p, q) => {
    const [x, y] = [key(p), key(q)];
    return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0);
  });
  return next.join(", ");
}
