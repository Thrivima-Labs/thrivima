/**
 * The advanced sketch tools inside a sketch session (S3b): the click tools
 * (centre and 3-point rectangles, 3-point and tangent arcs, slots,
 * polygon), Offset, Extend, Split, the Linear and Circular pattern panels,
 * construction mode and the Sketch settings panel.
 *
 * SketchSession stays the owner of the sketch, the selection, the pointer
 * and the undo steps; it hands this hook what it needs (`ToolsEnv` at
 * render, `ToolsActions` by ref for events) and calls back in a handful of
 * places: a press, the rubber band, the status hint, Esc, the context menu,
 * the toolbar and the commands. Everything here commits through the
 * session's `commit`, so each tool is one undo step.
 */
import { phrase } from "../../../i18n";
import { SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Command } from "../../../ui/commands";
import { detectPlatform, registry } from "../../../ui/commands";
import { isRef } from "../refs";
import { anyCurveOf, distanceTo } from "../curves";
import { effectiveShortcut } from "../../../ui/commands/keymap";
import { FloatingPanel } from "../../../ui/components/FloatingPanel";
import { NumberInput } from "../../../ui/components/NumberInput";
import { toast } from "../../../ui/components/Toast";
import { Segmented } from "../../../ui/components/Segmented";
import { Toggle } from "../../../ui/components/Toggle";
import type { MenuItem } from "../../../ui/components/Menu";
import type { ToolbarGroup, ToolbarItem } from "../../../ui/components/Toolbar";
import { usePersistentState } from "../../../ui/lib/persist";
import { commandItem } from "../../../ui/components/contextItems";
import { type LengthUnit } from "../../../ui/format";
import type { OverlayContext } from "../../../viewport/types";
import type { Click } from "../draw";
import type { SketchHit } from "../hitTest";
import { Hud } from "../Hud";
import { snapLabel, type Inference } from "../inference";
import { pointRole, type HudField, type HudKey, type TypedValues } from "../readout";
import { entityPolyline } from "../scene";
import { entityEnds, entityLabel, entityPoints, pointMap, type Frame, type Sketch, type SolveResult } from "../sketchModel";
import { toolDef, type Tool } from "../tools";
import { at, dist, type P } from "./build";
import { clickPreview, clickSpec, DEFAULT_OPTIONS, isClickTool, type ClickTool, type ToolOptions } from "./clickTools";
import { tangentCurvesAt } from "./shapes";
import { ADVANCED_TOOLS, type AdvancedTool } from "./defs";
import { curveOf, nearestOn } from "./curves";
import { extend, planExtend, planSplit, split } from "./extendSplit";
import { hiddenIds, patternOf, patternsOf, tagsOf, type Direction, type PatternDef, type PatternSpec } from "./meta";
import { offset, offsetAt, offsetPreview, offsetSource, orderChain, type OffsetSource } from "./offset";
import { createPattern, describePattern, dissolvePattern, editPattern, patternPreview, removeMade, specProblem } from "./pattern";
import { PatternForm, type DirDraft, type PatternDraft } from "./PatternForm";
import { formatSketchLength, fromMm, getConstructionMode, resetSketchPrefs, setConstructionMode, setSketchPrefs, sketchPrefs, sketchUnits, useConstructionMode, useSketchPrefs, type SketchPrefs } from "./prefs";
import { SettingsForm } from "./SettingsForm";
import { toolCommands } from "./toolCommands";
import { startsTyping, withTypedExprs } from "../typedExpr";
import { aimWithoutPointer, coordTarget, parseCoordText, splitCoord, type Coord, type Pin } from "../coordInput";
import { REF_ORIGIN } from "../refs";
import { useSketchDepth } from "./useSketchDepth";
import type { RegenBody } from "../../regen";
import "./sketchtools.css";

type Pt = [number, number];

/** What the session passes at render. */
export interface ToolsEnv {
  ctx: OverlayContext;
  frame: Frame;
  sketch: Sketch;
  construction: ReadonlySet<string>;
  tool: Tool;
  pointer: { plane: Pt; raw: Pt; client: { x: number; y: number }; snap: string | null; inf: Inference | null } | null;
  hover: string | null;
  selected: ReadonlySet<string>;
  overlay: { root: HTMLDivElement; annot: HTMLDivElement; ui: HTMLDivElement } | null;
  /** The drawn grid's spacing (C1), for grid snap. */
  gridSpacing: number | null | undefined;
  /** The model's bodies (their display meshes), for Insert curve › Section. */
  bodies?: readonly RegenBody[];
}

export type Parsed = { value: number; expr?: string } | { error: string };

/** What the session does for the tools at event time (assigned to a ref each render). */
export interface ToolsActions {
  commit(next: Sketch, cons: Iterable<string>, label: string): void;
  setTool(t: Tool): void;
  trySolve(s: Sketch): SolveResult | null;
  hint(title: string, description?: string): void;
  focusCanvas(): void;
  parseValue(text: string, kind: "length" | "angle"): Parsed;
  setSelected(ids: Set<string>): void;
  toggleConstruction(ids?: string[]): void;
  setHover(id: string | null): void;
  help(): void;
  /** The pointer on the sketch plane (the session's layer). */
  planePoint(ev: { clientX: number; clientY: number }): Pt | null;
  /** Holds the point the next commit makes at `pin.at` with driving dimensions (typed coordinates, R5F-11). */
  pin(pin: Pin): void;
  /** Back to the Line tool with its chain going on from `end` (after a tangent arc started from a chain). */
  resumeChain(end: Click): void;
}

interface HudEdit {
  texts: Partial<Record<HudKey, string>>;
  focus: number;
  error?: string | null;
  at: { x: number; y: number };
}

const XY_KEYS: readonly HudKey[] = ["x", "y"];
const xyField = (key: "x" | "y", unit: LengthUnit) => ({ key, label: key.toUpperCase(), short: key.toUpperCase(), unit });

const isAdvanced = (t: Tool): t is AdvancedTool => ADVANCED_TOOLS.some((d) => d.id === t);
const DRAG_PX = 4;

/** Largest 1, 2 or 5 × 10ⁿ not above `x`: offset distances snap to it while pointing. */
function niceFloor(x: number): number {
  const e = 10 ** Math.floor(Math.log10(x));
  const m = x / e;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * e;
}

const newDir = (dir: DirDraft["dir"], spacingMm: number): DirDraft => ({ dir, line: null, angle: "0", count: "3", spacing: String(+fromMm(spacingMm).toFixed(4)), extent: false, reverse: false });

export function useSketchTools(env: ToolsEnv, actions: { current: ToolsActions | null }) {
  const { ctx, sketch, construction, tool, pointer, hover, selected, overlay } = env;
  const act = () => actions.current!;
  const prefs = useSketchPrefs();
  const constructionMode = useConstructionMode();

  // ------------------------------------------------------------- state

  const [clicks, setClicks] = useState<Click[]>([]);
  const [locked, setLocked] = useState<TypedValues>({});
  // The expressions behind typed values (`#len / 2`), put on the dimensions they make (F3).
  const [lockedExprs, setLockedExprs] = useState<Partial<Record<HudKey, string>>>({});
  const [hud, setHud] = useState<HudEdit | null>(null);
  const [storedOpts, setOpts] = usePersistentState<ToolOptions>("sketch.tool-options", DEFAULT_OPTIONS, (v): v is ToolOptions => !!v && typeof v === "object" && typeof (v as ToolOptions).sides === "number");
  // Options saved before a field existed take its default (corner radius, rho, pieces).
  const opts = useMemo(() => ({ ...DEFAULT_OPTIONS, ...storedOpts }), [storedOpts]);
  const [offsetOpts, setOffsetOpts] = usePersistentState<{ both: boolean; chain: boolean }>("sketch.offset", { both: false, chain: false });
  const [pattern, setPattern] = useState<PatternDraft | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsBefore = useRef<SketchPrefs | null>(null);
  const [dirDrag, setDirDrag] = useState<{ from: Pt; to: Pt } | null>(null);
  // Offset: the curve (and its chain) clicked first; the pointer then sets the distance.
  const [offsetPick, setOffsetPick] = useState<string | null>(null);
  /**
   * Whether the pick takes the curve's whole chain: "Whole chain", flipped by Alt on the click.
   * One curve by default: offsetting one side of an outline is the common case (2d-d-10).
   */
  const [offsetFollow, setOffsetFollow] = useState(false);

  // feat/sketch-depth: tangent circle, intersect, divide, spline edits, panels, clipboard (useSketchDepth.tsx).
  const depth = useSketchDepth(env, actions, { opts, setOpts, prefs });

  // A line chain switched to a tangent arc (A) starts the arc at the chain's end; Line takes the chain back after.
  const pendingClicks = useRef<Click[] | null>(null);
  const chainArc = useRef(false);

  // A new tool starts clean.
  useEffect(() => {
    setClicks(pendingClicks.current ?? []);
    chainArc.current = !!pendingClicks.current && tool === "arc-tangent";
    pendingClicks.current = null;
    setLocked({});
    setLockedExprs({});
    setHud(null);
    setOffsetPick(null);
    if (tool === "pattern-linear" || tool === "pattern-circular") {
      setPattern((p) => (p && p.kind === (tool === "pattern-linear" ? "linear" : "circular") ? p : newPattern(tool === "pattern-linear" ? "linear" : "circular")));
    } else setPattern(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // ------------------------------------------------------------- patterns

  function newPattern(kind: "linear" | "circular", editing?: PatternDef): PatternDraft {
    if (editing) return draftOf(editing);
    const ids = [...selected];
    const isEnt = (id: string) => sketch.entities.some((e) => e.id === id);
    const used = new Set(sketch.entities.flatMap(entityPoints));
    let sources = ids.filter((id) => isEnt(id) || (sketch.points.some((p) => p.id === id) && !used.has(id)));
    // A point picked beside entities is the circular pattern's centre.
    let center: string | "origin" | null = "origin";
    if (kind === "circular") {
      const pts = ids.filter((id) => sketch.points.some((p) => p.id === id));
      const lone = pts.length === 1 && ids.some(isEnt) ? pts[0] : null;
      if (lone) {
        center = lone;
        sources = sources.filter((x) => x !== lone);
      }
    }
    const span = extentOf(sources);
    const spacing = span > 0 ? niceFloor(span * 1.5) : 10;
    return {
      kind,
      editing: null,
      sources,
      field: sources.length ? null : "entities",
      first: newDir("h", spacing),
      second: null,
      center,
      count: kind === "circular" ? "6" : "3",
      angle: "360",
      full: true,
      reverse: false,
    };
  }

  function extentOf(ids: string[]): number {
    const P0 = pointMap(sketch);
    const xs: number[] = [];
    for (const id of ids) {
      const e = sketch.entities.find((x) => x.id === id);
      for (const p of e ? entityPoints(e) : [id]) {
        const q = P0.get(p);
        if (q) xs.push(q.x);
      }
      if (e?.type === "circle") {
        const c = P0.get(e.center);
        if (c) xs.push(c.x - e.r, c.x + e.r);
      }
    }
    return xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
  }

  /** The draft of an existing pattern, with the spacing as the sketch has it now (it may have been edited in place). */
  function draftOf(def: PatternDef): PatternDraft {
    const sp = def.spec;
    const shown = (axis: 1 | 2) => sketch.constraints.find((c) => tagsOf(c).pattern === def.id && tagsOf(c).show && (tagsOf(c).axis ?? 1) === axis);
    const valueOf = (axis: 1 | 2, fallback: number) => {
      const c = shown(axis);
      return c && c.type === "length" ? c.d : fallback;
    };
    const dirDraft = (d: Direction, count: number, spacing: number, extent: boolean | undefined, reverse: boolean | undefined): DirDraft => ({
      dir: d.kind,
      line: d.kind === "line" ? d.line : null,
      angle: d.kind === "free" ? String(+d.angle.toFixed(3)) : "0",
      count: String(count),
      spacing: String(+fromMm(spacing).toFixed(4)),
      extent: !!extent,
      reverse: !!reverse,
    });
    if (sp.kind === "circular") {
      // The step between copies as the sketch has it: its angle dimension may have been edited in place.
      const c = sketch.constraints.find((x) => tagsOf(x).pattern === def.id && tagsOf(x).show && x.type === "angle");
      const specStep = (Math.abs(Math.abs(sp.angle) - 360) < 1e-9 ? 360 / sp.count : sp.angle / Math.max(1, sp.count - 1)) * (sp.reverse ? -1 : 1);
      const step = c?.type === "angle" ? c.deg : specStep;
      const full = Math.abs(Math.abs(step) * sp.count - 360) < 1e-6;
      const angle = full ? 360 : +(Math.abs(step) * Math.max(1, sp.count - 1)).toFixed(6);
      return { kind: "circular", editing: def.id, sources: [...def.sources], field: null, first: newDir("h", 10), second: null, center: sp.center, count: String(sp.count), angle: String(angle), full, reverse: step < 0 };
    }
    return {
      kind: "linear",
      editing: def.id,
      sources: [...def.sources],
      field: null,
      first: dirDraft(sp.dir, sp.count, valueOf(1, sp.spacing), sp.extent, sp.reverse),
      second: sp.second ? dirDraft(sp.second.dir, sp.second.count, valueOf(2, sp.second.spacing), sp.second.extent, sp.second.reverse) : null,
      center: null,
      count: "3",
      angle: "360",
      full: true,
      reverse: false,
    };
  }

  /** The draft as a spec, or its field errors. */
  const parsedPattern = useMemo((): { spec: PatternSpec | null; errors: Record<string, string>; problem: string | null } => {
    if (!pattern) return { spec: null, errors: {}, problem: null };
    const errors: Record<string, string> = {};
    const num = (key: string, text: string, kind: "length" | "angle" | "count"): number | null => {
      if (kind === "count") {
        const n = Number(text.trim());
        if (!Number.isInteger(n) || n < 1) {
          errors[key] = "Enter a whole number.";
          return null;
        }
        return n;
      }
      const r = act().parseValue(text, kind);
      if ("error" in r) {
        errors[key] = r.error;
        return null;
      }
      return r.value;
    };
    const dirOf = (prefix: string, d: DirDraft): Direction | null => {
      if (d.dir === "h" || d.dir === "v") return { kind: d.dir };
      if (d.dir === "line") return d.line ? { kind: "line", line: d.line } : null;
      const a = num(`${prefix}.angle`, d.angle, "angle");
      return a == null ? null : { kind: "free", angle: a };
    };
    let spec: PatternSpec | null = null;
    if (pattern.kind === "linear") {
      const d1 = dirOf("first", pattern.first);
      const c1 = num("first.count", pattern.first.count, "count");
      const s1 = num("first.spacing", pattern.first.spacing, "length");
      let second: Extract<PatternSpec, { kind: "linear" }>["second"] = null;
      let ok2 = true;
      if (pattern.second) {
        const d2 = dirOf("second", pattern.second);
        const c2 = num("second.count", pattern.second.count, "count");
        const s2 = num("second.spacing", pattern.second.spacing, "length");
        ok2 = !!d2 && c2 != null && s2 != null;
        if (ok2) second = { dir: d2!, count: c2!, spacing: Math.abs(s2!), extent: pattern.second.extent, reverse: pattern.second.reverse };
      }
      if (d1 && c1 != null && s1 != null && ok2) spec = { kind: "linear", dir: d1, count: c1, spacing: Math.abs(s1), extent: pattern.first.extent, reverse: pattern.first.reverse, second };
    } else {
      const c = num("count", pattern.count, "count");
      const a = pattern.full ? 360 : num("angle", pattern.angle, "angle");
      if (c != null && a != null && pattern.center) spec = { kind: "circular", center: pattern.center, count: c, angle: Math.abs(a), reverse: pattern.reverse };
    }
    if (pattern.kind === "circular" && !pattern.center) return { spec: null, errors, problem: "Pick the centre point, or the origin." };
    if (!pattern.sources.length) return { spec: null, errors, problem: "Select the entities to copy: click them in the sketch." };
    if (!spec) return { spec: null, errors, problem: Object.values(errors)[0] ?? (pattern.first.dir === "line" ? "Pick a line for the direction." : "Check the values.") };
    // The origin is a centre to be made: check against a stand-in point there.
    const base = withOrigin(editingBase(sketch, pattern.editing), spec);
    return { spec, errors, problem: specProblem(base.sketch, pattern.sources, base.spec) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pattern, sketch]);

  /** The sketch a pattern is (re)made on: an edit starts from the sketch without its old copies. */
  function editingBase(s: Sketch, id: string | null): Sketch {
    return id ? removeMade(s, id, true) : s;
  }

  /** A circular spec centred on the origin gets a point there (fixed at the origin) to turn about. */
  function withOrigin(s: Sketch, spec: PatternSpec): { sketch: Sketch; spec: PatternSpec } {
    if (spec.kind !== "circular" || spec.center !== "origin") return { sketch: s, spec };
    const fixed = s.constraints.find((c) => c.type === "fix" && Math.abs(c.x) < 1e-9 && Math.abs(c.y) < 1e-9);
    if (fixed && fixed.type === "fix") return { sketch: s, spec: { ...spec, center: fixed.p } };
    let i = 1;
    const used = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
    while (used.has(`p${i}`)) i++;
    const id = `p${i}`;
    return { sketch: { ...s, points: [...s.points, { id, x: 0, y: 0 }], constraints: [...s.constraints, { type: "fix", p: id, x: 0, y: 0 }] }, spec: { ...spec, center: id } };
  }

  const patternShown = useMemo((): P[][] => {
    if (!pattern || !parsedPattern.spec || parsedPattern.problem) return [];
    const base = withOrigin(editingBase(sketch, pattern.editing), parsedPattern.spec);
    const r = patternPreview(base.sketch, pattern.sources, base.spec, (e, sk) => entityPolyline(e, pointMap(sk)));
    return Array.isArray(r) ? r : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pattern, parsedPattern, sketch]);

  const applyPattern = () => {
    if (!pattern || !parsedPattern.spec || parsedPattern.problem) return;
    const base = withOrigin(editingBase(sketch, pattern.editing), parsedPattern.spec);
    const label = pattern.kind === "linear" ? "Linear pattern" : "Circular pattern";
    const r = pattern.editing
      ? editPattern(withOrigin(sketch, parsedPattern.spec).sketch, pattern.editing, base.spec, construction, pattern.sources)
      : createPattern(base.sketch, pattern.sources, base.spec, construction);
    if (!r.ok) return act().hint(`${label}: ${r.error}`);
    const verdict = act().trySolve(r.sketch);
    if (verdict?.status === "conflicting") return act().hint(`${label} conflicts with the sketch`, "The copies can't hold with the constraints already on them. Remove a constraint, or change the spacing.");
    act().commit(r.sketch, [...construction, ...r.construction], pattern.editing ? "Edit pattern" : label);
    setPattern(null);
    act().setSelected(new Set());
    act().setTool("select");
    act().focusCanvas();
  };

  const closePattern = () => {
    setPattern(null);
    if (tool === "pattern-linear" || tool === "pattern-circular") act().setTool("select");
    act().focusCanvas();
  };

  /** Opens the pattern panel on an existing pattern. */
  const openPatternEdit = (id: string) => {
    const def = patternsOf(sketch).find((p) => p.id === id);
    if (!def) return act().hint("That pattern no longer exists.");
    act().setTool(def.spec.kind === "linear" ? "pattern-linear" : "pattern-circular");
    // After the tool's own reset.
    setTimeout(() => setPattern(draftOf(def)), 0);
  };

  const dissolve = (id: string) => {
    if (!patternsOf(sketch).some((p) => p.id === id)) return;
    act().commit(dissolvePattern(sketch, id), construction, "Dissolve pattern");
  };

  const deleteCopies = (id: string) => {
    if (!patternsOf(sketch).some((p) => p.id === id)) return;
    act().commit(removeMade(sketch, id), construction, "Delete pattern copies");
  };

  // ------------------------------------------------------------- offset, extend, split

  const offsetSrc = useMemo((): OffsetSource | { error: string } | null => {
    if (tool !== "offset") return null;
    if (offsetPick && sketch.entities.some((e) => e.id === offsetPick)) return offsetSource(sketch, offsetPick, { follow: offsetFollow, construction });
    const sel = [...selected].filter((id) => sketch.entities.some((e) => e.id === id));
    if (sel.length) return sel.length === 1 ? offsetSource(sketch, sel[0], { follow: offsetOpts.chain, construction }) : orderChain(sketch, sel);
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, selected, offsetPick, offsetFollow, sketch, offsetOpts.chain, construction]);

  /** The line or arc passing within the pick distance of `pt` without ending there. */
  function curveThrough(pt: Pt): string | null {
    const tol = ctx.worldPerPixel() * 8;
    const hidden = hiddenIds(sketch);
    const P0 = pointMap(sketch);
    let best: { id: string; d: number } | null = null;
    for (const e of sketch.entities) {
      if (e.type === "circle" || hidden.has(e.id)) continue;
      const k = curveOf(sketch, e, P0);
      if (!k) continue;
      const n = nearestOn(k, pt);
      const ends = entityPoints(e).filter((q) => q !== (e.type === "arc" ? e.center : "")).map((q) => P0.get(q)).filter(Boolean);
      if (ends.some((q) => Math.hypot(q!.x - pt[0], q!.y - pt[1]) < tol)) continue;
      if (n.d < tol && (!best || n.d < best.d)) best = { id: e.id, d: n.d };
    }
    return best?.id ?? null;
  }

  /** The entity under the pointer, or the one curve that ends at the hovered point. */
  /**
   * Of the curves ending at point `pid`, the one the pointer lies along (a 2 mm keyhole side next to
   * its arc, p3-2d1 F5): a click that close to a shared end lands on the point, not on a curve.
   */
  function endOwnerNearest(pid: string, pt: Pt): string | null {
    const P = pointMap(sketch);
    let best: { id: string; d: number } | null = null;
    for (const e of sketch.entities) {
      if (!entityEnds(e).includes(pid) || isRef(e.id)) continue;
      const c = anyCurveOf(e, P);
      if (!c) continue;
      const d = distanceTo(c, pt);
      if (!best || d < best.d) best = { id: e.id, d };
    }
    return best?.id ?? null;
  }

  function hoveredEntity(): string | null {
    if (!hover) return null;
    if (sketch.entities.some((e) => e.id === hover)) return hover;
    const ends = sketch.entities.filter((e) => entityEnds(e).includes(hover));
    return ends.length === 1 ? ends[0].id : null;
  }

  /** The signed offset distance at the pointer, snapped to a step that suits the zoom. */
  const offsetDelta = (): number | null => {
    const src = offsetSrc;
    if (!src || "error" in src || !pointer) return null;
    const d = offsetAt(sketch, src, pointer.raw);
    const step = niceFloor(Math.max(ctx.worldPerPixel() * 2, 0.01));
    const mag = Math.max(step, Math.round(Math.abs(d) / step) * step);
    return d < 0 ? -mag : mag;
  };

  const applyOffset = (distance: number, side: 1 | -1, expr?: string) => {
    const src = offsetSrc;
    if (!src) return act().hint("Point at a curve to offset.");
    if ("error" in src) return act().hint("Offset", src.error);
    const r = offset(sketch, src, { distance, side, bothSides: offsetOpts.both, construction, expr });
    if (!r.ok) return act().hint("Offset", r.error);
    const verdict = act().trySolve(r.sketch);
    if (verdict?.status === "conflicting") return act().hint("The offset conflicts with the sketch", "Its copy can't hold with the constraints already there.");
    act().commit(r.sketch, [...construction, ...r.construction], offsetOpts.both ? "Offset both sides" : "Offset");
    act().setSelected(new Set());
    setOffsetPick(null);
  };

  const extendPlan = useMemo(() => {
    if (tool !== "extend" || !pointer) return null;
    const id = hoveredEntity();
    return id ? planExtend(sketch, id, pointer.raw) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, hover, pointer, sketch]);

  const splitPlan = useMemo(() => {
    if (tool !== "split" || !pointer) return null;
    const id = hover && sketch.entities.some((e) => e.id === hover) ? hover : curveThrough(pointer.raw);
    return id ? planSplit(sketch, id, pointer.raw, ctx.worldPerPixel() * prefs.snapRadius) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, hover, pointer, sketch, prefs.snapRadius]);

  const doExtend = (id: string, near: Pt) => {
    const r = extend(sketch, id, near);
    if (!r.ok) return act().hint("Extend", r.error);
    const verdict = act().trySolve(r.sketch);
    if (verdict?.status === "conflicting") return act().hint("Extending conflicts with the sketch", "A dimension or constraint holds that end where it is. Change or remove it first.");
    act().commit(r.sketch, construction, "Extend");
    if (r.dropped) act().hint(`Extend: ${r.dropped === 1 ? "a dimension" : `${r.dropped} dimensions`} that held the end where it was went with it`, "The end now sits on the curve it meets.");
  };

  const doSplit = (id: string, near: Pt) => {
    const plan = planSplit(sketch, id, near, ctx.worldPerPixel() * prefs.snapRadius);
    if ("error" in plan) return act().hint("Split", plan.error);
    const r = split(sketch, plan);
    if (!r.ok) return act().hint("Split", r.error);
    const cons = construction.has(id) ? [...construction, r.second] : [...construction];
    act().commit(r.sketch, cons, "Split");
    if (r.dropped.length) act().hint(`Split: the ${r.dropped.map((d) => d.toLowerCase()).join(" and ")} constraint was removed`, "It measured the whole line, which is now two.");
  };

  // ------------------------------------------------------------- click tools

  const spec = isAdvanced(tool) ? clickSpec(tool) : null;
  const pointerAt: Pt | null = pointer?.plane ?? null;
  // Typed steps don't need the pointer on the canvas: without it the shape points along +X from its last click.
  const aimAt: Pt | null = pointerAt ?? aimOffCanvas();
  /** Where the next step aims with no pointer. Along +X can be on the line of the clicks, where a
   * 3-point arc's radius or an arc slot's sweep has no readout, so no field took the typed value. */
  function aimOffCanvas(): Pt | null {
    const base = aimWithoutPointer(clicks);
    const last = clicks.at(-1);
    if (!base || !spec || !last) return base;
    const tries: Pt[] = [base, [last.x, last.y + 1], [last.x - 1, last.y], [last.x, last.y - 1]];
    return tries.find((p) => spec.readout(clicks, p, opts, sketch).length > 0) ?? base;
  }

  /** A click (or a typed value that stands for one): the next step of the shape, or the shape itself. */
  const placeClick = (c: Click, values: TypedValues = {}, exprs: Partial<Record<HudKey, string>> = {}) => {
    if (!spec || !isClickTool(tool)) return;
    if (tool === "arc-tangent" && !clicks.length && !c.id) {
      // A click near a free end means that end, even when the press landed beside it (a typed
      // line's end under its dimension labels, 3d-c-08).
      const end = nearestEnd(at(c), ctx.worldPerPixel() * 12);
      if (end) c = end;
    }
    if (!clicks.length && spec.first) {
      const problem = spec.first(sketch, c);
      if (problem) return act().hint(problem);
    }
    const lock = { ...locked, ...values };
    const lockE = { ...lockedExprs, ...exprs };
    const withExprs = (r: ReturnType<NonNullable<typeof spec>["make"]>) => ("error" in r ? r : { ...r, sketch: withTypedExprs(sketch, r.sketch, lock, lockE) });
    if (spec.open) {
      const tol = ctx.worldPerPixel() * 6;
      const least = spec.least ?? 2;
      const last = clicks.at(-1);
      // A click back on the first point closes the shape.
      if (spec.close && clicks.length >= least && dist(at(clicks[0]), at(c)) < tol) {
        const r = spec.close(sketch, clicks, opts);
        return finishShape(r);
      }
      // A second click on the last point (a double click) finishes it.
      if (last && dist(at(last), at(c)) < tol) {
        if (clicks.length >= least) finishShape(withExprs(spec.make(sketch, clicks.slice(0, -1), clicks[clicks.length - 1], lock, opts)));
        return;
      }
      setClicks([...clicks, c]);
      setLocked(lock);
      setLockedExprs(lockE);
      return;
    }
    if (clicks.length + 1 < spec.steps) {
      const last = clicks.at(-1);
      if (last && dist(at(last), at(c)) < ctx.worldPerPixel() * 2) return;
      setClicks([...clicks, c]);
      setLocked(lock);
      setLockedExprs(lockE);
      return;
    }
    const r = withExprs(spec.make(sketch, clicks, c, lock, opts));
    if ("error" in r) return act().hint(r.error);
    act().commit(r.sketch, [...construction, ...r.construction], toolDef(tool).label);
    setClicks([]);
    setLocked({});
    setLockedExprs({});
    if (tool === "arc-tangent" && chainArc.current) {
      // Started from a line chain: back to Line, going on from the arc's far end.
      const arc = r.sketch.entities.find((e) => e.id === r.made[0]);
      const from = clicks[0]?.id;
      const endId = arc?.type === "arc" ? (arc.start === from ? arc.end : arc.start) : null;
      const p = endId ? pointMap(r.sketch).get(endId) : null;
      chainArc.current = false;
      if (p) act().resumeChain({ id: p.id, x: p.x, y: p.y });
    }
  };

  /** The end of a line or arc nearest `p` within `tol`, a free end (one curve) first. */
  const nearestEnd = (p: Pt, tol: number): Click | null => {
    let best: { c: Click; d: number } | null = null;
    for (const q of sketch.points) {
      const n = tangentCurvesAt(sketch, q.id).length;
      if (!n) continue;
      const d = Math.hypot(q.x - p[0], q.y - p[1]) + (n > 1 ? tol / 2 : 0);
      if (d <= tol && (!best || d < best.d)) best = { c: { id: q.id, x: q.x, y: q.y }, d };
    }
    return best?.c ?? null;
  };

  /** A: the line chain ending at `end` goes on as a tangent arc (then back to Line). */
  const continueWithArc = (end: Click): boolean => {
    if (!end.id || !tangentCurvesAt(sketch, end.id).length) return false;
    pendingClicks.current = [end];
    act().setTool("arc-tangent");
    return true;
  };

  /** Commits what an open tool (Spline) made, or says why it could not. */
  function finishShape(r: ReturnType<NonNullable<typeof spec>["make"]>) {
    if ("error" in r) return act().hint(r.error);
    act().commit(r.sketch, [...construction, ...r.construction], toolDef(tool).label);
    setClicks([]);
    setLocked({});
    setLockedExprs({});
  }

  const fields = useMemo((): HudField[] => {
    const lenUnit = sketchUnits();
    if (tool === "offset") {
      const d = offsetDelta();
      return d == null ? [] : [{ key: "length", label: "Distance", short: "D", unit: lenUnit, value: Math.abs(d) }];
    }
    // The first click can be typed as X, Y (R5F-11), like the basic tools'.
    if (spec && !clicks.length && isClickTool(tool)) {
      const role = pointRole(tool, 0);
      return [{ ...xyField("x", lenUnit), ...(role ? { label: `${role} X` } : {}), value: pointerAt?.[0] ?? 0 }, { ...xyField("y", lenUnit), ...(role ? { label: `${role} Y` } : {}), value: pointerAt?.[1] ?? 0 }];
    }
    if (!spec || !aimAt || (!clicks.length && tool !== "polygon")) return [];
    return clicks.length ? spec.readout(clicks, aimAt, opts, sketch) : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, spec, pointerAt, clicks, opts, sketch, offsetSrc]);

  const typedKeys = (): readonly HudKey[] => (tool === "offset" ? (fields.length ? ["length"] : []) : spec && !clicks.length && isClickTool(tool) ? XY_KEYS : spec ? spec.typed(clicks.length) : []);

  const typedValues = useMemo((): { values: TypedValues; errors: Partial<Record<HudKey, string>>; exprs: Partial<Record<HudKey, string>> } => {
    const values: TypedValues = {};
    const errors: Partial<Record<HudKey, string>> = {};
    const exprs: Partial<Record<HudKey, string>> = {};
    for (const [k, text] of Object.entries(hud?.texts ?? {}) as [HudKey, string][]) {
      if (!text.trim()) continue;
      // `x, y`, `@dx, dy` and `r<θ` are read by typedCoord (in any step's first field).
      if (splitCoord(text)) continue;
      const p = act().parseValue(text, k === "angle" || k === "sweep" ? "angle" : "length");
      if ("error" in p) errors[k] = p.error;
      else {
        values[k] = k === "angle" ? p.value : Math.abs(p.value);
        if (p.expr) exprs[k] = p.expr;
      }
    }
    return { values, errors, exprs };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hud?.texts]);

  /** The coordinate typed in the X and Y fields (or as `x, y` in X), with expressions kept. */
  const typedCoord = (): Coord | null => {
    const text = (k: HudKey) => hud?.texts[k]?.trim() ?? "";
    const one = (t: string, kind: "length" | "angle") => {
      const p = act().parseValue(t, kind);
      return "error" in p ? null : { value: p.value, expr: p.expr };
    };
    const ct = splitCoord(text("x"));
    if (ct) {
      const a = one(ct.a, "length"), b = ct.b ? one(ct.b, ct.polar ? "angle" : "length") : null;
      if (!a || !b) return null;
      return ct.polar ? { rel: false, polar: true, r: a, deg: b } : { rel: false, polar: false, x: a, y: b };
    }
    const x = text("x") ? one(text("x"), "length") : { value: pointerAt?.[0] ?? 0 };
    const y = text("y") ? one(text("y"), "length") : { value: pointerAt?.[1] ?? 0 };
    return x && y ? { rel: false, polar: false, x, y } : null;
  };

  const commitTyped = () => {
    if (!hud) return;
    const keys = typedKeys();
    const bad = keys.findIndex((k) => typedValues.errors[k]);
    if (bad >= 0) return setHud({ ...hud, focus: bad, error: typedValues.errors[keys[bad]] });
    if (tool === "offset") {
      const d = typedValues.values.length;
      if (d == null || !(d > 0)) return setHud({ ...hud, focus: 0, error: "Enter a distance greater than zero." });
      const side = (offsetDelta() ?? 1) < 0 ? -1 : 1;
      applyOffset(d, side, typedValues.exprs.length);
      setHud(null);
      act().focusCanvas();
      return;
    }
    if (spec && !clicks.length && isClickTool(tool)) {
      // A typed first point: X and Y, or `x, y` / `r<θ` in X. Held there by driving dimensions.
      const coord = typedCoord();
      if (!coord) return setHud({ ...hud, focus: 0, error: "Type X and Y, like 12 and -4, or 12, -4." });
      const target = coordTarget(coord, null);
      act().pin({ at: target, coord, from: REF_ORIGIN });
      setHud(null);
      placeClick({ id: null, x: target[0], y: target[1] });
      act().focusCanvas();
      return;
    }
    if (!spec || !aimAt) return;
    const last = clicks.at(-1);
    const ct = last && keys.length ? splitCoord(hud.texts[keys[0]] ?? "") : null;
    if (last && ct) {
      // A later click typed as a point: `x, y` from the origin, `@dx, dy` (or `@r<θ`) from the last click.
      const coord = parseCoordText(ct, (t, kind) => {
        const p = act().parseValue(t, kind);
        return "error" in p ? null : { value: p.value, expr: p.expr };
      });
      if (!coord) return setHud({ ...hud, focus: 0, error: "Type a point like 40, 10 or @40, 0, or a value." });
      const target = coordTarget(coord, at(last));
      if (dist(target, at(last)) < 1e-9) return setHud({ ...hud, focus: 0, error: "That is the point just placed." });
      act().pin({ at: target, coord, from: coord.rel ? (last.id ?? at(last)) : REF_ORIGIN });
      setHud(null);
      placeClick({ id: null, x: target[0], y: target[1] });
      act().focusCanvas();
      return;
    }
    const r = spec.next(clicks, aimAt, typedValues.values, opts);
    if ("error" in r) return setHud({ ...hud, focus: Math.max(0, keys.indexOf(r.key)), error: r.error });
    setHud(null);
    placeClick({ id: null, x: r.at[0], y: r.at[1] }, typedValues.values, typedValues.exprs);
    act().focusCanvas();
  };

  // ------------------------------------------------------------- presses

  const owns = (t: Tool) => isAdvanced(t);

  const onDown = (e: PointerEvent, pt: Pt, hit: SketchHit, click: Click) => {
    if (hud) setHud(null);
    if (depth.handles(tool)) return depth.onDown(e, pt, hit, click);
    switch (tool) {
      case "offset": {
        // The first click picks what to offset; the next one places the copy.
        if (!offsetSrc) {
          const id = hit?.kind === "entity" ? hit.id : hit?.kind === "point" ? hoveredEntity() : null;
          if (!id) return act().hint("Click a curve to offset.");
          const follow = offsetOpts.chain !== e.altKey;
          const src = offsetSource(sketch, id, { follow, construction });
          if ("error" in src) return act().hint("Offset", src.error);
          // The picked chain shows selected while the distance is set.
          act().setSelected(new Set(src.kind === "chain" ? src.chain.segs.map((x) => x.id) : [src.id]));
          setOffsetFollow(follow);
          return setOffsetPick(id);
        }
        if ("error" in offsetSrc) return act().hint("Offset", offsetSrc.error);
        const d = offsetDelta();
        if (d == null) return;
        return applyOffset(Math.abs(d), d < 0 ? -1 : 1);
      }
      case "extend": {
        const id = hit?.kind === "entity" ? hit.id : hit?.kind === "point" ? hoveredEntity() ?? endOwnerNearest(hit.id, pt) : null;
        if (!id) return act().hint("Click near the end of a curve.");
        return doExtend(id, pt);
      }
      case "split": {
        // On a point where curves meet, the curve that runs through it (not one that ends there) is split.
        const id = hit?.kind === "entity" ? hit.id : curveThrough(pt);
        if (!id) return act().hint("Click a line or arc where it should break.");
        return doSplit(id, pt);
      }
      case "pattern-linear":
      case "pattern-circular":
        return patternPick(e, pt, hit, click);
      default:
        return placeClick(click);
    }
  };

  function patternPick(e: PointerEvent, pt: Pt, hit: SketchHit, click: Click) {
    if (!pattern) return;
    const field = pattern.field;
    if (field === "center") {
      if (hit?.kind === "point") return setPattern({ ...pattern, center: hit.id, field: null });
      if (click.snap?.kind === "origin" || Math.hypot(pt[0], pt[1]) < ctx.worldPerPixel() * prefs.snapRadius) return setPattern({ ...pattern, center: "origin", field: null });
      return act().hint("Pick a point for the centre, or the origin.");
    }
    if (field === "line" || field === "line2") {
      const ent = hit?.kind === "entity" ? sketch.entities.find((x) => x.id === hit.id) : null;
      if (ent?.type !== "line") return act().hint("The direction must be a line.");
      if (field === "line") return setPattern({ ...pattern, first: { ...pattern.first, dir: "line", line: ent.id }, field: null });
      return setPattern({ ...pattern, second: pattern.second && { ...pattern.second, dir: "line", line: ent.id }, field: null });
    }
    if (hit?.kind === "entity" || (hit?.kind === "point" && !sketch.entities.some((x) => entityPoints(x).includes(hit.id)))) {
      const id = hit.id;
      const sources = pattern.sources.includes(id) ? pattern.sources.filter((x) => x !== id) : [...pattern.sources, id];
      return setPattern({ ...pattern, sources, field: "entities" });
    }
    // A drag on empty canvas sets a linear pattern's direction and spacing.
    if (pattern.kind === "linear" && !hit) {
      setDirDrag({ from: pt, to: pt });
      ctx.dom.setPointerCapture(e.pointerId);
    }
  }

  // The direction drag follows the pointer until it is let go.
  useEffect(() => {
    if (!dirDrag) return;
    const dom = ctx.dom;
    const start = dirDrag.from;
    const startPx = { x: 0, y: 0, set: false };
    const plane = (ev: PointerEvent): Pt | null => act().planePoint(ev);
    const move = (ev: PointerEvent) => {
      if (!startPx.set) Object.assign(startPx, { x: ev.clientX, y: ev.clientY, set: true });
      const p = plane(ev);
      if (p) setDirDrag({ from: start, to: p });
    };
    const up = (ev: PointerEvent) => {
      if (dom.hasPointerCapture(ev.pointerId)) dom.releasePointerCapture(ev.pointerId);
      const p = plane(ev);
      setDirDrag(null);
      if (!p || Math.hypot(ev.clientX - startPx.x, ev.clientY - startPx.y) < DRAG_PX || dist(start, p) < ctx.worldPerPixel() * DRAG_PX) return;
      const angle = (Math.atan2(p[1] - start[1], p[0] - start[0]) * 180) / Math.PI;
      const step = niceFloor(Math.max(ctx.worldPerPixel() * 2, 0.01));
      const spacing = Math.max(step, Math.round(dist(start, p) / step) * step);
      setPattern((d) => d && { ...d, first: { ...d.first, dir: "free", angle: String(+angle.toFixed(2)), spacing: String(+fromMm(spacing).toFixed(4)), extent: false, reverse: false } });
    };
    const cancel = (ev: PointerEvent) => {
      if (dom.hasPointerCapture(ev.pointerId)) dom.releasePointerCapture(ev.pointerId);
      setDirDrag(null);
    };
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerup", up);
    dom.addEventListener("pointercancel", cancel);
    return () => {
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerup", up);
      dom.removeEventListener("pointercancel", cancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirDrag != null]);

  // ------------------------------------------------------------- keys: typed values and Enter

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (!isAdvanced(tool) || hud || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=dialog], [role=menu]")) return;
    // A tangent arc started from a line chain: L goes back to lines from the same end, without an arc.
    if (tool === "arc-tangent" && chainArc.current && clicks.length === 1 && (e.key === "l" || e.key === "L")) {
      e.preventDefault();
      e.stopPropagation();
      chainArc.current = false;
      act().resumeChain(clicks[0]);
      return;
    }
    const onCanvas = !t || t === document.body || !!t.closest?.(".sk-overlay, .viewport, .sketch-toolbar");
    if (!onCanvas) return;
    // The pattern panel says Enter applies: from the canvas too, as its hint after the picks says.
    if (e.key === "Enter" && pattern && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (parsedPattern.problem || !parsedPattern.spec) return act().hint(pattern.kind === "linear" ? "Linear pattern" : "Circular pattern", parsedPattern.problem ?? "Click the entities to copy first.");
      return applyPattern();
    }
    // Enter finishes an open shape (Spline) with the points clicked so far.
    if (e.key === "Enter" && spec?.open && clicks.length) {
      e.preventDefault();
      e.stopPropagation();
      if (clicks.length < (spec.least ?? 2)) return act().hint(`${toolDef(tool).label}: click at least ${spec.least ?? 2} points, then press Enter.`);
      finishShape(spec.make(sketch, clicks.slice(0, -1), clicks[clicks.length - 1], locked, opts));
      return;
    }
    // Enter places the next click at the pointer, as with Line.
    if (e.key === "Enter" && spec && clicks.length && pointer) {
      e.preventDefault();
      e.stopPropagation();
      placeClick(pointer.inf?.snap ? { id: pointer.inf.snap.id ?? null, x: pointer.plane[0], y: pointer.plane[1], snap: pointer.inf.snap } : { id: pointer.snap, x: pointer.plane[0], y: pointer.plane[1] });
      return;
    }
    const keys = typedKeys();
    if (!keys.length) return;
    // Fit's key with nothing typed yet fits the view (SketchSession's name runs take it from here).
    if (clicks.length && registry.match(e, detectPlatform(), false)?.id === "view.fit") return;
    // Letters too once the shape is under way: a variable name, not a tool shortcut (F3).
    const digit = startsTyping(e, clicks.length > 0 || tool === "offset");
    const tab = e.key === "Tab" && !e.shiftKey;
    if (!digit && !tab) return;
    e.preventDefault();
    e.stopPropagation();
    setHud({ texts: digit ? { [keys[0]]: e.key } : {}, focus: 0, error: null, at: pointer?.client ?? centreOf(ctx.dom) });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  /**
   * The pattern panel opens on the side of the view away from what it copies (p3-2d1: at the top
   * left it covered the geometry), below the view cube when that side is the right.
   */
  const patternPanelAt = (box: { width: number; height: number }, card: { width: number; height: number }) => {
    const left = { x: 12, y: 12 };
    const right = { x: box.width - card.width - 12, y: 200 };
    const ids = pattern?.sources ?? [];
    const P = pointMap(sketch);
    const pts = sketch.entities.filter((e) => ids.includes(e.id)).flatMap(entityPoints).concat(ids).map((id) => P.get(id)).filter((q): q is NonNullable<typeof q> => !!q);
    const r = ctx.dom.getBoundingClientRect();
    const a = act().planePoint({ clientX: r.left, clientY: r.top + r.height / 2 }), b = act().planePoint({ clientX: r.right, clientY: r.top + r.height / 2 });
    if (!pts.length || !a || !b) return left;
    const cx = pts.reduce((t, q) => t + q.x, 0) / pts.length, cy = pts.reduce((t, q) => t + q.y, 0) / pts.length;
    const d = [b[0] - a[0], b[1] - a[1]];
    const t = ((cx - a[0]) * d[0] + (cy - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1] || 1);
    return t < 0.5 ? right : left;
  };

  // ------------------------------------------------------------- what the canvas shows

  const preview = useMemo((): P[][] => {
    if (depth.handles(tool)) return depth.preview;
    if (tool === "offset") {
      const src = offsetSrc;
      const d = offsetDelta();
      if (!src || "error" in src || d == null) return [];
      const typed = hud ? typedValues.values.length : undefined;
      const delta = typed != null ? (d < 0 ? -typed : typed) : d;
      const out: P[][] = [];
      for (const s of offsetOpts.both ? [delta, -delta] : [delta]) {
        const r = offsetPreview(sketch, src, s);
        if (Array.isArray(r)) out.push(...r);
      }
      return out;
    }
    if (tool === "extend") return extendPlan && !("error" in extendPlan) ? [extendPlan.piece] : [];
    if (tool === "split") {
      if (!splitPlan || "error" in splitPlan) return [];
      const r = ctx.worldPerPixel() * 6;
      const c = splitPlan.at;
      return [Array.from({ length: 25 }, (_, k) => [c[0] + r * Math.cos((k / 24) * Math.PI * 2), c[1] + r * Math.sin((k / 24) * Math.PI * 2)] as P)];
    }
    if (pattern) {
      const out = [...patternShown];
      if (dirDrag) out.push([dirDrag.from, dirDrag.to]);
      return out;
    }
    if (spec && isClickTool(tool) && aimAt && clicks.length) {
      let p: Pt = aimAt;
      if (hud) {
        const r = spec.next(clicks, aimAt, typedValues.values, opts);
        if (!("error" in r)) p = r.at;
      }
      return clickPreview(tool as ClickTool, sketch, clicks, p, { ...locked, ...(hud ? typedValues.values : {}) }, opts);
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, offsetSrc, pointer, sketch, offsetOpts.both, extendPlan, splitPlan, pattern, patternShown, dirDrag, spec, pointerAt, clicks, hud, typedValues, locked, opts, depth.preview]);

  // Hidden construction while "show construction" is off; dimensions hidden by a class on the overlay.
  const hiddenConstruction = useMemo(() => (prefs.showConstruction ? null : new Set(construction)), [prefs.showConstruction, construction]);
  useEffect(() => {
    overlay?.root.classList.toggle("sk-hide-dims", !prefs.showDims);
  }, [overlay, prefs.showDims]);

  // ------------------------------------------------------------- the status hint

  const hint = ((): string | null => {
    if (settingsOpen && !isAdvanced(tool)) return null;
    if (!isAdvanced(tool)) return constructionMode && tool !== "select" ? `${toolDef(tool).hint} · Construction mode is on (Q)` : null;
    if (hud) return fields.length > 1 ? "Type the values · Tab next value · Enter applies · Esc stops typing" : "Type the value · Enter applies · Esc stops typing";
    if (depth.handles(tool)) return depth.hint;
    const withShift = (h: string) => `${h} · Shift turns off snapping`;
    switch (tool) {
      case "offset": {
        if (offsetSrc && "error" in offsetSrc) return offsetSrc.error;
        if (!offsetSrc) return offsetOpts.chain ? "Offset: click a curve for its whole chain · Alt+click for that curve alone" : "Offset: click a curve · Alt+click for its whole chain (or select a chain first)";
        return "Move to set the distance, then click, or type it · the pointer's side sets the side · Esc picks again";
      }
      case "extend":
        return extendPlan && "error" in extendPlan ? `${extendPlan.error}` : extendPlan ? "Click to extend this end to the curve it meets" : toolDef("extend").hint;
      case "split":
        return splitPlan && "error" in splitPlan ? splitPlan.error : splitPlan ? (splitPlan.crossing ? "Click to split where the curves cross" : "Click to split here") : toolDef("split").hint;
      case "pattern-linear":
      case "pattern-circular": {
        if (!pattern) return toolDef(tool).hint;
        if (pattern.field === "entities") return "Click the entities to copy (click again to leave one out)";
        if (pattern.field === "center") return "Click the point to turn about, or the origin";
        if (pattern.field === "line" || pattern.field === "line2") return "Click the line to copy along";
        return pattern.kind === "linear" ? "Set the count and spacing, or drag on the canvas for the direction · Enter applies" : "Set the count and angle · Enter applies";
      }
      default:
        if (tool === "arc-tangent" && chainArc.current && clicks.length === 1) return withShift(`${spec!.hint(1, opts)} · L: back to lines without an arc`);
        return spec ? withShift(spec.hint(clicks.length, opts)) : null;
    }
  })();

  const busy = clicks.length > 0 || !!hud || !!pattern || !!dirDrag || !!offsetPick || depth.busy;

  /** Esc: one level. True when it handled the key. */
  const backOut = (): boolean => {
    if (depth.backOut()) return true;
    if (hud) {
      setHud(null);
      return true;
    }
    if (dirDrag) {
      setDirDrag(null);
      return true;
    }
    if (pattern?.field && pattern.sources.length) {
      setPattern({ ...pattern, field: null });
      return true;
    }
    if (pattern) {
      closePattern();
      return true;
    }
    if (clicks.length) {
      setClicks([]);
      setLocked({});
      setLockedExprs({});
      return true;
    }
    if (offsetPick) {
      setOffsetPick(null);
      act().setSelected(new Set());
      return true;
    }
    if (settingsOpen) {
      setSettingsOpen(false);
      return true;
    }
    return false;
  };

  // ------------------------------------------------------------- construction

  /**
   * Q: the selection toggles; with none, construction mode does. The curve under
   * the pointer toggles only from Select and with the mode off: while drawing,
   * the pointer rests on curves by chance, and Q there used to turn an existing
   * circle into construction and leave the mode on (2d-d-08).
   */
  const construct = (ids?: string[]) => {
    if (ids?.length || selected.size) return act().toggleConstruction(ids);
    const h = tool === "select" && !getConstructionMode() && hover && sketch.entities.some((e) => e.id === hover) && !hiddenIds(sketch).has(hover) ? hover : null;
    if (h) return act().toggleConstruction([h]);
    toggleMode();
  };

  /** Construction mode on or off, said once in a neutral toast (the toolbar button and the status line keep showing it). */
  const toggleMode = () => {
    const on = !getConstructionMode();
    setConstructionMode(on);
    toast({ title: on ? "Construction mode on: new geometry is construction" : "Construction mode off", description: on ? "Press Q again to draw regular geometry." : undefined });
  };

  // ------------------------------------------------------------- commands, menus, toolbar

  const toolCmds: Command[] = toolCommands({
    sketch,
    construction,
    setTool: (t) => act().setTool(t),
    commit: (s, c, label) => act().commit(s, c, label),
    trySolve: (s) => act().trySolve(s),
    hint: (t, d) => act().hint(t, d),
    opts,
    setOpts,
    construct,
    toggleConstructionMode: () => toggleMode(),
    constructionMode,
    openPatternEdit,
    dissolve,
    deleteCopies,
    settingsOpen,
    openSettings: () => openSettings(),
    selectionPattern: () => {
      for (const id of selected) {
        const p = patternOf(sketch, id);
        if (p) return p.id;
      }
      return null;
    },
    withOrigin,
  });
  const commands: Command[] = [...toolCmds, ...depth.commands];

  const menuItems = (target: { kind: string; id?: string }, ids: string[]): MenuItem[] => {
    if (target.kind !== "entity" && target.kind !== "point") return [];
    const def = patternOf(sketch, target.id ?? "") ?? ids.map((id) => patternOf(sketch, id)).find(Boolean) ?? null;
    if (!def) return [];
    const items = [
      { kind: "label" as const, label: describePattern(def, (v) => formatSketchLength(v)) },
      commandItem("sketch.pattern.edit", { args: { id: def.id }, label: "Edit pattern…" }),
      commandItem("sketch.pattern.dissolve", { args: { id: def.id }, label: "Dissolve pattern" }),
      commandItem("sketch.pattern.deleteCopies", { args: { id: def.id }, label: "Delete pattern copies" }),
    ];
    return items.filter((x): x is NonNullable<typeof x> => !!x);
  };

  const decorateToolbar = (groups: ToolbarGroup[], onTool: (t: Tool) => void): ToolbarGroup[] => {
    const item = (t: Tool, priority: 1 | 2 | 3 = 2): ToolbarItem => {
      const d = toolDef(t);
      return { id: `sk-${t}`, label: d.label, icon: d.icon, shortcut: effectiveShortcut(`sketch.tool.${t}`, d.shortcut), description: d.description, priority, pressed: tool === t, onClick: () => onTool(t) };
    };
    const member = (t: Tool): MenuItem => {
      const d = toolDef(t);
      return { id: `sk-${t}`, label: d.label, icon: d.icon, shortcut: effectiveShortcut(`sketch.tool.${t}`, d.shortcut), onSelect: () => onTool(t) };
    };
    /**
     * A split of `family` that takes `base`'s place. Its main half is always `family[0]` under the family's
     * label: one that took the last-used member's name ("Rectangle" turned into "Centre rectangle") sent the
     * workbook run hunting for tools; the other members are in its menu, each with its shortcut.
     */
    const splitOf = (base: ToolbarItem | undefined, family: Tool[], label: string, priority: 1 | 2 | 3, keepLabel = false): ToolbarItem => {
      const first = toolDef(family[0]);
      return {
        ...(base ?? item(family[0], priority)),
        id: base?.id ?? `sk-${family[0]}`,
        label,
        icon: first.icon,
        kind: "split",
        remember: false,
        keepLabel: base?.keepLabel ?? keepLabel,
        menuLabel: `More ${label.toLowerCase()} tools`,
        pressed: family.includes(tool),
        priority: base?.priority ?? priority,
        items: family.map(member),
        onClick: () => onTool(family[0]),
      };
    };
    return groups.map((g) => {
      if (g.id === "create") {
        const out: ToolbarItem[] = [];
        for (const it of g.items) {
          if (it.id === "sk-line") out.push(splitOf(it, ["line", "line-mid", "line-tangent"], "Line", 1, true));
          else if (it.id === "sk-project") out.push(splitOf(it, ["project", "pierce"], "Project", 3));
          else if (it.id === "sk-rect") out.push(splitOf(it, ["rect", "rect-center", "rect-3pt", "rect-rounded", "rect-edge"], "Rectangle", 1, true));
          else if (it.id === "sk-circle") out.push(splitOf(it, ["circle", "circle-2pt", "circle-3pt", "circle-tangent", "ellipse"], "Circle", 1, true));
          else if (it.id === "sk-arc") {
            out.push(splitOf(it, ["arc", "arc-3pt", "arc-tangent", "arc-circle", "arc-ellipse"], "Arc", 1, true));
            out.push(splitOf(undefined, ["slot", "slot-overall", "slot-center", "slot-arc", "slot-arc3"], "Slot", 2));
            out.push(splitOf(undefined, ["spline", "conic", "polygon", "polygon-edge", "insert-curve"], "Shapes", 3));
          } else out.push(it);
        }
        return { ...g, items: out };
      }
      if (g.id === "modify") {
        const out: ToolbarItem[] = [];
        for (const it of g.items) {
          if (it.id === "sk-trim") {
            out.push(
              splitOf(it, ["trim", "extend", "split", "intersect", "divide"], "Trim", 1, true),
              splitOf(undefined, ["offset", "break-offset", "transform", "spline-point", "spline-reverse"], "Offset", 2),
            );
          } else if (it.id === "sk-fillet") {
            out.push(splitOf(it, ["fillet", "chamfer"], "Fillet", 2));
          } else if (it.id === "sk-mirror") {
            out.push({
              ...it,
              kind: "split",
              priority: 2,
              menuLabel: "More mirror and pattern tools",
              pressed: !!it.pressed || tool === "pattern-linear" || tool === "pattern-circular",
              items: [{ id: "sk-mirror", label: it.label, icon: it.icon, onSelect: () => it.onClick?.() }, member("pattern-linear"), member("pattern-circular")],
            });
          } else if (it.id === "sk-construction") {
            // With nothing selected it switches construction mode for new geometry (Q).
            out.push(selected.size ? it : { ...it, disabled: false, disabledReason: undefined, pressed: constructionMode, description: constructionMode ? "Construction mode is on: new geometry is construction. Press to turn it off." : "Turn on construction mode, or select geometry to turn it into construction", onClick: () => construct() });
          } else out.push(it);
        }
        return { ...g, items: out };
      }
      if (g.id === "inspect") {
        return {
          ...g,
          items: [
            ...g.items,
            item("auto-constrain", 2),
            item("loose-ends", 3),
            { id: "sk-settings", label: "Sketch settings", icon: SlidersHorizontal, description: "Grid, snapping, automatic constraints, display and precision", priority: 3, pressed: settingsOpen, onClick: () => (settingsOpen ? closeSettings(true) : openSettings()) },
          ],
        };
      }
      return g;
    });
  };

  // ------------------------------------------------------------- settings panel

  const openSettings = () => {
    settingsBefore.current = { ...sketchPrefs() };
    setSettingsOpen(true);
  };
  const closeSettings = (keep: boolean) => {
    if (!keep && settingsBefore.current) setSketchPrefs(settingsBefore.current);
    settingsBefore.current = null;
    setSettingsOpen(false);
    act().focusCanvas();
  };

  // ------------------------------------------------------------- the UI

  const refOf = (id: string) => {
    const e = sketch.entities.find((x) => x.id === id);
    return { ref: id, label: e ? entityLabel(e) : `Point ${id.match(/\d+$/)?.[0] ?? ""}`.trim() };
  };

  const ui = overlay
    ? createPortal(
        <>
          {(tool === "polygon" || tool === "offset" || tool === "spline") && (
            <div
              className="sk-tool-options"
              role="group"
              aria-label={`${toolDef(tool).label} options`}
              // An option set, the keyboard goes back to the sketch: the typed centre after Sides used to stay in the field (2db-10).
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === "Escape") && (e.target as HTMLElement).matches("input")) {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                  act().focusCanvas();
                }
              }}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("button, [role=radio], [role=switch]")) act().focusCanvas();
              }}
            >
              {tool === "spline" ? (
                <Segmented
                  value={opts.splineMode}
                  onValueChange={(v) => setOpts({ ...opts, splineMode: v === "control" ? "control" : "through" })}
                  options={[
                    { value: "through", label: "Through points" },
                    { value: "control", label: "Control points" },
                  ]}
                  size={24}
                  aria-label={phrase("Spline: through the points you click, or shaped by them as its control polygon")}
                />
              ) : tool === "polygon" ? (
                <>
                  <label className="sk-opt-sides">
                    <span>{phrase("Sides")}</span>
                    <NumberInput
                      value={opts.sides}
                      integer
                      min={3}
                      max={64}
                      step={1}
                      size={24}
                      aria-label={phrase("Number of sides")}
                      onChange={(_t, v) => {
                        if (v != null && v >= 3 && v <= 64) setOpts({ ...opts, sides: Math.round(v) });
                      }}
                    />
                  </label>
                  <Segmented
                    value={opts.circumscribed ? "c" : "i"}
                    onValueChange={(v) => setOpts({ ...opts, circumscribed: v === "c" })}
                    options={[
                      { value: "i", label: "Inscribed" },
                      { value: "c", label: "Circumscribed" },
                    ]}
                    size={24}
                    aria-label={phrase("Polygon size: corners on the circle (inscribed) or sides touching it (circumscribed)")}
                  />
                </>
              ) : (
                <>
                  <Toggle size="sm" label="Whole chain" checked={offsetOpts.chain} onCheckedChange={(chain) => setOffsetOpts({ ...offsetOpts, chain })} title={phrase("Offset every line and arc joined to the one picked")} />
                  <Toggle size="sm" label="Both sides" checked={offsetOpts.both} onCheckedChange={(both) => setOffsetOpts({ ...offsetOpts, both })} title={phrase("A copy on each side, both at the one distance")} />
                </>
              )}
            </div>
          )}
          {pattern && (
            <div className="sk-panel-area">
              <FloatingPanel
                title={pattern.editing ? `Edit ${pattern.kind} pattern` : pattern.kind === "linear" ? "Linear pattern" : "Circular pattern"}
                icon={toolDef(pattern.kind === "linear" ? "pattern-linear" : "pattern-circular").icon}
                persistKey="sketch-pattern"
                className="sk-pattern-panel"
                width={320}
                initialPosition={patternPanelAt}
                onDone={applyPattern}
                onCancel={closePattern}
                doneDisabledReason={parsedPattern.problem ?? undefined}
                onHelp={() => act().help()}
              >
                <PatternForm
                  draft={pattern}
                  refOf={refOf}
                  errors={parsedPattern.errors}
                  problem={parsedPattern.problem}
                  onChange={setPattern}
                  onChipHover={(r) => act().setHover(r)}
                  onApply={applyPattern}
                />
              </FloatingPanel>
            </div>
          )}
          {settingsOpen && (
            <div className="sk-panel-area sk-settings-area">
              <FloatingPanel
                title={phrase("Sketch settings")}
                icon={SlidersHorizontal}
                persistKey="sketch-settings"
                className="sk-settings-panel"
                width={312}
                onDone={() => closeSettings(true)}
                onCancel={() => closeSettings(false)}
                onHelp={() => act().help()}
              >
                <SettingsForm drawnGrid={env.gridSpacing ?? null} onReset={() => resetSketchPrefs()} />
              </FloatingPanel>
            </div>
          )}
        </>,
        overlay.ui,
      )
    : null;

  const hudFields = hud ? fields.filter((f) => typedKeys().includes(f.key)) : fields;
  const hudNode =
    isAdvanced(tool) && hudFields.length > 0 && (hud || (pointer && !pattern)) ? (
      <Hud
        at={hud?.at ?? pointer?.client ?? centreOf(ctx.dom)}
        boundary={ctx.dom}
        fields={hudFields}
        texts={hud ? (hud.texts as Record<string, string>) : null}
        focus={hud?.focus ?? 0}
        error={hud?.error}
        snap={snapLabel(pointer?.inf?.snap)}
        onText={(key, text) => setHud((h) => h && { ...h, texts: { ...h.texts, [key]: text }, error: null })}
        onFocusField={(i) => setHud((h) => h && { ...h, focus: i })}
        onCommit={commitTyped}
        onCancel={() => {
          setHud(null);
          act().focusCanvas();
        }}
      />
    ) : null;

  return {
    owns,
    onDown,
    preview,
    hint,
    busy,
    backOut,
    /** The last click of an advanced drawing tool: inference guides run from it. */
    last: clicks.at(-1),
    continueWithArc,
    takesDigits: depth.takesDigits,
    /** A drawing tool waits for its first point and takes it typed (SketchSession's name runs). */
    typesFirstPoint: isAdvanced(tool) && tool !== "offset" && !hud && !clicks.length && typedKeys().length > 0,
    /** Opens the value box with `text` already typed: a first point that began with a function name. */
    startTyping: (text: string) => {
      const keys = typedKeys();
      if (keys.length) setHud({ texts: { [keys[0]]: text }, focus: 0, error: null, at: pointer?.client ?? centreOf(ctx.dom) });
    },
    hiddenConstruction,
    ui: (
      <>
        {ui}
        {depth.ui}
        {hudNode}
      </>
    ) as ReactNode,
    commands,
    commandDeps: [tool, selected, constructionMode, settingsOpen, sketch, opts, construction, prefs, ...depth.commandDeps] as unknown[],
    /** Finish: auto-constrain first when the setting is on (feat/sketch-depth). */
    beforeFinish: depth.beforeFinish,
    menuItems,
    decorateToolbar,
    constructionMode,
    prefs,
  };
}

const centreOf = (dom: HTMLElement) => {
  const r = dom.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
