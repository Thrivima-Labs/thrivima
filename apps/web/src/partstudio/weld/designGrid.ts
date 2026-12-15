/**
 * The design table grid's logic (R7-C), apart from React so it is tested on
 * its own: moving between cells, what a typed or pasted value plans, which
 * cell an error belongs to, and the columns a user can add. Planning,
 * checking and CSV are ai-core's (designTable.ts), the functions the agents'
 * get/set/import_design_table tools run, so a cell the grid rejects the tool
 * rejects with the same words.
 */
import {
  csvEdit,
  DEFAULT_ROW,
  parseDelimited,
  planTable,
  SUPPRESSED,
  type CellError,
  type DesignTable,
  type DTColumn,
  type TableEdit,
  type TablePlan,
} from "@graphicad/ai-core/src/designTable";
import { featureFolders, FOLDER_KEY_PREFIX } from "@graphicad/ai-core/src/featureFolders";
import type { Dimension, Evaluator } from "@graphicad/ai-core/src/expr";
import { lengthUnitOf, type LengthUnit } from "@graphicad/ai-core/src/units";
import type { FeatureDef as CoreFeatureDef, PartStudio as CorePartStudio } from "@graphicad/ai-core";
import type { Document, PartStudio } from "../../doc/types";
import { orderedFeatures } from "../../doc/types";
import type { FeatureDef } from "../catalog";

export interface GridPos {
  /** Index into table.rows (0 is Default). */
  row: number;
  /** Index into table.columns. */
  col: number;
}

export type GridMove = "up" | "down" | "left" | "right" | "home" | "end" | "next" | "prev";

/** The cell a key moves to, or null at the grid's edge (Tab then leaves the grid). */
export function moveCell(p: GridPos, how: GridMove, rows: number, cols: number): GridPos | null {
  if (!rows || !cols) return null;
  switch (how) {
    case "up": return p.row > 0 ? { ...p, row: p.row - 1 } : null;
    case "down": return p.row < rows - 1 ? { ...p, row: p.row + 1 } : null;
    case "left": return p.col > 0 ? { ...p, col: p.col - 1 } : null;
    case "right": return p.col < cols - 1 ? { ...p, col: p.col + 1 } : null;
    case "home": return { ...p, col: 0 };
    case "end": return { ...p, col: cols - 1 };
    case "next": return p.col < cols - 1 ? { ...p, col: p.col + 1 } : p.row < rows - 1 ? { row: p.row + 1, col: 0 } : null;
    case "prev": return p.col > 0 ? { ...p, col: p.col - 1 } : p.row > 0 ? { row: p.row - 1, col: cols - 1 } : null;
  }
}

/** What planTable needs: the document's unit, the variables expressions see, the evaluator and each variable's kind. */
export interface TableContext {
  unit: LengthUnit;
  scope: Record<string, string>;
  evaluate?: Evaluator;
  varDim: (name: string) => Dimension | null;
}

export function tableContext(doc: Pick<Document, "variables" | "units">, ps: PartStudio, evaluate?: Evaluator): TableContext {
  // The scope agents see too (ai-core engine.ts scopeOf): the document's variables, the studio's on top.
  const scope = { ...((doc.variables as Record<string, string> | undefined) ?? {}), ...ps.variables };
  return {
    unit: lengthUnitOf(doc),
    scope,
    evaluate,
    varDim: (name) => {
      if (!(name in scope) || !evaluate) return null;
      const r = evaluate(name, scope);
      return r.error ? null : r.dim === "angle" ? "angle" : r.dim === "scalar" ? "scalar" : r.dim === "length" ? "length" : null;
    },
  };
}

const core = (ps: PartStudio) => ps as unknown as CorePartStudio;
const coreCatalog = (c: readonly FeatureDef[]) => c as unknown as readonly CoreFeatureDef[];

/** Plan an edit of the table (one batch, or errors per cell and nothing). */
export function plan(ps: PartStudio, tab: string, catalog: readonly FeatureDef[], edit: TableEdit, ctx: TableContext): TablePlan {
  return planTable(core(ps), tab, coreCatalog(catalog), edit, ctx);
}

/** The edit one typed cell makes; "" clears a configuration's override. */
export function cellEdit(table: DesignTable, p: GridPos, raw: string): TableEdit {
  const row = table.rows[p.row];
  const col = table.columns[p.col];
  return { rows: { [row.name]: { [col.key]: raw.trim() } } };
}

/** The text a cell shows: suppression reads suppressed / active, as the CSV writes it. */
export function cellText(col: DTColumn, v: string): string {
  return col.kind === "suppression" && v !== "" ? (v === "true" ? "suppressed" : "active") : v;
}

/** The next value of an on/off cell (Space): Default flips; a configuration goes on, off, then back to Default. */
export function toggled(col: DTColumn, isDefault: boolean, v: string): string {
  const word = (b: boolean) => (col.kind === "suppression" ? (b ? "suppressed" : "active") : String(b));
  if (isDefault) return word(v !== "true");
  const base = col.base === "true";
  if (v === "") return word(!base);
  if (v === String(!base)) return word(base);
  return "";
}

export const cellKey = (row: string, colKey: string) => `${row}\u0001${colKey}`;

/** planTable's errors on cells (by row name and column key), and the rest (unknown columns, names). */
export function placeErrors(table: DesignTable, errors: readonly CellError[]): { cells: Map<string, string>; other: CellError[] } {
  const cells = new Map<string, string>();
  const other: CellError[] = [];
  for (const e of errors) {
    const col = table.columns.find((c) => c.header === e.column || c.key === e.column);
    const row = table.rows.find((r) => r.name === e.configuration);
    if (col && row) cells.set(cellKey(row.name, col.key), e.message);
    else other.push(e);
  }
  return { cells, other };
}

/**
 * A paste: a whole table (its first cell says Configuration) merges by
 * configuration and column name, as import does; anything else fills cells
 * from the focused one, right and down, as a spreadsheet pastes a block.
 * Cells past the grid's edge are counted, not added.
 */
export function pasteEdit(table: DesignTable, at: GridPos, text: string): { edit?: TableEdit; cells: number; dropped: number; whole: boolean; error?: string } {
  const rows = parseDelimited(text);
  if (!rows.length) return { cells: 0, dropped: 0, whole: false, error: "The clipboard has no cells." };
  if (rows.length > 1 && /^(configuration|config|name)$/i.test(rows[0][0]?.trim() ?? "")) {
    const { edit, error } = csvEdit(text);
    if (!edit) return { cells: 0, dropped: 0, whole: true, error };
    const cells = Object.values(edit.rows ?? {}).reduce((n, r) => n + Object.keys(r).length, 0);
    return { edit, cells, dropped: 0, whole: true };
  }
  const out: Record<string, Record<string, string>> = {};
  let cells = 0;
  let dropped = 0;
  rows.forEach((r, i) =>
    r.forEach((v, j) => {
      const row = table.rows[at.row + i];
      const col = table.columns[at.col + j];
      if (!row || !col) {
        dropped++;
        return;
      }
      (out[row.name] ??= {})[col.key] = v.trim();
      cells++;
    }),
  );
  return { edit: { rows: out }, cells, dropped, whole: false };
}

export interface ColumnChoice {
  feature: string;
  name: string;
  params: { key: string; label: string }[];
}

/**
 * The feature columns a user can add, in tree order: every expression,
 * choice, on/off or text parameter of a feature (not selections or data),
 * and its suppression, minus the columns already shown.
 */
export function columnChoices(ps: PartStudio, catalog: readonly FeatureDef[], table: DesignTable): ColumnChoice[] {
  const shown = new Set(table.columns.map((c) => c.key));
  const out: ColumnChoice[] = [];
  // Folders first: one column switches every feature in a folder (gc-core configs.rs `@folder:<id>.suppressed`).
  for (const [id, folder] of Object.entries(featureFolders(ps)).sort(([, a], [, b]) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const key = `${FOLDER_KEY_PREFIX}${id}`;
    if (!shown.has(`@${key}.${SUPPRESSED}`)) out.push({ feature: key, name: `${folder.name} (folder)`, params: [{ key: SUPPRESSED, label: "Suppressed" }] });
  }
  for (const f of orderedFeatures(ps)) {
    const def = catalog.find((d) => d.kind === f.kind);
    const params = (def?.params ?? [])
      .filter((p) => p.kind.type !== "refs" && p.kind.type !== "data")
      .map((p) => ({ key: p.key, label: p.label }))
      .concat([{ key: SUPPRESSED, label: "Suppressed" }])
      .filter((p) => !shown.has(`@${f.id}.${p.key}`));
    if (params.length) out.push({ feature: f.id, name: f.name, params });
  }
  return out;
}

export { DEFAULT_ROW };
