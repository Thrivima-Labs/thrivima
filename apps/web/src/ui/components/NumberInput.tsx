/**
 * Numeric field (plan section 2.5): ↑/↓ step by 1, Shift by 10, Alt by 0.1
 * (PageUp/PageDown by 10), with tabular numerals and an optional unit.
 *
 * Value and unit always read together, as in "10 mm" and "0°": a number from
 * the caller is shown with its unit, and an edited plain number gets the unit
 * when it is committed ("010" becomes "10 mm"). While a plain number is being
 * typed the unit is drawn quietly right after it, where the typed unit would
 * go, so nothing jumps when the user types the unit too.
 *
 * It is a text field, not <input type="number">, so it also holds expressions
 * ("width / 2", "1 in") for callers that evaluate them; arrows only step plain
 * numbers. `value` may be a number or the caller's text. `onChange` reports the
 * text on every edit with its number (null when the text is not a plain
 * number); `onCommit` fires on Enter and on blur, only when the text changed
 * since the field was focused (or last committed), so saving on commit never
 * writes a no-op.
 *
 * Keys follow the interaction contract (plan section 2.6): Enter commits the
 * field and keeps propagating so a dialog commits too; Esc first reverts a
 * field that changed since it was focused, and only an unchanged field lets
 * Esc through to cancel the dialog.
 */
import { type FocusEvent, forwardRef, type KeyboardEvent, useRef, useState } from "react";
import { cx } from "./cx";
import { ESCAPE_OWNER_ATTR, escapeLeftToField } from "./escapeOwner";
import { Input, type InputProps } from "./Input";
import { formatNumber, hasOwnUnit, isTightUnit, parseNumber, stepText, tidyNumberText, withUnit } from "./number";
import "./NumberInput.css";

export interface NumberInputProps extends Omit<InputProps, "value" | "defaultValue" | "onChange" | "type" | "step" | "min" | "max"> {
  value: number | string;
  onChange: (text: string, value: number | null) => void;
  onCommit?: (text: string, value: number | null) => void;
  /** Base step for the arrow keys (default 1). */
  step?: number;
  min?: number;
  max?: number;
  /** Shown after the number ("mm", "°") and accepted when typed. */
  unit?: string;
  integer?: boolean;
  /** Most decimals shown for numeric values and kept by stepping (default 6). */
  precision?: number;
}

export const NumberInput = /* @__PURE__ */ forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  { value, onChange, onCommit, step, min, max, unit, integer, precision = 6, suffix, className, inputClassName, onKeyDown, onFocus, onBlur, readOnly, disabled, ...rest },
  ref,
) {
  const toText = (v: number | string) => (typeof v === "number" ? withUnit(formatNumber(v, precision), unit) : v);
  const [text, setText] = useState(() => toText(value));
  // Follow outside changes without clobbering what is being typed: "1." still means 1.
  const [seen, setSeen] = useState(value);
  if (!Object.is(seen, value)) {
    setSeen(value);
    const same = typeof value === "number" ? parseNumber(text, unit) === value : value === text;
    if (!same) setText(toText(value));
  }
  const atFocus = useRef(text);

  const emit = (t: string) => {
    setText(t);
    onChange(t, parseNumber(t, unit));
  };

  const commit = () => {
    if (text === atFocus.current) return;
    const t = tidyNumberText(text, unit, precision);
    if (t !== text) emit(t);
    // Retyping the same value in another form is not a change.
    if (t === atFocus.current) return;
    atFocus.current = t;
    onCommit?.(t, parseNumber(t, unit));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    // A dialog that stepped aside for this Esc prevented it; the revert below is still ours.
    if ((e.defaultPrevented && !escapeLeftToField(e.nativeEvent)) || readOnly || disabled || e.nativeEvent.isComposing) return;
    const up = e.key === "ArrowUp" || e.key === "PageUp";
    const down = e.key === "ArrowDown" || e.key === "PageDown";
    if (up || down) {
      const page = e.key === "PageUp" || e.key === "PageDown";
      const next = stepText(text, up ? 1 : -1, page ? { shiftKey: true } : e, { step, min, max, integer, precision, unit });
      // An expression is not stepped; the caret moves as usual.
      if (next === null) return;
      e.preventDefault();
      if (next !== text) emit(next);
      return;
    }
    if (e.key === "Enter") {
      commit();
      return;
    }
    if (e.key === "Escape" && text !== atFocus.current) {
      e.preventDefault();
      e.stopPropagation();
      emit(atFocus.current);
    }
  };

  const handleFocus = (e: FocusEvent<HTMLInputElement>) => {
    atFocus.current = text;
    onFocus?.(e);
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    commit();
    onBlur?.(e);
  };

  const parsed = parseNumber(text, unit);
  const showUnit = !!unit && !hasOwnUnit(text);
  const valueText = text.trim() === "" ? undefined : showUnit ? withUnit(text.trim(), unit) : text.trim();

  return (
    <Input
      ref={ref}
      {...rest}
      readOnly={readOnly}
      disabled={disabled}
      className={cx("ui-number", className)}
      inputClassName={inputClassName}
      // The input is exactly as wide as its text (a hidden copy sizes its grid cell), so the unit follows the number.
      renderField={(field) => (
        <span className="ui-number-field">
          <span className="ui-number-fit" data-value={text || rest.placeholder || ""}>
            {field}
          </span>
          {showUnit && (
            <span className={cx("ui-number-unit", isTightUnit(unit) && "is-tight")} aria-hidden="true">
              {unit}
            </span>
          )}
        </span>
      )}
      suffix={suffix}
      value={text}
      onChange={(e) => emit(e.target.value)}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
      role="spinbutton"
      // Esc reverts an edit before the dialog around the field closes.
      {...{ [ESCAPE_OWNER_ATTR]: text !== atFocus.current ? "" : undefined }}
      aria-valuenow={parsed ?? undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={valueText}
      autoComplete="off"
      spellCheck={false}
      // Phones: the decimal keyboard (a text field, so expressions still fit; NumericKeypad adds operators and units).
      inputMode={rest.inputMode ?? "decimal"}
    />
  );
});
