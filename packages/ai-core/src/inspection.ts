/**
 * Inspection balloons and the inspection report (first-article inspection,
 * AS9102-style): every characteristic on a sheet that a quality inspector
 * measures (dimensions, hole callouts, GD&T frames, surface finish) gets a
 * number in reading order, a balloon beside it, and a row in a CSV with its
 * nominal, limits and blank Measured / Result columns.
 *
 * Texts come from the drawing kernel's display list, so the report says
 * exactly what the sheet prints (precision, fits and prefixes included).
 */

type P2 = [number, number];
type Json = Record<string, unknown>;

export interface DisplayListIn {
  items: { type: string; text?: string; pos?: P2 }[];
  groups: { id: string; start: number; end: number }[];
}

export interface Characteristic {
  n: number;
  annotation: string;
  kind: "dimension" | "hole" | "gdt" | "finish";
  text: string;
  nominal: number | null;
  /** Upper and lower limits of size (nominal + deviations), when the text carries a tolerance. */
  upper: number | null;
  lower: number | null;
  /** Fit class (H7) or the GD&T tolerance zone. */
  note: string;
  view: string | null;
  at: P2;
}

const KINDS: Record<string, Characteristic["kind"]> = { dimension: "dimension", hole_callout: "hole", gdt: "gdt", surface_finish: "finish" };
const num = (s: string) => Number(s.replace("−", "-").replace(",", "."));

/** Nominal, limits and fit from a printed dimension ("⌀6.5 H7", "40 ±0.1", "25 +0.05 −0.02", "4× ⌀3.4 THRU", "R5"). */
export function parseDimension(text: string): { nominal: number | null; upper: number | null; lower: number | null; note: string } {
  const t = text.replace(/\s+/g, " ").trim();
  // Limits printed as two sizes, upper over lower: "25.05 24.98".
  const limits = /^(?:[⌀ØR]\s?)?(\d+(?:[.,]\d+)?)\s+(\d+(?:[.,]\d+)?)$/.exec(t);
  if (limits) {
    const a = num(limits[1]), b = num(limits[2]);
    return { nominal: (a + b) / 2, upper: Math.max(a, b), lower: Math.min(a, b), note: "limits" };
  }
  const m = /(?:\d+\s?[×xX]\s?)?(?:[⌀ØR]|SR|S⌀|M)?\s?(\d+(?:[.,]\d+)?)/.exec(t);
  if (!m) return { nominal: null, upper: null, lower: null, note: "" };
  const nominal = num(m[1]);
  const rest = t.slice(m.index + m[0].length);
  const sym = /±\s?(\d+(?:[.,]\d+)?)/.exec(rest);
  if (sym) return { nominal, upper: nominal + num(sym[1]), lower: nominal - num(sym[1]), note: "" };
  const dev = /([+\-−]\s?\d+(?:[.,]\d+)?)\s*\/?\s*([+\-−]\s?\d+(?:[.,]\d+)?)?/.exec(rest);
  if (dev) {
    const a = num(dev[1].replace(/\s/g, ""));
    const b = dev[2] ? num(dev[2].replace(/\s/g, "")) : 0;
    return { nominal, upper: nominal + Math.max(a, b), lower: nominal + Math.min(a, b), note: "" };
  }
  const fit = /\b([A-Za-z]{1,2}\d{1,2})\b/.exec(rest);
  return { nominal, upper: null, lower: null, note: fit ? fit[1] : "" };
}

/** The sheet's characteristics in reading order (top to bottom in 20 mm bands, then left to right). */
export function characteristics(sheet: { views: { id: string; position: P2; scale?: number }[]; annotations: (Json & { id: string; type: string })[] }, dl: DisplayListIn): Characteristic[] {
  const byId = new Map(dl.groups.map((g) => [g.id, g]));
  const found: Omit<Characteristic, "n">[] = [];
  for (const a of sheet.annotations) {
    const kind = KINDS[a.type];
    if (!kind) continue;
    const g = byId.get(a.id);
    const texts = g ? dl.items.slice(g.start, g.end).filter((i) => i.type === "text" && i.text) : [];
    const text = texts.map((i) => i.text!).join(" ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const pts = texts.map((i) => i.pos).filter((p): p is P2 => !!p);
    const at: P2 = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : ((a.text_position ?? a.position ?? [0, 0]) as P2);
    const refs = a.refs as { view?: string }[] | undefined;
    const view = (typeof a.view === "string" ? a.view : refs?.[0]?.view) ?? (a.attach as { view?: string } | undefined)?.view ?? null;
    if (kind === "gdt") {
      const frames = Array.isArray(a.frames) ? (a.frames as { tolerance?: unknown }[]) : null;
      const frameTol = typeof frames?.[0]?.tolerance === "number" ? (frames[0].tolerance as number) : null;
      const afterSymbol = /[⌖⏥⏤○⌭⌒⌓∠⊥∥◎⌯↗⌰]\s*(?:⌀\s*)?(\d+(?:[.,]\d+)?)/.exec(text);
      const zone = afterSymbol ?? (frameTol == null ? /(?:⌀\s?)?(\d+(?:[.,]\d+)?)/.exec(text) : null);
      const val = zone ? num(zone[1]) : frameTol;
      found.push({ annotation: a.id, kind, text, nominal: null, upper: val, lower: val != null ? 0 : null, note: "tolerance zone", view, at });
    } else if (kind === "finish") {
      const ra = /(?:Ra\s?)?(\d+(?:[.,]\d+)?)/.exec(text);
      found.push({ annotation: a.id, kind, text, nominal: null, upper: ra ? num(ra[1]) : null, lower: null, note: "surface roughness, µm", view, at });
    } else found.push({ annotation: a.id, kind, text, ...parseDimension(text), view, at });
  }
  found.sort((p, q) => Math.round(q.at[1] / 20) - Math.round(p.at[1] / 20) || p.at[0] - q.at[0]);
  return found.map((c, i) => ({ n: i + 1, ...c }));
}

/** A numbered balloon beside each characteristic, its leader on the characteristic's text. */
export function inspectionBalloons(sheet: { views: { id: string; position: P2; scale?: number }[] }, chars: readonly Characteristic[]): (Json & { id: string; type: string })[] {
  const nearest = (p: P2) => sheet.views.reduce<{ id: string; position: P2; scale?: number } | null>((best, v) => (!best || Math.hypot(v.position[0] - p[0], v.position[1] - p[1]) < Math.hypot(best.position[0] - p[0], best.position[1] - p[1]) ? v : best), null);
  const out: (Json & { id: string; type: string })[] = [];
  for (const c of chars) {
    const v = sheet.views.find((x) => x.id === c.view) ?? nearest(c.at);
    if (!v) continue;
    const sc = v.scale ?? 1;
    const local: P2 = [(c.at[0] - v.position[0]) / sc, (c.at[1] - v.position[1]) / sc];
    const dx = c.at[0] - v.position[0];
    const dy = c.at[1] - v.position[1];
    const len = Math.hypot(dx, dy);
    const ux = len > 1e-3 ? dx / len : 0.707;
    const uy = len > 1e-3 ? dy / len : 0.707;
    out.push({ type: "balloon", id: `ib_${c.n}`, item: String(c.n), position: [c.at[0] + ux * 9, c.at[1] + uy * 9], attach: { view: v.id, target: { point: local } } });
  }
  return out;
}

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const r4 = (v: number | null) => (v == null ? "" : String(Math.round(v * 1e4) / 1e4));

/** The inspection report as CSV, one row per characteristic, Measured and Result left for the inspector. */
export function inspectionCsv(chars: readonly Characteristic[], o: { part?: string; drawing?: string; sheet?: string } = {}): string {
  const head = ["Char", "Sheet", "View", "Type", "Characteristic", "Nominal", "Upper limit", "Lower limit", "Note", "Measured", "Result"];
  const rows = chars.map((c) => [c.n, o.sheet ?? "", c.view ?? "", c.kind, c.text, r4(c.nominal), r4(c.upper), r4(c.lower), c.note, "", ""]);
  const title = o.part || o.drawing ? [`# Inspection report: ${[o.part, o.drawing].filter(Boolean).join(", ")}`] : [];
  return [...title, head.join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n");
}
