/**
 * The body of a Mass properties panel, shared by the Component and the
 * Assembly: totals, centre of mass and where it is, the inertia tensor about
 * it, principal moments with their axes and radii of gyration, the
 * stability check and the per-part (or per-instance) table with each one's
 * share of the mass. Every number comes from one MassReport (report.ts), the
 * same JSON the MCP tool returns.
 */
import { phrase } from "../i18n";
import type { ReactNode } from "react";
import { FileJson } from "lucide-react";
import { formatLength, formatMass, formatVolume, IconButton, NumberInput, Table, Toggle, type LengthUnit } from "../ui";
import { roundedReport, type MassReport } from "./report";
import "./massprops.css";

const DIRS = ["+X", "-X", "+Y", "-Y"] as const;

/** g·mm² as a number of kg·mm², four significant digits (the unit goes in the heading). */
export function inertiaNumber(gmm2: number): string {
  if (!Number.isFinite(gmm2)) return "—";
  const v = gmm2 / 1000;
  const a = Math.abs(v);
  return a < 1e-12 ? "0" : a >= 1e6 || a < 1e-3 ? v.toExponential(3) : String(Number(v.toPrecision(4)));
}

/** g·mm² as kg·mm², four significant digits. */
export function formatInertia(gmm2: number): string {
  return Number.isFinite(gmm2) ? `${inertiaNumber(gmm2)} kg·mm²` : "—";
}

/** The app's one volume format (ui/format `formatVolume`): a small volume never reads as 0. */
export function formatVolumeOf(mm3: number, units: LengthUnit): string {
  return formatVolume(mm3, units);
}

export function formatAreaOf(mm2: number, units: LengthUnit): string {
  return units === "in" ? `${(mm2 / 645.16).toFixed(3)} in²` : mm2 >= 100 ? `${(mm2 / 100).toFixed(2)} cm²` : `${mm2.toFixed(1)} mm²`;
}

/** The panel header's JSON download: the report as the MCP tool `mass_properties` returns it. */
export function DownloadMassJson({ report, name }: { report: MassReport | null; name: string }) {
  const save = () => {
    if (!report) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(roundedReport(report), null, 2)], { type: "application/json" }));
    a.download = `${name.replace(/[^\w-]+/g, "_") || "mass"}-mass-properties.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return report?.count
    ? <IconButton size={24} label="Download as JSON" description="Mass, centre of mass, inertia, principal moments and stability, as the MCP tool returns them" icon={FileJson} onClick={save} />
    : <IconButton size={24} label="Download as JSON" icon={FileJson} disabled disabledReason="Nothing to save." />;
}

interface Props {
  report: MassReport;
  units: LengthUnit;
  /** The first line: what is weighed. */
  scope: ReactNode;
  /** "Part" or "Instance": the table's first column. */
  itemLabel: string;
  showMarker: boolean;
  onShowMarker(on: boolean): void;
  /** Given: each row's density is editable (g/cm³; null clears the override). */
  onDensity?: (id: string, density: number | null) => void;
  /** What sets a material here ("Right-click a part and choose Properties."). */
  materialHint: string;
  /** The face the distance is measured to, for people. */
  faceName?: (ref: string) => string;
  /** What the stability check stands on, and a way to change it. */
  supportControl?: ReactNode;
  volume?: (mm3: number) => string;
  area?: (mm2: number) => string;
}

export function MassReportView({ report: r, units, scope, itemLabel, showMarker, onShowMarker, onDensity, materialHint, faceName, supportControl, volume, area }: Props) {
  const L = (mm: number) => formatLength(mm, units);
  const V = volume ?? ((v: number) => formatVolumeOf(v, units));
  const A = area ?? ((a: number) => formatAreaOf(a, units));
  const com = r.com_mm;
  const single = r.parts.length === 1 ? r.parts[0] : null;
  const s = r.stability;
  return (
    <div className="mp">
      <p className="mp-scope">{scope}</p>
      <dl className="mp-totals">
        <div><dt>{phrase("Mass")}</dt><dd className="num" data-mass-g={r.mass_g ?? ""}>{r.mass_g != null ? formatMass(r.mass_g) : "—"}{r.partial && <span className="mp-partial"> {phrase("partial")}</span>}</dd></div>
        <div><dt>{phrase("Volume")}</dt><dd className="num" data-volume-mm3={r.volume_mm3}>{V(r.volume_mm3)}</dd></div>
        <div><dt>{phrase("Surface area")}</dt><dd className="num">{A(r.area_mm2)}</dd></div>
        <div>
          <dt>{phrase("Density")}</dt>
          <dd className="num">
            {single && onDensity ? (
              <NumberInput
                size={24} aria-label={`Density of ${single.name}`} suffix="g/cm³" min={0} step={0.01} precision={4}
                value={single.density_g_cm3 ?? ""} placeholder="none"
                onChange={() => undefined} onCommit={(_t, v) => onDensity(single.id, v != null && v > 0 ? v : null)}
              />
            ) : r.mass_g != null && r.volume_mm3 > 0 && !r.partial ? `${((r.mass_g / r.volume_mm3) * 1000).toFixed(3)} g/cm³` : "—"}
          </dd>
        </div>
        <div className="mp-wide">
          <dt>{phrase("Centre of mass")}{r.com_basis === "volume" ? " (one density assumed)" : ""}</dt>
          <dd className="num mp-xyz" data-com-mm={com ? com.join(",") : ""}>{com ? <><span>X {L(com[0])}</span><span>Y {L(com[1])}</span><span>Z {L(com[2])}</span></> : "—"}</dd>
        </div>
      </dl>
      <Toggle size="sm" checked={showMarker} onCheckedChange={onShowMarker} label="Show centre of gravity" description="A marker with the principal axes in the view" disabled={!com} />
      {(r.unweighed > 0 || r.mesh_bodies > 0) && (
        <p className="mp-note" role="note">
          {r.unweighed > 0 && (r.weighed === 0
            ? `No ${itemLabel.toLowerCase()} has a material, so there is no mass or inertia. ${materialHint}`
            : `${r.unweighed} of ${r.count} ${itemLabel.toLowerCase()}s have no material: the mass, centre of mass and inertia leave them out (partial totals). ${materialHint}`)}
          {r.mesh_bodies > 0 && ` ${r.mesh_bodies} measured on the display mesh, not the exact geometry.`}
        </p>
      )}
      {r.dimensions && (
        <section className="mp-section" aria-label={phrase("Where the centre of mass is")}>
          <h3 className="mp-h">{phrase("Where it is")}</h3>
          <dl className="mp-rows">
            <div><dt>{phrase("To the origin")}</dt><dd className="num">{L(r.dimensions.com_to_origin_mm)}</dd></div>
            {r.dimensions.largest_face && (
              <div><dt>{phrase("To the largest face")}{faceName ? ` (${faceName(r.dimensions.largest_face.ref)})` : ""}</dt><dd className="num">{L(r.dimensions.largest_face.distance_mm)}</dd></div>
            )}
          </dl>
        </section>
      )}
      {r.inertia_g_mm2 && (
        <section className="mp-section" aria-label={phrase("Inertia about the centre of mass")}>
          <h3 className="mp-h">{phrase("Inertia about the centre of mass")} <span className="mp-unit">kg·mm²</span></h3>
          <Table flush className="mp-tensor" aria-label={phrase("Inertia tensor")}>
            <thead><tr><th scope="col" /><th scope="col" className="num">X</th><th scope="col" className="num">Y</th><th scope="col" className="num">Z</th></tr></thead>
            <tbody>
              {[0, 1, 2].map((i) => (
                <tr key={i}>
                  <th scope="row">{["Ix·", "Iy·", "Iz·"][i]}</th>
                  {[0, 1, 2].map((j) => <td key={j} className="num">{inertiaNumber(r.inertia_g_mm2![i * 3 + j])}</td>)}
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="mp-fine">{phrase("Products are negated (Ixy = −∫xy dm), the convention of URDF and most CAD.")}</p>
        </section>
      )}
      {r.principal && (
        <section className="mp-section" aria-label={phrase("Principal moments")}>
          <h3 className="mp-h">{phrase("Principal moments")} <span className="mp-unit">kg·mm²</span></h3>
          <Table flush className="mp-principal" aria-label={phrase("Principal moments and axes")}>
            <thead><tr><th scope="col" /><th scope="col" className="num">{phrase("Moment")}</th><th scope="col">{phrase("Axis")}</th></tr></thead>
            <tbody>
              {[0, 1, 2].map((k) => (
                <tr key={k}>
                  <th scope="row"><span className={`mp-axis mp-axis-${k}`} aria-hidden />I{k + 1}</th>
                  <td className="num">{inertiaNumber(r.principal!.moments_g_mm2[k])}</td>
                  <td className="num mp-axisvec">({r.principal!.axes[k].map((v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3)).join(", ")})</td>
                </tr>
              ))}
            </tbody>
          </Table>
          {r.gyration_mm && (
            <dl className="mp-rows">
              <div><dt>{phrase("Gyration radii")}</dt><dd className="num" data-gyration-mm={r.gyration_mm.join(",")}>{r.gyration_mm.map((k) => L(k)).join(" · ")}</dd></div>
            </dl>
          )}
        </section>
      )}
      {(s || supportControl) && (
        <section className="mp-section" aria-label={phrase("Stability")}>
          <h3 className="mp-h">{phrase("Stability")}</h3>
          {supportControl}
          {s && (
            <div className={`mp-stability ${!s.ok || !s.inside ? "is-bad" : s.tip_angle_deg < 10 ? "is-low" : "is-good"}`} data-tip-angle={s.ok ? s.tip_angle_deg : ""} data-margin-mm={s.ok ? s.margin_mm : ""} role="status">
              {!s.ok ? (
                <p className="mp-stab-line">{s.problem}</p>
              ) : (
                <>
                  <p className="mp-stab-line">
                    {s.inside
                      ? <>{phrase("Tips over at")} <strong className="num">{s.tip_angle_deg.toFixed(1)}°</strong>: {L(s.margin_mm)} from the nearest support edge, centre of mass {L(s.com_height_mm)} up.</>
                      : <>{phrase("Tips over as it stands: the centre of mass is")} {L(-s.margin_mm)} outside the supports.</>}
                  </p>
                  {s.inside && (
                    <dl className="mp-dirs">
                      {DIRS.map((d) => (
                        <div key={d}><dt>{d}</dt><dd className="num">{s.directional_margin_mm[d] != null ? `${L(s.directional_margin_mm[d]!)} · ${s.directional_tip_angle_deg[d]!.toFixed(1)}°` : "—"}</dd></div>
                      ))}
                    </dl>
                  )}
                  <p className="mp-fine">{s.support_points} support points on the ground plane; static, no accelerations.</p>
                </>
              )}
            </div>
          )}
        </section>
      )}
      {r.parts.length > 1 && (
        <Table flush className="mp-table" aria-label={`Mass properties by ${itemLabel.toLowerCase()}`}>
          <thead>
            <tr>
              <th scope="col">{itemLabel}</th>
              <th scope="col" className="num">{phrase("Density")}</th>
              <th scope="col" className="num">{phrase("Mass")}</th>
              <th scope="col" className="num">%</th>
            </tr>
          </thead>
          <tbody>
            {r.parts.map((p) => (
              <tr key={p.id} data-part={p.id}>
                <th scope="row">
                  <span className="mp-part">
                    <span className="ui-truncate">{p.name}</span>
                    {p.material && <span className="mp-material ui-truncate">{p.material}</span>}
                  </span>
                </th>
                <td className="num">
                  {onDensity ? (
                    <NumberInput
                      size={24} aria-label={`Density of ${p.name}`} min={0} step={0.01} precision={4} className="mp-density"
                      value={p.density_g_cm3 ?? ""} placeholder="—"
                      onChange={() => undefined} onCommit={(_t, v) => onDensity(p.id, v != null && v > 0 ? v : null)}
                    />
                  ) : p.density_g_cm3 != null ? p.density_g_cm3.toFixed(2) : "—"}
                </td>
                <td className="num">{p.mass_g != null ? formatMass(p.mass_g) : <span className="mp-none">{phrase("no material")}</span>}</td>
                <td className="num">{p.percent != null ? `${p.percent.toFixed(1)}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
