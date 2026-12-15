import { phrase } from "../../i18n";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import type { IconComponent } from "../icons/types";
import { type DisabledProps, guardInactive, warnUnexplained } from "./inactive";
import { ariaKeyshortcuts, spokenShortcut } from "./Kbd";
import { Tooltip } from "./Tooltip";
import "./IconButton.css";

export interface IconButtonOwnProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label" | "disabled"> {
  /** Required. Becomes the accessible name exactly, and the tooltip's first line. */
  label: string;
  icon: IconComponent;
  /** Shown in the tooltip and announced through aria-keyshortcuts, never in the name. */
  shortcut?: string;
  /** One line under the label in the tooltip. */
  description?: string;
  /** A toggle: sets aria-pressed and the accent look. Leave undefined for plain buttons. */
  pressed?: boolean;
  /** 24, 28 (default) or 32 px; 32 is the toolbar size and gets a 20 px icon. */
  size?: 24 | 28 | 32;
  /** Default "ghost". */
  variant?: "ghost" | "subtle" | "primary" | "danger";
  tooltipSide?: "top" | "bottom" | "left" | "right";
  /** A small count in the corner (comments, notifications). Null or 0 hides it. */
  badge?: number | null;
}

/** `disabled` needs a `disabledReason`, shown in the tooltip under the label. */
export type IconButtonProps = IconButtonOwnProps & DisabledProps;

/**
 * An icon-only button (plan section 2.5). The label is the accessible name
 * and the tooltip; shortcuts and descriptions only ever go to the tooltip
 * and aria attributes, so `getByRole("button", { name: label, exact: true })`
 * holds. Disabled icon buttons stay focusable so the tooltip still says what
 * they are and why they are off.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon: Icon,
    shortcut,
    description,
    pressed,
    size = 28,
    variant = "ghost",
    disabled = false,
    disabledReason,
    tooltipSide = "bottom",
    badge,
    type = "button",
    className,
    onClick,
    onPointerDown,
    onMouseDown,
    onKeyDown,
    ...rest
  },
  ref,
) {
  warnUnexplained("IconButton", label, disabled, disabledReason);
  // Written in English at every call site; shown in the interface language (i18n phrasebook).
  label = phrase(label);
  description = phrase(description);
  disabledReason = phrase(disabledReason);
  const count = badge != null && badge > 0 ? badge : null;
  // The chip may not outgrow the button: two characters on 24 and 28 px, three on 32.
  const cap = size === 32 ? 99 : 9;
  const countText = count == null ? "" : count > cap ? `${cap}+` : String(count);
  // Screen readers get the exact count; only the chip is capped.
  const spokenCount = count == null ? "" : String(count);
  const tipDescription = disabled && disabledReason ? disabledReason : description;
  // The name is already the label; the tooltip adds only what the name lacks.
  const described = [tipDescription, spokenCount, shortcut && !disabled ? spokenShortcut(shortcut) : ""].filter(Boolean).join(". ");
  return (
    <Tooltip
      content={label}
      shortcut={disabled ? undefined : shortcut}
      description={tipDescription}
      side={tooltipSide}
      ariaLabel={described}
    >
      <button
        {...rest}
        ref={ref}
        type={type}
        className={["ui-iconbtn", `ui-iconbtn--${variant}`, `ui-iconbtn--${size}`, className].filter(Boolean).join(" ")}
        aria-label={label}
        // The count is not in the name; while the tooltip is closed this still announces it.
        aria-description={spokenCount || undefined}
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
        aria-keyshortcuts={shortcut ? ariaKeyshortcuts(shortcut) : undefined}
        onClick={guardInactive(disabled, onClick, true)}
        onPointerDown={guardInactive(disabled, onPointerDown)}
        onMouseDown={guardInactive(disabled, onMouseDown)}
        onKeyDown={guardInactive(disabled, onKeyDown)}
      >
        <Icon className="ui-iconbtn-icon" size={size === 32 ? 20 : 16} aria-hidden="true" />
        {countText && (
          <span className="ui-iconbtn-badge" aria-hidden="true">
            {countText}
          </span>
        )}
      </button>
    </Tooltip>
  );
});
