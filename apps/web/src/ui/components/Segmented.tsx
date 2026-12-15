/**
 * Segmented control: a radiogroup on Radix ToggleGroup (D-11) for two to five
 * mutually exclusive options ("New | Add | Remove", "mm | in").
 *
 * Keyboard follows the WAI-ARIA radio group: one tab stop (the chosen option),
 * and the arrow keys, Home and End move the choice with the focus.
 *
 * Labels never wrap. When they no longer fit the available width, `collapse`
 * "auto" (the default) first drops the icons beside them, then switches to
 * icons with tooltips if every option has an icon, and to a Select otherwise.
 * `fullWidth` shares the row equally, so it needs the widest option's room
 * for every option. Hidden copies of the row are measured so the switch back
 * happens as soon as there is room again, without flicker.
 */
import { phrase } from "../../i18n";
import * as RToggleGroup from "@radix-ui/react-toggle-group";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import type { IconComponent } from "../icons/types";
import { cx, ICON_STROKE } from "./cx";
import { useFieldControl } from "./Field";
import type { ControlSize } from "./Input";
import { Select } from "./Select";
import { Tooltip } from "./Tooltip";
import "./Segmented.css";

export interface SegmentedOption {
  value: string;
  label: string;
  icon?: IconComponent;
  disabled?: boolean;
}

export interface SegmentedProps {
  value: string;
  onValueChange: (value: string) => void;
  options: SegmentedOption[];
  /** Names the group. Inside a Field the Field's label names it instead. */
  "aria-label": string;
  /** Always show icons only (each keeps its label as name and tooltip). */
  iconOnly?: boolean;
  size?: ControlSize;
  /** Stretch to the container, options sharing the width. */
  fullWidth?: boolean;
  disabled?: boolean;
  /** What happens when the labels do not fit: "auto" falls back to icons or a Select; "none" clips. */
  collapse?: "auto" | "none";
  id?: string;
  className?: string;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function Segmented({
  value, onValueChange, options, "aria-label": ariaLabel, iconOnly, size = 28, fullWidth, disabled, collapse = "auto", id, className,
}: SegmentedProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  options = options.map((o) => (typeof o.label === "string" ? { ...o, label: phrase(o.label) } : o));
  const f = useFieldControl({ id, disabled });
  const wrapRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const measureBareRef = useRef<HTMLDivElement>(null);
  // What fits: the labels with their icons, the labels alone, or neither.
  const [fit, setFit] = useState<"full" | "bare" | "none">("full");
  const measuring = collapse === "auto" && !iconOnly;
  const anyIcon = options.some((o) => o.icon);

  useLayoutEffect(() => {
    if (!measuring) return;
    const wrap = wrapRef.current;
    const row = measureRef.current;
    const bare = measureBareRef.current;
    if (!wrap || !row) return;
    const need = (r: HTMLElement) => {
      if (!fullWidth) return r.offsetWidth;
      // Full width shares the row equally, so every option needs the widest one's room.
      const items = Array.from(r.children) as HTMLElement[];
      const widest = Math.max(0, ...items.map((i) => i.offsetWidth));
      const chrome = r.offsetWidth - items.reduce((sum, i) => sum + i.offsetWidth, 0);
      return widest * items.length + chrome;
    };
    const check = () => {
      const room = wrap.clientWidth + 0.5;
      setFit(need(row) <= room ? "full" : bare && need(bare) <= room ? "bare" : "none");
    };
    check();
    // The wrapper resizes with the available space; the hidden rows resize when fonts or labels change.
    const ro = new ResizeObserver(check);
    ro.observe(wrap);
    ro.observe(row);
    if (bare) ro.observe(bare);
    return () => ro.disconnect();
  }, [measuring, fullWidth, anyIcon]);

  const allIcons = options.length > 0 && options.every((o) => o.icon);
  const mode = iconOnly ? "icons" : !measuring || fit === "full" ? "labels" : fit === "bare" ? "bare" : allIcons ? "icons" : "select";
  const enabled = options.filter((o) => !o.disabled && !f.disabled);
  const tabStop = enabled.find((o) => o.value === value)?.value ?? enabled[0]?.value;
  const name = f.labelId ? { "aria-labelledby": f.labelId } : { "aria-label": ariaLabel };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!enabled.length) return;
    const at = enabled.findIndex((o) => o.value === (e.target as HTMLElement).dataset.value);
    const from = at >= 0 ? at : Math.max(0, enabled.findIndex((o) => o.value === value));
    let next: SegmentedOption | undefined;
    if (e.key in STEP) next = enabled[(from + STEP[e.key] + enabled.length) % enabled.length];
    else if (e.key === "Home") next = enabled[0];
    else if (e.key === "End") next = enabled[enabled.length - 1];
    if (!next) return;
    e.preventDefault();
    if (next.value !== value) onValueChange(next.value);
    groupRef.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)?.focus();
  };

  return (
    <div ref={wrapRef} className={cx("ui-segmented-wrap", fullWidth && "is-full", className)}>
      {mode === "select" ? (
        <Select
          id={f.id}
          value={value}
          onValueChange={onValueChange}
          options={options}
          size={size}
          disabled={f.disabled}
          aria-label={f.labelId ? undefined : ariaLabel}
          aria-labelledby={f.labelId}
        />
      ) : (
        <RToggleGroup.Root
          ref={groupRef}
          type="single"
          rovingFocus={false}
          id={f.id}
          value={value}
          // Radix lets a pressed item toggle itself off; a radiogroup always keeps one choice.
          onValueChange={(v) => {
            if (v) onValueChange(v);
          }}
          disabled={f.disabled}
          // Radix marks only the items; the group's own disabled look keys off this.
          data-disabled={f.disabled ? "" : undefined}
          className={cx("ui-segmented", `ui-segmented--${size}`, mode === "icons" && "is-icons")}
          aria-describedby={f.describedBy}
          onKeyDown={onKeyDown}
          {...name}
        >
          {options.map((o) => {
            const iconOnlyItem = mode === "icons" && !!o.icon;
            const item = (
              <RToggleGroup.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                data-value={o.value}
                tabIndex={o.value === tabStop ? 0 : -1}
                className="ui-segmented-item"
                aria-label={iconOnlyItem ? o.label : undefined}
              >
                {o.icon && mode !== "bare" && <o.icon size={16} {...ICON_STROKE} />}
                {!iconOnlyItem && <span className="ui-segmented-label">{o.label}</span>}
              </RToggleGroup.Item>
            );
            return iconOnlyItem ? (
              <Tooltip key={o.value} content={o.label} ariaLabel="">
                {item}
              </Tooltip>
            ) : (
              item
            );
          })}
        </RToggleGroup.Root>
      )}
      {measuring && (
        <div className="ui-segmented-measure" aria-hidden="true" inert>
          <div ref={measureRef} className={cx("ui-segmented", `ui-segmented--${size}`)}>
            {options.map((o) => (
              <span key={o.value} className="ui-segmented-item">
                {o.icon && <o.icon size={16} {...ICON_STROKE} />}
                <span className="ui-segmented-label">{o.label}</span>
              </span>
            ))}
          </div>
          {anyIcon && (
            <div ref={measureBareRef} className={cx("ui-segmented", `ui-segmented--${size}`)}>
              {options.map((o) => (
                <span key={o.value} className="ui-segmented-item">
                  <span className="ui-segmented-label">{o.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
