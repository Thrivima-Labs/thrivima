/**
 * RefField (plan section 2.5): a selection field filled by picking in the
 * canvas. The active field (the one picks go to) has the accent tint. Chips
 * carry readable labels and a remove button; hovering one reports its ref so
 * the viewport can pre-highlight it. Empty fields show a neutral prompt; the
 * danger state comes only from `error`, which callers set after a commit was
 * attempted. Focus, click, Enter or Space activates it; Backspace/Delete
 * removes the last chip. With `options`, ↓ (or the chevron) lists what the
 * field can take, so a pick never needs the pointer (WCAG 2.1.1).
 *
 * Keeps the e2e classes: `selbox` on the box, `chip` on each chip (and only
 * there; the count is not a chip), `active` on the active box.
 */
import { phrase } from "../../i18n";
import { ChevronDown, CircleAlert, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { IconButton } from "./IconButton";
import { Menu, type MenuItem } from "./Menu";
import "./RefField.css";

/** A row of a field's list. */
export interface RefOption {
  ref: string;
  label: string;
  /** Rows are grouped under this heading, in order (a region list: one group per sketch, the newest first). */
  group?: string;
  /** Drawn quieter: still a choice, rarely the one meant (a region another feature already used). */
  muted?: boolean;
  /** Everything Alt+click on the row (or "Whole chain") adds: the curves joined end to end with it. */
  chain?: string[];
}

let listClosedAt = -Infinity;
/**
 * True right after a field's list closed. An Esc then was meant for the list: a double tap, or
 * a list that closed as the key went down. Closing the whole dialog on it lost the person's
 * picks (book phase 3, 3D-39: Esc in a Fillet edge list closed the Fillet).
 */
export const refListJustClosed = (ms = 250): boolean => performance.now() - listClosedAt < ms;

export interface RefFieldProps {
  label: string;
  required?: boolean;
  /** Picks go to this field. */
  active: boolean;
  refs: { ref: string; label: string }[];
  /** Summary beside the label ("3 edges"). */
  count?: string;
  /** Neutral text while empty ("Select regions or faces"). */
  prompt: string;
  onActivate: () => void;
  onRemove: (ref: string) => void;
  /** Called with a chip's ref on hover, and null when the pointer leaves it. */
  onChipHover?: (ref: string | null) => void;
  /** Shown only after a commit was attempted; turns the field red. */
  error?: string;
  /** Read-only: chips without remove buttons, never active. */
  disabled?: boolean;
  /** Id for the box (the focusable part), e.g. `fp-<key>`. */
  id?: string;
  className?: string;
  /**
   * What the field can take, read when the list opens: the keyboard (and
   * pointer) alternative to picking in the canvas. Without it there is no list.
   */
  options?: () => RefOption[];
  /** Adds or removes one option (a single-ref field replaces its ref). */
  onToggle?: (ref: string) => void;
  /** Replaces every ref at once: "Select all" and "Clear" in the list. Single-ref fields leave it out. */
  onSetAll?: (refs: string[]) => void;
  /**
   * What "Select all" takes, when not every option (a profile list: the
   * regions of the sketch in play, not of every sketch). Null: no such entry.
   */
  selectAll?: (chosen: string[]) => { label: string; refs: string[] } | null;
}

export function RefField({ label, required, active, refs, count, prompt, onActivate, onRemove, onChipHover, error, disabled, id, className, options, onToggle, onSetAll, selectAll }: RefFieldProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof label === "string") label = phrase(label);
  if (typeof prompt === "string") prompt = phrase(prompt);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const labelId = `${uid}-label`;
  const promptId = `${uid}-prompt`;
  const errorId = `${uid}-error`;
  const on = active && !disabled;
  const boxRef = useRef<HTMLDivElement>(null);
  // A chip removed or unmounted under the pointer never gets mouseleave; clear its pre-highlight here.
  const hovered = useRef<string | null>(null);
  const hover = (ref: string | null) => {
    hovered.current = ref;
    onChipHover?.(ref);
  };
  const latestHover = useRef(onChipHover);
  latestHover.current = onChipHover;
  // A list row's reference need not be a chip: only a vanished chip clears its light.
  const fromList = useRef(false);
  useEffect(() => {
    if (hovered.current && !fromList.current && !refs.some((r) => r.ref === hovered.current)) {
      hovered.current = null;
      latestHover.current?.(null);
    }
  }, [refs]);
  useEffect(
    () => () => {
      if (hovered.current) latestHover.current?.(null);
    },
    [],
  );
  const listHover = (ref: string | null | undefined) => {
    if (ref === undefined) return;
    fromList.current = ref !== null;
    hover(ref);
  };
  const activate = () => {
    if (!disabled && !active) onActivate();
  };
  const listable = !!options && !!onToggle && !disabled;
  const [listOpen, setListOpen] = useState(false);
  const listItems = (): MenuItem[] => {
    const all = options?.() ?? [];
    if (!all.length) return [{ kind: "label", label: "Nothing to choose here yet" }];
    const chosen = new Set(refs.map((r) => r.ref));
    const bulk: MenuItem[] = [];
    const scoped = onSetAll && selectAll ? selectAll(refs.map((r) => r.ref)) : null;
    if (scoped) {
      // Only when it would add something.
      if (scoped.refs.some((r) => !chosen.has(r))) bulk.push({ label: scoped.label, onSelect: () => onSetAll?.(scoped.refs) });
    } else if (onSetAll && all.length > 1) bulk.push({ label: `Select all (${all.length})`, onSelect: () => onSetAll(all.map((o) => o.ref)) });
    // A path is often a chain of curves: the last one ticked offers the rest of its chain in one go.
    const lastPick = refs.length ? all.find((o) => o.ref === refs[refs.length - 1].ref) : undefined;
    const chainAdds = onSetAll && lastPick?.chain ? lastPick.chain.filter((r) => !chosen.has(r)) : [];
    if (chainAdds.length) bulk.push({ label: `Whole chain of ${refs[refs.length - 1].label.split(" · ").slice(0, 2).join(" · ")} (+${chainAdds.length})`, onSelect: () => onSetAll?.([...refs.map((r) => r.ref), ...chainAdds]) });
    if (onSetAll && refs.length) bulk.push({ label: "Clear", onSelect: () => onSetAll([]) });
    const chains = !!onSetAll && all.some((o) => (o.chain?.length ?? 0) > 1);
    const grouped = new Set(all.map((o) => o.group)).size > 1;
    let group: string | undefined;
    const rows: MenuItem[] = [];
    for (const o of numbered(all)) {
      if (grouped && o.group && o.group !== group) rows.push({ kind: "label", label: o.group });
      group = o.group;
      const chain = chains && o.chain && o.chain.length > 1 ? o.chain : null;
      rows.push({
        kind: "checkbox",
        label: o.label,
        checked: chosen.has(o.ref),
        stay: !!onSetAll,
        muted: o.muted,
        onCheckedChange: () => onToggle?.(o.ref),
        onAlt: chain ? () => onSetAll?.([...new Set([...refs.map((r) => r.ref), ...chain])]) : undefined,
        // The row under the pointer (or arrow keys) lights its reference in the view, as a chip does.
        onHighlight: (lit) => listHover(lit ? o.ref : hovered.current === o.ref ? null : undefined),
      });
    }
    return [
      ...bulk,
      ...(bulk.length ? [{ kind: "separator" } as const] : []),
      // A field that takes several stays open while its rows are ticked: N picks are N clicks, not 2N.
      ...(onSetAll && all.length > 1 ? [{ kind: "label", label: `Click to tick several · Enter picks one · ${chains ? "Alt+click: whole chain · " : ""}Esc closes` } as const] : []),
      ...rows,
    ];
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || disabled || e.altKey || e.ctrlKey || e.metaKey) return;
    if ((e.key === "Enter" || e.key === " ") && !active) {
      // Enter on an inactive field activates it; on the active one it falls through (Done).
      e.preventDefault();
      onActivate();
    } else if (e.key === " ") {
      e.preventDefault();
    } else if ((e.key === "Backspace" || e.key === "Delete") && refs.length) {
      e.preventDefault();
      onRemove(refs[refs.length - 1].ref);
    } else if (e.key === "ArrowDown" && listable) {
      e.preventDefault();
      activate();
      setListOpen(true);
    }
  };

  return (
    <div className={["ui-ref", on && "is-active", error && "is-error", disabled && "is-disabled", className].filter(Boolean).join(" ")}>
      <div className="ui-ref-head">
        {/* Like a <label>: a click focuses the field, which activates it. */}
        <span id={labelId} className="ui-ref-label" onClick={() => boxRef.current?.focus()}>
          {label}
          {required && <span className="ui-ref-required" aria-hidden="true">*</span>}
        </span>
        {count && <span className="ui-ref-count num">{count}</span>}
      </div>
      <div
        ref={boxRef}
        id={id}
        className={["ui-ref-box", "selbox", on && "active"].filter(Boolean).join(" ")}
        role="group"
        aria-labelledby={labelId}
        aria-describedby={[promptId, error && errorId].filter(Boolean).join(" ")}
        aria-disabled={disabled || undefined}
        aria-current={on ? "true" : undefined}
        aria-keyshortcuts={listable ? "ArrowDown" : undefined}
        tabIndex={disabled ? -1 : 0}
        data-active={on ? "true" : "false"}
        onFocus={activate}
        onClick={activate}
        onKeyDown={onKeyDown}
      >
        {refs.map((r) => (
          <span key={r.ref} className="ui-ref-chip chip" onMouseEnter={() => { fromList.current = false; hover(r.ref); }} onMouseLeave={() => hover(null)}>
            <span className="ui-ref-chip-label">{r.label}</span>
            {!disabled && (
              <button
                type="button"
                className="ui-ref-chip-remove"
                tabIndex={-1}
                aria-label={`Remove ${r.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(r.ref);
                }}
              >
                <X size={12} strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
              </button>
            )}
          </span>
        ))}
        <span id={promptId} className={refs.length ? "ui-sr-only" : "ui-ref-prompt"}>
          {prompt}
          {required ? <span className="ui-sr-only"> (required)</span> : null}
          {listable ? <span className="ui-sr-only">. Press Down arrow to choose from a list.</span> : null}
        </span>
        {listable && (
          <Menu
            open={listOpen}
            onOpenChange={(o) => {
              if (!o) listClosedAt = performance.now();
              setListOpen(o);
              if (!o && fromList.current) listHover(null);
            }}
            align="end"
            label={`${label}: choose`}
            contentClassName="ui-ref-list"
            items={listItems}
            // Back in the field, where Backspace, ↓ again and Enter (Done) work.
            returnFocusTo={() => boxRef.current}
            trigger={
              <IconButton
                className="ui-ref-more"
                size={24}
                tabIndex={-1}
                label="Choose from a list"
                shortcut="ArrowDown"
                icon={ChevronDown}
                onClick={(e) => {
                  e.stopPropagation();
                  activate();
                }}
              />
            }
          />
        )}
      </div>
      {error && (
        <p id={errorId} className="ui-ref-error" role="alert">
          <CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}

/** Options that share a label ("Edge of Extrude 1" twelve times) are told apart by number, in list order. */
export function numbered<T extends { label: string }>(options: readonly T[]): T[] {
  const total = new Map<string, number>();
  for (const o of options) total.set(o.label, (total.get(o.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return options.map((o) => {
    if ((total.get(o.label) ?? 0) < 2) return o;
    const n = (seen.get(o.label) ?? 0) + 1;
    seen.set(o.label, n);
    return { ...o, label: `${o.label} (${n} of ${total.get(o.label)})` };
  });
}
