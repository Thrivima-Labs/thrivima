/**
 * One value typed at the geometry: the dimension editor (class `dim-editor`,
 * part of the e2e contract) and the fillet radius box. Enter applies, Esc
 * cancels in one step: a pending dimension or fillet is the tool's current
 * step, which Esc backs out of before anything else (plan section 2.6).
 */
import { phrase } from "../../i18n";
import { Check, X } from "lucide-react";
import type { KeyboardEvent, ReactNode, Ref } from "react";
import { Button } from "../../ui/components/Button";
import { IconButton } from "../../ui/components/IconButton";
import { NumberInput } from "../../ui/components/NumberInput";
import type { OverlayContext } from "../../viewport/types";
import { CanvasIsland } from "./CanvasIsland";
import type { DimExprInfo } from "./dimExpr";
import type { Frame } from "./sketchModel";

export interface ValueIslandProps {
  ctx: OverlayContext;
  frame: Frame;
  at: [number, number];
  placement: "below" | [number, number];
  className: string;
  /** What is being set: "Length", "Fillet radius". Also the field's name. */
  caption: string;
  text: string;
  /** Shown after a plain number, and accepted when typed ("mm", "°"). */
  unit: string;
  /** Why the value cannot be applied; the field turns red. */
  error?: string | null;
  /** One line under the field when there is no error. */
  hint: string;
  onChange: (text: string) => void;
  onApply: () => void;
  onCancel: () => void;
  /** The field, for callers that move focus back to it (after a drag). */
  inputRef?: Ref<HTMLInputElement>;
  /** A second way to apply, shown with the error: "Keep anyway" for a value the sketch can't reach (M3 task 11). */
  action?: { label: string; run: () => void };
  /** What the typed expression evaluates to and which variables drive it (dimExpr.ts); the dimension editor only. */
  expression?: DimExprInfo | null;
  /** A variable picked from the completions: the caller puts it in the text. */
  onPickVariable?: (name: string) => void;
  /** An option of the step under the field (the fillet's Trim to blend). */
  extra?: ReactNode;
  /** Tab in the field, when nothing completes there: true when the caller took it (the chamfer's second value). */
  onTab?: (shift: boolean) => boolean;
}

export function ValueIsland({ ctx, frame, at, placement, className, caption, text, unit, error, hint, onChange, onApply, onCancel, inputRef, action, expression, onPickVariable, extra, onTab }: ValueIslandProps) {
  const completions = expression?.suggestions ?? [];
  // The island focuses the field (with the measured value selected, so typing
  // replaces it) when it opens, and gives focus back when it closes.
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onApply();
    } else if (e.key === "Escape") {
      // Before NumberInput's own revert: one Esc backs out of the whole step.
      e.preventDefault();
      onCancel();
    } else if (e.key === "Tab" && !e.shiftKey && completions.length && onPickVariable) {
      // Tab completes the variable being typed, as code editors do.
      e.preventDefault();
      onPickVariable(completions[0].name);
    } else if (e.key === "Tab" && onTab?.(e.shiftKey)) e.preventDefault();
  };
  const driven = expression?.vars ?? [];

  const setRefs = (el: HTMLInputElement | null) => {
    if (typeof inputRef === "function") inputRef(el);
    else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = el;
  };

  return (
    <CanvasIsland ctx={ctx} frame={frame} at={at} placement={placement} className={className} label={caption} onEscape={onCancel}>
      <div className="sk-island-caption" aria-hidden="true">
        {caption}
      </div>
      <div className="sk-island-row">
        <NumberInput
          ref={setRefs}
          size={28}
          aria-label={caption}
          value={text}
          // An expression carries its own units; a trailing "mm" would read as part of it.
          unit={expression?.evaluated || expression?.vars.length ? "" : unit}
          invalid={!!error}
          onChange={(t) => onChange(t)}
          onKeyDown={onKeyDown}
          className="sk-island-field"
        />
        <IconButton label="Apply" icon={Check} size={28} variant="primary" shortcut="Enter" onClick={onApply} disabled={!!error} disabledReason={error ?? "Enter a valid value first"} />
        <IconButton label="Cancel" icon={X} size={28} shortcut="Escape" onClick={onCancel} />
      </div>
      {error ? (
        <div className="sk-island-error-row">
          <p className="sk-island-error" role="alert">
            {error}
          </p>
          {action && (
            <Button size="sm" variant="ghost" className="sk-island-action" onClick={action.run}>
              {action.label}
            </Button>
          )}
        </div>
      ) : driven.length || expression?.evaluated ? (
        <p className="sk-island-expr" aria-live="polite">
          {driven.length > 0 && (
            <span className="sk-island-driven" title={`Driven by the variable${driven.length > 1 ? "s" : ""} ${driven.join(", ")}`}>
              {/* check-ui-allow glyph-icon: Σ is the variable mark the plan names (M3 task 10), text, not an icon */}
              <span className="sk-island-sigma" aria-hidden="true">Σ</span>
              <span className="ui-sr-only">{phrase("Driven by")} </span>
              {driven.map((v) => `#${v}`).join(" ")}
            </span>
          )}
          {expression?.evaluated && <span className="sk-island-value num">{expression.evaluated}</span>}
        </p>
      ) : (
        <p className="sk-island-hint">{hint}</p>
      )}
      {completions.length > 0 && onPickVariable && (
        <div className="sk-island-vars" role="group" aria-label={phrase("Variables: Tab inserts the first")}>
          {completions.map((v, i) => (
            <Button key={v.name} size="sm" variant="ghost" className={`sk-island-var${i === 0 ? " is-first" : ""}`} onClick={() => onPickVariable(v.name)} title={`Insert #${v.name}${i === 0 ? " (Tab)" : ""}`}>
              <span className="sk-island-var-name">#{v.name}</span>
              <span className="sk-island-var-value num">{v.value}</span>
            </Button>
          ))}
        </div>
      )}
      {extra}
    </CanvasIsland>
  );
}
