/**
 * Floating review panel for Assembly Auto-Mate (autoMate.ts): shows ranked,
 * solver-verified mate proposals with per-row mate type override, scope & gap
 * controls, live 3D face highlighting on hover, and single-click batch apply.
 */
import { phrase } from "../../i18n";
import { CheckCircle2, RefreshCw, Scan, Sparkles, Wand2 } from "lucide-react";
import { Badge, Checkbox, FloatingPanel, IconButton, Select, Segmented } from "../../ui";
import { MATE_KINDS, mateKindInfo, type MateKind } from "./model";
import type { AutoMateProposal } from "./autoMate";

export interface AutoMatePanelProps {
  proposals: readonly AutoMateProposal[];
  accepted: ReadonlySet<string>;
  kindOverrides: Readonly<Record<string, MateKind>>;
  scope: "selected" | "all";
  canScopeSelected: boolean;
  maxGapMm: number;
  asBuilt: boolean;
  previewId: string | null;
  readOnly: boolean;
  onScope: (s: "selected" | "all") => void;
  onMaxGap: (mm: number) => void;
  onAsBuilt: (on: boolean) => void;
  onRefresh: () => void;
  onToggle: (id: string) => void;
  onKindChange: (id: string, kind: MateKind) => void;
  onHover: (id: string | null) => void;
  onPreview: (id: string | null) => void;
  onZoom: (id: string) => void;
  onDone: () => void;
  onCancel: () => void;
}

const QUICK_KINDS: MateKind[] = ["fastened", "revolute", "cylindrical", "slider", "planar", "ball", "concentric"];

export function AutoMatePanel(p: AutoMatePanelProps) {
  const count = [...p.accepted].filter((id) => p.proposals.some((x) => x.id === id)).length;
  const kindOptions = QUICK_KINDS.map((k) => ({ value: k, label: mateKindInfo(k).label }));

  return (
    <FloatingPanel
      title={phrase("Auto-mate")}
      icon={Wand2}
      persistKey="assembly.automate"
      className="dt-automate-panel"
      width={380}
      onDone={p.onDone}
      onCancel={p.onCancel}
      doneDisabledReason={p.readOnly ? "View only" : count ? undefined : "Select at least one proposed mate"}
    >
      <div className="dt-automate-body">
        <div className="dt-automate-controls">
          {p.canScopeSelected && (
            <Segmented
              size={24}
              aria-label={phrase("Auto-mate scope")}
              value={p.scope}
              onValueChange={(v) => p.onScope(v === "selected" ? "selected" : "all")}
              options={[
                { value: "selected", label: "Selected" },
                { value: "all", label: "Whole assembly" },
              ]}
            />
          )}
          <Select
            size={24}
            aria-label={phrase("Snap tolerance")}
            value={String(p.maxGapMm)}
            onValueChange={(v) => p.onMaxGap(Number(v))}
            options={[
              { value: "0.5", label: "Touching (0.5 mm)" },
              { value: "15", label: "Nearby (15 mm)" },
              { value: "60", label: "Wide (60 mm)" },
            ]}
          />
          <IconButton size={24} icon={RefreshCw} label="Re-scan geometry" onClick={p.onRefresh} />
        </div>
        <Checkbox
          checked={p.asBuilt}
          onCheckedChange={p.onAsBuilt}
          label="Keep parts where they are (as-built)"
          description="Attach joints at current positions without sliding parts together"
        />

        {p.proposals.length === 0 ? (
          <p className="dt-links-note" role="status">
            {phrase("No unmated coaxial cylinders, guide rails, or facing planes found within")} {p.maxGapMm} mm. Try widening the tolerance or moving parts closer.
          </p>
        ) : (
          <>
            <p className="dt-links-note">
              {phrase("Found")} <strong>{p.proposals.length}</strong> candidate {p.proposals.length === 1 ? "mate" : "mates"} (hover to highlight faces; all accepted mates apply as one undo step).
            </p>
            <ul className="list dt-list dt-automate-list" aria-label={phrase("Proposed mates")}>
              {p.proposals.map((m) => {
                const effKind = p.kindOverrides[m.id] ?? m.kind;
                const checked = p.accepted.has(m.id);
                const previewing = p.previewId === m.id;
                const info = mateKindInfo(effKind);
                const allOpts = QUICK_KINDS.includes(effKind)
                  ? kindOptions
                  : [...kindOptions, { value: effKind, label: MATE_KINDS.find((k) => k.id === effKind)?.label ?? info.label }];
                return (
                  <li
                    key={m.id}
                    className={`dt-automate-row${previewing ? " is-previewing" : ""}`}
                    onMouseEnter={() => p.onHover(m.id)}
                    onMouseLeave={() => p.onHover(null)}
                  >
                    <div className="dt-automate-row-top">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => p.onToggle(m.id)}
                        className="dt-grow"
                        label={`${m.a.instanceName} ↔ ${m.b.instanceName}`}
                      />
                      <Badge size="sm" tone={m.confidence === "high" ? "success" : "neutral"} icon={m.solverStatus === "ok" ? CheckCircle2 : Sparkles}>
                        {m.relaxedFrom ? "Relaxed" : m.confidence === "high" ? "High" : "Medium"}
                      </Badge>
                    </div>
                    <p className="dt-automate-reason">{m.reason}</p>
                    <div className="dt-automate-row-actions">
                      <Select
                        size={24}
                        aria-label={`Mate type for ${m.a.instanceName} and ${m.b.instanceName}`}
                        value={effKind}
                        disabled={p.readOnly}
                        onValueChange={(v) => p.onKindChange(m.id, v as MateKind)}
                        options={allOpts}
                      />
                      <button
                        type="button"
                        className={`dt-automate-preview-btn${previewing ? " is-on" : ""}`}
                        onClick={() => p.onPreview(previewing ? null : m.id)}
                      >
                        {previewing ? "Reset pose" : "Preview"}
                      </button>
                      <IconButton size={24} icon={Scan} label={`Zoom to ${m.a.instanceName} and ${m.b.instanceName}`} onClick={() => p.onZoom(m.id)} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </FloatingPanel>
  );
}
