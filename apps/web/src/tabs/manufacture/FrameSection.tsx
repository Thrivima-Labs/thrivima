import { phrase } from "../../i18n";
import { frameCsv, frameCutList, type ManufactureDoc } from "@graphicad/ai-core/src/manufacture";
import { useMemo, useState } from "react";
import { Button, Field, NumberInput } from "../../ui";
import { download, fileSlug } from "./files";
import { offWhen } from "../offWhen";
import { Notes } from "./parts";

export function FrameSection({ doc }: { doc: ManufactureDoc }) {
  const [stock, setStock] = useState<number | null>(null);
  const [kerf, setKerf] = useState(3);
  const r = useMemo(() => frameCutList(doc, stock ? { stock_length: stock, kerf } : {}), [doc, stock, kerf]);
  return (
    <div className="mfg-section" data-testid="mfg-frames" data-rows={r.rows.length}>
      <p className="mfg-lead">{phrase("Members the Frame and weldment features made: cut length tip to tip, the angle at each end and the quantity. Give a stock bar length to plan the cuts.")}</p>
      <div className="mfg-form">
        <Field label="Stock bar length" orientation="horizontal"><NumberInput size={28} value={stock ?? ""} min={1} unit="mm" placeholder="none" onChange={(t, v) => setStock(t.trim() === "" ? null : v)} aria-label={phrase("Stock bar length")} /></Field>
        <Field label="Saw kerf" orientation="horizontal"><NumberInput size={28} value={kerf} min={0} unit="mm" onChange={(_, v) => v != null && setKerf(v)} aria-label={phrase("Saw kerf")} /></Field>
      </div>
      <div className="mfg-bar">
        <span className="mfg-spacer" />
        <Button variant="secondary" size="md" {...offWhen(r.rows.length ? null : "No frame members")} onClick={() => download(`${fileSlug(doc.name)}-frame-cut-list.csv`, frameCsv(r.rows), "text/csv")}>{phrase("Download CSV")}</Button>
      </div>
      {r.rows.length ? (
        <div className="mfg-table-wrap">
          <table className="mfg-table">
            <thead><tr><th>{phrase("Profile")}</th><th className="num">{phrase("Length (mm)")}</th><th>{phrase("End cuts")}</th><th className="num">{phrase("Qty")}</th><th>{phrase("Material")}</th><th>{phrase("Component")}</th></tr></thead>
            <tbody>
              {r.rows.map((x, i) => (
                <tr key={i} data-testid="mfg-frame-row"><td>{x.kind !== "member" && x.designation ? `${x.profile} ${x.designation}` : x.profile}</td><td className="num">{x.length}</td><td>{x.end_cuts}</td><td className="num">{x.quantity}</td><td>{x.material ?? ""}</td><td>{x.studio}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="mfg-empty">{phrase("No frame members: Frame (Weldment) makes them from lines in a sketch.")}</p>}
      {r.stock.length > 0 && <p className="mfg-total">{phrase("Stock:")} {r.stock.map((s) => `${s.profile} ${s.length_mm} mm`).join("; ")}</p>}
      {r.bars?.map((b) => (
        <p key={b.profile} className="mfg-total" data-testid="mfg-bars">{b.profile}: {b.bars.length} bar{b.bars.length === 1 ? "" : "s"} of {b.stock_length} mm, {b.waste_pct} % waste</p>
      ))}
      <p className="mfg-note">{r.hardware.note}</p>
      {r.assembly_hardware.length > 0 && <p className="mfg-note">{phrase("In the assemblies:")} {r.assembly_hardware.map((h) => `${h.quantity} × ${h.item}`).join("; ")}.</p>}
      <Notes warnings={r.warnings} />
    </div>
  );
}
