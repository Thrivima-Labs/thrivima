/**
 * Design tables (R7-C), modelled on SolidWorks design tables: a grid whose rows are the Default and each
 * configuration, and whose columns are variables, feature parameters and
 * feature or feature-folder suppression. A configuration's empty cell keeps the Default value;
 * the Default row edits the model itself.
 *
 * Overrides live in the Component's configurations (`@<feature>.<param>`,
 * gc-core configs.rs), so every edit is a `set_config_value` (or, on the
 * Default row, `set_variable` / `set_param` / `set_suppressed`) with an exact
 * inverse; a whole-table change is one batch, one undo step. Columns the user
 * added before any configuration overrides them are kept in the
 * `design_table` collection so the grid shows them.
 *
 * The app's grid and the agents' tools share these functions: the same
 * columns, the same CSV, the same per-cell checks.
 */
import type { ChangeInfo, EngineHost, ToolDef, ToolResult } from "./engine";
import { exprText, type Dimension, type Evaluator } from "./expr";
import { didYouMean, show, type JsonSchema } from "./schema";
import type { Feature, FeatureDef, Op, ParamSpec, ParamValue, PartStudio, RegenView } from "./types";
import { orderedFeatures } from "./types";
import { FOLDER_KEY_PREFIX, featureFolders, folderMembers, folderOf } from "./featureFolders";
import type { LengthUnit } from "./units";

export const DEFAULT_ROW = "Default";
export const TABLE_COLLECTION = "design_table";
export const SUPPRESSED = "suppressed";

export type ColumnKind = "variable" | "parameter" | "suppression";

export interface DTColumn {
  /** Stored key: a variable name, `@<feature>.<param>` or `@<feature>.suppressed`. */
  key: string;
  /** What the grid and the CSV show: `width`, `Pocket.depth`, `Pocket.suppressed`. */
  header: string;
  kind: ColumnKind;
  feature?: string;
  /** A folder's suppression column (`@folder:<id>.suppressed`): every member at once. */
  folder?: string;
  param?: string;
  /** How a cell is read and checked. */
  type: "length" | "angle" | "scalar" | "bool" | "choice" | "text";
  options?: string[];
  /** The Default row's value. */
  base: string;
}

export interface DTRow {
  name: string;
  /** Column key → the cell: an override, or "" for the Default value. */
  cells: Record<string, string>;
}

export interface DesignTable {
  columns: DTColumn[];
  rows: DTRow[];
}

export interface CellError {
  configuration: string;
  column: string;
  message: string;
}

const overrideKey = (feature: string, param: string) => `@${feature}.${param}`;

export function parseOverride(key: string): { feature: string; param: string } | null {
  const m = /^@([^.]+)\.(.+)$/.exec(key);
  return m ? { feature: m[1], param: m[2] } : null;
}

const paramText = (v: ParamValue | undefined): string =>
  !v ? "" : v.t === "bool" ? String(v.v) : v.t === "expr" || v.t === "text" || v.t === "choice" ? v.v : "";

function specOf(catalog: readonly FeatureDef[], f: Feature, param: string): ParamSpec | undefined {
  return catalog.find((d) => d.kind === f.kind)?.params.find((p) => p.key === param);
}

/** A column for a stored key, or null when its feature or parameter is gone. */
export function columnOf(ps: PartStudio, catalog: readonly FeatureDef[], key: string, varDim?: (name: string) => Dimension | null): DTColumn | null {
  const o = parseOverride(key);
  if (!o) {
    if (!(key in ps.variables)) return null;
    return { key, header: key, kind: "variable", type: varDim?.(key) ?? "length", base: ps.variables[key] };
  }
  if (o.feature.startsWith(FOLDER_KEY_PREFIX)) {
    const id = o.feature.slice(FOLDER_KEY_PREFIX.length);
    const folder = featureFolders(ps)[id];
    if (!folder || o.param !== SUPPRESSED) return null;
    const members = folderMembers(ps, id);
    return { key, header: `${folder.name}.${SUPPRESSED}`, kind: "suppression", folder: id, param: o.param, type: "bool", base: String(members.length > 0 && members.every((m) => m.suppressed)) };
  }
  const f = ps.features[o.feature];
  if (!f) return null;
  if (o.param === SUPPRESSED) return { key, header: `${f.name}.${SUPPRESSED}`, kind: "suppression", feature: f.id, param: o.param, type: "bool", base: String(!!f.suppressed) };
  const spec = specOf(catalog, f, o.param);
  if (!spec || spec.kind.type === "refs" || spec.kind.type === "data") return null;
  const k = spec.kind;
  const type = k.type === "choice" ? "choice" : k.type === "bool" ? "bool" : k.type === "text" ? "text" : k.type === "angle" ? "angle" : k.type === "length" ? "length" : "scalar";
  return {
    key,
    header: `${f.name}.${o.param}`,
    kind: "parameter",
    feature: f.id,
    param: o.param,
    type,
    ...(k.type === "choice" ? { options: k.options.map(([id]) => id) } : {}),
    base: paramText(f.params[o.param] ?? spec.default),
  };
}

/** The table: variables, overridden or listed feature columns; Default then configurations. */
export function designTable(ps: PartStudio, catalog: readonly FeatureDef[], varDim?: (name: string) => Dimension | null): DesignTable {
  const keys: string[] = Object.keys(ps.variables);
  const extra = ((ps.collections?.[TABLE_COLLECTION]?.columns as { keys?: string[] } | undefined)?.keys ?? []).filter((k) => parseOverride(k));
  const used = Object.values(ps.configurations ?? {}).flatMap((c) => Object.keys(c).filter((k) => parseOverride(k)));
  // Feature columns in tree order, then by parameter.
  const order = new Map(orderedFeatures(ps).map((f, i) => [f.id, i]));
  // A folder's column sits with its first member.
  const of = folderOf(ps);
  for (const [fid, folder] of of) {
    const key = FOLDER_KEY_PREFIX + folder;
    order.set(key, Math.min(order.get(key) ?? 1e9, (order.get(fid) ?? 1e9) - 0.5));
  }
  const featureKeys = [...new Set([...extra, ...used])].sort((a, b) => {
    const x = parseOverride(a)!;
    const y = parseOverride(b)!;
    return (order.get(x.feature) ?? 1e9) - (order.get(y.feature) ?? 1e9) || x.param.localeCompare(y.param);
  });
  const columns = [...keys, ...featureKeys].map((k) => columnOf(ps, catalog, k, varDim)).filter((c): c is DTColumn => !!c);
  const rows: DTRow[] = [
    { name: DEFAULT_ROW, cells: Object.fromEntries(columns.map((c) => [c.key, c.base])) },
    ...Object.entries(ps.configurations ?? {}).map(([name, over]) => ({ name, cells: Object.fromEntries(columns.map((c) => [c.key, over[c.key] ?? ""])) })),
  ];
  return { columns, rows };
}

/** A column by header, key, `Feature.param` with the feature's id or name. */
export function findColumn(ps: PartStudio, catalog: readonly FeatureDef[], table: DesignTable, text: string, varDim?: (name: string) => Dimension | null): { column?: DTColumn; error?: string } {
  const t = text.trim();
  const hit = table.columns.find((c) => c.header === t || c.key === t) ?? table.columns.find((c) => c.header.toLowerCase() === t.toLowerCase());
  if (hit) return { column: hit };
  const dot = t.lastIndexOf(".");
  if (dot > 0 && !t.startsWith("@")) {
    const fname = t.slice(0, dot);
    const param = t.slice(dot + 1);
    const f = orderedFeatures(ps).find((x) => x.id === fname || x.name === fname) ?? orderedFeatures(ps).find((x) => x.name.toLowerCase() === fname.toLowerCase());
    if (!f) {
      const folders = Object.entries(featureFolders(ps));
      const folder = folders.find(([id, x]) => id === fname || x.name === fname) ?? folders.find(([, x]) => x.name.toLowerCase() === fname.toLowerCase());
      if (folder) {
        const col = columnOf(ps, catalog, overrideKey(FOLDER_KEY_PREFIX + folder[0], param), varDim);
        return col ? { column: col } : { error: `column ${show(t)}: a table can only switch folder ${folder[1].name} on and off (${folder[1].name}.${SUPPRESSED})` };
      }
      const hint = didYouMean(fname, orderedFeatures(ps).map((x) => x.name));
      return { error: `column ${show(t)}: no feature ${show(fname)}${hint ? `; did you mean ${show(hint)}?` : ""}` };
    }
    const col = columnOf(ps, catalog, overrideKey(f.id, param), varDim);
    if (col) return { column: col };
    const def = catalog.find((d) => d.kind === f.kind);
    const ok = (def?.params ?? []).filter((p) => p.kind.type !== "refs" && p.kind.type !== "data").map((p) => p.key);
    return { error: `column ${show(t)}: ${f.name} has no parameter a table can set called ${show(param)}; it has ${[...ok, SUPPRESSED].join(", ")}` };
  }
  if (t.startsWith("@")) {
    const col = columnOf(ps, catalog, t, varDim);
    if (col) return { column: col };
  }
  const hint = didYouMean(t, table.columns.map((c) => c.header));
  return { error: `column ${show(t)} is neither a variable nor Feature.parameter${hint ? `; did you mean ${show(hint)}?` : ""}` };
}

const BOOL_WORDS: Record<string, boolean> = { true: true, yes: true, "1": true, on: true, suppressed: true, false: false, no: false, "0": false, off: false, active: false, unsuppressed: false };

/**
 * A cell's stored text, or an error: expressions checked with the units of
 * the column (a bare number is in the document's length unit for lengths),
 * choices against their options, booleans as true/false or suppressed/active.
 */
export function cellValue(col: DTColumn, raw: unknown, unit: LengthUnit, variables: Record<string, string>, evaluate?: Evaluator): { value?: string; error?: string } {
  if (raw == null || raw === "") return { value: "" };
  if (col.type === "bool") {
    const b = typeof raw === "boolean" ? raw : BOOL_WORDS[String(raw).trim().toLowerCase()];
    if (b == null) return { error: `${show(raw)} is not ${col.kind === "suppression" ? "suppressed or active" : "true or false"}` };
    return { value: String(b) };
  }
  if (col.type === "choice") {
    const v = String(raw).trim();
    const hit = col.options?.find((o) => o === v || o.toLowerCase() === v.toLowerCase().replace(/[\s-]+/g, "_"));
    if (!hit) return { error: `${show(raw)} is not one of ${col.options?.join(", ")}` };
    return { value: hit };
  }
  if (col.type === "text") return { value: String(raw) };
  const dim: Dimension = col.type;
  const expr = exprText(raw as number | string, dim, unit);
  if (!evaluate) return { value: expr };
  const r = evaluate(expr, variables);
  if (r.error) return { error: `${show(raw)} does not evaluate: ${r.error}` };
  const got = r.dim === "angle" ? "angle" : r.dim === "length" ? "length" : "scalar";
  // A plain number is fine for a count or scalar; a length must be a length and an angle an angle.
  if (got !== dim && !(dim === "scalar" && got === "scalar")) {
    const word = (d: string) => (d === "length" ? "a length" : d === "angle" ? "an angle" : "a plain number");
    return { error: `unit mismatch: ${show(raw)} is ${word(got)}, but ${col.header} is ${word(dim)}` };
  }
  return { value: expr };
}

export interface TableEdit {
  /** Row name → column (header or key) → value; null or "" clears an override. */
  rows?: Record<string, Record<string, unknown>>;
  /** Configurations not named in `rows` are deleted (whole-table replace). */
  replace?: boolean;
  /** Columns to show even without overrides, and columns to drop (their overrides cleared). */
  add_columns?: string[];
  remove_columns?: string[];
}

export interface TablePlan {
  ops: Op[];
  errors: CellError[];
  /** Configurations whose rebuild the edit changes (and Default when it changes the model). */
  touched: string[];
  summary: string;
}

/** Turn an edit into ops, checking every cell; nothing is planned when a cell is wrong. */
export function planTable(ps: PartStudio, tab: string, catalog: readonly FeatureDef[], edit: TableEdit, ctx: { unit: LengthUnit; scope: Record<string, string>; evaluate?: Evaluator; varDim?: (name: string) => Dimension | null }): TablePlan {
  const table = designTable(ps, catalog, ctx.varDim);
  const errors: CellError[] = [];
  const ops: Op[] = [];
  const touched = new Set<string>();
  const cols = new Map<string, DTColumn>();
  const resolve = (text: string, row: string): DTColumn | null => {
    const cached = cols.get(text);
    if (cached) return cached;
    const r = findColumn(ps, catalog, table, text, ctx.varDim);
    if (!r.column) {
      errors.push({ configuration: row, column: text, message: r.error ?? "unknown column" });
      return null;
    }
    cols.set(text, r.column);
    return r.column;
  };
  // Columns to show.
  const extra = new Set(((ps.collections?.[TABLE_COLLECTION]?.columns as { keys?: string[] } | undefined)?.keys ?? []));
  const extraBefore = JSON.stringify([...extra].sort());
  for (const c of edit.add_columns ?? []) {
    const col = resolve(c, "(columns)");
    if (col && col.kind !== "variable") extra.add(col.key);
  }
  const dropped = new Set<string>();
  for (const c of edit.remove_columns ?? []) {
    const col = resolve(c, "(columns)");
    if (!col) continue;
    if (col.kind === "variable") {
      errors.push({ configuration: "(columns)", column: c, message: "a variable's column stays while the variable exists; delete_variable removes it" });
      continue;
    }
    extra.delete(col.key);
    dropped.add(col.key);
  }
  const configs = ps.configurations ?? {};
  for (const name of Object.keys(configs)) {
    for (const k of dropped) if (k in configs[name]) {
      ops.push({ op: "set_config_value", tab, configuration: name, name: k, expr: null });
      touched.add(name);
    }
  }
  const rows = edit.rows ?? {};
  for (const [row, values] of Object.entries(rows)) {
    const name = row.trim();
    if (!name) {
      errors.push({ configuration: row, column: "", message: "a configuration needs a name" });
      continue;
    }
    const isDefault = name === DEFAULT_ROW;
    const over = configs[name];
    if (!isDefault && !over) {
      // A new configuration: the marker keeps it while it overrides nothing.
      ops.push({ op: "set_config_value", tab, configuration: name, name: "", expr: "" });
      touched.add(name);
    }
    // Expressions see the configuration's own variable values.
    const scope = { ...ctx.scope };
    if (!isDefault) for (const [k, v] of Object.entries(over ?? {})) if (k && !k.startsWith("@")) scope[k] = v;
    for (const [header, raw] of Object.entries(values ?? {})) {
      const col = resolve(header, name);
      if (!col) continue;
      if (col.kind === "variable" && !isDefault && typeof raw !== "undefined" && raw !== null && raw !== "") scope[col.key] = String(raw);
      const { value, error } = cellValue(col, raw, ctx.unit, scope, ctx.evaluate);
      if (error) {
        errors.push({ configuration: name, column: col.header, message: error });
        continue;
      }
      if (isDefault) {
        if (value === "" ) {
          errors.push({ configuration: name, column: col.header, message: "the Default row can't be empty; it is the model's own value" });
          continue;
        }
        if (value === col.base) continue;
        touched.add(DEFAULT_ROW);
        if (col.kind === "variable") ops.push({ op: "set_variable", tab, name: col.key, expr: value! });
        else if (col.kind === "suppression" && col.folder) {
          for (const m of folderMembers(ps, col.folder)) if (!!m.suppressed !== (value === "true")) ops.push({ op: "set_suppressed", tab, feature: m.id, suppressed: value === "true" });
        } else if (col.kind === "suppression") ops.push({ op: "set_suppressed", tab, feature: col.feature!, suppressed: value === "true" });
        else {
          const v: ParamValue = col.type === "bool" ? { t: "bool", v: value === "true" } : col.type === "choice" ? { t: "choice", v: value! } : col.type === "text" ? { t: "text", v: value! } : { t: "expr", v: value! };
          ops.push({ op: "set_param", tab, feature: col.feature!, key: col.param!, value: v });
        }
        continue;
      }
      const now = over?.[col.key] ?? "";
      if (now === value) continue;
      ops.push({ op: "set_config_value", tab, configuration: name, name: col.key, expr: value === "" ? null : value! });
      touched.add(name);
      if (value !== "" && col.kind !== "variable") extra.add(col.key);
    }
  }
  if (edit.replace) {
    for (const [name, over] of Object.entries(configs)) {
      if (name in rows) continue;
      for (const k of Object.keys(over)) ops.push({ op: "set_config_value", tab, configuration: name, name: k, expr: null });
    }
  }
  const extraAfter = JSON.stringify([...extra].sort());
  if (extraAfter !== extraBefore) {
    ops.push({ op: "set_entry", tab, collection: TABLE_COLLECTION, id: "columns", value: extra.size ? { keys: [...extra].sort() } : null });
  }
  const n = ops.length;
  return { ops: errors.length ? [] : ops, errors, touched: [...touched], summary: `Design table: ${n} change${n === 1 ? "" : "s"}${touched.size ? ` (${[...touched].join(", ")})` : ""}` };
}

// ------------------------------------------------------------------ CSV / TSV

/** Rows of a CSV or TSV text (tab-separated when the first line has a tab: a spreadsheet paste). */
export function parseDelimited(text: string): string[][] {
  const t = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const first = t.split("\n", 1)[0];
  const sep = first.includes("\t") ? "\t" : first.includes(";") && !first.includes(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const q = (s: string) => (/[",\n\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The table as CSV: a Configuration column, then one per column header; empty = Default. */
export function tableCsv(table: DesignTable): string {
  const head = ["Configuration", ...table.columns.map((c) => c.header)];
  const cell = (c: DTColumn, v: string) => (c.kind === "suppression" && v !== "" ? (v === "true" ? "suppressed" : "active") : v);
  return [head, ...table.rows.map((r) => [r.name, ...table.columns.map((c) => cell(c, r.cells[c.key] ?? ""))])].map((r) => r.map(q).join(",")).join("\n");
}

/** An edit from CSV/TSV text (header row: Configuration, then columns). */
export function csvEdit(text: string): { edit?: TableEdit; error?: string } {
  const rows = parseDelimited(text);
  if (rows.length < 2) return { error: "the table needs a header row and at least one configuration row" };
  const [head, ...body] = rows;
  if (!/^(configuration|config|name)?$/i.test(head[0].trim())) return { error: `the first column is the configuration name; its header is ${show(head[0])}, expected "Configuration"` };
  const out: Record<string, Record<string, unknown>> = {};
  for (const r of body) {
    const name = (r[0] ?? "").trim();
    if (!name) continue;
    out[name] = Object.fromEntries(head.slice(1).map((h, i) => [h.trim(), (r[i + 1] ?? "").trim()]).filter(([h]) => h));
  }
  return { edit: { rows: out } };
}

// ------------------------------------------------------------------ tools

type Commit = (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>;

/** Optional host hooks for configurations (the app and the MCP server provide them). */
export interface ConfigHost {
  /** Rebuild in a configuration, with `pending` applied first (not saved). */
  regenConfig?(configuration: string | null, pending?: Op | null): Promise<RegenView | null>;
  /** Show this configuration (null = Default) from now on. */
  setConfiguration?(configuration: string | null): Promise<void> | void;
  configuration?(): string | null;
}

const o = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const s = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });

export interface TableToolDeps {
  unit(): LengthUnit;
  scope(): Record<string, string>;
  varDim(name: string): Dimension | null;
}

function studio(host: EngineHost): PartStudio {
  const t = host.doc().tabs[host.tabId()];
  if (!t || t.kind.type !== "part_studio") throw new Error("not a Component");
  return t.kind;
}

/** Volume and status of a rebuild, per configuration, for results agents check. */
function rowResult(view: RegenView | null): Record<string, unknown> {
  if (!view) return { rebuilt: false };
  const failed = Object.entries(view.features).filter(([, st]) => st.status === "error");
  const volume = view.bodies.reduce((n, b) => n + (b.volume ?? 0), 0);
  return { parts: view.bodies.length, volume_mm3: Math.round(volume * 1000) / 1000, ...(failed.length ? { errors: failed.map(([id, st]) => ({ feature: id, message: st.message })) } : {}) };
}

export function designTableTools(host: EngineHost & ConfigHost, commit: Commit, deps: TableToolDeps): ToolDef[] {
  const table = () => designTable(studio(host), host.catalog(), (n) => deps.varDim(n));
  const view = (t: DesignTable) => ({
    columns: t.columns.map((c) => ({ header: c.header, kind: c.kind, type: c.type, ...(c.options ? { options: c.options } : {}) })),
    rows: t.rows.map((r) => ({ configuration: r.name, values: Object.fromEntries(t.columns.map((c) => [c.header, r.cells[c.key] ?? ""])) })),
    csv: tableCsv(t),
  });
  /** Plan, check every touched configuration rebuilds, then save as one change. */
  async function apply(edit: TableEdit, label: string): Promise<ToolResult> {
    const ps = studio(host);
    const plan = planTable(ps, host.tabId(), host.catalog(), edit, { unit: deps.unit(), scope: deps.scope(), evaluate: host.evaluate, varDim: (n) => deps.varDim(n) });
    if (plan.errors.length) {
      return { ok: false, error: `${plan.errors.length} cell${plan.errors.length === 1 ? " is" : "s are"} wrong, so nothing was changed: ${plan.errors.slice(0, 8).map((e) => `${e.configuration} / ${e.column}: ${e.message}`).join("; ")}`, cell_errors: plan.errors };
    }
    if (!plan.ops.length) return { ok: true, unchanged: true, table: view(table()) };
    const op: Op = plan.ops.length === 1 ? plan.ops[0] : { op: "batch", ops: plan.ops };
    // Each configuration the edit touches must still rebuild (Default is checked by the save itself).
    const rows: Record<string, unknown> = {};
    if (host.regenConfig) {
      for (const c of plan.touched.filter((t) => t !== DEFAULT_ROW)) {
        const deleted = edit.replace && !(c in (edit.rows ?? {}));
        if (deleted) continue;
        const v = await host.regenConfig(c, op);
        const r = rowResult(v);
        if (Array.isArray(r.errors) && r.errors.length) {
          const ps2 = studio(host);
          const what = (r.errors as { feature: string; message?: string }[]).map((e) => `${ps2.features[e.feature]?.name ?? e.feature}: ${e.message ?? "failed"}`).join("; ");
          return { ok: false, error: `Configuration ${c} would not rebuild (${what}); nothing was changed. Fix that row's values.`, configuration: c };
        }
        rows[c] = r;
      }
    }
    const out = await commit(op, { kind: "configuration", label });
    if (!out.ok) return out;
    return { ...out, table: view(table()), ...(Object.keys(rows).length ? { rebuilt: rows } : {}) };
  }
  return [
    {
      name: "get_design_table",
      description:
        "The configuration design table of this Component: rows are Default and each configuration; columns are variables, feature parameters (\"Feature name.param\") and suppression (\"Feature name.suppressed\"). An empty cell in a configuration keeps the Default value. Also as CSV.",
      parameters: o({}),
      async run() {
        return { ok: true, ...view(table()), ...(host.configuration ? { active: host.configuration() ?? DEFAULT_ROW } : {}) };
      },
    },
    {
      name: "set_design_table",
      description:
        "Edit the design table in one change: rows maps a configuration name (or Default, which edits the model itself) to {column: value}; a new name adds that configuration. Columns are variable names, \"Feature name.param\" (any expression, choice or on/off parameter of a feature) or \"Feature name.suppressed\" (suppressed / active). null or \"\" clears an override. Bare numbers are in the document's length unit for lengths. Every cell is checked (expression, unit, allowed value) and every changed configuration is rebuilt before anything is saved; errors come back per cell. replace: true deletes configurations not listed. add_columns / remove_columns show or drop feature columns.",
      parameters: o({
        rows: { type: "object", description: "{\"Large\": {\"width\": 80, \"Pocket.depth\": \"3 mm\", \"Pocket.suppressed\": \"suppressed\"}}", additionalProperties: { type: "object" } },
        replace: { type: "boolean", description: "Delete configurations not named in rows" },
        add_columns: { type: "array", items: { type: "string" }, description: "Feature columns to show, e.g. \"Fillet 1.radius\"" },
        remove_columns: { type: "array", items: { type: "string" }, description: "Feature columns to drop (their overrides are cleared)" },
      }),
      mutates: true,
      destructive: false,
      async run(args) {
        return apply({ rows: args.rows as TableEdit["rows"], replace: !!args.replace, add_columns: args.add_columns as string[] | undefined, remove_columns: args.remove_columns as string[] | undefined }, "Edited the design table");
      },
    },
    {
      name: "add_configuration",
      description: "Add a configuration (a row of the design table), optionally copying another configuration's overrides and setting values ({column: value}, as in set_design_table).",
      parameters: o({ name: s("New configuration name"), copy_from: s("Configuration to copy"), values: { type: "object", description: "{column: value}" } }, ["name"]),
      mutates: true,
      async run(args) {
        const ps = studio(host);
        const name = String(args.name).trim();
        if (name === DEFAULT_ROW || name in (ps.configurations ?? {})) return { ok: false, error: `${show(name)} already exists` };
        let values: Record<string, unknown> = {};
        if (typeof args.copy_from === "string") {
          const src = ps.configurations?.[args.copy_from];
          if (!src) return { ok: false, error: `No configuration ${show(args.copy_from)}; configurations: ${Object.keys(ps.configurations ?? {}).join(", ") || "none"}` };
          const t = table();
          values = Object.fromEntries(Object.entries(src).filter(([k]) => k).map(([k, v]) => [t.columns.find((c) => c.key === k)?.header ?? k, v]));
        }
        values = { ...values, ...((args.values as Record<string, unknown>) ?? {}) };
        return apply({ rows: { [name]: values } }, `Added configuration ${name}`);
      },
    },
    {
      name: "delete_configuration",
      description: "Delete a configuration and its overrides. Assemblies and derived parts that use it fall back to Default.",
      parameters: o({ name: s("Configuration name"), confirmed: { type: "boolean", description: "true: the user agreed to delete it" } }, ["name"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const ps = studio(host);
        const name = String(args.name);
        const over = ps.configurations?.[name];
        if (!over) return { ok: false, error: `No configuration ${show(name)}; configurations: ${Object.keys(ps.configurations ?? {}).join(", ") || "none"}` };
        const ops: Op[] = Object.keys(over).map((k) => ({ op: "set_config_value", tab: host.tabId(), configuration: name, name: k, expr: null }));
        const res = await commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "configuration", label: `Deleted configuration ${name}` });
        if (res.ok && host.configuration?.() === name) await host.setConfiguration?.(null);
        return res;
      },
    },
    {
      name: "rename_configuration",
      description: "Rename a configuration, keeping its overrides.",
      parameters: o({ name: s("Configuration name"), to: s("New name") }, ["name", "to"]),
      mutates: true,
      async run(args) {
        const ps = studio(host);
        const name = String(args.name);
        const to = String(args.to).trim();
        const over = ps.configurations?.[name];
        if (!over) return { ok: false, error: `No configuration ${show(name)}` };
        if (!to || to === DEFAULT_ROW || to in (ps.configurations ?? {})) return { ok: false, error: `${show(to)} is taken or empty` };
        const ops: Op[] = [
          ...Object.entries(over).map(([k, v]): Op => ({ op: "set_config_value", tab: host.tabId(), configuration: to, name: k, expr: v })),
          ...Object.keys(over).map((k): Op => ({ op: "set_config_value", tab: host.tabId(), configuration: name, name: k, expr: null })),
        ];
        const res = await commit({ op: "batch", ops }, { kind: "configuration", label: `Renamed configuration ${name} to ${to}` });
        if (res.ok && host.configuration?.() === name) await host.setConfiguration?.(to);
        return res;
      },
    },
    {
      name: "set_active_configuration",
      description: "Show a configuration (null or \"Default\" for the Default): the app's model, and what list_bodies, measure, find_faces and cut_list report, follow it. Returns its parts and volume.",
      parameters: o({ name: { type: ["string", "null"], description: "Configuration name, or null / \"Default\"" } }, ["name"]),
      async run(args) {
        const ps = studio(host);
        const name = args.name == null || args.name === DEFAULT_ROW ? null : String(args.name);
        if (name && !(name in (ps.configurations ?? {}))) {
          const hint = didYouMean(name, Object.keys(ps.configurations ?? {}));
          return { ok: false, error: `No configuration ${show(name)}${hint ? `; did you mean ${show(hint)}?` : ""}` };
        }
        if (!host.setConfiguration) return { ok: false, error: "This assistant can't switch configurations here." };
        await host.setConfiguration(name);
        const v = host.regenConfig ? await host.regenConfig(name, null) : host.regen();
        return { ok: true, active: name ?? DEFAULT_ROW, ...rowResult(v) };
      },
    },
    {
      name: "import_design_table",
      description:
        "Replace or merge the design table from CSV or TSV text (a spreadsheet paste): a header row \"Configuration, column, column…\" (columns as in get_design_table), then one row per configuration (a Default row edits the model). Empty cells keep the Default value. Checked per cell and per configuration before anything is saved. replace: true also deletes configurations not in the text.",
      parameters: o({ csv: s("The CSV or TSV text"), replace: { type: "boolean", description: "Delete configurations the text does not list" } }, ["csv"]),
      mutates: true,
      async run(args) {
        const { edit, error } = csvEdit(String(args.csv));
        if (!edit) return { ok: false, error: error! };
        return apply({ ...edit, replace: !!args.replace }, "Imported the design table");
      },
    },
    {
      name: "export_design_table",
      description: "The design table as CSV (the import format). path writes it to a file on this machine.",
      parameters: o({ path: s("Write the CSV here") }),
      async run(args) {
        const csv = tableCsv(table());
        const write = (host as { writeFile?: (p: string, b: Uint8Array) => string }).writeFile;
        if (typeof args.path === "string") {
          if (!write) return { ok: false, error: "This assistant can't write files; use the csv text." };
          return { ok: true, csv, written: write(args.path, new TextEncoder().encode(csv)) };
        }
        return { ok: true, csv };
      },
    },
  ];
}
