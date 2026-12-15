/**
 * Cost: an instant estimate per part and process at several quantities, with
 * what drives each part's cost and the rates behind every number (ai-core
 * manufacture/quote.ts, the Assistant's estimate_cost).
 */
import { phrase } from "../../i18n";
import { estimateCosts, PROCESSES, type ManufactureDoc, type Process, type QuoteResult } from "@graphicad/ai-core/src/manufacture";
import { useMemo, useState } from "react";
import { Button, Field, Input, NumberInput, Select } from "../../ui";
import { Notes } from "./parts";

const LABEL: Record<Process, string> = { cnc_mill: "CNC milling", laser: "Laser cutting", waterjet: "Waterjet", plasma: "Plasma", fdm: "FDM printing", sls: "SLS printing" };
const AUTO = "auto";

/** "12.5 min" or "1.2 h". */
const time = (min: number) => (min >= 90 ? `${Math.round(min / 6) / 10} h` : `${Math.round(min * 10) / 10} min`);

function drivers(r: QuoteResult["rows"][number]): string {
  const d = r.drivers;
  const out = [`${time(d.machine_min)} machine`];
  if (d.cut_length_mm) out.push(`${Math.round(d.cut_length_mm)} mm cut, ${d.pierces} pierce${d.pierces === 1 ? "" : "s"}`);
  if (d.bends) out.push(`${d.bends} bend${d.bends === 1 ? "" : "s"}`);
  if (d.setups) out.push(`${d.setups} setup${d.setups === 1 ? "" : "s"}`);
  if (d.removed_cm3) out.push(`${d.removed_cm3} cm³ removed`);
  out.push(`${d.material_kg} kg stock`);
  return out.join(" · ");
}

export function CostSection({ doc }: { doc: ManufactureDoc }) {
  const [process, setProcess] = useState<string>(AUTO);
  const [qtys, setQtys] = useState("1, 10, 100");
  const [builds, setBuilds] = useState(1);
  const [margin, setMargin] = useState(0);
  const [run, setRun] = useState(0);
  const quantities = useMemo(() => [...new Set(qtys.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n >= 1).map(Math.round))].slice(0, 6), [qtys]);
  const r = useMemo(
    () => (run ? estimateCosts(doc, { quantities, builds, ...(process !== AUTO ? { process: process as Process } : {}), rates: { margin_pct: margin } }) : null),
    // Recomputed when Estimate is pressed, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run, doc],
  );
  const cur = r?.currency ?? "USD";
  const fmt = (v: number) => `${cur === "USD" ? "$" : `${cur} `}${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <div className="mfg-section" data-testid="mfg-cost">
      <p className="mfg-lead">What the parts would cost to make and how long it would take: sheet parts cut by laser, waterjet or plasma, solids milled or printed. Every rate is listed below the table; the Assistant's estimate_cost takes your own.</p>
      <div className="mfg-form">
        <Field label="Process" orientation="horizontal">
          <Select size={28} aria-label={phrase("Process")} value={process} onValueChange={setProcess} options={[{ value: AUTO, label: "Best per part" }, ...PROCESSES.map((p) => ({ value: p, label: LABEL[p] }))]} />
        </Field>
        <Field label="Quantities" orientation="horizontal" hint="Comma-separated">
          <Input size={28} aria-label={phrase("Quantities")} value={qtys} onChange={(e) => setQtys(e.target.value)} />
        </Field>
        <Field label="Builds" orientation="horizontal"><NumberInput size={28} value={builds} min={1} integer onChange={(_, v) => v != null && setBuilds(v)} aria-label={phrase("Builds")} /></Field>
        <Field label="Margin (%)" orientation="horizontal"><NumberInput size={28} value={margin} min={0} max={500} unit="%" onChange={(_, v) => v != null && setMargin(v)} aria-label={phrase("Margin")} /></Field>
      </div>
      <div className="mfg-bar">
        <Button variant="primary" size="md" onClick={() => setRun((n) => n + 1)} disabled={!quantities.length} disabledReason="Enter at least one quantity" data-testid="mfg-cost-run">{phrase("Estimate")}</Button>
      </div>
      {r && (
        <>
          {r.totals.length > 0 && (
            <p className="mfg-total" data-testid="mfg-cost-summary">
              {r.totals.map((t) => `${t.builds} build${t.builds === 1 ? "" : "s"}: ${fmt(t.cost)} in ${t.lead_days} days`).join(" · ")}
            </p>
          )}
          {r.rows.length > 0 && (
            <div className="mfg-table-wrap">
              <table className="mfg-table">
                <thead>
                  <tr>
                    <th>{phrase("Part")}</th><th>{phrase("Process")}</th><th className="num">{phrase("Per build")}</th>
                    {r.rows[0].breaks.map((b) => <th key={b.quantity} className="num">{b.quantity} pcs, each</th>)}
                    <th className="num">{phrase("Lead")}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((row) => (
                    <tr key={row.key} data-testid="mfg-cost-row" data-process={row.process}>
                      <td>
                        {row.part} <span className="mfg-muted">{row.material}</span>
                        <div className="mfg-muted">{drivers(row)}</div>
                        {row.notes.map((n) => <div key={n} className="mfg-warn mfg-flag">{n}</div>)}
                      </td>
                      <td>{LABEL[row.process]}</td>
                      <td className="num">{row.per_build}</td>
                      {row.breaks.map((b) => (
                        <td key={b.quantity} className="num" title={`Material ${fmt(b.split.material)}, machine ${fmt(b.split.machine)}, setup ${fmt(b.split.setup)}${b.split.programming ? `, programming ${fmt(b.split.programming)}` : ""}${b.split.bending ? `, bending ${fmt(b.split.bending)}` : ""}`}>
                          {fmt(b.unit)}
                        </td>
                      ))}
                      <td className="num">{row.breaks.at(-1)?.lead_days} d</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <details className="mfg-skipped">
            <summary>{phrase("Rates behind these numbers")}</summary>
            <ul>
              <li>{phrase("Machine per hour:")} {PROCESSES.map((p) => `${LABEL[p]} ${fmt(r.rates.machine_per_h[p])}`).join(", ")}</li>
              <li>{phrase("Setup per job:")} {PROCESSES.map((p) => `${LABEL[p]} ${r.rates.setup_h[p]} h`).join(", ")} (milling: per setup); CAM programming {r.rates.cam_programming_h} h per part</li>
              <li>{phrase("Stock per kg:")} {Object.entries(r.rates.material_per_kg).map(([k, v]) => `${k} ${fmt(v)}`).join(", ")}; sheet yield {Math.round(r.rates.sheet_yield * 100)} %</li>
              <li>{phrase("Press brake:")} {r.rates.brake_min_per_bend} min per bend, {r.rates.brake_setup_h} h setup, {fmt(r.rates.brake_per_h)} per hour; margin {r.rates.margin_pct} %</li>
            </ul>
          </details>
          <Notes warnings={r.warnings} skipped={r.skipped.map((s) => ({ studio: "", name: s.part, reason: s.reason }))} />
        </>
      )}
    </div>
  );
}
