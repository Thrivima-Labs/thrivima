/**
 * R7-F: the 3D annotations (PMI / MBD) panel, modelled on SolidWorks MBD
 * (DimXpert). Items attach to the selected
 * faces and edges by persistent ref and are built and checked by the same
 * code the agents' add_pmi / edit_pmi / auto_pmi / export_step use
 * (ai-core pmi.ts and analysis.ts, measured by the server's kernel).
 */
import { phrase } from "../../i18n";
import { useMemo, useState, useSyncExternalStore } from "react";
import { Camera, Download, Pencil, RulerDimensionLine, ServerOff, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, Checkbox, EmptyState, IconButton, Input, NumberInput, Select, Spinner, toast } from "../../ui";
import { buildPmiItem, describePmi, DIM_KINDS, GDT_SYMBOLS, nextDatumLetter, PMI_COLLECTION, PMI_VIEWS, type PmiItem, type PmiType } from "@graphicad/ai-core/src/pmi";
import { savePmiItem, type AnalysisHost } from "@graphicad/ai-core/src/analysis";
import type { Op, PartStudio } from "../../doc/types";
import { VIEW_ONLY, why } from "../disabled";
import { displayPartName, partsMap } from "../partProps";
import { safeFileName } from "../../tabs/exports";
import { analysisState, setAnalysisState } from "./state";
import { pmiItems, usePmiRows } from "./pmiRows";
import type { AnalysisContext } from "./useAnalysisPanels";
import "./analysis.css";

const TYPES: { value: PmiType; label: string }[] = [
  { value: "dimension", label: "Dimension" },
  { value: "gdt", label: "GD&T frame" },
  { value: "datum", label: "Datum" },
  { value: "surface_finish", label: "Surface finish" },
  { value: "note", label: "Note" },
];
const SYMBOL_LABEL = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

interface Form {
  id: string | null;
  type: PmiType;
  dim: string;
  tolerance: string;
  value: string;
  symbol: string;
  zone: number;
  diameter: boolean;
  material: string;
  datums: string;
  letter: string;
  ra: number;
  text: string;
  refs: string[];
  refs2: string[];
}

function host(c: AnalysisContext): AnalysisHost {
  let n = 0;
  return {
    doc: () => c.doc,
    async apply(op: Op, change) {
      return c.apply(op, change.label) ? { ok: true } : { ok: false, error: "The change was not applied." };
    },
    newId: (p) => `${p}${Date.now().toString(36)}${(++n).toString(36)}`,
    readOnlyReason: () => (c.readOnly ? VIEW_ONLY : null),
    pmiRequest: c.regen.pmi ? (req) => c.regen.pmi!(req) : undefined,
  };
}

export default function PmiPanel(c: AnalysisContext) {
  const st = useSyncExternalStore(analysisState.subscribe, analysisState.get);
  const items = pmiItems(c);
  const { rows, error } = usePmiRows(c);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<{ item: PmiItem; reason: string; on: boolean }[] | null>(null);
  const [exporting, setExporting] = useState(false);
  const sel = [...c.selection].filter((r) => r.startsWith("face:") || r.startsWith("edge:"));
  const views = ((c.doc.tabs[c.tabId]?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections?.[PMI_VIEWS] ?? {}) as Record<string, { name: string; camera?: number[]; direction?: [number, number, number]; up?: [number, number, number]; items?: string[] }>;
  const h = useMemo(() => host(c), [c.doc, c.readOnly, c.regen]);
  const readOnly = c.readOnly ? VIEW_ONLY : null;

  if (c.offline) return <EmptyState size="sm" icon={ServerOff} title="3D annotations need a Thrivima server" description={c.offline} />;
  if (!c.result?.bodies.length) return <EmptyState size="sm" icon={RulerDimensionLine} title={phrase("No parts yet")} description="Make a part, then put dimensions, GD&T and datums on its faces here." />;

  const start = (type: PmiType, base?: { id: string; item: PmiItem }) => {
    setFormError(null);
    const it = base?.item;
    const f0 = it?.frames?.[0];
    const tol = it?.tolerance;
    setForm({
      id: base?.id ?? null, type,
      dim: it?.dim ?? (sel.length > 1 ? "linear" : "diameter"),
      tolerance: !tol || tol.type === "none" ? "" : tol.type === "symmetric" ? `±${tol.value}` : tol.type === "deviation" ? `${tol.upper >= 0 ? "+" : ""}${tol.upper}/${tol.lower}` : tol.type === "fit" ? tol.fit : tol.type === "limits" ? "" : tol.type,
      value: it?.value != null ? String(it.value) : "",
      symbol: f0?.symbol ?? "position", zone: f0?.tolerance ?? 0.1, diameter: f0?.diameter_zone ?? false, material: f0?.material_modifier ?? "none",
      datums: (f0?.datums ?? []).map((d) => d.letter + (d.modifier === "mmc" ? "(M)" : d.modifier === "lmc" ? "(L)" : "")).join("|"),
      letter: it?.letter ?? nextDatumLetter(items), ra: it?.ra ?? 1.6, text: it?.text ?? "",
      refs: it?.refs ?? sel.slice(0, type === "dimension" && sel.length > 1 ? 1 : undefined),
      refs2: it?.refs2 ?? (type === "dimension" && sel.length > 1 ? sel.slice(1, 2) : []),
    });
  };

  const save = async () => {
    if (!form) return;
    const args: Record<string, unknown> = { type: form.type, refs: form.refs.length ? form.refs : null };
    if (form.type === "dimension") Object.assign(args, { dim: form.dim, refs2: form.refs2.length ? form.refs2 : null, tolerance: form.tolerance.trim() || null, value: form.value.trim() ? Number(form.value) : null });
    if (form.type === "gdt") Object.assign(args, { symbol: form.symbol, tolerance: form.zone, diameter_zone: form.diameter, material_modifier: form.material, datums: form.datums.trim() || [] });
    if (form.type === "datum") args.letter = form.letter;
    if (form.type === "surface_finish") args.ra = form.ra;
    if (form.type === "note") args.text = form.text;
    const base = form.id ? items[form.id] : undefined;
    const b = buildPmiItem(Object.fromEntries(Object.entries(args).filter(([, v]) => !(v === null && !base))), base);
    if (!b.item) return setFormError(b.error!);
    if (b.item.type === "datum" && Object.entries(items).some(([k, i]) => k !== form.id && i.type === "datum" && i.letter === b.item!.letter)) return setFormError(`Datum ${b.item.letter} already exists.`);
    setSaving(true);
    const r = await savePmiItem(h, c.tabId, form.id ?? h.newId("pmi"), b.item, `${form.id ? "Edited" : "Added"} ${describePmi(b.item)}`);
    setSaving(false);
    if (!r.ok) return setFormError(String(r.error));
    if (r.warnings) toast({ title: "Annotation added with a warning", description: (r.warnings as string[]).join(" "), tone: "warning" });
    setForm(null);
  };

  const remove = (id: string) => c.apply({ op: "set_entry", tab: c.tabId, collection: PMI_COLLECTION, id, value: null }, `Deleted ${describePmi(items[id])}`);

  const propose = async () => {
    if (!c.regen.pmi) return;
    try {
      const o = await c.regen.pmi({ tab: c.tabId, action: "propose" });
      setProposals(((o.proposals as { item: PmiItem; reason: string }[]) ?? []).map((p) => ({ ...p, on: true })));
    } catch (e) {
      toast({ title: "Couldn't propose annotations", description: e instanceof Error ? e.message : String(e), tone: "warning" });
    }
  };
  const applyProposals = () => {
    const picked = (proposals ?? []).filter((p) => p.on);
    if (!picked.length) return;
    const ops: Op[] = picked.map((p) => ({ op: "set_entry", tab: c.tabId, collection: PMI_COLLECTION, id: h.newId("pmi"), value: p.item }));
    if (c.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, `Added ${ops.length} PMI items (auto-dimension)`)) setProposals(null);
  };

  const exportStep = async () => {
    if (!c.regen.pmi) return;
    setExporting(true);
    try {
      const solids = (c.result?.bodies ?? []).filter((b) => b.kind !== "surface" && !b.ghost);
      const tabKind = c.doc.tabs[c.tabId]?.kind;
      const pMap = tabKind?.type === "part_studio" ? partsMap(tabKind as PartStudio) : {};
      const onlyPart = solids.length === 1 ? solids[0] : null;
      const o = await c.regen.pmi({ tab: c.tabId, action: "export", ...(onlyPart ? { part: onlyPart.id } : {}) });
      const bin = atob(String(o.file_base64));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([bytes], { type: "model/step" }));
      a.download = onlyPart
        ? `${safeFileName(displayPartName(onlyPart.name, pMap[onlyPart.id]), "part")}.step`
        : String(o.filename ?? "part.step");
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      const rt = o.roundtrip as { ok: boolean; dimensions: number; tolerances: number; datums: string[] };
      const skipped = (o.skipped as unknown[]) ?? [];
      toast({
        title: rt.ok ? "Exported STEP AP242 with PMI" : "Exported, but the PMI did not all read back",
        description: `Read back: ${rt.dimensions} dimensions, ${rt.tolerances} tolerances, datums ${rt.datums.join(", ") || "none"}.${skipped.length ? ` ${skipped.length} item(s) have no AP242 form (finish, notes).` : ""}`,
        tone: rt.ok ? "success" : "warning",
      });
    } catch (e) {
      toast({ title: "Export failed", description: e instanceof Error ? e.message : String(e), tone: "warning" });
    } finally {
      setExporting(false);
    }
  };

  const capture = () => {
    const cam = c.viewport.current?.getCamera();
    if (!cam) return;
    const n = Object.keys(views).length + 1;
    c.apply({ op: "set_entry", tab: c.tabId, collection: PMI_VIEWS, id: h.newId("view"), value: { name: `View ${n}`, camera: cam, items: Object.keys(items) } }, `Captured view ${n}`);
  };
  const restore = (v: (typeof views)[string]) => {
    const vp = c.viewport.current;
    if (!vp) return;
    if (v.camera?.length === 6) vp.setCamera(v.camera as [number, number, number, number, number, number], true);
    else if (v.direction) {
      const bb = c.result!.bodies.flatMap((b) => [...b.positions]);
      const ctr = [0, 1, 2].map((k) => { let lo = Infinity, hi = -Infinity; for (let i = k; i < bb.length; i += 3) { lo = Math.min(lo, bb[i]); hi = Math.max(hi, bb[i]); } return (lo + hi) / 2; }) as [number, number, number];
      vp.lookAtPlane(ctr, v.direction, v.up ?? [0, 0, 1]);
    }
  };

  const rowOf = (id: string) => rows?.find((r) => r.id === id);
  const ids = Object.keys(items);
  const setF = (p: Partial<Form>) => form && setForm({ ...form, ...p });

  return (
    <div className="ps-pmi">
      <div className="ps-analysis-row">
        <Checkbox checked={st.showPmi} onCheckedChange={(showPmi) => setAnalysisState({ showPmi })} label="Show on model" />
      </div>
      <div className="ps-pmi-tools" role="toolbar" aria-label={phrase("Add an annotation")}>
        {TYPES.map((t) => (
          <Button key={t.value} size="sm" variant="secondary" onClick={() => start(t.value)} {...why(readOnly ?? (t.value !== "note" && !sel.length && "Select the face or edge it goes on first."))}>{t.label}</Button>
        ))}
      </div>

      {form && (
        <section className="ps-pmi-form" aria-label={form.id ? "Edit annotation" : "New annotation"}>
          <h4>{form.id ? "Edit" : "New"} {TYPES.find((t) => t.value === form.type)?.label.toLowerCase()}</h4>
          <p className="ps-analysis-hint">{phrase("On:")} {form.refs.map(c.describe).join(", ") || "nothing yet"}{form.refs2.length ? ` and ${form.refs2.map(c.describe).join(", ")}` : ""}</p>
          {sel.length > 0 && <Button size="sm" variant="ghost" onClick={() => setF({ refs: sel.slice(0, form.type === "dimension" && sel.length > 1 ? 1 : undefined), refs2: form.type === "dimension" && sel.length > 1 ? sel.slice(1, 2) : [] })}>{phrase("Use the selection")}</Button>}
          {form.type === "dimension" && <>
            <label className="ps-analysis-field"><span>{phrase("Kind")}</span><Select value={form.dim} onValueChange={(dim) => setF({ dim })} options={DIM_KINDS.map((k) => ({ value: k, label: SYMBOL_LABEL(k) }))} size={28} /></label>
            <label className="ps-analysis-field"><span>{phrase("Tolerance (±0.1, +0.012/-0, H7)")}</span><Input value={form.tolerance} onChange={(e) => setF({ tolerance: e.target.value })} /></label>
            <label className="ps-analysis-field"><span>{phrase("Nominal (blank: the model's)")}</span><Input value={form.value} inputMode="decimal" onChange={(e) => setF({ value: e.target.value })} /></label>
          </>}
          {form.type === "gdt" && <>
            <label className="ps-analysis-field"><span>{phrase("Characteristic")}</span><Select value={form.symbol} onValueChange={(symbol) => setF({ symbol })} options={GDT_SYMBOLS.map((s) => ({ value: s, label: SYMBOL_LABEL(s) }))} size={28} /></label>
            <div className="ps-analysis-row">
              <label className="ps-analysis-field"><span>{phrase("Zone")}</span><NumberInput value={form.zone} unit="mm" min={0} step={0.01} onChange={(_, v) => v != null && setF({ zone: v })} /></label>
              <Checkbox checked={form.diameter} onCheckedChange={(diameter) => setF({ diameter })} label="Diameter zone" />
            </div>
            <label className="ps-analysis-field"><span>{phrase("Material condition")}</span><Select value={form.material} onValueChange={(material) => setF({ material })} options={[{ value: "none", label: "None (RFS)" }, { value: "mmc", label: "MMC" }, { value: "lmc", label: "LMC" }]} size={28} /></label>
            <label className="ps-analysis-field"><span>{phrase("Datums (A|B|C)")}</span><Input value={form.datums} onChange={(e) => setF({ datums: e.target.value.toUpperCase() })} /></label>
          </>}
          {form.type === "datum" && <label className="ps-analysis-field"><span>{phrase("Letter")}</span><Input value={form.letter} maxLength={2} onChange={(e) => setF({ letter: e.target.value.toUpperCase() })} /></label>}
          {form.type === "surface_finish" && <label className="ps-analysis-field"><span>{phrase("Ra")}</span><NumberInput value={form.ra} unit="µm" min={0} step={0.1} onChange={(_, v) => v != null && setF({ ra: v })} /></label>}
          {form.type === "note" && <label className="ps-analysis-field"><span>{phrase("Text")}</span><Input value={form.text} onChange={(e) => setF({ text: e.target.value })} /></label>}
          {formError && <p className="ps-analysis-error" role="alert">{formError}</p>}
          <div className="ps-analysis-row ps-analysis-actions">
            <Button size="sm" variant="ghost" onClick={() => setForm(null)}>{phrase("Cancel")}</Button>
            <Button size="sm" variant="primary" loading={saving} onClick={() => void save()} {...why(readOnly)}>{form.id ? "Save" : "Add"}</Button>
          </div>
        </section>
      )}

      {proposals && (
        <section className="ps-pmi-form" aria-label={phrase("Proposed annotations")}>
          <h4>{phrase("Auto-dimension:")} {proposals.length} proposed</h4>
          {!proposals.length ? <p className="ps-analysis-hint">{phrase("Nothing to add: the part already has this scheme.")}</p> : (
            <ul className="ps-pmi-proposals">
              {proposals.map((p, i) => <li key={i}><Checkbox checked={p.on} onCheckedChange={(on) => setProposals(proposals.map((q, k) => (k === i ? { ...q, on } : q)))} label={p.reason} /></li>)}
            </ul>
          )}
          <div className="ps-analysis-row ps-analysis-actions">
            <Button size="sm" variant="ghost" onClick={() => setProposals(null)}>{phrase("Cancel")}</Button>
            <Button size="sm" variant="primary" onClick={applyProposals} {...why(readOnly ?? (!proposals.some((p) => p.on) && "Tick the proposals to add."))}>{phrase("Add selected")}</Button>
          </div>
        </section>
      )}

      <section aria-label={phrase("Annotations")}>
        <h4>Annotations ({ids.length})</h4>
        {error && <p className="ps-analysis-error" role="alert">{error}</p>}
        {!ids.length ? <p className="ps-analysis-hint">{phrase("None yet. Select a face and add one, or let Auto-dimension propose a scheme.")}</p> : !rows ? <Spinner size={12} label="Checking the annotations" /> : (
          <ul className="ps-pmi-list">
            {ids.map((id) => {
              const it = items[id];
              const r = rowOf(id);
              const on = (it.refs ?? []).some((x) => c.selection.has(x));
              return (
                <li key={id} className="ps-pmi-item" aria-current={on}>
                  <Badge size="sm" tone={r?.status === "error" ? "danger" : r?.status === "warning" ? "warning" : "success"}>{r?.status === "error" ? "Broken" : r?.status === "warning" ? "Check" : "OK"}</Badge>
                  <button type="button" className="ps-analysis-face" onClick={() => c.setSelection(new Set([...(it.refs ?? []), ...(it.refs2 ?? [])]))} title={phrase("Select its faces and edges")}>
                    <span className="ps-pmi-text">{r?.text ?? describePmi(it)}</span>
                  </button>
                  <span className="ps-analysis-row">
                    <IconButton size={24} label="Edit" icon={Pencil} onClick={() => start(it.type, { id, item: it })} {...why(readOnly)} />
                    <IconButton size={24} label="Delete" icon={Trash2} onClick={() => remove(id)} {...why(readOnly)} />
                  </span>
                  {(r?.message || r?.warnings) && <p>{r?.message ?? r?.warnings?.join(" ")}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label={phrase("Annotation views")}>
        <h4>Views ({Object.keys(views).length})</h4>
        <ul className="ps-pmi-proposals">
          {Object.entries(views).map(([id, v]) => <li key={id}><button type="button" className="ps-analysis-face" onClick={() => restore(v)}>{v.name}</button></li>)}
        </ul>
        <Button size="sm" variant="ghost" icon={Camera} onClick={capture} {...why(readOnly)}>{phrase("Capture view")}</Button>
      </section>

      <div className="ps-analysis-row ps-analysis-actions">
        <Button size="sm" variant="secondary" icon={Sparkles} onClick={() => void propose()} {...why(readOnly)}>{phrase("Auto-dimension")}</Button>
        <Button size="sm" variant="primary" icon={Download} loading={exporting} onClick={() => void exportStep()} {...why(!ids.length && "Add annotations first; plain STEP is in the Export menu.")}>{phrase("Export STEP AP242")}</Button>
      </div>
    </div>
  );
}
