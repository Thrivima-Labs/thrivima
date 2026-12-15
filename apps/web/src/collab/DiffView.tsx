/**
 * The readable diff: what changed between two states of a document, one
 * row per change ("Extrude 1 · Depth: 15 mm → 30 mm"), each marked added,
 * removed or changed by shape and word, never colour alone. OpenSCAD tabs
 * show their changed lines. The rows come from diffChanges.ts, which the 3D
 * diff's change list shares.
 */
import { ArrowRight, SquareDot, SquareMinus, SquarePlus } from "lucide-react";
import type { HTMLAttributes } from "react";
import type { Document } from "../doc/types";
import { cx } from "./cx";
import { type ChangeItem, changeItems, type DocDiff } from "./diffChanges";
import { paramLabel } from "./labels";

export type { DocDiff } from "./diffChanges";

export const DIFF_MARK = {
  add: { icon: SquarePlus, label: "Added" },
  del: { icon: SquareMinus, label: "Removed" },
  mod: { icon: SquareDot, label: "Changed" },
} as const;

/** A change's words: the lead in bold, then what happened, with before and after as value chips. */
export function ChangeText({ c }: { c: ChangeItem }) {
  // "Fillet 1 added" reads as a sentence; "Extrude 1 · Depth" names a parameter of it.
  // An empty text: the lead names the value itself ("Document variable pitch: 31 mm → 32 mm").
  const sep = !c.text ? "" : /^[a-z(]/.test(c.text) ? " " : " · ";
  return (
    <>
      <b>{c.lead}</b>
      {sep}
      {c.text}
      {(c.before != null || c.after != null) && (
        <>
          {": "}
          <code className="co-value">{c.before ?? "none"}</code> <ArrowRight className="co-value-arrow" size={12} aria-label="to" />{" "}
          <code className="co-value">{c.after ?? "none"}</code>
        </>
      )}
    </>
  );
}

/** The change's kind as a shape, with its word for screen readers. */
export function ChangeMark({ kind }: { kind: ChangeItem["kind"] }) {
  const m = DIFF_MARK[kind];
  return (
    <span className="diff-mark" role="img" aria-label={m.label}>
      <m.icon size={14} aria-hidden="true" />
    </span>
  );
}

/** One row of a change list (`.diff-list li`, an e2e contract). */
export function ChangeRow({ c, className, ...rest }: { c: ChangeItem } & HTMLAttributes<HTMLLIElement>) {
  return (
    <li className={cx(`diff-${c.kind}`, className)} {...rest}>
      <ChangeMark kind={c.kind} />
      <span className="diff-text">
        <ChangeText c={c} />
      </span>
    </li>
  );
}

/** Human-readable document diff: what an engineer would write in a change note. */
export function DiffView({ diff, doc, pending = 0 }: { diff: DocDiff; /** For parameter labels. */ doc?: Document | null; pending?: number }) {
  if (diff.identical) {
    return <p className="co-hint">{pending ? "Nothing changes until the conflicts are resolved." : "No differences."}</p>;
  }
  const rows = changeItems(diff, doc, paramLabel).filter((c) => !c.scad);
  return (
    <div className="co-diff">
      {rows.length > 0 && (
        <ul className="diff-list">
          {rows.map((c) => (
            <ChangeRow key={c.key} c={c} />
          ))}
        </ul>
      )}
      {diff.scad.map((s) => (
        <details key={s.tab_id} className="co-details">
          <summary>
            <b>{s.tab_name}</b> <span className="diff-add">+{s.added_lines}</span> <span className="diff-del">−{s.removed_lines}</span>
          </summary>
          <pre className="co-code">
            {s.unified.split("\n").map((l, i) => (
              <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "diff-add" : l.startsWith("-") && !l.startsWith("---") ? "diff-del" : ""}>
                {l}
                {"\n"}
              </span>
            ))}
          </pre>
        </details>
      ))}
    </div>
  );
}
