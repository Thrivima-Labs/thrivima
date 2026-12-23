import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useBackCloses } from "../../shell/phone/back";
import { usePhone } from "../lib/media";
import { noteOverlayClosed, setMenuReturnTarget } from "./focusReturn";
import { MenuEntries, type MenuKit } from "./MenuEntries";
import { resolveMenuItems, type MenuItem, type MenuItemsSource } from "./menuModel";
import { containMenuEvents } from "./overlayEvents";
import "./Menu.css";

export type {
  MenuActionItem,
  MenuCheckboxItem,
  MenuHeaderItem,
  MenuItem,
  MenuItemsSource,
  MenuLabelItem,
  MenuRadioItem,
  MenuSeparatorItem,
  MenuSubmenuItem,
} from "./menuModel";

export interface MenuProps {
  /** One element that accepts a ref and spreads props (Button, IconButton). It gets aria-haspopup and aria-expanded. */
  trigger: ReactElement;
  /** A list, or a function called on every open so labels and enabled states are current. */
  items: MenuItem[] | (() => MenuItem[]);
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  /** Added to the trigger, so owners keep e2e classes. */
  className?: string;
  /** Added to the menu panel. */
  contentClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The menu's accessible name; defaults to the trigger's. */
  label?: string;
  /** Default true: outside pointer events are blocked while open. False lets the gallery pin one open. */
  modal?: boolean;
  /** Hide the panel while its trigger is scrolled out of view (a menu left open in a scrolling panel). */
  hideWhenDetached?: boolean;
  /** Where focus goes when the menu closes, instead of the trigger (a field whose list this is). */
  returnFocusTo?: () => HTMLElement | null;
}

const dropdownKit: MenuKit = {
  Item: DropdownMenu.Item,
  CheckboxItem: DropdownMenu.CheckboxItem,
  RadioGroup: DropdownMenu.RadioGroup,
  RadioItem: DropdownMenu.RadioItem,
  ItemIndicator: DropdownMenu.ItemIndicator,
  Sub: DropdownMenu.Sub,
  SubTrigger: DropdownMenu.SubTrigger,
  SubContent: DropdownMenu.SubContent,
  Separator: DropdownMenu.Separator,
  Label: DropdownMenu.Label,
  Portal: DropdownMenu.Portal,
};

/**
 * A dropdown menu (plan section 2.5): opens on click, Enter, Space or ↓, never
 * on hover; portalled with collision handling; closes on select, Esc or an
 * outside click and returns focus to the trigger.
 */
export function Menu({ trigger, items, align = "start", side = "bottom", className, contentClassName, open, onOpenChange, label, modal = true, hideWhenDetached, returnFocusTo }: MenuProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const shown = useOpenItems(isOpen, items);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isOpen) setMenuReturnTarget(triggerRef.current);
  }, [isOpen]);
  const change = (o: boolean) => {
    setOwnOpen(o);
    onOpenChange?.(o);
  };
  const phone = usePhone();
  useBackCloses(isOpen && phone, () => change(false));
  return (
    <DropdownMenu.Root
      open={isOpen}
      onOpenChange={change}
      modal={modal}
    >
      <DropdownMenu.Trigger asChild className={className} ref={triggerRef}>
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={contentClassName ? `ui-menu ${contentClassName}` : "ui-menu"}
          side={side}
          align={align}
          sideOffset={4}
          collisionPadding={8}
          sticky="always"
          hideWhenDetached={hideWhenDetached}
          loop
          // Focus is about to go back to the trigger: its tooltip must not pop up on that focus.
          onCloseAutoFocus={(e) => {
            noteOverlayClosed();
            const to = returnFocusTo?.();
            if (to) {
              e.preventDefault();
              to.focus();
            }
          }}
          {...(label ? { "aria-label": label, "aria-labelledby": undefined } : null)}
          {...containMenuEvents}
        >
          <MenuEntries items={shown} kit={dropdownKit} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Resolves a lazy item list when the menu opens, and keeps the last list
 * while it animates closed so the panel does not empty as it fades.
 */
export function useOpenItems(open: boolean, source: MenuItemsSource): MenuItem[] {
  const live = useMemo(() => (open ? resolveMenuItems(source) : null), [open, source]);
  const last = useRef<MenuItem[]>([]);
  useEffect(() => {
    if (live) last.current = live;
  }, [live]);
  return live ?? last.current;
}
