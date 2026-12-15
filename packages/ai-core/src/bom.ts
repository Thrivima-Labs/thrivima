/**
 * BOM results as gc-bom returns them, and as rows for a model to read. The
 * rows themselves are built by bomRows.ts, the builder the BOM tab uses too.
 */

export interface BomSettings {
  assembly?: string;
  view?: string;
  filter?: string;
  item_numbers?: Record<string, number>;
  hidden_columns?: string[];
  currency?: string;
}

export interface BomLine {
  key: string;
  path: string;
  item: string;
  level: number;
  kind: string;
  quantity: number;
  total_quantity: number;
  cells: (string | number | null)[];
}
export interface Bom {
  columns: { key: string; label: string; numeric: boolean }[];
  lines: BomLine[];
  totals: Record<string, number>;
  warnings?: string[];
}

/** BOM properties an agent may set on a part line. */
export const BOM_FIELDS = ["part_number", "description", "vendor", "cost", "purchased", "material", "mass", "name"] as const;

/** BOM lines as records keyed by column, for a model to read. Nested lines (sub-assemblies) say their level and kind. */
export function bomRows(bom: Bom): Record<string, unknown>[] {
  const nested = bom.lines.some((l) => l.level > 0 || l.kind === "assembly");
  return bom.lines.map((l) => {
    const row: Record<string, unknown> = { key: l.key, ...(nested ? { level: l.level, kind: l.kind } : {}) };
    bom.columns.forEach((c, i) => {
      const v = l.cells[i];
      if (v !== null && v !== "" && !(c.key === "purchased" && (v as unknown) === false)) row[c.key] = v;
    });
    return row;
  });
}

/** One line of a structured BOM with the lines under it: what a JSON export keeps of the tree. */
export interface BomNode {
  item: string;
  key: string;
  kind: string;
  quantity: number;
  total_quantity: number;
  fields: Record<string, string | number | null>;
  children: BomNode[];
}

/**
 * The lines of a BOM as a tree, sub-assemblies holding their parts (structured
 * view); other views give a flat list. Quantities stay per parent, with the
 * total across the whole assembly beside them.
 */
export function bomTree(bom: Bom): BomNode[] {
  const roots: BomNode[] = [];
  const stack: { level: number; node: BomNode }[] = [];
  for (const l of bom.lines) {
    const fields: Record<string, string | number | null> = {};
    bom.columns.forEach((c, i) => (fields[c.key] = l.cells[i] ?? null));
    const node: BomNode = { item: l.item, key: l.key, kind: l.kind, quantity: l.quantity, total_quantity: l.total_quantity, fields, children: [] };
    while (stack.length && stack[stack.length - 1].level >= l.level) stack.pop();
    (stack.length ? stack[stack.length - 1].node.children : roots).push(node);
    stack.push({ level: l.level, node });
  }
  return roots;
}

/** The BOM as JSON that keeps its structure: columns, the tree of lines, totals and warnings. */
export function bomJson(bom: Bom & { view?: string }, name?: string): string {
  return JSON.stringify({ ...(name ? { name } : {}), ...(bom.view ? { view: bom.view } : {}), columns: bom.columns, lines: bomTree(bom), totals: bom.totals, ...(bom.warnings?.length ? { warnings: bom.warnings } : {}) }, null, 2);
}
