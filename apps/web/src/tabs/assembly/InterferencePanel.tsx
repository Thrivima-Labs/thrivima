/**
 * Interference (F24): clashing pairs of the whole assembly or of a selection,
 * worst first, with their overlap. Clicking a pair highlights both parts and
 * frames them; the view tints every clashing part while the panel is open.
 * "Check while driving" re-runs it as joints move. Every CAD tool the test
 * designer knew has this (SolidWorks' Interference Detection, Fusion's
 * Interference); this one is live while driving.
 */
import { phrase } from "../../i18n";
import { CircleCheck, Crosshair, RefreshCw, ShieldAlert } from "lucide-react";
import { Button, Checkbox, FloatingPanel, Spinner, formatVolume } from "../../ui";
import type { Clash } from "../../kernel/interference";
import { offWhen } from "../offWhen";

export interface InterferencePanelProps {
  scope: "all" | "selection";
  scopeText: string;
  busy: boolean;
  error: string | null;
  clashes: Clash[] | null;
  ms: number | null;
  nameOf: (id: string) => string;
  selectedPair: number | null;
  live: boolean;
  units: "mm" | "in";
  onLive: (on: boolean) => void;
  /** Pairs set aside as expected (a servo's gear modelled inside its case), and how to set the shown ones aside or bring them back. */
  ignored: number;
  onIgnoreShown: () => void;
  onShowIgnored: () => void;
  onRun: () => void;
  onPick: (k: number) => void;
  onClose: () => void;
}

const fmtVol = (mm3: number, units: "mm" | "in") => formatVolume(mm3, units);

export function InterferencePanel(p: InterferencePanelProps) {
  return (
    <FloatingPanel title={phrase("Interference")} icon={ShieldAlert} persistKey="assembly.interference" className="dt-interference" width={340}
      onDone={p.onClose} onCancel={p.onClose}>
      <div className="dt-links-body">
        <div className="dt-interference-head">
          <span className="dt-grow dt-links-note">{p.scopeText}</span>
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={p.onRun} {...offWhen(p.busy ? "Checking…" : null)}>{phrase("Check again")}</Button>
        </div>
        <Checkbox checked={p.live} onCheckedChange={p.onLive} label="Check while driving" description="Re-checks as joints and dragged parts move" />
        {p.busy && <p className="dt-links-note" role="status"><Spinner size={16} /> {phrase("Checking")} {p.scope === "all" ? "every pair of parts" : "the selected parts"}…</p>}
        {p.error && <p className="dt-links-note dt-links-error" role="alert">{p.error}</p>}
        {p.clashes && !p.busy && (
          p.clashes.length ? (
            <ul className="list dt-list dt-clash-list" aria-label={phrase("Clashing pairs")} data-clashes={p.clashes.length}>
              {p.clashes.map((c, k) => (
                <li key={`${c.a}|${c.b}`} className={`list-row dt-row dt-clash${p.selectedPair === k ? " is-selected" : ""}`} data-clash={`${c.a}|${c.b}`}>
                  <button type="button" className="dt-row-main dt-mate-row" onClick={() => p.onPick(k)} aria-current={p.selectedPair === k ? "true" : undefined}>
                    <Crosshair size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                    <span className="dt-mate-text">
                      <span className="ui-truncate dt-mate-name">{p.nameOf(c.a)} ↔ {p.nameOf(c.b)}</span>
                      <span className="ui-truncate dt-mate-parts">{phrase("Overlap")} {fmtVol(c.volume_estimate, p.units)} · {c.penetration_depth.toFixed(2)} mm deep</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dt-links-note dt-clash-none" role="status"><CircleCheck size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> {phrase("No clashes. Touching faces do not count.")}</p>
          )
        )}
        {p.clashes && !p.busy && (p.clashes.length > 0 || p.ignored > 0) && (
          <div className="dt-interference-head">
            {p.clashes.length > 0 && (
              <Button size="sm" variant="ghost" onClick={p.onIgnoreShown} title={phrase("Sets these pairs aside for this session: overlaps that are in the model on purpose, such as a servo's gear inside its case")}>
                {phrase("Ignore these")} {p.clashes.length}
              </Button>
            )}
            {p.ignored > 0 && <Button size="sm" variant="ghost" onClick={p.onShowIgnored}>{phrase("Show")} {p.ignored} ignored</Button>}
          </div>
        )}
        {p.clashes && p.ms != null && !p.busy && <p className="dt-links-note">{phrase("Checked in")} {(p.ms / 1000).toFixed(2)} s.</p>}
      </div>
    </FloatingPanel>
  );
}
