/** Sorting the BOM's lines by one column (this view only; the document keeps item order). */

export interface BomSort { key: string; dir: 1 | -1 }
type Cell = string | number | boolean | null | undefined;

const blank = (v: Cell) => v == null || v === "";

/**
 * `lines` ordered by cell `col`: numbers by value, text in natural order
 * ("Part 2" before "Part 10"). Empty cells go last in either direction, and
 * equal cells keep their item order, so sorting never shuffles ties.
 */
export function sortLines<L extends { cells: readonly Cell[] }>(lines: readonly L[], col: number, dir: 1 | -1): L[] {
  if (col < 0) return lines.slice();
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => {
      const x = a.l.cells[col], y = b.l.cells[col];
      if (blank(x) || blank(y)) return blank(x) === blank(y) ? a.i - b.i : blank(x) ? 1 : -1;
      const n = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
      return n * dir || a.i - b.i;
    })
    .map((e) => e.l);
}

/** A header click: ascending, then descending, then back to item order. */
export function nextSort(cur: BomSort | null, key: string): BomSort | null {
  if (cur?.key !== key) return { key, dir: 1 };
  return cur.dir === 1 ? { key, dir: -1 } : null;
}
