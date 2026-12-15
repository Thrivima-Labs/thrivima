/**
 * On/off switch (role="switch") for settings that apply at once, such as
 * "Show grid". Use Checkbox for choices that are submitted with a form.
 * The visible label names the switch and toggles it when clicked.
 */
import { type ButtonHTMLAttributes, forwardRef, type ReactNode, useId } from "react";
import { cx } from "./cx";
import { useFieldControl } from "./Field";
import "./Toggle.css";

export interface ToggleProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "value" | "type" | "role"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Visible label; without one, pass aria-label. */
  label?: ReactNode;
  /** A quieter second line under the label. */
  description?: ReactNode;
  size?: "sm" | "md";
  /** Label before the switch ("start", settings lists) or after it ("end", the default). */
  labelPosition?: "start" | "end";
}

export const Toggle = /* @__PURE__ */ forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  { checked, onCheckedChange, label, description, size = "md", labelPosition = "end", id, disabled, className, onClick, "aria-describedby": describedBy, ...rest },
  ref,
) {
  const auto = useId();
  const f = useFieldControl({ id, describedBy, disabled });
  const controlId = f.id ?? `${auto}switch`;
  const labelId = `${auto}label`;
  const descId = description != null ? `${auto}desc` : undefined;
  const button = (
    <button
      ref={ref}
      type="button"
      role="switch"
      id={controlId}
      aria-checked={checked}
      aria-labelledby={label != null ? labelId : f.labelId}
      aria-describedby={[f.describedBy, descId].filter(Boolean).join(" ") || undefined}
      disabled={f.disabled}
      className={cx("ui-toggle", `ui-toggle--${size}`, label == null && className)}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onCheckedChange(!checked);
      }}
      {...rest}
    >
      <span className="ui-toggle-track" aria-hidden="true">
        <span className="ui-toggle-thumb" />
      </span>
    </button>
  );
  if (label == null) return button;
  return (
    <div className={cx("ui-toggle-row", labelPosition === "start" && "is-label-start", f.disabled && "is-disabled", className)}>
      {button}
      <span className="ui-toggle-text">
        {/* A <label> for the button, so clicking the text flips the switch. */}
        <label className="ui-toggle-label" id={labelId} htmlFor={controlId}>
          {label}
        </label>
        {description != null && (
          <span className="ui-toggle-desc" id={descId}>
            {description}
          </span>
        )}
      </span>
    </div>
  );
});
