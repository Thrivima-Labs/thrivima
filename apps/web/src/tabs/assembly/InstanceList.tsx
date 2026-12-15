/**
 * The Instances list (F21): a filter field and a list that renders only the
 * rows on screen, so an imported 266-instance robot scrolls as smoothly as a
 * 3-part bracket. Folder, link and repeat rows open with their chevron (or
 * Right/Left), select their instances with a click, and take shift- and
 * ctrl-clicks like instance rows. Rows keep the `.list-row.dt-row` classes and
 * `data-instance` the e2e contract reads.
 */
import { phrase } from "../../i18n";
import { ChevronRight, Folder as FolderIcon, Layers, Link2, Search, X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Badge, IconButton, Input } from "../../ui";
import { isMenuKey, menuPointFor } from "../menus";
import { type InstanceRow, rowInstances, type SubChildRow, type TreeRow } from "./instanceTree";

const ROW = 28;
const OVERSCAN = 12;
/** Up to this many rows render without windowing, so small lists behave exactly as before. */
const PLAIN = 80;

export interface InstanceListProps {
  rows: TreeRow[];
  total: number;
  filter: string;
  onFilter: (v: string) => void;
  selected: ReadonlySet<string>;
  /** Renders an instance row's `<li>` (AssemblyStudio owns its actions); `style` must be passed through. */
  renderInstance: (row: InstanceRow, style: React.CSSProperties, focusKey: string | null) => ReactNode;
  /** Renders a sub-assembly child's row (its eye, its connectors); `style` must be passed through. */
  renderSubChild?: (row: SubChildRow, style: React.CSSProperties) => ReactNode;
  onToggle: (key: string) => void;
  /** A click on a folder, link or repeat row: its instances, and how to combine them with the selection. */
  onSelectRow: (row: TreeRow, mods: { shift: boolean; ctrl: boolean }) => void;
  onRowMenu: (row: TreeRow, at: { x: number; y: number }) => void;
  /** Scrolls this row into view when it changes (a part picked in the view). */
  revealKey: string | null;
  /** Shown after a container's count, e.g. "Fixed" for the base link. */
  containerBadge?: (row: TreeRow) => ReactNode;
  emptyNote?: ReactNode;
}

export function InstanceList({ rows, total, filter, onFilter, selected, renderInstance, renderSubChild, onToggle, onSelectRow, onRowMenu, revealKey, containerBadge, emptyNote }: InstanceListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !revealKey) return;
    const k = rows.findIndex((r) => r.key === revealKey);
    if (k < 0) return;
    const y = k * ROW;
    if (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, y - el.clientHeight / 3);
    // Only when the target changes: scrolling by hand afterwards is the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealKey]);

  const windowed = rows.length > PLAIN;
  const first = windowed ? Math.max(0, Math.floor(view.top / ROW) - OVERSCAN) : 0;
  const last = windowed ? Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + OVERSCAN) : rows.length;
  const shown = rows.slice(first, last);

  // Roving focus: arrows move between rows, Right/Left open and close containers.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const moveFocus = (from: string, delta: number) => {
    const k = rows.findIndex((r) => r.key === from);
    const next = rows[Math.max(0, Math.min(rows.length - 1, k + delta))];
    if (!next) return;
    setFocusKey(next.key);
    const el = scroller.current;
    if (el) {
      const y = rows.indexOf(next) * ROW;
      if (y < el.scrollTop) el.scrollTop = y;
      else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
    }
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(next.key)}"] .dt-row-main`)?.focus());
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (!key || (e.target as HTMLElement).closest("input")) return;
    const row = rows.find((r) => r.key === key);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(key, e.key === "ArrowDown" ? 1 : -1);
    } else if (row && row.kind === "instance" && row.sub && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      if (row.sub.expanded !== (e.key === "ArrowRight")) {
        e.preventDefault();
        onToggle(`s:${row.instance.id}`);
      }
    } else if (row && row.kind !== "instance" && row.kind !== "subchild" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      if (row.expanded !== (e.key === "ArrowRight")) {
        e.preventDefault();
        onToggle(row.key);
      }
    }
  };

  const container = (r: Exclude<TreeRow, InstanceRow | SubChildRow>, style: React.CSSProperties) => {
    const ids = rowInstances(r);
    const all = ids.length > 0 && ids.every((id) => selected.has(id));
    const Icon = r.kind === "repeat" ? Layers : r.kind === "folder" ? FolderIcon : Link2;
    const what = r.kind === "repeat" ? "copies" : r.kind === "folder" ? "folder" : "link";
    return (
      <li key={r.key} data-row-key={r.key} data-folder={r.kind === "folder" ? r.id : undefined} data-group={r.kind === "group" ? r.id : undefined}
        data-repeat={r.kind === "repeat" ? r.name : undefined} style={style}
        className={`list-row dt-row dt-container-row is-${r.kind}${all ? " is-selected" : ""}`}
        onContextMenu={(e) => {
          e.preventDefault();
          onRowMenu(r, { x: e.clientX, y: e.clientY });
        }}>
        <IconButton className="dt-disclosure" size={24} icon={ChevronRight} label={`${r.expanded ? "Close" : "Open"} ${r.name}`} aria-expanded={r.expanded}
          onClick={(e) => { e.stopPropagation(); onToggle(r.key); }} />
        <button type="button" className="dt-row-main" aria-current={all ? "true" : undefined} tabIndex={focusKey === r.key || (!focusKey && rows[0]?.key === r.key) ? 0 : -1}
          title={`Selects the ${ids.length} ${ids.length === 1 ? "instance" : "instances"} in this ${what}`}
          onFocus={() => setFocusKey(r.key)}
          onClick={(e) => onSelectRow(r, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey })}
          onKeyDown={(e) => {
            if (isMenuKey(e)) {
              e.preventDefault();
              onRowMenu(r, menuPointFor(e.currentTarget));
            }
          }}>
          <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
          <span className="ui-truncate">{r.name}</span>
          {/* check-ui-allow glyph-icon: the multiplication sign of a count ("×45"), text not an icon */}
          {r.kind === "repeat" ? <span className="dt-meta num">×{ids.length}</span> : <Badge size="sm" tone="neutral">{ids.length}</Badge>}
        </button>
        {containerBadge?.(r)}
      </li>
    );
  };

  return (
    <div className="dt-instance-list">
      <div className="dt-filter">
        <Input size={28} value={filter} onChange={(e) => onFilter(e.target.value)} placeholder={`Filter ${total} instances`} aria-label={phrase("Filter instances")}
          prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
          onKeyDown={(e) => {
            if (e.key === "Escape" && filter) {
              e.stopPropagation();
              onFilter("");
            }
          }}
          suffix={filter ? <IconButton size={24} icon={X} label="Clear the filter" onClick={() => onFilter("")} /> : undefined} />
      </div>
      <div ref={scroller} className="dt-instance-scroll" onScroll={(e) => windowed && setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
        <ul className="list dt-list" aria-label={phrase("Instances")} data-rows={rows.length} onKeyDown={onKeyDown}
          style={windowed ? { paddingTop: first * ROW, paddingBottom: (rows.length - last) * ROW } : undefined}>
          {shown.map((r) => {
            const style: React.CSSProperties = r.depth ? { paddingLeft: `calc(var(--sp-2) + ${r.depth * 16}px)` } : {};
            return r.kind === "instance" ? renderInstance(r, style, focusKey) : r.kind === "subchild" ? renderSubChild?.(r, style) ?? null : container(r, style);
          })}
        </ul>
        {!rows.length && (filter ? <p className="dt-panel-note">No instance matches “{filter}”.</p> : emptyNote)}
      </div>
    </div>
  );
}
