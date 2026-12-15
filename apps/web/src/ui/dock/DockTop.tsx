/**
 * A section stacked at the top of a left dock, above the dock's own content,
 * with a splitter between them (the Document navigator: docs/design/IA.md
 * section 4). Kept generic here so `ui` does not know about the shell: the
 * document page hands its navigator to `StudioNavContext`, `StudioLayout`
 * passes it to its left dock through `DockTopContext`, and `ResizableDock`
 * draws it with `DockStack`.
 *
 * The top section is as tall as its content up to a height the person sets by
 * dragging the splitter (↑/↓ by 16 px, Shift by 64, double-click resets), so a
 * folded navigator is one row and an open one never pushes the feature list
 * off the dock. A dock with nothing of its own (a BOM) gives it the whole height.
 */
import { phrase } from "../../i18n";
import { createContext, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";
import { usePersistentState } from "../lib/persist";

/** The node a document page shows at the top of every studio's left dock; null outside a document. */
export const StudioNavContext = createContext<ReactNode>(null);

/** Set by StudioLayout around its left dock only, so no other dock picks the section up. */
export const DockTopContext = createContext<ReactNode>(null);

const MIN = 96;
const DEFAULT = 280;
const isHeight = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= MIN;

export function DockStack({ top, children }: { top: ReactNode; children: ReactNode }) {
  const [height, setHeight] = usePersistentState<number>("graphicad.dock.top.height", DEFAULT, isHeight);
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; y: number; start: number; h: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const alone = children == null || children === false;
  // Leave the dock's own content at least 120 px.
  const limit = () => Math.max(MIN, (rootRef.current?.clientHeight ?? 800) - 120);
  const clamp = (h: number) => Math.round(Math.min(limit(), Math.max(MIN, h)));

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Start from what is drawn: a short section is shorter than its limit.
    const drawn = rootRef.current?.querySelector<HTMLElement>(".ui-dock-top")?.getBoundingClientRect().height ?? height;
    drag.current = { pointer: e.pointerId, y: e.clientY, start: drawn, h: drawn };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    d.h = clamp(d.start + e.clientY - d.y);
    rootRef.current?.style.setProperty("--ui-dock-top-h", `${d.h}px`);
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    setHeight(d.h);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 64 : 16;
    const next = e.key === "ArrowUp" ? height - step : e.key === "ArrowDown" ? height + step : e.key === "Home" ? MIN : e.key === "End" ? limit() : null;
    if (next == null) return;
    e.preventDefault();
    setHeight(clamp(next));
  };

  return (
    <div ref={rootRef} className={`ui-dock-stack${dragging ? " is-dragging" : ""}`} style={{ "--ui-dock-top-h": `${height}px` } as CSSProperties}>
      <div className={`ui-dock-top${alone ? " is-alone" : ""}`}>{top}</div>
      {!alone && (
        <>
          <div
            className="ui-dock-top-splitter"
            role="separator"
            aria-orientation="horizontal"
            aria-label={phrase("Resize the document list")}
            aria-valuenow={height}
            aria-valuemin={MIN}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => setHeight(DEFAULT)}
          />
          <div className="ui-dock-stack-main">{children}</div>
        </>
      )}
    </div>
  );
}
