/**
 * Field: label, control, error and hint, wired for assistive technology
 * (plan section 2.5). Controls inside it (Input, NumberInput, Textarea,
 * Select, Segmented, Checkbox, Toggle, Slider) read their id,
 * aria-describedby, aria-invalid and aria-required from context; a bare
 * <input>, <select> or <textarea> child is wired by cloning.
 *
 * Required is announced with aria-required, not the native attribute, so the
 * browser never shows its own validation bubble (the redesign removes native
 * pop-ups); the error text comes from the caller after a commit attempt.
 */
import { phrase } from "../../i18n";
import { CircleAlert } from "lucide-react";
import {
  Children, cloneElement, createContext, isValidElement, type ReactElement, type ReactNode,
  useContext, useId, useLayoutEffect, useMemo, useState,
} from "react";
import { cx, ICON_STROKE } from "./cx";
import "./Field.css";

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** Shown with an icon under the control; also sets aria-invalid on it. */
  error?: ReactNode;
  required?: boolean;
  /** The control's id. Defaults to the control's own id prop, else a generated one. */
  htmlFor?: string;
  disabled?: boolean;
  /** "horizontal" puts the label in a fixed column on the left, as in the feature dialog. */
  orientation?: "vertical" | "horizontal";
  /** Right end of the label row: a count, a unit switch, a help link. */
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}

interface FieldContextValue {
  id: string;
  labelId: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
  registerId: (id: string | null) => void;
}

const FieldContext = createContext<FieldContextValue | null>(null);

const NATIVE = new Set(["input", "select", "textarea"]);

export function Field({ label, hint, error, required, htmlFor, disabled, orientation = "vertical", aside, className, children }: FieldProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof label === "string") label = phrase(label);
  if (typeof hint === "string") hint = phrase(hint);
  const auto = useId();
  const [registered, setRegistered] = useState<string | null>(null);
  const id = htmlFor ?? registered ?? `${auto}control`;
  const labelId = `${auto}label`;
  const hasError = error != null && error !== false && error !== "";
  const hasHint = hint != null && hint !== false && hint !== "";
  const errorId = hasError ? `${auto}error` : undefined;
  const hintId = hasHint ? `${auto}hint` : undefined;
  // The error is read first: it is what the user has to act on.
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;
  const ctx = useMemo<FieldContextValue>(
    () => ({ id, labelId, describedBy, invalid: hasError, required: !!required, disabled: !!disabled, registerId: setRegistered }),
    [id, labelId, describedBy, hasError, required, disabled],
  );

  return (
    <div className={cx("ui-field", orientation === "horizontal" && "ui-field--horizontal", hasError && "is-invalid", disabled && "is-disabled", className)}>
      <div className="ui-field-head">
        <label className="ui-field-label" id={labelId} htmlFor={id}>
          {label}
          {required && <span className="ui-field-required" aria-hidden="true">*</span>}
        </label>
        {aside != null && <span className="ui-field-aside">{aside}</span>}
      </div>
      <div className="ui-field-body">
        <FieldContext.Provider value={ctx}>{wireNative(children, ctx)}</FieldContext.Provider>
        {hasError && (
          <p className="ui-field-error" id={errorId}>
            <CircleAlert size={14} {...ICON_STROKE} />
            <span>{typeof error === "string" ? phrase(error) : error}</span>
          </p>
        )}
        {hasHint && <p className="ui-field-hint" id={hintId}>{hint}</p>}
      </div>
    </div>
  );
}

/** Native form elements cannot read context, so a lone one gets the wiring as props. */
function wireNative(children: ReactNode, f: FieldContextValue): ReactNode {
  const only = Children.toArray(children);
  if (only.length !== 1) return children;
  const child = only[0];
  if (!isValidElement(child) || typeof child.type !== "string" || !NATIVE.has(child.type)) return children;
  const p = child.props as Record<string, unknown>;
  return cloneElement(child as ReactElement<Record<string, unknown>>, {
    id: (p.id as string | undefined) ?? f.id,
    "aria-describedby": [p["aria-describedby"], f.describedBy].filter(Boolean).join(" ") || undefined,
    "aria-invalid": p["aria-invalid"] ?? (f.invalid || undefined),
    "aria-required": p["aria-required"] ?? (f.required || undefined),
    disabled: (p.disabled as boolean | undefined) ?? (f.disabled || undefined),
  });
}

export interface FieldControlOptions {
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
}

export interface FieldControl {
  /** The control's id: its own, else the Field's. */
  id: string | undefined;
  /** The Field label's id, for controls a <label for> cannot name (radiogroups, sliders). */
  labelId: string | undefined;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
  inField: boolean;
}

/** For controls built on other elements: merges the control's own props with its Field's. */
export function useFieldControl(own: FieldControlOptions = {}): FieldControl {
  const f = useContext(FieldContext);
  const registerId = f?.registerId;
  // A control with its own id (e2e ids such as #fp-depth) tells its Field, so the label points at it.
  useLayoutEffect(() => {
    if (!registerId || !own.id) return;
    registerId(own.id);
    return () => registerId(null);
  }, [registerId, own.id]);
  return {
    id: own.id ?? f?.id,
    labelId: f?.labelId,
    describedBy: [own.describedBy, f?.describedBy].filter(Boolean).join(" ") || undefined,
    invalid: !!own.invalid || !!f?.invalid,
    required: !!own.required || !!f?.required,
    disabled: !!own.disabled || !!f?.disabled,
    inField: f != null,
  };
}
