/**
 * The setup sheet: what the machinist needs at the machine, as a standalone
 * HTML page (print it, or save it as PDF from the browser's print dialog).
 * Plain black on white so it prints the same in either theme.
 */
import { formatTime, opLabel, type CamOperation, type CamSetup, type CamTool, type CamToolpath } from "@graphicad/ai-core";

export interface SheetInput {
  document: string;
  tab: string;
  setup: CamSetup;
  material: string;
  stock: { min: number[]; max: number[]; shape: string };
  part: { min: number[]; max: number[] };
  operations: (CamOperation & { id: string })[];
  tools: Record<string, CamTool>;
  toolpaths: Record<string, CamToolpath | undefined>;
  cycleTime: number;
  post: string;
  /** A picture of the setup (PNG data URL), when the viewport could take one. */
  image?: string;
  date: Date;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const mm = (v: number) => `${(Math.round(v * 100) / 100).toLocaleString("en", { maximumFractionDigits: 2 })} mm`;
// check-ui-allow glyph-icon: × is the multiplication sign in a size ("70 × 70 × 7 mm"), text, not an icon
const size = (b: { min: number[]; max: number[] }) => [0, 1, 2].map((k) => mm(b.max[k] - b.min[k]).replace(" mm", "")).join(" × ") + " mm";
const ORIGIN: Record<string, string> = {
  stock_top_center: "Top of the stock, centre",
  stock_top_corner: "Top of the stock, front-left corner",
  stock_bottom_center: "Bottom of the stock, centre",
  part_top_center: "Top of the part, centre",
  model: "Model origin",
};

/** Tools in the order they are first used, with T numbers. */
export function sheetTools(ops: CamOperation[], tools: Record<string, CamTool>): { id: string; tool: CamTool; ops: string[] }[] {
  const out: { id: string; tool: CamTool; ops: string[] }[] = [];
  for (const o of ops) {
    if (o.suppressed) continue;
    const t = tools[o.tool];
    if (!t) continue;
    const row = out.find((r) => r.id === o.tool);
    if (row) row.ops.push(o.name);
    else out.push({ id: o.tool, tool: t, ops: [o.name] });
  }
  return out;
}

export function setupSheetHtml(s: SheetInput): string {
  const active = s.operations.filter((o) => !o.suppressed);
  const toolRows = sheetTools(active, s.tools);
  const opRows = active.map((o, i) => {
    const tp = s.toolpaths[o.id];
    const t = s.tools[o.tool];
    const z = tp ? `${mm(tp.stats.min_z)}` : "";
    return `<tr><td>${i + 1}</td><td>${esc(o.name)}<br><small>${esc(opLabel(o.kind))}</small></td><td>T${t?.number ?? "?"} ${esc(t?.name ?? o.tool)}</td><td class="n">${o.rpm ?? ""}</td><td class="n">${o.feed ?? ""}</td><td class="n">${esc(z)}</td><td class="n">${tp ? esc(formatTime(tp.stats.time)) : ""}</td><td>${tp?.warnings.length ? esc(tp.warnings.map((w) => w.message).join("; ")) : ""}</td></tr>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Setup sheet: ${esc(s.setup.name)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:black;background:white;margin:24px;max-width:960px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 6px;border-bottom:1px solid gray;padding-bottom:2px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid silver;padding:4px 6px;text-align:left;vertical-align:top}
th{background:whitesmoke}td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;margin:0}dt{color:dimgray}dd{margin:0}
small{color:dimgray}.meta{color:dimgray;margin:0 0 12px}img{max-width:100%;border:1px solid silver}
@media print{body{margin:0}h2{break-after:avoid}tr{break-inside:avoid}}
</style></head><body>
<h1>Setup sheet: ${esc(s.setup.name)}</h1>
<p class="meta">${esc(s.document)} · ${esc(s.tab)} · ${esc(s.date.toLocaleString())}</p>
${s.image ? `<img src="${s.image}" alt="The part in its stock, with the toolpaths">` : ""}
<h2>Setup</h2>
<dl>
<dt>Material</dt><dd>${esc(s.material)}</dd>
<dt>Stock</dt><dd>${esc(s.stock.shape === "cylinder" ? "Cylinder" : "Box")} ${esc(size(s.stock))}</dd>
<dt>Part</dt><dd>${esc(size(s.part))}</dd>
<dt>Work offset</dt><dd>G${s.setup.work_offset ?? 54}: ${esc(ORIGIN[s.setup.wcs.origin] ?? s.setup.wcs.origin)}</dd>
<dt>Stock top</dt><dd>Z ${esc(mm(s.stock.max[2]))}; part top Z ${esc(mm(s.part.max[2]))}; part bottom Z ${esc(mm(s.part.min[2]))}</dd>
<dt>Post-processor</dt><dd>${esc(s.post)}</dd>
<dt>Cycle time</dt><dd>${esc(formatTime(s.cycleTime))} (estimate, with tool changes)</dd>
</dl>
<h2>Tools</h2>
<table><thead><tr><th>T</th><th>Tool</th><th class="n">Diameter</th><th class="n">Flutes</th><th class="n">Stick-out</th><th>Used by</th></tr></thead><tbody>
${toolRows.map((r) => `<tr><td>T${r.tool.number}</td><td>${esc(r.tool.name)}</td><td class="n">${esc(mm(r.tool.diameter))}</td><td class="n">${r.tool.flutes ?? ""}</td><td class="n">${r.tool.stickout ? esc(mm(r.tool.stickout)) : ""}</td><td>${esc(r.ops.join(", "))}</td></tr>`).join("\n")}
</tbody></table>
<h2>Operations</h2>
<table><thead><tr><th>#</th><th>Operation</th><th>Tool</th><th class="n">rpm</th><th class="n">Feed mm/min</th><th class="n">Lowest Z</th><th class="n">Time</th><th>Notes</th></tr></thead><tbody>
${opRows.join("\n")}
</tbody></table>
</body></html>`;
}
