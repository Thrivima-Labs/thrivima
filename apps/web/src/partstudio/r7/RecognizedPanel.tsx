/**
 * Recognised features (R7-D): the holes, fillets, chamfers and bosses found on
 * the parts, imported ones included, grouped by size. Each group can be
 * selected, removed (Delete face, healed) or, for holes, resized (Offset
 * face): the same plans as the MCP tools remove_features and
 * set_hole_diameter. Modelled on SolidWorks' FeatureWorks and Fusion's
 * defeature list. Loaded only when opened.
 */
import { phrase } from "../../i18n";
import { ScanSearch, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { planHoleResize, planRemove, recognizedFeatures, recognitionSummary, type BodyView, type PlannedFeature } from "@graphicad/ai-core";
import { Button, EmptyState, FloatingPanel, NumberInput } from "../../ui";
import { why } from "../disabled";
import { SelectFace } from "../icons";
import { recognizedRows } from "./recognizedRows";
import "./r7direct.css";

export interface RecognizedPanelProps {
  bodies: readonly BodyView[];
  /** Why nothing can be changed (view only, local), or null. */
  editReason: string | null;
  onSelect(refs: string[]): void;
  onAdd(steps: PlannedFeature[]): boolean;
  onClose(): void;
}

export default function RecognizedPanel(p: RecognizedPanelProps) {
  const features = useMemo(() => recognizedFeatures(p.bodies), [p.bodies]);
  const rows = useMemo(() => recognizedRows(features), [features]);
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const run = (plan: ReturnType<typeof planRemove>) => {
    if (plan.ok) p.onAdd(plan.steps);
  };
  return (
    <FloatingPanel className="ps-dialog ps-r7-recognized" persistKey="partstudio.recognized" title={phrase("Recognised features")} icon={ScanSearch} onDone={p.onClose} onCancel={p.onClose} width={460}>
      <p className="ps-dialog-summary">{features.length ? recognitionSummary(features) : "Holes, fillets, chamfers and bosses found on the parts show here."}</p>
      {!rows.length ? (
        <EmptyState icon={ScanSearch} title={phrase("Nothing recognised")} description="No holes, fillets, chamfers or bosses were found on the visible parts." />
      ) : (
        <ul className="ps-r7-rows" aria-label={phrase("Recognised features")}>
          {rows.map((r) => {
            const faces = r.features.flatMap((f) => f.faces);
            const size = sizes[r.key] ?? (r.diameter != null ? String(r.diameter) : "");
            const target = Number.parseFloat(size);
            const resizeWhy = p.editReason ?? (!(target > 0) ? "Type the new diameter first." : r.diameter != null && Math.abs(target - r.diameter) < 1e-6 ? "Type a diameter different from the current one." : null);
            return (
              <li key={r.key} className="ps-r7-row" data-kind={r.kind}>
                <div className="ps-r7-row-head">
                  <span className="ps-r7-row-label">
                    {r.label} <span className="ps-r7-count">{r.features.length} found</span>
                  </span>
                  {r.detail && <span className="ps-r7-row-detail">{r.detail}</span>}
                </div>
                <div className="ps-r7-row-actions">
                  <Button size="sm" variant="secondary" onClick={() => p.onSelect(faces)}>
                    <SelectFace size={14} aria-hidden="true" /> {phrase("Select")}
                  </Button>
                  {r.kind === "hole" && (
                    <>
                      <NumberInput aria-label={`New diameter for ${r.label}`} className="ps-r7-size" size={24} unit="mm" min={0} step={0.1} value={size} onChange={(text) => setSizes((s) => ({ ...s, [r.key]: text }))} />
                      <Button size="sm" variant="secondary" aria-label={`Set ${r.label} to the new diameter`} {...why(resizeWhy)} onClick={() => run(planHoleResize(r.features, target))}>
                        Set Ø
                      </Button>
                    </>
                  )}
                  <Button size="sm" variant="secondary" aria-label={`Remove ${r.label}`} {...why(p.editReason)} onClick={() => run(planRemove(r.features))}>
                    <Trash2 size={14} aria-hidden="true" /> {phrase("Remove")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </FloatingPanel>
  );
}
