/**
 * The sketch's status (plan 4.7 M2 task 7, W3), for the Component's status
 * bar: how defined the sketch is (with a mark and words, never colour alone),
 * what the tool wants next, the region count and a quiet "Next step" chip with
 * the top suggestion (UX-C). It keeps class `sketch-status` (plan 4.3).
 */
import { phrase } from "../../i18n";
import type { RankedSuggestion } from "../../ui/commands";
import { StatusDivider, StatusItem, type StatusTone } from "../../ui/components/StatusBar";
import { NextStepChip } from "../../ui/components/Suggestions";
import { plural } from "../../ui/format";
import type { Analysis } from "./scene";

export interface SketchStatusProps {
  analysis: Analysis;
  empty: boolean;
  hint: string;
  regions: number;
  /** "Grid 5 mm" when the host passes the grid's spacing (C3). */
  grid?: string | null;
  /** The best suggestion right now (C4 useNextStep), shown as S0's Next step chip. */
  next: RankedSuggestion | null;
  onDismissNext: () => void;
  onShowConflicts: () => void;
  /** The constraint to drop to clear an over-defined sketch (conflicts.ts conflictCulprit), when one is known. */
  culprit?: { label: string } | null;
  onDropCulprit?: () => void;
  className?: string;
}

/** The definition state in words ("Under-defined · 2 degrees of freedom"). */
export function definitionText(a: Analysis, empty: boolean): { tone: StatusTone; text: string } {
  if (empty) return { tone: "neutral", text: "Empty sketch: choose a tool" };
  switch (a.status) {
    case "conflicting":
      return { tone: "danger", text: `Over-defined · ${plural(Math.max(1, a.unsatisfied.length), "conflict", "conflicts")}` };
    case "fully_constrained":
      return { tone: "success", text: "Fully defined" };
    case "redundant":
      return { tone: "warning", text: `Redundant constraint · ${plural(a.dof, "degree of freedom", "degrees of freedom")}` };
    default:
      return { tone: "accent", text: `Under-defined · ${plural(a.dof, "degree of freedom", "degrees of freedom")}` };
  }
}

export function SketchStatus({ analysis, empty, hint, regions, grid, next, onDismissNext, onShowConflicts, culprit, onDropCulprit, className }: SketchStatusProps) {
  const def = definitionText(analysis, empty);
  return (
    <div className={["sketch-status", analysis.status, className].filter(Boolean).join(" ")}>
      <StatusItem tone={def.tone} live className="sk-status-def">
        {def.text}
      </StatusItem>
      {analysis.status === "conflicting" && (
        <StatusItem onClick={onShowConflicts} title={phrase("Select the first conflicting constraint")} className="sk-status-show">
          {phrase("Show")}
        </StatusItem>
      )}
      {culprit && (analysis.status === "conflicting" || analysis.status === "redundant") && (
        <>
          <StatusItem tone={analysis.status === "conflicting" ? "danger" : "warning"} className="sk-status-culprit" title={phrase("Dropping this constraint clears the problem")}>
            {analysis.status === "conflicting" ? "Conflict" : "Redundant"}: {culprit.label}
          </StatusItem>
          {onDropCulprit && (
            <StatusItem onClick={onDropCulprit} title={`Delete ${culprit.label}. Undo brings it back.`} className="sk-status-drop">
              {phrase("Drop it")}
            </StatusItem>
          )}
        </>
      )}
      <StatusDivider />
      <StatusItem className="sk-status-hint">{hint}</StatusItem>
      {grid && (
        <>
          <StatusDivider />
          <StatusItem muted numeric className="sk-status-grid">
            {grid}
          </StatusItem>
        </>
      )}
      {regions > 0 && (
        <>
          <StatusDivider />
          <StatusItem muted className="sk-status-regions">
            {plural(regions, "region", "regions")}
          </StatusItem>
        </>
      )}
      {next && <NextStepChip suggestion={next} onDismiss={onDismissNext} className="sk-status-next" />}
    </div>
  );
}
