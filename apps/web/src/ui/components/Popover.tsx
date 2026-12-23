import { phrase } from "../../i18n";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type ComponentPropsWithoutRef, type ReactElement, type ReactNode, type RefObject, useState } from "react";
import { useBackCloses } from "../../shell/phone/back";
import { usePhone } from "../lib/media";
import { noteOverlayClosed } from "./focusReturn";
import { fieldOwnsEscape, leaveEscapeToField } from "./escapeOwner";
import { containOverlayEvents } from "./overlayEvents";
import "./Popover.css";

type ContentProps = ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>;
/** The event Radix passes to the outside-interaction handlers (a press or a focus outside the panel). */
export type PopoverOutsideEvent = Parameters<NonNullable<ContentProps["onInteractOutside"]>>[0];

export interface PopoverProps {
  /** One element that accepts a ref and spreads props (Button, IconButton). */
  trigger: ReactElement;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Added to the panel. */
  className?: string;
  /** The panel's accessible name (it is a non-modal dialog), e.g. "New branch". */
  label?: string;
  /**
   * Whether a press (or focus) outside closes it. Default true. False keeps it
   * open until Esc or its own buttons (a popover filled by clicking in the
   * canvas, like Mirror); a function decides from the outside target:
   * `(t) => !t.closest(".studio-view")`.
   */
  dismissOnOutsidePress?: boolean | ((target: Element) => boolean);
  /** What gets focus on open; default the first focusable element. False leaves focus where it was. */
  initialFocus?: RefObject<HTMLElement | null> | false;
  /** Radix's handlers, passed through; `e.preventDefault()` keeps it open (or keeps focus where it is). */
  onInteractOutside?: (e: PopoverOutsideEvent) => void;
  onPointerDownOutside?: ContentProps["onPointerDownOutside"];
  onFocusOutside?: ContentProps["onFocusOutside"];
  onEscapeKeyDown?: ContentProps["onEscapeKeyDown"];
  onOpenAutoFocus?: ContentProps["onOpenAutoFocus"];
  onCloseAutoFocus?: ContentProps["onCloseAutoFocus"];
}

/**
 * A small anchored panel for inline forms: new branch, rename version, a
 * fillet radius (plan section 2.5). Focus moves in on open; Esc or an outside
 * click closes it and focus returns to the trigger. Rendered into <body>, so
 * a header or panel with overflow hidden never clips it.
 */
export function Popover({
  trigger,
  children,
  side = "bottom",
  align = "start",
  open,
  onOpenChange,
  className,
  label,
  dismissOnOutsidePress = true,
  initialFocus,
  onInteractOutside,
  onPointerDownOutside,
  onFocusOutside,
  onEscapeKeyDown,
  onOpenAutoFocus,
  onCloseAutoFocus,
}: PopoverProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook).
  if (typeof label === "string") label = phrase(label);
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const change = (o: boolean) => {
    setOwnOpen(o);
    onOpenChange?.(o);
  };
  const phone = usePhone();
  useBackCloses(isOpen && phone, () => change(false));
  return (
    <PopoverPrimitive.Root open={isOpen} onOpenChange={change}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          className={className ? `ui-popover ${className}` : "ui-popover"}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={label}
          onPointerDownOutside={onPointerDownOutside}
          onFocusOutside={onFocusOutside}
          // Radix calls this after either handler above, for presses and for focus moving out.
          onInteractOutside={(e) => {
            onInteractOutside?.(e);
            if (e.defaultPrevented || dismissOnOutsidePress === true) return;
            const target = e.target instanceof Element ? e.target : null;
            if (dismissOnOutsidePress === false || (target && !dismissOnOutsidePress(target))) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            onEscapeKeyDown?.(e);
            // A field with an edit in progress reverts it first; the next Esc closes the popover.
            if (!e.defaultPrevented && fieldOwnsEscape()) leaveEscapeToField(e);
          }}
          onOpenAutoFocus={(e) => {
            onOpenAutoFocus?.(e);
            if (e.defaultPrevented || initialFocus === undefined) return;
            e.preventDefault();
            if (initialFocus) initialFocus.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(e) => {
            // Focus is about to go back to the trigger: its tooltip must not pop up on that focus.
            noteOverlayClosed();
            onCloseAutoFocus?.(e);
          }}
          {...containOverlayEvents}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
