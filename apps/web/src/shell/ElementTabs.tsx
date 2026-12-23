/**
 * Element tabs: the classic 32 px strip at the bottom of a document (D-8,
 * plan W1), one tab per Component, Assembly, Drawing, BOM or OpenSCAD file.
 * The Document navigator (DocumentNavigator.tsx) replaced it as the default;
 * the strip stays as a layout preference, and this module also exports the
 * pieces both share: the element finder, the Add menu and the state chips.
 *
 * As a map of the document (docs/design/IA.md section 4):
 * - Each tab shows its kind's glyph, its name and its state (elementState.ts):
 *   failing features, a source with failing features, a source that is gone,
 *   how many elements draw from it, nothing in it yet. The tooltip says all
 *   of it in words, and so does the tab's description for a screen reader.
 * - The open tab keeps its whole name, an ink bar on top and a heavier name:
 *   shape and weight, not only a tone.
 * - When the names do not fit, the other tabs' names are cut to 12 characters
 *   and the quiet marks go; when that is not enough the strip scrolls, with a
 *   fade at the cut edge, and "All tabs" lists every element with a search
 *   field, its kind, what is in it and its state.
 * - A tablist: one Tab stop, ←/→/Home/End move focus, Enter opens. F2
 *   renames in place; Mod+Shift+←/→ moves the tab, and so does dragging it.
 * - Right-click (or the context-menu key) offers Rename, Duplicate, Move
 *   left, Move right and Delete.
 * - "Add tab" opens a menu on click: each kind with its glyph and one line
 *   about it; kinds this mode cannot make are listed, disabled, with why.
 *
 * Tabs keep the e2e class `tab` and an accessible name that contains the
 * tab's name (plan section 4.3).
 */
import { phrase } from "../i18n";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, CircleAlert, CircleDashed, Copy, Link2, List, Plus, Search, Sparkles, TriangleAlert, Unlink } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { openHelp } from "../learn/help";
import { TAB_HELP } from "./HelpDock";
import { Button, contextMenuItems, detectPlatform, Icon, IconButton, InlineEdit, Input, Kbd, Menu, type MenuItem, Popover, standardItems, Tooltip, useMediaQuery, usePhone } from "../ui";
import { type ElementChip, type ElementState, KIND_WORD } from "./elementState";
import { openShellContextMenu } from "./contextMenu";
import { elementKindIcon } from "../ui/icons/cad/core";
import type { IconComponent } from "../ui/icons/types";
import type { TabKindType } from "./tabs";
import { stripEntries } from "./tabGroups";
import { Library } from "lucide-react";

export interface ElementTab {
  id: string;
  name: string;
  kind: TabKindType;
  /** Tabs with a group share one tab with a menu of them ("Standard parts"): tabGroups.ts. */
  group?: string;
  /** What is in it, what it is linked to and whether it has trouble (elementState.ts). */
  state?: ElementState;
  /** The key that opens it ("Alt+Digit1"), for its tooltip and the list. */
  shortcut?: string;
}

export interface AddTabOption {
  kind: TabKindType;
  /** A row that is not a tab kind ("Import file…"): its own key, glyph and action. */
  id?: string;
  icon?: IconComponent;
  onSelect?: () => void;
  /** The menu item's accessible name: "Component", "Assembly", "Drawing", "Bill of materials", "OpenSCAD file". */
  label: string;
  description: string;
  /** Set when this mode cannot make the kind ("Requires a GraphiCAD server"); shown in place of the description. */
  disabledReason?: string;
}

export interface ElementTabsProps {
  tabs: readonly ElementTab[];
  activeId: string | null;
  /** Id of the element the tabs control (the open tab's content). */
  panelId: string;
  onOpen: (id: string) => void;
  /** Why the tabs cannot be changed (view-only access); undefined when they can. */
  readOnlyReason?: string;
  addOptions: readonly AddTabOption[];
  onAdd: (kind: TabKindType) => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** Moves tab `id` to position `index` of the final order. */
  onMove: (id: string, index: number) => void;
  /** Bumped by the "Rename tab" command: the open tab's name opens for typing. */
  renameRequest?: number;
  /** Bumped by the "Find tab" command: the list of every tab opens with its search field. */
  findRequest?: number;
}

/** "How this tool works" for a tab: the guide or tool page about its kind. */

/** Room kept at the strip's end for Add tab, the two scroll buttons and All tabs, whether or not the scroll buttons show. */
const END_RESERVE = 136;

/** How far a pointer travels before a press on a tab becomes a drag. */
const DRAG_SLOP = 6;

interface Drag {
  id: string;
  pointer: number;
  startX: number;
  active: boolean;
  /** Insertion gap: 0 is before the first tab, n after the last. */
  gap: number;
}

export function ElementTabs(props: ElementTabsProps) {
  const { tabs, activeId, panelId, onOpen, readOnlyReason, addOptions, onAdd, onRename, onDuplicate, onDelete, onMove, renameRequest = 0, findRequest = 0 } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // A tab that must have focus after the next render: the field it was renamed in is gone, or React moved its element.
  const refocus = useRef<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState<{ id: string; gap: number } | null>(null);
  const suppressClick = useRef(false);
  const [overflow, measure] = useOverflow(listRef);
  // Names whole, or the other tabs' names cut short: decided from the whole names and the strip's own width every
  // time one of them changes. Not from the list's width: the scroll buttons come and go with the answer, and a
  // decision that moved its own measure would never settle.
  const [short, setShort] = useState(false);
  const fitKey = `${tabs.map((t) => `${t.id}:${t.name}:${t.state?.chips.length ?? 0}`).join("|")}|${activeId}`;
  const lastFit = useRef({ key: "", width: 0 });
  useLayoutEffect(() => {
    const list = listRef.current;
    const strip = list?.parentElement;
    if (!list || !strip) return;
    const width = strip.clientWidth;
    if (lastFit.current.key !== fitKey || lastFit.current.width !== width) {
      lastFit.current = { key: fitKey, width };
      if (short) {
        // Measure again from whole names.
        setShort(false);
        return;
      }
    }
    if (short) return;
    const els = list.querySelectorAll<HTMLElement>("[data-tab-id]");
    if (!els.length) return;
    const content = els[els.length - 1].getBoundingClientRect().right - els[0].getBoundingClientRect().left;
    if (content > width - END_RESERVE) setShort(true);
  });
  useEffect(() => {
    const strip = listRef.current?.parentElement;
    if (!strip || typeof ResizeObserver === "undefined") return;
    let width = strip.clientWidth;
    const ro = new ResizeObserver(() => {
      if (strip.clientWidth === width) return;
      width = strip.clientWidth;
      setShort(false);
    });
    ro.observe(strip);
    return () => ro.disconnect();
  }, []);
  const readOnly = readOnlyReason != null;
  const entries = stripEntries(tabs, activeId);
  // Arrow keys move over what the strip shows: a group is one stop.
  const navIds = entries.map((e) => e.id);
  const activeEntry = entries.find((e) => (e.type === "tab" ? e.id === activeId : !!e.active))?.id ?? null;
  const stop = focusId && navIds.includes(focusId) ? focusId : (activeEntry ?? navIds[0] ?? null);

  const tabEl = useCallback((id: string) => listRef.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`) ?? null, []);

  // Every render may change what fits: a tab added, renamed or moved.
  useLayoutEffect(measure);

  // Keep the open tab in view after a pick in All tabs, a move, or on load. Only
  // then: scrolling re-renders the strip, and it must not snap back while the user scrolls it.
  const order = tabs.map((t) => t.id).join("\n");
  useLayoutEffect(() => {
    const list = listRef.current;
    const el = activeId ? tabEl(activeId) : null;
    if (list && el) scrollIntoList(list, el);
  }, [activeId, order, tabEl]);

  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id || renaming) return;
    refocus.current = null;
    const el = tabEl(id);
    if (el && document.activeElement !== el) el.focus();
  });

  const startRename = (id: string) => {
    if (readOnly) return;
    setFocusId(id);
    setRenaming(id);
  };
  // The palette's or an agent's "Rename tab" (C4): the open tab, in place, as F2 does.
  const handledRename = useRef(renameRequest);
  useEffect(() => {
    if (renameRequest === handledRename.current) return;
    handledRename.current = renameRequest;
    if (activeId) startRename(activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renameRequest]);
  const endRename = (id: string) => {
    // Enter and Esc leave focus in the field, which is about to go; a click elsewhere took it already.
    if (listRef.current?.contains(document.activeElement)) refocus.current = id;
    setRenaming(null);
  };

  const indexOf = (id: string) => tabs.findIndex((t) => t.id === id);
  const move = (id: string, by: number, keepFocus = false) => {
    const i = indexOf(id);
    const to = i + by;
    if (readOnly || i < 0 || to < 0 || to >= tabs.length) return;
    if (keepFocus) refocus.current = id;
    onMove(id, to);
  };

  // UX-B order: the tab's own actions, then the standard block (Rename, Copy name, help, Delete).
  const menuFor = (t: ElementTab): MenuItem[] => {
    const i = indexOf(t.id);
    const standard = standardItems({
      // Started once the menu has closed and handed focus back, so the field keeps focus.
      rename: () => setTimeout(() => startRename(t.id), 0),
      copyName: t.name,
      help: () => openHelp(TAB_HELP[t.kind] ?? ""),
      remove: () => onDelete(t.id),
      readOnlyReason,
    }).map((item) =>
      // A document keeps at least one tab.
      "id" in item && item.id === "std:delete" && tabs.length <= 1 && !readOnly ? { ...item, disabled: true as const, disabledReason: "A document needs at least one tab" } : item,
    );
    return contextMenuItems({
      actions: [
        t.id !== activeId ? { label: "Open", icon: ArrowUpRight, onSelect: () => onOpen(t.id) } : null,
        { label: "Duplicate", icon: Copy, disabled: readOnly, disabledReason: readOnlyReason ?? "", onSelect: () => onDuplicate(t.id) },
        { label: "Move left", icon: ArrowLeft, shortcut: "Mod+Shift+ArrowLeft", disabled: readOnly || i <= 0, disabledReason: readOnlyReason ?? "This is the first tab", onSelect: () => move(t.id, -1) },
        { label: "Move right", icon: ArrowRight, shortcut: "Mod+Shift+ArrowRight", disabled: readOnly || i >= tabs.length - 1, disabledReason: readOnlyReason ?? "This is the last tab", onSelect: () => move(t.id, 1) },
      ],
      standard,
    });
  };

  const onContextMenu = (e: MouseEvent<HTMLElement>, t: ElementTab) => openShellContextMenu(e, menuFor(t), t.name);

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (e.defaultPrevented || target.closest("input")) return;
    const id = target.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
    if (!id) return;
    const i = navIds.indexOf(id);
    const mod = detectPlatform() === "mac" ? e.metaKey : e.ctrlKey;
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && mod && e.shiftKey && !e.altKey) {
      e.preventDefault();
      move(id, e.key === "ArrowLeft" ? -1 : 1, true);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (i + 1) % navIds.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + navIds.length) % navIds.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = navIds.length - 1;
    else if (e.key === "F2") {
      e.preventDefault();
      if (indexOf(id) >= 0) startRename(id);
      return;
    }
    if (next == null) return;
    e.preventDefault();
    setFocusId(navIds[next]);
    tabEl(navIds[next])?.focus();
  };

  // ---------------------------------------------------------------- drag to reorder

  const gapAt = (x: number): number => {
    let gap = 0;
    tabs.forEach((t, i) => {
      const r = tabEl(t.id)?.getBoundingClientRect();
      if (r && x > r.left + r.width / 2) gap = i + 1;
    });
    return gap;
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>, id: string) => {
    // Touch scrolls the strip instead; the context menu's Move items cover reordering there.
    if (e.button !== 0 || readOnly || renaming || e.pointerType === "touch") return;
    drag.current = { id, pointer: e.pointerId, startX: e.clientX, active: false, gap: -1 };
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (!d.active) {
      if (Math.abs(e.clientX - d.startX) < DRAG_SLOP) return;
      d.active = true;
      listRef.current?.setPointerCapture(e.pointerId);
    }
    const list = listRef.current;
    if (list) {
      // Near either end the strip scrolls, so a tab can travel past what is in view.
      const r = list.getBoundingClientRect();
      if (e.clientX < r.left + 24) list.scrollLeft -= 12;
      else if (e.clientX > r.right - 24) list.scrollLeft += 12;
    }
    const gap = gapAt(e.clientX);
    if (gap !== d.gap) {
      d.gap = gap;
      setDragging({ id: d.id, gap });
    }
  };
  const endDrag = (e: PointerEvent<HTMLElement>, cancel: boolean) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (!d.active) return;
    // The click that ends a drag must not also open the tab; it fires before this timer.
    suppressClick.current = true;
    setTimeout(() => (suppressClick.current = false), 0);
    setDragging(null);
    if (cancel || d.gap < 0) return;
    const from = indexOf(d.id);
    const to = d.gap > from ? d.gap - 1 : d.gap;
    if (to !== from) onMove(d.id, to);
  };
  // Esc while dragging puts the tab back.
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      drag.current = null;
      setDragging(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dragging]);

  const dropX = dragging ? dropIndicatorX(listRef.current, tabs.map((t) => tabEl(t.id)), dragging.gap) : null;

  return (
    <div className="sh-etabs">
      <div
        ref={listRef}
        className="sh-etabs-list"
        data-names={short ? "short" : "whole"}
        data-fade={overflow.left && overflow.right ? "both" : overflow.left ? "left" : overflow.right ? "right" : undefined}
        role="tablist"
        aria-label={phrase("Document tabs")}
        aria-orientation="horizontal"
        onKeyDown={onListKeyDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, false)}
        onPointerCancel={(e) => endDrag(e, true)}
      >
        {entries.map((entry) => {
          if (entry.type === "group") {
            const on = !!entry.active;
            return (
              <Menu
                key={entry.id}
                side="top"
                align="start"
                trigger={
                  <button type="button" role="tab" id={`etab-${entry.id}`} data-tab-id={entry.id} data-group={entry.name}
                    className={`tab sh-etab sh-etab-group${on ? " active is-active" : ""}`} aria-selected={on} aria-haspopup="menu"
                    aria-label={`${entry.name}, ${entry.tabs.length} ${entry.tabs.length === 1 ? "tab" : "tabs"}${entry.active ? `, ${entry.active.name} open` : ""}`}
                    tabIndex={stop === entry.id ? 0 : -1} onFocus={() => setFocusId(entry.id)}>
                    <Icon icon={Library} size={16} tone={on ? "duo" : "mono"} className="sh-etab-glyph" />
                    <span className="sh-etab-name">{entry.active ? `${entry.name} › ${entry.active.name}` : entry.name}</span>
                    <span className="sh-etab-count">{entry.tabs.length}</span>
                  </button>
                }
                items={() => entry.tabs.map((t): MenuItem => ({ id: t.id, label: t.name, icon: elementKindIcon(t.kind), onSelect: () => onOpen(t.id) }))}
              />
            );
          }
          const t = entry.tab;
          const active = t.id === activeId;
          const glyph = <Icon icon={elementKindIcon(t.kind)} size={16} tone={active ? "duo" : "mono"} className="sh-etab-glyph" />;
          if (renaming === t.id) {
            return (
              <div key={t.id} role="presentation" className={`tab sh-etab is-renaming${active ? " active is-active" : ""}`} data-tab-id={t.id}>
                {glyph}
                <InlineEdit
                  className="sh-etab-edit"
                  value={t.name}
                  ariaLabel="Tab name"
                  editing
                  // An empty name keeps the old one, rather than an error under a strip at the window's edge.
                  allowEmpty
                  maxLength={80}
                  onCommit={(v) => v && onRename(t.id, v)}
                  onEditingChange={(editing) => !editing && endRename(t.id)}
                />
              </div>
            );
          }
          return (
            <Tooltip key={t.id} content={t.name} description={t.state?.describe} shortcut={t.shortcut} side="top" ariaLabel={t.state?.describe ?? ""}>
              <button
                type="button"
                role="tab"
                id={`etab-${t.id}`}
                data-tab-id={t.id}
                className={`tab sh-etab${active ? " active is-active" : ""}${dragging?.id === t.id ? " is-dragging" : ""}`}
                data-busy={t.state?.busy ? "" : undefined}
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={stop === t.id ? 0 : -1}
                onFocus={() => setFocusId(t.id)}
                onClick={() => !suppressClick.current && onOpen(t.id)}
                onDoubleClick={() => startRename(t.id)}
                onContextMenu={(e) => onContextMenu(e, t)}
                onPointerDown={(e) => onPointerDown(e, t.id)}
              >
                {glyph}
                <span className="sh-etab-name">{t.name}</span>
                {t.state && <Chips chips={t.state.chips} />}
              </button>
            </Tooltip>
          );
        })}
        {dropX != null && <span className="sh-etabs-drop" style={{ transform: `translateX(${dropX}px)` }} aria-hidden="true" />}
      </div>
      <AddTabMenu options={addOptions} onAdd={onAdd} disabledReason={readOnlyReason} />
      <div className="sh-etabs-end">
        {overflow.any && (
          <>
            <IconButton label="Scroll tabs left" icon={ChevronLeft} size={24} tooltipSide="top" disabled={!overflow.left} disabledReason="The first tab is in view" onClick={() => scrollByPage(listRef.current, -1)} />
            <IconButton label="Scroll tabs right" icon={ChevronRight} size={24} tooltipSide="top" disabled={!overflow.right} disabledReason="The last tab is in view" onClick={() => scrollByPage(listRef.current, 1)} />
          </>
        )}
        <ElementFinder tabs={tabs} activeId={activeId} onOpen={onOpen} request={findRequest} />
      </div>
    </div>
  );
}

/** On a phone the list is read, not searched, up to this many elements. */
const FIND_FROM = 9;

/** A tab's state as marks. The numbers are drawn by the stylesheet, so a tab's text is its name and nothing else. */
export function Chips({ chips }: { chips: readonly ElementChip[] }) {
  return (
    <>
      {chips.map((c) => {
        switch (c.kind) {
          case "errors":
            return <span key="errors" className="sh-etab-chip is-bad" data-n={c.n} aria-hidden="true"><CircleAlert size={12} /></span>;
          case "upstream":
            return <span key="upstream" className="sh-etab-chip is-warn" aria-hidden="true"><TriangleAlert size={12} /></span>;
          case "missing":
            return <span key="missing" className="sh-etab-chip is-warn" data-n={c.n} aria-hidden="true"><Unlink size={12} /></span>;
          case "usedBy":
            return <span key="usedBy" className="sh-etab-chip is-quiet" data-n={c.n} aria-hidden="true"><Link2 size={12} /></span>;
          case "empty":
            return <span key="empty" className="sh-etab-chip is-quiet" aria-hidden="true"><CircleDashed size={12} /></span>;
          case "assistant":
            return <span key="assistant" className="sh-etab-chip is-ai" aria-hidden="true"><Sparkles size={12} /></span>;
        }
      })}
    </>
  );
}

/**
 * "All tabs": every element of the document with its kind, what is in it and its state, and a field that filters
 * by name or kind. ↑/↓ move, Enter opens; the open tab is marked with a bar and the word "open".
 */
export function ElementFinder({ tabs, activeId, onOpen, request, trigger, side = "top", align = "end", label = "All tabs", noun = "tab", footer }: {
  tabs: readonly ElementTab[];
  activeId: string | null;
  onOpen: (id: string) => void;
  request: number;
  /** The button that opens it; the strip's "All tabs" icon by default. */
  trigger?: ReactElement;
  side?: "top" | "bottom";
  align?: "start" | "end";
  /** The popover's accessible name. */
  label?: string;
  /** What the field and its messages call one entry. */
  noun?: "tab" | "element";
  /** Under the list: the switcher's "Add element". `close` shuts the popover without handing focus back to its button. */
  footer?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  // A tap on a phone: its keyboard would cover the list it opened to show, so the field waits for a tap of its own.
  // A narrow desktop window, and an open from the keyboard (Alt+0), still go straight to the field.
  const phone = usePhone();
  const coarse = useMediaQuery("(pointer: coarse)");
  const [byKeys, setByKeys] = useState(false);
  const quiet = phone && coarse && !byKeys;
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const handled = useRef(request);
  useEffect(() => {
    if (request === handled.current) return;
    handled.current = request;
    setByKeys(true);
    setOpen(true);
  }, [request]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = tabs.filter((t) => {
    // By name and kind. Not by the description: it names other tabs ("used by Bracket drawing").
    const hay = `${t.name} ${KIND_WORD[t.kind]}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const active = Math.max(0, matches.findIndex((t) => t.id === activeId));
  const cur = Math.min(at, Math.max(0, matches.length - 1));
  // Leaving for an element: its content takes focus, not the button that opened the list.
  const leaving = useRef(false);
  const choose = (t: ElementTab | undefined) => {
    if (!t) return;
    leaving.current = true;
    setOpen(false);
    onOpen(t.id);
  };
  const close = () => {
    leaving.current = true;
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setQ("");
        setAt(o ? active : 0);
        setByKeys(false);
      }}
      label={label}
      side={side}
      align={align}
      className="sh-tabnav"
      // The footer's menu opens in its own layer: a press in it is not a press outside.
      dismissOnOutsidePress={(target) => !target.closest(".sh-addtab")}
      onCloseAutoFocus={(e) => {
        if (leaving.current) e.preventDefault();
        leaving.current = false;
      }}
      trigger={trigger ?? <IconButton label="All tabs" icon={List} size={24} tooltipSide="top" description="Every element of this document, with a search field" />}
      initialFocus={quiet ? false : undefined}
    >
      {(!quiet || tabs.length >= FIND_FROM) && <Input
        autoFocus={!quiet}
        value={q}
        placeholder={`Find ${article(noun)}`}
        aria-label={`Find ${article(noun)}`}
        role="combobox"
        aria-expanded
        aria-controls={`${id}-list`}
        aria-activedescendant={matches.length ? `${id}-${cur}` : undefined}
        prefix={<Search size={16} aria-hidden="true" />}
        onChange={(e) => {
          setQ(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setAt((cur + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % Math.max(1, matches.length));
          } else if (e.key === "Enter") {
            e.preventDefault();
            choose(matches[cur]);
          }
        }}
      />}
      <ul className="sh-tabnav-list" role="listbox" id={`${id}-list`} aria-label={noun === "tab" ? "Tabs" : "Elements"}>
        {matches.map((t, i) => (
          <li
            key={t.id}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === cur}
            aria-current={t.id === activeId ? "page" : undefined}
            className={`sh-tabnav-row${i === cur ? " is-active" : ""}${t.id === activeId ? " is-open" : ""}`}
            onPointerMove={() => setAt(i)}
            onClick={() => choose(t)}
          >
            <Icon icon={elementKindIcon(t.kind)} size={16} tone={t.id === activeId ? "duo" : "mono"} className="sh-tabnav-glyph" />
            <span className="sh-tabnav-text">
              <span className="sh-tabnav-name">{t.name}</span>
              <span className="sh-tabnav-detail">{t.state?.describe ?? KIND_WORD[t.kind]}</span>
            </span>
            {t.state && <span className="sh-tabnav-chips"><Chips chips={t.state.chips} /></span>}
            {t.id === activeId ? <span className="sh-tabnav-open">{phrase("open")}</span> : t.shortcut ? <Kbd shortcut={t.shortcut} /> : null}
          </li>
        ))}
        {!matches.length && <li className="sh-tabnav-none">{phrase("No")} {noun} matches "{q}"</li>}
      </ul>
      {footer && <div className="sh-tabnav-foot">{footer(close)}</div>}
    </Popover>
  );
}

const article = (noun: string) => (/^[aeiou]/.test(noun) ? `an ${noun}` : `a ${noun}`);

/** Whether the strip is scrolled away from either end, and a function that re-measures it. */
function useOverflow(ref: { current: HTMLElement | null }) {
  const [state, setState] = useState({ any: false, left: false, right: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = { any: max > 1, left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 };
    setState((s) => (s.any === next.any && s.left === next.left && s.right === next.right ? s : next));
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [ref, measure]);
  return [state, measure] as const;
}

/** The width of the fade at a scrolled edge of the strip (shell.css); a tab brought into view clears it. */
const EDGE_FADE = 24;

function scrollIntoList(list: HTMLElement, el: HTMLElement) {
  const l = list.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  // At either end of the strip there is no fade to clear.
  const before = list.scrollLeft - (l.left - r.left) > 1 ? EDGE_FADE : 0;
  const after = list.scrollWidth - list.clientWidth - list.scrollLeft - (r.right - l.right) > 1 ? EDGE_FADE : 0;
  if (r.left < l.left + before) list.scrollLeft -= l.left + before - r.left;
  else if (r.right > l.right - after) list.scrollLeft += r.right - (l.right - after);
}

function scrollByPage(list: HTMLElement | null, dir: 1 | -1) {
  if (!list) return;
  const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  list.scrollBy({ left: dir * Math.max(120, list.clientWidth * 0.8), behavior: smooth ? "smooth" : "auto" });
}

/** Where the drop marker goes, in the strip's scrolled coordinates: the edge between the tabs either side of the gap. */
function dropIndicatorX(list: HTMLElement | null, els: (HTMLElement | null)[], gap: number): number | null {
  if (!list) return null;
  const after = els[gap];
  const before = els[gap - 1];
  const x = after ? after.getBoundingClientRect().left : before ? before.getBoundingClientRect().right : null;
  return x == null ? null : x - list.getBoundingClientRect().left + list.scrollLeft - 1;
}

// ---------------------------------------------------------------- Add tab

const stopEvent = (e: SyntheticEvent) => e.stopPropagation();
/** As in the shared menus: keys and clicks inside stay out of the shortcut dispatcher and the strip's own handlers. */
const containMenuEvents = {
  onKeyDown: stopEvent,
  onKeyUp: stopEvent,
  onClick: stopEvent,
  onDoubleClick: stopEvent,
  onContextMenu: (e: SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  },
};
/** A disabled item stays focusable (its reason is on screen); choosing it does nothing. */
const keepOpen = (e: Event) => e.preventDefault();

/**
 * The "+" menu. Its rows carry a glyph, the kind and one line about it, which
 * the shared Menu's single-line rows cannot show yet; it composes the same
 * Radix primitive with the shared menu classes.
 */
export function AddTabMenu({ options, onAdd, disabledReason, side = "top", label = "Add tab", className = "sh-etabs-add", withText = false, onPicked }: {
  options: readonly AddTabOption[];
  onAdd: (kind: TabKindType) => void;
  disabledReason?: string;
  side?: "top" | "bottom";
  label?: string;
  className?: string;
  /** A text button ("+ Add element") in place of the "+" icon. */
  withText?: boolean;
  /** After a kind (or an action row) is chosen. */
  onPicked?: () => void;
}) {
  const base = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  // Opened with the pointer, the rows show the hover fill only, and focus does not return to "+" with
  // a ring after a choice: the new tab's content takes it (R1 critic). Keys keep the ring and the return.
  const [byPointer, setByPointer] = useState(false);
  const picked = useRef(false);
  if (disabledReason)
    return withText ? (
      <Button variant="ghost" size="sm" icon={Plus} disabled disabledReason={disabledReason} className={className}>
        {label}
      </Button>
    ) : (
      <IconButton label={label} icon={Plus} size={24} tooltipSide={side} disabled disabledReason={disabledReason} className={className} />
    );
  return (
    <DropdownMenu.Root onOpenChange={(o) => o && (picked.current = false)}>
      <DropdownMenu.Trigger asChild onPointerDown={() => setByPointer(true)} onKeyDown={() => setByPointer(false)}>
        {withText ? (
          <Button variant="ghost" size="sm" icon={Plus} className={className}>
            {label}
          </Button>
        ) : (
          <IconButton label={label} icon={Plus} size={24} tooltipSide={side} className={className} />
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="ui-menu sh-addtab"
          side={side}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          loop
          aria-label={label}
          data-modality={byPointer ? "pointer" : "keyboard"}
          {...containMenuEvents}
          onKeyDown={(e) => {
            setByPointer(false);
            e.stopPropagation();
          }}
          onCloseAutoFocus={(e) => {
            if (picked.current || byPointer) e.preventDefault();
          }}
        >
          {options.map((o) => {
            const inactive = !!o.disabledReason;
            const key = o.id ?? o.kind;
            const nameId = `${base}-${key}-name`;
            const descId = `${base}-${key}-desc`;
            return (
              <DropdownMenu.Item
                key={key}
                className="ui-menu-item sh-addtab-item"
                textValue={o.label}
                aria-labelledby={nameId}
                aria-describedby={descId}
                aria-disabled={inactive || undefined}
                data-inactive={inactive ? "" : undefined}
                onSelect={
                  inactive
                    ? keepOpen
                    : () => {
                        picked.current = true;
                        if (o.onSelect) o.onSelect();
                        else onAdd(o.kind);
                        onPicked?.();
                      }
                }
              >
                <Icon icon={o.icon ?? elementKindIcon(o.kind)} size={20} className="sh-addtab-glyph" />
                <span className="sh-addtab-text">
                  <span id={nameId} className="sh-addtab-name">
                    {o.label}
                  </span>
                  <span id={descId} className="sh-addtab-desc">
                    {o.disabledReason ?? o.description}
                  </span>
                </span>
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
