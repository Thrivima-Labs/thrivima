/**
 * What a Spring or Coil computes, under its dialog's fields (R7-E): the
 * kernel's numbers from the feature status (`data.spring`, `data.coil`), the
 * same ones `add_spring`'s result and `spring_properties` give an agent.
 * Modelled on SolidWorks' spring calculator readouts and Fusion's coil
 * dimensions. Stays in place (a skeleton line) while the preview rebuilds.
 */
import { phrase } from "../../i18n";
import "./formReadout.css";

type Num = number | undefined;
interface SpringData {
  type?: string;
  rate_n_per_mm?: number;
  rate_nmm_per_deg?: number;
  index?: number;
  pitch_mm?: number;
  total_coils?: number;
  solid_height_mm?: number;
  max_deflection_mm?: number;
  force_at_solid_n?: number;
  stress_at_solid_mpa?: number;
  allowable_stress_mpa?: number;
  outer_diameter_mm?: number;
  mass_g?: number;
}
interface CoilData {
  turns?: number;
  pitch_mm?: number;
  height_mm?: number;
}

const n = (v: Num, digits = 3) => (v == null || !Number.isFinite(v) ? "—" : String(Math.round(v * 10 ** digits) / 10 ** digits));

export function FormReadout({ kind, data, updating }: { kind: string; data: Record<string, unknown> | undefined; updating: boolean }) {
  const L = (v: Num) => (v == null ? "—" : `${n(v)} mm`);
  const rows: [string, string, boolean?][] = [];
  if (kind === "spring") {
    const s = (data?.spring ?? {}) as SpringData;
    const over = s.stress_at_solid_mpa != null && s.allowable_stress_mpa != null && s.stress_at_solid_mpa > s.allowable_stress_mpa;
    rows.push(s.type === "torsion" ? ["Rate", `${n(s.rate_nmm_per_deg)} N·mm/°`] : ["Rate", `${n(s.rate_n_per_mm)} N/mm`]);
    rows.push(["Spring index", n(s.index, 2)], ["Pitch", L(s.pitch_mm)], ["Total coils", n(s.total_coils, 2)], ["Solid height", L(s.solid_height_mm)], ["Outside Ø", L(s.outer_diameter_mm)]);
    if (s.type === "compression" || s.type == null) {
      rows.push(["Travel to solid", L(s.max_deflection_mm)], ["Force at solid", `${n(s.force_at_solid_n, 1)} N`]);
      rows.push(["Stress at solid", `${n(s.stress_at_solid_mpa, 0)} of ${n(s.allowable_stress_mpa, 0)} MPa`, over]);
    }
    if (s.mass_g != null) rows.push(["Mass", `${n(s.mass_g, 2)} g`]);
  } else {
    const c = (data?.coil ?? {}) as CoilData;
    rows.push(["Revolutions", n(c.turns, 3)], ["Pitch", L(c.pitch_mm)], ["Height", L(c.height_mm)]);
  }
  return (
    <section className="ps-form-readout" aria-label={kind === "spring" ? "Spring properties" : "Coil size"} aria-busy={updating}>
      <h3 className="ps-form-readout-title">{kind === "spring" ? "Spring properties" : "Coil size"}</h3>
      <dl>
        {rows.map(([k, v, warn]) => (
          <div key={k} className={warn ? "is-warning" : undefined}>
            <dt>{k}</dt>
            <dd className="num">{data ? v : "—"}</dd>
          </div>
        ))}
      </dl>
      {!data && <p className="ps-form-readout-note">{phrase("The numbers show once the preview has built.")}</p>}
    </section>
  );
}
