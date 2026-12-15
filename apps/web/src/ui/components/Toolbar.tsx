/**
 * Toolbar family (plan section 2.5): a data-driven row of tool groups that
 * never scrolls. Labels collapse by priority and groups move into "More" as
 * the row narrows (see toolbarLayout.ts); widths come from a hidden replica of
 * every tool in both forms, so the row is laid out before it is painted.
 *
 * Accessibility: role=toolbar with one Tab stop and roving focus (←/→,
 * Home/End); ↓ opens a split's or menu's list. Every tool's accessible name is
 * its label at every width; shortcuts go to aria-keyshortcuts and tooltips.
 * Disabled tools stay focusable (aria-disabled) so their reason can be read.
 */
import { phrase } from "../../i18n";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  createContext,
  forwardRef,
  Fragment,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { IconComponent } from "../icons/types";
import { usePersistentState } from "../lib/persist";
import { type DisabledProps, disabledOf, warnUnexplained } from "./inactive";
import { ariaKeyshortcuts, spokenShortcut } from "./Kbd";
import { Menu, type MenuItem } from "./Menu";
import { Tooltip } from "./Tooltip";
import {
  hasMenuForm,
  layoutToolbar,
  type LayoutMetrics,
  type MeasuredGroup,
  overflowMenuItems,
  type PlainMenuItem,
  splitCurrent,
  splitMenuItems,
  type ToolbarPriority,
} from "./toolbarLayout";
import "./Toolbar.css";
import { cx } from "./cx";

/**
 * How a studio's main toolbar is laid out (Preferences → Layout, screenLayout.ts): along a side, or with icons
 * only. StudioLayout provides it; every other toolbar keeps the default, and a toolbar resets it for anything
 * rendered inside it.
 */
export interface ToolbarMode {
  vertical: boolean;
  iconsOnly: boolean;
  /** Compact screens (slide-down ribbon on phones & tablets): keep every tool in a smooth horizontally scrollable strip instead of collapsing into More. */
  scrollable?: boolean;
}
const DEFAULT_MODE: ToolbarMode = { vertical: false, iconsOnly: false, scrollable: false };
export const ToolbarModeContext = createContext<ToolbarMode>(DEFAULT_MODE);

export interface ToolbarItemOwnProps {
  id: string;
  label: string;
  icon?: IconComponent;
  shortcut?: string;
  /** 1 never overflows at 1024 px or wider. Defaults to the group's priority, else 2. */
  priority?: ToolbarPriority;
  kind?: "button" | "split" | "menu" | "custom";
  onClick?: () => void;
  /** Split: the family (the item's own action is added first when missing). Menu: its entries. */
  items?: MenuItem[];
  pressed?: boolean;
  /** Custom content; `compact` is true once the toolbar wants it without a label. */
  render?: (compact: boolean) => ReactNode;
  className?: string;
  /** Keeps its label until everything else has collapsed (Sketch, Finish sketch). */
  keepLabel?: boolean;
  /** One line for the tooltip, under the label and shortcut. */
  description?: string;
  /** "primary" fills the button with the accent (Finish sketch). */
  variant?: "default" | "primary";
  /** Accessible name of a split's list button; defaults to "<label> options". */
  menuLabel?: string;
  /** Split only: false keeps the main button on the item's own action instead of the last one used. */
  remember?: boolean;
}

/** A tool. `disabled` needs a `disabledReason`: disabled tools stay visible and focusable, with the reason in their tooltip. */
export type ToolbarItem = ToolbarItemOwnProps & DisabledProps;

export interface ToolbarGroup {
  id: string;
  label: string;
  /** Order in which groups move into More (4 first). Defaults to the group's most important item. */
  priority?: ToolbarPriority;
  items: ToolbarItem[];
}

export interface ToolbarProps {
  "aria-label": string;
  /** Item ids must be unique across groups; they key the layout, the arrow-key order and split memory. */
  groups: ToolbarGroup[];
  /** Pinned at the start; never collapses. ToolbarButtons here join the arrow-key order. */
  leading?: ReactNode;
  /** Pinned at the end (Find tool; Finish sketch and Cancel); never collapses. */
  trailing?: ReactNode;
  className?: string;
  /** Namespace for what split buttons remember; defaults to the aria-label. */
  persistKey?: string;
  /** Label of the overflow button. Keep "More" unless the e2e helpers change too. */
  moreLabel?: string;
  /**
   * Where focus goes after a button or menu of the toolbar has done its job
   * (an editor's canvas), so the next typed key reaches the work and not the
   * button. Focus that something else took on purpose (a panel's field) stays.
   */
  returnFocusTo?: () => HTMLElement | null;
}


// ------------------------------------------------------------ roving focus

interface Roving {
  current: string | null;
  setCurrent: (key: string) => void;
}
// Pure annotations keep an unused toolbar out of production builds (the dev gallery imports it).
const RovingContext = /* @__PURE__ */ createContext<Roving | null>(null);
/** The toolbar's focus return for its menus (see `ToolbarProps.returnFocusTo`). */
const FocusReturnContext = /* @__PURE__ */ createContext<(() => HTMLElement | null) | undefined>(undefined);

/** Tab-stop props for an element that joins the toolbar's arrow-key order. */
function useStop(key: string) {
  const ctx = useContext(RovingContext);
  return {
    "data-tb-stop": key,
    tabIndex: ctx ? (ctx.current === key ? 0 : -1) : undefined,
    claim: ctx ? () => ctx.setCurrent(key) : undefined,
  };
}

const TEXT_ENTRY = "input:not([type=button]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=reset]), textarea, select, [contenteditable=''], [contenteditable='true'], [role=combobox], [role=textbox]";

const liveStops = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-tb-stop]")).filter((el) => el.getClientRects().length > 0);

// ------------------------------------------------------------ buttons

function Face({ label, icon: Icon, showLabel, caret }: { label: string; icon?: IconComponent; showLabel: boolean; caret?: boolean }) {
  return (
    <>
      {Icon && <Icon className="ui-tb-icon" size={20} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
      {showLabel && <span className="ui-tb-label">{label}</span>}
      {caret && <ChevronDown className="ui-tb-caret" size={12} strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />}
    </>
  );
}

export interface ToolbarButtonOwnProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label" | "disabled"> {
  label: string;
  icon?: IconComponent;
  shortcut?: string;
  description?: string;
  /** Icon only; the label stays the accessible name. Ignored without an icon. */
  compact?: boolean;
  pressed?: boolean;
  variant?: "default" | "primary";
  /** A small chevron after the label: the button opens a list. */
  caret?: boolean;
  /** Key in the toolbar's arrow-key order; defaults to the label. */
  stopKey?: string;
  tooltipSide?: "top" | "bottom" | "left" | "right";
}

/** `disabled` needs a `disabledReason`, shown in the tooltip. */
export type ToolbarButtonProps = ToolbarButtonOwnProps & DisabledProps;

/** One toolbar button. Usable in `leading`/`trailing`, where it joins the arrow-key order. */
export const ToolbarButton = /* @__PURE__ */ forwardRef<HTMLButtonElement, ToolbarButtonProps>(function ToolbarButton(
  { label, icon, shortcut, description, compact, pressed, disabled, disabledReason, variant, caret, stopKey, tooltipSide = "bottom", className, onClick, onFocus, type = "button", ...rest },
  ref,
) {
  warnUnexplained("Toolbar button", label, disabled, disabledReason);
  // The stop key stays the English label, so a remembered position survives a language change.
  const stop = useStop(stopKey ?? label);
  label = phrase(label);
  description = phrase(description);
  disabledReason = phrase(disabledReason);
  const showLabel = !compact || !icon;
  const tipDescription = disabled ? (disabledReason ?? description) : description;
  return (
    <Tooltip
      content={label}
      shortcut={shortcut}
      description={tipDescription}
      side={tooltipSide}
      // The label is already the button's name; the description adds only the rest.
      ariaLabel={[tipDescription, shortcut ? spokenShortcut(shortcut) : ""].filter(Boolean).join(". ")}
    >
      <button
        ref={ref}
        type={type}
        {...rest}
        className={cx("ui-tb-btn", !showLabel && "is-compact", caret && "has-caret", variant === "primary" && "is-primary", className)}
        aria-label={label}
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
        aria-keyshortcuts={shortcut ? ariaKeyshortcuts(shortcut) : undefined}
        data-tb-stop={stop["data-tb-stop"]}
        tabIndex={stop.tabIndex}
        onFocus={(e) => {
          onFocus?.(e);
          stop.claim?.();
        }}
        // aria-disabled keeps the button focusable for its reason; the click must still do nothing.
        onClick={disabled ? (e) => e.preventDefault() : onClick}
      >
        <Face label={label} icon={icon} showLabel={showLabel} caret={caret} />
      </button>
    </Tooltip>
  );
});

interface ChevronProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> {
  label: string;
  stopKey: string;
  /** Why the split is disabled: the list half says so too. */
  reason?: string;
}

/** The list half of a split button. */
const ToolbarChevron = /* @__PURE__ */ forwardRef<HTMLButtonElement, ChevronProps>(function ToolbarChevron({ label, stopKey, disabled, reason, className, onFocus, type = "button", ...rest }, ref) {
  const stop = useStop(stopKey);
  const why = disabled ? reason : undefined;
  return (
    <Tooltip content={label} description={why} side="bottom" ariaLabel={why ?? ""}>
      <button
        ref={ref}
        type={type}
        {...rest}
        className={cx("ui-tb-btn ui-tb-chevron", className)}
        aria-label={label}
        aria-disabled={disabled || undefined}
        data-tb-stop={stop["data-tb-stop"]}
        tabIndex={stop.tabIndex}
        onFocus={(e) => {
          onFocus?.(e);
          stop.claim?.();
        }}
      >
        <ChevronDown size={12} strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
      </button>
    </Tooltip>
  );
});

/** A thin divider for `leading`/`trailing` content; groups get theirs automatically. */
export function ToolbarSeparator() {
  return <span className="ui-tb-sep" aria-hidden="true" />;
}

interface SplitProps {
  item: ToolbarItem;
  compact: boolean;
  current: PlainMenuItem;
  remember: (itemId: string, key: string) => void;
}

/** Main action plus a list of its family; the main action is the last member used. */
export function ToolbarSplitButton({ item, compact, current, remember }: SplitProps) {
  const [open, setOpen] = useState(false);
  const focusBack = useContext(FocusReturnContext);
  const isDefault = current.id === item.id || current.label === item.label;
  // The whole split is off when the item is; otherwise the main half follows the member it shows.
  const mainDisabled: DisabledProps = item.disabled ? disabledOf(item) : disabledOf(current);
  const menuLabel = item.menuLabel ?? `${item.label} options`;
  return (
    <div className={cx("ui-tb-split", item.className)}>
      <ToolbarButton
        stopKey={item.id}
        label={current.label}
        icon={current.icon ?? item.icon}
        shortcut={current.shortcut}
        description={isDefault ? item.description : undefined}
        compact={compact}
        // A tool split (Fillet, Mirror) shows when one of its family is armed, as a plain tool button does.
        pressed={item.pressed}
        {...mainDisabled}
        variant={item.variant}
        className="ui-tb-split-main"
        onClick={() => current.onSelect()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !item.disabled && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      />
      {item.disabled ? (
        <ToolbarChevron stopKey={`${item.id}:list`} label={menuLabel} disabled reason={item.disabledReason} />
      ) : (
        <Menu
          trigger={<ToolbarChevron stopKey={`${item.id}:list`} label={menuLabel} />}
          items={() => splitMenuItems(item, remember)}
          open={open}
          onOpenChange={setOpen}
          label={item.label}
          returnFocusTo={focusBack}
        />
      )}
    </div>
  );
}

/** A button that opens a list (Boolean, Plane). */
export function ToolbarMenuButton({ item, compact }: { item: ToolbarItem; compact: boolean }) {
  const focusBack = useContext(FocusReturnContext);
  const button = (
    <ToolbarButton
      stopKey={item.id}
      label={item.label}
      icon={item.icon}
      shortcut={item.shortcut}
      description={item.description}
      compact={compact}
      caret
      {...disabledOf(item)}
      variant={item.variant}
      className={item.className}
    />
  );
  if (item.disabled) return button;
  return <Menu trigger={button} items={item.items ?? []} label={item.label} returnFocusTo={focusBack} />;
}

// ------------------------------------------------------------ measuring

type Widths = Record<string, { full: number; compact: number }>;
type CustomWidths = Record<string, { full?: number; compact?: number }>;

const isMemory = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");

const itemPriority = (it: ToolbarItem, g: ToolbarGroup): ToolbarPriority => it.priority ?? g.priority ?? 2;

/** What the measuring replica shows for an item: a split shows its current member. */
interface Shown {
  item: ToolbarItem;
  label: string;
  icon?: IconComponent;
}

function Replica({ shown, compact }: { shown: Shown; compact: boolean }) {
  const { item, label, icon } = shown;
  const data = { "data-m-id": item.id, "data-m-state": compact ? "compact" : "full" };
  const showLabel = !compact || !icon;
  const btn = cx("ui-tb-btn", !showLabel && "is-compact", item.kind === "menu" && "has-caret", item.variant === "primary" && "is-primary");
  if (item.kind === "split") {
    return (
      <span className="ui-tb-split" {...data}>
        <span className={cx(btn, "ui-tb-split-main")}>
          <Face label={label} icon={icon} showLabel={showLabel} />
        </span>
        <span className="ui-tb-btn ui-tb-chevron">
          <ChevronDown size={12} strokeWidth={2} absoluteStrokeWidth />
        </span>
      </span>
    );
  }
  return (
    <span className={btn} {...data}>
      <Face label={label} icon={icon} showLabel={showLabel} caret={item.kind === "menu"} />
    </span>
  );
}

// ------------------------------------------------------------ toolbar

export function Toolbar({ groups, leading, trailing, className, persistKey, moreLabel = "More", returnFocusTo, ...aria }: ToolbarProps) {
  const mode = useContext(ToolbarModeContext);
  const vertical = mode.vertical;
  const scrollable = !!mode.scrollable && !vertical;
  // A column has room for icons only; names stay in tooltips and accessible names.
  const iconsOnly = mode.iconsOnly || vertical;
  const label = aria["aria-label"];
  const rootRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const verticalRef = useRef(vertical);
  verticalRef.current = vertical;
  const measureRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  const [widths, setWidths] = useState<Widths | null>(null);
  const [metrics, setMetrics] = useState<LayoutMetrics>({ gap: 0, separator: 0, more: 0 });
  const [customWidths, setCustomWidths] = useState<CustomWidths>({});
  const [measureEpoch, setMeasureEpoch] = useState(0);
  const measured = useRef(false);
  const [current, setCurrent] = useState<string | null>(null);
  const [memory, setMemory] = usePersistentState<Record<string, string>>(`toolbar.${persistKey ?? label}.splits`, {}, isMemory);

  const remember = useCallback((itemId: string, key: string) => setMemory((m) => (m[itemId] === key ? m : { ...m, [itemId]: key })), [setMemory]);

  // A split shows its last-used member, whose label can be longer: measure what will be shown.
  const shown = useMemo(
    () =>
      groups.flatMap((g) =>
        g.items.map((item): Shown => {
          if (item.kind !== "split") return { item, label: item.label, icon: item.icon };
          const cur = splitCurrent(item, memory[item.id]);
          return { item, label: cur.label, icon: cur.icon ?? item.icon };
        }),
      ),
    [groups, memory],
  );
  const signature = JSON.stringify([moreLabel, shown.map((s) => [s.item.id, s.item.kind ?? "", s.label, !!s.icon, s.item.variant ?? ""])]);

  // Widths of every standard tool in both forms, plus gap, separator and More.
  useLayoutEffect(() => {
    const root = measureRef.current;
    if (!root) return;
    const next: Widths = {};
    root.querySelectorAll<HTMLElement>("[data-m-id]").forEach((el) => {
      const id = el.dataset.mId!;
      const w = el.getBoundingClientRect().width;
      const entry = (next[id] ??= { full: 0, compact: 0 });
      if (el.dataset.mState === "compact") entry.compact = w;
      else entry.full = w;
    });
    // Inside a hidden container everything measures 0: wait until the row is shown (see the observer below).
    if (Object.keys(next).length && !Object.values(next).some((e) => e.full > 0)) {
      measured.current = false;
      return;
    }
    measured.current = true;
    for (const e of Object.values(next)) if (!e.compact) e.compact = e.full;
    const group = root.querySelector<HTMLElement>(".ui-tb-group");
    const sep = root.querySelector<HTMLElement>(".ui-tb-sep");
    const more = root.querySelector<HTMLElement>(".ui-tb-more");
    const sepStyle = sep ? getComputedStyle(sep) : null;
    setMetrics({
      gap: group ? parseFloat(getComputedStyle(group).columnGap) || 0 : 0,
      separator: sep && sepStyle ? sep.getBoundingClientRect().width + (parseFloat(sepStyle.marginLeft) || 0) + (parseFloat(sepStyle.marginRight) || 0) : 0,
      more: more ? more.getBoundingClientRect().width : 0,
    });
    setWidths(next);
  }, [signature, measureEpoch]);

  // Labels change width when the web font arrives.
  useEffect(() => {
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (!fonts) return;
    let live = true;
    const bump = () => live && setMeasureEpoch((n) => n + 1);
    fonts.ready.then(bump, () => {});
    fonts.addEventListener?.("loadingdone", bump);
    return () => {
      live = false;
      fonts.removeEventListener?.("loadingdone", bump);
    };
  }, []);

  // The space for groups: the row minus leading, trailing and its own padding.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const read = () => {
      const s = getComputedStyle(main);
      // Down a side, icons are square: the column's height is measured against their widths.
      return verticalRef.current
        ? main.clientHeight - (parseFloat(s.paddingTop) || 0) - (parseFloat(s.paddingBottom) || 0)
        : main.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0);
    };
    setAvailable(read());
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setAvailable(read());
      if (!measured.current) setMeasureEpoch((n) => n + 1);
    });
    ro.observe(main);
    return () => ro.disconnect();
  }, []);

  // Turning between a row and a column changes which length is available.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const st = getComputedStyle(main);
    setAvailable(
      vertical
        ? main.clientHeight - (parseFloat(st.paddingTop) || 0) - (parseFloat(st.paddingBottom) || 0)
        : main.clientWidth - (parseFloat(st.paddingLeft) || 0) - (parseFloat(st.paddingRight) || 0),
    );
  }, [vertical]);

  const measuredGroups = useMemo<MeasuredGroup[]>(
    () =>
      groups.map((g) => {
        const items = g.items.map((it) => {
          const priority = itemPriority(it, g);
          if (it.kind === "custom") {
            // Custom content is measured where it is shown. An unknown compact width is
            // tried (0) so the toolbar learns it; an unknown full width is assumed no wider.
            const w = customWidths[it.id];
            const full = w?.full ?? w?.compact ?? 0;
            return { id: it.id, priority, keepLabel: it.keepLabel, full, compact: w?.compact ?? (w?.full != null ? 0 : full), movable: hasMenuForm(it) };
          }
          const w = widths?.[it.id];
          // Icons only: the named form is never wanted, so it costs what the icon does.
          if (iconsOnly) return { id: it.id, priority, keepLabel: false, full: w?.compact ?? 0, compact: w?.compact ?? 0 };
          return { id: it.id, priority, keepLabel: it.keepLabel, full: w?.full ?? 0, compact: w?.compact ?? 0 };
        });
        const groupPriority = g.priority ?? (Math.min(...items.map((i) => i.priority), 4) as ToolbarPriority);
        return { id: g.id, priority: groupPriority, items };
      }),
    [groups, widths, customWidths, iconsOnly],
  );

  const layout = useMemo(() => layoutToolbar(measuredGroups, scrollable ? null : widths ? available : null, metrics), [measuredGroups, scrollable, widths, available, metrics]);

  // Custom items: measure them as shown, after every render (cheap; there are few).
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const seen: CustomWidths = {};
    main.querySelectorAll<HTMLElement>("[data-tb-custom]").forEach((el) => {
      const id = el.dataset.tbCustom!;
      seen[id] = { [el.dataset.compact === "true" ? "compact" : "full"]: el.getBoundingClientRect().width };
    });
    setCustomWidths((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, w] of Object.entries(seen)) {
        const old = prev[id] ?? {};
        const merged = { ...old, ...w };
        if (Math.abs((merged.full ?? -1) - (old.full ?? -1)) > 0.5 || Math.abs((merged.compact ?? -1) - (old.compact ?? -1)) > 0.5) {
          next[id] = merged;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  });

  // Keep exactly one Tab stop: if the remembered one went into More, fall back to the first.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const stops = liveStops(root);
    if (stops.length && !stops.some((s) => s.dataset.tbStop === current)) setCurrent(stops[0].dataset.tbStop ?? null);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    // A column moves with ↑/↓ (and still ←/→); ↓ on a split in a row opens its list instead.
    const prevKey = vertical ? ["ArrowUp", "ArrowLeft"] : ["ArrowLeft"];
    const nextKey = vertical ? ["ArrowDown", "ArrowRight"] : ["ArrowRight"];
    if (!prevKey.includes(e.key) && !nextKey.includes(e.key) && e.key !== "Home" && e.key !== "End") return;
    const root = rootRef.current;
    const target = e.target as HTMLElement;
    // Keys from portalled menus bubble here through React; they are not ours.
    if (!root || !root.contains(target) || target.closest(TEXT_ENTRY)) return;
    const stops = liveStops(root);
    if (!stops.length) return;
    const at = stops.findIndex((s) => s === target || s.contains(target));
    const last = stops.length - 1;
    let next = 0;
    if (e.key === "End") next = last;
    else if (nextKey.includes(e.key)) next = at < 0 || at === last ? 0 : at + 1;
    else if (prevKey.includes(e.key)) next = at <= 0 ? last : at - 1;
    e.preventDefault();
    stops[next].focus();
  };

  const roving = useMemo<Roving>(() => ({ current, setCurrent }), [current]);

  /** Focus that left the toolbar and its menus on purpose (a panel's field) stays there. */
  const tookFocus = () => {
    const a = document.activeElement as HTMLElement | null;
    return a && a !== document.body && !rootRef.current?.contains(a) && !a.closest("[role=menu]") ? a : null;
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const focusBack = useMemo(() => (returnFocusTo ? () => tookFocus() ?? returnFocusTo() : undefined), [returnFocusTo]);
  /** After a plain button's click (a tool, a toggle), focus goes back once the click's own effects have run. */
  const onClickBack = (e: ReactMouseEvent) => {
    // Clicks in portalled menus bubble here through React: those menus return focus themselves.
    if (!returnFocusTo || !rootRef.current?.contains(e.target as Node)) return;
    const b = (e.target as HTMLElement).closest("button");
    if (!b || b.getAttribute("aria-haspopup")) return;
    requestAnimationFrame(() => {
      if (tookFocus()) return;
      returnFocusTo()?.focus({ preventScroll: true });
    });
  };

  const renderItem = (it: ToolbarItem, compact: boolean) => {
    switch (it.kind) {
      case "custom":
        return (
          <div key={it.id} className={cx("ui-tb-custom", it.className)} data-tb-custom={it.id} data-compact={compact ? "true" : "false"}>
            {it.render?.(compact)}
          </div>
        );
      case "split":
        return <ToolbarSplitButton key={it.id} item={it} compact={compact} current={splitCurrent(it, memory[it.id])} remember={remember} />;
      case "menu":
        return <ToolbarMenuButton key={it.id} item={it} compact={compact} />;
      default:
        return (
          <ToolbarButton
            key={it.id}
            stopKey={it.id}
            label={it.label}
            icon={it.icon}
            shortcut={it.shortcut}
            description={it.description}
            compact={compact}
            pressed={it.pressed}
            {...disabledOf(it)}
            variant={it.variant}
            className={it.className}
            onClick={it.onClick}
          />
        );
    }
  };

  const visible = groups.map((g) => ({ g, items: g.items.filter((it) => !layout.overflow.has(it.id)) })).filter((v) => v.items.length > 0);
  const moreItems = () => overflowMenuItems(groups, layout.overflow, remember);

  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      className={cx("ui-toolbar", vertical && "is-vertical", iconsOnly && "is-icons-only", scrollable && "is-scrollable", className)}
      data-step={layout.step}
      onKeyDown={onKeyDown}
      onClick={onClickBack}
    >
      <FocusReturnContext.Provider value={focusBack}>
      <RovingContext.Provider value={roving}>
        <ToolbarModeContext.Provider value={DEFAULT_MODE}>
        {leading != null && <div className="ui-tb-leading">{leading}</div>}
        <div ref={mainRef} className="ui-tb-main">
          {visible.map(({ g, items }, i) => (
            <Fragment key={g.id}>
              {i > 0 && <ToolbarSeparator />}
              <div role="group" aria-label={g.label} className="ui-tb-group">
                {items.map((it) => renderItem(it, iconsOnly || layout.compact.has(it.id)))}
              </div>
            </Fragment>
          ))}
          {layout.overflow.size > 0 && (
            <>
              {visible.length > 0 && <ToolbarSeparator />}
              <Menu
                trigger={<ToolbarButton stopKey="__more" label={moreLabel} icon={iconsOnly ? MoreHorizontal : undefined} compact={iconsOnly} caret={!vertical} className="ui-tb-more" />}
                items={moreItems}
                align="end"
                side={vertical ? "right" : undefined}
                label={moreLabel}
                returnFocusTo={focusBack}
              />
            </>
          )}
        </div>
        {trailing != null && <div className="ui-tb-trailing">{trailing}</div>}
        </ToolbarModeContext.Provider>
      </RovingContext.Provider>
      </FocusReturnContext.Provider>
      {/* Measuring replica: every standard tool in both forms, never seen or focused. */}
      <div ref={measureRef} className="ui-tb-measure" aria-hidden="true" inert>
        <div className="ui-tb-group">
          {shown
            .filter((s) => s.item.kind !== "custom")
            .map((s) => (
              <Fragment key={s.item.id}>
                <Replica shown={s} compact={false} />
                {s.icon && <Replica shown={s} compact />}
              </Fragment>
            ))}
        </div>
        <span className="ui-tb-sep" />
        <span className="ui-tb-btn has-caret ui-tb-more">
          <Face label={moreLabel} showLabel caret />
        </span>
      </div>
    </div>
  );
}
