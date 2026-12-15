/**
 * Radio cards (requested by S6; also the mate type list, UX-F): a group of
 * native radios drawn as bordered rows or tiles, each with its radio mark, an
 * optional glyph, a label, a one-line description and a right-aligned value.
 * Native radios give the keyboard model for free: one Tab stop, arrow keys
 * move and choose. The chosen card is tinted, outlined in the accent and its
 * mark filled, so the state never rests on colour alone. A disabled option
 * says why in place of its description.
 */
import { useId, type ReactNode } from "react";
import type { IconComponent } from "../icons/types";
import { cx } from "./cx";
import "./RadioCards.css";

export interface RadioCardOption<V extends string = string> {
  value: V;
  label: string;
  /** One line under the label: "Rotate about the axis". */
  description?: string;
  icon?: IconComponent;
  /** Right-aligned and tabular: "55 mm", "2 DOF". */
  meta?: ReactNode;
  disabled?: boolean;
  /** Shown instead of the description while the option is disabled. */
  disabledReason?: string;
  /** Extra attributes for the radio (e2e hooks): `{ "data-kind": "revolute" }`. */
  data?: Record<`data-${string}`, string>;
}

export interface RadioCardsProps<V extends string = string> {
  /** The group's legend: "Mate type", "Keep". */
  label: string;
  /** Keep the legend for assistive tech only (a dialog row already says it). */
  hideLabel?: boolean;
  options: readonly RadioCardOption<V>[];
  /** The chosen value; null when none is chosen yet. */
  value: V | null;
  onValueChange: (value: V) => void;
  /** "list" (default): full-width rows. "grid": tiles in `columns` columns, for many short choices. */
  layout?: "list" | "grid";
  columns?: 2 | 3;
  /** The radios' shared name; default a unique id. */
  name?: string;
  className?: string;
}

export function RadioCards<V extends string = string>({ label, hideLabel, options, value, onValueChange, layout = "list", columns = 2, name, className }: RadioCardsProps<V>) {
  const id = useId();
  const group = name ?? `ui-radio-${id}`;
  return (
    <fieldset className={cx("ui-radio-cards", className)} data-layout={layout} style={layout === "grid" ? { ["--ui-radio-columns" as string]: columns } : undefined}>
      <legend className={hideLabel ? "ui-sr-only" : "ui-radio-cards-legend"}>{label}</legend>
      <div className="ui-radio-cards-list">
        {options.map((o) => {
          const checked = o.value === value;
          const note = o.disabled ? o.disabledReason || o.description : o.description;
          const noteId = note ? `${id}-${o.value}-note` : undefined;
          const Icon = o.icon;
          return (
            <label key={o.value} className="ui-radio-card" data-checked={checked ? "" : undefined} data-disabled={o.disabled ? "" : undefined}>
              <input
                type="radio"
                className="ui-radio-card-input"
                name={group}
                value={o.value}
                checked={checked}
                disabled={o.disabled}
                aria-describedby={noteId}
                onChange={() => onValueChange(o.value)}
                {...o.data}
              />
              {Icon && (
                <span className="ui-radio-card-icon" aria-hidden="true">
                  <Icon size={layout === "grid" ? 20 : 16} strokeWidth={1.75} absoluteStrokeWidth />
                </span>
              )}
              <span className="ui-radio-card-text">
                <span className="ui-radio-card-label">{o.label}</span>
                {note && (
                  <span id={noteId} className={o.disabled && o.disabledReason ? "ui-radio-card-note ui-radio-card-reason" : "ui-radio-card-note"}>
                    {note}
                  </span>
                )}
              </span>
              {o.meta != null && <span className="ui-radio-card-meta num">{o.meta}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
