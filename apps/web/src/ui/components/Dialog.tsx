import { phrase } from "../../i18n";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, type FormEvent, type ReactNode, type RefObject } from "react";
import { useBackCloses } from "../../shell/phone/back";
import { usePhone } from "../lib/media";
import { noteOverlayClosed, returnTargetFor } from "./focusReturn";
import { fieldOwnsEscape, leaveEscapeToField } from "./escapeOwner";
import { IconButton } from "./IconButton";
import { containOverlayEvents } from "./overlayEvents";
import "./Dialog.css";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  /** Width in px: 400 (confirmations), 560 (default), 800. */
  size?: 400 | 560 | 800;
  children?: ReactNode;
  /** Buttons, right-aligned: secondary first, primary last. */
  footer?: ReactNode;
  /**
   * Makes the body and footer one form: Enter in a field submits, and a footer
   * Button with type="submit" is the default action. The event is already
   * prevented.
   */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  /** What gets focus on open; default is the first field or button. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Hides the corner close button (ConfirmDialog has Cancel instead). */
  hideClose?: boolean;
  className?: string;
}

/**
 * A modal dialog (plan section 2.5): focus is trapped, Esc, the scrim and a
 * phone's Back close it, and focus returns to what had it before, or to the menu trigger
 * when a menu item opened it. Use one only for decisions an Undo toast
 * cannot cover (section 2.6).
 */
export function Dialog({ open, onOpenChange, title, description, size = 560, children, footer, onSubmit, initialFocus, hideClose, className }: DialogProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof title === "string") title = phrase(title);
  if (typeof description === "string") description = phrase(description);
  const returnTo = useRef<HTMLElement | null>(null);
  // A layout effect runs before Radix's focus scope moves focus in.
  useLayoutEffect(() => {
    if (open) returnTo.current = returnTargetFor(document.activeElement);
  }, [open]);
  const phone = usePhone();
  useBackCloses(open && phone, () => onOpenChange(false));

  const parts = (
    <>
      {children != null && children !== false && <div className="ui-dialog-body">{children}</div>}
      {footer != null && footer !== false && <div className="ui-dialog-footer">{footer}</div>}
    </>
  );
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="ui-dialog-overlay" {...containOverlayEvents} />
        <DialogPrimitive.Content
          className={className ? `ui-dialog ${className}` : "ui-dialog"}
          data-size={size}
          // Without a description Radix would point aria-describedby at nothing (and warn).
          {...(description == null ? { "aria-describedby": undefined } : null)}
          // A field with an edit in progress reverts it first; the next Esc closes the dialog.
          onEscapeKeyDown={(e) => {
            if (fieldOwnsEscape()) leaveEscapeToField(e);
          }}
          onOpenAutoFocus={(e) => {
            const el = initialFocus?.current;
            if (el) {
              e.preventDefault();
              el.focus();
            }
          }}
          onCloseAutoFocus={(e) => {
            noteOverlayClosed();
            const el = returnTo.current;
            returnTo.current = null;
            if (el?.isConnected) {
              e.preventDefault();
              el.focus({ preventScroll: true });
            }
          }}
          {...containOverlayEvents}
        >
          <div className="ui-dialog-header">
            <DialogPrimitive.Title className="ui-dialog-title">{title}</DialogPrimitive.Title>
            {description != null && (
              // A div, not Radix's <p>, so a description may hold block content.
              <DialogPrimitive.Description asChild>
                <div className="ui-dialog-description">{description}</div>
              </DialogPrimitive.Description>
            )}
          </div>
          {onSubmit ? (
            <form
              className="ui-dialog-form"
              onSubmit={(e) => {
                e.preventDefault();
                onSubmit(e);
              }}
            >
              {parts}
            </form>
          ) : (
            parts
          )}
          {!hideClose && (
            // Last in the DOM so Tab reaches the fields first; placed top-right by CSS.
            <DialogPrimitive.Close asChild>
              <IconButton label="Close" icon={X} className="ui-dialog-close" />
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
