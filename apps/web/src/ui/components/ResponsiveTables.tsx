/**
 * ResponsiveTables (mobile pass): on phones and tablets, every table on the
 * page gets the kit Table's small-screen behaviour, including tables that
 * areas draw themselves (DFM results, the BOM's manufacturability roll-up,
 * materials, flat patterns, cut lists): each body cell is labelled from its
 * column's header (data-label), and the table opts into the card layout
 * (data-cards), so table.css scrolls it sideways with its first column held
 * and shows each row as a card at 599 px and narrower. Tables marked
 * data-cards="off" are left alone. Desktop windows run none of this.
 */
import { useEffect } from "react";
import { useCompact } from "../lib/media";
import { labelCells } from "./Table";

/** Opts one table in (unless it opted out) and labels its cells. */
export function prepareTable(t: HTMLTableElement): void {
  if (t.getAttribute("data-cards") === "off") return;
  if (!t.hasAttribute("data-cards") && !t.classList.contains("ui-table")) t.setAttribute("data-cards", "");
  labelCells(t);
}

export function ResponsiveTablesHost() {
  const compact = useCompact();
  useEffect(() => {
    if (!compact || typeof MutationObserver === "undefined") return;
    let frame = 0;
    // Rows come and go with the data; one pass per frame however many changes arrive.
    const run = () => {
      frame = 0;
      for (const t of Array.from(document.querySelectorAll<HTMLTableElement>("table"))) prepareTable(t);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };
    run();
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [compact]);
  return null;
}
