/**
 * The Manufacture tab's other dialogs: the setup (part, work coordinates,
 * stock, machine) as a floating card like the operation dialog, and the tool
 * library and post-processor as modal dialogs, since they are documents of
 * their own rather than a model edit (Fusion 360's Tool Library and Post
 * Process dialogs are modal too).
 */
import { phrase } from "../i18n";
import { ClipboardCopy, Download, FlaskConical, Plus, SlidersHorizontal, Trash2, Upload } from "lucide-react";
import { Fragment, useRef, useState } from "react";
import { strFromU8, unzipSync } from "fflate";
import { importToolLibrary, POSTS, type ImportedTools, type CamDeviation, type CamPost, type CamSetup, type CamTool, type ToolKind, type WcsOrigin } from "@graphicad/ai-core";
import { Badge, Button, Checkbox, Dialog, Field, FloatingPanel, IconButton, Input, NumberInput, RefField, Segmented, Select, Table } from "../ui";
import { openHelp } from "../learn/help";
import { offWhen } from "../tabs/offWhen";
import { CamSetup as SetupGlyph } from "./icons";

const n = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

// ------------------------------------------------------------------ setup

export interface SetupDialogProps {
  setup: CamSetup & { id: string };
  editing: boolean;
  sources: { value: string; label: string; disabledReason?: string }[];
  parts: { value: string; label: string }[];
  materials: { id: string; name: string }[];
  posts: { value: string; label: string }[];
  zFaceLabel: string | null;
  picking: boolean;
  onPicking: (on: boolean) => void;
  onChange: (patch: Partial<CamSetup>) => void;
  onDone: () => void;
  onCancel: () => void;
  readOnly: boolean;
  note: string | null;
}

const ORIGINS: { value: WcsOrigin; label: string }[] = [
  { value: "stock_top_center", label: "Stock top, centre" },
  { value: "stock_top_corner", label: "Stock top, front-left corner" },
  { value: "stock_bottom_center", label: "Stock bottom, centre" },
  { value: "part_top_center", label: "Part top, centre" },
  { value: "model", label: "Model origin" },
];

export function SetupDialog(p: SetupDialogProps) {
  const s = p.setup;
  const ro = p.readOnly;
  const off = s.stock.offsets ?? {};
  const setStock = (patch: Partial<CamSetup["stock"]>) => p.onChange({ stock: { ...s.stock, ...patch } });
  const setOff = (k: "side" | "top" | "bottom", v: number | null) => setStock({ offsets: { ...off, [k]: v ?? 0 } });
  const numField = (label: string, value: number | string, set: (v: number | null) => void, unit = "mm", step = 0.5) => (
    <Field label={label} orientation="horizontal" className="cam-field">
      <NumberInput size={28} value={value} unit={unit} step={step} disabled={ro} onChange={(t, v) => set(t.trim() === "" ? null : v != null && Number.isFinite(v) ? v : null)} />
    </Field>
  );
  return (
    <FloatingPanel title={p.editing ? "Edit setup" : "Setup"} icon={SetupGlyph} name={s.name} nameLabel="Setup name" onNameChange={ro ? undefined : (name) => p.onChange({ name })}
      typeLabel="Setup" onDone={p.onDone} onCancel={p.onCancel} onHelp={() => openHelp("tool:cam-setup")} persistKey="cam.setup" className="cam-op-dialog" width={340}
      doneDisabledReason={ro ? "You can view this document but not change it" : !s.source.tab ? "Choose the part to machine" : undefined}>
      <div className="cam-op-body">
        <section className="cam-op-section" aria-label={phrase("Part")}>
          <Field label="Part from" orientation="horizontal" className="cam-field">
            <Select size={28} aria-label={phrase("Part from")} value={s.source.tab} disabled={ro} placeholder={phrase("Choose a tab")}
              options={p.sources.map((o) => ({ value: o.value, label: o.disabledReason ? `${o.label} (needs a server)` : o.label, disabled: !!o.disabledReason }))}
              onValueChange={(tab) => p.onChange({ source: { tab, part: null } })} />
          </Field>
          {p.parts.length > 1 && (
            <Field label="Part" orientation="horizontal" className="cam-field">
              <Select size={28} aria-label={phrase("Part")} value={s.source.part ?? p.parts[0].value} disabled={ro} options={p.parts} onValueChange={(part) => p.onChange({ source: { ...s.source, part } })} />
            </Field>
          )}
          <Field label="Material" orientation="horizontal" className="cam-field">
            <Select size={28} aria-label={phrase("Material")} value={s.material ?? "aluminium-6061"} disabled={ro} options={p.materials.map((m) => ({ value: m.id, label: m.name }))} onValueChange={(material) => p.onChange({ material })} />
          </Field>
        </section>
        <section className="cam-op-section" aria-label={phrase("Work coordinates")}>
          <h3 className="cam-op-h">{phrase("Work coordinates")}</h3>
          <RefField label="Top face (Z axis)" active={p.picking} refs={s.wcs.z_face && p.zFaceLabel ? [{ ref: s.wcs.z_face, label: p.zFaceLabel }] : []}
            prompt="Model +Z. Click a flat face to point Z out of it" onActivate={() => p.onPicking(true)} onRemove={() => p.onChange({ wcs: { ...s.wcs, z_face: null } })} disabled={ro} id="cam-setup-z" />
          <Checkbox checked={!!s.wcs.flip} disabled={ro} label="Flip (machine the other side)" onCheckedChange={(flip) => p.onChange({ wcs: { ...s.wcs, flip } })} />
          {numField("Rotate about Z", n(s.wcs.rotate), (v) => p.onChange({ wcs: { ...s.wcs, rotate: v ?? 0 } }), "°", 90)}
          <Field label="Origin" orientation="horizontal" className="cam-field">
            <Select size={28} aria-label={phrase("Origin")} value={s.wcs.origin} disabled={ro} options={ORIGINS} onValueChange={(v) => p.onChange({ wcs: { ...s.wcs, origin: v as WcsOrigin } })} />
          </Field>
          <Field label="Work offset" orientation="horizontal" className="cam-field">
            <Select size={28} aria-label={phrase("Work offset")} value={String(s.work_offset ?? 54)} disabled={ro} options={[54, 55, 56, 57, 58, 59].map((g) => ({ value: String(g), label: `G${g}` }))} onValueChange={(v) => p.onChange({ work_offset: Number(v) })} />
          </Field>
        </section>
        <section className="cam-op-section" aria-label={phrase("Stock")}>
          <h3 className="cam-op-h">{phrase("Stock")}</h3>
          <Field label="Size" orientation="horizontal" className="cam-field">
            <Segmented size={28} aria-label={phrase("Stock size")} value={s.stock.mode} disabled={ro} onValueChange={(mode) => setStock({ mode: mode as "relative" | "fixed", size: mode === "fixed" ? s.stock.size ?? [70, 70, 8] : s.stock.size })}
              options={[{ value: "relative", label: "Around the part" }, { value: "fixed", label: "Fixed" }]} />
          </Field>
          <Field label="Shape" orientation="horizontal" className="cam-field">
            <Segmented size={28} aria-label={phrase("Stock shape")} value={s.stock.shape ?? "box"} disabled={ro || s.stock.mode === "fixed"} onValueChange={(shape) => setStock({ shape: shape as "box" | "cylinder" })}
              options={[{ value: "box", label: "Box" }, { value: "cylinder", label: "Cylinder" }]} />
          </Field>
          {s.stock.mode === "fixed" ? (
            <div className="cam-op-row">
              {(["X", "Y", "Z"] as const).map((a, k) => numField(a, n(s.stock.size?.[k], 10), (v) => setStock({ size: (s.stock.size ?? [70, 70, 8]).map((x, i) => (i === k ? v ?? x : x)) as [number, number, number] })))}
            </div>
          ) : (
            <>
              {numField("Sides", n(off.side, 2), (v) => setOff("side", v))}
              {numField("Bottom", n(off.bottom, 0), (v) => setOff("bottom", v))}
            </>
          )}
          {numField("Above the part", n(off.top, 1), (v) => setOff("top", v))}
        </section>
        <section className="cam-op-section" aria-label={phrase("Machine")}>
          <h3 className="cam-op-h">{phrase("Machine and program")}</h3>
          <Field label="Post" orientation="horizontal" className="cam-field">
            <Select size={28} aria-label={phrase("Post")} value={s.post ?? "grbl"} disabled={ro} options={p.posts} onValueChange={(post) => p.onChange({ post })} />
          </Field>
          {numField("Program number", n(s.program, 1001), (v) => p.onChange({ program: Math.round(v ?? 1001) }), "", 1)}
          {numField("Clearance height", n(s.clearance, 10), (v) => p.onChange({ clearance: v ?? 10 }))}
          {numField("Retract height", n(s.retract, 2), (v) => p.onChange({ retract: v ?? 2 }))}
          {numField("Rapid rate", n(s.machine?.rapid_rate, 5000), (v) => p.onChange({ machine: { ...s.machine, rapid_rate: v ?? 5000 } }), "mm/min", 100)}
          {numField("Max spindle speed", n(s.machine?.max_rpm, 24000), (v) => p.onChange({ machine: { ...s.machine, max_rpm: v ?? 24000 } }), "rpm", 1000)}
        </section>
        {p.note && <p className="cam-op-note" role="note">{p.note}</p>}
      </div>
    </FloatingPanel>
  );
}

// ------------------------------------------------------------------ tool library

export interface ToolLibraryProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  tools: (CamTool & { id: string })[];
  library: Record<string, CamTool>;
  inUse: Set<string>;
  readOnly: boolean;
  onAdd: (id: string, tool: CamTool) => void;
  onChange: (id: string, tool: CamTool) => void;
  onDelete: (id: string) => void;
  /** Tools read from a Fusion tool library (.json, .tools) or a CSV. */
  onImport?: (r: ImportedTools) => void;
}

/** A tool library file's text: a .tools file is a zip holding the JSON. */
export async function toolLibraryText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(bytes);
    const json = Object.keys(files).find((n) => n.toLowerCase().endsWith(".json")) ?? Object.keys(files)[0];
    if (!json) throw new Error("The archive is empty.");
    return strFromU8(files[json]);
  }
  return new TextDecoder().decode(bytes);
}

const KINDS: { value: ToolKind; label: string }[] = [
  { value: "flat", label: "Flat end mill" },
  { value: "ball", label: "Ball end mill" },
  { value: "bull", label: "Bull-nose end mill" },
  { value: "chamfer", label: "Chamfer mill" },
  { value: "drill", label: "Drill" },
  { value: "spot", label: "Spot drill" },
];

export function ToolLibraryDialog(p: ToolLibraryProps) {
  const ro = p.readOnly;
  const [view, setView] = useState<"document" | "library">("document");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const used = new Set(p.tools.map((t) => t.id));
  const pickFile = async (f: File | undefined) => {
    if (!f || !p.onImport) return;
    setImportError(null);
    try {
      const r = importToolLibrary(await toolLibraryText(f));
      if (!r.tools.length) throw new Error(r.skipped.length ? `none of its ${r.skipped.length} tools is a kind gc-cam models` : "it lists no tools");
      p.onImport(r);
      setView("document");
    } catch (e) {
      setImportError(`${f.name} could not be imported: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const cell = (t: CamTool & { id: string }, k: keyof CamTool, unit = "mm", step = 0.1, integer = false) => (
    <NumberInput size={24} value={(t[k] as number | undefined) ?? ""} unit={unit} step={step} integer={integer} disabled={ro} aria-label={`${String(k).replace("_", " ")} of ${t.name}`}
      onChange={(_s, v) => v != null && Number.isFinite(v) && p.onChange(t.id, { ...t, [k]: v })} />
  );
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange} title={phrase("Tool library")} size={800}
      description="Tools this document uses, and the starter library to add from. Sizes are millimetres; stick-out is from the holder face to the tip."
      footer={<Button variant="primary" onClick={() => p.onOpenChange(false)}>{phrase("Done")}</Button>}>
      <div className="cam-tools">
        <div className="cam-tools-head">
          <Segmented aria-label={phrase("Show")} value={view} onValueChange={(v) => setView(v as "document" | "library")}
            options={[{ value: "document", label: `This document (${p.tools.length})` }, { value: "library", label: "Starter library" }]} />
          {p.onImport && (
            <>
              <Button size="sm" variant="secondary" icon={Upload} {...offWhen(ro ? "You can view this document but not change it" : null)} onClick={() => file.current?.click()}
                title={phrase("A Fusion tool library (.json or .tools) or a CSV with a header row")}>{phrase("Import library…")}</Button>
              <input ref={file} type="file" hidden accept=".json,.tools,.csv,.txt" aria-label={phrase("Tool library file")} onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ""; }} />
            </>
          )}
        </div>
        {importError && <p className="cam-op-note" role="alert">{importError}</p>}
        {view === "document" ? (
          p.tools.length ? (
            <Table flush className="cam-tools-table" aria-label={phrase("Document tools")}>
              <thead><tr><th>T</th><th>{phrase("Name")}</th><th>{phrase("Type")}</th><th className="num">{phrase("Diameter")}</th><th className="num">{phrase("Flutes")}</th><th className="num">{phrase("Flute length")}</th><th className="num">{phrase("Stick-out")}</th><th><span className="ui-sr-only">{phrase("Actions")}</span></th></tr></thead>
              <tbody>
                {p.tools.sort((a, b) => a.number - b.number).map((t) => {
                  const open = expandedId === t.id;
                  const hasTip = t.kind === "chamfer" || t.kind === "drill" || t.kind === "spot";
                  return (
                  <Fragment key={t.id}>
                    <tr>
                      <td className="cam-tools-t">{cell(t, "number", "", 1, true)}</td>
                      <td><Input size={24} value={t.name} disabled={ro} aria-label={`Name of tool ${t.number}`} onChange={(e) => p.onChange(t.id, { ...t, name: e.target.value })} /></td>
                      <td><Select size={24} aria-label={`Type of ${t.name}`} value={t.kind} disabled={ro} options={KINDS} onValueChange={(kind) => p.onChange(t.id, { ...t, kind: kind as ToolKind })} /></td>
                      <td className="num">{cell(t, "diameter")}</td>
                      <td className="num">{cell(t, "flutes", "", 1, true)}</td>
                      <td className="num">{cell(t, "flute_length")}</td>
                      <td className="num">{cell(t, "stickout")}</td>
                      <td>
                        <IconButton icon={SlidersHorizontal} label={`Geometry & holder for ${t.name}`} description="Edit corner radius, tip angle, shank, and holder dimensions" size={24}
                          aria-expanded={open} onClick={() => setExpandedId(open ? null : t.id)} />
                        <IconButton icon={Trash2} label={`Delete ${t.name}`} size={24}
                          {...offWhen(ro ? "You can view this document but not change it" : p.inUse.has(t.id) ? "An operation uses this tool" : null)}
                          onClick={() => p.onDelete(t.id)} />
                      </td>
                    </tr>
                    {open && (
                      <tr className="cam-tools-detail">
                        <td colSpan={8}>
                          <div className="cam-op-row">
                            {t.kind === "bull" && (
                              <Field label="Corner radius" className="cam-field">{cell(t, "corner_radius")}</Field>
                            )}
                            {hasTip && (
                              <>
                                <Field label="Tip angle" className="cam-field">{cell(t, "tip_angle", "°", 1)}</Field>
                                <Field label="Tip diameter" className="cam-field">{cell(t, "tip_diameter")}</Field>
                              </>
                            )}
                            <Field label="Shank dia." className="cam-field">{cell(t, "shank_diameter")}</Field>
                            <Field label="Overall length" className="cam-field">{cell(t, "overall_length")}</Field>
                            <Field label="Holder dia." className="cam-field">{cell(t, "holder_diameter")}</Field>
                            <Field label="Holder length" className="cam-field">{cell(t, "holder_length")}</Field>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                  );
                })}
              </tbody>
            </Table>
          ) : (
            <p className="cam-op-note">{phrase("No tools yet. Operations add tools from the starter library as you choose them, or add some from the Starter library list.")}</p>
          )
        ) : (
          <Table flush className="cam-tools-table" aria-label={phrase("Starter library")}>
            <thead><tr><th>T</th><th>{phrase("Tool")}</th><th className="num">{phrase("Flutes")}</th><th className="num">{phrase("Flute length")}</th><th>{phrase("Material")}</th><th><span className="ui-sr-only">{phrase("Actions")}</span></th></tr></thead>
            <tbody>
              {Object.entries(p.library).map(([id, t]) => (
                <tr key={id}>
                  <td>T{t.number}</td>
                  <td>{t.name}</td>
                  <td className="num">{t.flutes}</td>
                  <td className="num">{t.flute_length} mm</td>
                  <td>{t.material === "hss" ? "HSS" : "Carbide"}</td>
                  <td>
                    {used.has(id) ? <Badge size="sm" tone="success">{phrase("In this document")}</Badge> : (
                      <Button size="sm" variant="secondary" icon={Plus} {...offWhen(ro ? "You can view this document but not change it" : null)} onClick={() => p.onAdd(id, t)}>{phrase("Add")}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ post process

export interface PostDialogProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  posts: (CamPost & { id: string })[];
  post: string;
  onPost: (id: string) => void;
  units: "mm" | "inch";
  onUnits: (u: "mm" | "inch") => void;
  result: { text: string; lines: number; warnings: string[]; file: string } | { error: string } | null;
  busy: boolean;
  onDownload: () => void;
  onCopy: () => void;
  check: { state: "idle" | "working" } | { state: "done"; deviation: CamDeviation | null; events: number; moves: number } | { state: "error"; error: string };
  onCheck: () => void;
  disabledReason: string | null;
}

export function PostDialog(p: PostDialogProps) {
  const ok = p.result && !("error" in p.result) ? p.result : null;
  const options = [...POSTS.map((x) => ({ value: x.id as string, label: x.name })), ...p.posts.map((x) => ({ value: x.id, label: `${x.name} (custom)` }))];
  const description = POSTS.find((x) => x.id === p.post)?.description ?? p.posts.find((x) => x.id === p.post)?.base;
  const mm3 = (v: number) => `${(Math.round(v * 1000) / 1000).toFixed(3)} mm`;
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange} title={phrase("Post process")} size={800}
      description="Writes the setup's toolpaths as G-code for your machine's controller."
      footer={
        <>
          <Button variant="secondary" icon={FlaskConical} onClick={p.onCheck} disabled={!ok || p.check.state === "working"} disabledReason={!ok ? "Post the program first" : "Checking…"}>{phrase("Check the program")}</Button>
          <Button variant="secondary" icon={ClipboardCopy} onClick={p.onCopy} disabled={!ok} disabledReason="Post the program first">{phrase("Copy")}</Button>
          <Button variant="primary" icon={Download} onClick={p.onDownload} disabled={!ok || !!p.disabledReason} disabledReason={p.disabledReason ?? "Post the program first"}>{ok ? `Download ${ok.file}` : "Download"}</Button>
        </>
      }>
      <div className="cam-post">
        <div className="cam-post-row">
          <Field label="Post-processor" className="cam-field">
            <Select size={28} aria-label={phrase("Post-processor")} value={p.post} options={options} onValueChange={p.onPost} />
          </Field>
          <Field label="Units" className="cam-field">
            <Segmented size={28} aria-label={phrase("Units")} value={p.units} onValueChange={(u) => p.onUnits(u as "mm" | "inch")} options={[{ value: "mm", label: "mm (G21)" }, { value: "inch", label: "inch (G20)" }]} />
          </Field>
        </div>
        {description && <p className="cam-op-note">{description}</p>}
        {p.result && "error" in p.result && <p className="cam-post-error" role="alert">{p.result.error}</p>}
        {ok && (
          <>
            <p className="cam-op-note" role="status">{`${ok.lines.toLocaleString()} lines`}{ok.warnings.length ? ` · ${ok.warnings.join(" · ")}` : ""}</p>
            <pre className="cam-post-text" tabIndex={0} aria-label={phrase("G-code preview")}>{ok.text.split("\n").slice(0, 400).join("\n")}{ok.lines > 400 ? "\n…" : ""}</pre>
          </>
        )}
        {p.busy && <p className="cam-op-note" role="status">{phrase("Posting…")}</p>}
        {p.check.state === "done" && (
          <div className="cam-post-check" role="status">
            <strong>{p.check.events ? `${p.check.events} collision or gouge event${p.check.events === 1 ? "" : "s"}` : "No collisions or gouges"}</strong>
            {p.check.deviation && (
              <span>{` · read back ${p.check.moves.toLocaleString()} moves; floors and tops within ${mm3(Math.max(p.check.deviation.max_excess, p.check.deviation.max_gouge))} (gouge ${mm3(p.check.deviation.max_gouge)}); walls within ${mm3(p.check.deviation.wall_max)} of the part`}</span>
            )}
          </div>
        )}
        {p.check.state === "error" && <p className="cam-post-error" role="alert">{p.check.error}</p>}
      </div>
    </Dialog>
  );
}
