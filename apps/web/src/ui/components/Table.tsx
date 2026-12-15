/**
 * Table: a <table> in a scrolling frame with a sticky header, 32 px rows and
 * right-aligned tabular numbers (plan section 2.5). The styles live in
 * table.css, so any <table className="ui-table"> inside a .ui-table-wrap
 * gets them; mark number cells and their header with className="num", and
 * the selected row with aria-selected="true".
 *
 * Phones and tablets (mobile pass): the frame scrolls sideways with the first
 * column held in place; at 599 px and narrower each row is a card of
 * label-value pairs. Table labels every body cell from its column's header
 * (data-label) for the cards, so callers change nothing; `cards={false}`
 * keeps a spreadsheet-like table (a design table) a table.
 */
import { type CSSProperties, type TableHTMLAttributes, useLayoutEffect, useRef } from "react";
import { cx } from "./cx";
import "./table.css";

export interface TableProps extends TableHTMLAttributes<HTMLTableElement> {
  /** Frame height limit; the header stays put while the body scrolls. */
  maxHeight?: number | string;
  /** Drops the frame's border and radius, for a table that fills a panel. */
  flush?: boolean;
  wrapClassName?: string;
  wrapStyle?: CSSProperties;
  /** Rows as cards at phone width (default); false keeps the grid, scrolling sideways. */
  cards?: boolean;
}

/** Writes each body and footer cell's column header into data-label (colSpan aware). */
export function labelCells(table: HTMLTableElement): void {
  const heads: string[] = [];
  for (const cell of Array.from(table.tHead?.rows[0]?.cells ?? [])) {
    const text = (cell.getAttribute("aria-label") || cell.textContent || "").trim();
    for (let i = 0; i < (cell.colSpan || 1); i++) heads.push(text);
  }
  const sections = [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])];
  for (const section of sections) {
    for (const row of Array.from(section.rows)) {
      let col = 0;
      for (const cell of Array.from(row.cells)) {
        const h = heads[col] ?? "";
        if (cell.getAttribute("data-label") !== h) cell.setAttribute("data-label", h);
        col += cell.colSpan || 1;
      }
    }
  }
}

export function Table({ maxHeight, flush, wrapClassName, wrapStyle, className, cards = true, children, ...rest }: TableProps) {
  const ref = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t || typeof MutationObserver === "undefined") return;
    labelCells(t);
    // Rows and headers change with the data; the labels follow (attribute writes are not observed).
    const mo = new MutationObserver(() => labelCells(t));
    mo.observe(t, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, []);
  return (
    <div className={cx("ui-table-wrap", flush && "is-flush", wrapClassName)} style={maxHeight != null ? { maxHeight, ...wrapStyle } : wrapStyle}>
      <table ref={ref} className={cx("ui-table", className)} data-cards={cards ? "" : undefined} {...rest}>
        {children}
      </table>
    </div>
  );
}
