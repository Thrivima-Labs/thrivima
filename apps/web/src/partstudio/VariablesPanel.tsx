/**
 * The Variables dock panel (plan §4.6 item 14, C5, PS-15): a table of the
 * Component's variables with each one's expression, value, unit and the
 * features that use it (the count selects them in the feature list). Enter applies an expression, Esc puts it back; the
 * row's menu copies the name or deletes the variable (with Undo). Names
 * complete in every expression field, here and in feature dialogs.
 */
import { phrase } from "../i18n";
import { CircleAlert, Copy, Trash2, Variable } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { Feature, PartStudio as PS } from "../doc/types";
import { local } from "../kernel/local";
import { Button, ContextMenu, EmptyState, IconButton, Input, Table, Tooltip, toast, type MenuItem } from "../ui";
import { VIEW_ONLY, why } from "./disabled";
import { ExprInput } from "./ExprInput";
import { nameProblem, normalizeVariableExpr, usersOf, valueParts } from "./variables";
import "./variablesPanel.css";

interface Props {
  ps: PS;
  features: readonly Feature[];
  readOnly: boolean;
  onSet: (name: string, expr: string | null) => void;
  /** What the studio's expressions can use besides its own variables (the document's, F18): values and completion. */
  scope?: Record<string, string>;
  /** Under the table: the document's variables this Component reads. */
  footer?: ReactNode;
  /** Document variables (F18): deleting a local one that shadows one hands its users to the document's. */
  documentVariables?: Record<string, string>;
  /** The document's length unit (used when keeping length dimension on a bare number edit). */
  units?: string;
  /** The Used count was clicked: select these features in the list and bring them into view. */
  onShowUsers?: (name: string, users: Feature[]) => void;
}

export function VariablesPanel({ ps, features, readOnly, onSet, scope = ps.variables, footer, documentVariables, units = "mm", onShowUsers }: Props) {
  const vals = useMemo(() => local.expr("0", scope).variables ?? {}, [scope]);
  const names = Object.keys(ps.variables);

  const remove = (name: string) => {
    const expr = ps.variables[name];
    const users = usersOf(features, name);
    const inherited = documentVariables?.[name];
    onSet(name, null);
    toast({
      title: `Deleted ${name}`,
      description: users.length
        ? inherited != null
          ? `${users.map((f) => f.name).join(", ")} now use${users.length === 1 ? "s" : ""} the document's ${name} (${inherited}).`
          : `${users.map((f) => f.name).join(", ")} used it and won't rebuild until it's back.`
        : undefined,
      tone: users.length && inherited == null ? "warning" : "neutral",
      action: { label: "Undo", run: () => onSet(name, expr) },
    });
  };

  const menu = (name: string): MenuItem[] => [
    { label: "Copy name", icon: Copy, onSelect: () => void navigator.clipboard?.writeText(name) },
    { kind: "separator" },
    { label: `Delete ${name}`, icon: Trash2, danger: true, onSelect: () => remove(name), ...why(readOnly && VIEW_ONLY) },
  ];

  return (
    <div className="ps-vars-panel">
      {names.length === 0 ? (
        <EmptyState
          size="sm"
          icon={Variable}
          title={phrase("No variables yet")}
          description="Name a value, such as width = 80 mm, and type the name into any feature's field. Change it here and every feature that uses it follows."
        />
      ) : (
        <Table flush className="ps-vars-table" aria-label={phrase("Variables")}>
          <thead>
            <tr>
              <th scope="col">{phrase("Name")}</th>
              <th scope="col">{phrase("Expression")}</th>
              <th scope="col" className="num">{phrase("Value")}</th>
              <th scope="col">{phrase("Unit")}</th>
              <th scope="col" className="num">{phrase("Used")}</th>
              <th scope="col"><span className="ui-sr-only">{phrase("Actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {names.map((name) => {
              const v = vals[name];
              const parts = valueParts(v?.value, v?.dim);
              const users = usersOf(features, name);
              return (
                <ContextMenu key={name} items={() => menu(name)}>
                  <tr>
                    <th scope="row" className="mono ps-var-name">{name}</th>
                    <td className="ps-var-expr">
                      <Row name={name} expr={ps.variables[name]} dim={v?.dim} lengthUnit={units} variables={scope} readOnly={readOnly} onSet={onSet} />
                    </td>
                    {v?.error ? (
                      <td colSpan={2} className="ps-var-error">
                        <CircleAlert size={14} aria-hidden="true" />
                        <span>{v.error}</span>
                      </td>
                    ) : (
                      <>
                        <td className="num">{parts.number}</td>
                        <td className="ps-var-unit">{parts.unit || <span className="ui-sr-only">{phrase("none")}</span>}</td>
                      </>
                    )}
                    <td className="num">
                      {users.length ? (
                        <UsedCount name={name} users={users} onShow={onShowUsers} />
                      ) : (
                        <span className="ps-var-unused" title={phrase("No feature uses it yet")}>0</span>
                      )}
                    </td>
                    <td className="ps-var-actions">
                      <IconButton size={24} label={`Delete ${name}`} icon={Trash2} {...why(readOnly && VIEW_ONLY)} onClick={() => remove(name)} />
                    </td>
                  </tr>
                </ContextMenu>
              );
            })}
          </tbody>
        </Table>
      )}
      {!readOnly && <AddVariable names={names} variables={scope} onAdd={(n, e) => onSet(n, e)} />}
      {footer}
    </div>
  );
}

/** How many features use a variable; a click selects them in the feature list. */
export function UsedCount({ name, users, onShow }: { name: string; users: Feature[]; onShow?: (name: string, users: Feature[]) => void }) {
  const who = `Used by ${users.map((f) => f.name).join(", ")}`;
  if (!onShow)
    return (
      <Tooltip content={who}>
        <span tabIndex={0} className="ps-var-used">{users.length}</span>
      </Tooltip>
    );
  return (
    <Tooltip content={who} description={users.length === 1 ? "Click to select it in the feature list." : "Click to select them in the feature list."}>
      <button type="button" className="ps-var-used is-link num" aria-label={`${name}: used by ${users.length === 1 ? "1 feature" : `${users.length} features`}. Show in the feature list`} onClick={() => onShow(name, users)}>
        {users.length}
      </button>
    </Tooltip>
  );
}

/** One expression cell: applies on Enter or when focus leaves; Esc puts the old text back. */
function Row({ name, expr, dim, lengthUnit, variables, readOnly, onSet }: { name: string; expr: string; dim?: string; lengthUnit: string; variables: Record<string, string>; readOnly: boolean; onSet: (n: string, e: string | null) => void }) {
  const [text, setText] = useState(expr);
  const [seen, setSeen] = useState(expr);
  if (seen !== expr) {
    setSeen(expr);
    setText(expr);
  }
  const apply = () => {
    const raw = text.trim();
    const t = raw ? normalizeVariableExpr(raw, expr, dim, lengthUnit) : "";
    if (t && t !== expr) {
      setText(t);
      onSet(name, t);
    } else {
      setText(expr);
    }
  };
  // Other variables complete here, never the row's own name (that would be a loop).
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
          apply();
        } else if (e.key === "Escape" && text !== expr) {
          e.preventDefault();
          e.stopPropagation();
          setText(expr);
        }
      }}
      onBlur={apply}
    />
  );
}

/** The add row: a name and an expression; Enter in either adds, problems show under it. */
function AddVariable({ names, variables, onAdd }: { names: string[]; variables: Record<string, string>; onAdd: (name: string, expr: string) => void }) {
  const [name, setName] = useState("");
  const [expr, setExpr] = useState("");
  const [tried, setTried] = useState(false);
  const nameIssue = nameProblem(name, names);
  const result = expr.trim() ? local.expr(expr, variables) : null;
  const exprIssue = !expr.trim() ? "Give it a value, such as 10 mm." : result?.error ?? null;
  // Before Add: only what has been typed is checked. After a failed Add: everything.
  const issue = tried ? nameIssue ?? exprIssue : (name ? nameIssue : null) ?? (expr.trim() ? exprIssue : null);
  const shown = result && !result.error && result.value != null ? valueParts(result.value, result.dim) : null;
  // A name the scope has but the Component does not: a document variable this one will shadow here (F18).
  const shadows = !!name && !names.includes(name) && Object.hasOwn(variables, name);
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
    <form className="ps-var-add" onSubmit={submit} aria-label={phrase("Add a variable")}>
      <div className="ps-var-add-row">
        <Input size={24} className="mono" aria-label={phrase("New variable name")} placeholder="name" value={name} invalid={tried && !!nameIssue} onChange={(e) => setName(e.target.value.replace(/\s/g, "_"))} />
        <span className="ps-var-eq" aria-hidden="true">=</span>
        <ExprInput
          size={24}
          className="mono"
          aria-label={phrase("New variable expression")}
          placeholder="10 mm"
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
          `= ${shown.number} ${shown.unit}`.trim() + (shadows ? ` · used here instead of the document's ${name}` : "")
        ) : shadows ? (
          `Used here instead of the document's ${name}.`
        ) : (
          "Use it in any field by name, for example width / 2."
        )}
      </p>
    </form>
  );
}
