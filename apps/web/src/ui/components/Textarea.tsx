/**
 * Multi-line text field in the UI font (CO-18, SH-18), or mono for code.
 * `autoGrow` fits the height to the text, up to `maxRows`, for comment boxes.
 */
import { forwardRef, type TextareaHTMLAttributes, useCallback, useLayoutEffect, useRef } from "react";
import { cx } from "./cx";
import { useFieldControl } from "./Field";
import "./Textarea.css";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  mono?: boolean;
  autoGrow?: boolean;
  /** With autoGrow: the height stops growing (and the text scrolls) past this many rows. */
  maxRows?: number;
}

export const Textarea = /* @__PURE__ */ forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid, mono, autoGrow, maxRows = 12, className, id, disabled, required, rows = 3, "aria-describedby": describedBy, "aria-invalid": ariaInvalid, onInput, ...rest },
  ref,
) {
  const f = useFieldControl({ id, describedBy, invalid: invalid || ariaInvalid === true || ariaInvalid === "true", required, disabled });
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      inner.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref],
  );
  const fit = useCallback(() => {
    const el = inner.current;
    if (!el || !autoGrow) return;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const borders = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const max = line * maxRows + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + borders;
    // "auto" first, so scrollHeight measures the text rather than the current box (and `rows` stays the minimum).
    el.style.height = "auto";
    const want = el.scrollHeight + borders;
    el.style.height = `${Math.min(want, max)}px`;
    el.style.overflowY = want > max ? "auto" : "hidden";
  }, [autoGrow, maxRows]);
  // Controlled value changes (a cleared composer, a loaded draft) refit too, not only typing.
  useLayoutEffect(fit, [fit, rest.value]);
  return (
    <textarea
      ref={setRef}
      id={f.id}
      rows={rows}
      className={cx("ui-textarea", mono && "is-mono", autoGrow && "is-autogrow", f.invalid && "is-invalid", className)}
      disabled={f.disabled}
      aria-invalid={f.invalid || undefined}
      aria-required={f.required || undefined}
      aria-describedby={f.describedBy}
      onInput={(e) => {
        fit();
        onInput?.(e);
      }}
      {...rest}
    />
  );
});
