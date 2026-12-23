/**
 * ActionSheet: what a phone shows instead of a menu (docs/design/mobile-chat.md §7). A modal sheet at the foot of the
 * screen with a title, a ✕ and plain rows; at the right on a phone on its side. It closes by the ✕, the dimmed page
 * behind it, a pull down (to the right on its side), Esc and the phone's own Back, and gives focus back to what opened
 * it. One sheet at a time (ui/dock/sheets.ts): opening one closes the chat, Tools or another of these.
 *
 * What a row starts (a dialog, another page) belongs in `onClosed`, once this sheet and its Back entry are gone: a
 * dialog opened under a closing sheet would lose focus to it, and a page opened there would leave a dead Back step.
 */
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Check, X } from "lucide-react";
import { type PointerEvent, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { phrase } from "../../i18n";
import { useBackCloses } from "../../shell/phone/back";
import { announceSheet, onOtherSheet } from "../dock/sheets";
import type { IconComponent } from "../icons/types";
import { PHONE_LANDSCAPE_QUERY } from "../lib/media";
import { cx } from "./cx";
import { noteOverlayClosed, returnTargetFor } from "./focusReturn";
import { IconButton } from "./IconButton";
import { containOverlayEvents } from "./overlayEvents";
import { Spinner } from "./Spinner";
import "./ActionSheet.css";

/** Pulled this far (px), or let go faster than this (px per ms), the sheet closes; else it springs back. */
const PULL = 96;
const FLICK = 0.5;

/** Whether letting go here closes the sheet. A quick flick counts only once it has clearly begun. */
export const pullCloses = (distance: number, velocity: number): boolean => distance > PULL || (velocity > FLICK && distance > 12);

export interface ActionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** One quiet line under the title. */
  note?: string;
  children: ReactNode;
  /** Docked under the content: the one main button, when the sheet has one. */
  footer?: ReactNode;
  /** As tall as the screen allows: a page, not a few rows. */
  full?: boolean;
  /** It takes the place of the same sheet on a page that is gone: there at once, without sliding in again. */
  still?: boolean;
  /** A field that takes focus on opening (a name to change). Without it the title does. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** After it has gone and focus is back where it was. */
  onClosed?: () => void;
  className?: string;
  /** Left out of the picture of the page that goes with a problem report (cloud/web/feedback/pageCapture.ts). */
  "data-capture-skip"?: boolean;
}

export function ActionSheet({ open, onOpenChange, title, note, children, footer, full, still, initialFocus, onClosed, className, "data-capture-skip": skip }: ActionSheetProps) {
  const id = `sheet-${useId()}`;
  const returnTo = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const close = () => onOpenChange(false);
  const latest = useRef({ close, onClosed });
  latest.current = { close, onClosed };

  // A layout effect runs before Radix's focus scope moves focus in.
  useLayoutEffect(() => {
    if (open) returnTo.current = returnTargetFor(document.activeElement);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    announceSheet(id);
    return onOtherSheet(id, () => latest.current.close());
  }, [open, id]);
  useBackCloses(open, close);
  const head = usePull(panel, open, () => latest.current.close());

  const unseen = skip ? { "data-capture-skip": "" } : null;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={cx("ui-asheet-scrim", still && "is-still")} {...unseen} {...containOverlayEvents} />
        <DialogPrimitive.Content
          ref={setPanel}
          className={cx("ui-asheet", full && "is-full", still && "is-still", className)}
          {...(note ? null : { "aria-describedby": undefined })}
          onOpenAutoFocus={(e) => {
            // The title, not the first row: a screen reader starts at the top, and nothing looks already chosen.
            e.preventDefault();
            (initialFocus?.current ?? heading.current)?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            noteOverlayClosed();
            const el = returnTo.current;
            returnTo.current = null;
            if (el?.isConnected) el.focus({ preventScroll: true });
            afterBack(() => latest.current.onClosed?.());
          }}
          {...unseen}
          {...containOverlayEvents}
        >
          <div className="ui-asheet-head" {...head}>
            <span className="ui-asheet-grip" aria-hidden="true" />
            <DialogPrimitive.Title ref={heading} tabIndex={-1} className="ui-asheet-title">{phrase(title)}</DialogPrimitive.Title>
            <IconButton label="Close" icon={X} className="ui-asheet-close" onClick={close} />
          </div>
          {note && <DialogPrimitive.Description className="ui-asheet-note">{phrase(note)}</DialogPrimitive.Description>}
          <div className="ui-asheet-body">{children}</div>
          {footer != null && footer !== false && <div className="ui-asheet-foot">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Runs `then` once the sheet's own Back entry is gone (back.ts takes it back a moment after the sheet closes). */
function afterBack(then: () => void): void {
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    removeEventListener("popstate", go);
    then();
  };
  if (!(history.state as { gcSheet?: number } | null)?.gcSheet) return go();
  addEventListener("popstate", go);
  // Another sheet may have taken the entry over: then it stays, and nothing pops.
  setTimeout(go, 250);
}

/**
 * The pull that closes the sheet, following the finger: from the title at any time, and from the content when that is
 * scrolled to its top. On a phone on its side the sheet stands at the right, and is pushed back out to the right.
 */
function usePull(el: HTMLElement | null, open: boolean, close: () => void) {
  const drag = useRef<{ x: number; y: number; side: boolean; moved: boolean; last: { t: number; at: number }[] } | null>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  const begin = (x: number, y: number, t: number) => {
    drag.current = { x, y, side: matchMedia(PHONE_LANDSCAPE_QUERY).matches, moved: false, last: [{ t, at: 0 }] };
  };
  /** Returns whether the sheet, not the page under the finger, has the gesture. */
  const move = (x: number, y: number, t: number): boolean => {
    const d = drag.current;
    if (!d || !el) return false;
    const along = d.side ? x - d.x : y - d.y;
    const across = Math.abs(d.side ? y - d.y : x - d.x);
    if (!d.moved) {
      if (across > 8 || along < -4) {
        drag.current = null;
        return false;
      }
      if (along < 8) return false;
      d.moved = true;
      el.dataset.pulling = "";
    }
    const at = Math.max(0, along);
    el.style.setProperty("--asheet-at", `${at}px`);
    d.last = [...d.last.slice(-4), { t, at }];
    return true;
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved || !el) return;
    delete el.dataset.pulling;
    const a = d.last[0];
    const b = d.last[d.last.length - 1];
    // --asheet-at stays when it closes: the way out starts under the finger, not back at the top.
    if (pullCloses(b.at, b.t > a.t ? (b.at - a.at) / (b.t - a.t) : 0)) closeRef.current();
    else el.style.removeProperty("--asheet-at");
  };
  useEffect(() => {
    if (!open || !el) return;
    // A real scroller above the finger that is not at its top scrolls; the sheet waits until it is.
    const scrolled = (t: EventTarget | null) => {
      for (let c = t instanceof Element ? t : null; c && c !== el; c = c.parentElement) if (c.scrollTop > 1) return true;
      return false;
    };
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      if (e.touches.length !== 1 || (e.target as Element).closest?.(".ui-asheet-head, input, textarea, select")) return;
      if (matchMedia(PHONE_LANDSCAPE_QUERY).matches || !scrolled(e.target)) begin(t.clientX, t.clientY, e.timeStamp);
    };
    const mv = (e: TouchEvent) => {
      if (e.touches.length === 1 && move(e.touches[0].clientX, e.touches[0].clientY, e.timeStamp) && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchstart", start, { passive: true });
    // Not passive: a pull that has begun must stop the browser from scrolling or refreshing the page as well.
    el.addEventListener("touchmove", mv, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", mv);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
    // The handlers only read refs and `el`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, el]);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || (e.target as Element).closest("button")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      begin(e.clientX, e.clientY, e.timeStamp);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => void (e.currentTarget.hasPointerCapture(e.pointerId) && move(e.clientX, e.clientY, e.timeStamp)),
    onPointerUp: end,
    onPointerCancel: end,
  };
}

export interface SheetRowProps {
  icon: IconComponent;
  label: string;
  /** A second, quieter line. */
  hint?: string;
  onSelect: () => void;
  /** Working on it: the icon turns into a spinner and a second tap does nothing. */
  busy?: boolean;
  /** Finished: the icon turns into a tick. */
  done?: boolean;
  tone?: "default" | "danger";
  /** The icon on its own tile, for a sheet with a few big choices (Save). */
  tile?: boolean;
}

export function SheetRow({ icon: Icon, label, hint, onSelect, busy = false, done = false, tone = "default", tile = false }: SheetRowProps) {
  const id = useId();
  return (
    <button
      type="button"
      // Both lines are the name: as a description the second one is lost on everybody who turned their screen reader's hints off.
      aria-labelledby={hint ? `${id}n ${id}h` : `${id}n`}
      className={cx("ui-asheet-row", hint && "has-hint", tile && "has-tile", tone === "danger" && "is-danger", done && "is-done")}
      aria-busy={busy || undefined}
      onClick={() => !busy && onSelect()}
    >
      <span className="ui-asheet-icon" aria-hidden="true">{busy ? <Spinner size={24} label="" /> : done ? <Check size={24} /> : <Icon size={22} />}</span>
      <span className="ui-asheet-words">
        <span id={`${id}n`} className="ui-asheet-label">{phrase(label)}</span>
        {hint && <span id={`${id}h`} className="ui-asheet-hint">{phrase(hint)}</span>}
      </span>
    </button>
  );
}

/** Rows that belong together; a line stands between groups. */
export function SheetGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="ui-asheet-group" role={label ? "group" : undefined} aria-label={label ? phrase(label) : undefined}>
      {children}
    </div>
  );
}
