/**
 * Drawing on the model to point while talking: with voice on, a left drag
 * on the 3D view draws a mark instead of selecting, and what lies under it
 * (viewport/strokeSelect) becomes "here" for the next spoken request. Each
 * drag adds a mark, numbered in the order drawn, so "a hole here, here and
 * here" is three marks. Other buttons and the wheel still move the camera.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { getActiveViewport } from "../../viewport/active";
import { readStroke, type ScreenPoint } from "../../viewport/strokeSelect";
import { coalescedEvents, isPen, isTouch, PalmGuard } from "../../ui/lib/stylus";
import { addMark, getMarks, markSummary, removeMark, subscribeMark, type Mark } from "./mark";

/** Where a mark's number goes: by the start of its stroke while the view is as drawn, else on the spot it marks. */
function badgeAt(m: Mark, asDrawn: boolean): ScreenPoint | null {
  if (asDrawn && m.stroke?.length) return m.stroke[0];
  const p = m.pick.spot?.point;
  const at = p ? getActiveViewport()?.overlay()?.project(p) : null;
  return at?.visible ? [at.x, at.y] : null;
}

/** A mark's stroke where it is on the screen now: as drawn, or (the camera moved) its model-space path seen from here. */
function strokeNow(m: Mark, asDrawn: boolean): readonly ScreenPoint[] | null {
  if (asDrawn && m.stroke?.length) return m.stroke;
  const path = m.pick.path;
  const overlay = getActiveViewport()?.overlay();
  if (!path?.length || !overlay) return null;
  const pts = path.map((p) => overlay.project(p)).filter((p) => p.visible).map((p): ScreenPoint => [p.x, p.y]);
  return pts.length ? pts : null;
}

function Stroke({ points, closedShape }: { points: readonly ScreenPoint[]; closedShape: boolean }) {
  const path = points.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  // Once drawn, a loop shows the area it marks (filled), as a region; while drawing, the line.
  const shape = closedShape ? readStroke(points).shape : null;
  if (shape === "tap" || points.length === 1) return <circle cx={points[0][0]} cy={points[0][1]} r={6} />;
  return shape === "loop" ? <polygon points={path} /> : <polyline points={path} />;
}

/**
 * `draw`: a left drag draws a new mark (while Talk is on and the pencil is on). The marks themselves show
 * whenever there are any, Talk on or not, and each can be erased from the × that appears on hover.
 */
export function MarkLayer({ draw: enabled }: { draw: boolean }) {
  const [points, setPoints] = useState<ScreenPoint[]>([]);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const marks = useSyncExternalStore(subscribeMark, getMarks);
  const [hover, setHover] = useState<number | null>(null);
  const any = marks.length > 0;
  /** Counts camera moves. A mark's stroke is shown only while the camera is where it was drawn from. */
  const [camera, setCamera] = useState(0);
  const cameraRef = useRef(0);
  const drawnFrom = useRef(new WeakMap<Mark, number>());
  const drawing = useRef<{ pointerId: number; rect: DOMRect; points: ScreenPoint[] } | null>(null);

  useEffect(() => {
    if (!enabled) {
      setPoints([]);
      return;
    }
    const canvasOf = () => getActiveViewport()?.overlay()?.dom ?? null;
    const first = canvasOf();
    setHost(first?.parentElement ?? null);
    const oldCursor = first?.style.cursor ?? "";
    if (first) first.style.cursor = "crosshair";

    const at = (e: PointerEvent, rect: DOMRect): ScreenPoint => [e.clientX - rect.left, e.clientY - rect.top];
    const swallow = (e: Event) => {
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    const palm = new PalmGuard();
    const touchIds = new Set<number>();
    const down = (e: PointerEvent) => {
      const dom = canvasOf();
      palm.notePen(e, "down");
      if (isTouch(e)) {
        touchIds.add(e.pointerId);
        // Two-finger pinch/pan always navigates the 3D view rather than drawing marks.
        if (touchIds.size >= 2) {
          drawing.current = null;
          setPoints([]);
          return;
        }
        // Palm rejection: ignore resting palm while Apple Pencil is hovering, down or just lifted.
        if (palm.isPalmTouch(e, touchIds.size)) return;
      }
      // Only a left press (or finger/Apple Pencil) on the canvas itself: the view cube, labels and toolbars keep working.
      if (!dom || e.target !== dom || e.button !== 0) return;
      swallow(e);
      const rect = dom.getBoundingClientRect();
      drawing.current = { pointerId: e.pointerId, rect, points: [at(e, rect)] };
      setHost(dom.parentElement);
      setPoints(drawing.current.points);
    };
    const move = (e: PointerEvent) => {
      palm.notePen(e, "move");
      const d = drawing.current;
      if (!d || e.pointerId !== d.pointerId) return;
      swallow(e);
      const added = coalescedEvents(e).map((sample) => at(sample, d.rect));
      d.points = [...d.points, ...added];
      setPoints(d.points);
    };
    const up = (e: PointerEvent) => {
      palm.notePen(e, "up");
      if (isTouch(e)) touchIds.delete(e.pointerId);
      const d = drawing.current;
      if (!d || e.pointerId !== d.pointerId) return;
      swallow(e);
      drawing.current = null;
      setPoints([]);
      if (e.type === "pointercancel") return;
      const pick = getActiveViewport()?.markPick?.(d.points);
      if (pick && addMark(pick, d.points)) drawnFrom.current.set(getMarks().at(-1)!, cameraRef.current);
    };
    // The click that follows a press we took must not select anything either.
    const click = (e: MouseEvent) => {
      if (e.target === canvasOf() && e.button === 0 && !touchIds.size) swallow(e);
    };
    // Capture on the window: before the view's own handlers, whichever element they are on.
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("click", click, true);
      drawing.current = null;
      if (first) first.style.cursor = oldCursor;
    };
  }, [enabled]);

  // Shown while there are marks, drawing or not: where they sit, and (strokes are screen space) a badge on the spot once the camera moves.
  useEffect(() => {
    if (!any && !enabled) return;
    const canvas = getActiveViewport()?.overlay()?.dom ?? null;
    if (canvas) setHost(canvas.parentElement);
    const off = getActiveViewport()?.overlay()?.onCameraChange(() => {
      if (drawing.current) return;
      setCamera(++cameraRef.current);
    });
    return () => off?.();
  }, [any, enabled]);

  if (!host || (!points.length && !any)) return null;
  const asDrawn = (m: Mark) => drawnFrom.current.get(m) === camera;
  return createPortal(
    <svg className="ai-mark" aria-hidden="true">
      {marks.map((m, i) => {
        const pts = strokeNow(m, asDrawn(m));
        const drawn = !!pts?.length;
        const b = badgeAt(m, asDrawn(m)) ?? pts?.[0] ?? null;
        // One mark needs no number: its stroke, or a dot once the stroke is gone.
        const badge = marks.length > 1 || !drawn;
        const anchor = b;
        if (!drawn && !anchor) return null;
        const path = drawn ? pts!.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ") : "";
        return (
          <g
            key={i}
            className={`ai-mark-item${hover === i ? " is-hover" : ""}${m.used ? " is-used" : ""}`}
            onPointerEnter={() => setHover(i)}
            onPointerLeave={(e) => {
              if (!isTouch(e)) setHover((h) => (h === i ? null : h));
            }}
            onPointerDown={(e) => {
              if (isPen(e) || isTouch(e)) setHover((h) => (h === i ? null : i));
            }}
          >
            {drawn && <Stroke points={pts!} closedShape />}
            {/* What the pointer finds: the stroke's line and the badge, never the area inside a loop (the view keeps it). */}
            {drawn && pts!.length > 1 && <polyline className="ai-mark-hit" points={path} />}
            {badge && anchor && (marks.length === 1 ? (
              <circle className="ai-mark-dot" cx={anchor[0]} cy={anchor[1]} r={6} />
            ) : (
              <g className="ai-mark-badge" transform={`translate(${anchor[0].toFixed(1)} ${anchor[1].toFixed(1)})`}>
                <circle r={9} />
                <text textAnchor="middle" dy="0.35em">{i + 1}</text>
              </g>
            ))}
            {hover === i && anchor && (
              <g
                className="ai-mark-del"
                transform={`translate(${(anchor[0] + 14).toFixed(1)} ${(anchor[1] - 14).toFixed(1)})`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setHover(null);
                  removeMark(i);
                }}
              >
                <title>{`Erase ${marks.length > 1 ? `mark ${i + 1}` : "the mark"} (${markSummary(m.pick)})`}</title>
                <circle r={9} />
                <path d="M-3.5,-3.5L3.5,3.5M3.5,-3.5L-3.5,3.5" />
              </g>
            )}
          </g>
        );
      })}
      {points.length > 0 && <Stroke points={points} closedShape={false} />}
    </svg>,
    host,
  );
}
