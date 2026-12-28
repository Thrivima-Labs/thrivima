/**
 * The import dialog (lazy): choose or receive a STEP/IGES file, upload it
 * with real progress, read what is inside (parts, instances, unit, size),
 * choose what to make, and make it as one batch op (one undo step). It stays
 * open, with progress, until the tabs exist and the first Component has
 * regenerated on the server, so a 20 MB assembly never looks frozen.
 */
import { phrase } from "../i18n";
import { askAssistant } from "../ai/ask";
import { stlRebuildPrompt } from "../ai/agent/meshViews";
import { type ImportMode, importableParts, planImport } from "@graphicad/ai-core";
import { Boxes, FileUp, Layers, Package, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import type { DocSession } from "../doc/session";
import { orderedTabs, type Op } from "../doc/types";
import { local } from "../kernel/local";
import { Badge, Button, Checkbox, Dialog, Field, friendlyError, plural, ProgressBar, RadioCards, Segmented, Select, toast } from "../ui";
import { DRAWING_ACCEPT, IMPORT_ACCEPT, type ImportTarget, isCadFileName, isDrawingFileName } from "./bus";
import { analyzeBlob, formatBytes, formatVolume, type ImportAnalysis, measureVolumes, unitText, uploadBlob } from "./upload";
import "../styles/import.css";

export interface ImportDialogProps {
  docId: string;
  branch: string;
  session: DocSession;
  target: ImportTarget;
  file?: File;
  /** Open a tab after the import. */
  openTab: (tabId: string) => void;
  onClose: () => void;
  /** A DXF or DWG was chosen: hand it to the drawing import (absent when replacing a model file). */
  onDrawing?: (file: File) => void;
}

type Stage =
  | { s: "pick" }
  | { s: "upload"; sent: number; total: number }
  | { s: "analyze" }
  | { s: "options"; analysis: ImportAnalysis }
  | { s: "import"; step: string }
  | { s: "error"; message: string };

/** More distinct parts than this and an assembly puts them in one Component by default. */
const STUDIO_PER_PART_MAX = 24;

let counter = 0;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, "0")}${(++counter).toString(36)}`;

function waitSaved(session: DocSession, timeoutMs = 60000): Promise<void> {
  return new Promise((resolve) => {
    if (!session.saving()) return resolve();
    const t = setTimeout(done, timeoutMs);
    const off = session.subscribe(() => {
      if (!session.saving()) done();
    });
    function done() {
      clearTimeout(t);
      off();
      resolve();
    }
  });
}

function sizeText(a: ImportAnalysis, scale = 1): string {
  const b = a.summary.bbox;
  if (!b) return "no size";
  // check-ui-allow glyph-icon: the multiplication sign between dimensions, not an icon
  return `${b[1].map((v, i) => ((v - b[0][i]) * scale).toFixed(1)).join(" × ")} mm`;
}

type StlUnit = "mm" | "cm" | "in" | "m";
const STL_UNIT_SCALE: Record<StlUnit, number> = { mm: 1, cm: 10, in: 25.4, m: 1000 };
const STL_UNIT_LABEL: Record<StlUnit, string> = { mm: "millimetres", cm: "centimetres", in: "inches", m: "metres" };


export default function ImportDialog(p: ImportDialogProps) {
  const [stage, setStage] = useState<Stage>({ s: "pick" });
  const [file, setFile] = useState<File | null>(p.file ?? null);
  const [hash, setHash] = useState<string | null>(null);
  const isStudio = p.target.kind === "studio";
  const isAssembly = p.target.kind === "assembly";
  const isReplace = p.target.kind === "replace";
  const [mode, setMode] = useState<ImportMode>(isStudio ? "parts" : "assembly");
  const [studios, setStudios] = useState<"per_part" | "single">("per_part");
  const [product, setProduct] = useState<string>("");
  const [heal, setHeal] = useState(true);
  const [colors, setColors] = useState(true);
  const [yUp, setYUp] = useState(false);
  const [stlUnit, setStlUnit] = useState<StlUnit>("mm");
  const [rebuildParametric, setRebuildParametric] = useState(false);
  /** The placed parts' total volume, measured once the options show (null: not asked). */
  const [volume, setVolume] = useState<number | "busy" | "failed" | null>(null);
  const abort = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const t0 = useRef(0);

  useEffect(() => () => abort.current?.abort(), []);

  const start = async (f: File) => {
    if (p.onDrawing && isDrawingFileName(f.name)) {
      p.onDrawing(f);
      return;
    }
    setFile(f);
    if (!isCadFileName(f.name)) {
      setStage({ s: "error", message: `${f.name} is not a STEP, IGES or STL file. Choose a .step, .stp, .iges, .igs or .stl file.` });
      return;
    }
    setStlUnit("mm");
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    t0.current = performance.now();
    try {
      setStage({ s: "upload", sent: 0, total: f.size });
      const up = await uploadBlob(p.docId, f, (sent, total) => setStage({ s: "upload", sent, total }), ac.signal);
      setHash(up.hash);
      setStage({ s: "analyze" });
      const a = await analyzeBlob(p.docId, up.hash, true, ac.signal);
      if (isReplace) return replace(up.hash, f.name);
      const parts = importableParts(a);
      setStudios(parts.length > STUDIO_PER_PART_MAX ? "single" : "per_part");
      if (!isStudio && !isAssembly) setMode(a.summary.instances > 1 ? "assembly" : "part");
      if (parts.length === 1 && isStudio) setMode("part");
      setProduct(a.products[parts[0]]?.id ?? "");
      setStage({ s: "options", analysis: a });
      // Measured after the options show, so reading a large assembly is not held up by it.
      setVolume("busy");
      measureVolumes(p.docId, up.hash, true, ac.signal).then(
        (v) => setVolume(v.placed_mm3),
        (e) => (e as { name?: string }).name !== "AbortError" && setVolume("failed"),
      );
    } catch (e) {
      if ((e as { name?: string }).name === "AbortError") return;
      setStage({ s: "error", message: friendlyError(e, { 413: "The file is larger than this server accepts.", fallback: "The file could not be read." }) });
    }
  };

  // A file handed in (drop, dashboard) starts at once.
  useEffect(() => {
    if (p.file) void start(p.file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replace = (h: string, name: string) => {
    if (p.target.kind !== "replace") return;
    const { tabId, featureId, onUploaded } = p.target;
    if (onUploaded) {
      onUploaded(h, name);
      p.onClose();
      return;
    }
    const ok = p.session.apply(
      {
        op: "batch",
        ops: [
          { op: "set_param", tab: tabId, feature: featureId, key: "blob", value: { t: "text", v: h } },
          { op: "set_param", tab: tabId, feature: featureId, key: "file_name", value: { t: "text", v: name } },
        ],
      },
      { label: `Replace file with ${name}` },
    );
    if (!ok) {
      setStage({ s: "error", message: "The feature could not be changed. Nothing was replaced." });
      return;
    }
    toast({ title: `Replaced with ${name}`, description: "Parts keep their ids where the new file has the same structure." });
    p.onClose();
  };

  const doImport = async (a: ImportAnalysis) => {
    if (!hash || !file) return;
    const doc = p.session.doc();
    const tabs = orderedTabs(doc);
    let plan;
    try {
      plan = planImport({
        analysis: a,
        hash,
        fileName: file.name,
        mode: isAssembly ? "assembly" : mode,
        studios,
        product,
        unit: a.format === "stl" ? stlUnit : undefined,
        heal,
        colors,
        yUp,
        documentId: doc.id,
        tabs,
        intoStudio: isStudio ? p.target.kind === "studio" ? p.target.tabId : undefined : undefined,
        intoAssembly: p.target.kind === "assembly" ? p.target.tabId : undefined,
        newId: (prefix) => newId(prefix === "ps" ? "ps" : prefix),
        between: local.orderKeyBetween,
      });
    } catch (e) {
      setStage({ s: "error", message: friendlyError(e) });
      return;
    }
    setStage({ s: "import", step: "Creating tabs…" });
    const label = `Import ${file.name}`;
    if (!p.session.apply(plan.op as Op, { label })) {
      setStage({ s: "error", message: "The import could not be added to the document. Nothing was changed." });
      return;
    }
    await waitSaved(p.session);
    if (!p.session.doc().tabs[plan.open]) {
      setStage({ s: "error", message: "The server did not accept the import. Nothing was changed." });
      return;
    }
    p.openTab(plan.open);
    setStage({ s: "import", step: "Building geometry…" });
    try {
      // The first studio's regeneration is what the view waits for; asking here
      // keeps the progress honest and warms the server for the rest.
      await api("POST", `/documents/${encodeURIComponent(p.docId)}/branches/${encodeURIComponent(p.branch)}/regenerate`, { tab_id: plan.studios[0] });
    } catch {
      /* the view shows its own error */
    }
    const secs = ((performance.now() - t0.current) / 1000).toFixed(1);
    toast({
      title: `Imported ${file.name}`,
      description:
        plan.instances > 0
          ? `${plural(plan.bodies.length, "part", "parts")} and ${plural(plan.instances, "instance", "instances")} in ${secs} s. Undo removes the whole import.`
          : `${plural(plan.bodies.length, "part", "parts")} in ${secs} s. Undo removes the whole import.`,
    });
    const shouldRebuild = a.format === "stl" && rebuildParametric && plan.studios.length > 0;
    const targetStudio = plan.studios[0];
    p.onClose();
    if (shouldRebuild && targetStudio) {
      askAssistant({
        prompt: stlRebuildPrompt(file.name),
        send: true,
        target: { docId: p.docId, tabId: targetStudio },
      });
    }
  };

  const title = isReplace ? "Replace file" : isAssembly ? "Insert from file" : "Import file";
  const a = stage.s === "options" ? stage.analysis : null;
  const parts = useMemo(() => (a ? importableParts(a) : []), [a]);
  const partOptions = useMemo(() => (a ? parts.map((k) => ({ value: a.products[k].id, label: a.products[k].display_name })) : []), [a, parts]);

  const modeOptions = [
    { value: "assembly" as const, label: "Assembly", description: "Components for the parts and an Assembly with every instance where the file puts it.", icon: Boxes },
    { value: "parts" as const, label: "Parts only", description: "Every distinct part once, in one Component.", icon: Layers },
    { value: "part" as const, label: "A single part", description: "One part of the file in its own Component.", icon: Package },
  ].filter((o) => (isStudio ? o.value !== "assembly" : true));

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !(stage.s === "import")) {
          abort.current?.abort();
          p.onClose();
        }
      }}
      title={title}
      size={560}
      className="im-dialog"
      description={isReplace ? "Upload a new version of the file. The feature keeps its settings." : "STEP (.step, .stp), IGES (.iges, .igs) or STL (.stl). Geometry comes in in millimetres."}
      onSubmit={() => {
        if (a) void doImport(a);
      }}
      footer={
        <>
          <Button variant="secondary" disabled={stage.s === "import"} disabledReason="Finishing the import" onClick={() => {
            abort.current?.abort();
            p.onClose();
          }}>
            {phrase("Cancel")}
          </Button>
          {a && (
            <Button variant="primary" type="submit" icon={FileUp} disabled={mode === "part" && !product} disabledReason="Choose a part">
              {isAssembly ? "Insert" : "Import"}
            </Button>
          )}
          {stage.s === "error" && file && (
            <Button variant="primary" icon={RotateCcw} onClick={() => void start(file)}>
              {phrase("Try again")}
            </Button>
          )}
        </>
      }
    >
      <input ref={inputRef} type="file" accept={p.onDrawing ? `${IMPORT_ACCEPT},${DRAWING_ACCEPT}` : IMPORT_ACCEPT} hidden aria-hidden="true" tabIndex={-1} onChange={(e) => {
        const f = e.currentTarget.files?.[0];
        e.currentTarget.value = "";
        if (f) void start(f);
      }} />
      {file && (
        <div className="im-file" aria-live="polite">
          <span className="im-file-name ui-truncate" title={file.name}>{file.name}</span>
          <span className="im-file-size num">{formatBytes(file.size)}</span>
        </div>
      )}
      {(stage.s === "pick" || stage.s === "error") && (
        <div className="im-pick">
          {stage.s === "error" && (
            <p className="im-error" role="alert">
              {stage.message}
            </p>
          )}
          <Button variant={stage.s === "pick" ? "primary" : "secondary"} icon={FileUp} onClick={() => inputRef.current?.click()}>
            {file ? "Choose another file…" : "Choose file…"}
          </Button>
          <p className="im-hint">{phrase("Or drop a file anywhere on the document.")}</p>
        </div>
      )}
      {stage.s === "upload" && (
        <div className="im-progress">
          <ProgressBar value={stage.sent} max={stage.total || 1} size={4} label="Uploading" />
          <p className="im-step num">
            {phrase("Uploading…")} {formatBytes(stage.sent)} of {formatBytes(stage.total)}
          </p>
        </div>
      )}
      {stage.s === "analyze" && (
        <div className="im-progress">
          <ProgressBar size={4} label="Reading the file" />
          <p className="im-step">{phrase("Reading the file… large assemblies take a few seconds.")}</p>
        </div>
      )}
      {stage.s === "import" && (
        <div className="im-progress">
          <ProgressBar size={4} label="Importing" />
          <p className="im-step">{stage.step}</p>
        </div>
      )}
      {a && (
        <div className="im-options">
          <dl className="im-summary">
            <div>
              <dt>{phrase("Parts")}</dt>
              <dd className="num">{a.summary.parts}</dd>
            </div>
            <div>
              <dt>{phrase("Instances")}</dt>
              <dd className="num">{a.summary.instances}</dd>
            </div>
            <div>
              <dt>{phrase("Unit")}</dt>
              <dd>{a.format === "stl" ? STL_UNIT_LABEL[stlUnit] : unitText(a.unit)}</dd>
            </div>
            <div>
              <dt>{phrase("Size")}</dt>
              <dd className="num">{sizeText(a, a.format === "stl" ? STL_UNIT_SCALE[stlUnit] : 1)}</dd>
            </div>
            <div>
              <dt>{phrase("Volume")}</dt>
              <dd className="num" aria-live="polite" data-volume={typeof volume === "number" ? Math.round(volume * (a.format === "stl" ? STL_UNIT_SCALE[stlUnit] ** 3 : 1)) : undefined}>
                {volume === "busy" || volume == null ? "Measuring…" : volume === "failed" ? "Could not be measured" : formatVolume(volume * (a.format === "stl" ? STL_UNIT_SCALE[stlUnit] ** 3 : 1))}
              </dd>
            </div>
          </dl>
          {a.warnings.length > 0 && (
            <ul className="im-warnings">
              {a.warnings.map((w) => (
                <li key={w}>
                  <Badge tone="warning" size="sm">{phrase("Note")}</Badge> {w}
                </li>
              ))}
            </ul>
          )}
          {!isAssembly && (
            <RadioCards label="Make" options={modeOptions} value={mode} onValueChange={(v) => setMode(v)} />
          )}
          {(mode === "assembly" || isAssembly) && (
            <Field label="Components" hint={studios === "single" ? `All ${plural(parts.length, "part", "parts")} in one Component.` : `${plural(parts.length, "Component", "Components")}, one per part.`}>
              <Segmented
                aria-label={phrase("Components")}
                value={studios}
                onValueChange={(v) => setStudios(v as "per_part" | "single")}
                options={[
                  { value: "per_part", label: "One per part" },
                  { value: "single", label: "One for all parts" },
                ]}
              />
            </Field>
          )}
          {mode === "part" && !isAssembly && (
            <Field label="Part">
              <Select aria-label={phrase("Part")} value={product} onValueChange={setProduct} options={partOptions} />
            </Field>
          )}
          {a.format === "stl" && (
            <Field label="File unit" hint="STL files carry no unit; choose the unit the file was exported in.">
              <Segmented
                aria-label={phrase("File unit")}
                value={stlUnit}
                onValueChange={(v) => setStlUnit(v as StlUnit)}
                options={[
                  { value: "mm", label: "mm" },
                  { value: "cm", label: "cm" },
                  { value: "in", label: "in" },
                  { value: "m", label: "m" },
                ]}
              />
            </Field>
          )}
          <div className="im-checks">
            {(mode === "assembly" || isAssembly) && (
              <Checkbox className="im-check-wide" checked={yUp} onCheckedChange={setYUp} label="Y axis points up in the file" description="Turns the assembly to stand on Z, as most exports from Fusion and SolidWorks need." />
            )}
            <Checkbox checked={heal} onCheckedChange={setHeal} label="Heal" description={a.format === "stl" ? "Weld vertices and merge coplanar triangles into planar faces." : "Close gaps, sew loose faces into solids."} />
            {a.format === "stl" && (
              <Checkbox
                className="im-check-wide"
                checked={rebuildParametric}
                onCheckedChange={setRebuildParametric}
                label="Rebuild as editable parametric CAD / STEP with AI"
                description="Captures 6-angle snapshots + exact mm dimensions and hands off to the Assistant to build an editable parametric clone."
              />
            )}
            {a.format !== "stl" && (
              <Checkbox checked={colors} onCheckedChange={setColors} label="Keep colours" description="Parts take the file's colours." />
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
