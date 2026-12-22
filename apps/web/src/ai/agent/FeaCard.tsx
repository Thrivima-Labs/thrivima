/**
 * Inline FEA visual preview card embedded directly in AI Assistant replies
 * whenever the Assistant solves structural analysis (`run_fea`).
 *
 * Shows the verdict, key metrics, before/after deltas, any boundary-condition
 * sanity warnings, switchable rendered heatmaps (Safety Factor, von Mises,
 * Deformed), and 1-click actions to open the live 3D FEA overlay or fly the
 * camera straight to the weakest spot.
 */
import { phrase } from "../../i18n";
import { Activity, AlertTriangle, CircleAlert, CircleCheck, CircleHelp, CircleX, Crosshair, Maximize2 } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { FeaFieldName } from "@graphicad/ai-core/src/feaField";
import { Badge, Button, Dialog, IconButton } from "../../ui";
import { fmt } from "../../partstudio/analysis/FeaReadout";
import { getFeaPreviews, subscribeFeaStore, type FeaCardSummary } from "../../partstudio/analysis/feaStore";

const TABS: { id: FeaFieldName; label: string }[] = [
  { id: "safety_factor", label: "Safety factor" },
  { id: "von_mises", label: "Stress (MPa)" },
  { id: "displacement", label: "Deformed" },
];

const VERDICT_META = {
  safe: { tone: "success" as const, icon: CircleCheck },
  marginal: { tone: "warning" as const, icon: CircleAlert },
  not_safe: { tone: "danger" as const, icon: CircleX },
  unproven: { tone: "warning" as const, icon: CircleHelp },
};

export interface FeaCardProps {
  fea: FeaCardSummary;
  onOpen3d?(): void;
  onFocusSpot?(at: [number, number, number]): void;
}

export function FeaCard({ fea, onOpen3d, onFocusSpot }: FeaCardProps) {
  const [tab, setTab] = useState<FeaFieldName>("safety_factor");
  const [zoomed, setZoomed] = useState(false);
  const previews = useSyncExternalStore(
    subscribeFeaStore,
    () => getFeaPreviews(fea.cardId),
    () => null,
  );
  const activeImg = previews?.[tab] ?? previews?.safety_factor ?? previews?.von_mises ?? previews?.displacement ?? null;
  const v = VERDICT_META[fea.verdict] ?? VERDICT_META.marginal;

  return (
    <section className="ai-fea-card" aria-label={`FEA result: ${fea.headline}`}>
      <div className="ai-fea-head">
        <Badge tone={v.tone} variant="solid" icon={v.icon}>{fea.verdictLabel}</Badge>
        <strong className="ai-fea-headline">{fea.headline}</strong>
        {(fea.partName || fea.material) && (
          <span className="ai-fea-meta">{[fea.partName, fea.material].filter(Boolean).join(" · ")}</span>
        )}
      </div>

      {activeImg && (
        <div className="ai-fea-preview">
          <div className="ai-fea-tabs" role="tablist" aria-label={phrase("FEA heatmap field")}>
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`ai-fea-tab${tab === t.id ? " is-active" : ""}`}
                disabled={!previews?.[t.id]}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
            <span className="ai-fea-tabs-spacer" />
            <IconButton
              size={24}
              icon={Maximize2}
              label="Expand FEA heatmap preview"
              onClick={() => setZoomed(true)}
            />
          </div>
          <button
            type="button"
            className="ai-fea-img-btn"
            onClick={() => setZoomed(true)}
            title={phrase("Click to enlarge FEA heatmap")}
          >
            <img className="ai-fea-img" src={activeImg} alt={`${fea.headline} — ${tab.replace(/_/g, " ")}`} />
          </button>
        </div>
      )}

      <dl className="ai-fea-metrics num">
        <div>
          <dt>{phrase("Min SF")}</dt>
          <dd><strong>{fmt(fea.minSafetyFactor)}</strong> / {fmt(fea.targetSafetyFactor)}</dd>
        </div>
        <div>
          <dt>{phrase("Max stress")}</dt>
          <dd><strong>{fmt(fea.maxVonMisesMpa)}</strong> MPa</dd>
        </div>
        <div>
          <dt>{phrase("Deflection")}</dt>
          <dd><strong>{fmt(fea.maxDeflectionMm)}</strong> mm</dd>
        </div>
        {fea.criticalHeightMm != null && (
          <div>
            <dt>{phrase("Weak layer")}</dt>
            <dd><strong>{fmt(fea.criticalHeightMm)}</strong> mm</dd>
          </div>
        )}
      </dl>

      {fea.delta && (
        <p className="ai-fea-delta num">
          <span>{phrase("Vs previous:")}</span>
          <span className={fea.minSafetyFactor >= fea.delta.prevSf ? "is-better" : "is-worse"}>
            SF {fmt(fea.delta.prevSf)} → {fmt(fea.minSafetyFactor)}
          </span>
          <span className={fea.maxVonMisesMpa <= fea.delta.prevStressMpa ? "is-better" : "is-worse"}>
            {fmt(fea.delta.prevStressMpa)} → {fmt(fea.maxVonMisesMpa)} MPa
          </span>
        </p>
      )}

      {!!fea.setupWarnings?.length && (
        <div className="ai-fea-warns" role="alert">
          {fea.setupWarnings.slice(0, 2).map((w, i) => (
            <p key={i}><AlertTriangle size={13} aria-hidden /><span>{w}</span></p>
          ))}
        </div>
      )}

      <div className="ai-fea-actions">
        {onOpen3d && (
          <Button size="sm" variant="secondary" icon={Activity} onClick={onOpen3d}>
            Open 3D heatmap & loads
          </Button>
        )}
        {fea.weakSpotMm && onFocusSpot && (
          <Button size="sm" variant="ghost" icon={Crosshair} onClick={() => onFocusSpot(fea.weakSpotMm!)}>
            {phrase("Focus weak spot")}
          </Button>
        )}
      </div>

      {zoomed && activeImg && (
        <Dialog
          open
          onOpenChange={(o) => !o && setZoomed(false)}
          title={fea.headline}
          description={[fea.partName, fea.material, `Min SF ${fmt(fea.minSafetyFactor)} · Max ${fmt(fea.maxVonMisesMpa)} MPa · Bend ${fmt(fea.maxDeflectionMm)} mm`].filter(Boolean).join(" · ")}
          size={800}
          footer={<Button variant="secondary" onClick={() => setZoomed(false)}>{phrase("Close")}</Button>}
        >
          <div className="ai-fea-tabs" role="tablist" aria-label={phrase("FEA heatmap field")}>
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`ai-fea-tab${tab === t.id ? " is-active" : ""}`}
                disabled={!previews?.[t.id]}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <img className="ai-pv-image" src={activeImg} alt={`${fea.headline} enlarged`} />
        </Dialog>
      )}
    </section>
  );
}
