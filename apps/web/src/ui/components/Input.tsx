/**
 * Single-line text field, 24, 28 or 32 px high, with prefix and suffix slots
 * (an icon, a unit). The wrapper draws the border and the focus ring so the
 * slots sit inside the field; the forwarded ref is the <input>.
 *
 * `className` and `style` style the wrapper (width, layout); every other prop,
 * including `id`, goes to the <input>. `inputClassName` styles the <input>
 * itself, for callers that keep an e2e class on it.
 */
import { forwardRef, type InputHTMLAttributes, type MouseEvent, type ReactElement, type ReactNode, useCallback, useRef } from "react";
import { cx } from "./cx";
import { useFieldControl } from "./Field";
import "./Input.css";

export type ControlSize = 24 | 28 | 32;

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  size?: ControlSize;
  prefix?: ReactNode;
  suffix?: ReactNode;
  invalid?: boolean;
  inputClassName?: string;
  /** Wraps the <input> inside the field, between prefix and suffix (NumberInput sizes it to its text so the unit follows the number). */
  renderField?: (field: ReactElement) => ReactNode;
}

export const Input = /* @__PURE__ */ forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    size = 28, prefix, suffix, invalid, className, inputClassName, renderField, style, id, disabled, required, readOnly, type = "text",
    "aria-describedby": describedBy, "aria-invalid": ariaInvalid, ...rest
  },
  ref,
) {
  const f = useFieldControl({ id, describedBy, invalid: invalid || ariaInvalid === true || ariaInvalid === "true", required, disabled });
  const inner = useRef<HTMLInputElement | null>(null);
  const setRef = useCallback(
    (el: HTMLInputElement | null) => {
      inner.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref],
  );
  // A press on the padding or on a prefix/suffix label focuses the field, as a click inside a native field would,
  // with the caret at the end nearest the press.
  const onMouseDown = (e: MouseEvent<HTMLSpanElement>) => {
    const t = e.target as HTMLElement;
    const el = inner.current;
    if (!el || t === el || t.closest("button, a, input, select, textarea, [tabindex]")) return;
    e.preventDefault();
    el.focus();
    const r = el.getBoundingClientRect();
    const at = e.clientX >= r.right ? el.value.length : e.clientX <= r.left ? 0 : null;
    try {
      if (at !== null) el.setSelectionRange(at, at);
    } catch {
      // email and number inputs have no selection API.
    }
  };
  const field = (
    <input
      ref={setRef}
      id={f.id}
      type={type}
      className={cx("ui-input-field", inputClassName)}
      disabled={f.disabled}
      readOnly={readOnly}
      aria-invalid={f.invalid || undefined}
      aria-required={f.required || undefined}
      aria-describedby={f.describedBy}
      {...rest}
    />
  );
  return (
    <span
      className={cx("ui-input", `ui-input--${size}`, f.invalid && "is-invalid", f.disabled && "is-disabled", readOnly && "is-readonly", className)}
      style={style}
      onMouseDown={onMouseDown}
    >
      {prefix != null && prefix !== false && <span className="ui-input-affix ui-input-prefix">{prefix}</span>}
      {renderField ? renderField(field) : field}
      {suffix != null && suffix !== false && <span className="ui-input-affix ui-input-suffix">{suffix}</span>}
    </span>
  );
});
