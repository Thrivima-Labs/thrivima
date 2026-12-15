import { phrase } from "../../i18n";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { useContext, useRef, useState, type FocusEvent, type ReactElement, type ReactNode } from "react";
import { overlayJustClosed, popupOpenFrom } from "./focusReturn";
import { lastInputWasKeyboard, trackInputModality } from "./inputModality";
import { Kbd, spokenShortcut } from "./Kbd";
import { TOOLTIP_DELAY, TOOLTIP_SKIP_DELAY, UiProviderContext } from "./providerContext";
import "./Tooltip.css";

export interface TooltipProps {
  content: ReactNode;
  shortcut?: string;
  description?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  disabled?: boolean;
  /** One element that accepts a ref and spreads props onto a DOM node (Button, IconButton, a native element). */
  children: ReactElement;
  /**
   * What assistive tech reads as the trigger's description. Defaults to the
   * content, description and shortcut. IconButton passes only the parts that
   * are not already its accessible name; an empty string adds no description.
   */
  ariaLabel?: string;
  /** Controlled open state (the gallery pins tooltips open with it). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Radix Tooltip with our content layout: label, shortcut chips and an
 * optional one-line description. Opens on hover after 400 ms and on keyboard
 * focus, never on touch (plan section 2.5). It stays shut while its trigger's
 * own menu or popover is open (a click within the hover delay used to let it
 * open over the menu's first rows, S4), after a press on the trigger until
 * the pointer leaves, and when focus comes back to the trigger from a closing
 * overlay (S6). It never takes clicks meant for the controls under it.
 */
export function Tooltip({ content, shortcut, description, side = "top", align = "center", disabled, children, ariaLabel, open, onOpenChange }: TooltipProps) {
  // Plain-text tips are written in English; show them in the interface language (i18n phrasebook).
  if (typeof content === "string") content = phrase(content);
  description = phrase(description);
  const inProvider = useContext(UiProviderContext);
  trackInputModality();
  const [ownOpen, setOwnOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  const empty = (content == null || content === "") && !shortcut && !description;
  if (disabled || empty) return children;
  const label = ariaLabel ?? accessibleText(content, description, shortcut);
  const change = (next: boolean) => {
    // A pending hover-open fires after a quick click opened the trigger's menu: veto it.
    if (next && (pressed.current || popupOpenFrom(trigger.current))) return;
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  const tip = (
    <TooltipPrimitive.Root open={open ?? ownOpen} onOpenChange={change}>
      <TooltipPrimitive.Trigger
        asChild
        ref={trigger}
        onPointerDown={() => {
          pressed.current = true;
          setOwnOpen(false);
        }}
        onPointerLeave={() => {
          pressed.current = false;
        }}
        onFocus={(e) => {
          if (!openOnKeyboardFocusOnly(e)) return;
          // Opened here, not left to Radix: its own handler skips focus for good once a press was not seen ending (a modal menu took the pointerup).
          pressed.current = false;
          change(true);
        }}
        onBlur={() => {
          pressed.current = false;
        }}
        // An empty description would make screen readers repeat the name.
        {...(label === "" ? { "aria-describedby": undefined } : null)}
      >
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          className="ui-tooltip"
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={label || undefined}
        >
          {(content != null || shortcut) && (
            <span className="ui-tooltip-row">
              {content != null && content !== "" && <span className="ui-tooltip-label">{content}</span>}
              {shortcut && <Kbd shortcut={shortcut} className="ui-tooltip-kbd" />}
            </span>
          )}
          {description && <span className="ui-tooltip-desc">{description}</span>}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
  return inProvider ? tip : (
    <TooltipPrimitive.Provider delayDuration={TOOLTIP_DELAY} skipDelayDuration={TOOLTIP_SKIP_DELAY}>
      {tip}
    </TooltipPrimitive.Provider>
  );
}

function accessibleText(content: ReactNode, description?: string, shortcut?: string): string | undefined {
  if (content != null && typeof content !== "string" && typeof content !== "number") return undefined;
  const parts = [content == null ? "" : String(content), description ?? "", shortcut ? spokenShortcut(shortcut) : ""];
  return parts.filter(Boolean).join(". ");
}

/**
 * Focus handed back by a closing menu or dialog after a click would otherwise
 * pop the tooltip; only focus that follows keyboard use opens it, and not the
 * focus a closing overlay returns (Esc or Enter in a menu is keyboard use
 * too). Preventing the event skips Radix's own focus handler.
 */
function openOnKeyboardFocusOnly(e: FocusEvent<HTMLElement>): boolean {
  if (lastInputWasKeyboard() && !overlayJustClosed()) return true;
  e.preventDefault();
  return false;
}
