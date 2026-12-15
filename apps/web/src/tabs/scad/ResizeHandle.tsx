/**
 * A horizontal splitter (the WAI-ARIA window splitter pattern): drag it, or
 * focus it and use the arrow keys, Home and End; a double-click or Enter
 * puts the default size back. It sits between the model and the console, and
 * between the code and the Customizer in Split mode.
 */
import { useRef, type KeyboardEvent, type PointerEvent } from "react";

export interface ResizeHandleProps {
  /** Names what it resizes: "Console height". */
  label: string;
  value: number;
  min: number;
  max: number;
  /** Size restored by a double-click or Enter. */
  defaultValue: number;
  /** One arrow-key step. */
  step: number;
  /** Units of `value` per CSS pixel the pointer moves. */
  unitsPerPx: () => number;
  /** "top": the resized pane is below the handle and grows as it moves up. */
  edge: "top" | "bottom";
  /** Spoken value, such as "40 %" or "240 px". */
  valueText: string;
  onChange: (value: number) => void;
  className?: string;
}

export const clampSize = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

export function ResizeHandle(p: ResizeHandleProps) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const sign = p.edge === "top" ? -1 : 1;
  const set = (v: number) => p.onChange(Math.round(clampSize(v, p.min, p.max) * 100) / 100);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    drag.current = { y: e.clientY, v: p.value };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) set(d.v + sign * (e.clientY - d.y) * p.unitsPerPx());
  };
  const end = () => (drag.current = null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.shiftKey ? p.step * 4 : p.step;
    const moves: Record<string, () => number> = {
      ArrowUp: () => p.value - sign * by,
      ArrowDown: () => p.value + sign * by,
      Home: () => p.min,
      End: () => p.max,
      Enter: () => p.defaultValue,
    };
    const next = moves[e.key];
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    set(next());
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={p.label}
      aria-valuenow={Math.round(p.value)}
      aria-valuemin={Math.round(p.min)}
      aria-valuemax={Math.round(Math.max(p.min, p.max))}
      aria-valuetext={p.valueText}
      tabIndex={0}
      className={`dt-resize-handle${p.className ? ` ${p.className}` : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => set(p.defaultValue)}
      onKeyDown={onKeyDown}
    />
  );
}
