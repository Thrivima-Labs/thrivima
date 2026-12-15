/**
 * Badge: a short label or a count. Tones neutral, accent, success, warning,
 * danger and merged; "soft" (tinted, the default) for states such as "Draft"
 * or "Merged", "solid" for counts that must stand out, "outline" for quiet
 * tags. The text says the state; the tone only reinforces it.
 */
import { phrase } from "../../i18n";
import type { HTMLAttributes, ReactNode } from "react";
import type { IconComponent } from "../icons/types";
import { cx, ICON_STROKE } from "./cx";
import "./Badge.css";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger" | "merged";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  variant?: "soft" | "solid" | "outline";
  /** "sm" is the 16 px count chip for rails and tabs; "md" is 20 px. */
  size?: "sm" | "md";
  icon?: IconComponent;
  children: ReactNode;
}

export function Badge({ tone = "neutral", variant = "soft", size = "md", icon: Icon, className, children, ...rest }: BadgeProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof children === "string") children = phrase(children);
  return (
    <span className={cx("ui-badge", `ui-badge--${tone}`, `ui-badge--${variant}`, `ui-badge--${size}`, className)} {...rest}>
      {Icon && <Icon size={size === "sm" ? 10 : 12} {...ICON_STROKE} strokeWidth={2} />}
      {children}
    </span>
  );
}
