/**
 * Past FEA studies browser & side-by-side comparison section inside the
 * Analysis -> Stress (FEA) panel.
 */
import { phrase } from "../../i18n";
import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  GitCompareArrows,
  History,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { describeFeaItem, type FeaEntry } from "@graphicad/ai-core/src/fea";
import { Button, IconButton, Input, Spinner } from "../../ui";
import { fmt } from "./FeaReadout";
import {
  compareFeaRuns,
  formatRelativeTime,
  getFeaHistoryThumb,
  type FeaHistoryDetail,
  type FeaHistorySummary,
} from "./feaHistory";

export interface FeaHistorySectionProps {
  docId: string;
  tabId: string;
  runs: readonly FeaHistorySummary[];
  loading: boolean;
  readOnly: boolean;
  /** Currently inspected archived run (null when looking at the live/latest run). */
  viewingRun: FeaHistoryDetail | null;
  /** The active/live run summary to compare against (or latest history entry). */
  activeSummary: FeaHistorySummary | null;
  onRefresh: () => void;
  onSelectRun: (run: FeaHistorySummary) => void;
  onExitArchive: () => void;
  onRenameRun: (runId: string, label: string) => Promise<void>;
  onDeleteRun: (runId: string) => Promise<void>;
  onRestoreSetup?: (detail: FeaHistoryDetail) => void;
}

function verdictTone(verdict: string, minSf: number, targetSf: number): "safe" | "marginal" | "fail" {
  const v = verdict.toLowerCase();
  if (v.includes("not safe") || minSf < targetSf) return "fail";
  if (v.includes("marginal") || v.includes("not proven") || minSf < targetSf * 1.25) return "marginal";
  return "safe";
}

function sourceLabel(src: string): string {
  if (src === "assistant") return "AI";
  if (src === "mcp" || src === "api") return "API";
  return "Panel";
}

function defaultRunTitle(run: FeaHistorySummary): string {
  const mat = run.material_name || (run.material_key ? run.material_key.toUpperCase() : "Study");
  const up = run.print_up ? ` · ${run.print_up}` : "";
  const rev = run.seq > 0 ? ` · rev #${run.seq}` : "";
  return `${mat}${up}${rev}`;
}

export function FeaHistorySection({
  docId,
  tabId,
  runs,
  loading,
  readOnly,
  viewingRun,
  activeSummary,
  onRefresh,
  onSelectRun,
  onExitArchive,
  onRenameRun,
  onDeleteRun,
  onRestoreSetup,
}: FeaHistorySectionProps) {
  const [open, setOpen] = useState(true);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const compareBase = compareId ? runs.find((r) => r.id === compareId) ?? null : null;
  const compareTarget = viewingRun ?? activeSummary ?? runs[0] ?? null;
  const comparison =
    compareBase && compareTarget && compareBase.id !== compareTarget.id
      ? compareFeaRuns(compareBase, compareTarget)
      : null;

  const commitRename = async (runId: string) => {
    setBusyId(runId);
    try {
      await onRenameRun(runId, draftLabel);
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (runId: string) => {
    setBusyId(runId);
    try {
      if (compareId === runId) setCompareId(null);
      await onDeleteRun(runId);
    } finally {
      setBusyId(null);
    }
  };

  const viewingSetupItems = viewingRun
    ? Object.entries(viewingRun.setup ?? {}).filter(([, e]) => e && e.kind !== "study")
    : [];

  return (
    <section className="ps-analysis-params ps-fea-history" aria-label={phrase("Past FEA studies")}>
      <div className="ps-fea-hist-head">
        <button
          type="button"
          className="ps-fea-hist-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          <History size={14} aria-hidden />
          <span>{phrase("Past studies")}</span>
          <span className="ps-fea-hist-count num">{runs.length}</span>
        </button>
        <div className="ps-fea-hist-head-actions">
          {viewingRun && (
            <button type="button" className="ps-analysis-face" onClick={onExitArchive}>
              {phrase("Latest")}
            </button>
          )}
          <IconButton
            size={24}
            icon={RefreshCw}
            label="Refresh study history"
            onClick={onRefresh}
            disabled={loading}
            disabledReason="Refreshing study history"
          />
        </div>
      </div>

      {open && (
        <>
          {viewingRun && (
            <div className="ps-fea-hist-viewing" role="status">
              <div className="ps-fea-hist-viewing-row">
                <span>
                  {phrase("Inspecting:")} <strong>{viewingRun.label || defaultRunTitle(viewingRun)}</strong>
                  <span className="ps-fea-hist-meta"> · {formatRelativeTime(viewingRun.created_at)}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={onExitArchive}>
                  {phrase("Back to latest")}
                </Button>
              </div>
              <div className="ps-fea-hist-viewing-actions">
                <button
                  type="button"
                  className="ps-analysis-face"
                  onClick={() => setShowSetup((v) => !v)}
                >
                  {showSetup ? "Hide setup snapshot" : `Setup snapshot (${viewingRun.fixture_count}F / ${viewingRun.load_count}L)`}
                </button>
                {onRestoreSetup && !readOnly && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={RotateCcw}
                    onClick={() => onRestoreSetup(viewingRun)}
                  >
                    {phrase("Restore setup")}
                  </Button>
                )}
              </div>
              {showSetup && (
                <ul className="ps-fea-hist-setup-list">
                  <li>
                    <strong>{phrase("Material:")}</strong> {viewingRun.material_name || viewingRun.material_key || "—"}
                    {viewingRun.print_up ? ` · Print ${viewingRun.print_up}` : ""}
                    {viewingRun.infill != null ? ` · ${Math.round(viewingRun.infill * 100)}% infill` : " · solid"}
                    {` · Target SF ${viewingRun.target_sf}`}
                  </li>
                  {viewingSetupItems.map(([id, entry]) => (
                    <li key={id}>{describeFeaItem(entry as FeaEntry)}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {comparison && compareBase && compareTarget && (
            <div className="ps-fea-hist-compare" aria-label={phrase("Study comparison")}>
              <div className="ps-fea-hist-compare-head">
                <span>
                  <GitCompareArrows size={13} aria-hidden /> {phrase("Comparing")}{" "}
                  <strong>{compareBase.label || defaultRunTitle(compareBase)}</strong> →{" "}
                  <strong>{compareTarget.label || defaultRunTitle(compareTarget)}</strong>
                </span>
                <IconButton size={24} icon={X} label="Close comparison" onClick={() => setCompareId(null)} />
              </div>
              <div className="ps-fea-delta-row num">
                <span className={comparison.sfDelta >= 0 ? "is-better" : "is-worse"}>
                  SF {fmt(compareBase.min_sf)} → {fmt(compareTarget.min_sf)}
                  {comparison.sfPct != null ? ` (${comparison.sfPct >= 0 ? "+" : ""}${comparison.sfPct}%)` : ""}
                </span>
                <span className={comparison.vmDelta <= 0 ? "is-better" : "is-worse"}>
                  {phrase("Stress")} {fmt(compareBase.max_vm_mpa)} → {fmt(compareTarget.max_vm_mpa)} MPa
                  {comparison.vmPct != null ? ` (${comparison.vmPct >= 0 ? "+" : ""}${comparison.vmPct}%)` : ""}
                </span>
                <span className={comparison.deflDelta <= 0 ? "is-better" : "is-worse"}>
                  {phrase("Bend")} {fmt(compareBase.max_defl_mm)} → {fmt(compareTarget.max_defl_mm)} mm
                  {comparison.deflPct != null ? ` (${comparison.deflPct >= 0 ? "+" : ""}${comparison.deflPct}%)` : ""}
                </span>
              </div>
              {comparison.changes.length > 0 && (
                <p className="ps-fea-hist-compare-notes">{comparison.changes.join(" · ")}</p>
              )}
            </div>
          )}

          {loading && !runs.length ? (
            <p className="ps-analysis-wait">
              <Spinner size={12} label="Loading past studies" />
            </p>
          ) : !runs.length ? (
            <p className="ps-analysis-hint">
              {phrase("Every FEA run is automatically recorded here so you can look back, compare iterations, and restore earlier setups.")}
            </p>
          ) : (
            <ul className="ps-fea-hist-list">
              {runs.map((run) => {
                const isViewing = viewingRun?.id === run.id;
                const isComparing = compareId === run.id;
                const isEditing = editingId === run.id;
                const tone = verdictTone(run.verdict, run.min_sf, run.target_sf);
                const thumb = getFeaHistoryThumb(docId, tabId, run.id);
                return (
                  <li
                    key={run.id}
                    className={`ps-fea-hist-row${isViewing ? " is-active" : ""}${isComparing ? " is-compare" : ""}`}
                  >
                    {isEditing ? (
                      <div className="ps-fea-hist-edit">
                        <Input
                          value={draftLabel}
                          placeholder={defaultRunTitle(run)}
                          autoFocus
                          onChange={(e) => setDraftLabel(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void commitRename(run.id);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                        />
                        <IconButton
                          size={24}
                          icon={Check}
                          label="Save label"
                          disabled={busyId === run.id}
                          disabledReason="Saving label"
                          onClick={() => void commitRename(run.id)}
                        />
                        <IconButton
                          size={24}
                          icon={X}
                          label="Cancel rename"
                          onClick={() => setEditingId(null)}
                        />
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ps-fea-hist-main"
                          onClick={() => onSelectRun(run)}
                          title={phrase("Click to inspect this past study's results and setup")}
                        >
                          {thumb && (
                            <img src={thumb} alt="" className="ps-fea-hist-thumb" />
                          )}
                          <div className="ps-fea-hist-body">
                            <div className="ps-fea-hist-title-line">
                              <span className={`ps-fea-hist-dot is-${tone}`} aria-hidden />
                              <span className="ps-fea-hist-title">{run.label || defaultRunTitle(run)}</span>
                              <span className="ps-fea-hist-src">{sourceLabel(run.source)}</span>
                            </div>
                            <div className="ps-fea-hist-metrics num">
                              <strong>SF {fmt(run.min_sf)}</strong>
                              <span>{fmt(run.max_vm_mpa)} MPa</span>
                              <span>{fmt(run.max_defl_mm)} mm</span>
                            </div>
                            <div className="ps-fea-hist-meta">
                              {run.part_name ? `${run.part_name} · ` : ""}
                              {run.infill != null ? `${Math.round(run.infill * 100)}% · ` : ""}
                              {run.fixture_count}F/{run.load_count}L · {formatRelativeTime(run.created_at)}
                            </div>
                          </div>
                        </button>
                        <div className="ps-fea-hist-actions">
                          {runs.length >= 2 && (
                            <IconButton
                              size={24}
                              icon={GitCompareArrows}
                              label={isComparing ? "Stop comparing this study" : "Compare against active study"}
                              onClick={() => setCompareId(isComparing ? null : run.id)}
                            />
                          )}
                          {!readOnly && (
                            <>
                              <IconButton
                                size={24}
                                icon={Pencil}
                                label="Label study"
                                onClick={() => {
                                  setEditingId(run.id);
                                  setDraftLabel(run.label ?? "");
                                }}
                              />
                              <IconButton
                                size={24}
                                icon={Trash2}
                                label="Delete study"
                                disabled={busyId === run.id}
                                disabledReason="Deleting study"
                                onClick={() => void handleDelete(run.id)}
                              />
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
