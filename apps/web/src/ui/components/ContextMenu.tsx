import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { menuPointFor } from "./contextMenuInput";
import { useBackCloses } from "../../shell/phone/back";
import { usePhone } from "../lib/media";
import { noteOverlayClosed, setMenuReturnTarget } from "./focusReturn";
import { lastInputWasKeyboard } from "./inputModality";
import { useOpenItems } from "./Menu";
import { MenuEntries, type MenuKit } from "./MenuEntries";
import type { MenuItem } from "./menuModel";
import { containMenuEvents } from "./overlayEvents";
import "./ContextMenu.css";

export { isContextMenuKey, isKeyboardContextMenu, longPress, menuPointFor, type LongPressOptions } from "./contextMenuInput";

const contextKit: MenuKit = {
  Item: ContextMenuPrimitive.Item,
  CheckboxItem: ContextMenuPrimitive.CheckboxItem,
  RadioGroup: ContextMenuPrimitive.RadioGroup,
  RadioItem: ContextMenuPrimitive.RadioItem,
  ItemIndicator: ContextMenuPrimitive.ItemIndicator,
  Sub: ContextMenuPrimitive.Sub,
  SubTrigger: ContextMenuPrimitive.SubTrigger,
  SubContent: ContextMenuPrimitive.SubContent,
  Separator: ContextMenuPrimitive.Separator,
  Label: ContextMenuPrimitive.Label,
  Portal: ContextMenuPrimitive.Portal,
};

export interface ContextMenuProps {
  /** A list, or a function called on every open (what is selected decides what is offered). */
  items: MenuItem[] | (() => MenuItem[]);
  /**
   * The element that opens the menu: right-click, a touch long-press, and
   * Shift+F10 or the context-menu key while it has focus. It must accept a ref.
   */
  children: ReactElement;
  disabled?: boolean;
  /** Told when the menu opens and closes (select the right-clicked row first, say). */
  onOpenChange?: (open: boolean) => void;
  /** The menu's accessible name. */
  label?: string;
}

/**
 * Right-click menu on an element, rendered like Menu (plan section 2.5, UX-B).
 * It opens on a right-click, a touch long-press, Shift+F10 and the
 * context-menu key, stays inside the window (it flips and scrolls when it
 * must), and Esc gives focus back to what had it.
 */
export function ContextMenu({ items, children, disabled, onOpenChange, label }: ContextMenuProps) {
  const [open, setOpen] = useState(false);
  const shown = useOpenItems(open, items);
  return (
    <ContextMenuPrimitive.Root
      onOpenChange={(o) => {
        setOpen(trackReturn(o));
        onOpenChange?.(o);
      }}
    >
      <ContextMenuPrimitive.Trigger asChild disabled={disabled} onContextMenu={placeKeyboardMenu}>
        {children}
      </ContextMenuPrimitive.Trigger>
      <MenuPanel items={shown} label={label} open={open} />
    </ContextMenuPrimitive.Root>
  );
}

/** A right-click does not move focus, so what had it gets it back after a dialog the menu opened. */
function trackReturn(open: boolean): boolean {
  if (open) setMenuReturnTarget(document.activeElement);
  return open;
}

function MenuPanel({ items, label, open = false, focusFirst = false }: { items: MenuItem[]; label?: string; open?: boolean; focusFirst?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  // A long press opens the menu while the finger is still down, and on a phone the menu stands at the foot of the screen,
  // perhaps under that finger: lifting it is not a choice. Only a press that began on the menu counts.
  const pressed = useRef(false);
  // Radix has no way to close a context menu from outside: a phone's Back is the Esc its own keyboard lacks.
  useBackCloses(usePhone() && open, () => panel.current?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  // Opened from the keyboard through openContextMenuAt: the first item takes focus, as it does when a trigger opens the menu.
  useEffect(() => {
    if (!open || !focusFirst) return;
    const id = requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [open, focusFirst]);
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={panel}
        className="ui-menu ui-context-menu"
        collisionPadding={8}
        loop
        aria-label={label}
        // Focus is about to go back: a tooltip there must not pop up on that focus.
        onCloseAutoFocus={() => {
          pressed.current = false;
          noteOverlayClosed();
        }}
        onPointerDownCapture={() => {
          pressed.current = true;
        }}
        onPointerUpCapture={(e) => {
          if (e.pointerType === "touch" && !pressed.current) e.stopPropagation();
        }}
        onClickCapture={(e) => {
          // A key's click has no detail; the browser's own, for the lifted finger, has.
          if (pressed.current || !e.detail) return;
          e.preventDefault();
          e.stopPropagation();
        }}
        {...containMenuEvents}
      >
        <MenuEntries items={items} kit={contextKit} />
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  );
}

// ---------------------------------------------------------------- keyboard

let replaying = false;
/**
 * A keyboard-opened menu with no position (Firefox and Safari report 0, 0)
 * would open in the window's corner: replay it at the element instead.
 */
function placeKeyboardMenu(e: ReactMouseEvent<HTMLElement>) {
  if (replaying || !(e.clientX === 0 && e.clientY === 0)) return;
  const el = e.currentTarget;
  const at = menuPointFor(el);
  if (at.x === 0 && at.y === 0) return;
  e.preventDefault();
  replaying = true;
  try {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 2 }));
  } finally {
    replaying = false;
  }
}

// ---------------------------------------------------------------- openContextMenuAt

export interface OpenContextMenuOptions {
  /** The menu's accessible name. */
  label?: string;
  /** Called once when the menu closes, whatever closed it. */
  onClose?: () => void;
}

interface PointRequest {
  seq: number;
  x: number;
  y: number;
  items: MenuItem[];
  opts: OpenContextMenuOptions;
  /** Set once onClose has run. */
  closed: boolean;
  /** Asked for from the keyboard (Shift+F10, the menu key): focus the first item. */
  keyboard: boolean;
}

function closeRequest(r: PointRequest | null) {
  if (!r || r.closed) return;
  r.closed = true;
  r.opts.onClose?.();
}

let request: PointRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const snapshot = () => request;

/**
 * Opens a context menu at viewport coordinates, for surfaces that decide
 * themselves when a right-click counts (the canvas opens one only when the
 * pointer moved less than 4 px). Needs the host that UiProvider mounts. The
 * menu stays inside the window: it flips at the edges and scrolls when taller.
 */
export function openContextMenuAt(x: number, y: number, items: MenuItem[], opts: OpenContextMenuOptions = {}): void {
  if (!listeners.size && import.meta.env.DEV) console.warn("openContextMenuAt: no UiProvider is mounted");
  // The new menu replaces any open one, which counts as closing it.
  closeRequest(request);
  request = { seq: ++seq, x, y, items, opts, closed: false, keyboard: lastInputWasKeyboard() };
  for (const l of [...listeners]) l();
}

/**
 * Opens a context menu at an element, for keyboard paths that are not a
 * contextmenu event (a canvas command that opens the selection's menu).
 */
export function openContextMenuFor(el: Element, items: MenuItem[], opts: OpenContextMenuOptions = {}): void {
  const at = menuPointFor(el);
  openContextMenuAt(at.x, at.y, items, opts);
}

/** Mounted once by UiProvider. */
export function ContextMenuHost() {
  const req = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!req || typeof document === "undefined") return null;
  return createPortal(<PointMenu key={req.seq} request={req} />, document.body);
}

/**
 * Radix positions a context menu only from a contextmenu event on its
 * trigger, so the host replays one at the requested point on an invisible
 * anchor. Each request remounts (key), which closes any menu already open.
 */
function PointMenu({ request }: { request: PointRequest }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const shown = useOpenItems(open, request.items);
  useEffect(() => {
    anchor.current?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: request.x, clientY: request.y, button: 2, buttons: 2 }),
    );
  }, [request]);
  return (
    <ContextMenuPrimitive.Root
      onOpenChange={(o) => {
        setOpen(trackReturn(o));
        if (!o) closeRequest(request);
      }}
    >
      <ContextMenuPrimitive.Trigger asChild>
        <span ref={anchor} className="ui-context-anchor" aria-hidden="true" />
      </ContextMenuPrimitive.Trigger>
      <MenuPanel items={shown} label={request.opts.label} open={open} focusFirst={request.keyboard} />
    </ContextMenuPrimitive.Root>
  );
}
