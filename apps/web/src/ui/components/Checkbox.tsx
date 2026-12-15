/**
 * Checkbox: a native <input type="checkbox"> drawn as a 16 px box in a 24 px
 * row, with its label beside it. `checked="mixed"` shows the indeterminate
 * state (a select-all over a partly selected list). Use Toggle for settings
 * that apply at once.
 */
import { phrase } from "../../i18n";
import { Check, Minus } from "lucide-react";
import { forwardRef, type InputHTMLAttributes, type ReactNode, useCallback, useId, useLayoutEffect, useRef } from "react";
import { cx, ICON_STROKE } from "./cx";
import { useFieldControl } from "./Field";
import "./Checkbox.css";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "checked" | "defaultChecked" | "onChange" | "size"> {
  checked: boolean | "mixed";
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  /** A quieter second line under the label. */
  description?: ReactNode;
  /** Keeps the label for screen readers only (a select-all in a table header). */
  hideLabel?: boolean;
  invalid?: boolean;
}

export const Checkbox = /* @__PURE__ */ forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { checked, onCheckedChange, label, description, hideLabel, invalid, id, disabled, required, className, "aria-describedby": describedBy, ...rest },
  ref,
) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof label === "string") label = phrase(label);
  if (typeof description === "string") description = phrase(description);
  const f = useFieldControl({ id, describedBy, invalid, required, disabled });
  const inner = useRef<HTMLInputElement | null>(null);
  const setRef = useCallback(
    (el: HTMLInputElement | null) => {
      inner.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref],
  );
  // "mixed" exists only as a DOM property; there is no attribute for it.
  useLayoutEffect(() => {
    if (inner.current) inner.current.indeterminate = checked === "mixed";
  }, [checked]);
  // The label element makes the whole row clickable; the name comes from the label text alone, not the description.
  const auto = useId();
  const labelId = `${auto}label`;
  const descId = description != null ? `${auto}desc` : undefined;
  return (
    <label className={cx("ui-checkbox", f.disabled && "is-disabled", f.invalid && "is-invalid", hideLabel && "is-label-hidden", className)}>
      <span className="ui-checkbox-box">
        <input
          ref={setRef}
          type="checkbox"
          id={f.id}
          className="ui-checkbox-input"
          checked={checked === true}
          disabled={f.disabled}
          aria-labelledby={labelId}
          aria-invalid={f.invalid || undefined}
          aria-required={f.required || undefined}
          aria-describedby={[f.describedBy, descId].filter(Boolean).join(" ") || undefined}
          onChange={(e) => onCheckedChange(e.target.checked)}
          {...rest}
        />
        {checked === "mixed" ? (
          <Minus className="ui-checkbox-mark" size={12} strokeWidth={2.5} absoluteStrokeWidth aria-hidden focusable={false} />
        ) : (
          <Check className="ui-checkbox-mark" size={12} {...ICON_STROKE} strokeWidth={2.5} />
        )}
      </span>
      <span className={cx("ui-checkbox-text", hideLabel && "ui-sr-only")}>
        <span className="ui-checkbox-label" id={labelId}>
          {label}
        </span>
        {description != null && (
          <span className="ui-checkbox-desc" id={descId}>
            {description}
          </span>
        )}
      </span>
    </label>
  );
});
