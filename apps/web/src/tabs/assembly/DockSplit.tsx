/**
 * Two dock sections, one above the other, with a splitter between them (F21:
 * with many instances the Mates list collapsed to 1 px). Each side keeps a
 * minimum height and scrolls inside; the split is remembered. The splitter is
 * a focusable separator: Up/Down move it, Home/End go to the limits.
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { usePersistentState } from "../../ui";

export interface DockSplitProps {
  top: ReactNode;
  bottom: ReactNode;
  persistKey: string;
  /** Share of the height the top takes at first. */
  defaultRatio?: number;
  minTop?: number;
  minBottom?: number;
  label: string;
}

const isRatio = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 1;

export function DockSplit({ top, bottom, persistKey, defaultRatio = 0.55, minTop = 120, minBottom = 168, label }: DockSplitProps) {
  const host = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = usePersistentState<number>(persistKey, defaultRatio, isRatio);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const SPLIT = 8;
  const avail = Math.max(0, height - SPLIT);
  // Too short for both minimums: share what there is.
  const clampTop = (px: number) => (avail < minTop + minBottom ? avail / 2 : Math.min(avail - minBottom, Math.max(minTop, px)));
  const topPx = height ? clampTop(avail * ratio) : undefined;
  const setPx = (px: number) => avail > 0 && setRatio(clampTop(px) / avail);

  const drag = useRef<{ y: number; start: number } | null>(null);
  return (
    <div ref={host} className="dt-split">
      <div className="dt-split-top" style={topPx != null ? { height: topPx } : { flex: `${ratio} 1 0` }}>{top}</div>
      <div className="dt-splitter" role="separator" aria-orientation="horizontal" aria-label={label} tabIndex={0}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}
        onPointerDown={(e) => {
          if (e.button !== 0 || topPx == null) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, start: topPx };
        }}
        onPointerMove={(e) => drag.current && setPx(drag.current.start + e.clientY - drag.current.y)}
        onPointerUp={(e) => {
          drag.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        onKeyDown={(e) => {
          if (topPx == null) return;
          const step = e.shiftKey ? 96 : 24;
          const next = e.key === "ArrowUp" ? topPx - step : e.key === "ArrowDown" ? topPx + step : e.key === "Home" ? 0 : e.key === "End" ? avail : null;
          if (next == null) return;
          e.preventDefault();
          setPx(next);
        }} />
      <div className="dt-split-bottom">{bottom}</div>
    </div>
  );
}
