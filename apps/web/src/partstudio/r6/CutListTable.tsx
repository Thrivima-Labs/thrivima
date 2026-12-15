/**
 * The cut list as tables (R6, R7-C): members grouped by profile, length and
 * end cuts with stock totals, then plates (end caps and gussets), then the
 * weld table. Used by the Component's Cut list panel and the BOM tab; the
 * rows come from ai-core (weld.ts), as the agents' cut_list returns them.
 */
import { phrase } from "../../i18n";
import { cutText, stockTotals, type CutRow, type WeldRow } from "./cutList";
import "./r6.css";

const isPlate = (r: CutRow) => !!r.kind && r.kind !== "member";
const rowKey = (r: CutRow) => `${r.studio}:${r.kind ?? "member"}:${r.profile}:${r.designation ?? ""}:${r.length}:${r.angles.join("/")}`;

export function CutListTable({ rows, caption }: { rows: readonly CutRow[]; caption: string }) {
  const members = rows.filter((r) => !isPlate(r));
  const plates = rows.filter(isPlate);
  const totals = stockTotals(members);
  // Cut-list properties (SolidWorks' MATERIAL and MASS columns) when the parts carry a material.
  const props = rows.some((r) => r.material || r.mass_kg != null);
  const kg = (r: CutRow) => (r.mass_kg != null ? `${r.mass_kg} kg` : "");
  return (
    <>
      {members.length > 0 && (
        <table className="ps-r6-cutlist">
          <caption className="ui-sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{phrase("Profile")}</th>
              <th scope="col" className="num">{phrase("Length")}</th>
              <th scope="col">{phrase("Cuts")}</th>
              <th scope="col" className="num">{phrase("Qty")}</th>
              {props && <th scope="col">{phrase("Material")}</th>}
              {props && <th scope="col" className="num">{phrase("Mass each")}</th>}
              <th scope="col">{phrase("Parts")}</th>
            </tr>
          </thead>
          <tbody>
            {members.map((r) => (
              <tr key={rowKey(r)}>
                <td>{r.profile}</td>
                <td className="num">{r.length} mm</td>
                <td>{cutText(r.angles)}</td>
                <td className="num">{r.quantity}</td>
                {props && <td>{r.material ?? ""}</td>}
                {props && <td className="num">{kg(r)}</td>}
                <td>{r.parts.join(", ")}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {totals.map((t) => (
              <tr key={t.profile}>
                <th scope="row" colSpan={3}>{phrase("Total")} {t.profile}</th>
                <td className="num" colSpan={props ? 4 : 2}>{t.length} mm</td>
              </tr>
            ))}
          </tfoot>
        </table>
      )}
      {plates.length > 0 && (
        <table className="ps-r6-cutlist ps-weld-plates">
          <caption>{phrase("Plates")}</caption>
          <thead>
            <tr>
              <th scope="col">{phrase("Plate")}</th>
              <th scope="col" className="num">{phrase("Size")}</th>
              <th scope="col" className="num">{phrase("Qty")}</th>
              {props && <th scope="col">{phrase("Material")}</th>}
              {props && <th scope="col" className="num">{phrase("Mass each")}</th>}
              <th scope="col">{phrase("Parts")}</th>
            </tr>
          </thead>
          <tbody>
            {plates.map((r) => (
              <tr key={rowKey(r)}>
                <td>{r.designation ? `${r.profile}, ${r.designation}` : r.profile}</td>
                <td className="num">{r.length} mm</td>
                <td className="num">{r.quantity}</td>
                {props && <td>{r.material ?? ""}</td>}
                {props && <td className="num">{kg(r)}</td>}
                <td>{r.parts.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** The weld table: each pair of welded parts with its fillet size and length (SolidWorks' weld table). */
export function WeldTable({ welds }: { welds: readonly WeldRow[] }) {
  if (!welds.length) return null;
  const total = Math.round(welds.reduce((n, w) => n + w.length_mm, 0) * 10) / 10;
  return (
    <table className="ps-r6-cutlist ps-weld-table">
      <caption>{phrase("Welds")}</caption>
      <thead>
        <tr>
          <th scope="col">{phrase("Between")}</th>
          <th scope="col" className="num">{phrase("Fillet")}</th>
          <th scope="col" className="num">{phrase("Length")}</th>
          <th scope="col" className="num">{phrase("Beads")}</th>
        </tr>
      </thead>
      <tbody>
        {welds.map((w, i) => (
          <tr key={`${w.feature}:${w.between.join("+")}:${i}`}>
            <td>{w.between.join(" + ")}</td>
            <td className="num">{w.size_mm} mm</td>
            <td className="num">{Math.round(w.length_mm * 10) / 10} mm</td>
            <td className="num">{w.beads}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colSpan={2}>{phrase("Total weld length")}</th>
          <td className="num" colSpan={2}>{total} mm</td>
        </tr>
      </tfoot>
    </table>
  );
}
