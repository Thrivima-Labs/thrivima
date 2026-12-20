/**
 * The feat/sketch-depth tools inside a sketch session: the gestures that are
 * not a run of clicks (tangent circle, intersect, point divide, break offset,
 * spline point, reverse spline), the panels (insert curve, move/rotate/scale,
 * loose ends, dimension text), copy/cut/paste, auto-constrain and the
 * dimension commands. useSketchTools owns the session plumbing and calls in
 * here; every change commits through the session's `commit`, so each gesture
 * is one undo step, and says what it measured (DOF before → after, deviation,
 * gaps) in numbers rather than words.
 */
import { phrase } from "../../../i18n";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Command } from "../../../ui/commands";
import { Field } from "../../../ui/components/Field";
import { FloatingPanel } from "../../../ui/components/FloatingPanel";
import { Input } from "../../../ui/components/Input";
import { NumberInput } from "../../../ui/components/NumberInput";
import { Segmented } from "../../../ui/components/Segmented";
import { toast } from "../../../ui/components/Toast";
import type { Click } from "../draw";
import type { SketchHit } from "../hitTest";
import { entityPolyline } from "../scene";
import { entityPoints, pointMap, type SEntity, type Sketch, type SolveResult } from "../sketchModel";
import { toolDef, type Tool } from "../tools";
import type { P } from "./build";
import type { ToolOptions } from "./clickTools";
import { DEPTH_TOOLS, type AdvancedTool } from "./defs";
import { makeDriving } from "./dimDisplay";
import { drivenOf, makeDriven, setDimensionText, toggleRadiusDiameter, displayOf } from "./dimRole";
import { autoConstrain } from "./autoFinish";
import { hiddenIds } from "./meta";
import { breakOffset, copyEntities, divideCurve, insertSplinePoint, intersect, looseEnds, pasteClip, removeEntities, removeSplinePoint, reverseSpline, tieLooseEnds, transform, type Clip, type EditResult } from "./modify2";
import { tangentCircle, tangentCircleGeometry } from "./shapes2";
import { tangentLine, type TangentTarget } from "../blend";
import { arcToCircle, arcToCircleGeometry } from "../arcToCircle";
import { isRef } from "../refs";
import type { MeshInput } from "./section";
import type { InsertKind } from "./InsertPanel";
import { bareToMm, formatSketchLength, fromMm, sketchUnits } from "./prefs";
import type { ToolsActions, ToolsEnv } from "./useSketchTools";
import { SketchAutoConstrain, SketchLooseEnds, SketchTransform } from "../icons/depth";
import { Copy, ClipboardPaste, Scissors, Type } from "lucide-react";

const InsertPanel = lazy(() => import("./InsertPanel"));

/** What Copy holds across sketches in this tab (and, as JSON, on the system clipboard). */
let clipboard: Clip | null = null;

const isDepth = (t: Tool): t is AdvancedTool => (DEPTH_TOOLS as readonly string[]).includes(t);
const ring = (c: P, r: number): P[] => Array.from({ length: 25 }, (_, k) => [c[0] + r * Math.cos((k / 24) * 2 * Math.PI), c[1] + r * Math.sin((k / 24) * 2 * Math.PI)] as P);
const mm = (v: number) => `${+v.toFixed(4)} mm`;

type Xf = { mode: "move" | "rotate" | "scale"; dx: string; dy: string; angle: string; factor: string; about: "centre" | "origin" };

export function useSketchDepth(env: ToolsEnv, actions: { current: ToolsActions | null }, o: { opts: ToolOptions; setOpts(o: ToolOptions): void; prefs: { autoConstrainOnFinish: boolean; trimToBlend: boolean } }) {
  const { ctx, sketch, construction, tool, pointer, hover, selected, overlay } = env;
  const act = () => actions.current!;
  const [picks, setPicks] = useState<{ id: string; at: P }[]>([]);
  const [tanRadius, setTanRadius] = useState("");
  const tanRadiusField = useRef<HTMLInputElement | null>(null);
  /** Tangent line: a point clicked first (the line runs from it to the circle picked next). */
  const [tanFrom, setTanFrom] = useState<{ id: string | null; at: P } | null>(null);
  const [panelPreview, setPanelPreview] = useState<P[][]>([]);
  const [xf, setXf] = useState<Xf>(() => ({ mode: "move", dx: sketchUnits() === "in" ? "1" : "10", dy: "0", angle: "90", factor: "2", about: "centre" }));
  const [looseTol, setLooseTol] = useState(() => (sketchUnits() === "in" ? "0.002" : "0.05"));
  const [dimText, setDimText] = useState<{ index: number; prefix: string; suffix: string; override: string } | null>(null);
  const [insertKind, setInsertKind] = useState<InsertKind | null>(null);
  const lenUnit = sketchUnits();
  const parseLen = (text: string): number | null => {
    if (!text.trim()) return null;
    const p = act().parseValue(text, "length");
    return "error" in p ? null : p.value;
  };
  const parseAng = (text: string): number | null => {
    if (!text.trim()) return null;
    const p = act().parseValue(text, "angle");
    return "error" in p ? null : p.value;
  };

  // ------------------------------------------------------------- committing, with numbers

  const dofOf = (s: Sketch) => act().trySolve(s)?.dof;
  /** Commits `next` as one undo step and says what changed in numbers. */
  const commitMeasured = (label: string, next: Sketch, cons: Iterable<string>, facts: string[] = []): boolean => {
    const before = dofOf(sketch);
    const after = act().trySolve(next);
    if (after?.status === "conflicting") {
      act().hint(`${label}: the constraints would conflict`, "Nothing was changed.");
      return false;
    }
    act().commit(next, cons, label);
    const dof = before != null && after ? `DOF ${before} → ${after.dof}` : null;
    toast({ title: label, description: [...facts, dof].filter(Boolean).join(" · ") });
    return true;
  };
  const fromEdit = (label: string, r: EditResult, cons: Iterable<string> = construction) => {
    if (!r.ok) return act().hint(label, r.error);
    const m = r.measured ?? {};
    const facts = [r.note, m.shape_change_mm != null && !r.note ? `Moved up to ${mm(m.shape_change_mm)}` : null].filter((x): x is string => !!x);
    commitMeasured(label, r.sketch, cons, facts);
  };

  // A tool change starts clean; the one-shot tools run and hand back Select.
  useEffect(() => {
    setPicks([]);
    setTanFrom(null);
    if (tool === "auto-constrain") {
      runAutoConstrain();
      act().setTool("select");
    }
    if (tool === "insert-curve") setInsertKind((k) => k ?? "airfoil");
    else setInsertKind(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // Tangent circle: a radius typed on the canvas goes to its Radius field (it used to be refused as
  // "nothing is waiting for a value"), so pick, pick, 180, Enter draws it at the pointer (3da-04).
  // The keys are taken here, not by focusing the field: the field's own draft would drop the ones
  // typed before it rendered.
  const typingRadius = useRef(false);
  useEffect(() => {
    typingRadius.current = false;
  }, [tool, picks]);
  const tanKeys = useRef<(e: KeyboardEvent) => void>(() => {});
  tanKeys.current = (e: KeyboardEvent) => {
    const armed = (tool === "circle-tangent" && picks.length === 2) || (tool === "arc-circle" && !!tanFrom && picks.length === 1);
    if (!armed || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && t !== document.body && !t.closest?.(".sk-overlay, .viewport, .sketch-toolbar")) return;
    const digit = /^[0-9.]$/.test(e.key);
    if (!digit && !(typingRadius.current && (e.key === "Backspace" || e.key === "Enter"))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Enter") {
      typingRadius.current = false;
      if (pointer) {
        if (tool === "arc-circle") makeArcToCircle(pointer.raw);
        else makeTangent(picks.map((p) => p.id), pointer.raw);
      }
      return;
    }
    if (e.key === "Backspace") return setTanRadius((x) => x.slice(0, -1));
    const first = !typingRadius.current;
    typingRadius.current = true;
    setTanRadius((x) => (first ? e.key : x + e.key));
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => tanKeys.current(e);
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  const runAutoConstrain = (o2: { tol?: number; angleDeg?: number } = {}) => {
    const r = autoConstrain(sketch, construction, (s) => act().trySolve(s), o2);
    if (!r.ok) return act().hint("Auto-constrain", r.error);
    const a = r.report.added;
    const total = Object.values(a).reduce((x, y) => x + y, 0);
    if (!total) return toast({ title: "Auto-constrain: nothing to add", description: `DOF ${r.report.dofBefore}; ${r.report.declined} candidate${r.report.declined === 1 ? "" : "s"} turned down by the solver` });
    act().commit(r.sketch, construction, "Auto-constrain");
    const parts = (Object.entries(a) as [string, number][]).filter(([, v]) => v).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`);
    toast({ title: `Auto-constrain: ${total} added`, description: `${parts.join(", ")} · DOF ${r.report.dofBefore} → ${r.report.dofAfter}` });
  };

  /** Finish: auto-constrain first when the setting says so (the session commits the result). */
  const beforeFinish = (s: Sketch, cons: Iterable<string>): { sketch: Sketch; note: string | null } => {
    if (!o.prefs.autoConstrainOnFinish) return { sketch: s, note: null };
    const r = autoConstrain(s, cons, (x) => act().trySolve(x));
    if (!r.ok) return { sketch: s, note: null };
    const total = Object.values(r.report.added).reduce((x, y) => x + y, 0);
    return { sketch: r.sketch, note: total ? `Auto-constrain added ${total} (DOF ${r.report.dofBefore} → ${r.report.dofAfter})` : null };
  };

  // ------------------------------------------------------------- gestures

  const entityAt = (hit: SketchHit): SEntity | null => {
    const id = hit?.kind === "entity" ? hit.id : hover;
    const hidden = hiddenIds(sketch);
    return id && !hidden.has(id) ? sketch.entities.find((e) => e.id === id) ?? null : null;
  };
  const radiusTyped = () => {
    const v = parseLen(tanRadius);
    return v != null && v > 0 ? v : undefined;
  };
  const makeTangent = (ids: string[], guess: P) => {
    const r = tangentCircle(sketch, ids, guess, ids.length === 2 ? { radius: radiusTyped() } : {});
    setPicks([]);
    if ("error" in r) return act().hint("Tangent circle", r.error);
    const c = r.sketch.entities.find((e) => e.id === r.made[0]);
    commitMeasured(ids.length === 3 ? "3-tangent circle" : "2-tangent circle", r.sketch, construction, c?.type === "circle" ? [`R ${mm(c.r)}`] : []);
  };

  /** Tangent line from the first pick (a circle, or a point) to `to`; the tool stays on for the next. */
  const tangentLineTo = (to: TangentTarget, pt: P): ReturnType<typeof tangentLine> | null => {
    if (picks.length) return tangentLine(sketch, picks[0], to, { trim: o.prefs.trimToBlend });
    if (tanFrom && to.kind === "curve") return tangentLine(sketch, to.pick, { kind: "point", id: tanFrom.id, at: tanFrom.at }, { trim: o.prefs.trimToBlend });
    void pt;
    return null;
  };
  const makeTangentLine = (to: TangentTarget, pt: P) => {
    const r = tangentLineTo(to, pt);
    setPicks([]);
    setTanFrom(null);
    if (!r) return;
    if (!r.ok) return act().hint("Tangent line", r.error);
    const trimmed = r.sketch.entities.filter((e) => e.type === "arc").length - sketch.entities.filter((e) => e.type === "arc").length;
    commitMeasured("Tangent line", r.sketch, construction, [`${mm(Math.hypot(r.t1[0] - r.t0[0], r.t1[1] - r.t0[1]))} long`, trimmed > 0 ? "circles trimmed to the blends" : null].filter((x): x is string => !!x));
  };
  /** Arc to circle: from the point picked first to the circle picked second, placed by the pointer or a typed radius. */
  const arcToCircleAt = (guess: P) => (tanFrom && picks.length === 1 ? arcToCircle(sketch, tanFrom, picks[0].id, guess, { radius: radiusTyped(), trim: o.prefs.trimToBlend }) : null);
  const makeArcToCircle = (guess: P) => {
    const r = arcToCircleAt(guess);
    setPicks([]);
    setTanFrom(null);
    setTanRadius("");
    if (!r) return;
    if (!r.ok) return act().hint("Arc to circle", r.error);
    commitMeasured("Arc to circle", r.sketch, construction, [`R ${mm(r.fit.r)}`]);
  };
  const isRound = (e: SEntity | null): e is SEntity => !!e && (e.type === "circle" || e.type === "arc") && !isRef(e.id);

  const onDown = (_e: PointerEvent, pt: P, hit: SketchHit, click: Click) => {
    const ent = entityAt(hit);
    switch (tool) {
      case "line-tangent": {
        // What the press hit, never the hover: a click on a point right after one on a circle must not
        // pick that circle again (the hover is the last move's, and a click moves without one).
        const ent = hit?.kind === "entity" ? sketch.entities.find((e) => e.id === hit.id) ?? null : null;
        // First a circle or arc (or a point), then a second circle or arc, or a point.
        if (isRound(ent)) {
          if (!picks.length && !tanFrom) return setPicks([{ id: ent.id, at: pt }]);
          if (picks[0]?.id === ent.id) return act().hint("Click a second circle or arc, or a point.");
          return makeTangentLine({ kind: "curve", pick: { id: ent.id, at: pt } }, pt);
        }
        const spot: { id: string | null; at: P } = hit?.kind === "point" ? { id: hit.id, at: [click.x, click.y] } : { id: click.id ?? null, at: [click.x, click.y] };
        if (picks.length) return makeTangentLine({ kind: "point", id: spot.id, at: spot.at }, pt);
        if (hit?.kind === "point" && !isRef(hit.id)) return setTanFrom(spot);
        return act().hint("Click a circle or arc, or a point to draw the tangent from.");
      }
      case "arc-circle": {
        const ent = hit?.kind === "entity" ? sketch.entities.find((e) => e.id === hit.id) ?? null : null;
        if (!tanFrom) {
          // The start: a point (a corner, a centre) or a spot.
          const spot: { id: string | null; at: P } = hit?.kind === "point" && !isRef(hit.id) ? { id: hit.id, at: [click.x, click.y] } : { id: click.id ?? null, at: [click.x, click.y] };
          return setTanFrom(spot);
        }
        if (!picks.length) {
          if (isRound(ent)) return setPicks([{ id: ent.id, at: pt }]);
          return act().hint("Click the circle or arc the arc should touch.");
        }
        return makeArcToCircle(pt);
      }
      case "circle-tangent": {
        // An axis line is a curve to pick first or second; a third click on one places the circle (3da-04).
        if (ent && (ent.type === "line" || ent.type === "circle" || ent.type === "arc") && !picks.some((p) => p.id === ent.id) && !(picks.length === 2 && isRef(ent.id))) {
          const next = [...picks, { id: ent.id, at: pt }];
          if (next.length === 3) {
            const g: P = [(next[0].at[0] + next[1].at[0] + next[2].at[0]) / 3, (next[0].at[1] + next[1].at[1] + next[2].at[1]) / 3];
            return makeTangent(next.map((p) => p.id), g);
          }
          return setPicks(next);
        }
        if (picks.length === 2) return makeTangent(picks.map((p) => p.id), pt);
        return act().hint(picks.length ? "Click another line, circle or arc." : "Click a line, circle or arc.");
      }
      case "intersect": {
        if (!ent || (ent.type !== "line" && ent.type !== "arc")) return act().hint("Click a line or arc, on the side to keep.");
        if (!picks.length) return setPicks([{ id: ent.id, at: pt }]);
        if (ent.id === picks[0].id) return act().hint("Click a different curve.");
        const r = intersect(sketch, picks[0].id, picks[0].at, ent.id, pt);
        setPicks([]);
        return fromEdit("Intersect", r);
      }
      case "divide": {
        if (!ent) return act().hint("Click a curve to divide.");
        return fromEdit(`Divide into ${o.opts.divideCount}`, divideCurve(sketch, ent.id, o.opts.divideCount));
      }
      case "break-offset": {
        if (!ent) return act().hint("Click an offset copy.");
        return fromEdit("Break offset", breakOffset(sketch, [ent.id]));
      }
      case "spline-point": {
        if (hit?.kind === "point") {
          const sp = sketch.entities.find((e) => e.type === "spline" && e.points.includes(hit.id));
          if (sp) return fromEdit("Remove spline point", removeSplinePoint(sketch, sp.id, hit.id));
        }
        if (ent?.type !== "spline") return act().hint("Click a spline to add a point, or one of its points to remove it.");
        return fromEdit("Add spline point", insertSplinePoint(sketch, ent.id, pt));
      }
      case "spline-reverse": {
        if (ent?.type !== "spline") return act().hint("Click a spline.");
        return fromEdit("Reverse spline", reverseSpline(sketch, ent.id));
      }
      case "transform": {
        if (!ent && hit?.kind !== "point") return;
        const id = ent?.id ?? (hit as { id: string }).id;
        const next = new Set(selected);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return act().setSelected(next);
      }
      default:
        return;
    }
  };

  // ------------------------------------------------------------- what the canvas shows

  const wpp = ctx.worldPerPixel();
  const transformSpec = useMemo(() => {
    const ids = [...selected];
    if (!ids.length) return null;
    const P0 = pointMap(sketch);
    const pts = sketch.entities.filter((e) => selected.has(e.id)).flatMap(entityPoints).map((id) => P0.get(id)).filter((p): p is NonNullable<typeof p> => !!p);
    const about: P = xf.about === "origin" || !pts.length ? [0, 0] : [(Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2, (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2];
    const f = (t: string) => Number.parseFloat(t);
    if (xf.mode === "move") {
      const dx = parseLen(xf.dx), dy = parseLen(xf.dy);
      return dx != null && dy != null ? { ids, t: { kind: "move" as const, dx, dy } } : null;
    }
    if (xf.mode === "rotate") {
      const deg = parseAng(xf.angle);
      return deg != null ? { ids, t: { kind: "rotate" as const, about, deg } } : null;
    }
    return f(xf.factor) > 0 ? { ids, t: { kind: "scale" as const, about, factor: f(xf.factor) } } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, sketch, xf, lenUnit]);
  const transformResult = useMemo(() => (tool === "transform" && transformSpec ? transform(sketch, transformSpec.ids, transformSpec.t) : null), [tool, transformSpec, sketch]);
  const loose = useMemo(() => (tool === "loose-ends" ? looseEnds(sketch, construction) : []), [tool, sketch, construction]);

  const preview = useMemo((): P[][] => {
    const P0 = () => pointMap(sketch);
    if (panelPreview.length && insertKind) return panelPreview;
    switch (tool) {
      case "line-tangent": {
        const out: P[][] = [...picks.map((p) => ring(p.at, wpp * 5)), ...(tanFrom ? [ring(tanFrom.at, wpp * 5)] : [])];
        if ((!picks.length && !tanFrom) || !pointer) return out;
        const id = hover && sketch.entities.some((e) => e.id === hover) ? hover : null;
        const e = id ? sketch.entities.find((x) => x.id === id) ?? null : null;
        const to: TangentTarget | null = isRound(e) && e.id !== picks[0]?.id ? { kind: "curve", pick: { id: e.id, at: pointer.raw } } : picks.length ? { kind: "point", id: pointer.snap, at: pointer.plane } : null;
        const r = to ? tangentLineTo(to, pointer.raw) : null;
        if (r?.ok) out.push([r.t0, r.t1]);
        return out;
      }
      case "arc-circle": {
        const out: P[][] = tanFrom ? [ring(tanFrom.at, wpp * 5)] : [];
        if (!tanFrom || !pointer) return out;
        // Before the circle is picked, the arc to the circle under the pointer; then the one the pointer or radius places.
        const id = picks[0]?.id ?? (hover && isRound(sketch.entities.find((e) => e.id === hover) ?? null) ? hover : null);
        if (!id) return out;
        const g = arcToCircleGeometry(sketch, tanFrom.at, id, pointer.raw, picks.length ? radiusTyped() : undefined);
        if (!("error" in g)) out.push(g.poly, ring(g.t, wpp * 4));
        return out;
      }
      case "circle-tangent": {
        const out: P[][] = picks.map((p) => ring(p.at, wpp * 5));
        if (picks.length === 2 && pointer) {
          const g = tangentCircleGeometry(sketch, picks.map((p) => p.id), pointer.raw, radiusTyped());
          if (!("error" in g)) out.push(Array.from({ length: 97 }, (_, k) => [g.c[0] + g.r * Math.cos((k / 96) * 2 * Math.PI), g.c[1] + g.r * Math.sin((k / 96) * 2 * Math.PI)] as P));
        }
        return out;
      }
      case "intersect": {
        if (!picks.length || !pointer) return picks.map((p) => ring(p.at, wpp * 5));
        const id = hover && sketch.entities.some((e) => e.id === hover) ? hover : null;
        if (!id || id === picks[0].id) return picks.map((p) => ring(p.at, wpp * 5));
        const r = intersect(sketch, picks[0].id, picks[0].at, id, pointer.raw);
        if (!r.ok) return [];
        const P1 = pointMap(r.sketch);
        return [picks[0].id, id].map((x) => r.sketch.entities.find((e) => e.id === x)).flatMap((e) => (e ? [entityPolyline(e, P1) as P[]] : []));
      }
      case "divide": {
        const id = hover && sketch.entities.some((e) => e.id === hover) ? hover : null;
        if (!id) return [];
        const r = divideCurve(sketch, id, o.opts.divideCount);
        if (!r.ok) return [];
        const P1 = pointMap(r.sketch);
        return r.made.map((p) => P1.get(p)).filter((q): q is NonNullable<typeof q> => !!q).map((q) => ring([q.x, q.y], wpp * 4));
      }
      case "transform": {
        if (!transformResult?.ok) return [];
        const P1 = pointMap(transformResult.sketch);
        return transformResult.sketch.entities.filter((e) => selected.has(e.id)).map((e) => entityPolyline(e, P1) as P[]);
      }
      case "loose-ends":
        return loose.map((l) => ring(l.at, wpp * 7));
      default:
        void P0;
        return [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, picks, tanFrom, pointer, hover, sketch, panelPreview, insertKind, transformResult, loose, o.opts.divideCount, tanRadius, wpp]);

  const hint = ((): string | null => {
    if (!isDepth(tool)) return null;
    switch (tool) {
      case "line-tangent":
        return picks.length || tanFrom
          ? picks.length
            ? "Click a second circle or arc near where the line should touch it, or a point to draw from · Esc starts again"
            : "Click the circle or arc the line touches"
          : "Tangent line: click a circle or arc near where the line should touch it, or a point to draw from";
      case "arc-circle":
        return !tanFrom
          ? toolDef(tool).hint
          : !picks.length
            ? "Click the circle or arc the arc touches"
            : "Click to place it (it touches the circle where you point), or type its radius and press Enter · Esc starts again";
      case "circle-tangent":
        return picks.length === 0
          ? toolDef(tool).hint
          : picks.length === 1
            ? "Click the second line, circle or arc"
            : "Click where the circle goes (the side nearest the pointer), or type its radius and press Enter · a third curve makes a 3-tangent circle";
      case "intersect":
        return picks.length ? "Click the second curve, on the side to keep" : toolDef(tool).hint;
      case "loose-ends":
        return `${loose.length} loose end${loose.length === 1 ? "" : "s"}${loose.length ? `; the nearest pair is ${mm(Math.min(...loose.map((l) => l.nearest?.gap ?? Infinity)))} apart` : ""}`;
      case "transform":
        return selected.size ? `${selected.size} selected · set the values and press Done · click to add or leave out` : "Select what to move: click it";
      default:
        return toolDef(tool).hint;
    }
  })();

  const busy = picks.length > 0 || !!tanFrom || !!dimText || !!insertKind;
  const backOut = (): boolean => {
    if (dimText) return setDimText(null), true;
    if (picks.length || tanFrom) return setPicks([]), setTanFrom(null), true;
    if (insertKind) {
      setInsertKind(null);
      act().setTool("select");
      return true;
    }
    return false;
  };

  // ------------------------------------------------------------- reference dimensions: a click makes one driving again

  useEffect(() => {
    const root = overlay?.annot;
    if (!root) return;
    const click = (ev: MouseEvent) => {
      const el = (ev.target as HTMLElement | null)?.closest?.(".sk-dim.is-reference") as HTMLElement | null;
      if (!el || el.dataset.driven == null || el.dataset.driven === "") return;
      ev.stopPropagation();
      const r = makeDriving(sketch, Number(el.dataset.driven));
      if (!r.ok) return act().hint(r.error);
      commitMeasured("Make driving", r.sketch, construction, [r.note]);
    };
    root.addEventListener("click", click, true);
    return () => root.removeEventListener("click", click, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay, sketch, construction]);

  // ------------------------------------------------------------- commands

  const ids = (a: unknown): string[] | null => {
    const v = (a as { ids?: unknown } | undefined)?.ids;
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;
  };
  const indexArg = (a: unknown): number | null => {
    const v = (a as { index?: unknown } | undefined)?.index;
    return typeof v === "number" && Number.isInteger(v) ? v : null;
  };
  const doCopy = (list: string[], cut: boolean) => {
    const clip = copyEntities(sketch, list, construction);
    if ("error" in clip) return act().hint(clip.error);
    clipboard = clip;
    try {
      void navigator.clipboard?.writeText?.(JSON.stringify(clip));
    } catch {
      /* the in-tab copy is enough */
    }
    if (cut) {
      const next = removeEntities(sketch, list);
      act().commit(next, [...construction].filter((c) => next.entities.some((e) => e.id === c)), "Cut");
    }
    toast({ title: cut ? "Cut" : "Copied", description: `${clip.entities.length - clip.helpers.length} curve${clip.entities.length - clip.helpers.length === 1 ? "" : "s"}, ${clip.constraints.length} constraints` });
  };
  const doPaste = (at?: P) => {
    if (!clipboard) return act().hint("Copy sketch geometry first (Ctrl+C).");
    const place = at ?? pointer?.plane ?? null;
    const r = pasteClip(sketch, clipboard, place ? { at: place } : { offset: [10, -10] });
    if ("error" in r) return act().hint(r.error);
    commitMeasured("Paste", r.sketch, [...construction, ...r.construction], [`${r.made.length} curves`]);
    act().setSelected(new Set(r.made));
  };

  const dimIndexHint = "Pick a dimension (right-click it).";
  const commands: Command[] = [
    {
      id: "sketch.copy", label: "Copy", group: "sketch", icon: Copy, shortcut: "Mod+C", description: "Copy the selected sketch geometry with its constraints",
      enabled: () => selected.size > 0, disabledReason: () => (selected.size ? null : "Select sketch geometry first"),
      params: { type: "object", properties: { ids: { type: "array", items: { type: "string", format: "id" }, description: "What to copy (default: the selection)" } } },
      run: (a) => doCopy(ids(a) ?? [...selected], false),
    },
    {
      id: "sketch.cut", label: "Cut", group: "sketch", icon: Scissors, shortcut: "Mod+X", description: "Copy the selected sketch geometry and remove it",
      enabled: () => selected.size > 0, disabledReason: () => (selected.size ? null : "Select sketch geometry first"),
      params: { type: "object", properties: { ids: { type: "array", items: { type: "string", format: "id" }, description: "What to cut (default: the selection)" } } },
      run: (a) => doCopy(ids(a) ?? [...selected], true),
    },
    {
      id: "sketch.paste", label: "Paste", group: "sketch", icon: ClipboardPaste, shortcut: "Mod+V", description: "Paste copied sketch geometry at the pointer (or at a given spot)",
      enabled: () => !!clipboard, disabledReason: () => (clipboard ? null : "Copy sketch geometry first"),
      params: { type: "object", properties: { at: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Where its box's corner goes [x, y] mm" } } },
      run: (a) => {
        const at = (a as { at?: unknown } | undefined)?.at;
        doPaste(Array.isArray(at) && at.length === 2 ? (at as P) : undefined);
      },
    },
    {
      id: "sketch.autoConstrain", label: "Auto-constrain", group: "sketch", icon: SketchAutoConstrain, description: "Add the coincident, level, upright and tangent constraints the drawing shows, each tried with the solver first",
      params: { type: "object", properties: { tolerance: { type: "number", description: "mm (default 0.01)" }, angle: { type: "number", description: "degrees (default 0.5)" } } },
      run: (a) => {
        const x = a as { tolerance?: number; angle?: number } | undefined;
        runAutoConstrain({ tol: x?.tolerance, angleDeg: x?.angle });
      },
    },
    {
      id: "sketch.looseEnds.tie", label: "Tie loose ends", group: "sketch", icon: SketchLooseEnds, description: "Join open ends closer than a tolerance, or land them on a curve they nearly touch",
      params: { type: "object", properties: { tolerance: { type: "number", description: "mm" } }, required: ["tolerance"] },
      run: (a) => {
        const t = (a as { tolerance?: number } | undefined)?.tolerance ?? parseLen(looseTol) ?? 0.05;
        fromEdit("Tie loose ends", tieLooseEnds(sketch, construction, t, (x) => act().trySolve(x)));
      },
    },
    {
      id: "sketch.transform.apply", label: "Move, rotate or scale the selection", group: "sketch", icon: SketchTransform, description: "Move ([dx, dy]), rotate (degrees about the selection's centre) or scale the selection",
      params: { type: "object", properties: { move: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, rotate: { type: "number" }, scale: { type: "number" }, ids: { type: "array", items: { type: "string", format: "id" } } } },
      run: (a) => {
        const x = (a ?? {}) as { move?: P; rotate?: number; scale?: number; ids?: string[] };
        const list = x.ids ?? [...selected];
        const t = x.move ? { kind: "move" as const, dx: x.move[0], dy: x.move[1] } : x.rotate != null ? { kind: "rotate" as const, about: transformSpec?.t.kind === "rotate" ? transformSpec.t.about : [0, 0] as P, deg: x.rotate } : x.scale != null ? { kind: "scale" as const, about: [0, 0] as P, factor: x.scale } : null;
        if (!t) return act().hint("Give move, rotate or scale.");
        fromEdit(t.kind === "move" ? "Move" : t.kind === "rotate" ? "Rotate" : "Scale", transform(sketch, list, t));
      },
    },
    {
      id: "sketch.dimension.toggleDiameter", label: "Show as diameter / radius", group: "sketch", description: "Show a circle's or arc's size as a diameter or a radius",
      params: { type: "object", properties: { index: { type: "integer", description: "The dimension (its constraint index)" } }, required: ["index"] },
      when: () => true,
      run: (a) => {
        const i = indexArg(a);
        if (i == null) return act().hint(dimIndexHint);
        const r = toggleRadiusDiameter(sketch, i);
        if (!r.ok) return act().hint(r.error);
        act().commit(r.sketch, construction, r.note);
      },
    },
    {
      id: "sketch.dimension.makeDriven", label: "Make driven (reference)", group: "sketch", description: "The dimension stops constraining and shows what it measures, in parentheses; click it to make it driving again",
      params: { type: "object", properties: { index: { type: "integer" } }, required: ["index"] },
      run: (a) => {
        const i = indexArg(a);
        if (i == null) return act().hint(dimIndexHint);
        const r = makeDriven(sketch, i);
        if (!r.ok) return act().hint(r.error);
        commitMeasured("Make driven", r.sketch, construction, [r.note]);
      },
    },
    {
      id: "sketch.dimension.makeDriving", label: "Make driving", group: "sketch", description: "A driven (reference) dimension constrains again, at the value it measures now",
      params: { type: "object", properties: { driven: { type: "integer", description: "Its place among the driven dimensions" } }, required: ["driven"] },
      enabled: () => drivenOf(sketch).length > 0,
      disabledReason: () => (drivenOf(sketch).length ? null : "There is no driven dimension"),
      run: (a) => {
        const i = (a as { driven?: number } | undefined)?.driven ?? 0;
        const r = makeDriving(sketch, i);
        if (!r.ok) return act().hint(r.error);
        commitMeasured("Make driving", r.sketch, construction, [r.note]);
      },
    },
    {
      id: "sketch.dimension.text", label: "Dimension text…", group: "sketch", icon: Type, description: "Add a prefix or suffix to a dimension, or override its text (marked *)",
      params: { type: "object", properties: { index: { type: "integer" }, prefix: { type: "string" }, suffix: { type: "string" }, override: { type: "string" } }, required: ["index"] },
      run: (a) => {
        const x = (a ?? {}) as { index?: number; prefix?: string; suffix?: string; override?: string };
        const i = indexArg(a);
        if (i == null) return act().hint(dimIndexHint);
        if (x.prefix != null || x.suffix != null || x.override != null) {
          const r = setDimensionText(sketch, i, { prefix: x.prefix, suffix: x.suffix, override: x.override });
          if (!r.ok) return act().hint(r.error);
          return act().commit(r.sketch, construction, "Dimension text");
        }
        const d = displayOf(sketch.constraints[i]) ?? {};
        setDimText({ index: i, prefix: d.prefix ?? "", suffix: d.suffix ?? "", override: d.override ?? "" });
      },
    },
    {
      id: "sketch.insert", label: "Insert curve…", group: "sketch", description: "Insert an airfoil, an equation curve, text, an SVG or DXF drawing, or the section of the model",
      params: { type: "object", properties: { kind: { type: "string", enum: ["airfoil", "equation", "text", "svg", "dxf", "section"] } } },
      run: (a) => {
        const k = (a as { kind?: InsertKind } | undefined)?.kind ?? "airfoil";
        act().setTool("insert-curve");
        setInsertKind(k);
      },
    },
  ];

  // ------------------------------------------------------------- the UI

  const optionNum = (label: string, value: number | string, set: (v: number | null, t: string) => void, extra: { min?: number; max?: number; step?: number; integer?: boolean; unit?: string } = {}) => (
    <label className="sk-opt-sides">
      <span>{label}</span>
      <NumberInput value={value} size={24} aria-label={label} {...extra} onChange={(t, v) => set(v, t)} />
    </label>
  );
  const cornerRadiusDisplay = lenUnit === "in" ? Math.round(fromMm(o.opts.cornerRadius) * 1e4) / 1e4 : o.opts.cornerRadius;
  const options: ReactNode =
    tool === "rect-rounded"
      ? optionNum(
          "Corner radius",
          cornerRadiusDisplay,
          (v, t) => {
            const parsed = parseLen(t) ?? (v != null ? bareToMm(v) : null);
            if (parsed != null && parsed > 0) o.setOpts({ ...o.opts, cornerRadius: parsed });
          },
          { min: lenUnit === "in" ? 0.001 : 0.01, step: lenUnit === "in" ? 0.05 : 0.5, unit: lenUnit },
        )
    : tool === "conic" ? optionNum("Rho", o.opts.rho, (v) => v != null && v > 0 && v < 1 && o.setOpts({ ...o.opts, rho: v }), { min: 0.01, max: 0.99, step: 0.05 })
    : tool === "polygon-edge" ? optionNum("Sides", o.opts.sides, (v) => v != null && v >= 3 && v <= 64 && o.setOpts({ ...o.opts, sides: Math.round(v) }), { min: 3, max: 64, step: 1, integer: true })
    : tool === "divide" ? optionNum("Pieces", o.opts.divideCount, (v) => v != null && v >= 2 && v <= 200 && o.setOpts({ ...o.opts, divideCount: Math.round(v) }), { min: 2, max: 200, step: 1, integer: true })
    : tool === "arc-circle" ? (
        <label className="sk-opt-sides">
          <span>{phrase("Radius")}</span>
          <NumberInput
            value={tanRadius}
            size={24}
            aria-label={phrase("Arc radius")}
            min={0}
            step={1}
            unit={lenUnit}
            onChange={(t) => setTanRadius(t)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !tanFrom || picks.length !== 1 || !pointer) return;
              e.preventDefault();
              makeArcToCircle(pointer.raw);
              act().focusCanvas();
            }}
          />
        </label>
      )
    : tool === "circle-tangent" ? (
        <label className="sk-opt-sides">
          <span>{phrase("Radius (2 curves)")}</span>
          <NumberInput
            ref={tanRadiusField}
            value={tanRadius}
            size={24}
            aria-label={phrase("Radius (2 curves)")}
            min={0}
            step={1}
            unit={lenUnit}
            onChange={(t) => setTanRadius(t)}
            onKeyDown={(e) => {
              // Enter places the circle at the pointer, as a click there would.
              if (e.key !== "Enter" || picks.length !== 2 || !pointer) return;
              e.preventDefault();
              makeTangent(picks.map((p) => p.id), pointer.raw);
              act().focusCanvas();
            }}
          />
        </label>
      )
    : null;

  // Memoised on the bodies: a new array every render would re-run the Insert panel's preview, which sets
  // state here, which renders again (an update loop the e2e caught).
  const meshes: MeshInput[] = useMemo(() => (env.bodies ?? []).filter((b) => b.positions && b.indices).map((b) => ({ positions: b.positions, indices: b.indices, matrix: b.matrix, faces: b.faces })), [env.bodies]);

  const ui = overlay
    ? createPortal(
        <>
          {options && (
            <div
              className="sk-tool-options"
              role="group"
              aria-label={`${toolDef(tool).label} options`}
              // An option set, the keyboard goes back to the sketch: the Rounded rectangle's typed first
              // corner used to land in its Corner radius field (2d-c-10), as Polygon's did in Sides (2db-10).
              onKeyDown={(e) => {
                if (e.defaultPrevented || (e.key !== "Enter" && e.key !== "Escape") || !(e.target as HTMLElement).matches("input")) return;
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
                act().focusCanvas();
              }}
            >
              {options}
            </div>
          )}
          {insertKind && (
            <Suspense fallback={null}>
              <InsertPanel
                sketch={sketch}
                frame={env.frame}
                meshes={meshes}
                initial={insertKind}
                solve={(s): SolveResult | null => act().trySolve(s)}
                parseValue={(t, k) => act().parseValue(t, k)}
                onPreview={setPanelPreview}
                onInsert={(r) => {
                  act().commit(r.sketch, [...construction, ...r.construction], r.label);
                  toast({ title: r.label, description: r.summary });
                  setInsertKind(null);
                  setPanelPreview([]);
                  act().setTool("select");
                }}
                onCancel={() => {
                  setInsertKind(null);
                  setPanelPreview([]);
                  act().setTool("select");
                }}
                onHelp={() => act().help()}
              />
            </Suspense>
          )}
          {tool === "transform" && (
            <div className="sk-panel-area">
              <FloatingPanel
                title={phrase("Move, rotate, scale")}
                icon={SketchTransform}
                persistKey="sketch-transform"
                width={300}
                onDone={() => {
                  if (!transformResult) return;
                  fromEdit(xf.mode === "move" ? "Move" : xf.mode === "rotate" ? "Rotate" : "Scale", transformResult);
                }}
                onCancel={() => act().setTool("select")}
                onHelp={() => act().help()}
                doneDisabledReason={!selected.size ? "Select what to move first" : !transformResult ? "Check the values" : !transformResult.ok ? transformResult.error : undefined}
              >
                <div className="sk-insert-form">
                  <Segmented value={xf.mode} onValueChange={(v) => setXf({ ...xf, mode: v as Xf["mode"] })} options={[{ value: "move", label: "Move" }, { value: "rotate", label: "Rotate" }, { value: "scale", label: "Scale" }]} size={28} aria-label={phrase("Move, rotate or scale")} />
                  {xf.mode === "move" ? (
                    <>
                      <Field label="Along X" orientation="horizontal"><NumberInput value={xf.dx} unit={lenUnit} aria-label={phrase("Move along X")} onChange={(t) => setXf({ ...xf, dx: t })} /></Field>
                      <Field label="Along Y" orientation="horizontal"><NumberInput value={xf.dy} unit={lenUnit} aria-label={phrase("Move along Y")} onChange={(t) => setXf({ ...xf, dy: t })} /></Field>
                    </>
                  ) : (
                    <>
                      {xf.mode === "rotate" ? (
                        <Field label="Angle" orientation="horizontal"><NumberInput value={xf.angle} unit="°" aria-label={phrase("Rotate by")} onChange={(t) => setXf({ ...xf, angle: t })} /></Field>
                      ) : (
                        <Field label="Factor" orientation="horizontal"><NumberInput value={xf.factor} aria-label={phrase("Scale factor")} onChange={(t) => setXf({ ...xf, factor: t })} /></Field>
                      )}
                      <Field label="About" orientation="horizontal">
                        <Segmented value={xf.about} onValueChange={(v) => setXf({ ...xf, about: v as Xf["about"] })} options={[{ value: "centre", label: "Its centre" }, { value: "origin", label: "Origin" }]} size={28} aria-label={phrase("About")} />
                      </Field>
                    </>
                  )}
                  <ul className="sk-insert-facts" aria-live="polite">
                    <li>{selected.size} selected</li>
                    {transformResult?.ok && transformResult.note && <li>{transformResult.note}</li>}
                  </ul>
                </div>
              </FloatingPanel>
            </div>
          )}
          {tool === "loose-ends" && (() => {
            const looseTolMm = parseLen(looseTol);
            return (
            <div className="sk-panel-area">
              <FloatingPanel
                title={phrase("Loose ends")}
                icon={SketchLooseEnds}
                persistKey="sketch-loose-ends"
                width={300}
                onDone={() => {
                  if (looseTolMm != null && looseTolMm > 0) fromEdit("Tie loose ends", tieLooseEnds(sketch, construction, looseTolMm, (x) => act().trySolve(x)));
                }}
                onCancel={() => act().setTool("select")}
                onHelp={() => act().help()}
                doneDisabledReason={!loose.length ? "The profile has no open ends" : !(looseTolMm != null && looseTolMm > 0) ? "Enter a tolerance greater than zero" : undefined}
              >
                <div className="sk-insert-form">
                  <Field label="Tie closer than" orientation="horizontal"><NumberInput value={looseTol} unit={lenUnit} aria-label={phrase("Tolerance")} onChange={(t) => setLooseTol(t)} /></Field>
                  <ul className="sk-insert-facts" aria-live="polite" data-testid="loose-facts">
                    <li>{loose.length} loose end{loose.length === 1 ? "" : "s"}</li>
                    {loose.length > 0 && looseTolMm != null && <li>{phrase("Within")} {formatSketchLength(looseTolMm)}: {loose.filter((l) => (l.nearest?.gap ?? Infinity) <= looseTolMm).length}</li>}
                    {loose.slice(0, 6).map((l) => <li key={l.point}>({+fromMm(l.at[0]).toFixed(2)}, {+fromMm(l.at[1]).toFixed(2)}){l.nearest ? `: ${formatSketchLength(l.nearest.gap)} to the nearest` : ""}</li>)}
                  </ul>
                </div>
              </FloatingPanel>
            </div>
            );
          })()}
          {dimText && (
            <div className="sk-panel-area">
              <FloatingPanel
                title={phrase("Dimension text")}
                icon={Type}
                persistKey="sketch-dim-text"
                width={300}
                onDone={() => {
                  const r = setDimensionText(sketch, dimText.index, dimText);
                  if (!r.ok) return act().hint(r.error);
                  act().commit(r.sketch, construction, "Dimension text");
                  setDimText(null);
                }}
                onCancel={() => setDimText(null)}
                onHelp={() => act().help()}
              >
                <div className="sk-insert-form">
                  <Field label="Before" orientation="horizontal"><Input value={dimText.prefix} aria-label={phrase("Prefix")} onChange={(e) => setDimText({ ...dimText, prefix: e.currentTarget.value })} /></Field>
                  <Field label="After" orientation="horizontal"><Input value={dimText.suffix} aria-label={phrase("Suffix")} onChange={(e) => setDimText({ ...dimText, suffix: e.currentTarget.value })} /></Field>
                  <Field label="Instead of the value" hint="Shown with * : the measured value is hidden" orientation="horizontal"><Input value={dimText.override} aria-label={phrase("Override")} onChange={(e) => setDimText({ ...dimText, override: e.currentTarget.value })} /></Field>
                </div>
              </FloatingPanel>
            </div>
          )}
        </>,
        overlay.ui,
      )
    : null;

  /** Digits typed on the canvas are this tool's (the tangent circle's radius), not stray typing. */
  const takesDigits = tool === "circle-tangent" && picks.length === 2;
  return { handles: (t: Tool): boolean => isDepth(t), onDown, preview, hint, busy, backOut, ui, commands, beforeFinish, takesDigits, commandDeps: [selected, sketch, construction, looseTol, transformSpec] as unknown[] };
}
