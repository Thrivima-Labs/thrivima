/**
 * The advanced tools and the sketch settings as C4 commands (UX-D). Each
 * tool's command arms it; with arguments it draws at once, so an agent needs
 * no pointer (as the basic tools' commands do). These are registered after
 * the session's own, so for "sketch.tool.<id>" and "sketch.construction"
 * they are the ones that run.
 */
import { phrase, t as tr } from "../../../i18n";
import { CircleSlash2, Eraser, PencilLine, RotateCcw, SlidersHorizontal, Ungroup } from "lucide-react";
import type { Command, ParamSchema } from "../../../ui/commands";
import { spot } from "../draw";
import { SketchConstruction } from "../icons/tools";
import { pointMap, type SolveResult, type Sketch } from "../sketchModel";
import type { Tool } from "../tools";
import { add, dirOf, mul, perp, sub, unit, type P } from "./build";
import type { ToolOptions } from "./clickTools";
import { ADVANCED_TOOLS, type AdvancedTool } from "./defs";
import { extend, planSplit, split } from "./extendSplit";
import { patternsOf, type Direction, type PatternSpec } from "./meta";
import { offset, offsetAt, offsetSource, orderChain } from "./offset";
import { createPattern } from "./pattern";
import { DEFAULT_PREFS, NUM_RANGE, resetSketchPrefs, setSketchPrefs, sketchPrefs, type NumPrefKey, type PrefKey } from "./prefs";
import { BOOL_PREFS } from "./SettingsForm";
import { ellipse, ellipticalArc, spline } from "./freeform";
import { arc3, arcSlot, centerRect, overallSlot, polygon, rect3, slot, tangentArc, type Shape } from "./shapes";
import { arc3Slot, centerSlot, circle2, circle3, edgeCenterRect, midLine, polygonByEdge, roundedRect } from "./shapes2";
import { conic } from "./conic";

export interface ToolCommandApi {
  sketch: Sketch;
  construction: ReadonlySet<string>;
  setTool(t: Tool): void;
  commit(s: Sketch, cons: Iterable<string>, label: string): void;
  trySolve(s: Sketch): SolveResult | null;
  hint(title: string, description?: string): void;
  opts: ToolOptions;
  setOpts(o: ToolOptions): void;
  construct(ids?: string[]): void;
  toggleConstructionMode(): void;
  constructionMode: boolean;
  openPatternEdit(id: string): void;
  dissolve(id: string): void;
  deleteCopies(id: string): void;
  settingsOpen: boolean;
  openSettings(): void;
  /** The pattern the selection belongs to, for Edit pattern without arguments. */
  selectionPattern(): string | null;
  withOrigin(s: Sketch, spec: PatternSpec): { sketch: Sketch; spec: PatternSpec };
}

const point = (description: string): ParamSchema => ({ type: "array", description, items: { type: "number" }, minItems: 2, maxItems: 2 });
const len = (description: string): ParamSchema => ({ type: "number", description, minimum: 0, unit: "mm" });
const ids = (description: string): ParamSchema => ({ type: "array", description, items: { type: "string", format: "id" } });
const vec = (v: unknown): P | null => (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? [v[0], v[1]] : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((s) => typeof s === "string") ? (v as string[]) : null);

const DIRECTION: ParamSchema = { type: "string", description: '"horizontal" (the default), "vertical", a line\'s id, or a number: an angle in degrees from +x' };

function direction(v: unknown): Direction | null {
  if (v === "horizontal" || v === "h") return { kind: "h" };
  if (v === "vertical" || v === "v") return { kind: "v" };
  if (typeof v === "number" && Number.isFinite(v)) return { kind: "free", angle: v };
  if (typeof v === "string") return { kind: "line", line: v };
  return null;
}

/** What each tool's arguments look like, and the shape they draw (null: they don't say enough). */
const DRAW: Partial<Record<AdvancedTool, { params: Command["params"]; draw(api: ToolCommandApi, a: Record<string, unknown>): Shape | null }>> = {
  "rect-center": {
    params: { type: "object", properties: { center: point("Centre [x, y] in mm"), width: len("Width, locked as a dimension"), height: len("Height, locked as a dimension") }, required: ["center", "width", "height"] },
    draw: (api, a) => {
      const c = vec(a.center), w = num(a.width), h = num(a.height);
      return c && w && h ? centerRect(api.sketch, spot(...c), [c[0] + w / 2, c[1] + h / 2], { width: w, height: h }) : null;
    },
  },
  "rect-3pt": {
    params: { type: "object", properties: { corner: point("First corner [x, y]"), to: point("Second corner of the first edge [x, y]"), width: { type: "number", unit: "mm", description: "Width, to the left of the first edge (negative: to the right)" } }, required: ["corner", "to", "width"] },
    draw: (api, a) => {
      const c = vec(a.corner), t = vec(a.to), w = num(a.width);
      if (!c || !t || !w) return null;
      const n = perp(unit(sub(t, c)));
      return rect3(api.sketch, spot(...c), spot(...t), add(c, mul(n, w)), { width: Math.abs(w) });
    },
  },
  "arc-3pt": {
    params: { type: "object", properties: { start: point("Start [x, y]"), end: point("End [x, y]"), through: point("A point the arc passes through [x, y]") }, required: ["start", "end", "through"] },
    draw: (api, a) => {
      const s = vec(a.start), e = vec(a.end), m = vec(a.through);
      return s && e && m ? arc3(api.sketch, spot(...s), spot(...e), m) : null;
    },
  },
  "arc-tangent": {
    params: { type: "object", properties: { from: { type: "string", format: "id", description: "The point at the end of a line or arc the arc leaves from" }, end: point("End [x, y]") }, required: ["from", "end"] },
    draw: (api, a) => {
      const e = vec(a.end);
      return typeof a.from === "string" && e ? tangentArc(api.sketch, a.from, e) : null;
    },
  },
  slot: slotDraw((api, f, t, w) => slot(api.sketch, spot(...f), spot(...t), w, { length: Math.hypot(t[0] - f[0], t[1] - f[1]), lockWidth: true })),
  "slot-overall": slotDraw((api, f, t, w) => overallSlot(api.sketch, spot(...f), spot(...t), w, { length: Math.hypot(t[0] - f[0], t[1] - f[1]), lockWidth: true })),
  "slot-arc": {
    params: { type: "object", properties: { center: point("Centre of the arc [x, y]"), start: point("Start of the slot's centre line [x, y]"), end: point("Direction of its end [x, y]; the shorter way round"), width: len("Width, locked as a dimension") }, required: ["center", "start", "end", "width"] },
    draw: (api, a) => {
      const c = vec(a.center), s = vec(a.start), e = vec(a.end), w = num(a.width);
      return c && s && e && w ? arcSlot(api.sketch, spot(...c), spot(...s), e, w, { lockWidth: true }) : null;
    },
  },
  polygon: {
    params: {
      type: "object",
      properties: {
        center: point("Centre [x, y]"),
        sides: { type: "integer", minimum: 3, maximum: 64, description: "Number of sides" },
        radius: len("Radius of the construction circle, locked as a dimension"),
        angle: { type: "number", unit: "deg", description: "Direction of the first corner (or side middle), degrees from +x" },
        circumscribed: { type: "boolean", description: "The circle sits inside, touching the sides" },
      },
      required: ["center", "sides", "radius"],
    },
    draw: (api, a) => {
      const c = vec(a.center), n = num(a.sides), r = num(a.radius);
      if (!c || !n || !r) return null;
      return polygon(api.sketch, spot(...c), add(c, mul(dirOf(num(a.angle) ?? 0), r)), n, { circumscribed: a.circumscribed === true, radius: r });
    },
  },
};

const ELLIPSE_PARAMS = {
  center: point("Centre [x, y] in mm"),
  major: len("Major radius, locked as a dimension"),
  minor: len("Minor radius, locked as a dimension"),
  angle: { type: "number", unit: "deg", description: "Direction of the major axis, degrees from +x (default 0)" },
} as const;

DRAW.ellipse = {
  params: { type: "object", properties: { ...ELLIPSE_PARAMS }, required: ["center", "major", "minor"] },
  draw: (_api, a) => {
    const c = vec(a.center), R = num(a.major), r = num(a.minor);
    if (!c || !R || !r) return null;
    const u = dirOf(num(a.angle) ?? 0);
    return ellipse(_api.sketch, spot(...c), add(c, mul(u, R)), add(c, mul(perp(u), r)), { major: R, minor: r });
  },
};

DRAW["arc-ellipse"] = {
  params: {
    type: "object",
    properties: {
      ...ELLIPSE_PARAMS,
      start: { type: "number", unit: "deg", description: "Where the arc starts: the ellipse's own angle from its major axis, degrees" },
      sweep: { type: "number", unit: "deg", description: "How far it runs counter-clockwise, degrees (0 to 360)" },
    },
    required: ["center", "major", "minor", "start", "sweep"],
  },
  draw: (api, a) => {
    const c = vec(a.center), R = num(a.major), r = num(a.minor), t0 = num(a.start), sw = num(a.sweep);
    if (!c || !R || !r || t0 == null || !sw) return null;
    const u = dirOf(num(a.angle) ?? 0), v = perp(u);
    const t = (t0 * Math.PI) / 180;
    const at0 = add(c, add(mul(u, R * Math.cos(t)), mul(v, r * Math.sin(t))));
    return ellipticalArc(api.sketch, spot(...c), add(c, mul(u, R)), at0, at0, { major: R, minor: r, sweep: sw });
  },
};

DRAW.spline = {
  params: {
    type: "object",
    properties: {
      points: { type: "array", description: "The points [[x, y], …] in mm, two or more", items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, minItems: 2 },
      control: { type: "boolean", description: "The points are the control polygon rather than points the curve passes through" },
      closed: { type: "boolean", description: "The curve comes back to its first point" },
    },
    required: ["points"],
  },
  draw: (api, a) => {
    const pts = Array.isArray(a.points) ? a.points.map(vec) : [];
    if (pts.length < 2 || pts.some((p) => !p)) return null;
    return spline(api.sketch, pts as P[], { mode: a.control === true ? "control" : "through", closed: a.closed === true });
  },
};

// feat/sketch-depth: the new drawing tools with arguments, so an agent needs no pointer.
DRAW["circle-2pt"] = {
  params: { type: "object", properties: { from: point("One end of the diameter [x, y]"), to: point("The other end [x, y]") }, required: ["from", "to"] },
  draw: (api, a) => {
    const f = vec(a.from), t = vec(a.to);
    return f && t ? circle2(api.sketch, spot(...f), t) : null;
  },
};
DRAW["circle-3pt"] = {
  params: { type: "object", properties: { points: { type: "array", description: "Three points on the circle [[x, y], …]", items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, minItems: 3, maxItems: 3 } }, required: ["points"] },
  draw: (api, a) => {
    const pts = Array.isArray(a.points) ? a.points.map(vec) : [];
    return pts.length === 3 && pts.every(Boolean) ? circle3(api.sketch, spot(...pts[0]!), spot(...pts[1]!), pts[2]!) : null;
  },
};
DRAW["rect-rounded"] = {
  params: { type: "object", properties: { center: point("Centre [x, y]"), width: len("Width, a dimension"), height: len("Height, a dimension"), radius: len("Corner radius, a dimension") }, required: ["center", "width", "height", "radius"] },
  draw: (api, a) => {
    const c = vec(a.center), w = num(a.width), h = num(a.height), r = num(a.radius);
    return c && w && h && r ? roundedRect(api.sketch, spot(...c), [c[0] + w / 2, c[1] + h / 2], r, { center: true, width: w, height: h }) : null;
  },
};
DRAW["rect-edge"] = {
  params: { type: "object", properties: { mid: point("Middle of the first edge [x, y]"), end: point("End of that edge [x, y]"), width: { type: "number", unit: "mm", description: "Width, to the left of the edge (negative: to the right)" } }, required: ["mid", "end", "width"] },
  draw: (api, a) => {
    const m = vec(a.mid), e = vec(a.end), w = num(a.width);
    if (!m || !e || !w) return null;
    const n = perp(unit(sub(e, m)));
    return edgeCenterRect(api.sketch, spot(...m), spot(...e), add(m, mul(n, w)), { width: Math.abs(w) });
  },
};
DRAW["line-mid"] = {
  params: { type: "object", properties: { mid: point("Middle of the line [x, y]; it stays the line's midpoint"), end: point("One end [x, y]; the other mirrors it") }, required: ["mid", "end"] },
  draw: (api, a) => {
    const m = vec(a.mid), e = vec(a.end);
    return m && e ? midLine(api.sketch, spot(...m), e, { infer: false }) : null;
  },
};
DRAW["slot-center"] = slotDraw((api, f, t, w) => centerSlot(api.sketch, spot(...f), spot(...t), w, { lockWidth: true }));
DRAW["slot-arc3"] = {
  params: { type: "object", properties: { start: point("Start [x, y]"), through: point("A point the slot passes through [x, y]"), end: point("End [x, y]"), width: len("Width, a dimension") }, required: ["start", "through", "end", "width"] },
  draw: (api, a) => {
    const s0 = vec(a.start), m = vec(a.through), e = vec(a.end), w = num(a.width);
    return s0 && m && e && w ? arc3Slot(api.sketch, spot(...s0), e, m, w, { lockWidth: true }) : null;
  },
};
DRAW["polygon-edge"] = {
  params: { type: "object", properties: { from: point("Start of the edge [x, y]"), to: point("End of the edge [x, y]"), sides: { type: "integer", minimum: 3, maximum: 64, description: "Number of sides" }, right: { type: "boolean", description: "Build it on the right of from→to (default left)" } }, required: ["from", "to", "sides"] },
  draw: (api, a) => {
    const f = vec(a.from), t = vec(a.to), n = num(a.sides);
    if (!f || !t || !n) return null;
    const mid = mul(add(f, t), 0.5), nrm = perp(unit(sub(t, f)));
    return polygonByEdge(api.sketch, spot(...f), spot(...t), n, { side: add(mid, mul(nrm, a.right === true ? -1 : 1)) });
  },
};
DRAW.conic = {
  params: { type: "object", properties: { start: point("Start [x, y]"), end: point("End [x, y]"), apex: point("Where the end tangents meet [x, y]"), rho: { type: "number", minimum: 0.01, maximum: 0.99, description: "Fullness: under 0.5 an ellipse, 0.5 a parabola, over 0.5 a hyperbola" } }, required: ["start", "end", "apex", "rho"] },
  draw: (api, a) => {
    const s0 = vec(a.start), e = vec(a.end), x = vec(a.apex), r = num(a.rho);
    if (!s0 || !e || !x || r == null) return null;
    const g = conic(api.sketch, spot(...s0), spot(...e), x, r);
    return "error" in g ? g : { sketch: g.sketch, construction: g.construction, made: g.made };
  },
};

function slotDraw(make: (api: ToolCommandApi, from: P, to: P, w: number) => Shape) {
  return {
    params: { type: "object", properties: { from: point("First centre (or end) [x, y]"), to: point("Second centre (or end) [x, y]"), width: len("Width, locked as a dimension") }, required: ["from", "to", "width"] } as Command["params"],
    draw: (api: ToolCommandApi, a: Record<string, unknown>) => {
      const f = vec(a.from), t = vec(a.to), w = num(a.width);
      return f && t && w ? make(api, f, t, w) : null;
    },
  };
}

export function toolCommands(api: ToolCommandApi): Command[] {
  const commitShape = (r: Shape, label: string) => {
    if ("error" in r) return api.hint(label, r.error);
    api.commit(r.sketch, [...api.construction, ...r.construction], label);
  };

  const tools = ADVANCED_TOOLS.map((t): Command => {
    const d = DRAW[t.id];
    const extra = EXTRA[t.id];
    return {
      id: `sketch.tool.${t.id}`,
      label: t.label,
      group: "sketch",
      icon: t.icon,
      shortcut: t.shortcut,
      keys: t.shortcut.length === 1 ? [`Shift+${t.shortcut}`] : undefined,
      description: d || extra ? `${t.description}. With arguments, ${extra ? extra.does : "draws it at once"}.` : t.description,
      params: d?.params ?? extra?.params,
      run: (args) => {
        const a = obj(args);
        if (a && d) {
          const r = d.draw(api, a);
          if (r) return commitShape(r, t.label);
        }
        if (a && extra && extra.run(api, a)) return;
        api.setTool(t.id);
      },
    };
  });

  // By id; else the selection's pattern; else the sketch's latest one.
  const patternId = (args: unknown): string | null => {
    const id = obj(args)?.id;
    return typeof id === "string" ? id : api.selectionPattern() ?? patternsOf(api.sketch).at(-1)?.id ?? null;
  };
  // Menus pass the pattern's id; without one the selection's pattern is used (and run() says when there is none).
  const noPattern = () => (patternsOf(api.sketch).length ? null : "This sketch has no patterns");
  const one = { type: "object", properties: { id: { type: "string", format: "id", description: "The pattern's id (pat1…); the selection's pattern when absent" } } } as const;

  const patterns: Command[] = [
    { id: "sketch.pattern.edit", label: "Edit pattern", group: "sketch", icon: PencilLine, description: "Change a sketch pattern's count, spacing or direction; its copies are made again.", params: one, enabled: () => noPattern() == null, disabledReason: noPattern, run: (a) => withPattern(patternId(a), api.openPatternEdit) },
    { id: "sketch.pattern.dissolve", label: "Dissolve pattern", group: "sketch", icon: Ungroup, description: "Keep a pattern's copies as independent geometry, no longer tied to the originals.", params: one, enabled: () => noPattern() == null, disabledReason: noPattern, run: (a) => withPattern(patternId(a), api.dissolve) },
    { id: "sketch.pattern.deleteCopies", label: "Delete pattern copies", group: "sketch", icon: Eraser, danger: true, description: "Delete a pattern's copies; the originals stay.", params: one, enabled: () => noPattern() == null, disabledReason: noPattern, run: (a) => withPattern(patternId(a), api.deleteCopies) },
  ];
  function withPattern(id: string | null, f: (id: string) => void) {
    if (!id || !patternsOf(api.sketch).some((p) => p.id === id)) return api.hint("Select a pattern's copy or original first.");
    f(id);
  }

  const construction: Command[] = [
    {
      id: "sketch.construction",
      label: "Construction geometry",
      group: "sketch",
      icon: SketchConstruction,
      keywords: ["reference", "helper", "mode"],
      description: "Turn the selected (or pointed-at) lines, circles and arcs into construction geometry, or back. With nothing selected, turns construction mode on or off for new geometry.",
      shortcut: "Q",
      keys: ["Shift+Q"],
      params: { type: "object", properties: { ids: ids("The entities; the selection when absent") } },
      run: (args) => api.construct(strings(obj(args)?.ids) ?? undefined),
    },
    {
      id: "sketch.constructionMode",
      label: api.constructionMode ? "Turn off construction mode" : "Turn on construction mode",
      group: "sketch",
      icon: SketchConstruction,
      keywords: ["construction", "reference"],
      description: "While it is on, everything drawn is construction geometry.",
      params: { type: "object", properties: { on: { type: "boolean", description: "On or off; toggles when absent" } } },
      run: (args) => {
        const on = obj(args)?.on;
        if (typeof on === "boolean" ? on !== api.constructionMode : true) api.toggleConstructionMode();
      },
    },
  ];

  const settings: Command[] = [
    { id: "sketch.settings", label: "Sketch settings", group: "settings", icon: SlidersHorizontal, keywords: ["grid", "snap", "preferences", "precision", "decimals"], description: "Open the sketch settings: grid, snapping, automatic constraints, display and precision.", run: () => api.openSettings() },
    {
      id: "sketch.settings.set",
      label: "Change a sketch setting",
      group: "settings",
      icon: SlidersHorizontal,
      description: `Set one sketch setting by key: ${Object.keys(DEFAULT_PREFS).join(", ")}.`,
      params: {
        type: "object",
        properties: {
          key: { type: "string", enum: Object.keys(DEFAULT_PREFS), description: "The setting" },
          on: { type: "boolean", description: "For a switch: on or off" },
          value: { type: "number", description: "For a number: gridStep (mm, 0 = auto), snapRadius (px), lengthDigits, angleDigits" },
        },
        required: ["key"],
      },
      run: (args) => {
        const a = obj(args);
        const key = a?.key as PrefKey | undefined;
        if (!key || !(key in DEFAULT_PREFS)) return api.hint("There is no such sketch setting.");
        const def = DEFAULT_PREFS[key];
        const v = typeof def === "boolean" ? a!.on ?? a!.value : a!.value;
        if (typeof def === "boolean" && typeof v === "boolean") return setSketchPrefs({ [key]: v });
        if (typeof def === "number" && typeof v === "number" && Number.isFinite(v)) {
          const r = NUM_RANGE[key as NumPrefKey];
          return setSketchPrefs({ [key]: Math.min(r.max, Math.max(r.min, v)) });
        }
        api.hint(`That value doesn't suit ${key}.`);
      },
    },
    { id: "sketch.settings.reset", label: "Restore default sketch settings", group: "settings", icon: RotateCcw, description: "Put every sketch setting back to its default.", run: () => resetSketchPrefs() },
    ...BOOL_PREFS.map((b): Command => {
      const on = sketchPrefs()[b.key];
      return {
        id: `sketch.settings.${b.key}`,
        label: tr(on ? "cmd.turnOff" : "cmd.turnOn", { name: phrase(b.label).toLowerCase() }),
        group: "settings",
        icon: on ? CircleSlash2 : SlidersHorizontal,
        keywords: ["sketch", "setting", b.section === "snaps" ? "snap" : b.section],
        description: tr(on ? "cmd.toggleNowOn" : "cmd.toggleNowOff", { what: phrase(b.description) }),
        params: { type: "object", properties: { on: { type: "boolean", description: "On or off; toggles when absent" } } },
        run: (args) => {
          const v = obj(args)?.on;
          setSketchPrefs({ [b.key]: typeof v === "boolean" ? v : !sketchPrefs()[b.key] });
        },
      };
    }),
  ];

  return [...tools, ...patterns, ...construction, ...settings];
}

/** The non-drawing tools' arguments: they act at once. */
const EXTRA: Partial<Record<AdvancedTool, { params: Command["params"]; does: string; run(api: ToolCommandApi, a: Record<string, unknown>): boolean }>> = {
  offset: {
    does: "offsets those entities at once",
    params: {
      type: "object",
      properties: {
        ids: ids("A circle, or lines and arcs joined end to end"),
        distance: len("The offset, locked as a dimension"),
        towards: point("A point on the side to offset to [x, y]"),
        bothSides: { type: "boolean", description: "A copy on each side" },
      },
      required: ["ids", "distance"],
    },
    run: (api, a) => {
      const list = strings(a.ids), d = num(a.distance);
      if (!list?.length || !d) return false;
      const src = list.length === 1 ? offsetSource(api.sketch, list[0], { follow: false }) : orderChain(api.sketch, list);
      if ("error" in src) return api.hint("Offset", src.error), true;
      const towards = vec(a.towards);
      const side = towards ? (offsetAt(api.sketch, src, towards) < 0 ? -1 : 1) : 1;
      const r = offset(api.sketch, src, { distance: d, side, bothSides: a.bothSides === true, construction: api.construction });
      if (!r.ok) return api.hint("Offset", r.error), true;
      api.commit(r.sketch, [...api.construction, ...r.construction], "Offset");
      return true;
    },
  },
  extend: {
    does: "extends that curve at once",
    params: { type: "object", properties: { id: { type: "string", format: "id", description: "The line or arc" }, near: point("A point near the end to extend [x, y]") }, required: ["id", "near"] },
    run: (api, a) => {
      const near = vec(a.near);
      if (typeof a.id !== "string" || !near) return false;
      const r = extend(api.sketch, a.id, near);
      if (!r.ok) return api.hint("Extend", r.error), true;
      api.commit(r.sketch, api.construction, "Extend");
      return true;
    },
  },
  split: {
    does: "splits that curve at once",
    params: { type: "object", properties: { id: { type: "string", format: "id", description: "The line or arc" }, at: point("Where to split it [x, y]; snaps to a crossing within 1 mm") }, required: ["id", "at"] },
    run: (api, a) => {
      const p = vec(a.at);
      if (typeof a.id !== "string" || !p) return false;
      const plan = planSplit(api.sketch, a.id, p, 1);
      if ("error" in plan) return api.hint("Split", plan.error), true;
      const r = split(api.sketch, plan);
      if (!r.ok) return api.hint("Split", r.error), true;
      api.commit(r.sketch, api.construction.has(a.id) ? [...api.construction, r.second] : api.construction, "Split");
      return true;
    },
  },
  "pattern-linear": {
    does: "makes the pattern at once",
    params: {
      type: "object",
      properties: {
        ids: ids("The entities (and loose points) to copy"),
        direction: DIRECTION,
        count: { type: "integer", minimum: 2, description: "Copies along the direction, the original included" },
        spacing: len("Spacing between neighbours (or the total extent with extent: true)"),
        extent: { type: "boolean", description: "spacing is from the first to the last" },
        reverse: { type: "boolean", description: "Copy against the direction" },
        second: { type: "object", description: "A second direction for a grid: { direction, count, spacing, extent?, reverse? }" },
      },
      required: ["ids", "count", "spacing"],
    },
    run: (api, a) => {
      const list = strings(a.ids), n = num(a.count), sp = num(a.spacing);
      if (!list?.length || !n || !sp) return false;
      const s2 = obj(a.second);
      const d2 = s2 ? direction(s2.direction) : null;
      const spec: PatternSpec = {
        kind: "linear",
        dir: direction(a.direction ?? "horizontal") ?? { kind: "h" },
        count: n,
        spacing: sp,
        extent: a.extent === true,
        reverse: a.reverse === true,
        second: s2 && d2 && num(s2.count) && num(s2.spacing) ? { dir: d2, count: num(s2.count)!, spacing: num(s2.spacing)!, extent: s2.extent === true, reverse: s2.reverse === true } : null,
      };
      const r = createPattern(api.sketch, list, spec, api.construction);
      if (!r.ok) return api.hint("Linear pattern", r.error), true;
      api.commit(r.sketch, [...api.construction, ...r.construction], "Linear pattern");
      return true;
    },
  },
  "pattern-circular": {
    does: "makes the pattern at once",
    params: {
      type: "object",
      properties: {
        ids: ids("The entities (and loose points) to copy"),
        center: { type: "string", description: 'The point to turn about (its id), or "origin"' },
        count: { type: "integer", minimum: 2, description: "Copies, the original included" },
        angle: { type: "number", unit: "deg", description: "Total angle; 360 (the default) spreads them round the full circle" },
        reverse: { type: "boolean", description: "Turn clockwise" },
      },
      required: ["ids", "count"],
    },
    run: (api, a) => {
      const list = strings(a.ids), n = num(a.count);
      if (!list?.length || !n) return false;
      const c = typeof a.center === "string" ? a.center : "origin";
      const base = api.withOrigin(api.sketch, { kind: "circular", center: c, count: n, angle: Math.abs(num(a.angle) ?? 360), reverse: a.reverse === true });
      const r = createPattern(base.sketch, list, base.spec, api.construction);
      if (!r.ok) return api.hint("Circular pattern", r.error), true;
      api.commit(r.sketch, [...api.construction, ...r.construction], "Circular pattern");
      return true;
    },
  },
};

/** Where a point is (for tests). */
export const pointAt = (s: Sketch, id: string): P | null => {
  const p = pointMap(s).get(id);
  return p ? [p.x, p.y] : null;
};
