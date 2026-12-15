/**
 * EmptyState: what an empty canvas, panel or list shows instead of blank
 * space, and how to fill it (plan section 2.6: "every empty state teaches the
 * next step"). Centred with flex: 1 in its container, never 100vh.
 */
import { phrase } from "../../i18n";
import type { ReactNode } from "react";
import type { IconComponent } from "../icons/types";
import { Button } from "./Button";
import { cx, ICON_STROKE } from "./cx";
import "./EmptyState.css";

export interface EmptyStateAction {
  label: string;
  onClick: () => void;
  icon?: IconComponent;
}

export interface EmptyStateProps {
  icon?: IconComponent;
  title: string;
  /** One sentence. */
  description?: ReactNode;
  primary?: EmptyStateAction;
  secondary?: EmptyStateAction;
  /** "sm" for panels and lists, "md" (default) for the canvas and pages. */
  size?: "sm" | "md";
  /** Extra content under the description, such as a list of shortcuts. */
  children?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, primary, secondary, size = "md", children, className }: EmptyStateProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof title === "string") title = phrase(title);
  if (typeof description === "string") description = phrase(description);
  return (
    <div className={cx("ui-empty", `ui-empty--${size}`, className)}>
      {Icon && (
        <span className="ui-empty-icon" aria-hidden="true">
          <Icon size={24} {...ICON_STROKE} />
        </span>
      )}
      <div className="ui-empty-text">
        <p className="ui-empty-title">{title}</p>
        {description != null && <p className="ui-empty-desc">{description}</p>}
      </div>
      {children}
      {(primary || secondary) && (
        <div className="ui-empty-actions">
          {primary && (
            <Button variant="primary" size={size === "sm" ? "sm" : "md"} icon={primary.icon} onClick={primary.onClick}>
              {primary.label}
            </Button>
          )}
          {secondary && (
            <Button variant={primary ? "ghost" : "secondary"} size={size === "sm" ? "sm" : "md"} icon={secondary.icon} onClick={secondary.onClick}>
              {secondary.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
