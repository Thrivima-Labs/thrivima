import { phrase } from "../../i18n";
import { cutCsv, cutList, preflightDoc, type CutProcess, type ManufactureDoc } from "@graphicad/ai-core/src/manufacture";
import { useMemo, useState } from "react";
import { Button, Checkbox, Segmented } from "../../ui";
import { download, fileSlug } from "./files";
import { offWhen } from "../offWhen";
import { Notes } from "./parts";

const fmt = (v: number, d = 1) => String(Math.round(v * 10 ** d) / 10 ** d);

export function CutSection({ doc }: { doc: ManufactureDoc }) {
  const [projection, setProjection] = useState(true);
  const r = useMemo(() => cutList(doc, { projection }), [doc, projection]);
  // Preflight: what a cutting shop would reject or query in these parts' DXFs (ai-core preflight.ts, the Assistant's cut_preflight).
  const [process, setProcess] = useState<CutProcess>("laser");
  const pf = useMemo(() => (r.rows.length ? preflightDoc(doc, process, { projection }) : null), [doc, process, projection, r.rows.length]);
  const flagged = pf?.parts.filter((p) => p.findings.length) ?? [];
  return (
    <div className="mfg-section" data-testid="mfg-cutlist" data-rows={r.rows.length} data-pieces={r.totals.pieces}>
      <p className="mfg-lead">
        {phrase("Flat parts to cut from sheet: sheet-metal flat patterns, and thin plates by projection (marked, because a projection is not a flat pattern). Quantities come from the assemblies. Frame members are on the Frames tab.")}
      </p>
      <div className="mfg-bar">
        <Checkbox checked={projection} onCheckedChange={(v) => setProjection(v === true)} label="Include thin plates (projected outline)" />
        <span className="mfg-spacer" />
        <Button variant="secondary" size="md" {...offWhen(r.rows.length ? null : "No flat parts to list")} data-testid="mfg-cut-csv" onClick={() => download(`${fileSlug(doc.name)}-cut-list.csv`, cutCsv(r.rows), "text/csv")}>{phrase("Download CSV")}</Button>
      </div>
      {r.rows.length ? (
        <div className="mfg-table-wrap">
          <table className="mfg-table">
            <thead>
              <tr><th>#</th><th>{phrase("Name")}</th><th>{phrase("Material")}</th><th className="num">{phrase("Thick (mm)")}</th><th className="num">{phrase("Qty")}</th><th className="num">{phrase("Length × width (mm)")}</th><th className="num">{phrase("Holes")}</th><th className="num">{phrase("Bends")}</th><th className="num">{phrase("Mass (kg)")}</th><th>{phrase("Source")}</th></tr>
            </thead>
            <tbody>
              {r.rows.map((x) => (
                <tr key={x.item} data-testid="mfg-cut-row" data-name={x.name} data-qty={x.quantity}>
                  <td>{x.item}</td><td>{x.name}</td><td>{x.material}</td><td className="num">{fmt(x.thickness, 2)}</td><td className="num">{x.quantity}</td>
                  <td className="num">{fmt(x.length)} × {fmt(x.width)}</td><td className="num">{x.holes}</td><td className="num">{x.bends}</td><td className="num">{x.mass_kg != null ? fmt(x.mass_kg, 3) : ""}</td>
                  <td>{x.source === "sheet_metal" ? "Flat pattern" : <span className="mfg-warn">{phrase("Projection")}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="mfg-empty">{phrase("No flat parts yet.")}</p>}
      <p className="mfg-total">{r.totals.items} line{r.totals.items === 1 ? "" : "s"}, {r.totals.pieces} piece{r.totals.pieces === 1 ? "" : "s"}{r.totals.mass_kg != null ? `, ${fmt(r.totals.mass_kg, 3)} kg` : ""}</p>
      {pf && (
        <section className="mfg-preflight" data-testid="mfg-preflight" data-errors={pf.totals.errors} data-warnings={pf.totals.warnings}>
          <div className="mfg-bar">
            <strong>{phrase("Ready to cut?")}</strong>
            <Segmented size={24} aria-label={phrase("Cutting process")} value={process} onValueChange={(v) => setProcess(v as CutProcess)}
              options={[{ value: "laser", label: "Laser" }, { value: "waterjet", label: "Waterjet" }, { value: "plasma", label: "Plasma" }]} />
            <span className="mfg-spacer" />
            <span className={pf.totals.errors ? "mfg-warn" : ""}>{pf.totals.ready} of {pf.totals.parts} ready{pf.totals.errors ? `, ${pf.totals.errors} to fix` : ""}{pf.totals.warnings ? `, ${pf.totals.warnings} to check` : ""}</span>
          </div>
          {flagged.length > 0 && (
            <ul className="mfg-notes">
              {flagged.flatMap((p) => p.findings.map((f, i) => (
                <li key={`${p.key}:${i}`} className={f.severity === "error" ? "mfg-warn" : ""}><strong>{p.part}</strong>: {f.message}</li>
              )))}
            </ul>
          )}
          <p className="mfg-muted">{phrase("Holes")} {pf.rules.min_hole}; webs {pf.rules.min_web}; parts {pf.rules.min_part}.</p>
        </section>
      )}
      <Notes warnings={r.warnings} skipped={r.skipped} />
    </div>
  );
}
