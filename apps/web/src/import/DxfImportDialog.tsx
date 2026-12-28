/**
 * DXF import (lazy): upload a 2D DXF, read it on the server (crate gc-dxf,
 * `POST …/blobs/{hash}/dxf`), show what it holds (unit, size, layers, what
 * is skipped), then add it to a Component as sketches on the chosen plane,
 * from the layers ticked (a drawing's dimension or title-block layers left out):
 * the server plans one batch op, applied here like any edit, so one undo
 * removes the whole import.
 */
import { phrase } from "../i18n";
import { FileUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import type { DocSession } from "../doc/session";
import { orderedTabs, type Op } from "../doc/types";
import { Badge, Button, Checkbox, Dialog, Field, friendlyError, plural, ProgressBar, Segmented, Select, toast } from "../ui";
import { formatBytes, unitText, uploadBlob } from "./upload";
import "../styles/import.css";

/** The subset of @graphicad/protocol `DxfImport` the dialog shows. */
interface DxfRead {
  hash: string;
  unit: string;
  unit_source: "file" | "assumed" | "override";
  scale_to_mm: number;
  bbox: { size: [number, number] } | null;
  counts: Record<string, number>;
  skipped: Record<string, number>;
  layers: { name: string; entities: number; open_ends: number }[];
  default_layers: "per_layer" | "single";
  warnings: string[];
  plan?: { tab: string; op: Op; sketches: { id: string; name: string }[] };
}

export interface DxfImportDialogProps {
  docId: string;
  branch: string;
  session: DocSession;
  file: File;
  /** The Component the import was asked from, if any. */
  tabId?: string;
  openTab: (tabId: string) => void;
  onClose: () => void;
}

type Stage = { s: "upload"; sent: number; total: number } | { s: "read" } | { s: "options"; r: DxfRead } | { s: "import" } | { s: "error"; message: string };

const PLANES = [
  { value: "top", label: "Top" },
  { value: "front", label: "Front" },
  { value: "right", label: "Right" },
];
const UNITS = ["mm", "cm", "m", "in", "ft"];

const mm = (v: number) => `${Math.round(v * 100) / 100} mm`;

// The server's refusals (DWG, binary DXF, blocks, nothing to import) are written for people: show them as they are.
const errorText = (e: unknown) => friendlyError(e, { 400: (i) => i.message || null, 413: "The file is larger than this server accepts." });

const isAbortError = (e: unknown, signal?: AbortSignal) =>
  Boolean(signal?.aborted) || (e as { name?: string } | null)?.name === "AbortError";

export default function DxfImportDialog(p: DxfImportDialogProps) {
  const [stage, setStage] = useState<Stage>({ s: "upload", sent: 0, total: p.file.size });
  const [hash, setHash] = useState<string | null>(null);
  const studios = useMemo(() => orderedTabs(p.session.doc()).filter((t) => t.kind.type === "part_studio"), [p.session]);
  const [tab, setTab] = useState(() => studios.find((t) => t.id === p.tabId)?.id ?? studios[0]?.id ?? "");
  const [plane, setPlane] = useState("top");
  const [layers, setLayers] = useState<"per_layer" | "single" | null>(null);
  // Layers left out (unticked): every layer comes in until one is.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [units, setUnits] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const url = (h: string) => `/documents/${encodeURIComponent(p.docId)}/blobs/${h}/dxf`;

  const read = async (h: string, u: string | null) => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setStage({ s: "read" });
    try {
      const r = await api<DxfRead>("POST", url(h), { geometry: false, ...(u ? { units: u } : {}) }, { signal: ac.signal });
      if (ac.signal.aborted) return;
      setStage({ s: "options", r });
    } catch (e) {
      if (isAbortError(e, ac.signal)) return;
      setStage({ s: "error", message: errorText(e) });
    }
  };

  useEffect(() => {
    const ac = new AbortController();
    abort.current = ac;
    void (async () => {
      try {
        const up = await uploadBlob(p.docId, p.file, (sent, total) => !ac.signal.aborted && setStage({ s: "upload", sent, total }), ac.signal);
        if (ac.signal.aborted) return;
        setHash(up.hash);
        await read(up.hash, null);
      } catch (e) {
        if (!isAbortError(e, ac.signal)) setStage({ s: "error", message: errorText(e) });
      }
    })();
    return () => {
      ac.abort();
      abort.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const r = stage.s === "options" ? stage.r : null;
  const mode = layers ?? r?.default_layers ?? "single";
  const kept = r ? r.layers.filter((l) => !off.has(l.name)) : [];
  const flip = (name: string, on: boolean) =>
    setOff((s) => {
      const n = new Set(s);
      if (on) n.delete(name);
      else n.add(name);
      return n;
    });

  const doImport = async () => {
    if (!hash || !r || !tab || !kept.length) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setStage({ s: "import" });
    let planned: DxfRead;
    try {
      planned = await api<DxfRead>("POST", url(hash), { tab, branch: p.branch, plane, layers: mode, geometry: false, ...(units ? { units } : {}), ...(off.size ? { only_layers: kept.map((l) => l.name) } : {}) }, { signal: ac.signal });
    } catch (e) {
      if (isAbortError(e, ac.signal)) return;
      setStage({ s: "error", message: errorText(e) });
      return;
    }
    if (ac.signal.aborted) return;
    const plan = planned.plan;
    if (!plan || !p.session.apply(plan.op, { label: `Import ${p.file.name}` })) {
      setStage({ s: "error", message: "The sketches could not be added to the document. Nothing was changed." });
      return;
    }
    p.openTab(tab);
    toast({ title: `Imported ${p.file.name}`, description: `${plural(plan.sketches.length, "sketch", "sketches")} on the ${plane} plane. Undo removes the whole import.` });
    p.onClose();
  };

  const skipped = r ? Object.entries(r.skipped).map(([k, n]) => `${n} ${k}`).join(", ") : "";
  const counts = r ? Object.entries(r.counts).map(([k, n]) => `${n} ${k}`).join(", ") : "";

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && stage.s !== "import") {
          abort.current?.abort();
          p.onClose();
        }
      }}
      title={`Import ${p.file.name}`}
      size={560}
      className="im-dialog"
      description="A 2D DXF as sketches: lines, arcs, circles, polylines, ellipses and splines, in millimetres. Closed outlines become regions you can extrude."
      onSubmit={() => void doImport()}
      footer={
        <>
          <Button variant="secondary" disabled={stage.s === "import"} disabledReason="Finishing the import" onClick={() => {
            abort.current?.abort();
            p.onClose();
          }}>
            {phrase("Cancel")}
          </Button>
          {r && (
            <Button variant="primary" type="submit" icon={FileUp} disabled={!tab || !kept.length} disabledReason={!tab ? "The document has no Component" : "Tick at least one layer"}>
              {phrase("Import")}
            </Button>
          )}
        </>
      }
    >
      <div className="im-file" aria-live="polite">
        <span className="im-file-name ui-truncate" title={p.file.name}>{p.file.name}</span>
        <span className="im-file-size num">{formatBytes(p.file.size)}</span>
      </div>
      {stage.s === "error" && (
        <p className="im-error" role="alert">
          {stage.message}
        </p>
      )}
      {stage.s === "upload" && (
        <div className="im-progress">
          <ProgressBar value={stage.sent} max={stage.total || 1} size={4} label="Uploading" />
          <p className="im-step num">{phrase("Uploading…")} {formatBytes(stage.sent)} of {formatBytes(stage.total)}</p>
        </div>
      )}
      {(stage.s === "read" || stage.s === "import") && (
        <div className="im-progress">
          <ProgressBar size={4} label={stage.s === "read" ? "Reading the file" : "Importing"} />
          <p className="im-step">{stage.s === "read" ? "Reading the file…" : "Adding the sketches…"}</p>
        </div>
      )}
      {r && (
        <div className="im-options">
          <dl className="im-summary">
            <div>
              <dt>{phrase("Unit")}</dt>
              <dd>{r.unit_source === "assumed" ? "None (read as mm)" : `${unitText(r.unit)}${r.scale_to_mm !== 1 ? ` (×${r.scale_to_mm})` : ""}`}</dd>
            </div>
            <div>
              <dt>{phrase("Size")}</dt>
              <dd className="num">{r.bbox ? `${mm(r.bbox.size[0])} × ${mm(r.bbox.size[1])}` : "–"}</dd>
            </div>
            <div>
              <dt>{phrase("Layers")}</dt>
              <dd className="num">{r.layers.length}</dd>
            </div>
            <div>
              <dt>{phrase("Entities")}</dt>
              <dd>{counts}</dd>
            </div>
            {skipped && (
              <div>
                <dt>{phrase("Skipped")}</dt>
                <dd>{skipped}</dd>
              </div>
            )}
          </dl>
          {r.warnings.length > 0 && (
            <ul className="im-warnings">
              {r.warnings.map((w) => (
                <li key={w}>
                  <Badge tone="warning" size="sm">{phrase("Note")}</Badge> {w}
                </li>
              ))}
            </ul>
          )}
          {studios.length > 1 && (
            <Field label="Component">
              <Select aria-label={phrase("Component")} value={tab} onValueChange={setTab} options={studios.map((t) => ({ value: t.id, label: t.name }))} />
            </Field>
          )}
          <Field label="Plane">
            <Segmented aria-label={phrase("Plane")} value={plane} onValueChange={setPlane} options={PLANES} />
          </Field>
          {r.layers.length > 1 && (
            <fieldset className="im-layers">
              <legend>{phrase("Layers to bring in")}</legend>
              <div className="im-checks">
                <Checkbox
                  className="im-check-wide"
                  checked={kept.length === r.layers.length ? true : kept.length ? "mixed" : false}
                  onCheckedChange={(on) => setOff(on ? new Set() : new Set(r.layers.map((l) => l.name)))}
                  label="All layers"
                />
                {r.layers.map((l) => (
                  <Checkbox
                    key={l.name}
                    checked={!off.has(l.name)}
                    onCheckedChange={(on) => flip(l.name, on)}
                    // A layer's name is the file's, not a phrase to translate.
                    label={<span className="ui-truncate" title={l.name}>{l.name}</span>}
                    description={`${plural(l.entities, "entity", "entities")}${l.open_ends ? ` · ${plural(l.open_ends, "open end", "open ends")}` : ""}`}
                  />
                ))}
              </div>
            </fieldset>
          )}
          {kept.length > 1 && (
            <Field label="Sketches" hint={mode === "per_layer" ? `${plural(kept.length, "sketch", "sketches")}, one per layer, in a folder named after the file.` : "Every layer in one sketch."}>
              <Segmented
                aria-label={phrase("Sketches")}
                value={mode}
                onValueChange={(v) => setLayers(v as "per_layer" | "single")}
                options={[
                  { value: "per_layer", label: "One per layer" },
                  { value: "single", label: "One sketch" },
                ]}
              />
            </Field>
          )}
          {r.unit_source !== "file" && hash && (
            <Field label="Drawn in" hint="The file does not say its unit.">
              <Select
                aria-label={phrase("Drawn in")}
                value={units ?? "mm"}
                onValueChange={(u) => {
                  setUnits(u);
                  void read(hash, u);
                }}
                options={UNITS.map((u) => ({ value: u, label: unitText(u) }))}
              />
            </Field>
          )}
        </div>
      )}
    </Dialog>
  );
}
