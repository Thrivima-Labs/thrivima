import { phrase } from "../../i18n";
import { LoaderCircle } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import type { IconComponent } from "../icons/types";
import { type DisabledProps, guardInactive, warnUnexplained } from "./inactive";
import { ariaKeyshortcuts, spokenShortcut } from "./Kbd";
import { Tooltip } from "./Tooltip";
import "./Button.css";

/** "danger-subtle" is the quiet destructive button: danger text, no fill (a Discard beside the main action). */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-subtle" | "subtle";
export type ButtonSize = "sm" | "md" | "lg" | "xl";

export interface ButtonOwnProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> {
  /** Default "secondary". */
  variant?: ButtonVariant;
  /** sm 24, md 28 (default), lg 32, xl 36 px. */
  size?: ButtonSize;
  icon?: IconComponent;
  /** Usually ChevronDown on a button that opens a menu. */
  trailingIcon?: IconComponent;
  /** Shows a spinner, keeps the width and ignores clicks; the label stays the accessible name. */
  loading?: boolean;
  /** Shown in the tooltip and announced through aria-keyshortcuts, never in the name. */
  shortcut?: string;
  /** Tooltip placement for the shortcut or disabled reason. Default "bottom". */
  tooltipSide?: "top" | "bottom" | "left" | "right";
}

/**
 * `disabled` needs a `disabledReason`: the button then stays focusable
 * (aria-disabled) with the reason in its tooltip.
 */
export type ButtonProps = ButtonOwnProps & DisabledProps;

/**
 * The text button (plan section 2.5). It is never silently disabled: with
 * `disabled` it takes a `disabledReason`, stays focusable and shows the reason
 * in its tooltip. (A caller that gets round the types gets a natively disabled
 * button and, in dev builds, a console warning.)
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    icon: Icon,
    trailingIcon: Trailing,
    loading = false,
    disabled = false,
    disabledReason,
    shortcut,
    tooltipSide = "bottom",
    type = "button",
    className,
    children,
    onClick,
    onPointerDown,
    onMouseDown,
    onKeyDown,
    ...rest
  },
  ref,
) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof children === "string") children = phrase(children);
  disabledReason = phrase(disabledReason);
  warnUnexplained("Button", typeof children === "string" ? children : rest["aria-label"], disabled, disabledReason);
  const explained = disabled && !!disabledReason;
  const inactive = explained || loading;
  const button = (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={["ui-btn", `ui-btn--${variant}`, `ui-btn--${size}`, className].filter(Boolean).join(" ")}
      disabled={disabled && !explained}
      aria-disabled={explained || undefined}
      aria-busy={loading || undefined}
      aria-keyshortcuts={shortcut ? ariaKeyshortcuts(shortcut) : rest["aria-keyshortcuts"]}
      onClick={guardInactive(inactive, onClick, true)}
      onPointerDown={guardInactive(inactive, onPointerDown)}
      onMouseDown={guardInactive(inactive, onMouseDown)}
      onKeyDown={guardInactive(inactive, onKeyDown)}
    >
      {loading && (
        <span className="ui-btn-spinner" aria-hidden="true">
          <LoaderCircle size={16} />
        </span>
      )}
      <span className="ui-btn-content">
        {Icon && <Icon className="ui-btn-icon" size={16} aria-hidden="true" />}
        {children != null && children !== false && <span className="ui-btn-label">{children}</span>}
        {Trailing && <Trailing className="ui-btn-trailing" size={16} aria-hidden="true" />}
      </span>
    </button>
  );
  if (explained) {
    return (
      <Tooltip content={disabledReason} side={tooltipSide}>
        {button}
      </Tooltip>
    );
  }
  if (shortcut && !disabled) {
    const label = typeof children === "string" ? children : undefined;
    return (
      <Tooltip content={label} shortcut={shortcut} side={tooltipSide} ariaLabel={spokenShortcut(shortcut)}>
        {button}
      </Tooltip>
    );
  }
  return button;
});
