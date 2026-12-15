/**
 * R7-I: "Fix all…" (and a row's "Fix…"): every fix plan with a checkbox,
 * what it changes and which issues it should clear, then the outcome. The
 * chosen plans are previewed together on the server and applied as one
 * batch op (one undo step named after each fix); a plan that leaves its
 * issue or breaks the rebuild is rolled back and listed here, as are issues
 * the fixes raised (ai-core applyDfmPlans, the same path as apply_dfm_fix).
 */
import { phrase } from "../../i18n";
import { useState } from "react";
import { CircleCheck, CircleX, RotateCcw, TriangleAlert, Wrench } from "lucide-react";
import { Button, Checkbox, Dialog, friendlyError, Kbd } from "../../ui";
import type { DfmApplyOutcome, DfmIssue, DfmPlan } from "@graphicad/ai-core/src/dfm";
import type { Document, Op } from "../../doc/types";
import { countsText } from "./state";
import { why } from "../disabled";

interface Props {
  plans: DfmPlan[];
  manual: { issue: string; title: string; advice: string }[];
  describe(ref: string): string;
  doc: Document;
  tabId: string;
  issues: readonly DfmIssue[];
  onApply(plans: DfmPlan[]): Promise<DfmApplyOutcome>;
  onClose(): void;
}

const KIND = ["Profile setting", "Edits a parameter", "Adds a feature", "Direct edit"] as const;

/** What a plan's ops change, in words: "Housing block: draft → 2 deg", "Adds Fillet (4 edges)". */
export function opsText(ops: readonly Op[], doc: Document, tabId: string): string[] {
  const feats = ((doc.tabs[tabId]?.kind as { features?: Record<string, { name: string }> } | undefined)?.features) ?? {};
  return ops.map((o) => {
    const op = o as Op & Record<string, unknown>;
    if (op.op === "set_param") {
      const v = op.value as { t?: string; v?: unknown } | undefined;
      const val = v?.t === "expr" ? String(v.v) : v?.t === "json" ? "new geometry" : JSON.stringify(v?.v ?? v);
      return `${feats[String(op.feature)]?.name ?? "A feature"}: ${String(op.key).replace(/_/g, " ")} → ${val}`;
    }
    if (op.op === "add_feature") {
      const f = op.feature as { name: string; kind: string; params: Record<string, { t: string; v: unknown }> };
      const refs = Object.values(f.params).find((p) => p.t === "refs")?.v as string[] | undefined;
      return `Adds ${f.name}${refs?.length ? ` on ${refs.length} ${refs[0].startsWith("edge:") ? (refs.length === 1 ? "edge" : "edges") : refs.length === 1 ? "face" : "faces"}` : ""}`;
    }
    if (op.op === "set_entry") return op.collection === "dfm" ? "Manufacturability profile (build direction or pull)" : `Part setting ${String(op.id)}`;
    return String(op.op).replace(/_/g, " ");
  });
}

export function FixDialog({ plans, manual, doc, tabId, issues, onApply, onClose }: Props) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(plans.map((p) => p.id)));
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<DfmApplyOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleOf = (id: string) => issues.find((i) => i.id === id)?.title ?? id;
  const picked = plans.filter((p) => chosen.has(p.id));
  const apply = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await onApply(picked);
      if (!r.ok && !r.applied.length) setError(r.error ?? "Nothing was applied.");
      setOut(r);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  const groupTitles = (ids: readonly string[]) => {
    const t = [...new Set(ids.map(titleOf))];
    return t.length > 2 ? `${t.slice(0, 2).join("; ")} and ${t.length - 2} more` : t.join("; ");
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={out ? "Fixes applied" : "Fix manufacturability issues"}
      description={out ? undefined : "Each fix is previewed with the others on the server first. The ones you keep become one change you can undo in one step."}
      size={560}
      className="ps-dfm-fix"
      onSubmit={() => (out ? onClose() : void apply())}
      footer={
        out ? (
          <Button type="submit" variant="primary">{phrase("Done")}</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} {...why(busy && "Applying the fixes…")}>{phrase("Cancel")}</Button>
            <Button type="submit" variant="primary" icon={Wrench} loading={busy} {...why(!picked.length && (plans.length ? "Choose at least one fix." : "No issue here has an automatic fix."))}>
              {picked.length > 1 ? `Apply ${picked.length} fixes` : "Apply fix"}
            </Button>
          </>
        )
      }
    >
      {!out ? (
        <div className="ps-dfm-fix-body">
          {plans.length ? (
            <ul className="ps-dfm-plans" aria-label={phrase("Fixes")}>
              {plans.map((p) => (
                <li key={p.id}>
                  <Checkbox
                    checked={chosen.has(p.id)}
                    onCheckedChange={(on) => setChosen((s) => {
                      const n = new Set(s);
                      if (on) n.add(p.id);
                      else n.delete(p.id);
                      return n;
                    })}
                    label={p.label}
                    description={
                      <>
                        <span className="ps-dfm-plan-kind">{KIND[p.preference]}</span>
                        {opsText(p.ops, doc, tabId).map((t) => <span key={t} className="ps-dfm-plan-op">{t}</span>)}
                        <span>{phrase("Clears")} {p.issues.length === 1 ? "1 issue" : `${p.issues.length} issues`}: {groupTitles(p.issues)}</span>
                        {p.alternatives.length > 0 && <span>{phrase("If it does not clear them, the other way is tried.")}</span>}
                      </>
                    }
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="ps-dfm-note">{phrase("None of these issues has an automatic fix.")}</p>
          )}
          {manual.length > 0 && (
            <section aria-label={phrase("Issues without an automatic fix")}>
              <h4 className="ps-dfm-group-title">{phrase("Without an automatic fix")}<span className="num">{manual.length}</span></h4>
              <ul className="ps-dfm-checks">{[...new Map(manual.map((m) => [`${m.title}|${m.advice}`, m])).values()].slice(0, 12).map((m) => <li key={m.issue}><TriangleAlert size={12} aria-hidden="true" /> {m.title}<span className="ps-dfm-note">{m.advice}</span></li>)}</ul>
            </section>
          )}
          {error && <p className="ps-analysis-error" role="alert">{error}</p>}
        </div>
      ) : (
        <div className="ps-dfm-fix-body" role="status">
          {out.applied.length > 0 && (
            <>
              <h4 className="ps-dfm-group-title"><CircleCheck size={14} aria-hidden="true" className="ps-dfm-ic is-pass" />{phrase("Applied as one change")}<span className="num">{out.applied.length}</span></h4>
              <ul className="ps-dfm-checks">{out.applied.map((a) => <li key={a.plan}>{a.label}{a.variant ? " (the other way)" : ""}</li>)}</ul>
            </>
          )}
          {out.rolled_back.length > 0 && (
            <>
              <h4 className="ps-dfm-group-title"><RotateCcw size={14} aria-hidden="true" className="ps-dfm-ic" />{phrase("Rolled back")}<span className="num">{out.rolled_back.length}</span></h4>
              <ul className="ps-dfm-checks">{out.rolled_back.map((a) => <li key={a.plan}>{a.label}<span className="ps-dfm-note">{a.reason}</span></li>)}</ul>
            </>
          )}
          {out.new_issues?.length ? (
            <>
              <h4 className="ps-dfm-group-title"><TriangleAlert size={14} aria-hidden="true" className="ps-dfm-ic is-warning" />{phrase("New issues the fixes raised")}<span className="num">{out.new_issues.length}</span></h4>
              <ul className="ps-dfm-checks">{out.new_issues.slice(0, 12).map((i) => <li key={i.id}>{i.title}<span className="ps-dfm-note">{i.part_name} · {i.severity}</span></li>)}</ul>
            </>
          ) : null}
          {out.before && out.after && <p className="ps-dfm-summary">{phrase("Before:")} {countsText(out.before)}. After: {countsText(out.after)}.</p>}
          {!out.ok && <p className="ps-analysis-error" role="alert"><CircleX size={14} aria-hidden="true" /> {out.error}</p>}
          {out.ok && <p className="ps-dfm-note">Undo (<Kbd shortcut="Mod+Z" />) takes all of them back in one step.</p>}
        </div>
      )}
    </Dialog>
  );
}
