/**
 * The document's variables as a Component sees them (F18), under the
 * studio's own in its Variables panel: read-only, with their values, the
 * ones this Component shadows marked, and a link to the Document variables
 * panel where they are edited, so a variable can be read where it is used
 * and changed in one place.
 */
import { phrase } from "../i18n";
import { FileSliders } from "lucide-react";
import { useMemo } from "react";
import { local } from "../kernel/local";
import { Button, Table, useDockStore } from "../ui";
import type { Feature } from "../doc/types";
import { UsedCount } from "../partstudio/VariablesPanel";
import { usersOf, valueParts } from "../partstudio/variables";
import { DOC_VARIABLES_PANEL } from "./DocVariablesDock";
import "./docVariables.css";

interface Props {
  docVars: Record<string, string>;
  local: Record<string, string>;
  /** The Component's features: with them each row counts the ones that read the document's value. */
  features?: readonly Feature[];
  onShowUsers?: (name: string, users: Feature[]) => void;
}

export function InheritedVariables({ docVars, local: own, features, onShowUsers }: Props) {
  const store = useDockStore();
  const names = Object.keys(docVars).sort((a, b) => a.localeCompare(b));
  const vals = useMemo(() => local.expr("0", docVars).variables ?? {}, [docVars]);
  const open = () => store?.open(DOC_VARIABLES_PANEL);
  return (
    <section className="dv-inherited" aria-labelledby="dv-inherited-title">
      <div className="dv-inherited-head">
        <h3 id="dv-inherited-title" className="dv-inherited-title">{phrase("From the document")}</h3>
        <Button size="sm" variant="ghost" icon={FileSliders} onClick={open} aria-label={names.length ? "Edit document variables" : "Add document variables"}>
          {names.length ? "Edit" : "Add"}
        </Button>
      </div>
      {names.length === 0 ? (
        <p className="dv-inherited-note">{phrase("Values every Component shares, such as a bolt pattern, live in Document variables.")}</p>
      ) : (
        <Table flush className="ps-vars-table dv-inherited-table" aria-label={phrase("Document variables in this Component")}>
          <thead>
            <tr>
              <th scope="col">{phrase("Name")}</th>
              <th scope="col">{phrase("Expression")}</th>
              <th scope="col" className="num">{phrase("Value")}</th>
              <th scope="col">{phrase("Unit")}</th>
              {features && <th scope="col" className="num">{phrase("Used")}</th>}
            </tr>
          </thead>
          <tbody>
            {names.map((name) => {
              const shadowed = name in own;
              const v = vals[name];
              const parts = valueParts(v?.value, v?.dim);
              // A shadowed name is the studio's own here: its users are counted on that row.
              const users = features && !shadowed ? usersOf(features, name) : [];
              return (
                <tr key={name} className={shadowed ? "is-shadowed" : undefined} data-var={name}>
                  <th scope="row" className="mono ps-var-name">{name}</th>
                  <td className="mono dv-inherited-expr">{shadowed ? <span>{phrase("Uses this studio's")} {name}</span> : docVars[name]}</td>
                  {v?.error ? (
                    <td colSpan={2} className="ps-var-error">{v.error}</td>
                  ) : (
                    <>
                      <td className="num">{parts.number}</td>
                      <td className="ps-var-unit">{parts.unit || <span className="ui-sr-only">{phrase("none")}</span>}</td>
                    </>
                  )}
                  {features && (
                    <td className="num">
                      {users.length ? <UsedCount name={name} users={users} onShow={onShowUsers} /> : <span className="ps-var-unused" title={shadowed ? `Features here use this studio's ${name}` : "No feature here uses it yet"}>0</span>}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </section>
  );
}
