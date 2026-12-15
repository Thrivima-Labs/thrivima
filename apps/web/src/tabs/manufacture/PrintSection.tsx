import { phrase } from "../../i18n";
import { FILAMENTS, PRINTERS, printCheck, type ManufactureDoc, type PrintResult } from "@graphicad/ai-core/src/manufacture";
import { useState } from "react";
import { Button, Field, NumberInput, Select } from "../../ui";
import { dims, Notes } from "./parts";

const CUSTOM = "custom";

export function PrintSection({ doc }: { doc: ManufactureDoc }) {
  const [printer, setPrinter] = useState("mk4");
  const [bed, setBed] = useState<[number, number, number]>([250, 210, 220]);
  const [nozzle, setNozzle] = useState(0.4);
  const [infill, setInfill] = useState(20);
  const [perimeters, setPerimeters] = useState(2);
  const [material, setMaterial] = useState("PLA");
  const [maxOver, setMaxOver] = useState(5);
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<PrintResult | null>(null);
  const pick = (id: string) => {
    setPrinter(id);
    const p = PRINTERS.find((x) => x.id === id);
    if (p) (setBed(p.bed), setNozzle(p.nozzle));
  };
  const run = () => {
    setBusy(true);
    setTimeout(() => {
      try {
        const preset = PRINTERS.find((p) => p.id === printer);
        setR(printCheck(doc, { ...(preset ? { printer } : {}), bed, nozzle, infill, perimeters, material, max_overhang_pct: maxOver }));
      } finally {
        setBusy(false);
      }
    }, 30);
  };
  return (
    <div className="mfg-section" data-testid="mfg-print">
      <p className="mfg-lead">{phrase("Checks every solid body against the printer: fits the bed (any turn about the vertical), the way up with the least overhang, and a mass estimate from volume and infill.")}</p>
      <div className="mfg-form">
        <Field label="Printer" orientation="horizontal">
          <Select size={28} aria-label={phrase("Printer")} value={printer} onValueChange={pick} options={[...PRINTERS.map((p) => ({ value: p.id, label: `${p.name} (${dims(p.bed)})` })), { value: CUSTOM, label: "Custom" }]} />
        </Field>
        {(["X", "Y", "Z"] as const).map((a, i) => (
          <Field key={a} label={`Bed ${a} (mm)`} orientation="horizontal"><NumberInput size={28} value={bed[i]} min={10} unit="mm" onChange={(_, v) => v != null && (setPrinter(CUSTOM), setBed((b) => b.map((x, k) => (k === i ? v : x)) as [number, number, number]))} aria-label={`Bed ${a}`} /></Field>
        ))}
        <Field label="Nozzle (mm)" orientation="horizontal"><NumberInput size={28} value={nozzle} min={0.1} max={2} unit="mm" onChange={(_, v) => v != null && (setPrinter(CUSTOM), setNozzle(v))} aria-label={phrase("Nozzle")} /></Field>
        <Field label="Infill (%)" orientation="horizontal"><NumberInput size={28} value={infill} min={0} max={100} unit="%" onChange={(_, v) => v != null && setInfill(v)} aria-label={phrase("Infill")} /></Field>
        <Field label="Perimeters" orientation="horizontal"><NumberInput size={28} value={perimeters} min={1} max={20} integer onChange={(_, v) => v != null && setPerimeters(v)} aria-label={phrase("Perimeters")} /></Field>
        <Field label="Filament" orientation="horizontal"><Select size={28} aria-label={phrase("Filament")} value={material} onValueChange={setMaterial} options={Object.keys(FILAMENTS).map((m) => ({ value: m, label: `${m} (${FILAMENTS[m]} g/cm³)` }))} /></Field>
        <Field label="Flag overhang above (%)" orientation="horizontal"><NumberInput size={28} value={maxOver} min={0} max={100} unit="%" onChange={(_, v) => v != null && setMaxOver(v)} aria-label={phrase("Flag overhang above")} /></Field>
      </div>
      <div className="mfg-bar">
        <Button variant="primary" size="md" onClick={run} loading={busy} data-testid="mfg-print-run">{busy ? "Checking…" : "Check"}</Button>
      </div>
      {r && (
        <>
          <p className="mfg-total" data-testid="mfg-print-summary" data-fit={r.totals.fit} data-parts={r.totals.parts} data-flagged={r.totals.flagged}>
            {r.printer.name}: {r.totals.fit} of {r.totals.parts} fit, {r.totals.flagged} flagged, {r.totals.mass_g} g in all
          </p>
          {r.parts.length > 0 && (
            <div className="mfg-table-wrap">
              <table className="mfg-table">
                <thead><tr><th>{phrase("Part")}</th><th>{phrase("Fits")}</th><th>{phrase("Print it")}</th><th className="num">{phrase("Size (mm)")}</th><th className="num">{phrase("Overhang")}</th><th className="num">{phrase("Mass (g)")}</th></tr></thead>
                <tbody>
                  {r.parts.map((p) => (
                    <tr key={`${p.studio}/${p.id}`} data-testid="mfg-print-row" data-fits={p.fits}>
                      <td>{p.name}{p.flags.map((f) => <div key={f} className="mfg-warn mfg-flag">{f}</div>)}</td>
                      <td>{p.fits ? "Yes" : <span className="mfg-warn">{phrase("No")}</span>}</td>
                      <td>{p.orientation.label}{p.orientation.rotate_z ? `, turned ${p.orientation.rotate_z}°` : ""}</td>
                      <td className="num">{dims(p.orientation.size)}</td>
                      <td className="num">{p.orientation.overhang_pct} %</td>
                      <td className="num">{p.mass_g}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Notes warnings={r.warnings} skipped={r.skipped} />
        </>
      )}
    </div>
  );
}
