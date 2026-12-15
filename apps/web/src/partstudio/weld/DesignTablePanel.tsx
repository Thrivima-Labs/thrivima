/**
 * The design table (R7-C), the body of the Configurations dock panel, loaded
 * when first shown: rows are Default and each configuration, columns are
 * variables, feature parameters and feature suppression. Type in a cell,
 * paste a block from a spreadsheet, or import a CSV; every change is one
 * batch op (one undo step), planned and checked per cell by ai-core's
 * planTable, the function the agents' set_design_table runs. Adding,
 * copying, renaming and deleting a configuration and importing a CSV run the
 * agents' tools themselves, so the rules are one code path.
 *
 * Rows are configurations, an empty cell keeps the default, and the shown
 * configuration is picked above the table. The columns follow SolidWorks'
 * design table (feature parameters and $STATE suppression columns, round
 * trip through a spreadsheet).
 */
import { phrase } from "../../i18n";
import { DEFAULT_ROW, designTable, designTableTools, tableCsv, type DesignTable, type DTColumn } from "@graphicad/ai-core/src/designTable";
import type { EngineHost, RegenView, ToolResult } from "@graphicad/ai-core";
import { Columns3, Copy, Download, Eye, Hash, MoreHorizontal, PencilLine, Plus, Ruler, Trash2, Upload, Variable as VariableIcon, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import type { Document, Op, PartStudio } from "../../doc/types";
import { local } from "../../kernel/local";
import { download, MIME, safeFileName } from "../../tabs/exports";
import { Button, ContextMenu, Field, IconButton, Input, Menu, Popover, Select, Table, toast, type MenuItem } from "../../ui";
import { Suppress } from "../icons";
import { catalog } from "../catalog";
import { VIEW_ONLY, why } from "../disabled";
import type { RegenResult } from "../regen";
import { cellEdit, cellKey, cellText, columnChoices, moveCell, pasteEdit, placeErrors, plan, tableContext, toggled, type GridMove, type GridPos } from "./designGrid";
import "./weld.css";

export interface DesignTablePanelProps {
  ps: PartStudio;
  doc: Document;
  tabId: string;
  studioName: string;
  readOnly: boolean;
  active: string | null;
  onActivate(configuration: string | null): void;
  apply(op: Op, label?: string): boolean;
  undo(): void;
  /** A rebuild in a configuration with `ops` on top, never saved (null: no kernel here). */
  regenConfig?(configuration: string | null, ops: Op[]): Promise<RegenResult | null>;
}

const evaluate = (expr: string, vars: Record<string, string>) => local.expr(expr, vars);
const batch = (ops: Op[]): Op => (ops.length === 1 ? ops[0] : { op: "batch", ops });
const kindIcon = (c: DTColumn) => (c.kind === "variable" ? VariableIcon : c.kind === "suppression" ? Suppress : c.type === "length" ? Ruler : Hash);
const kindWord = (c: DTColumn) => (c.kind === "variable" ? "Variable" : c.kind === "suppression" ? "Suppression" : "Feature parameter");

/** The agents' design-table tools, run on the Component as it is now. */
function tableTools(p: DesignTablePanelProps) {
  const ctx = tableContext(p.doc, p.ps, evaluate);
  const view = (r: RegenResult | null): RegenView | null =>
    !r || r.offline ? null : ({ bodies: r.bodies.map((b) => ({ id: b.id, name: b.name, volume: b.mass?.volume })), features: r.features } as unknown as RegenView);
  const host = {
    doc: () => p.doc,
    tabId: () => p.tabId,
    catalog: () => catalog(),
    regen: () => null,
    evaluate,
    configuration: () => p.active,
    setConfiguration: (c: string | null) => p.onActivate(c),
    ...(p.regenConfig ? { regenConfig: async (c: string | null, pending?: Op | null) => view(await p.regenConfig!(c, pending ? [pending] : [])) } : {}),
  } as unknown as EngineHost;
  const commit = async (op: Op, change: { label: string }): Promise<ToolResult> => (p.apply(op, change.label) ? { ok: true } : { ok: false, error: "The change was refused; try again." });
  const tools = designTableTools(host, commit as never, { unit: () => ctx.unit, scope: () => ctx.scope, varDim: ctx.varDim });
  return (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.run(args);
}

export default function DesignTablePanel(p: DesignTablePanelProps) {
  const cat = catalog();
  const table: DesignTable = useMemo(() => designTable(p.ps as never, cat as never, tableContext(p.doc, p.ps, evaluate).varDim), [p.ps, p.doc, cat]);
  const rows = table.rows.length;
  const cols = table.columns.length;
  const [at, setAt] = useState<GridPos>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<{ pos: GridPos; text: string } | null>(null);
  const [errors, setErrors] = useState<Map<string, { raw: string; message: string }>>(new Map());
  const [notes, setNotes] = useState<string[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ name: string; text: string } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const focusNext = useRef(false);
  const pos = { row: Math.min(at.row, rows - 1), col: Math.min(at.col, Math.max(0, cols - 1)) };
  const editReason = p.readOnly ? VIEW_ONLY : null;

  // Focus follows the active cell after a move (roving tabindex, as a spreadsheet grid).
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    grid.current?.querySelector<HTMLElement>(editing ? "input.ps-dt-edit" : `[data-cell="${pos.row}:${pos.col}"]`)?.focus();
  });
  const go = (next: GridPos | null) => {
    if (!next) return false;
    setAt(next);
    focusNext.current = true;
    return true;
  };

  /** Plan one edit, show its cell errors, else apply it as one change. */
  const run = (edit: Parameters<typeof plan>[3], label: string, raws?: Map<string, string>): boolean => {
    const planned = plan(p.ps, p.tabId, cat, edit, tableContext(p.doc, p.ps, evaluate));
    const placed = placeErrors(table, planned.errors);
    const touched = new Set(Object.entries(edit.rows ?? {}).flatMap(([r, v]) => Object.keys(v).map((k) => cellKey(r, k))));
    setErrors((prev) => {
      const next = new Map([...prev].filter(([k]) => !touched.has(k)));
      for (const [k, message] of placed.cells) next.set(k, { raw: raws?.get(k) ?? "", message });
      return next;
    });
    setNotes(placed.other.map((e) => `${e.configuration === "(columns)" ? "" : `${e.configuration}: `}${e.message}`));
    if (planned.errors.length) return false;
    if (planned.ops.length && !p.apply(batch(planned.ops), label)) return false;
    return true;
  };

  const commitCell = (cell: GridPos, raw: string): boolean => {
    const row = table.rows[cell.row];
    const col = table.columns[cell.col];
    if (!row || !col) return true;
    const k = cellKey(row.name, col.key);
    return run(cellEdit(table, cell, raw), `${col.header} in ${row.name}`, new Map([[k, raw]]));
  };

  const startEdit = (cell: GridPos, text?: string) => {
    if (editReason) return;
    const row = table.rows[cell.row];
    const col = table.columns[cell.col];
    const err = errors.get(cellKey(row.name, col.key));
    setAt(cell);
    setEditing({ pos: cell, text: text ?? err?.raw ?? cellText(col, row.cells[col.key] ?? "") });
    focusNext.current = true;
  };

  const onCellKey = (e: KeyboardEvent<HTMLElement>, cell: GridPos) => {
    const moves: Record<string, GridMove> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Home: "home", End: "end" };
    const col = table.columns[cell.col];
    const row = table.rows[cell.row];
    if (moves[e.key]) {
      e.preventDefault();
      go(moveCell(cell, moves[e.key], rows, cols));
    } else if (e.key === "Tab") {
      if (go(moveCell(cell, e.shiftKey ? "prev" : "next", rows, cols))) e.preventDefault();
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit(cell);
    } else if ((e.key === "Delete" || e.key === "Backspace") && !editReason) {
      e.preventDefault();
      if (cell.row > 0) commitCell(cell, "");
    } else if (e.key === " " && col.type === "bool" && !editReason) {
      e.preventDefault();
      commitCell(cell, toggled(col, cell.row === 0, row.cells[col.key] ?? ""));
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !editReason) {
      e.preventDefault();
      startEdit(cell, e.key);
    }
  };

  const onEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!editing) return;
    const cell = editing.pos;
    if (e.key === "Escape") {
      // Esc backs out of the edit only; the dock stays open (plan 2.6).
      e.preventDefault();
      e.stopPropagation();
      setEditing(null);
      const row = table.rows[cell.row];
      const col = table.columns[cell.col];
      setErrors((prev) => {
        const next = new Map(prev);
        next.delete(cellKey(row.name, col.key));
        return next;
      });
      go(cell);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      if (!commitCell(cell, editing.text)) return;
      setEditing(null);
      const next = e.key === "Enter" ? moveCell(cell, e.shiftKey ? "up" : "down", rows, cols) : moveCell(cell, e.shiftKey ? "prev" : "next", rows, cols);
      go(next ?? cell);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (editing || editReason) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    const r = pasteEdit(table, pos, text);
    if (!r.edit) return void toast({ tone: "warning", title: "Nothing pasted", description: r.error });
    const raws = new Map(Object.entries(r.edit.rows ?? {}).flatMap(([row, v]) => Object.entries(v).map(([k, raw]) => [cellKey(row, k), String(raw)] as const)));
    if (run(r.edit, r.whole ? "Pasted the design table" : `Pasted ${r.cells} cell${r.cells === 1 ? "" : "s"}`, raws)) {
      toast({ title: `Pasted ${r.cells} cell${r.cells === 1 ? "" : "s"}`, description: r.dropped ? `${r.dropped} past the table's edge were left out: add configurations or columns first.` : undefined });
    }
  };

  // ------------------------------------------------------------- rows: add, copy, rename, delete (the agents' tools)
  const tool = tableTools(p);
  const toolRun = async (name: string, args: Record<string, unknown>, done?: string) => {
    const res = await tool(name, args);
    if (!res.ok) {
      toast({ tone: "warning", title: "The design table didn't change", description: String(res.error ?? "") });
      const cellErrors = (res as { cell_errors?: { configuration: string; column: string; message: string }[] }).cell_errors;
      if (cellErrors?.length) setNotes(cellErrors.map((c) => `${c.configuration} / ${c.column}: ${c.message}`));
      return false;
    }
    setNotes([]);
    if (done) toast({ title: done, action: { label: "Undo", run: p.undo } });
    return true;
  };
  const names = new Set([DEFAULT_ROW, ...Object.keys(p.ps.configurations ?? {})]);
  const nameTaken = (n: string) => names.has(n.trim());
  const copyName = (n: string) => {
    let i = 1;
    let out = `${n} copy`;
    while (names.has(out)) out = `${n} copy ${++i}`;
    return out;
  };
  const rowMenu = (name: string): MenuItem[] => {
    const isDefault = name === DEFAULT_ROW;
    const fixed = isDefault ? "Default is the model itself: it can't be renamed or deleted." : null;
    return [
      { id: "show", label: (isDefault ? p.active == null : p.active === name) ? "Shown" : "Show this configuration", icon: Eye, ...why((isDefault ? p.active == null : p.active === name) && "The model shows it now."), onSelect: () => p.onActivate(isDefault ? null : name) },
      { kind: "separator" },
      { id: "copy", label: "Duplicate", icon: Copy, ...why(editReason), onSelect: () => void toolRun("add_configuration", isDefault ? { name: copyName("Configuration") } : { name: copyName(name), copy_from: name }, `Added ${copyName(isDefault ? "Configuration" : name)}`) },
      { id: "rename", label: "Rename", icon: PencilLine, shortcut: "F2", ...why(editReason ?? fixed), onSelect: () => setRenaming({ name, text: name }) },
      { kind: "separator" },
      { id: "delete", label: `Delete ${name}`, icon: Trash2, danger: true, ...why(editReason ?? fixed), onSelect: () => void toolRun("delete_configuration", { name, confirmed: true }, `Deleted configuration ${name}`) },
    ];
  };

  // ------------------------------------------------------------- columns
  const [picking, setPicking] = useState(false);
  const choices = columnChoices(p.ps, cat, table);
  const [pickFeature, setPickFeature] = useState<string>("");
  const [pickParam, setPickParam] = useState<string>("");
  const feature = choices.find((c) => c.feature === pickFeature) ?? choices[0];
  const param = feature?.params.find((x) => x.key === pickParam) ?? feature?.params[0];
  const addColumn = () => {
    if (!feature || !param) return;
    if (run({ add_columns: [`@${feature.feature}.${param.key}`] }, `Added column ${feature.name}.${param.key}`)) {
      setPicking(false);
      setPickParam("");
      go({ row: pos.row, col: cols });
    }
  };
  const removeColumn = (c: DTColumn) => {
    if (run({ remove_columns: [c.key] }, `Removed column ${c.header}`)) toast({ title: `Removed column ${c.header}`, description: "Its overrides were cleared.", action: { label: "Undo", run: p.undo } });
  };

  const importCsv = async (f: File) => {
    const text = await f.text();
    await toolRun("import_design_table", { csv: text }, `Imported ${f.name}`);
  };

  const colHead = (c: DTColumn): ReactNode => {
    const Icon = kindIcon(c);
    const removeWhy = editReason ?? (c.kind === "variable" ? "A variable's column stays while the variable exists; delete it in Variables." : null);
    return (
      <th key={c.key} scope="col" title={`${kindWord(c)}: ${c.header}`}>
        <span className="ps-dt-colhead">
          <Icon size={14} aria-hidden="true" />
          <span className="ps-dt-colname">{c.header}</span>
          <IconButton size={24} icon={X} label={`Remove column ${c.header}`} tabIndex={-1} {...why(removeWhy)} onClick={() => removeColumn(c)} />
        </span>
      </th>
    );
  };

  const rowHead = (name: string, i: number) => {
    const shown = name === DEFAULT_ROW ? p.active == null : p.active === name;
    if (renaming?.name === name) {
      const taken = renaming.text.trim() !== name && nameTaken(renaming.text);
      return (
        <th scope="row" className="ps-config-var">
          <form
            className="ps-dt-rowhead"
            onSubmit={(e) => {
              e.preventDefault();
              const to = renaming.text.trim();
              if (!to || taken) return;
              setRenaming(null);
              if (to !== name) void toolRun("rename_configuration", { name, to }, `Renamed ${name} to ${to}`);
            }}
          >
            <Input size={24} autoFocus aria-label={`New name for ${name}`} value={renaming.text} invalid={taken} onChange={(e) => setRenaming({ name, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setRenaming(null);
                }
              }}
              onBlur={() => setRenaming(null)} />
          </form>
        </th>
      );
    }
    return (
      <ContextMenu items={() => rowMenu(name)}>
        <th scope="row" className="ps-config-var" aria-current={shown ? "true" : undefined}>
          <span className="ps-dt-rowhead">
            <span className="ps-dt-rowname" title={shown ? `${name} (shown)` : name}>{name}</span>
            {shown && <Eye size={14} aria-label={phrase("Shown")} role="img" />}
            <Menu align="start" label={`${name} actions`} items={() => rowMenu(name)} trigger={<IconButton size={24} tabIndex={-1} icon={MoreHorizontal} label={`Actions for ${name}`} data-row={i} />} />
          </span>
        </th>
      </ContextMenu>
    );
  };

  const otherErrors = notes.length > 0 && (
    <p className="ps-dt-errors" role="alert">
      <b>{phrase("Not changed.")}</b> {notes.join(" · ")}
    </p>
  );

  return (
    <div className="ps-dt">
      <div className="ps-dt-bar">
        {adding == null ? (
          <Button size="sm" variant="secondary" icon={Plus} {...why(editReason)} onClick={() => setAdding("")}>{phrase("Add configuration")}</Button>
        ) : (
          // Inline, not a native prompt (PS-21): Enter adds, Esc gives up.
          <form
            className="ps-dt-add ps-config-add"
            onSubmit={(e) => {
              e.preventDefault();
              const name = adding.trim();
              if (!name || nameTaken(name)) return;
              setAdding(null);
              void toolRun("add_configuration", { name }).then((ok) => ok && go({ row: rows, col: 0 }));
            }}
          >
            <Input size={24} autoFocus aria-label={phrase("Configuration name")} placeholder="Name, e.g. M5 or Long" value={adding} invalid={nameTaken(adding)} onChange={(e) => setAdding(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setAdding(null);
                }
              }} />
            <Button type="submit" size="sm" variant="ghost" {...why(!adding.trim() ? "Type a name first." : nameTaken(adding) ? "A configuration has this name." : null)}>{phrase("Add")}</Button>
          </form>
        )}
        <Popover
          open={picking}
          onOpenChange={setPicking}
          label="Add a column"
          trigger={<Button size="sm" variant="ghost" icon={Columns3} {...why(editReason ?? (choices.length ? null : "Add a feature first: its parameters become columns."))}>{phrase("Add column")}</Button>}
        >
          <div className="ps-dt-pick">
            <Field label="Feature" htmlFor="ps-dt-feature">
              <Select id="ps-dt-feature" size={28} value={feature?.feature ?? ""} options={choices.map((c) => ({ value: c.feature, label: c.name }))} onValueChange={(v) => { setPickFeature(v); setPickParam(""); }} />
            </Field>
            <Field label="Parameter" htmlFor="ps-dt-param">
              <Select id="ps-dt-param" size={28} value={param?.key ?? ""} options={(feature?.params ?? []).map((x) => ({ value: x.key, label: x.label }))} onValueChange={setPickParam} />
            </Field>
            <p className="ps-dt-hint">{phrase("Variables get their columns from the Variables panel.")}</p>
            <Button size="sm" variant="primary" icon={Plus} {...why(!feature || !param ? "Pick a feature and a parameter." : null)} onClick={addColumn}>{phrase("Add column")}</Button>
          </div>
        </Popover>
        <span className="ps-dt-spacer" />
        <input ref={file} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void importCsv(f);
        }} />
        <IconButton size={28} icon={Upload} label="Import CSV" {...why(editReason)} onClick={() => file.current?.click()} />
        <IconButton size={28} icon={Download} label="Export CSV" onClick={() => download(new Blob([tableCsv(table)], { type: MIME.csv }), `${safeFileName(p.studioName, "design table")} design table.csv`)} />
      </div>
      {otherErrors}
      {cols === 0 ? (
        <p className="ps-configs-note">{phrase("Add variables in the Variables panel, or a feature column here: each configuration then overrides their values, for a small and a large version of one part.")}</p>
      ) : (
        <div ref={grid} onPaste={onPaste}>
          <Table flush cards={false} wrapClassName="ps-dt-wrap" className="ps-configs-table ps-dt-grid" role="grid" aria-label={phrase("Design table")} aria-rowcount={rows + 1} aria-colcount={cols + 1}>
            <thead>
              <tr>
                <th scope="col">{phrase("Configuration")}</th>
                {table.columns.map(colHead)}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={r.name} className={["ps-dt-row", (r.name === DEFAULT_ROW ? p.active == null : p.active === r.name) && "is-shown"].filter(Boolean).join(" ")}>
                  {rowHead(r.name, i)}
                  {table.columns.map((c, j) => {
                    const cell = { row: i, col: j };
                    const k = cellKey(r.name, c.key);
                    const err = errors.get(k);
                    const v = r.cells[c.key] ?? "";
                    const inherited = i > 0 && v === "";
                    const isActive = pos.row === i && pos.col === j;
                    const isEditing = editing && editing.pos.row === i && editing.pos.col === j;
                    const errId = err ? `ps-dt-err-${i}-${j}` : undefined;
                    const label = `${c.header} in ${r.name}`;
                    return (
                      <td key={c.key} role="gridcell" className={["ps-dt-cell", isActive && "is-active", err && "is-invalid"].filter(Boolean).join(" ")} aria-invalid={err ? true : undefined}>
                        {isEditing ? (
                          <input
                            className="ps-dt-edit"
                            aria-label={label}
                            aria-invalid={err ? true : undefined}
                            aria-describedby={errId}
                            value={editing.text}
                            placeholder={inherited ? cellText(c, c.base) : undefined}
                            list={c.options ? `ps-dt-opts-${j}` : undefined}
                            onChange={(e) => setEditing({ pos: cell, text: e.target.value })}
                            onKeyDown={onEditKey}
                            onBlur={() => {
                              if (!editing) return;
                              commitCell(cell, editing.text);
                              setEditing(null);
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className={["ps-dt-val", inherited && !err && "is-inherited"].filter(Boolean).join(" ")}
                            data-cell={`${i}:${j}`}
                            tabIndex={isActive ? 0 : -1}
                            aria-label={`${label}: ${err ? err.raw : inherited ? `Default (${cellText(c, c.base)})` : cellText(c, v)}`}
                            aria-invalid={err ? true : undefined}
                            aria-describedby={errId}
                            aria-readonly={p.readOnly || undefined}
                            onFocus={() => setAt(cell)}
                            onClick={() => setAt(cell)}
                            onDoubleClick={() => startEdit(cell)}
                            onKeyDown={(e) => onCellKey(e, cell)}
                          >
                            {err ? err.raw || "(empty)" : inherited ? cellText(c, c.base) : cellText(c, v)}
                          </button>
                        )}
                        {c.options && isEditing && (
                          <datalist id={`ps-dt-opts-${j}`}>
                            {c.options.map((o) => <option key={o} value={o} />)}
                          </datalist>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </Table>
          {/* Cell errors under the grid, each tied to its cell (aria-describedby): the row keeps its height. */}
          {errors.size > 0 && (
            <ul className="ps-dt-celerrs" aria-live="polite">
              {table.rows.flatMap((r, i) =>
                table.columns.map((c, j) => {
                  const e = errors.get(cellKey(r.name, c.key));
                  return e ? (
                    <li key={`${i}:${j}`} className="ps-dt-err" id={`ps-dt-err-${i}-${j}`}>
                      <b>{r.name} · {c.header}:</b> {e.message}
                    </li>
                  ) : null;
                }),
              )}
            </ul>
          )}
        </div>
      )}
      <p className="ps-dt-hint">Empty cells keep the Default value. Type to edit, Enter or Tab to commit, Esc to cancel; paste cells from a spreadsheet.</p>
    </div>
  );
}
