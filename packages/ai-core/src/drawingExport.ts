/**
 * A multi-sheet PDF as the Drawing tab exports it (apps/web/src/drawing/model.ts
 * `remapSheetViewIds` and `bakeSheetPropsForExport`, kept in step): the kernel
 * takes one map of view geometry for the whole drawing, so a view id that two
 * sheets share must be renamed on the later sheet, or its geometry replaces
 * the earlier sheet's; and the PDF takes one set of title-block properties,
 * so each sheet's own part properties are written into its title block first.
 */

type Obj = Record<string, unknown>;
interface SheetLike {
  id: string;
  views: (Obj & { id: string; kind: Obj })[];
  annotations: (Obj & { id: string; type: string })[];
  title_block?: Obj;
}

/** `sheet` with every view id in `used` renamed (and the references to it), plus the renames. */
export function remapViewIds<S extends SheetLike>(sheet: S, used: ReadonlySet<string>): { sheet: S; renamed: Map<string, string> } {
  const taken = new Set([...used, ...sheet.views.map((v) => v.id)]);
  const renamed = new Map<string, string>();
  for (const v of sheet.views) {
    if (!used.has(v.id)) continue;
    let k = 2;
    while (taken.has(`${v.id}_${k}`)) k++;
    renamed.set(v.id, `${v.id}_${k}`);
    taken.add(`${v.id}_${k}`);
  }
  if (!renamed.size) return { sheet, renamed };
  const re = (id: unknown) => (typeof id === "string" ? (renamed.get(id) ?? id) : id);
  const reView = (o: unknown) => (o && typeof o === "object" && typeof (o as Obj).view === "string" ? { ...(o as Obj), view: re((o as Obj).view) } : o);
  const views = sheet.views.map((v) => ({
    ...v,
    id: re(v.id) as string,
    kind: "parent" in v.kind ? { ...v.kind, parent: re(v.kind.parent) } : v.kind,
    ...(Array.isArray(v.broken_out) ? { broken_out: (v.broken_out as Obj[]).map((b) => (b.to ? { ...b, to: reView(b.to) } : b)) } : {}),
  }));
  const annotations = sheet.annotations.map((a) => {
    const out: Obj & { id: string; type: string } = { ...a };
    if (typeof a.view === "string") out.view = re(a.view);
    if (a.attach) out.attach = reView(a.attach);
    if (Array.isArray(a.refs)) out.refs = (a.refs as unknown[]).map(reView);
    if (a.kind && typeof a.kind === "object" && (a.kind as Obj).origin) out.kind = { ...(a.kind as Obj), origin: reView((a.kind as Obj).origin) };
    return out;
  });
  return { sheet: { ...sheet, views, annotations }, renamed };
}

const AUTO_FIELDS = ["title", "part_number", "revision", "material", "finish", "mass", "drawn_by", "checked_by", "approved_by", "date", "company", "general_tolerances"] as const;

const fill = (text: string, look: (k: string) => string | undefined) =>
  text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (whole, k: string) => look(k.trim()) ?? whole);

/** `sheet` with its title block (and `{{field}}` notes) filled from its own part's properties. */
export function bakeTitleProps<S extends SheetLike>(sheet: S, props: Record<string, string>): S {
  const tb: Obj = { ...(sheet.title_block ?? {}) };
  for (const k of AUTO_FIELDS) {
    const cur = typeof tb[k] === "string" ? (tb[k] as string) : "";
    const val = props[k] ?? (k === "title" ? props.name : undefined);
    if (!cur && val) tb[k] = val;
    else if (cur.includes("{{")) tb[k] = fill(cur, (p) => props[p]);
  }
  for (const k of ["scale", "sheet"]) if (typeof tb[k] === "string" && (tb[k] as string).includes("{{")) tb[k] = fill(tb[k] as string, (p) => props[p]);
  if (tb.custom && typeof tb.custom === "object") {
    tb.custom = Object.fromEntries(Object.entries(tb.custom as Obj).map(([k, v]) => [k, typeof v === "string" ? fill(v, (p) => props[p]) : v]));
  }
  const look = (k: string) => (typeof tb[k] === "string" && tb[k] ? (tb[k] as string) : undefined) ?? ((tb.custom as Obj | undefined)?.[k] as string | undefined) ?? props[k];
  const annotations = sheet.annotations.map((a) => (a.type === "note" && typeof a.text === "string" && a.text.includes("{{") ? { ...a, text: fill(a.text, look) } : a));
  return { ...sheet, title_block: tb, annotations };
}
