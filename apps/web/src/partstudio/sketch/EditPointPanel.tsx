/**
 * Edit point (R5F-11): a selected point's X and Y from the sketch origin,
 * typed as numbers or expressions (`#l_upper - 4.95`). Applying holds the
 * point there with driving dimensions, horizontal and vertical distances from
 * the origin, so it follows the variables. Modelled on Fusion 360's sketch
 * point coordinates and SolidWorks' Point PropertyManager. Class
 * `sk-point-editor` (e2e).
 */
import { phrase } from "../../i18n";
import { Check, X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { IconButton } from "../../ui/components/IconButton";
import { NumberInput } from "../../ui/components/NumberInput";
import type { OverlayContext } from "../../viewport/types";
import { CanvasIsland } from "./CanvasIsland";
import type { Frame } from "./sketchModel";

export interface PointEdit {
  id: string;
  x: string;
  y: string;
  /** Which field the error is about, and why. */
  error?: { field: "x" | "y" | "both"; text: string } | null;
}

export interface EditPointPanelProps {
  ctx: OverlayContext;
  frame: Frame;
  at: [number, number];
  /** "Point (12.00, −4.00)", "Corner of Line 3": what is being placed. */
  title: string;
  edit: PointEdit;
  unit: string;
  onChange(edit: PointEdit): void;
  onApply(): void;
  onCancel(): void;
}

export function EditPointPanel({ ctx, frame, at, title, edit, unit, onChange, onApply, onCancel }: EditPointPanelProps) {
  const xRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    xRef.current?.focus({ preventScroll: true });
    xRef.current?.select();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onApply();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };
  const bad = (f: "x" | "y") => !!edit.error && (edit.error.field === f || edit.error.field === "both");
  return (
    <CanvasIsland ctx={ctx} frame={frame} at={at} placement={[1, 1]} className="sk-point-editor" label={`Edit point: ${title}`} onEscape={onCancel}>
      <div className="sk-island-caption">Edit point · {title}</div>
      {(["x", "y"] as const).map((f) => (
        <div key={f} className="sk-island-row">
          <label className="sk-point-axis" htmlFor={`sk-point-${f}`}>
            {f.toUpperCase()}
          </label>
          <NumberInput
            ref={f === "x" ? xRef : undefined}
            id={`sk-point-${f}`}
            size={28}
            aria-label={`${f.toUpperCase()} from the origin`}
            value={edit[f]}
            unit={/[#a-z]/i.test(edit[f]) ? "" : unit}
            invalid={bad(f)}
            onChange={(t) => onChange({ ...edit, [f]: t, error: null })}
            onKeyDown={onKeyDown}
            className="sk-island-field"
          />
        </div>
      ))}
      <div className="sk-island-row sk-point-actions">
        <IconButton label="Apply" icon={Check} size={28} variant="primary" shortcut="Enter" onClick={onApply} disabled={!!edit.error} disabledReason={edit.error?.text ?? "Enter valid values first"} />
        <IconButton label="Cancel" icon={X} size={28} shortcut="Escape" onClick={onCancel} />
      </div>
      {edit.error ? (
        <p className="sk-island-error" role="alert">
          {edit.error.text}
        </p>
      ) : (
        <p className="sk-island-hint">{phrase("From the sketch origin · numbers or #variables · Enter applies")}</p>
      )}
    </CanvasIsland>
  );
}
