import { phrase } from "../../i18n";
import { jobFiles, nestSheets, pct, sheetDxf, sheetPictures, type ManufactureDoc, type NestSheetsResult } from "@graphicad/ai-core/src/manufacture";
import { useState } from "react";
import { Button, Checkbox, Field, NumberInput, Segmented } from "../../ui";
import { download, fileSlug, zipFiles } from "./files";
import { Notes } from "./parts";

/** Pictures of the sheets are SVG the nest module wrote itself (names escaped there). */
export function NestSection({ doc }: { doc: ManufactureDoc }) {
  const [w, setW] = useState(1220);
  const [h, setH] = useState(2440);
  const [margin, setMargin] = useState(5);
  const [spacing, setSpacing] = useState<number | null>(null);
  const [rotate, setRotate] = useState(true);
  const [layers, setLayers] = useState<"kind" | "part">("kind");
  const [projection, setProjection] = useState(true);
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<NestSheetsResult | null>(null);
  const [pics, setPics] = useState<Map<string, string>>(new Map());

  const run = () => {
    setBusy(true);
    // Let the button paint its busy state before the nest blocks the thread.
    setTimeout(() => {
      try {
        const res = nestSheets(doc, { sheet: [w, h], margin, ...(spacing != null ? { spacing } : {}), rotate, projection });
        setR(res);
        setPics(sheetPictures(res));
      } finally {
        setBusy(false);
      }
    }, 30);
  };
  const files = () => jobFiles(r!, { layers, document: doc.name });
  const byKey = r ? new Map(r.cut.parts.map((p) => [p.key, p])) : null;
  return (
    <div className="mfg-section" data-testid="mfg-nest">
      <p className="mfg-lead">Nests the cut list on stock sheets, one material and thickness per sheet, and writes what a laser shop needs: a DXF per sheet, a DXF per part, the cut list and a manifest. Millimetres; layers SHEET, CUT_INNER (holes, cut first), CUT_OUTER, BEND_UP, BEND_DOWN, LABEL.</p>
      <div className="mfg-form">
        <Field label="Sheet width (mm)" orientation="horizontal"><NumberInput size={28} value={w} min={10} unit="mm" onChange={(_, v) => v != null && setW(v)} aria-label={phrase("Sheet width")} data-testid="mfg-sheet-w" /></Field>
        <Field label="Sheet height (mm)" orientation="horizontal"><NumberInput size={28} value={h} min={10} unit="mm" onChange={(_, v) => v != null && setH(v)} aria-label={phrase("Sheet height")} data-testid="mfg-sheet-h" /></Field>
        <Field label="Border (mm)" orientation="horizontal"><NumberInput size={28} value={margin} min={0} unit="mm" onChange={(_, v) => v != null && setMargin(v)} aria-label={phrase("Border")} /></Field>
        <Field label="Gap between parts" orientation="horizontal" hint="Blank: the thicker of 3 mm and the material.">
          <NumberInput size={28} value={spacing ?? ""} min={0} unit="mm" placeholder="auto" onChange={(t, v) => setSpacing(t.trim() === "" ? null : v)} aria-label={phrase("Gap between parts")} />
        </Field>
        <Field label="DXF layers" orientation="horizontal">
          <Segmented size={28} aria-label={phrase("DXF layers")} value={layers} onValueChange={(v) => setLayers(v as "kind" | "part")} options={[{ value: "kind", label: "By kind" }, { value: "part", label: "Per part" }]} />
        </Field>
        <Checkbox checked={rotate} onCheckedChange={(v) => setRotate(v === true)} label="Turn parts in 90° steps" />
        <Checkbox checked={projection} onCheckedChange={(v) => setProjection(v === true)} label="Include thin plates (projected outline)" />
      </div>
      <div className="mfg-bar">
        <Button variant="primary" size="md" onClick={run} loading={busy} data-testid="mfg-nest-run">{busy ? "Nesting…" : "Nest"}</Button>
        <span className="mfg-spacer" />
        {r && r.sheets.length > 0 && <Button variant="secondary" size="md" data-testid="mfg-nest-zip" onClick={() => download(`${fileSlug(doc.name)}-nest.zip`, zipFiles(files()), "application/zip")}>{phrase("Download job (.zip)")}</Button>}
      </div>
      {r && (
        <>
          <p className="mfg-total" data-testid="mfg-nest-summary" data-sheets={r.totals.sheets} data-pieces={r.totals.pieces} data-utilisation={r.totals.utilisation.toFixed(4)}>
            {r.totals.sheets} sheet{r.totals.sheets === 1 ? "" : "s"}, {r.totals.pieces} piece{r.totals.pieces === 1 ? "" : "s"}, {pct(r.totals.utilisation)} of the sheet area used
            {r.unplaced.length > 0 && <span className="mfg-warn"> · {r.unplaced.length} not placed</span>}
          </p>
          <div className="mfg-sheets">
            {r.sheets.map((s) => (
              <figure key={s.label} className="mfg-sheet" data-testid="mfg-sheet" data-sheet={s.label} data-parts={s.placements.length} data-utilisation={s.utilisation.toFixed(4)}>
                <div className="mfg-sheet-pic" dangerouslySetInnerHTML={{ __html: pics.get(s.label) ?? "" }} />
                <figcaption>
                  <strong>{s.label}</strong> · {s.material} {s.thickness} mm · {s.width} × {s.height} · {s.placements.length} parts · <span data-testid="mfg-sheet-util">{pct(s.utilisation)}</span>
                  <Button variant="ghost" size="sm" onClick={() => download(`${fileSlug(doc.name)}-${s.label}.dxf`, sheetDxf(s, byKey!, layers), "image/vnd.dxf")}>DXF</Button>
                </figcaption>
              </figure>
            ))}
          </div>
          <Notes warnings={r.warnings} skipped={r.cut.skipped} />
        </>
      )}
    </div>
  );
}
