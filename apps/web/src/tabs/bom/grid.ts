/**
 * Keyboard model of the BOM grid (plan 4.9 task 14), kept apart from React so
 * it can be tested. Row 0 is the header row: sorting and the column menu are
 * reached from it with the same keys as every cell. Spreadsheet conventions:
 * the arrows move, Tab moves along the row and wraps, Enter or F2 edits, and
 * typing starts an edit with that character. Tab past the last cell (or
 * Shift+Tab before the first) returns null, so focus leaves the grid and the
 * grid is never a keyboard trap (WCAG 2.1.2).
 */

export type GridPos = readonly [row: number, col: number];
export interface GridSize { rows: number; cols: number }
export interface GridKey { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }

export type GridAction =
  | { type: "move"; to: [number, number] }
  /** Start editing; `initial` replaces the value (a typed character), absent keeps it. */
  | { type: "edit"; initial?: string }
  /** Space: toggle a checkbox, open a choice, sort by a header. */
  | { type: "activate" }
  /** Delete or Backspace: clear the cell (an entered mass goes back to the computed one). */
  | { type: "clear" };

/** Rows a Page Up or Page Down moves by. */
export const PAGE_ROWS = 10;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function clampPos([r, c]: GridPos, { rows, cols }: GridSize): [number, number] {
  return [clamp(r, 0, Math.max(0, rows - 1)), clamp(c, 0, Math.max(0, cols - 1))];
}

/** The cell after `at` along reading order (`dir` 1) or before it (-1); null past either end. */
export function stepAlong([r, c]: GridPos, dir: 1 | -1, { rows, cols }: GridSize): [number, number] | null {
  let rr = r, cc = c + dir;
  if (cc >= cols) (rr += 1), (cc = 0);
  else if (cc < 0) (rr -= 1), (cc = cols - 1);
  return rr < 0 || rr >= rows ? null : [rr, cc];
}

/** Where focus goes after an edit is kept with Enter (down), Shift+Enter (up), Tab (along) or Shift+Tab (back). */
export function afterCommit(at: GridPos, how: "down" | "up" | "next" | "previous", size: GridSize, firstBodyRow = 1): [number, number] {
  if (how === "down" || how === "up") {
    const [r, c] = clampPos([at[0] + (how === "down" ? 1 : -1), at[1]], size);
    return [Math.max(firstBodyRow, r), c];
  }
  const next = stepAlong(at, how === "next" ? 1 : -1, size);
  return next && next[0] >= firstBodyRow ? next : [at[0], at[1]];
}

/** True for a key that types a character (not a shortcut, not a named key). */
export const isPrintable = (e: GridKey) => e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;

/** What a key does on the cell at `at` while nothing is being edited. Null: the grid leaves it alone. */
export function gridKey(e: GridKey, at: GridPos, size: GridSize): GridAction | null {
  const [r, c] = at;
  const mod = e.ctrlKey || e.metaKey;
  if (e.altKey) return null;
  switch (e.key) {
    case "ArrowUp": return { type: "move", to: clampPos([mod ? 0 : r - 1, c], size) };
    case "ArrowDown": return { type: "move", to: clampPos([mod ? size.rows - 1 : r + 1, c], size) };
    case "ArrowLeft": return { type: "move", to: clampPos([r, mod ? 0 : c - 1], size) };
    case "ArrowRight": return { type: "move", to: clampPos([r, mod ? size.cols - 1 : c + 1], size) };
    case "Home": return { type: "move", to: mod ? [0, 0] : [r, 0] };
    case "End": return { type: "move", to: clampPos(mod ? [size.rows - 1, size.cols - 1] : [r, size.cols - 1], size) };
    case "PageUp": return { type: "move", to: clampPos([r - PAGE_ROWS, c], size) };
    case "PageDown": return { type: "move", to: clampPos([r + PAGE_ROWS, c], size) };
    case "Tab": {
      if (mod) return null;
      const to = stepAlong(at, e.shiftKey ? -1 : 1, size);
      return to ? { type: "move", to } : null;
    }
    case "Enter":
    case "F2":
      return mod ? null : { type: "edit" };
    case " ":
      return mod ? null : { type: "activate" };
    case "Delete":
    case "Backspace":
      return mod ? null : { type: "clear" };
  }
  return isPrintable(e) ? { type: "edit", initial: e.key } : null;
}
