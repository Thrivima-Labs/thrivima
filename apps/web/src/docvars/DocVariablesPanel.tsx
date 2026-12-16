/**
 * Document variables (F18): the dock panel that edits the variables every
 * Component in the document reads, in one table. One row per variable: its name (click or F2 to
 * rename), its expression (Enter applies, Esc puts it back), the value and
 * unit, and where it is used. Delete says which features used it, with Undo.
 * A rename is a delete and an add in one batch, so it is one undo step. When
 * something reads the variable, the rename offers to update those
 * expressions too, in the same batch, so a rename never leaves an
 * expression reading a name that is gone.
 */
import { phrase } from "../i18n";
import { CircleAlert, Copy, FileSliders, Pencil, Replace, Trash2 } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import type { Document, Op } from "../doc/types";
import { local } from "../kernel/local";
import { Button, ContextMenu, EmptyState, IconButton, InlineEdit, Input, Popover, Table, Tooltip, toast, type MenuItem } from "../ui";
import { why } from "../partstudio/disabled";
import { ExprInput } from "../partstudio/ExprInput";
import { nameProblem, normalizeVariableExpr, valueParts } from "../partstudio/variables";
import { renameDocVariable } from "./renameRefs";
import { docVariables, docVariableUsers, shadowingStudios, type DocVarUse } from "./scope";
import "../partstudio/variablesPanel.css";
import "./docVariables.css";

interface Props {
  doc: Document;
  /** Why it cannot be edited (view-only access), or null. */
  readOnlyReason: string | null;
  apply: (op: Op) => boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function DocVariablesPanel({ doc, readOnlyReason, apply }: Props) {
  const vars = docVariables(doc);
  const names = Object.keys(vars).sort((a, b) => a.localeCompare(b));
  const vals = useMemo(() => local.expr("0", vars).variables ?? {}, [vars]);
  const readOnly = !!readOnlyReason;
  const set = (name: string, expr: string | null) => apply({ op: "set_doc_variable", name, expr });

  const remove = (name: string) => {
    const expr = vars[name];
    const users = docVariableUsers(doc, name);
    if (!set(name, null)) return;
    toast({
      title: `Deleted ${name}`,
      description: users.length ? `${users.map((u) => u.label).join(", ")} used it and won't rebuild until it's back.` : undefined,
      tone: users.length ? "warning" : "neutral",
      action: { label: "Undo", run: () => void set(name, expr) },
    });
  };

  // A rename whose variable is read somewhere waits for the choice: update the readers, or not.
  const [pending, setPending] = useState<{ from: string; to: string; users: DocVarUse[] } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const rename = (from: string, to: string) => {
    if (to === from) return;
    const users = docVariableUsers(doc, from);
    if (users.length) setPending({ from, to, users });
    else apply(renameDocVariable(doc, from, to, false).op);
  };

  const finishRename = (rewrite: boolean) => {
    if (!pending) return;
    const { from, to, users } = pending;
    setPending(null);
    const plan = renameDocVariable(doc, from, to, rewrite);
    if (!apply(plan.op)) return;
    if (rewrite) {
      toast({
        title: `Renamed ${from} to ${to}`,
        description: `Updated ${plural(plan.rewritten, "expression", "expressions")} that used it.${plan.skipped.length ? ` Not updated: ${plan.skipped.join("; ")}.` : ""}`,
        tone: plan.skipped.length ? "warning" : "success",
      });
    } else {
      toast({
        title: `Renamed ${from} to ${to}`,
        description: `${plural(users.length, "place still uses", "places still use")} ${from}: ${users.map((u) => u.label).join(", ")}.`,
        tone: "warning",
      });
    }
  };

  const menu = (name: string): MenuItem[] => [
    { label: "Rename…", icon: Pencil, shortcut: "F2", onSelect: () => setRenaming(name), ...why(readOnlyReason) },
    { label: "Copy name", icon: Copy, onSelect: () => void navigator.clipboard?.writeText(name) },
    { kind: "separator" },
    { label: `Delete ${name}`, icon: Trash2, danger: true, onSelect: () => remove(name), ...why(readOnlyReason) },
  ];

  return (
    <div className="ps-vars-panel dv-panel">
      <p className="dv-intro">{phrase("Every Component in this document can use these by name. A Component variable with the same name takes its place in that Component.")}</p>
      {names.length === 0 ? (
        <EmptyState
          size="sm"
          icon={FileSliders}
          title={phrase("No document variables yet")}
          description="Name a value once, such as hole_pitch = 31 mm, and type the name into a field in any Component. Change it here and every part follows."
        />
      ) : (
        <Table flush className="ps-vars-table dv-table" aria-label={phrase("Document variables")}>
          <thead>
            <tr>
              <th scope="col">{phrase("Name")}</th>
              <th scope="col">{phrase("Expression")}</th>
              <th scope="col" className="num">{phrase("Value")}</th>
              <th scope="col"><span className="ui-sr-only">{phrase("Actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {names.map((name) => {
              const v = vals[name];
              const parts = valueParts(v?.value, v?.dim);
              const users = docVariableUsers(doc, name);
              const shadows = shadowingStudios(doc, name);
              return (
                <ContextMenu key={name} items={() => menu(name)}>
                  <tr data-var={name}>
                    <th scope="row" className="mono ps-var-name dv-name">
                      <InlineEdit
                        value={name}
                        ariaLabel={`Name of ${name}`}
                        validate={(n) => nameProblem(n, names.filter((x) => x !== name))}
                        readOnly={readOnly}
                        readOnlyReason={readOnlyReason ?? undefined}
                        editing={renaming === name ? true : undefined}
                        onEditingChange={(on) => !on && renaming === name && setRenaming(null)}
                        onCommit={(n) => rename(name, n)}
                      />
                      <RenameChoice pending={pending?.from === name ? pending : null} onChoose={finishRename} onCancel={() => setPending(null)} />
                      {/* Where it is used, beside the name: the dock is too narrow for a column of its own. */}
                      <Tooltip
                        content={users.length ? `Used by ${users.map((u) => u.label).join(", ")}` : "No Component uses it yet"}
                        description={shadows.length ? `${shadows.join(", ")} ${shadows.length === 1 ? "has" : "have"} a variable of its own named ${name}, used there instead.` : undefined}
                      >
                        <span tabIndex={0} className={users.length ? "dv-uses" : "dv-uses is-unused"} aria-label={`${plural(users.length, "use", "uses")}${shadows.length ? `, shadowed in ${shadows.join(", ")}` : ""}`}>
                          {users.length}
                        </span>
                      </Tooltip>
                    </th>
                    <td className="ps-var-expr">
                      <ExprRow name={name} expr={vars[name]} dim={v?.dim} lengthUnit={doc.units || "mm"} variables={vars} readOnly={readOnly} onSet={set} />
                    </td>
                    {v?.error ? (
                      <td className="ps-var-error">
                        <CircleAlert size={14} aria-hidden="true" />
                        <span>{v.error}</span>
                      </td>
                    ) : (
                      // Value and unit in one cell: the dock is narrow and names must not be cut.
                      <td className="num dv-value">
                        {parts.number}
                        {parts.unit && <span className="ps-var-unit"> {parts.unit}</span>}
                      </td>
                    )}
                    <td className="ps-var-actions">
                      <IconButton size={24} label={`Delete ${name}`} icon={Trash2} tooltipSide="left" {...why(readOnlyReason)} onClick={() => remove(name)} />
                    </td>
                  </tr>
                </ContextMenu>
              );
            })}
          </tbody>
        </Table>
      )}
      {readOnly ? (
        <p className="ps-var-add-note">
          <Pencil size={14} aria-hidden="true" />
          {readOnlyReason}
        </p>
      ) : (
        <AddDocVariable names={names} variables={vars} onAdd={(n, e) => set(n, e)} />
      )}
    </div>
  );
}

/**
 * The choice a rename offers when expressions read the variable: update them
 * in the same step (the default, Enter), rename only, or Esc to keep the old
 * name. A non-modal popover at the name, since either answer can be undone.
 */
function RenameChoice({ pending, onChoose, onCancel }: { pending: { from: string; to: string; users: DocVarUse[] } | null; onChoose: (rewrite: boolean) => void; onCancel: () => void }) {
  const shown = pending?.users.slice(0, 4) ?? [];
  const more = (pending?.users.length ?? 0) - shown.length;
  return (
    <Popover
      open={!!pending}
      onOpenChange={(o) => !o && onCancel()}
      label={pending ? `Rename ${pending.from} to ${pending.to}` : "Rename"}
      className="dv-rename"
      side="bottom"
      align="start"
      trigger={<span className="dv-rename-anchor" aria-hidden="true" />}
    >
      {pending && (
        <>
          <p className="dv-rename-title">
            {phrase("Rename")} <code>{pending.from}</code> to <code>{pending.to}</code>
          </p>
          <p className="dv-rename-desc">{plural(pending.users.length, "place uses", "places use")} {pending.from}:</p>
          <ul className="dv-rename-users">
            {shown.map((u, i) => (
              <li key={i}>{u.label}</li>
            ))}
            {more > 0 && <li>{phrase("and")} {more} more</li>}
          </ul>
          <div className="dv-rename-actions">
            <Button variant="primary" size="sm" icon={Replace} data-autofocus onClick={() => onChoose(true)}>
              {phrase("Rename and update")}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onChoose(false)}>
              {phrase("Rename only")}
            </Button>
          </div>
          <p className="dv-rename-hint">{phrase("Either is one step you can undo. Esc keeps")} {pending.from}.</p>
        </>
      )}
    </Popover>
  );
}

/** One expression cell: applies on Enter or when focus leaves; Esc puts the old text back. */
function ExprRow({ name, expr, dim, lengthUnit, variables, readOnly, onSet }: { name: string; expr: string; dim?: string; lengthUnit: string; variables: Record<string, string>; readOnly: boolean; onSet: (n: string, e: string | null) => void }) {
  const [text, setText] = useState(expr);
  const [seen, setSeen] = useState(expr);
  if (seen !== expr) {
    setSeen(expr);
    setText(expr);
  }
  const commit = () => {
    const raw = text.trim();
    const t = raw ? normalizeVariableExpr(raw, expr, dim, lengthUnit) : "";
    if (t && t !== expr) {
      setText(t);
      onSet(name, t);
    } else {
      setText(expr);
    }
  };
  // The other document variables complete here; never the row's own name (a loop).
  const others = useMemo(() => Object.fromEntries(Object.entries(variables).filter(([k]) => k !== name)), [variables, name]);
  return (
    <ExprInput
      size={24}
      className="mono"
      aria-label={`${name} expression`}
      value={text}
      variables={others}
      marker={false}
      disabled={readOnly}
      onChange={(t) => setText(t)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape" && text !== expr) {
          e.preventDefault();
          e.stopPropagation();
          setText(expr);
        }
      }}
      onBlur={commit}
    />
  );
}

/** The add row: a name and an expression evaluated among the document's variables. */
function AddDocVariable({ names, variables, onAdd }: { names: string[]; variables: Record<string, string>; onAdd: (name: string, expr: string) => void }) {
  const [name, setName] = useState("");
  const [expr, setExpr] = useState("");
  const [tried, setTried] = useState(false);
  const nameIssue = nameProblem(name, names);
  const result = expr.trim() ? local.expr(expr, variables) : null;
  const exprIssue = !expr.trim() ? "Give it a value, such as 31 mm." : result?.error ?? null;
  const issue = tried ? nameIssue ?? exprIssue : (name ? nameIssue : null) ?? (expr.trim() ? exprIssue : null);
  const shown = result && !result.error && result.value != null ? valueParts(result.value, result.dim) : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (nameIssue || exprIssue) return;
    onAdd(name, expr.trim());
    setName("");
    setExpr("");
    setTried(false);
  };
  return (
    <form className="ps-var-add" onSubmit={submit} aria-label={phrase("Add a document variable")}>
      <div className="ps-var-add-row">
        <Input size={24} className="mono" aria-label={phrase("New document variable name")} placeholder="name" value={name} invalid={tried && !!nameIssue} onChange={(e) => setName(e.target.value.replace(/\s/g, "_"))} />
        <span className="ps-var-eq" aria-hidden="true">=</span>
        <ExprInput
          size={24}
          className="mono"
          aria-label={phrase("New document variable expression")}
          placeholder="31 mm"
          value={expr}
          variables={variables}
          invalid={tried && !!exprIssue}
          onChange={(t) => setExpr(t)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit(e);
          }}
        />
        <Button type="submit" size="sm" variant="secondary">
          {phrase("Add")}
        </Button>
      </div>
      <p className={issue ? "ps-var-add-note is-issue" : "ps-var-add-note"} role={tried && issue ? "alert" : undefined}>
        {issue ? (
          <>
            <CircleAlert size={14} aria-hidden="true" />
            {issue}
          </>
        ) : shown ? (
          `= ${shown.number} ${shown.unit}`.trim()
        ) : (
          "Any Component can use it by name, for example hole_pitch / 2."
        )}
      </p>
    </form>
  );
}
