/**
 * The Parts list (plan W2, §4.6 item 8; PS-19, PS-20; usability critic: "a
 * part cannot be renamed anywhere"). One row per part: an appearance swatch,
 * the name, its material, volume and mass, and an eye. A part is renamed in
 * place by double-click, F2, the context menu or the "Rename part" command;
 * the name is kept in the document with the part's material and colour
 * (partNames.ts, partProps.ts), so the BOM, assemblies and drawings read it
 * too. Two parts can't share a name.
 *
 * Keys: ↑/↓ move, Space or a click selects (Shift adds, Ctrl/Cmd toggles),
 * F2 renames, Shift+F10 or the Menu key opens the context menu. One Tab stop.
 *
 * A long list (an imported assembly of hundreds of parts) draws only the rows
 * in view and a margin around them, with spacers for the rest: every row is a
 * handful of buttons, menus and tooltips, and rendering 650 of them on every
 * rebuild took seconds (2026-11-18). Rows carry aria-setsize and
 * aria-posinset, so a screen reader still hears "12 of 651".
 *
 * A part whose face, edge or vertex is picked in the view gets a lighter
 * "has a pick" row, and a pick made in the view scrolls its part's row into
 * view, so the list always shows which part the pick is on. A fixed part
 * (partProps.ts) shows a pin.
 */
import { phrase } from "../i18n";
import { Eye, EyeOff, MoreHorizontal, Pin } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ContextMenu, formatMass, IconButton, InlineEdit, Menu, Tooltip, type LengthUnit, type MenuItem } from "../ui";
import { formatVolume } from "./measure";
import type { RegenBody } from "./regen";

export interface PartRow {
  body: RegenBody;
  /** The BOM material, when one is set ("Steel"). */
  material?: string;
  /** g/cm³ when known (the part's own or its material's). */
  density?: number;
  /** Grams, from the material's density. */
  mass?: number;
  /** The colour set in Properties, as CSS; else the body's own. */
  color?: string;
  /** Fixed in place (partProps.ts). */
  fixed?: boolean;
}

interface Props {
  parts: PartRow[];
  hidden: ReadonlySet<string>;
  /** Selected refs; parts are "body:<id>". */
  selected: ReadonlySet<string>;
  /** Parts with a selected face, edge or vertex (partsOfSelection). */
  contains?: ReadonlySet<string>;
  readOnly: boolean;
  units: LengthUnit;
  /** The part being renamed in place, or null. */
  renaming: string | null;
  onRenamingChange(id: string | null): void;
  onRename(id: string, name: string): void;
  /** Why `name` can't be this part's name (another part has it), or null. */
  validateName?(id: string, name: string): string | null;
  onSelect(ref: string, mods: { extend: boolean; toggle: boolean }): void;
  onHover(ref: string | null): void;
  onToggleHidden(id: string): void;
  menuFor(refs: string[]): MenuItem[];
  /** R7-I: a status badge for a part (Manufacturability), with its words for the row's name. */
  status?(id: string): { node: ReactNode; text: string } | null;
  /** What an empty list says. */
  empty: string;
}

const isMenuKey = (e: KeyboardEvent) => e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

function openMenuAt(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + Math.min(48, r.width / 2), clientY: r.bottom - 4, button: 2, buttons: 2 }));
}

/** From this many parts the list draws only the rows in view (and OVERSCAN either side). */
export const WINDOW_FROM = 100;
const OVERSCAN = 24;
/** A row's height before one has been measured, px. */
const ROW_GUESS = 40;

/** The nearest ancestor that scrolls vertically. */
function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let e = el?.parentElement ?? null; e; e = e.parentElement) {
    const o = getComputedStyle(e).overflowY;
    if (o === "auto" || o === "scroll") return e;
  }
  return null;
}

/** sRGB 0..1 to a CSS colour; parts without a colour use the default satin token. */
const swatch = (b: RegenBody) => (b.color ? `rgb(${b.color.slice(0, 3).map((v) => Math.round(v * 255)).join(" ")})` : undefined);

export function PartsList(p: Props) {
  const list = useRef<HTMLUListElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const ids = p.parts.map((r) => r.body.id);
  const current = focus && ids.includes(focus) ? focus : ids[0] ?? null;
  const windowed = p.parts.length >= WINDOW_FROM;
  const rowH = useRef(ROW_GUESS);
  const [range, setRange] = useState<[number, number]>([0, 2 * OVERSCAN]);

  // Which rows are in view: from the scroller's position and the list's place in it.
  useEffect(() => {
    if (!windowed) return;
    const ul = list.current;
    const scroller = scrollerOf(ul);
    if (!ul || !scroller) {
      setRange([0, p.parts.length]);
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const row = ul.querySelector<HTMLElement>("[data-part]");
      if (row && row.offsetHeight > 0) rowH.current = row.offsetHeight;
      const top = ul.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(-top / rowH.current) - OVERSCAN);
      const count = Math.ceil(scroller.clientHeight / rowH.current) + 2 * OVERSCAN;
      // In steps of a few rows, so a scroll re-renders now and then rather than every pixel.
      const start = Math.max(0, first - (first % 8));
      setRange((r) => (r[0] === start && r[1] === start + count ? r : [start, start + count]));
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", soon, { passive: true });
    const ro = new ResizeObserver(soon);
    ro.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", soon);
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [windowed, p.parts.length]);

  const focusRow = (id: string) => {
    setFocus(id);
    // At once when the row exists (fast keys must not act on a stale row); otherwise once it is drawn.
    const find = () => list.current?.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`);
    const el = find();
    if (el) {
      el.focus();
      return;
    }
    // Off screen in a long list: bring its place into view, then focus it when the window has moved there.
    const i = ids.indexOf(id);
    const scroller = windowed ? scrollerOf(list.current) : null;
    if (scroller && list.current && i >= 0) {
      const top = list.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTop = Math.max(0, top + i * rowH.current - scroller.clientHeight / 2);
    }
    let tries = 8;
    const later = () => {
      const row = find();
      if (row) row.focus();
      else if (tries-- > 0) requestAnimationFrame(later);
    };
    requestAnimationFrame(later);
  };
  // A pick made in the view brings its part's row into view; one made in this list is already there.
  const ownPick = useRef(0);
  const picked = ids.find((id) => p.selected.has(`body:${id}`) || p.contains?.has(id));
  useEffect(() => {
    if (!picked || performance.now() - ownPick.current < 500) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-part="${CSS.escape(picked)}"]`);
    if (el) el.scrollIntoView?.({ block: "nearest" });
    else {
      const scroller = scrollerOf(list.current);
      if (scroller && list.current) {
        const top = list.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        scroller.scrollTop = Math.max(0, top + ids.indexOf(picked) * rowH.current - scroller.clientHeight / 2);
      }
    }
    // Only when the selection changes, not when the list re-renders for a rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.selected, p.contains]);
  const select = (ref: string, mods: { extend: boolean; toggle: boolean }) => {
    ownPick.current = performance.now();
    p.onSelect(ref, mods);
  };

  /** A right-click or the menu key acts on the whole selection when the row is in it (CAD convention). */
  const menuRefs = (ref: string) => (p.selected.has(ref) ? [...p.selected].filter((r) => r.startsWith("body:")) : [ref]);

  const onKey = (e: KeyboardEvent<HTMLLIElement>, id: string) => {
    if (e.target !== e.currentTarget) return;
    const ref = `body:${id}`;
    const i = ids.indexOf(id);
    if (isMenuKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!p.selected.has(ref)) select(ref, { extend: false, toggle: false });
      openMenuAt(e.currentTarget);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      // The selection follows the keys, as a click would: the part lights up in the view as the list is walked.
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End": {
        const next = e.key === "Home" ? ids[0] : e.key === "End" ? ids.at(-1) : ids[i + (e.key === "ArrowDown" ? 1 : -1)];
        if (next && next !== id) {
          e.preventDefault();
          focusRow(next);
          select(`body:${next}`, { extend: e.shiftKey, toggle: false });
        }
        return;
      }
      case " ":
      case "Enter":
        e.preventDefault();
        select(ref, { extend: e.shiftKey, toggle: false });
        return;
      case "F2":
        if (!p.readOnly) {
          e.preventDefault();
          e.stopPropagation();
          p.onRenamingChange(id);
        }
        return;
    }
  };

  if (!p.parts.length) return <p className="ps-parts-empty">{p.empty}</p>;
  const drawn = windowed ? p.parts.slice(range[0], range[1]) : p.parts;
  // The one Tab stop: the current row, or the first drawn one when the current row is scrolled out of the window.
  const tabStop = drawn.some((r) => r.body.id === current) ? current : drawn[0]?.body.id ?? null;

  return (
    // A flat tree, not a listbox: an option's children are presentational, and each row holds buttons (eye, actions).
    <ul ref={list} className="ps-parts-list" role="tree" aria-label={phrase("Parts")} aria-multiselectable="true">
      {windowed && range[0] > 0 && <li role="none" className="ps-parts-spacer" style={{ height: range[0] * rowH.current }} />}
      {drawn.map(({ body: b, material, mass, color, fixed }, k) => {
        const ref = `body:${b.id}`;
        const name = b.name ?? "Part";
        const visible = !p.hidden.has(b.id);
        const selected = p.selected.has(ref);
        const holds = !selected && !!p.contains?.has(b.id);
        const meta = [material ?? (b.kind === "sheet" ? "Sheet metal" : b.kind === "surface" ? "Surface" : null), b.mass ? formatVolume(b.mass.volume, p.units) : null, mass != null ? formatMass(mass) : null].filter(Boolean).join(" · ");
        const status = p.status?.(b.id) ?? null;
        const row = (
          <li
            key={b.id}
            data-part={b.id}
            role="treeitem"
            aria-level={1}
            aria-setsize={windowed ? p.parts.length : undefined}
            aria-posinset={windowed ? range[0] + k + 1 : undefined}
            aria-selected={selected}
            // The words the row shows, then its state (WCAG 2.5.3, label in name).
            aria-label={`${name}${meta ? ` ${meta}` : ""}${fixed ? ", fixed" : ""}${holds ? ", has the selection" : ""}${visible ? "" : ", hidden"}${status ? `, ${status.text}` : ""}`}
            tabIndex={tabStop === b.id ? 0 : -1}
            className={`ui-row ui-row--flat ps-part${selected ? " is-selected" : ""}${holds ? " has-pick" : ""}${visible ? "" : " is-hidden"}`}
            onFocus={(e) => e.target === e.currentTarget && setFocus(b.id)}
            onKeyDown={(e) => onKey(e, b.id)}
            onClick={(e: MouseEvent) => {
              if (p.renaming === b.id) return;
              setFocus(b.id);
              select(ref, { extend: e.shiftKey, toggle: e.ctrlKey || e.metaKey });
            }}
            onDoubleClick={() => !p.readOnly && p.onRenamingChange(b.id)}
            onContextMenu={() => {
              setFocus(b.id);
              if (!selected) select(ref, { extend: false, toggle: false });
            }}
            onMouseEnter={() => p.onHover(ref)}
            onMouseLeave={() => p.onHover(null)}
          >
            <span className="ps-swatch" style={{ background: color ?? swatch(b) }} aria-hidden="true" />
            <span className="ps-part-main">
              {p.renaming === b.id ? (
                <span className="ps-feat-rename" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  <InlineEdit
                    value={name}
                    ariaLabel="Part name"
                    editing
                    allowEmpty
                    validate={p.validateName ? (v) => p.validateName!(b.id, v) : undefined}
                    onEditingChange={(on) => {
                      if (!on) {
                        p.onRenamingChange(null);
                        // After the field has gone, so its own focus handling can't take it back.
                        requestAnimationFrame(() => focusRow(b.id));
                      }
                    }}
                    onCommit={(next) => p.onRename(b.id, next)}
                  />
                </span>
              ) : (
                <span className="ps-part-name ui-truncate">{name}</span>
              )}
              {/* A space between name and meta, so the row's text reads "Part 1 58.5 cm³" as its name does. */}
              {meta && " "}
              {meta && <span className="ps-part-meta num ui-truncate">{meta}</span>}
            </span>
            {fixed && (
              <Tooltip content="Fixed" description="Dragging, Move, Orient and Mate leave it where it is. Unfix it from its menu.">
                <span className="ps-part-fixed" aria-hidden="true"><Pin size={13} /></span>
              </Tooltip>
            )}
            {status?.node}
            <IconButton
              className={`ps-eye${visible ? " is-shown" : ""}`}
              size={24}
              tabIndex={-1}
              label={`${visible ? "Hide" : "Show"} ${name}`}
              icon={visible ? Eye : EyeOff}
              pressed={visible}
              onClick={(e) => {
                e.stopPropagation();
                p.onToggleHidden(b.id);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            />
            <span className="ps-feat-menu" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <Menu align="end" label={`${name} actions`} items={() => p.menuFor(menuRefs(ref))} trigger={<IconButton size={24} tabIndex={-1} label={`Actions for ${name}`} icon={MoreHorizontal} />} />
            </span>
          </li>
        );
        return (
          <ContextMenu key={b.id} items={() => p.menuFor(menuRefs(ref))}>
            {row}
          </ContextMenu>
        );
      })}
      {windowed && range[1] < p.parts.length && <li role="none" className="ps-parts-spacer" style={{ height: (p.parts.length - range[1]) * rowH.current }} />}
    </ul>
  );
}
