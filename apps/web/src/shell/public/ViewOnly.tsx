/**
 * What the published and view-only pages add on a phone: the one thing a visitor can do next, in sight under the header
 * (which says "View only" itself) and not behind the three dots. The design keeps the rest of the screen.
 */
import { type ReactNode, useEffect } from "react";
import { FolderOpen, RotateCw, TriangleAlert } from "lucide-react";
import { phrase } from "../../i18n";
import { Button, EmptyState } from "../../ui";
import { ShellPage } from "../NotFound";
import type { AppPrefs } from "../prefs";
import "./public.css";

/** `note` and `action` in English; shown in the interface language. Without an `action` there is only the note. */
export function ViewOnlyMain({ note, action, busy, problem, onAction, children }: { note: string; action?: string; busy?: boolean; problem?: string | null; onAction?: () => void; children: ReactNode }) {
  return (
    <div className="sh-viewonly">
      <div className="sh-viewonly-bar">
        <p className="sh-viewonly-note">{phrase(note)}</p>
        {action && (
          <Button variant="primary" size="lg" loading={busy} onClick={onAction} className="sh-viewonly-go">
            {phrase(action)}
          </Button>
        )}
      </div>
      {problem && (
        <p className="sh-viewonly-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="sh-viewonly-body">{children}</div>
    </div>
  );
}

/** The design did not arrive: what to do about it, not what the server said. The status goes to the console for whoever is asked to help. */
export function DesignDidNotOpen({ detail, onRetry, go, prefs }: { detail: string; onRetry: () => void; go: (p: string) => void; prefs: AppPrefs }) {
  useEffect(() => console.warn("The design did not open:", detail), [detail]);
  return (
    <ShellPage prefs={prefs}>
      <EmptyState
        className="sh-notfound"
        icon={TriangleAlert}
        title={phrase("This design didn't open")}
        description={phrase("Check your internet, then try again.")}
        primary={{ label: "Try again", icon: RotateCw, onClick: onRetry }}
        secondary={{ label: "Go to Thrivima", icon: FolderOpen, onClick: () => go("") }}
      />
    </ShellPage>
  );
}
