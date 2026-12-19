/** One variable as the Relationships view edits it: name (pick to trace), expression (Enter applies, Esc puts it back), value. */
import { useMemo, useState } from "react";
import { ExprInput } from "../partstudio/ExprInput";
import { normalizeVariableExpr, valueParts } from "../partstudio/variables";

export function VarRow(p: { name: string; tab?: string; expr: string; value?: { value?: number; dim?: string; error?: string }; scope: Record<string, string>; lengthUnit: string; readOnly: boolean; selected: boolean; onSelect: () => void; onSet: (expr: string) => void }) {
  const [text, setText] = useState(p.expr);
  const [seen, setSeen] = useState(p.expr);
  if (seen !== p.expr) {
    setSeen(p.expr);
    setText(p.expr);
  }
  const others = useMemo(() => Object.fromEntries(Object.entries(p.scope).filter(([k]) => k !== p.name)), [p.scope, p.name]);
  const commit = () => {
    const raw = text.trim();
    const t = raw ? normalizeVariableExpr(raw, p.expr, p.value?.dim, p.lengthUnit) : "";
    if (t && t !== p.expr) p.onSet(t);
    else setText(p.expr);
  };
  const v = valueParts(p.value?.value, p.value?.dim);
  return (
    <div className={`rel-var${p.selected ? " is-on" : ""}`} onClick={p.onSelect}>
      <button type="button" className="rel-var-name mono" aria-pressed={p.selected} onClick={p.onSelect}>
        {p.name}
      </button>
      <ExprInput
        size={24}
        className="mono rel-var-expr"
        aria-label={`${p.name} expression`}
        value={text}
        variables={others}
        marker={false}
        disabled={p.readOnly}
        onFocus={p.onSelect}
        onChange={(t) => setText(t)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape" && text !== p.expr) {
            e.preventDefault();
            e.stopPropagation();
            setText(p.expr);
          }
        }}
        onBlur={commit}
      />
      <span className={`rel-var-value${p.value?.error ? " is-bad" : ""}`} title={p.value?.error}>
        {p.value?.error ? "error" : `${v.number}${v.unit ? ` ${v.unit}` : ""}`}
      </span>
    </div>
  );
}
