/**
 * The constraint bar (plan 4.7 M2 task 8): a small toolbar beside the
 * selection with only what applies to it, suggestions first (UX-C), then
 * Construction and Delete. It never covers the selection: it sits above it,
 * or below when there is no room.
 */
import { phrase } from "../../i18n";
import { Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconButton } from "../../ui/components/IconButton";
import type { IconComponent } from "../../ui/icons/types";

export interface BarAction {
  id: string;
  label: string;
  icon: IconComponent;
  description?: string;
  /** Suggested: drawn with the accent. */
  suggested?: boolean;
  pressed?: boolean;
  run: () => void;
}

export interface ConstraintBarProps {
  /** The selection's box on screen, in canvas pixels. */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** The canvas size. */
  width: number;
  height: number;
  actions: BarAction[];
  onDelete: () => void;
}

const GAP = 10;
const MARGIN = 8;

export function ConstraintBar({ box, width, height, actions, onDelete }: ConstraintBarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (Math.abs(r.width - size.w) > 0.5 || Math.abs(r.height - size.h) > 0.5) setSize({ w: r.width, h: r.height });
  });
  let top = box.y0 - GAP - size.h;
  if (top < MARGIN) top = box.y1 + GAP;
  if (top + size.h > height - MARGIN) top = Math.max(MARGIN, box.y0 - GAP - size.h);
  const left = Math.max(MARGIN, Math.min((box.x0 + box.x1) / 2 - size.w / 2, width - MARGIN - size.w));

  // Arrow keys move between the buttons, as in any toolbar.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    buttons[(i + (e.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  };

  return (
    <div
      ref={ref}
      className="sk-constraint-bar"
      role="toolbar"
      aria-label={phrase("Constraints")}
      style={{ left, top, visibility: size.w ? "visible" : "hidden" }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {actions.map((a) => (
        <IconButton
          key={a.id}
          label={a.label}
          icon={a.icon}
          size={28}
          description={a.description}
          pressed={a.pressed}
          className={a.suggested ? "sk-bar-suggested" : undefined}
          onClick={a.run}
        />
      ))}
      <span className="sk-bar-sep" aria-hidden="true" />
      <IconButton label="Delete" icon={Trash2} size={28} shortcut="Delete" onClick={onDelete} />
    </div>
  );
}
