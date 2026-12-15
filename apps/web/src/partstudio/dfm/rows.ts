/**
 * R7-I: what the Manufacturability panel lists, from the server's report (or
 * the browser's mesh checks): issues grouped into rows the way DFMXpress and
 * Fusion list them (one row per rule and part, its instances underneath),
 * sorted into Errors, Warnings and Passed, and the counts the badges show.
 * Pure, so vitest covers it.
 */
import type { DfmCheckRow, DfmIssue, DfmReport } from "@graphicad/ai-core/src/dfm";
import { formatLength, type LengthUnit } from "../../ui";

export interface IssueRow {
  key: string;
  severity: "error" | "warning";
  waived: boolean;
  part: string;
  part_name: string;
  process: string;
  check: string;
  check_label: string;
  rule: string;
  title: string;
  issues: DfmIssue[];
  /** The worst instance: the smallest value under a minimum, the largest over a maximum. */
  measured: number | null;
  limit: number | null;
  unit: string;
  bound: "min" | "max";
  guideline: string;
  source: DfmIssue["source"];
  /** Waiver reasons of the row's instances, deduplicated. */
  reasons: string[];
}

export interface RowSections {
  errors: IssueRow[];
  warnings: IssueRow[];
  /** Waived rows, greyed under their own heading; never counted. */
  waived: IssueRow[];
  passed: DfmCheckRow[];
  /** Expensive checks that have not run since the last edit (live mode). */
  stale: DfmCheckRow[];
  notApplicable: DfmCheckRow[];
  failed: DfmCheckRow[];
}

export interface DfmCounts {
  errors: number;
  warnings: number;
  waived: number;
}

/** One row per part, check, rule and severity; waived instances get their own row. */
export function groupIssues(issues: readonly DfmIssue[]): IssueRow[] {
  const map = new Map<string, IssueRow>();
  for (const i of issues) {
    const severity = i.severity === "error" ? "error" : "warning";
    const key = [i.part, i.process, i.check, i.rule, severity, i.waived ? "w" : ""].join("|");
    let r = map.get(key);
    if (!r) {
      r = {
        key, severity, waived: i.waived, part: i.part, part_name: i.part_name, process: i.process, check: i.check, check_label: i.check_label, rule: i.rule,
        title: i.title, issues: [], measured: null, limit: i.limit, unit: i.unit, bound: i.bound, guideline: i.guideline, source: i.source, reasons: [],
      };
      map.set(key, r);
    }
    r.issues.push(i);
    if (i.measured != null && (r.measured == null || (i.bound === "max" ? i.measured > r.measured : i.measured < r.measured))) r.measured = i.measured;
    const why = i.waiver?.reason;
    if (why && !r.reasons.includes(why)) r.reasons.push(why);
  }
  for (const r of map.values()) {
    const same = r.issues.every((x) => x.title === r.issues[0].title);
    const n = r.issues.length;
    // Titles differ by their measurement ("Draft 0° < 0.5°", "Draft 0.2° < 0.5°"): the row names its worst.
    const worst = r.issues.find((x) => x.measured === r.measured) ?? r.issues[0];
    // check-ui-allow glyph-icon: "×8" is a count in the row's title (DFMXpress and the proposal write it so), not an icon
    r.title = `${same ? r.issues[0].title : worst.title}${n > 1 ? ` ×${n}` : ""}`;
  }
  return [...map.values()];
}

const SEVERITY_ORDER = (r: IssueRow) => (r.severity === "error" ? 0 : 1);

export function sections(issues: readonly DfmIssue[], checks: readonly DfmCheckRow[]): RowSections {
  const rows = groupIssues(issues).sort((a, b) => SEVERITY_ORDER(a) - SEVERITY_ORDER(b) || b.issues.length - a.issues.length || a.title.localeCompare(b.title));
  return {
    errors: rows.filter((r) => !r.waived && r.severity === "error"),
    warnings: rows.filter((r) => !r.waived && r.severity === "warning"),
    waived: rows.filter((r) => r.waived),
    passed: checks.filter((c) => c.status === "pass"),
    stale: checks.filter((c) => c.status === "stale"),
    notApplicable: checks.filter((c) => c.status === "n/a"),
    failed: checks.filter((c) => c.status === "error"),
  };
}

/** Open (not waived) errors and warnings, as the badges count them. */
export function countIssues(issues: readonly DfmIssue[]): DfmCounts {
  const out: DfmCounts = { errors: 0, warnings: 0, waived: 0 };
  for (const i of issues) {
    if (i.waived) out.waived++;
    else if (i.severity === "error") out.errors++;
    else out.warnings++;
  }
  return out;
}

/** Counts per part, for the Parts list badges. */
export function countsByPart(issues: readonly DfmIssue[]): Record<string, DfmCounts> {
  const out: Record<string, DfmCounts> = {};
  for (const i of issues) {
    const c = (out[i.part] ??= { errors: 0, warnings: 0, waived: 0 });
    if (i.waived) c.waived++;
    else if (i.severity === "error") c.errors++;
    else c.warnings++;
  }
  return out;
}

/** "0.6 mm", "0.5°", "38 mm²", "0.9" in the document's units. */
export function formatValue(v: number | null, unit: string, units: LengthUnit = "mm"): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const r = (x: number, d = 3) => String(Math.round(x * 10 ** d) / 10 ** d);
  switch (unit) {
    case "mm":
      // Rule limits such as 1.143 mm (0.045 in) keep their third decimal.
      return formatLength(v, units, units === "mm" && Math.abs(v * 100 - Math.round(v * 100)) > 1e-6 ? 3 : undefined);
    case "deg":
      return `${r(v, 2)}°`;
    case "mm²":
      return `${r(v, 1)} mm²`;
    case "ratio":
    case "":
      return r(v);
    default:
      return `${r(v)} ${unit}`;
  }
}

/** "0° (limit 0.5° minimum)". */
export function measuredText(r: Pick<IssueRow, "measured" | "limit" | "unit" | "bound">, units: LengthUnit = "mm"): string {
  if (r.measured == null && r.limit == null) return "";
  const m = formatValue(r.measured, r.unit, units);
  if (r.limit == null) return m;
  return `${m} · limit ${formatValue(r.limit, r.unit, units)} ${r.bound === "max" ? "maximum" : "minimum"}`;
}

/** The server's messages name refs ("face:abc.side.r_left"); people read the names the viewport uses. */
export function readable(text: string, refs: readonly string[], describe: (ref: string) => string): string {
  let out = text;
  for (const ref of [...refs].sort((a, b) => b.length - a.length)) out = out.split(ref).join(describe(ref));
  return out;
}

/** "Protolabs, Design Guidelines: Plastic Injection Molding" (+ "typical" when not from a published table). */
export function sourceText(s: DfmIssue["source"]): string {
  return [s.publisher, s.title].filter(Boolean).join(", ");
}

/**
 * Streamed rows merged into a running report: a check's row replaces the
 * same part/process/check row, and its issues replace that check's issues.
 */
export interface Running {
  checks: DfmCheckRow[];
  issues: DfmIssue[];
}

export function mergeRow(p: Running, row: DfmCheckRow & { issues?: DfmIssue[] }): Running {
  const same = (c: { part: string; process: string; check: string }) => c.part === row.part && c.process === row.process && c.check === row.check;
  const { issues = [], ...check } = row as DfmCheckRow & { issues?: DfmIssue[]; type?: string };
  delete (check as { type?: string }).type;
  // A stale row (an expensive check a live re-check skipped) keeps what it found last time until it runs again.
  const keep = check.status === "stale" ? p.issues.filter(same) : issues;
  return { checks: [...p.checks.filter((c) => !same(c)), check], issues: [...p.issues.filter((i) => !same(i)), ...keep] };
}

/** The final report of a run, keeping the previous issues of checks it left stale. */
export function settle(prev: Running, report: Pick<DfmReport, "checks" | "issues">): Running {
  const stale = report.checks.filter((c) => c.status === "stale");
  const kept = prev.issues.filter((i) => stale.some((c) => c.part === i.part && c.process === i.process && c.check === i.check));
  return { checks: report.checks, issues: [...report.issues, ...kept.filter((k) => !report.issues.some((i) => i.id === k.id))] };
}

/** A part's verdict for one process, from the report's matrix: what the comparison table shows. */
export function verdictText(m: DfmReport["matrix"][number]): string {
  if (m.errors) return `${m.errors} ${m.errors === 1 ? "error" : "errors"}`;
  if (m.warnings) return `${m.warnings} ${m.warnings === 1 ? "warning" : "warnings"}`;
  if (m.stale) return "Not checked yet";
  return "Passes";
}
