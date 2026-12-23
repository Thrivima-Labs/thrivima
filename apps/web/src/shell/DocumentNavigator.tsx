/**
 * The Document navigator: every element of a document, grouped by what the
 * work is, at the top of the left dock (design: "Thrivima: replacing the bottom
 * tab bar", phase 1; docs/design/IA.md section 4). It replaces the strip of
 * tabs along the bottom edge, which stopped fitting at about twelve elements,
 * mixed kinds in creation order and split navigation across two edges.
 *
 * - Groups come from navGroups.ts in a fixed order; imports and standard parts
 *   sit last and start folded. Folds are remembered per document. The list
 *   never reorders itself: within a group the person drags a row or uses
 *   Mod+Shift+↑/↓, which writes the same order keys the strip did.
 * - Each row shows its kind's glyph, its name and the strip's state marks
 *   (elementState.ts); the tooltip says all of it in words, with its key.
 * - An ARIA tree: one Tab stop, ↑/↓ move, → opens a group or enters it, ← folds
 *   or goes to the group, Home/End, typeahead, Enter opens, F2 renames. An
 *   element the arrows rest on opens by itself after a short pause, so
 *   ↑/↓ walks through the document; holding the key skims without rebuilding
 *   every element on the way.
 * - The whole section folds to its heading, which then names the open element,
 *   for a person who wants the feature list tall.
 * - Search (the magnifier, `/` in the list, or Mod+Shift+F) matches element
 *   names and what is inside them (navSearch.ts): matches inside an element
 *   are listed under it, and a feature opens with its row selected.
 *
 * Rows keep the e2e class `tab`, `data-tab-id` and `active` on the open one, so
 * scripts written against the strip find elements the same way.
 */
import { phrase } from "../i18n";
import { openRelations } from "../relations/bus";
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronDown, ChevronRight, Copy, CornerDownRight, Network, Search, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openHelp } from "../learn/help";
import { contextMenuItems, detectPlatform, Icon, IconButton, InlineEdit, Input, type MenuItem, standardItems, Tooltip, usePersistentState, usePhone } from "../ui";
import { elementKindIcon } from "../ui/icons/cad/core";
import { openShellContextMenu } from "./contextMenu";
import { type AddTabOption, AddTabMenu, Chips, type ElementTab } from "./ElementTabs";
import { KIND_WORD } from "./elementState";
import { TAB_HELP } from "./HelpDock";
import { moveWithinGroup, type NavGroupId, navGroupOf, navGroups } from "./navGroups";
import { markParts, matchElement, queryWords, type SearchEntry, type SearchMatch } from "./navSearch";
import { requestReveal } from "./reveal";

/** How long the arrow keys rest on an element before it opens: a held key skims past. */
const WALK_OPEN_MS = 300;

/**
 * The row an element was opened from. Each element draws its own dock, so
 * opening one mounts a new navigator and the row that had focus leaves the
 * page: the shell then put focus in the main content and ↑/↓ no longer
 * reached the list. The new navigator focuses this row instead, if it mounts
 * soon enough to be the open's own doing.
 */
let openedFrom: { docKey: string; id: string; at: number } | null = null;
const OPENED_FROM_MS = 1500;

/** `text` with the query's words marked. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (!words.length) return <>{text}</>;
  const parts = markParts(text, words);
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i} className="sh-docnav-mark">{p}</mark> : p))}</>;
}
import type { TabKindType } from "./tabs";

export interface NavTab extends ElementTab {
  library?: boolean;
  imported?: boolean;
  /** What search looks at inside the element; called only while searching. */
  entries?: () => readonly SearchEntry[];
}

export interface DocumentNavigatorProps {
  tabs: readonly NavTab[];
  activeId: string | null;
  onOpen: (id: string) => void;
  readOnlyReason?: string;
  addOptions: readonly AddTabOption[];
  onAdd: (kind: TabKindType) => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** Moves element `id` to position `index` of the document's order. */
  onMove: (id: string, index: number) => void;
  /** Bumped by the "Rename tab" command: the open element's name opens for typing. */
  renameRequest?: number;
  /** Folds are remembered per document under this key. */
  docKey: string;
  /** Bumped by the "Search the document" command: the search field opens with focus. */
  searchRequest?: number;
  /**
   * The search, held by the document page: each studio mounts its own
   * navigator, so a query kept here would be lost on opening what it found.
   */
  search: NavSearchState;
  onSearch: (s: NavSearchState) => void;
}

export interface NavSearchState {
  q: string;
  /** The field is shown though empty (opened by the button, `/` or the command). */
  open: boolean;
}

/** Past this many elements the search field stays open above the groups. */
const FILTER_FROM = 9;
/** Matches listed inside one element before "N more". */
const HITS_PER_ELEMENT = 5;
/** How far a pointer travels before a press on a row becomes a drag. */
const DRAG_SLOP = 6;

const groupNavId = (g: NavGroupId) => `group:${g}`;
/** A match inside an element: `hit:<element>:<index>`, or `hit:<element>:more`. */
const hitNavId = (tab: string, i: number | "more") => `hit:${tab}:${i}`;
const parseHit = (id: string) => {
  if (!id.startsWith("hit:")) return null;
  const rest = id.slice(4);
  const at = rest.lastIndexOf(":");
  const i = rest.slice(at + 1);
  return { tab: rest.slice(0, at), index: i === "more" ? ("more" as const) : Number(i) };
};
const isFolds = (v: unknown): v is Record<string, boolean> => !!v && typeof v === "object" && !Array.isArray(v);

interface Drop {
  id: string;
  target: string;
  after: boolean;
}

export function DocumentNavigator(props: DocumentNavigatorProps) {
  const { tabs, activeId, onOpen, readOnlyReason, addOptions, onAdd, onRename, onDuplicate, onDelete, onMove, renameRequest = 0, docKey, searchRequest = 0, search, onSearch } = props;
  const readOnly = readOnlyReason != null;
  // A phone shows this list in the tree sheet, above the features, while the header's switcher already lists
  // every element: it starts folded there so the sheet opens on the features. Its own key keeps a desktop's choice.
  const phone = usePhone();
  const [collapsed, setCollapsed] = usePersistentState<boolean>(phone ? "graphicad.nav.collapsed.phone" : "graphicad.nav.collapsed", phone);
  const [folds, setFolds] = usePersistentState<Record<string, boolean>>(`graphicad.nav.folds.${docKey}`, {}, isFolds);
  const { q, open: searchOpen } = search;
  const setQ = (next: string) => onSearch({ q: next, open: searchOpen });
  const setSearchOpen = (open: boolean) => onSearch({ q, open });
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);
  const drag = useRef<{ id: string; pointer: number; y: number; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  const typeahead = useRef({ text: "", at: 0 });

  const words = useMemo(() => queryWords(q), [q]);
  const matches = useMemo(() => {
    const m = new Map<string, SearchMatch>();
    if (!words.length) return m;
    for (const t of tabs) {
      const hit = matchElement(t.name, KIND_WORD[t.kind], t.entries?.() ?? [], words, HITS_PER_ELEMENT);
      if (hit) m.set(t.id, hit);
    }
    return m;
  }, [tabs, words]);
  const shown = useMemo(() => (words.length ? tabs.filter((t) => matches.has(t.id)) : tabs), [tabs, words, matches]);
  const showSearch = searchOpen || q !== "" || tabs.length >= FILTER_FROM;
  const hitIds = (t: NavTab) => {
    const m = matches.get(t.id);
    if (!m) return [];
    const ids = m.hits.map((_, i) => hitNavId(t.id, i));
    return m.total > m.hits.length ? [...ids, hitNavId(t.id, "more")] : ids;
  };
  const groups = useMemo(() => navGroups(shown), [shown]);
  // A filter opens every group that has a match; otherwise the person's folds, or each group's default.
  const isOpen = (g: { id: NavGroupId; folded: boolean }) => (words.length ? true : !(folds[g.id] ?? g.folded));
  const active = tabs.find((t) => t.id === activeId) ?? null;

  // The ids ↑/↓ walk, in order: each group, then its rows when it is open, each row followed by its search matches.
  const navIds = groups.flatMap((g) => [groupNavId(g.id), ...(isOpen(g) ? g.items.flatMap((t) => [t.id, ...hitIds(t)]) : [])]);
  const stop = focusId && navIds.includes(focusId) ? focusId : activeId && navIds.includes(activeId) ? activeId : (navIds[0] ?? null);
  const itemEl = (id: string) => treeRef.current?.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(id)}"]`) ?? null;
  const focusItem = (id: string | undefined) => {
    if (!id) return;
    setFocusId(id);
    itemEl(id)?.focus();
  };
  /** Opens an element from its row; the keys stay on the row through the element's own view mounting. */
  const openFromList = (id: string) => {
    refocus.current = id;
    openedFrom = { docKey, id, at: performance.now() };
    onOpen(id);
  };
  useLayoutEffect(() => {
    const o = openedFrom;
    if (!o || o.docKey !== docKey) return;
    if (performance.now() - o.at > OPENED_FROM_MS) {
      openedFrom = null;
      return;
    }
    const el = itemEl(o.id);
    if (!el) return; // its group opens on a later render
    openedFrom = null;
    setFocusId(o.id);
    if (document.activeElement !== el) el.focus({ preventScroll: true });
  });
  // ↑/↓, Home and End open the element they land on once the keys rest there (selection follows focus).
  const openTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (openTimer.current != null) window.clearTimeout(openTimer.current);
  }, []);
  const walkTo = (id: string | undefined) => {
    focusItem(id);
    if (openTimer.current != null) window.clearTimeout(openTimer.current);
    openTimer.current = null;
    if (!id || id === activeId || !tabs.some((t) => t.id === id)) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      // Only while the list still has the row: a click elsewhere in the meantime wins.
      const el = itemEl(id);
      if (!el || document.activeElement !== el) return;
      openFromList(id);
    }, WALK_OPEN_MS);
  };

  // The open element is always in view: its group opens and the list scrolls to it.
  useEffect(() => {
    if (!active) return;
    const g = navGroupOf(active);
    const def = groups.find((x) => x.id === g);
    if (def && !isOpen(def)) setFolds((f) => ({ ...f, [g]: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);
  useLayoutEffect(() => {
    if (activeId) itemEl(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, collapsed]);

  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id || renaming) return;
    refocus.current = null;
    const el = itemEl(id);
    if (el && document.activeElement !== el) el.focus();
  });

  const toggleGroup = (g: NavGroupId, open?: boolean) => {
    const def = groups.find((x) => x.id === g);
    if (!def) return;
    setFolds((f) => ({ ...f, [g]: open == null ? isOpen(def) : !open }));
  };

  const focusSearch = useRef(false);
  const openSearch = () => {
    if (collapsed) setCollapsed(false);
    setSearchOpen(true);
    focusSearch.current = true;
    setFocusTick((n) => n + 1);
  };
  // After the render that mounts the field: a keyboard shortcut runs outside React's event, so focusing in the handler would miss it.
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (!focusSearch.current || !searchRef.current) return;
    focusSearch.current = false;
    searchRef.current.focus();
    searchRef.current.select();
  }, [focusTick, showSearch, collapsed]);
  const closeSearch = () => {
    onSearch({ q: "", open: false });
    focusItem(stop ?? undefined);
  };
  const handledSearch = useRef(searchRequest);
  useEffect(() => {
    if (searchRequest === handledSearch.current) return;
    handledSearch.current = searchRequest;
    openSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchRequest]);

  /** Opens what a search match points at: its element, and a feature's row in it. */
  const openHit = (id: string) => {
    const h = parseHit(id);
    if (!h) return;
    const entry = h.index === "more" ? null : matches.get(h.tab)?.hits[h.index];
    if (entry?.feature) requestReveal(h.tab, entry.feature);
    onOpen(h.tab);
  };

  const startRename = (id: string) => {
    if (readOnly) return;
    if (collapsed) setCollapsed(false);
    setFocusId(id);
    setRenaming(id);
  };
  const handledRename = useRef(renameRequest);
  useEffect(() => {
    if (renameRequest === handledRename.current) return;
    handledRename.current = renameRequest;
    if (activeId) startRename(activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renameRequest]);
  const endRename = (id: string) => {
    if (treeRef.current?.contains(document.activeElement)) refocus.current = id;
    setRenaming(null);
  };

  const move = (id: string, by: -1 | 1, keepFocus = false) => {
    const to = moveWithinGroup(tabs, id, by);
    if (readOnly || to == null) return;
    if (keepFocus) refocus.current = id;
    onMove(id, to);
  };

  const menuFor = (t: NavTab): MenuItem[] => {
    const standard = standardItems({
      rename: () => setTimeout(() => startRename(t.id), 0),
      copyName: t.name,
      help: () => openHelp(TAB_HELP[t.kind] ?? ""),
      remove: () => onDelete(t.id),
      readOnlyReason,
    }).map((item) =>
      "id" in item && item.id === "std:delete" && tabs.length <= 1 && !readOnly ? { ...item, disabled: true as const, disabledReason: "A document needs at least one element" } : item,
    );
    const up = moveWithinGroup(tabs, t.id, -1);
    const down = moveWithinGroup(tabs, t.id, 1);
    return contextMenuItems({
      actions: [
        t.id !== activeId ? { label: "Open", icon: ArrowUpRight, onSelect: () => onOpen(t.id) } : null,
        { label: "Duplicate", icon: Copy, disabled: readOnly, disabledReason: readOnlyReason ?? "", onSelect: () => onDuplicate(t.id) },
        { label: "Move up", icon: ArrowUp, shortcut: "Mod+Shift+ArrowUp", disabled: readOnly || up == null, disabledReason: readOnlyReason ?? "First in its group", onSelect: () => move(t.id, -1) },
        { label: "Move down", icon: ArrowDown, shortcut: "Mod+Shift+ArrowDown", disabled: readOnly || down == null, disabledReason: readOnlyReason ?? "Last in its group", onSelect: () => move(t.id, 1) },
      ],
      standard,
    });
  };
  const onContextMenu = (e: MouseEvent<HTMLElement>, t: NavTab) => {
    e.stopPropagation();
    openShellContextMenu(e, menuFor(t), t.name);
  };

  const onTreeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (e.defaultPrevented || target.closest("input")) return;
    const id = target.closest<HTMLElement>("[data-nav-id]")?.dataset.navId;
    if (!id) return;
    const i = navIds.indexOf(id);
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openSearch();
      return;
    }
    const group = id.startsWith("group:") ? (id.slice(6) as NavGroupId) : null;
    const hit = parseHit(id);
    if (hit && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openHit(id);
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        focusItem(hit.tab);
        return;
      }
      if (e.key === "ArrowRight" || e.key === "F2") return;
    }
    const mod = detectPlatform() === "mac" ? e.metaKey : e.ctrlKey;
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && mod && e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (!group) move(id, e.key === "ArrowUp" ? -1 : 1, true);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const def = group ? groups.find((g) => g.id === group) : null;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        walkTo(navIds[Math.min(navIds.length - 1, i + 1)]);
        return;
      case "ArrowUp":
        e.preventDefault();
        walkTo(navIds[Math.max(0, i - 1)]);
        return;
      case "Home":
        e.preventDefault();
        walkTo(navIds[0]);
        return;
      case "End":
        e.preventDefault();
        walkTo(navIds.at(-1));
        return;
      case "ArrowRight":
        e.preventDefault();
        if (def) {
          if (!isOpen(def)) toggleGroup(def.id, true);
          else focusItem(def.items[0]?.id);
        } else if (navIds[i + 1]?.startsWith(`hit:${id}:`)) focusItem(navIds[i + 1]);
        return;
      case "ArrowLeft": {
        e.preventDefault();
        if (def) {
          if (isOpen(def)) toggleGroup(def.id, false);
          return;
        }
        const t = tabs.find((x) => x.id === id);
        if (t) focusItem(groupNavId(navGroupOf(t)));
        return;
      }
      case "Enter":
      case " ":
        e.preventDefault();
        if (def) toggleGroup(def.id);
        else openFromList(id);
        return;
      case "F2":
        if (!def) {
          e.preventDefault();
          startRename(id);
        }
        return;
    }
    // Typeahead: letters typed in quick succession jump to the next item whose name starts with them.
    if (e.key.length === 1 && !e.shiftKey && /\S/.test(e.key)) {
      const now = Date.now();
      const ta = typeahead.current;
      ta.text = now - ta.at < 700 ? ta.text + e.key.toLowerCase() : e.key.toLowerCase();
      ta.at = now;
      const label = (nid: string) => {
        if (nid.startsWith("group:")) return (groups.find((g) => groupNavId(g.id) === nid)?.label ?? "").toLowerCase();
        const h = parseHit(nid);
        if (h) return h.index === "more" ? "" : (matches.get(h.tab)?.hits[h.index]?.label ?? "").toLowerCase();
        return (tabs.find((t) => t.id === nid)?.name ?? "").toLowerCase();
      };
      const order = [...navIds.slice(i + (ta.text.length > 1 ? 0 : 1)), ...navIds.slice(0, i + 1)];
      const hit = order.find((nid) => label(nid).startsWith(ta.text));
      if (hit) {
        e.preventDefault();
        focusItem(hit);
      }
    }
  };

  // ---------------------------------------------------------------- drag to reorder, within a group

  const onRowPointerDown = (e: PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || readOnly || renaming || e.pointerType === "touch") return;
    drag.current = { id, pointer: e.pointerId, y: e.clientY, active: false };
  };
  const onTreePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (!d.active) {
      if (Math.abs(e.clientY - d.y) < DRAG_SLOP) return;
      d.active = true;
      treeRef.current?.setPointerCapture(e.pointerId);
    }
    const dragged = tabs.find((t) => t.id === d.id);
    const g = dragged && navGroupOf(dragged);
    // The row under the pointer, if it is in the same group; otherwise the drop stays where it was.
    const rows = [...(treeRef.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? [])];
    for (const el of rows) {
      const r = el.getBoundingClientRect();
      if (e.clientY < r.top || e.clientY > r.bottom) continue;
      const tid = el.dataset.tabId!;
      const t = tabs.find((x) => x.id === tid);
      if (!t || navGroupOf(t) !== g) return;
      const after = e.clientY > r.top + r.height / 2;
      setDrop((cur) => (cur && cur.target === tid && cur.after === after ? cur : { id: d.id, target: tid, after }));
      return;
    }
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>, cancel: boolean) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (!d.active) return;
    suppressClick.current = true;
    setTimeout(() => (suppressClick.current = false), 0);
    const target = drop;
    setDrop(null);
    if (cancel || !target) return;
    const from = tabs.findIndex((t) => t.id === d.id);
    const gap = tabs.findIndex((t) => t.id === target.target) + (target.after ? 1 : 0);
    const to = gap > from ? gap - 1 : gap;
    if (from >= 0 && to !== from) onMove(d.id, to);
  };
  useEffect(() => {
    if (!drop) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      drag.current = null;
      setDrop(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drop]);

  // ---------------------------------------------------------------- render

  const row = (t: NavTab, pos: number, size: number) => {
    const on = t.id === activeId;
    const glyph = <Icon icon={elementKindIcon(t.kind)} size={16} tone={on ? "duo" : "mono"} className="sh-docnav-glyph" />;
    const dropCls = drop && drop.target === t.id && drop.id !== t.id ? (drop.after ? " is-drop-after" : " is-drop-before") : "";
    if (renaming === t.id) {
      return (
        <div key={t.id} role="treeitem" aria-level={2} aria-setsize={size} aria-posinset={pos} aria-selected={on} data-nav-id={t.id} data-tab-id={t.id} className={`tab sh-docnav-row is-renaming${on ? " active is-active" : ""}`}>
          {glyph}
          <InlineEdit
            className="sh-docnav-edit"
            value={t.name}
            ariaLabel="Element name"
            editing
            allowEmpty
            maxLength={80}
            onCommit={(v) => v && onRename(t.id, v)}
            onEditingChange={(editing) => !editing && endRename(t.id)}
          />
        </div>
      );
    }
    return (
      <Tooltip key={t.id} content={t.name} description={t.state?.describe} shortcut={t.shortcut} side="right" ariaLabel={t.state?.describe ?? ""}>
        <div
          role="treeitem"
          aria-level={2}
          aria-setsize={size}
          aria-posinset={pos}
          aria-selected={on}
          aria-current={on ? "page" : undefined}
          id={`etab-${t.id}`}
          data-nav-id={t.id}
          data-tab-id={t.id}
          data-busy={t.state?.busy ? "" : undefined}
          className={`tab sh-docnav-row${on ? " active is-active" : ""}${drop?.id === t.id ? " is-dragging" : ""}${dropCls}`}
          tabIndex={stop === t.id ? 0 : -1}
          onFocus={() => setFocusId(t.id)}
          onClick={() => !suppressClick.current && openFromList(t.id)}
          onDoubleClick={() => startRename(t.id)}
          onContextMenu={(e) => onContextMenu(e, t)}
          onPointerDown={(e) => onRowPointerDown(e, t.id)}
        >
          {glyph}
          <span className="sh-docnav-name">
            <Marked text={t.name} words={words} />
          </span>
          {t.state && <span className="sh-docnav-chips"><Chips chips={t.state.chips} /></span>}
        </div>
      </Tooltip>
    );
  };

  /** Matches inside an element, under its row: level 3 of the tree. */
  const hitRows = (t: NavTab) => {
    const m = matches.get(t.id);
    if (!m || !m.hits.length) return [];
    const more = m.total - m.hits.length;
    const size = m.hits.length + (more > 0 ? 1 : 0);
    const item = (id: string, pos: number, body: ReactNode, label: string) => (
      <div
        key={id}
        role="treeitem"
        aria-level={3}
        aria-setsize={size}
        aria-posinset={pos}
        aria-selected={false}
        aria-label={label}
        data-nav-id={id}
        className="sh-docnav-hit"
        tabIndex={stop === id ? 0 : -1}
        onFocus={() => setFocusId(id)}
        onClick={() => openHit(id)}
      >
        <CornerDownRight size={14} aria-hidden="true" className="sh-docnav-hit-glyph" />
        {body}
      </div>
    );
    return [
      ...m.hits.map((h, i) =>
        item(
          hitNavId(t.id, i),
          i + 1,
          <>
            <span className="sh-docnav-hit-name">
              <Marked text={h.label} words={words} />
            </span>
            <span className="sh-docnav-hit-what">
              <Marked text={h.what} words={words} />
            </span>
          </>,
          `${h.label}, ${h.what} in ${t.name}`,
        ),
      ),
      ...(more > 0 ? [item(hitNavId(t.id, "more"), size, <span className="sh-docnav-hit-more">{more} more in {t.name}</span>, `${more} more in ${t.name}`)] : []),
    ];
  };
  const hitCount = [...matches.values()].reduce((n, m) => n + m.total, 0);

  return (
    <section className={`sh-docnav${collapsed ? " is-collapsed" : ""}`} aria-label={phrase("Document")}>
      <div className="sh-docnav-head">
        <button type="button" className="sh-docnav-title" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          <span className="sh-docnav-title-text">{phrase("Document")}</span>
          <span className="sh-docnav-count" aria-label={`${tabs.length} ${tabs.length === 1 ? "element" : "elements"}`}>
            {tabs.length}
          </span>
          {collapsed && active && (
            <span className="sh-docnav-current">
              <Icon icon={elementKindIcon(active.kind)} size={16} />
              <span className="sh-docnav-current-name">{active.name}</span>
            </span>
          )}
        </button>
        {/* A phone has these with their words: in the header's switcher and under Document in Tools. */}
        {!phone && (
          <>
            <IconButton
              size={24}
              icon={Search}
              label="Search the document"
              shortcut="Mod+Shift+F"
              description="Element names and what is inside them: features, instances, sheets, modules"
              pressed={showSearch && !collapsed}
              className="sh-docnav-search-btn"
              onClick={() => (searchOpen && !q ? closeSearch() : openSearch())}
            />
            <IconButton
              size={24}
              icon={Network}
              label="Relationships"
              shortcut="Mod+Shift+G"
              description="Every link between the elements, the version each reads, and the variables they share, as a graph"
              className="sh-docnav-rel-btn"
              onClick={() => openRelations({ focus: active?.id })}
            />
            <AddTabMenu options={addOptions} onAdd={onAdd} disabledReason={readOnlyReason} side="bottom" label="Add element" className="sh-docnav-add" />
          </>
        )}
      </div>
      {!collapsed && (
        <>
          {showSearch && (
            <div className="sh-docnav-search" role="search">
              <Input
                ref={searchRef}
                className="sh-docnav-filter"
                value={q}
                placeholder={phrase("Search the document")}
                aria-label={phrase("Search the document")}
                aria-describedby="sh-docnav-search-status"
                prefix={<Search size={14} aria-hidden="true" />}
                suffix={
                  q ? (
                    <button type="button" className="sh-docnav-clear" aria-label={phrase("Clear the search")} onClick={() => { setQ(""); searchRef.current?.focus(); }}>
                      <X size={14} aria-hidden="true" />
                    </button>
                  ) : undefined
                }
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (q) setQ("");
                    else closeSearch();
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    focusItem(navIds.find((id) => !id.startsWith("group:")));
                  } else if (e.key === "Enter") {
                    // The first match: an element whose name matched, or else the first thing inside one.
                    const first = navIds.find((id) => !id.startsWith("group:"));
                    if (!first) return;
                    e.preventDefault();
                    if (first.startsWith("hit:")) openHit(first);
                    else onOpen(first);
                  }
                }}
              />
              <p id="sh-docnav-search-status" className="ui-sr-only" aria-live="polite">
                {words.length ? (shown.length ? `${shown.length} ${shown.length === 1 ? "element" : "elements"}${hitCount ? `, ${hitCount} ${hitCount === 1 ? "match" : "matches"} inside` : ""}` : "Nothing matches") : ""}
              </p>
            </div>
          )}
          <div
            ref={treeRef}
            className="sh-docnav-tree"
            role="tree"
            aria-label={phrase("Elements")}
            onKeyDown={onTreeKeyDown}
            onPointerMove={onTreePointerMove}
            onPointerUp={(e) => endDrag(e, false)}
            onPointerCancel={(e) => endDrag(e, true)}
          >
            {/* A flat tree: each group's rows follow it as siblings, tied to it by aria-level, setsize and
                posinset. Nested inside the group's item, the rows' names became part of its visible text,
                which no name can match (axe label-content-name-mismatch). */}
            {groups.map((g, gi) => {
              const open = isOpen(g);
              const gid = groupNavId(g.id);
              return (
                <div key={g.id} role="none" className="sh-docnav-section" data-group={g.id}>
                  <div
                    role="treeitem"
                    aria-level={1}
                    aria-setsize={groups.length}
                    aria-posinset={gi + 1}
                    aria-expanded={open}
                    data-nav-id={gid}
                    data-group={g.id}
                    className="sh-docnav-group"
                    tabIndex={stop === gid ? 0 : -1}
                    onFocus={() => setFocusId(gid)}
                  >
                    <div className="sh-docnav-group-head" onClick={() => toggleGroup(g.id)}>
                      {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                      <span className="sh-docnav-group-name">{phrase(g.label)}</span>
                      <span className="sh-docnav-group-count">
                        <span className="ui-sr-only">, </span>
                        {g.items.length}
                      </span>
                    </div>
                  </div>
                  {open && g.items.map((t, i) => [row(t, i + 1, g.items.length), ...hitRows(t)])}
                </div>
              );
            })}
            {!groups.length && <p className="sh-docnav-none">Nothing in this document matches "{q}"</p>}
          </div>
        </>
      )}
    </section>
  );
}
