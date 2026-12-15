/**
 * Custom CAD glyphs on Lucide's grid (plan section 2.4): 24x24 viewBox, 2 px
 * stroke, round caps and joins, 2 px corner radius. A glyph renders through
 * Lucide's own Icon component, so it takes the same props (size, strokeWidth,
 * absoluteStrokeWidth, nonScalingStroke, color, className, aria-*), follows the
 * same LucideProvider defaults and is aria-hidden unless given a name. Anything
 * that accepts a Lucide icon accepts a CAD glyph.
 *
 * The two-tone rule is carried by each part's tone:
 * - existing geometry and profiles are neutral (`base`, the icon colour);
 * - what the tool creates is accent (`added` adds a 20 % fill, `accent` is the
 *   stroke alone, `tint` the fill alone);
 * - removed material is dashed (`removed`); `hidden` dashes a neutral line.
 * The accent is `--icon-accent`, which defaults to `--accent-text`. Containers
 * may set it, and `.ui-icon-mono`, disabled controls and forced colours turn
 * it into the icon colour (createCadIcon.css).
 */
import { forwardRef, useMemo } from "react";
import { Icon as LucideBase, useLucideContext, type LucideIcon, type LucideIconNode, type LucideProps } from "lucide-react";
import { fitDashes, measurePath } from "./cadPath";
import "./createCadIcon.css";

// Glyph authors get the shape builders from the same import as the tones.
export { arc, arcArrow, arrow, arrowHead, circle, doubleArrow, ellipse, isoBox, onCircle, poly, rect } from "./cadPath";

export type CadTone = "base" | "added" | "accent" | "tint" | "removed" | "hidden";

/** One stroke of a glyph: SVG path data on the 24x24 grid and how it is painted. */
export interface CadPart {
  readonly tone: CadTone;
  readonly d: string;
}

/** A CAD glyph component; the same type as a Lucide icon, so it satisfies IconComponent. */
export type CadIcon = LucideIcon;

// The helpers below are annotated so that a glyph nobody imports is dropped
// from the bundle: its module-level createCadIcon call is then provably pure.

/** Existing geometry and profiles: the neutral stroke. */
/* @__NO_SIDE_EFFECTS__ */
export function base(...d: string[]): CadPart[] {
  return d.map((x) => ({ tone: "base", d: x }));
}
/** What the tool creates: accent stroke plus a 20 % accent fill. Use on closed outlines. */
/* @__NO_SIDE_EFFECTS__ */
export function added(...d: string[]): CadPart[] {
  return d.map((x) => ({ tone: "added", d: x }));
}
/** Created curves, edges, axes and motion arrows: accent stroke, no fill. */
/* @__NO_SIDE_EFFECTS__ */
export function accent(...d: string[]): CadPart[] {
  return d.map((x) => ({ tone: "accent", d: x }));
}
/** A 20 % accent fill with no stroke, under outlines drawn by other parts. */
/* @__NO_SIDE_EFFECTS__ */
export function tint(...d: string[]): CadPart[] {
  return d.map((x) => ({ tone: "tint", d: x }));
}
/** Material the tool removes: a dashed accent stroke. One subpath per string, so the dashes fit it. */
/* @__NO_SIDE_EFFECTS__ */
export function removed(...d: string[]): CadPart[] {
  return d.map((x) => ({ tone: "removed", d: x }));
}
/** Hidden edges and reference lines: a dashed neutral stroke. One subpath per string. */
/* @__NO_SIDE_EFFECTS__ */
export function hidden(...d: string[]): CadPart[] {
  return d.map((x) => ({ tone: "hidden", d: x }));
}

interface Prepared extends CadPart {
  length: number;
  closed: boolean;
}

const TONE_CLASS: Record<CadTone, string | undefined> = {
  base: undefined,
  added: "ui-cad-added",
  accent: "ui-cad-accent",
  tint: "ui-cad-tint",
  removed: "ui-cad-removed",
  hidden: "ui-cad-hidden",
};

const isDashed = (tone: CadTone) => tone === "removed" || tone === "hidden";

/**
 * The stroke width in the units the dash pattern is measured in: viewBox units,
 * or screen pixels under `nonScalingStroke`, where the browser strokes (and
 * dashes) the path after scaling it to the screen.
 */
function strokeMetrics(props: Omit<LucideProps, "ref">, ctx: LucideProps): { stroke: number; unit: number } {
  const width = Number(props.strokeWidth ?? ctx.strokeWidth ?? 2);
  const px = Number(props.width ?? props.size ?? ctx.size ?? 24);
  const sized = Number.isFinite(px) && px > 0 ? px : 24;
  if (props.nonScalingStroke ?? ctx.nonScalingStroke) return { stroke: width, unit: sized / 24 };
  const absolute = props.absoluteStrokeWidth ?? ctx.absoluteStrokeWidth;
  return { stroke: absolute ? (width * 24) / sized : width, unit: 1 };
}

function iconNode(parts: readonly Prepared[], stroke: number, unit: number): LucideIconNode[] {
  return parts.map((p, i): LucideIconNode => {
    const attrs: NonNullable<LucideIconNode[1]> & { key: string } = { key: String(i), d: p.d };
    const cls = TONE_CLASS[p.tone];
    if (cls) attrs.className = cls;
    if (p.tone === "added" || p.tone === "tint") {
      // Attributes give a one-colour fallback; createCadIcon.css paints the accent over them.
      attrs.fill = "currentColor";
      attrs.fillOpacity = 0.2;
      if (p.tone === "tint") attrs.stroke = "none";
    }
    if (isDashed(p.tone)) {
      const dashes = fitDashes(p.length * unit, p.closed, stroke);
      if (dashes) attrs.strokeDasharray = dashes.join(" ");
    }
    return ["path", attrs];
  });
}

const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());

/** Lucide keeps 1 px of padding; points of a path may reach this far out, so its stroke stays inside the 24 px box. */
const LIVE_MIN = 1.75;
const LIVE_MAX = 22.25;

/**
 * Authoring mistakes a glyph should not ship with: path data that does not
 * parse, points outside the live area, and dashed parts with several subpaths
 * (their dashes would not fit each one). Checked in dev builds and in tests.
 */
export function glyphProblems(parts: readonly CadPart[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    let m;
    try {
      m = measurePath(p.d);
    } catch (e) {
      out.push(String((e as Error).message));
      continue;
    }
    const [x0, y0, x1, y1] = m.box;
    if (x0 < LIVE_MIN || y0 < LIVE_MIN || x1 > LIVE_MAX || y1 > LIVE_MAX) {
      out.push(`"${p.d}" reaches outside the 24 px grid's live area (${[x0, y0, x1, y1].map((v) => v.toFixed(2)).join(", ")})`);
    }
    if (isDashed(p.tone) && m.subpaths > 1) out.push(`dashed part "${p.d}" has ${m.subpaths} subpaths; pass each as its own string`);
  }
  return out;
}

/**
 * Makes a CAD glyph from its parts, drawn in order (later parts on top).
 * `name` is kebab-case; it becomes the class `ui-cad--<name>` and the
 * component's displayName.
 */
/* @__NO_SIDE_EFFECTS__ */
export function createCadIcon(name: string, parts: readonly (CadPart | readonly CadPart[])[]): CadIcon {
  const flat = parts.flat();
  if (import.meta.env.DEV) for (const problem of glyphProblems(flat)) console.warn(`createCadIcon("${name}"): ${problem}`);
  const prepared: Prepared[] = flat.map((p) => {
    if (!isDashed(p.tone)) return { ...p, length: 0, closed: false };
    const m = measurePath(p.d);
    return { ...p, length: m.length, closed: m.closed };
  });
  const Glyph = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(function CadGlyph({ className, ...props }, ref) {
    const { stroke, unit } = strokeMetrics(props, useLucideContext());
    const node = useMemo(() => iconNode(prepared, stroke, unit), [stroke, unit]);
    return <LucideBase ref={ref} iconNode={node} className={`ui-cad ui-cad--${name}${className ? ` ${className}` : ""}`} {...props} />;
  });
  Glyph.displayName = pascal(name);
  // Lets audits tell a CAD glyph (a tool's meaning) from a generic Lucide icon.
  return Object.assign(Glyph, { cadName: name });
}

/** The kebab-case name a CAD glyph was made with ("extrude-cut"); undefined for Lucide icons and anything else. */
export function cadGlyphName(icon: unknown): string | undefined {
  const name = icon && (typeof icon === "object" || typeof icon === "function") ? (icon as { cadName?: unknown }).cadName : undefined;
  return typeof name === "string" ? name : undefined;
}
