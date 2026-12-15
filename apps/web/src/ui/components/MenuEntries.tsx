/**
 * The item renderer shared by Menu (Radix DropdownMenu) and ContextMenu
 * (Radix ContextMenu): both pass their own primitives as a kit, so rows,
 * check marks, submenus and disabled reasons look and behave the same.
 */
import type * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import type { IconComponent } from "../icons/types";
import { usePhone } from "../lib/media";
import { ariaKeyshortcuts, Kbd } from "./Kbd";
import { warnUnexplained } from "./inactive";
import { buildMenuModel, radioForValue, type MenuActionItem, type MenuCheckboxItem, type MenuEntry, type MenuItem, type MenuRadioItem, type MenuSubmenuItem } from "./menuModel";
import { containMenuEvents } from "./overlayEvents";
import { phrase } from "../../i18n";
import { Tooltip } from "./Tooltip";
import "./Menu.css";

export interface MenuKit {
  Item: typeof DropdownMenu.Item;
  CheckboxItem: typeof DropdownMenu.CheckboxItem;
  RadioGroup: typeof DropdownMenu.RadioGroup;
  RadioItem: typeof DropdownMenu.RadioItem;
  ItemIndicator: typeof DropdownMenu.ItemIndicator;
  Sub: typeof DropdownMenu.Sub;
  SubTrigger: typeof DropdownMenu.SubTrigger;
  SubContent: typeof DropdownMenu.SubContent;
  Separator: typeof DropdownMenu.Separator;
  Label: typeof DropdownMenu.Label;
  Portal: typeof DropdownMenu.Portal;
}

/** Walks nested submenus along `path` (id ?? label), falling back cleanly if an item disappears. */
export function resolveSubmenuPath(
  items: readonly MenuItem[],
  path: readonly string[],
): { items: readonly MenuItem[]; active: MenuSubmenuItem | null } {
  let cur: readonly MenuItem[] = items;
  let active: MenuSubmenuItem | null = null;
  for (const seg of path) {
    const next = cur.find((it): it is MenuSubmenuItem => it.kind === "submenu" && (it.id ?? it.label) === seg);
    if (!next) break;
    active = next;
    cur = next.items;
  }
  return { items: cur, active };
}

/** Short label for the active radio option inside a submenu (e.g. "Graphite" next to "Theme"). */
function activeRadioHint(items: readonly MenuItem[]): string | undefined {
  const chosen = items.find((it): it is MenuRadioItem => it.kind === "radio" && it.checked);
  if (!chosen) return undefined;
  return chosen.label.replace(/ \((dark|light)\)$/, "").replace("Same as system", "System");
}

/**
 * Menus are written in English across the app; every row's label and
 * disabled reason shows in the interface language when the phrasebook
 * (i18n/phrases) has it. Only whole labels match, so "Sketch 1" or a
 * document's name is never translated. The header (who is signed in) is
 * left alone.
 */
function localizeItem(item: MenuItem): MenuItem {
  if (!("label" in item) || typeof item.label !== "string") return item;
  const out = { ...item, label: phrase(item.label) } as MenuItem & { disabledReason?: string; items?: MenuItem[]; id?: string };
  if ("disabledReason" in item && typeof item.disabledReason === "string") out.disabledReason = phrase(item.disabledReason);
  if (item.kind === "submenu") {
    out.id = item.id ?? item.label;
    out.items = item.items.map(localizeItem);
  }
  return out;
}

export function MenuEntries({ items, kit }: { items: readonly MenuItem[]; kit: MenuKit }) {
  const phone = usePhone();
  const [subPath, setSubPath] = useState<string[]>([]);
  const resolved = phone && subPath.length > 0 ? resolveSubmenuPath(items, subPath) : { items, active: null };
  const localized = resolved.items.map(localizeItem);
  const { entries, indicatorColumn } = buildMenuModel(localized);
  const pushSub = (sub: MenuSubmenuItem) => setSubPath((p) => [...p, sub.id ?? sub.label]);
  const popSub = () => setSubPath((p) => p.slice(0, -1));
  const activeLabel = resolved.active ? phrase(resolved.active.label) : null;

  return (
    <>
      {activeLabel && (
        <div className="ui-menu-back-wrap">
          <kit.Item
            className="ui-menu-item ui-menu-back"
            textValue={`Back from ${activeLabel}`}
            onSelect={(ev) => {
              ev.preventDefault();
              popSub();
            }}
          >
            <span className="ui-menu-lead">
              <ChevronLeft size={16} aria-hidden="true" />
            </span>
            <span className="ui-menu-text">{activeLabel}</span>
          </kit.Item>
          <kit.Separator className="ui-menu-separator" />
        </div>
      )}
      {entries.map((e) => renderEntry(e, kit, indicatorColumn, phone, pushSub))}
    </>
  );
}

function renderEntry(
  e: MenuEntry,
  kit: MenuKit,
  lead: boolean,
  drillSubmenus: boolean,
  onOpenSub: (s: MenuSubmenuItem) => void,
) {
  switch (e.type) {
    case "separator":
      return <kit.Separator key={e.key} className="ui-menu-separator" />;
    case "label":
      return (
        <kit.Label key={e.key} className="ui-menu-label">
          {e.item.label}
        </kit.Label>
      );
    case "header":
      return (
        <kit.Label key={e.key} className="ui-menu-header">
          {e.item.leading != null && <span className="ui-menu-header-lead">{e.item.leading}</span>}
          <span className="ui-menu-header-text">
            <span className="ui-menu-header-title">{e.item.title}</span>
            {e.item.subtitle && <span className="ui-menu-header-subtitle">{e.item.subtitle}</span>}
          </span>
        </kit.Label>
      );
    case "item":
      return <ActionRow key={e.key} item={e.item} kit={kit} lead={lead} />;
    case "checkbox":
      return <CheckboxRow key={e.key} item={e.item} kit={kit} lead={lead} />;
    case "submenu":
      return drillSubmenus ? (
        <DrillSubmenuRow key={e.key} item={e.item} kit={kit} lead={lead} onOpen={() => onOpenSub(e.item)} />
      ) : (
        <SubmenuRow key={e.key} item={e.item} kit={kit} lead={lead} />
      );
    case "radio-group":
      return (
        <kit.RadioGroup key={e.key} value={e.value} onValueChange={(v) => radioForValue(e.items, v)?.onSelect()}>
          {e.items.map((r, i) => (
            <RadioRow key={r.id ?? `${r.value}#${i}`} item={r} kit={kit} lead={lead} />
          ))}
        </kit.RadioGroup>
      );
  }
}

/** Selecting a disabled item does nothing and leaves the menu open, like a native menu. */
const keepOpen = (ev: Event) => ev.preventDefault();
/**
 * The press that chose an item. Radix's select event carries no `detail`
 * (react-menu 2.2: no originalEvent), so the row records its own key or
 * pointer press just before Radix handles it.
 */
interface Choice {
  key: string | null;
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}
let lastChoice: Choice = { key: null, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };
const recordChoice = (e: { key?: string; altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
  lastChoice = { key: e.key ?? null, altKey: e.altKey, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey };
};
const choiceOf = (ev: Event): Choice => (ev as CustomEvent<{ originalEvent?: Choice }>).detail?.originalEvent ?? lastChoice;
const keepOpenWithModifier = (ev: Event) => {
  const o = choiceOf(ev);
  if (o.shiftKey || o.ctrlKey || o.metaKey) ev.preventDefault();
};

/** A click or Space ticks and leaves the list open; Enter ticks and closes it (pick one, back to the field). */
const keepOpenUnlessEnter = (ev: Event) => {
  const o = choiceOf(ev);
  if (o.key !== "Enter" || o.shiftKey || o.ctrlKey || o.metaKey) ev.preventDefault();
};

/** A disabled row says why in a tooltip beside it; keyboard focus shows it too. */
function explained(row: ReactElement, item: { disabled?: boolean; disabledReason?: string }) {
  if (!item.disabled || !item.disabledReason) return row;
  return (
    <Tooltip content={item.disabledReason} side="right" align="center">
      {row}
    </Tooltip>
  );
}

function ActionRow({ item, kit, lead }: { item: MenuActionItem; kit: MenuKit; lead: boolean }) {
  warnUnexplained("Menu item", item.label, item.disabled, item.disabledReason);
  const inactive = !!item.disabled;
  const row = (
    <kit.Item
      className="ui-menu-item"
      textValue={item.label}
      // Radix makes disabled items unfocusable; APG menus keep them focusable so
      // keyboard users can reach the reason. Activation is cancelled instead.
      aria-disabled={inactive || undefined}
      data-inactive={inactive ? "" : undefined}
      data-danger={item.danger ? "" : undefined}
      aria-keyshortcuts={item.shortcut ? ariaKeyshortcuts(item.shortcut) : undefined}
      onSelect={inactive ? keepOpen : () => item.onSelect()}
    >
      <RowContent lead={lead} icon={item.icon} label={item.label} shortcut={item.shortcut} />
    </kit.Item>
  );
  return explained(row, item);
}

function RadioRow({ item, kit, lead }: { item: MenuRadioItem; kit: MenuKit; lead: boolean }) {
  warnUnexplained("Menu item", item.label, item.disabled, item.disabledReason);
  const row = (
    <kit.RadioItem
      value={item.value}
      className="ui-menu-item"
      textValue={item.label}
      aria-disabled={item.disabled || undefined}
      data-inactive={item.disabled ? "" : undefined}
      onSelect={item.disabled ? keepOpen : undefined}
    >
      <RowContent lead={lead} indicator={<kit.ItemIndicator className="ui-menu-indicator"><span className="ui-menu-radio-dot" /></kit.ItemIndicator>} label={item.label} />
    </kit.RadioItem>
  );
  return explained(row, item);
}

function CheckboxRow({ item, kit, lead }: { item: MenuCheckboxItem; kit: MenuKit; lead: boolean }) {
  warnUnexplained("Menu item", item.label, item.disabled, item.disabledReason);
  const inactive = !!item.disabled;
  return explained(
    <kit.CheckboxItem
      className="ui-menu-item"
      textValue={item.label}
      checked={item.checked}
      // Radix calls onCheckedChange even when onSelect is cancelled, so a disabled item gets none.
      onCheckedChange={inactive ? undefined : item.onAlt ? (v) => (lastChoice.altKey ? item.onAlt?.() : item.onCheckedChange(v)) : item.onCheckedChange}
      onSelect={inactive ? keepOpen : item.stay ? keepOpenUnlessEnter : item.multi ? keepOpenWithModifier : undefined}
      onKeyDown={recordChoice}
      onPointerDown={recordChoice}
      onPointerUp={recordChoice}
      // Radix moves focus to the highlighted row, for the pointer and the arrow keys alike.
      onFocus={item.onHighlight ? () => item.onHighlight?.(true) : undefined}
      onBlur={item.onHighlight ? () => item.onHighlight?.(false) : undefined}
      aria-disabled={inactive || undefined}
      data-inactive={inactive ? "" : undefined}
      data-muted={item.muted ? "" : undefined}
      aria-keyshortcuts={item.shortcut ? ariaKeyshortcuts(item.shortcut) : undefined}
    >
      <RowContent
        lead={lead}
        indicator={<kit.ItemIndicator className="ui-menu-indicator"><Check size={16} /></kit.ItemIndicator>}
        label={item.label}
        shortcut={item.shortcut}
      />
    </kit.CheckboxItem>,
    item,
  );
}

/** Mobile phone submenu: drills into the same viewport-clamped menu panel instead of an off-screen flyout. */
function DrillSubmenuRow({ item, kit, lead, onOpen }: { item: MenuSubmenuItem; kit: MenuKit; lead: boolean; onOpen: () => void }) {
  const empty = item.items.length === 0;
  const hint = activeRadioHint(item.items);
  return (
    <kit.Item
      className="ui-menu-item ui-menu-subtrigger"
      textValue={item.label}
      aria-disabled={empty || undefined}
      data-inactive={empty ? "" : undefined}
      onSelect={(ev) => {
        ev.preventDefault();
        if (!empty) onOpen();
      }}
    >
      <RowContent
        lead={lead}
        icon={item.icon}
        label={item.label}
        trailing={
          <span className="ui-menu-subtrail">
            {hint && <span className="ui-menu-hint">{hint}</span>}
            <ChevronRight className="ui-menu-chevron" size={16} />
          </span>
        }
      />
    </kit.Item>
  );
}

function SubmenuRow({ item, kit, lead }: { item: MenuSubmenuItem; kit: MenuKit; lead: boolean }) {
  const empty = item.items.length === 0;
  return (
    <kit.Sub>
      <kit.SubTrigger className="ui-menu-item" textValue={item.label} disabled={empty} data-inactive={empty ? "" : undefined}>
        <RowContent lead={lead} icon={item.icon} label={item.label} trailing={<ChevronRight className="ui-menu-chevron" size={16} />} />
      </kit.SubTrigger>
      <kit.Portal>
        <kit.SubContent className="ui-menu" sideOffset={6} alignOffset={-5} collisionPadding={8} sticky="always" loop {...containMenuEvents}>
          <MenuEntries items={item.items} kit={kit} />
        </kit.SubContent>
      </kit.Portal>
    </kit.Sub>
  );
}

function RowContent({ lead, icon: Icon, indicator, label, shortcut, trailing }: {
  lead: boolean;
  icon?: IconComponent;
  indicator?: ReactNode;
  label: string;
  shortcut?: string;
  trailing?: ReactNode;
}) {
  return (
    <>
      {lead && <span className="ui-menu-lead">{indicator ?? (Icon ? <Icon size={16} aria-hidden="true" /> : null)}</span>}
      <span className="ui-menu-text">{label}</span>
      {/* Hidden from the accessible name, which must stay the label; aria-keyshortcuts carries it. */}
      {shortcut && (
        <span className="ui-menu-kbd" aria-hidden="true">
          <Kbd shortcut={shortcut} variant="text" />
        </span>
      )}
      {trailing}
    </>
  );
}
