/**
 * ProgressBar. Without `value` it is indeterminate: the 2 px bar that runs
 * under the toolbar during a rebuild (plan section 2.3). With `value` it
 * shows how far along an upload or export is. The label names it for
 * assistive technology, which also gets the percentage.
 */
import { phrase } from "../../i18n";
import type { CSSProperties } from "react";
import { cx } from "./cx";
import "./ProgressBar.css";

export interface ProgressBarProps {
  /** 0 to `max`; leave out for indeterminate. */
  value?: number | null;
  max?: number;
  label: string;
  /** Bar thickness: 2 (default, under toolbars) or 4 (inside cards and dialogs). */
  size?: 2 | 4;
  tone?: "accent" | "success" | "warning" | "danger";
  className?: string;
  style?: CSSProperties;
}

export function ProgressBar({ value, max = 100, label, size = 2, tone = "accent", className, style }: ProgressBarProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof label === "string") label = phrase(label);
  const determinate = value != null && Number.isFinite(value);
  const pct = determinate ? Math.min(100, Math.max(0, (value / (max || 1)) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? max : undefined}
      aria-valuenow={determinate ? value : undefined}
      aria-valuetext={determinate ? `${Math.round(pct)}%` : undefined}
      className={cx("ui-progress", `ui-progress--${size}`, `ui-progress--${tone}`, !determinate && "is-indeterminate", className)}
      style={style}
    >
      <div className="ui-progress-bar" style={determinate ? { transform: `scaleX(${pct / 100})` } : undefined} />
    </div>
  );
}
