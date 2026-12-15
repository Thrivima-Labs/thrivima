/**
 * Board & enclosure (docs/electronics.md): import a PCB into the assembly, generate a two-part
 * enclosure around it as an ordinary Component feature tree, see the connector openings and the
 * clearance checks, and export a lid or front panel as DXF with a cut list.
 *
 * The geometry and the saving are the server's (api.ts); this panel gathers the inputs, shows the
 * answer, and offers every change as a preview first (nothing is saved until Generate or Import).
 */
import { phrase } from "../../../i18n";
import { AlertTriangle, Cpu, Download, FileUp, RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { uploadBlob } from "../../../import/upload";
import { Button, Checkbox, FloatingPanel, Segmented, Spinner } from "../../../ui";
import { offWhen } from "../../offWhen";
import "./enclosure.css";
import {
  DEFAULT_PARAMS, download, electronics,
  type Aperture, type BoardRow, type CheckResult, type EnclosureParams, type GenerateResult, type ImportResult, type Mount, type PanelResult,
} from "./api";

export interface EnclosurePanelProps {
  docId: string;
  branch: string;
  readOnlyReason: string | null;
  /** Names an instance id for the lists. */
  nameOf: (id: string) => string;
  /** Selects instances in the view (the board and its enclosure). */
  onSelect: (ids: string[]) => void;
  /** Runs the assembly's interference check for these instances against the rest (the Interference panel). */
  onCheckInterference: (ids: string[]) => void;
  onClose: () => void;
}

type Tab = "board" | "enclosure" | "checks" | "panel";
const num = (s: string, fallback: number) => (Number.isFinite(parseFloat(s)) ? parseFloat(s) : fallback);
const mmText = (v: number) => `${Math.round(v * 100) / 100} mm`;

const PARAM_FIELDS: { key: keyof EnclosureParams & string; label: string; hint?: string }[] = [
  { key: "wall", label: "Wall" },
  { key: "floor", label: "Floor" },
  { key: "lid_thickness", label: "Lid thickness" },
  { key: "clearance", label: "Gap to the board", hint: "Board edge to the inside of the wall" },
  { key: "clearance_above", label: "Gap above parts", hint: "Tallest component to the lid" },
  { key: "standoff_height", label: "Standoff height" },
  { key: "standoff_diameter", label: "Standoff diameter" },
  { key: "pilot_diameter", label: "Pilot hole", hint: "Self-tapping screw: 2.5 mm for M3" },
  { key: "screw_clearance", label: "Lid screw hole", hint: "3.4 mm for M3" },
  { key: "boss_diameter", label: "Screw boss diameter" },
  { key: "lip_height", label: "Lip height" },
  { key: "aperture_clearance", label: "Opening clearance", hint: "Added around each connector" },
];

export default function EnclosurePanel(p: EnclosurePanelProps) {
  const { docId, branch } = p;
  const [tab, setTab] = useState<Tab>("board");
  const [boards, setBoards] = useState<BoardRow[] | null>(null);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Import form
  const [step, setStep] = useState<File | null>(null);
  const [dxf, setDxf] = useState<File | null>(null);
  const [sidecar, setSidecar] = useState<File | null>(null);
  const stepInputRef = useRef<HTMLInputElement>(null);
  const dxfInputRef = useRef<HTMLInputElement>(null);
  const sidecarInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [placement, setPlacement] = useState<"frame" | "position" | "face">("frame");
  const [pos, setPos] = useState<[string, string, string]>(["0", "0", "0"]);
  const [rot, setRot] = useState("0");
  const [faceOrigin, setFaceOrigin] = useState<[string, string, string]>(["0", "0", "0"]);
  const [faceNormal, setFaceNormal] = useState<[string, string, string]>(["0", "0", "1"]);
  const [faceOffset, setFaceOffset] = useState("0");
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  // Enclosure
  const [params, setParams] = useState<EnclosureParams>(DEFAULT_PARAMS);
  const [vents, setVents] = useState(false);
  const [ventCount, setVentCount] = useState("5");
  const [gen, setGen] = useState<GenerateResult | null>(null);
  const [apertures, setApertures] = useState<Aperture[] | null>(null);

  // Checks and panel
  const [checks, setChecks] = useState<CheckResult | null>(null);
  const [panelName, setPanelName] = useState("lid");
  const [panelRes, setPanelRes] = useState<PanelResult | null>(null);

  const board = useMemo(() => boards?.find((b) => b.id === boardId) ?? null, [boards, boardId]);
  const run = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const r = await electronics.boards(docId, branch);
      setBoards(r.boards);
      setBoardId((cur) => (cur && r.boards.some((b) => b.id === cur) ? cur : (r.boards[0]?.id ?? null)));
    } catch (e) {
      setError(String((e as Error).message ?? e));
      setBoards([]);
    }
  }, [docId, branch]);
  // Fresh whenever the Board section is shown: a source file may have been stored again since.
  useEffect(() => {
    if (tab === "board") void refresh();
  }, [refresh, tab]);

  // Switching boards clears previous board's results.
  useEffect(() => {
    setGen(null);
    setApertures(null);
    setChecks(null);
    setPanelRes(null);
  }, [board?.id]);

  // The stored enclosure's parameters are the starting point when a board is picked (or defaults if it has none).
  useEffect(() => {
    const stored = board?.enclosure?.params;
    if (stored) {
      setParams({ ...DEFAULT_PARAMS, ...stored });
      setVents(!!stored.vents);
      setVentCount(String(stored.vents?.count ?? 5));
    } else {
      setParams(DEFAULT_PARAMS);
      setVents(false);
      setVentCount("5");
    }
  }, [board?.id, board?.enclosure]);

  const effective = useMemo<EnclosureParams>(
    () => ({ ...params, vents: vents ? { slot_width: 2, slot_length: 20, pitch: 5, along_x: true, ...(params.vents ?? {}), count: Math.max(1, Math.round(num(ventCount, 5))) } : null }),
    [params, vents, ventCount],
  );

  /** Runs one request; a newer one supersedes it, and a failure is shown, never thrown. */
  async function job<T>(label: string, fn: () => Promise<T>, done: (r: T) => void) {
    const mine = ++run.current;
    setBusy(label);
    setError(null);
    try {
      const r = await fn();
      if (mine === run.current) done(r);
    } catch (e) {
      if (mine === run.current) setError(String((e as Error).message ?? e));
    } finally {
      if (mine === run.current) setBusy(null);
    }
  }

  const mount = (): Mount | undefined => {
    const v3 = (t: [string, string, string]): [number, number, number] => [num(t[0], 0), num(t[1], 0), num(t[2], 0)];
    if (placement === "position") return { position: v3(pos), rotation_z: num(rot, 0) };
    if (placement === "face") return { origin: v3(faceOrigin), normal: v3(faceNormal), offset: num(faceOffset, 0) };
    return undefined;
  };

  const doImport = (dry: boolean) =>
    job(dry ? "Checking the board…" : "Importing the board…", async () => {
      const up = async (f: File | null) => (f ? { hash: (await uploadBlob(docId, f, () => undefined)).hash } : undefined);
      const [s, o, c] = [await up(step), await up(dxf), await up(sidecar)];
      if (!s && !o && !c) throw new Error("Choose a STEP file, or an outline DXF with its sidecar JSON.");
      return electronics.importBoard(docId, branch, { ...(name.trim() ? { name: name.trim() } : {}), ...(s ? { step: s } : {}), ...(o ? { outline: o } : {}), ...(c ? { sidecar_file: c } : {}), mount: mount(), dry_run: dry });
    }, async (r) => {
      setImportResult(r);
      if (r.applied) {
        await refresh();
        setBoardId(r.board);
        setStep(null); setDxf(null); setSidecar(null);
        if (stepInputRef.current) stepInputRef.current.value = "";
        if (dxfInputRef.current) dxfInputRef.current.value = "";
        if (sidecarInputRef.current) sidecarInputRef.current.value = "";
      }
    });

  const doGenerate = (dry: boolean) =>
    board && job(dry ? "Checking the enclosure…" : "Building the enclosure…", () => electronics.generate(docId, branch, board.id, effective, dry), async (r) => {
      setGen(r);
      setApertures(r.apertures);
      setChecks(null);
      if (r.applied) {
        await refresh();
        p.onSelect([...board.instances, ...r.instances]);
      }
    });

  const showApertures = () =>
    board && job("Projecting the openings…", () => electronics.apertures(docId, branch, board.id, effective), (r) => setApertures(r.apertures));

  const runChecks = () => board && job("Checking clearances…", () => electronics.check(docId, branch, board.id, effective), setChecks);

  const doPanel = (save: boolean) =>
    board && job("Preparing the panel…", () => electronics.panel(docId, branch, board.id, panelName, effective), (r) => {
      setPanelRes(r);
      if (save) {
        download(`${board.id}-${r.panel.panel}.dxf`, r.panel.dxf, "application/dxf");
        download(`${board.id}-${r.panel.panel}-cut-list.csv`, r.panel.csv, "text/csv");
      }
    });

  const enclosureIds = (b: BoardRow) => (b.enclosure ? [b.enclosure.instances.base, b.enclosure.instances.lid] : []);
  const field = (k: keyof EnclosureParams & string, label: string, hint?: string) => (
    <label className="enc-label" key={k} title={hint}>
      <span>{label} (mm)</span>
      <input type="number" step="0.1" aria-label={label} data-enc-param={k} value={String(params[k] as number)} onChange={(e: ChangeEvent<HTMLInputElement>) => setParams({ ...params, [k]: num(e.target.value, params[k] as number) })} />
    </label>
  );
  const v3 = (label: string, v: [string, string, string], set: (v: [string, string, string]) => void) => (
    <div className="enc-grid-3" role="group" aria-label={label}>
      {(["x", "y", "z"] as const).map((ax, i) => (
        <label className="enc-label" key={ax}><span>{label} {ax}</span>
          <input type="number" step="any" aria-label={`${label} ${ax}`} value={v[i]} onChange={(e) => { const n = [...v] as [string, string, string]; n[i] = e.target.value; set(n); }} />
        </label>
      ))}
    </div>
  );
  const readOnly = p.readOnlyReason;
  const apStatus = (a: Aperture) => (a.status === "ok" ? "is-ok" : a.status === "blocked" ? "is-warning" : "is-error");

  return (
    <FloatingPanel title={phrase("Board & enclosure")} icon={Cpu} persistKey="assembly.enclosure" className="dt-enclosure" width={400} onDone={p.onClose} onCancel={p.onClose}>
      <div className="enc-body" data-testid="enclosure-panel">
        <Segmented aria-label={phrase("Section")} value={tab} onValueChange={(v) => setTab(v as Tab)} fullWidth
          options={[{ value: "board", label: "Board" }, { value: "enclosure", label: "Enclosure" }, { value: "checks", label: "Checks" }, { value: "panel", label: "Panel" }]} />
        {busy && <p className="enc-note" role="status"><Spinner size={16} /> {busy}</p>}
        {error && <p className="enc-note is-error" role="alert" data-testid="enclosure-error">{error}</p>}

        {tab === "board" && (
          <div className="enc-section">
            {boards === null && <p className="enc-note"><Spinner size={16} /> {phrase("Loading…")}</p>}
            {boards && boards.length > 0 && (
              <ul className="enc-list" aria-label={phrase("Boards")} data-testid="board-list">
                {boards.map((b) => (
                  <li key={b.id} className={`enc-item${b.id === boardId ? " is-selected" : ""}`} data-board={b.id}>
                    <button type="button" className="enc-item-main" onClick={() => { setBoardId(b.id); p.onSelect(b.instances); }} aria-current={b.id === boardId ? "true" : undefined}>
                      <span className="enc-item-title">{b.name}</span>
                      <span className="enc-item-sub">
                        {mmText(b.size_mm.width)} × {mmText(b.size_mm.height)} × {mmText(b.size_mm.thickness)} · {b.connectors} connectors · {b.mounting_holes} mounting holes · from {b.source === "step" ? "STEP" : "DXF and sidecar"}
                      </span>
                      {b.source_moved && (
                        <span className="enc-item-sub is-warning" data-testid="source-moved" role="status">
                          <AlertTriangle size={12} aria-hidden="true" /> {phrase("Source moved:")} {b.source_status.filter((f) => f.state === "newer" || f.state === "missing").map((f) => `${f.name} ${f.state === "newer" ? "has a newer version" : "is no longer stored"}`).join("; ")}. Import it again to take it.
                        </span>
                      )}
                    </button>
                    <span className={`enc-badge${b.enclosure ? " is-ok" : ""}`}>{b.enclosure ? "Enclosure" : "No enclosure"}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="enc-note">{boards?.length ? "Import another board:" : "Import a board:"} a STEP file, or an outline DXF with a sidecar JSON for connector positions and heights.</p>
            <label className="enc-file"><span>{phrase("STEP file")}</span><input ref={stepInputRef} type="file" accept=".step,.stp" aria-label={phrase("STEP file")} onChange={(e) => setStep(e.target.files?.[0] ?? null)} /></label>
            <label className="enc-file"><span>{phrase("Outline DXF")}</span><input ref={dxfInputRef} type="file" accept=".dxf" aria-label={phrase("Outline DXF")} onChange={(e) => setDxf(e.target.files?.[0] ?? null)} /></label>
            <label className="enc-file"><span>{phrase("Sidecar JSON")}</span><input ref={sidecarInputRef} type="file" accept=".json,application/json" aria-label={phrase("Sidecar JSON")} onChange={(e) => setSidecar(e.target.files?.[0] ?? null)} /></label>
            <label className="enc-label"><span>{phrase("Name")}</span><input type="text" aria-label={phrase("Board name")} value={name} placeholder={phrase("From the file")} onChange={(e) => setName(e.target.value)} /></label>
            <label className="enc-label"><span>{phrase("Placement")}</span>
              <select aria-label={phrase("Placement")} value={placement} onChange={(e) => setPlacement(e.target.value as typeof placement)}>
                <option value="frame">{phrase("The board's own frame is the assembly's")}</option>
                <option value="position">{phrase("At a position")}</option>
                <option value="face">{phrase("On a face")}</option>
              </select>
            </label>
            {placement === "position" && (<>{v3("Position", pos, setPos)}<label className="enc-label"><span>{phrase("Turn about z (°)")}</span><input type="number" aria-label={phrase("Turn about z")} value={rot} onChange={(e) => setRot(e.target.value)} /></label></>)}
            {placement === "face" && (<>
              <p className="enc-note">The face's point and outward normal in the assembly; the board stands on it, its underside on the face.</p>
              {v3("Face point", faceOrigin, setFaceOrigin)}{v3("Face normal", faceNormal, setFaceNormal)}
              <label className="enc-label"><span>{phrase("Gap to the face (mm)")}</span><input type="number" aria-label={phrase("Gap to the face")} value={faceOffset} onChange={(e) => setFaceOffset(e.target.value)} /></label>
            </>)}
            {importResult && (
              <div className="enc-section" data-testid="import-result">
                <p className={`enc-note ${importResult.applied ? "is-ok" : ""}`}>
                  {importResult.applied ? "Imported" : "Checked (nothing saved)"}: {importResult.name}, {mmText(importResult.size_mm.width)} × {mmText(importResult.size_mm.height)}, {importResult.connectors.length} connectors, {importResult.mounting_holes} mounting holes, {importResult.instances.length} instance{importResult.instances.length === 1 ? "" : "s"}.
                </p>
                {importResult.warnings.map((w) => <p className="enc-note is-warning" key={w}>{w}</p>)}
              </div>
            )}
            <div className="enc-footer">
              <Button variant="secondary" icon={RefreshCw} onClick={() => void doImport(true)} {...offWhen(busy ? "Working…" : null)}>{phrase("Check")}</Button>
              <Button variant="primary" icon={FileUp} onClick={() => void doImport(false)} {...offWhen(readOnly ?? (busy ? "Working…" : null))}>{phrase("Import board")}</Button>
            </div>
          </div>
        )}

        {tab !== "board" && !board && <p className="enc-note">{phrase("Import a board first.")}</p>}

        {tab === "enclosure" && board && (
          <div className="enc-section">
            <p className="enc-note">{phrase("Builds a Component of sketches and extrudes: a base with standoffs, pilot holes and connector openings, and a lid with a lip, screw bosses and optional vents. Generating again replaces it.")}</p>
            <div className="enc-grid">{PARAM_FIELDS.map((f) => field(f.key, f.label, f.hint))}</div>
            <Checkbox checked={vents} onCheckedChange={setVents} label="Vent slots in the lid" />
            {vents && <label className="enc-label"><span>{phrase("Number of slots")}</span><input type="number" min="1" max="60" aria-label={phrase("Number of vent slots")} value={ventCount} onChange={(e) => setVentCount(e.target.value)} /></label>}
            <Checkbox checked={params.round_corners} onCheckedChange={(v) => setParams({ ...params, round_corners: v })} label="Round the outside corners" />
            {gen && (
              <div className="enc-section" data-testid="generate-result">
                <p className={`enc-note ${gen.applied ? "is-ok" : ""}`} data-testid="generate-summary">
                  {gen.applied ? "Built" : "Checked (nothing saved)"}: {gen.parts} parts, {gen.features.length} features, {gen.apertures_cut} {gen.apertures_cut === 1 ? "opening" : "openings"} cut.
                </p>
                <details>
                  <summary>{phrase("Features created")}</summary>
                  <div className="enc-scroll">
                    <table className="enc-table" data-testid="feature-table">
                      <thead><tr><th>{phrase("Feature")}</th><th>{phrase("Part")}</th><th>{phrase("What")}</th></tr></thead>
                      <tbody>{gen.features.map((f) => (<tr key={f.id}><td>{f.name} <span className="enc-item-sub">({f.kind})</span></td><td>{f.part}</td><td>{f.what}</td></tr>))}</tbody>
                    </table>
                  </div>
                </details>
              </div>
            )}
            {apertures && (
              <ul className="enc-list" aria-label={phrase("Openings")} data-testid="aperture-list">
                {apertures.map((a) => (
                  <li key={a.id} className="enc-item" data-aperture={a.id} data-status={a.status}>
                    <span className="enc-item-main">
                      <span className="enc-item-title">{a.name}</span>
                      <span className="enc-item-sub">{a.edge} wall · {a.shape === "circle" ? `diameter ${mmText(a.w)}` : `${mmText(a.w)} × ${mmText(a.h)}`} · at {mmText(a.u)}</span>
                      {a.issues.map((i) => <span className="enc-item-sub" key={i}>{i}</span>)}
                    </span>
                    <span className={`enc-badge ${apStatus(a)}`}>{a.status === "ok" ? "Cut" : a.status === "blocked" ? "Blocked" : "Off the board"}</span>
                  </li>
                ))}
              </ul>
            )}
            {gen?.report.warnings.map((w) => <p className="enc-note is-warning" key={w}>{w}</p>)}
            <div className="enc-footer">
              <Button variant="secondary" onClick={() => void showApertures()} {...offWhen(busy ? "Working…" : null)}>{phrase("Show openings")}</Button>
              <Button variant="secondary" onClick={() => void doGenerate(true)} {...offWhen(busy ? "Working…" : null)}>{phrase("Preview")}</Button>
              <Button variant="primary" onClick={() => void doGenerate(false)} {...offWhen(readOnly ?? (busy ? "Working…" : null))}>{phrase("Generate enclosure")}</Button>
            </div>
          </div>
        )}

        {tab === "checks" && board && (
          <div className="enc-section">
            <p className="enc-note">{phrase("Component clearance from the sidecar's heights, the connector openings, and board against enclosure with the assembly's interference check.")}</p>
            {checks && (
              <div className="enc-section" data-testid="check-result">
                {checks.clearance_violations.length === 0 ? <p className="enc-note is-ok">{phrase("No clearance violations.")}</p> : (
                  <ul className="enc-list" aria-label={phrase("Clearance violations")}>{checks.clearance_violations.map((v, i) => (
                    <li key={i} className="enc-item"><span className="enc-item-main"><span className="enc-item-title">{v.item}</span><span className="enc-item-sub">{v.message}</span></span><span className="enc-badge is-warning">{v.kind}</span></li>
                  ))}</ul>
                )}
                {[...checks.apertures.blocked, ...checks.apertures.outside].map((a) => <p className="enc-note is-warning" key={a.id}>{a.name}: {a.issues.join("; ")}</p>)}
              </div>
            )}
            <div className="enc-footer">
              <Button variant="secondary" icon={ShieldCheck} onClick={() => void runChecks()} {...offWhen(busy ? "Working…" : null)}>{phrase("Check clearances")}</Button>
              <Button variant="secondary" onClick={() => p.onCheckInterference([...board.instances, ...enclosureIds(board)])} {...offWhen(board.enclosure ? null : "Generate the enclosure first")}>{phrase("Check interference")}</Button>
            </div>
          </div>
        )}

        {tab === "panel" && board && (
          <div className="enc-section">
            <p className="enc-note">{phrase("A flat lid (seen from above) or a wall as a front panel (seen from outside), as DXF with a cut list for a laser or waterjet shop.")}</p>
            <label className="enc-label"><span>{phrase("Panel")}</span>
              <select aria-label={phrase("Panel")} value={panelName} onChange={(e) => setPanelName(e.target.value)}>
                {(panelRes?.available ?? ["lid", "north", "south", "east", "west"]).map((n) => <option key={n} value={n}>{n === "lid" ? "Lid" : `${n[0].toUpperCase()}${n.slice(1)} wall`}</option>)}
              </select>
            </label>
            {panelRes && (
              <div className="enc-section" data-testid="panel-result">
                <p className="enc-note is-ok">{panelRes.panel.panel === "lid" ? "Lid" : `${panelRes.panel.panel} wall`}: {mmText(panelRes.panel.width_mm)} × {mmText(panelRes.panel.height_mm)}, {mmText(panelRes.panel.thickness_mm)} material, {panelRes.panel.cut_list.length - 1} {panelRes.panel.cut_list.length === 2 ? "opening" : "openings"}, {mmText(panelRes.panel.cut_length_mm)} of cutting.</p>
                <div className="enc-scroll">
                  <table className="enc-table" data-testid="cut-list">
                    <thead><tr><th>{phrase("Item")}</th><th>{phrase("Shape")}</th><th>{phrase("Centre")}</th><th>{phrase("Size")}</th></tr></thead>
                    <tbody>{panelRes.panel.cut_list.map((r, i) => (
                      <tr key={i}><td>{r.item}</td><td>{r.shape}</td><td>{r.x_mm}, {r.y_mm}</td><td>{r.diameter_mm != null ? `diameter ${r.diameter_mm}` : `${r.width_mm} × ${r.height_mm}`}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
                {panelRes.panel.notes.map((n) => <p className="enc-note" key={n}>{n}</p>)}
              </div>
            )}
            <div className="enc-footer">
              <Button variant="secondary" onClick={() => void doPanel(false)} {...offWhen(busy ? "Working…" : null)}>{phrase("Show cut list")}</Button>
              <Button variant="primary" icon={Download} onClick={() => void doPanel(true)} {...offWhen(busy ? "Working…" : null)}>{phrase("Download DXF and cut list")}</Button>
            </div>
          </div>
        )}
      </div>
    </FloatingPanel>
  );
}
