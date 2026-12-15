/**
 * StatusDot: a small mark plus its label, for states such as "Live",
 * "Up to date" or "2 errors". Status is never colour alone (plan section 2.6):
 * the label is always rendered (visually hidden with `hideLabel`, for dense
 * rows that show it elsewhere), and each tone has its own shape: a ring for
 * neutral, a dot for accent and success, a triangle for warning, a square for
 * danger and a diamond for merged.
 */
import { phrase } from "../../i18n";
import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import "./StatusDot.css";

export type StatusTone = "neutral" | "accent" | "success" | "warning" | "danger" | "merged";

export interface StatusDotProps extends HTMLAttributes<HTMLSpanElement> {
  tone: StatusTone;
  label: ReactNode;
  hideLabel?: boolean;
  /** A slow halo for work in progress ("Rebuilding", "Connecting"); static under reduced motion. */
  pulse?: boolean;
}

export function StatusDot({ tone, label, hideLabel, pulse, className, ...rest }: StatusDotProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof label === "string") label = phrase(label);
  return (
    <span className={cx("ui-status", `ui-status--${tone}`, pulse && "is-pulse", className)} {...rest}>
      <span className="ui-status-mark" aria-hidden="true" />
      <span className={hideLabel ? "ui-sr-only" : "ui-status-label"}>{label}</span>
    </span>
  );
}

/**
 * The mark alone, for components that render the label themselves right
 * after it (StatusItem). Hidden from assistive technology: the text beside
 * it says the state.
 */
export function StatusMark({ tone, pulse, className }: { tone: StatusTone; pulse?: boolean; className?: string }) {
  return (
    <span className={cx("ui-status", `ui-status--${tone}`, pulse && "is-pulse", className)} aria-hidden="true">
      <span className="ui-status-mark" />
    </span>
  );
}
