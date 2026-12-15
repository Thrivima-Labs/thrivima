/**
 * Spinner for short waits inside a control or a row. Longer work gets a
 * ProgressBar, and loading content gets a Skeleton. With a label it is a
 * polite status ("Loading"); with label="" it is decoration and hidden.
 */
import { phrase } from "../../i18n";
import { cx } from "./cx";
import "./Spinner.css";

export interface SpinnerProps {
  size?: 12 | 16 | 20 | 24 | 32;
  label?: string;
  className?: string;
}

export function Spinner({ size = 16, label = "Loading", className }: SpinnerProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  label = phrase(label);
  const svg = (
    <svg className="ui-spinner-svg" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle className="ui-spinner-track" cx="12" cy="12" r="9" fill="none" strokeWidth="2.5" />
      <circle className="ui-spinner-arc" cx="12" cy="12" r="9" fill="none" strokeWidth="2.5" strokeLinecap="round" pathLength="100" />
    </svg>
  );
  if (!label) return <span className={cx("ui-spinner", className)} aria-hidden="true">{svg}</span>;
  return (
    <span className={cx("ui-spinner", className)} role="status">
      {svg}
      <span className="ui-sr-only">{label}</span>
    </span>
  );
}
