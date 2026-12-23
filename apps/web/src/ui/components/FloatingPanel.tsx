/**
 * FloatingPanel (plan section 2.5, D-9): the non-modal card that feature and
 * mate dialogs live in. It floats in its positioned container (the canvas),
 * 12 px from the top-left by default, and never resizes it. Drag the header to
 * move it within the container; double-click the header to put it back. The
 * position is remembered per `persistKey`.
 *
 * Keys with focus inside: Enter means Done, Esc means Cancel and F1 means
 * Help, unless a control handled the key first (menus, text areas, an Esc
 * that reverts a field). `onEnter`/`onEscape` run first and return true when
 * they handled it.
 */
import { phrase } from "../../i18n";
import { Check, CircleHelp, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { IconComponent } from "../icons/types";
import { announceSheet } from "../dock/sheets";
import { useBackCloses } from "../../shell/phone/back";
import { usePhone } from "../lib/media";
import { readPersisted, writePersisted } from "../lib/persist";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { disabledOf } from "./inactive";
import "./FloatingPanel.css";

export interface FloatingPanelProps {
  /** The dialog's accessible name; also shown when there is no editable name. */
  title: string;
  icon?: IconComponent;
  /** The feature's name, edited in place in the header. */
  name?: string;
  /** Called with the new name on Enter or blur; Esc reverts. Without it the name is plain text. */
  onNameChange?: (name: string) => void;
  /** Accessible name of the name field. */
  nameLabel?: string;
  /** The kind, beside the name ("Extrude"). */
  typeLabel?: string;
  onDone: () => void;
  onCancel: () => void;
  onHelp?: () => void;
  /** Disables Done and says why (in its tooltip). */
  doneDisabledReason?: string;
  /** Runs before Enter's default (Done); return true when it handled the key. */
  onEnter?: (e: KeyboardEvent<HTMLElement>) => boolean | void;
  /** Runs before Esc's default (Cancel); return true when it handled the key, e.g. reverting a dirty field. */
  onEscape?: (e: KeyboardEvent<HTMLElement>) => boolean | void;
  /** Remembers where the user moved the card. */
  persistKey: string;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  /**
   * Moves focus into the card when it opens (default true), and back on close.
   * Focus goes to the control marked `data-autofocus`, else the active
   * selection field, else the first field in the body; the card itself only
   * when there is none.
   */
  autoFocus?: boolean;
  width?: number;
  /** Where the card first opens in its container, before the user moves it (default: top-left). */
  initialPosition?: (box: { width: number; height: number }, card: { width: number; height: number }) => Pos;
}

interface Pos {
  x: number;
  y: number;
}

const INSET = 12;
const isPos = (v: unknown): v is Pos =>
  typeof v === "object" && v !== null && Number.isFinite((v as Pos).x) && Number.isFinite((v as Pos).y);

/** Keeps the card inside its container, `INSET` from every edge where it fits. */
export function clampPosition(p: Pos, card: { width: number; height: number }, box: { width: number; height: number }): Pos {
  const maxX = Math.max(INSET, box.width - card.width - INSET);
  const maxY = Math.max(INSET, box.height - card.height - INSET);
  return { x: Math.round(Math.min(maxX, Math.max(INSET, p.x))), y: Math.round(Math.min(maxY, Math.max(INSET, p.y))) };
}

/**
 * Fields that can take focus when the card opens, in the body (never the name in the header).
 * An inactive selection field is left out: focusing a RefField activates it, which would
 * switch the canvas to picking for a field the dialog left inactive (S2, S5 mate dialogs).
 */
const FIRST_FIELD = "input:not([type=hidden]):not(:disabled), textarea:not(:disabled), [role=combobox]:not(:disabled)";

/** Where focus lands when the card opens: a marked control, the active selection field, the first field, else the card. */
export function initialFocusTarget(card: HTMLElement): HTMLElement {
  const body = card.querySelector<HTMLElement>(".ui-floating-body");
  return (
    card.querySelector<HTMLElement>("[data-autofocus]") ??
    body?.querySelector<HTMLElement>(".ui-ref-box.active") ??
    body?.querySelector<HTMLElement>(FIRST_FIELD) ??
    card
  );
}

/** Targets that keep Enter for themselves: buttons, links, lists, text areas and editors. */
const OWNS_ENTER = "button, a[href], textarea, select, [role=button], [role=menuitem], [role=option], [role=combobox], [role=listbox], [role=tab], [contenteditable=''], [contenteditable='true'], .cm-editor";
/**
 * Choice controls are buttons too, but Space is how they choose; Enter on one means Done, as in a form
 * (book workbook run: Enter after clicking an Operation segment did nothing).
 */
const CHOICE = "[role=radio], [role=checkbox], [role=switch]";
const DRAG_IGNORE = "button, a, input, select, textarea, [role=button], [contenteditable]";

export function FloatingPanel({
  title,
  icon: Icon,
  name,
  onNameChange,
  nameLabel = "Name",
  typeLabel,
  onDone,
  onCancel,
  onHelp,
  doneDisabledReason,
  onEnter,
  onEscape,
  persistKey,
  children,
  footer,
  className,
  autoFocus = true,
  width = 320,
  initialPosition,
}: FloatingPanelProps) {
  const ref = useRef<HTMLElement>(null);
  const storeKey = `floating.${persistKey}`;
  // Phones (mobile pass): an open sheet drops to peek so this dialog, docked along the bottom, stays in view.
  useEffect(() => announceSheet(`floating.${persistKey}`, "dialog"), [persistKey]);
  // Back is this card's ✕ on a phone, or it would leave the design with the card open.
  useBackCloses(usePhone(), onCancel);
  const moved = useRef(readPersisted<Pos | null>(storeKey, null, isPos) != null);
  const [pos, setPos] = useState<Pos>(() => readPersisted<Pos>(storeKey, { x: INSET, y: INSET }, isPos));
  const posRef = useRef(pos);
  posRef.current = pos;
  const drag = useRef<{ pointer: number; dx: number; dy: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const container = () => ref.current?.offsetParent as HTMLElement | null;
  const clampNow = (p: Pos): Pos => {
    const el = ref.current;
    const box = container();
    if (!el || !box) return p;
    return clampPosition(p, { width: el.offsetWidth, height: el.offsetHeight }, { width: box.clientWidth, height: box.clientHeight });
  };

  // Stay inside the container when it or the card changes size (a docked panel opens, chips wrap).
  useLayoutEffect(() => {
    const el = ref.current;
    const box = container();
    if (!el) return;
    // Never moved by the user: the owner may open it somewhere better (away from what it works on).
    if (!moved.current && initialPosition && box) {
      const want = clampNow(initialPosition({ width: box.clientWidth, height: box.clientHeight }, { width: el.offsetWidth, height: el.offsetHeight }));
      posRef.current = want;
      setPos(want);
    }
    const fit = () => {
      const next = clampNow(posRef.current);
      if (next.x !== posRef.current.x || next.y !== posRef.current.y) setPos(next);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    if (box) ro.observe(box);
    return () => ro.disconnect();
    // The container is looked up once; a card does not change containers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focus moves in on open and back out on close, unless the user has moved on (to the canvas, say).
  // A layout effect, so the cleanup runs while the card is still in the document.
  useLayoutEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    const before = document.activeElement as HTMLElement | null;
    // A control, not the card: a ring round the whole card would sit beside the active field's own accent edge.
    if (el && !el.contains(document.activeElement)) initialFocusTarget(el).focus({ preventScroll: true });
    return () => {
      if (el?.contains(document.activeElement) && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [autoFocus]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    // Keys from portalled menus and popovers bubble here through React; they are not ours.
    if (!ref.current?.contains(e.target as Node)) return;
    if (e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (!onEscape?.(e)) onCancel();
    } else if (e.key === "F1" && onHelp) {
      // F1 is help for the active tool (plan 2.6); inside its dialog that is this one.
      onHelp();
    } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const t = e.target as HTMLElement;
      if (t.closest(OWNS_ENTER) && !t.closest(CHOICE)) return;
      if (!onEnter?.(e)) {
        if (doneDisabledReason) return;
        onDone();
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(DRAG_IGNORE)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, dx: e.clientX - pos.x, dy: e.clientY - pos.y };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    setPos(clampNow({ x: e.clientX - d.dx, y: e.clientY - d.dy }));
  };
  const endDrag = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    writePersisted(storeKey, posRef.current);
  };
  const resetPosition = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest(DRAG_IGNORE)) return;
    const home = clampNow({ x: INSET, y: INSET });
    setPos(home);
    writePersisted(storeKey, undefined);
  };

  return (
    <section
      ref={ref}
      role="dialog"
      aria-modal="false"
      // Named by `title` exactly, whether or not the name is editable.
      aria-label={title}
      tabIndex={-1}
      className={["ui-floating", dragging && "is-dragging", className].filter(Boolean).join(" ")}
      style={{ width, transform: `translate(${pos.x}px, ${pos.y}px)` }}
      onKeyDown={onKeyDown}
    >
      <header
        className="ui-floating-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={resetPosition}
      >
        {Icon && <Icon className="ui-floating-icon" size={20} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
        <div className="ui-floating-titles">
          {onNameChange ? (
            <>
              <h2 className="ui-sr-only">{title}</h2>
              <NameField value={name ?? title} label={nameLabel} onCommit={onNameChange} />
            </>
          ) : (
            <h2 className="ui-floating-title">{name ?? title}</h2>
          )}
          {typeLabel && <span className="ui-floating-type">{typeLabel}</span>}
        </div>
        <div className="ui-floating-actions">
          {onHelp && <IconButton label="Help" icon={CircleHelp} size={28} shortcut="F1" onClick={onHelp} />}
          {/* Done says so in words and keeps its distance from ✕: two look-alike icons side by side took each other's clicks (usability run). */}
          <Button
            className="ui-floating-done"
            size="sm"
            variant="primary"
            icon={Check}
            shortcut="Enter"
            {...disabledOf({ disabled: !!doneDisabledReason, disabledReason: doneDisabledReason })}
            onClick={onDone}
          >
            {phrase("Done")}
          </Button>
          <IconButton className="ui-floating-cancel" label="Cancel" icon={X} size={28} shortcut="Escape" onClick={onCancel} />
        </div>
      </header>
      <div className="ui-floating-body">{children}</div>
      {footer && <footer className="ui-floating-foot">{footer}</footer>}
    </section>
  );
}

/**
 * The header's name: looks like the title and edits in place. Enter or blur
 * commits; Esc reverts. Both keys act on a changed name only, so on a clean
 * one they fall through to Done and Cancel.
 */
function NameField({ value, label, onCommit }: { value: string; label: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const dirty = draft !== value;
  // Follow renames from elsewhere (undo, a collaborator) unless the user is mid-edit.
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);
  const commit = () => {
    const v = draft.trim();
    if (v && v !== value) onCommit(v);
    setDraft(v || value);
  };
  return (
    <input
      className="ui-floating-name"
      aria-label={label}
      value={draft}
      spellCheck={false}
      autoComplete="off"
      size={Math.max(4, Math.min(28, draft.length + 1))}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (!dirty) return;
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setDraft(value);
        }
      }}
    />
  );
}
