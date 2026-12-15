/**
 * Material for the selected parts, or every part of a link at once: a
 * material from the standard list, an infill percentage for printed
 * plastics, or the mass of a bought part (a servo is not PLA). It is written
 * to each part's properties in its Component, so the BOM's masses, the
 * part's look and the robot export's masses and inertias all follow.
 * SolidWorks and Fusion set materials per body or component; neither knows
 * infill, which is what a printed robot's mass depends on.
 */
import { phrase } from "../../i18n";
import { Weight } from "lucide-react";
import { useState } from "react";
import { Button, Field, FloatingPanel, NumberInput, Select } from "../../ui";
import { offWhen } from "../offWhen";

// check-ui-allow glyph-icon: the multiplication sign of a count or a size, not an icon
const TIMES = "×";

/** One distinct part (all its instances share its material). */
export interface MaterialRow {
  key: string;
  name: string;
  count: number;
  material: string;
  /** g/cm³ as stored; null when unknown. */
  density: number | null;
  infill: number | null;
  /** mm³; null while unknown. */
  volume: number | null;
}

export type MaterialChoice = { kind: "material"; material: string; infill: number } | { kind: "bought"; grams: number };

export const PRINTED = new Set(["PLA", "PETG", "ABS", "Nylon PA12", "Polycarbonate"]);
const BOUGHT = "__bought";

export interface MaterialPanelProps {
  scope: string;
  rows: MaterialRow[];
  materials: string[];
  editReason: string | null;
  onApply: (choice: MaterialChoice) => void;
  onClose: () => void;
}

const grams = (r: MaterialRow) => (r.volume != null && r.density != null ? (r.volume / 1000) * r.density : null);

export function MaterialPanel(p: MaterialPanelProps) {
  const first = p.rows[0];
  const [material, setMaterial] = useState<string>(first?.material && p.materials.includes(first.material) ? first.material : "PLA");
  const [infill, setInfill] = useState<number>(first?.infill ?? 100);
  const [mass, setMass] = useState<number>(() => Math.round((first ? grams(first) ?? 50 : 50) * 10) / 10);
  const bought = material === BOUGHT;
  const printed = PRINTED.has(material);
  const noVolume = bought && p.rows.some((r) => !r.volume) ? "The parts' volumes are still being computed" : null;
  return (
    <FloatingPanel title={phrase("Material")} icon={Weight} persistKey="assembly.material" className="dt-material" width={340} onDone={p.onClose} onCancel={p.onClose}>
      <div className="dt-links-body">
        <p className="dt-links-note">{p.scope}</p>
        <Field label="Material">
          <Select size={28} aria-label={phrase("Material")} value={material} onValueChange={setMaterial}
            options={[...p.materials.map((m) => ({ value: m, label: m })), { value: BOUGHT, label: "Bought part (by its mass)" }]} />
        </Field>
        {printed && (
          <Field label="Infill (%)" hint="Share of the part that is solid, walls included: 100 is solid">
            <NumberInput size={28} aria-label={phrase("Infill")} value={infill} step={5} min={1} max={100} onChange={(_t, v) => v != null && setInfill(Math.max(1, Math.min(100, v)))} />
          </Field>
        )}
        {bought && (
          <Field label="Mass of each part" hint="From the datasheet: a Feetech STS3215 servo is 55 g">
            <NumberInput size={28} aria-label={phrase("Mass of each part")} value={mass} unit="g" step={1} min={0.001} onChange={(_t, v) => v != null && v > 0 && setMass(v)} />
          </Field>
        )}
        <Button variant="primary" {...offWhen(p.editReason ?? noVolume ?? (p.rows.length ? null : "Select parts or a link first"))}
          onClick={() => p.onApply(bought ? { kind: "bought", grams: mass } : { kind: "material", material, infill: printed ? infill : 100 })}>
          {phrase("Apply to")} {p.rows.length === 1 ? "this part" : `${p.rows.length} parts`}
        </Button>
        <div className="dt-material-parts">
        <table className="dt-urdf-table" aria-label={phrase("Parts and their materials")}>
          <thead><tr><th scope="col">{phrase("Part")}</th><th scope="col">{phrase("Material")}</th><th scope="col" className="num">{phrase("Mass")}</th></tr></thead>
          <tbody>
            {p.rows.map((r) => {
              const g = grams(r);
              return (
                <tr key={r.key} data-material-row={r.name}>
                  <td className="ui-truncate" title={r.name}>{r.name}{r.count > 1 ? ` ${TIMES}${r.count}` : ""}</td>
                  <td className="ui-truncate">{r.material ? `${r.material}${r.infill != null && r.infill < 100 ? ` ${r.infill} %` : ""}` : "None"}</td>
                  <td className="num">{g != null ? `${g.toFixed(g < 10 ? 2 : 1)} g` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
    </FloatingPanel>
  );
}
