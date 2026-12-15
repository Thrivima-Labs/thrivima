/**
 * Where tier-1 suggestions show (UX-C): a row of suggested actions (the
 * selection mini-toolbar, an empty state) and a quiet "Next step" chip for the
 * status bar. Both are plain buttons: never modal, never focused on their own,
 * reachable with Tab and dismissible. The context-menu block is
 * `suggestionItems` in contextItems.ts; the palette lists `useSuggestions`.
 */
import { Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSuggestions } from "../commands/react";
import { runSuggestion, type RankedSuggestion } from "../commands/suggest";
import type { CommandContext, Scope } from "../commands/types";
import { Button } from "./Button";
import { cx } from "./cx";
import { IconButton } from "./IconButton";
import { Tooltip } from "./Tooltip";
import "./Suggestions.css";

export interface SuggestedGroupProps {
  suggestions: readonly RankedSuggestion[];
  /**
   * "buttons" (default): labelled buttons, the primary suggestion filled.
   * "icons": icon buttons with the label in the tooltip, for a mini-toolbar.
   */
  variant?: "buttons" | "icons";
  /** The group's accessible name. Default "Suggested". */
  label?: string;
  /** Called after a suggestion ran (close a mini-toolbar, say). */
  onRun?: (s: RankedSuggestion) => void;
  className?: string;
  /** Button height: sm 24 or md 28 (default). */
  size?: "sm" | "md";
}

/** Suggested actions in a row; renders nothing when there are none. */
export function SuggestedGroup({ suggestions, variant = "buttons", label = "Suggested", onRun, className, size = "md" }: SuggestedGroupProps) {
  if (!suggestions.length) return null;
  const run = (s: RankedSuggestion) => {
    if (runSuggestion(s)) onRun?.(s);
  };
  return (
    <div role="group" aria-label={label} className={cx("ui-suggested", `ui-suggested--${variant}`, className)}>
      {suggestions.map((s) =>
        variant === "icons" ? (
          <IconButton
            key={s.id}
            icon={s.icon ?? Sparkles}
            label={s.label}
            shortcut={s.command.shortcut}
            description={s.reason}
            size={size === "sm" ? 24 : 28}
            variant={s.primary ? "primary" : "ghost"}
            className="ui-suggested-item"
            data-command={s.id}
            onClick={() => run(s)}
          />
        ) : (
          <SuggestionButton key={s.id} s={s} size={size} onClick={() => run(s)} />
        ),
      )}
    </div>
  );
}

function SuggestionButton({ s, size, onClick }: { s: RankedSuggestion; size: "sm" | "md"; onClick: () => void }) {
  const button = (
    <Button
      variant={s.primary ? "primary" : "secondary"}
      size={size}
      icon={s.icon}
      shortcut={s.reason ? undefined : s.command.shortcut}
      className="ui-suggested-item"
      data-command={s.id}
      onClick={onClick}
    >
      {s.label}
    </Button>
  );
  // The reason explains the pick without crowding the label.
  return s.reason ? (
    <Tooltip content={s.reason} shortcut={s.command.shortcut} side="top" ariaLabel={s.reason}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}

export interface NextStepChipProps {
  suggestion: RankedSuggestion | null | undefined;
  /** Hides the chip; `useNextStep` keeps it hidden until the context changes. */
  onDismiss?: () => void;
  /** Read before the label. Default "Next step". */
  prefix?: string;
  className?: string;
}

/**
 * A quiet chip for the status bar: "Next step: Extrude". Clicking it runs the
 * suggestion; × dismisses it. It is announced politely when it appears, and
 * renders nothing without a suggestion.
 */
export function NextStepChip({ suggestion: s, onDismiss, prefix = "Next step", className }: NextStepChipProps) {
  if (!s) return null;
  const Icon = s.icon ?? Sparkles;
  return (
    <span className={cx("ui-next-step", className)} data-command={s.id}>
      <Tooltip content={s.reason ?? s.command.description ?? s.label} shortcut={s.command.shortcut} side="top">
        <button type="button" className="ui-next-step-run" onClick={() => runSuggestion(s)}>
          <Icon className="ui-next-step-icon" size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          <span className="ui-next-step-prefix">{prefix}:</span>
          <span className="ui-next-step-label">{s.label}</span>
        </button>
      </Tooltip>
      {onDismiss && <IconButton icon={X} label="Dismiss suggestion" size={24} variant="ghost" className="ui-next-step-dismiss" tooltipSide="top" onClick={onDismiss} />}
    </span>
  );
}

/**
 * The status bar's next step: the best suggestion for `ctx`, until the user
 * dismisses it. A dismissal holds while `key` stays the same (say the
 * selection's refs joined), so the chip comes back for a new selection.
 */
export function useNextStep(scope: Scope, ctx: CommandContext, key: string): { suggestion: RankedSuggestion | null; dismiss: () => void } {
  const [top] = useSuggestions(scope, ctx, 1);
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    if (dismissed != null && dismissed !== key) setDismissed(null);
  }, [key, dismissed]);
  const dismiss = useCallback(() => setDismissed(key), [key]);
  return { suggestion: dismissed === key ? null : (top ?? null), dismiss };
}
