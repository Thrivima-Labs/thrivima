/**
 * The Appearance dock panel: the opacity of the right-clicked (or selected)
 * instance or part, as a slider and a percentage, presets, which others it
 * applies to, and Reset. The slider saves when let go; a preset or the field
 * saves at once; Apply puts the opacity shown on everything Apply to reaches.
 */
import { phrase } from "../i18n";
import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { Button, NumberInput, RadioCards, Slider } from "../ui";
import { why } from "../partstudio/disabled";
import { OPACITY_PRESETS, pctLabel, type ApplyTo } from "./opacity";
import type { AppearanceApi } from "./useAppearance";
import "./appearance.css";

export default function AppearancePanel({ api }: { api: AppearanceApi }) {
  const { host, target } = api;
  const shownPct = Math.round(api.shown * 100);
  const [text, setText] = useState<string | null>(null);
  const [seenPct, setSeenPct] = useState(`${target?.id ?? ""}:${shownPct}`);
  const pctKey = `${target?.id ?? ""}:${shownPct}`;
  if (seenPct !== pctKey) {
    setSeenPct(pctKey);
    if (text !== null) setText(null);
  }
  if (!target) {
    return (
      <div className="ap-panel" data-appearance-panel>
        <p className="ap-note">{phrase("Right-click")} {host.noun === "instance" ? "an instance" : "a part"} and choose Appearance, or select one, to set how opaque it is drawn.</p>
      </div>
    );
  }
  const ro = host.readOnly ? "View only: you can't change this document." : null;
  const choices: { value: ApplyTo; label: string }[] = host.noun === "instance"
    ? [{ value: "this", label: "This instance" }, { value: "part", label: "Every instance of this part" }, { value: "visible", label: "All visible" }]
    : [{ value: "this", label: "This part" }, { value: "visible", label: "All visible parts" }];
  const reach = api.targets.length;
  const mixed = api.targets.some((id) => host.items.find((i) => i.id === id)?.opacity !== target.opacity);

  return (
    <div className="ap-panel" data-appearance-panel data-target={target.id} data-opacity={api.shown}>
      <p className="ap-target">
        <strong className="ui-truncate">{target.name}</strong>
        <span className="ap-note" data-appearance-state>{api.shown >= 1 ? "Opaque" : api.shown <= 0 ? "Hidden" : `${pctLabel(api.shown)} opaque`}</span>
      </p>
      <section className="ap-group" aria-label={phrase("Opacity")}>
        <div className="ap-opacity">
          <Slider aria-label={phrase("Opacity")} min={0} max={1} step={0.01} value={api.shown} disabled={!!ro}
            onValueChange={(v) => api.set(v, true)} onValueCommit={(v) => api.set(v)} />
          <NumberInput size={28} aria-label={phrase("Opacity (%)")} unit="%" min={0} max={100} step={5} value={text ?? String(shownPct)} {...why(ro)}
            onChange={(t) => setText(t)}
            onBlur={() => setText(null)}
            onCommit={(_t, v) => {
              setText(null);
              if (v != null && Number.isFinite(v)) api.set(Math.min(100, Math.max(0, v)) / 100);
            }} />
        </div>
        <div className="ap-presets" role="group" aria-label={phrase("Presets")}>
          {OPACITY_PRESETS.map((p) => (
            <Button key={p.label} size="sm" variant={Math.abs(api.shown - p.value) < 1e-6 ? "primary" : "secondary"} aria-pressed={Math.abs(api.shown - p.value) < 1e-6} {...why(ro)} onClick={() => api.set(p.value)}>
              {p.label}
            </Button>
          ))}
        </div>
      </section>
      <section className="ap-group" aria-label={phrase("Apply to")}>
        <RadioCards label="Apply to" options={choices} value={api.applyTo} onValueChange={(v) => api.setApplyTo(v)} />
        <div className="ap-row">
          <span className="ap-note">{reach === 1 ? `Just ${target.name}` : `${reach} ${host.noun === "instance" ? "instances" : "parts"}`}{mixed ? ", not all at this opacity yet" : ""}</span>
          <Button size="sm" variant="secondary" icon={Check} {...why(ro ?? (mixed ? null : "They are all at this opacity already."))} onClick={() => api.set(api.shown)}>{phrase("Apply")}</Button>
        </div>
      </section>
      <div className="ap-row">
        <Button size="sm" variant="ghost" icon={RotateCcw} {...why(ro ?? (api.targets.every((id) => (host.items.find((i) => i.id === id)?.opacity ?? 1) === 1) ? "Already opaque." : null))} onClick={() => api.set(null)}>{phrase("Reset")}</Button>
        <span className="ap-note">{phrase("Display only: exports, mass and interference are unchanged.")}</span>
      </div>
    </div>
  );
}
