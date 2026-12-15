/**
 * Check drawing: the sheet read the way a drawing checker reads it, by the
 * same deterministic rules the Assistant's review_drawing runs (ai-core
 * drawingTools.ts reviewSheet): undimensioned views, holes without a size,
 * dimensions and attached annotations whose feature has gone, duplicates,
 * datums with no symbol, views off the sheet or overlapping, non-preferred
 * scales, the title block, general tolerance and revision.
 *
 * Findings this tab can fix itself carry a Fix button (one undo step each);
 * the rest select what they are about so it can be fixed by hand.
 */
import { phrase } from "../i18n";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useMemo } from "react";
import { reviewSheet, type DrawingFinding } from "@graphicad/ai-core";
import { Badge, Button, IconButton } from "../ui";
import type { HoleGroup, Sheet, ViewGeometry } from "./model";

export type Finding = DrawingFinding;

export interface ReviewPanelProps {
  sheet: Sheet;
  geom: Record<string, ViewGeometry>;
  holes: Record<string, HoleGroup[]>;
  /** The part's own title-block values (name, material, part number), which fill empty fields. */
  props: Record<string, string>;
  tabName: string;
  /** Still drawing the views: findings about geometry would be premature. */
  loading: boolean;
  readOnly: boolean;
  /** The fix this tab applies for a finding, or null when it has none (Show only). */
  fixFor(f: Finding): { label: string; run(): void } | null;
  onShow(f: Finding): void;
  /** Applies every automatic fix at once (one undo step). */
  onFixAll?(findings: readonly Finding[]): void;
  onClose(): void;
}

const ICON = { error: CircleAlert, warning: TriangleAlert, info: Info } as const;
const ORDER = { error: 0, warning: 1, info: 2 } as const;

/** The checker's findings for a sheet and the score review_drawing reports. */
export function reviewOf(sheet: Sheet, geom: Record<string, ViewGeometry>, holes: Record<string, HoleGroup[]>, props: Record<string, string>, tabName: string) {
  const findings = reviewSheet(sheet as never, { views: geom, holes } as never, props, tabName).sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const count = (s: Finding["severity"]) => findings.filter((f) => f.severity === s).length;
  const errors = count("error");
  const warnings = count("warning");
  const infos = count("info");
  return { findings, errors, warnings, infos, score: Math.max(0, 100 - 12 * errors - 4 * warnings - infos), ready: errors === 0 };
}

export function ReviewPanel(p: ReviewPanelProps) {
  const r = useMemo(() => reviewOf(p.sheet, p.geom, p.holes, p.props, p.tabName), [p.sheet, p.geom, p.holes, p.props, p.tabName]);
  const tone = r.errors ? "danger" : r.warnings ? "warning" : "success";
  return (
    <section className="props-panel dt-props-body dt-review" aria-label={phrase("Check drawing")}>
      <div className="dt-review-head">
        <h3>{phrase("Check drawing")}</h3>
        <IconButton label="Close the check" icon={X} size={24} onClick={p.onClose} />
      </div>
      <div className="dt-review-score" role="status">
        <Badge tone={tone} size="md">{p.loading ? "Checking…" : `${r.score} / 100`}</Badge>
        <span className="dt-review-sum">
          {p.loading
            ? "Waiting for the views to be drawn"
            : r.findings.length
              ? [r.errors && `${r.errors} to fix`, r.warnings && `${r.warnings} to review`, r.infos && `${r.infos} note${r.infos === 1 ? "" : "s"}`].filter(Boolean).join(" · ")
              : "Ready for release"}
        </span>
      </div>
      {!p.loading && !p.readOnly && p.onFixAll && r.findings.some((f) => p.fixFor(f) && f.code !== "dimension_dangling" && f.code !== "annotation_dangling") && (
        <Button size="sm" variant="primary" onClick={() => p.onFixAll!(r.findings)}>{phrase("Fix what can be fixed")}</Button>
      )}
      <p className="dt-review-rules">{phrase("ISO 128, 129-1, 5455 and 7200, ASME Y14.5. The Assistant's review_drawing runs the same rules.")}</p>
      {!p.loading && !r.findings.length && (
        <p className="dt-review-clean"><CircleCheck size={16} aria-hidden="true" /> {phrase("Every view is dimensioned, every reference resolves and the title block is complete.")}</p>
      )}
      {!p.loading && r.findings.length > 0 && (
        <ul className="dt-review-list" aria-label={phrase("Findings")}>
          {r.findings.map((f, i) => {
            const Icon = ICON[f.severity];
            const fix = p.readOnly ? null : p.fixFor(f);
            const where = f.view ?? f.annotation;
            return (
              <li key={`${f.code}:${f.view ?? ""}:${f.annotation ?? ""}:${i}`} className={`dt-review-row is-${f.severity}`}>
                <Icon size={16} aria-label={f.severity} className="dt-review-icon" />
                <div className="dt-review-text">
                  <span>{f.message}</span>
                  {typeof f.fix === "string" && <span className="dt-review-hint">{f.fix}</span>}
                  {(fix || where) && (
                    <span className="dt-review-actions">
                      {fix && <Button size="sm" variant="secondary" onClick={fix.run}>{fix.label}</Button>}
                      {where && <Button size="sm" variant="ghost" onClick={() => p.onShow(f)}>{phrase("Show")}</Button>}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
