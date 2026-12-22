/**
 * Generative design dialog (lazy chunk): set up a study on the open
 * Component's part, watch it run (phase, solves, seconds), browse the ranked
 * candidates with their numbers, morph from the source to a candidate, apply
 * one as a new tab (one undo step) or download its STL. Every number comes
 * from the server's study (services/gc-server api/gen.rs).
 */
import { phrase } from "../../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../../api/http";
import { Button, Checkbox, Dialog, Field, NumberInput, ProgressBar, Segmented, Select, Slider, toast, useDock } from "../../ui";
import { download as save } from "../exports";
import { MorphViewer, thumbnail, type WireMesh } from "./render";
import { familyOf, GLOSSARY, lightestSafe, nearCopyOf, orientationWords, plain, PRINT_LIMITS } from "@graphicad/ai-core/src/verdict";
import { CagePanel, Pick, SfBadge, ShapeCard, shapeFrames, type LatticeMorph, type ShapeCand, type ShapeStudy } from "./ShapeParts";
import { ParametricPanel } from "./ParametricPanel";
import { feaTargetKey } from "./GenerativeHost";
import { carrySetup, type Carried, type FeaSetupInfo } from "./carry";
import { compareFeaWith, requestFeaAutoLoad } from "../../partstudio/analysis/feaStore";
import { setAnalysisState } from "../../partstudio/analysis/state";
import "./generative.css";

interface Face { ref: string; type: string; area?: number; origin?: number[]; normal?: number[]; radius?: number }
interface Body { id: string; name: string; kind?: string; faces?: Face[] }
interface Candidate {
  id: string; rank: number; algorithm: string; algorithm_key?: string; mass_g: number; volume_mm3?: number; target_mass_g?: number | null; mass_error_pct?: number | null;
  safety_factor: number; target_safety_factor: number; safe: boolean; governing: string; flags: string[]; rejected: boolean; printable: boolean;
  orientation: string; thinnest_member_mm: number; overhang_pct: number; triangles: number; watertight: boolean; solves: number; iterations: number; converged: boolean; summary: string; tier: number;
}
interface Study {
  study_id: string; status: string; message?: string; phase: string; progress: number; solves_used: number; planned_solves: number; elapsed_ms?: number | null;
  source_mass_g: number; target_mass_g?: number | null; target_safety_factor: number; material: string; candidates?: Candidate[]; eval_calls?: number; wall_ms?: number;
  voxels?: { elements: number; design_elements: number; element_mm: number };
}

export interface GenerativeDialogProps {
  open: boolean;
  onClose: () => void;
  server: { docId: string; branch: string };
  tab: string | null;
  openTab: (id: string) => void;
  readOnlyReason: string | null;
  /** "shape" when opened from the Analysis panel's advice. */
  initialMode?: string;
}

const MATERIALS = [
  ...["PLA", "PETG", "ABS", "ASA", "PA", "PA-CF"].map((m) => ({ value: m, label: m })),
  { value: "resin", label: "Resin (SLA)" }, { value: "al6061", label: "Aluminium 6061-T6" }, { value: "steel1018", label: "Steel 1018" },
];
const LIVE = ["running", "queued", "planned"];
interface Row { study_id: string; status: string; tab: string; created_by_me: boolean; candidates: number }
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DIRS = ["-z", "+z", "-x", "+x", "-y", "+y"].map((d) => ({ value: d, label: `${d.toUpperCase()} direction` }));
const ALGOS: { key: string; label: string }[] = [
  { key: "simp", label: "Topology (SIMP)" },
  { key: "bimodal", label: "Topology (bimodal)" },
  { key: "lattice", label: "Graded lattice" },
  { key: "ga", label: "Parametric ribs (genetic + Nelder-Mead)" },
];
const MODES = [
  { value: "parametric", label: "Parametric inverse (Pareto)" },
  { value: "topo", label: "Topology and ribs" },
  { value: "shape", label: "Shape (deform)" },
];
const CAGES = ["2", "3", "4"].map((n) => ({ value: n, label: `${n} × ${n} × ${n} handles` }));
const SYMS = [{ value: "auto", label: "Auto (detect a mirror plane)" }, { value: "none", label: "None" }, ...["x", "y", "z"].map((a) => ({ value: a, label: `Mirror across ${a.toUpperCase()}` }))];
const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const at = (p?: number[]) => (p ? `(${p.map((v) => Math.round(v)).join(", ")})` : "");

function describe(f: Face): string {
  if (f.type === "cylinder" && f.radius) return `Hole or boss Ø${fmt(2 * f.radius)} mm at ${at(f.origin)}`;
  const n = f.normal ? ` facing ${f.normal.map((v) => Math.round(v * 10) / 10).join(", ")}` : "";
  return `${f.type === "plane" ? "Flat face" : `${f.type} face`} ${fmt(f.area ?? 0, 0)} mm²${n} at ${at(f.origin)}`;
}

type Roles = Record<string, { fixed: boolean; load: boolean; keep: boolean }>;

export default function GenerativeDialog({ open, onClose, server, tab, openTab, readOnlyReason, initialMode }: GenerativeDialogProps) {
  const base = `/documents/${server.docId}`;
  const [bodies, setBodies] = useState<Body[] | null>(null);
  const [body, setBody] = useState<string>("");
  const [roles, setRoles] = useState<Roles>({});
  const [force, setForce] = useState(50);
  const [dir, setDir] = useState("-z");
  const [material, setMaterial] = useState("PETG");
  // The target the Analysis panel uses for this document, if it has one.
  const [sf, setSf] = useState(() => Number(localStorage.getItem(feaTargetKey(server.docId))) || 2);
  const [reduction, setReduction] = useState(40);
  const [wall, setWall] = useState(3);
  const [element, setElement] = useState<number | null>(null);
  const [algos, setAlgos] = useState<string[]>(ALGOS.map((a) => a.key));
  const [study, setStudy] = useState<Study | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [morph, setMorph] = useState<{ id: string; frames: WireMesh[] } | null>(null);
  const [explain, setExplain] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [applied, setApplied] = useState<Record<string, { tab: string; name: string }>>({});
  const [mode, setMode] = useState("topo");
  const [cage, setCage] = useState("3");
  const [maxMove, setMaxMove] = useState<number | null>(null);
  const [sym, setSym] = useState("auto");
  const [shape, setShape] = useState<ShapeStudy | null>(null);
  const poll = useRef<AbortController | null>(null);
  const dock = useDock();
  const autoSuggestedFor = useRef<string | null>(null);
  /** The Component's saved analysis, as a study takes it; `useCarried` until the person sets a load here. */
  const [fea, setFea] = useState<FeaSetupInfo | undefined>();
  const [useCarried, setUseCarried] = useState(true);
  /** Finished studies of this Component from before the page was opened. */
  const [earlier, setEarlier] = useState<{ mode: "shape" | "topo"; id: string; n: number } | null>(null);
  // A study belongs to the Component it was started on.
  useEffect(() => {
    poll.current?.abort();
    setStudy(null);
    setShape(null);
    setThumbs({});
    setMorph(null);
    setExplain(null);
    setApplied({});
    setEarlier(null);
    setError(null);
  }, [tab, server.docId, server.branch]);
  useEffect(() => {
    if (open) setMode(initialMode ?? "topo");
  }, [open, initialMode]);

  // The open Component's faces, from the server's rebuild.
  useEffect(() => {
    if (!open || !tab) return;
    const ac = new AbortController();
    setBodies(null);
    setFea(undefined);
    // Optional: without it the set-up starts from the holes, as for a part nobody analysed.
    api<{ fea?: FeaSetupInfo }>("GET", `${base}/branches/${encodeURIComponent(server.branch)}/parametric/discover?tab=${encodeURIComponent(tab)}`, undefined, { signal: ac.signal })
      .then((r) => {
        // Read again on every opening: the analysis may have changed since.
        autoSuggestedFor.current = null;
        setFea(r.fea ?? { has_setup: false, fixtures: [] });
      })
      .catch(() => !ac.signal.aborted && setFea({ has_setup: false, fixtures: [] }));
    api<{ bodies?: Body[] }>("POST", `${base}/branches/${encodeURIComponent(server.branch)}/regenerate`, { tab_id: tab }, { signal: ac.signal })
      .then((r) => {
        const solids = (r.bodies ?? []).filter((b) => (b.kind ?? "solid") === "solid" && b.faces?.length);
        setBodies(solids);
        setBody((b) => (solids.some((s) => s.id === b) ? b : solids[0]?.id ?? ""));
      })
      .catch((e) => !ac.signal.aborted && setError(e instanceof Error ? e.message : String(e)));
    return () => ac.abort();
  }, [open, tab, base, server.branch]);
  useEffect(() => () => poll.current?.abort(), []);

  const faces = useMemo(() => {
    const b = bodies?.find((x) => x.id === body);
    if (!b?.faces) return [];
    const holes = b.faces.filter((f) => f.type === "cylinder" && (f.radius ?? 99) <= 15);
    const used = new Set([...(fea?.fixtures ?? []), ...(fea?.loads ?? []).flatMap((l) => (Array.isArray(l.faces) ? l.faces.map(String) : []))]);
    const flats = b.faces.filter((f) => !holes.includes(f)).sort((x, y) => (y.area ?? 0) - (x.area ?? 0)).filter((f, i) => i < 16 || used.has(f.ref));
    return [...holes, ...flats];
  }, [bodies, body, fea]);
  const carried = useMemo<Carried | null>(() => carrySetup(fea, bodies?.find((x) => x.id === body)?.faces ?? []), [fea, bodies, body]);
  // The part the analysis is about, not the first one in the list.
  useEffect(() => {
    const on = bodies?.find((b) => b.faces?.some((f) => fea?.fixtures.includes(f.ref)));
    if (on) setBody(on.id);
  }, [bodies, fea]);

  useEffect(() => {
    setRoles({});
    autoSuggestedFor.current = null;
  }, [body, tab, open]);

  const suggest = useCallback((silent = false) => {
    const holes = faces.filter((f) => f.type === "cylinder");
    if (!holes.length) {
      if (!silent) toast({ title: "No holes to suggest from", description: "Tick the fixed and loaded faces yourself." });
      return;
    }
    const z = (f: Face) => f.origin?.[2] ?? 0;
    const lo = Math.min(...holes.map(z));
    const hi = Math.max(...holes.map(z));
    const next: Roles = {};
    for (const f of holes) next[f.ref] = { fixed: z(f) <= lo + 1e-3 + (hi - lo) * 0.25, load: hi > lo && z(f) >= hi - (hi - lo) * 0.25, keep: true };
    setRoles(next);
  }, [faces]);
  useEffect(() => {
    if (!open || !body || !faces.length || !fea || autoSuggestedFor.current === body) return;
    autoSuggestedFor.current = body;
    setUseCarried(!!carried);
    if (!carried) return suggest(true);
    const next: Roles = {};
    for (const ref of carried.fixtures) next[ref] = { fixed: true, load: false, keep: true };
    for (const ref of carried.loads.flatMap((l) => l.faces)) next[ref] = { fixed: !!next[ref]?.fixed, load: true, keep: true };
    setRoles(next);
    if (carried.material) setMaterial(carried.material);
    if (carried.target) setSf(carried.target);
  }, [open, body, faces, suggest, carried, fea]);

  const pick = (k: "fixed" | "load" | "keep") => Object.entries(roles).filter(([, r]) => r[k]).map(([ref]) => ref);
  const setRole = (ref: string, k: "fixed" | "load" | "keep", v: boolean) => {
    // The analysis's loads sit on its own faces: another choice of faces needs a load of its own.
    if (k === "load") setUseCarried(false);
    setRoles((r) => ({ ...r, [ref]: { ...(r[ref] ?? { fixed: false, load: false, keep: false }), [k]: v } }));
  };
  const loadsFor = (faces: string[]) => (useCarried && carried ? carried.loads : [{ faces, magnitude_n: force, direction: dir }]);

  /** Poll a study to its end. It runs on the server: a dropped connection is retried, and closing the page does not stop it. */
  const follow = useCallback(async (kind: "gen-studies" | "shape-studies", id: string) => {
    poll.current?.abort();
    const ac = new AbortController();
    poll.current = ac;
    for (let drops = 0; !ac.signal.aborted; ) {
      let s: (Study & ShapeStudy) | undefined;
      try {
        s = await api<Study & ShapeStudy>("GET", `${base}/${kind}/${id}?wait_ms=1500`, undefined, { signal: ac.signal });
      } catch (e) {
        if (ac.signal.aborted) return;
        if ((e instanceof ApiError && e.status < 500) || ++drops > 8) throw e;
        await pause(500 * drops);
        continue;
      }
      if (ac.signal.aborted) return;
      drops = 0;
      if (kind === "shape-studies") setShape(s);
      else setStudy(s);
      if (LIVE.includes(s.status)) continue;
      // Without candidates the set-up comes back: say why, or the study seems to have vanished.
      if (!s.candidates?.length) setError(s.message || (s.status === "cancelled" ? "Stopped before the first candidate was found." : "The study ended without a candidate."));
      return;
    }
  }, [base]);

  // After a reload: pick up the study still running on this Component, or offer the last finished one.
  useEffect(() => {
    if (!open || !tab || study || shape) return;
    let live = true;
    const rows = async (kind: "gen-studies" | "shape-studies") => (await api<{ studies: Row[] }>("GET", `${base}/${kind}`)).studies.filter((r) => r.tab === tab && r.created_by_me);
    void Promise.all([rows("gen-studies"), rows("shape-studies")]).then(async ([topo, bent]) => {
      if (!live) return;
      const all = [...bent.map((r) => ({ ...r, mode: "shape" as const })), ...topo.map((r) => ({ ...r, mode: "topo" as const }))];
      const now = all.find((r) => r.status === "running" || r.status === "queued");
      if (now) {
        setMode(now.mode);
        await follow(now.mode === "shape" ? "shape-studies" : "gen-studies", now.study_id);
        return;
      }
      const done = all.find((r) => r.candidates > 0);
      setEarlier(done ? { mode: done.mode, id: done.study_id, n: done.candidates } : null);
    }).catch((e) => live && !(e instanceof ApiError) && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // Only on opening: a study started here is followed by run().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, base]);

  // Thumbnails once the candidates are in.
  const sbase = mode === "shape" ? "shape-studies" : "gen-studies";
  const cur = mode === "shape" ? shape : study;
  useEffect(() => {
    const cs = cur?.candidates;
    if (!cur || !cs?.length || cs.every((c) => thumbs[c.id])) return;
    const sid = cur.study_id;
    let live = true;
    void (async () => {
      for (const c of cs) {
        if (!live || thumbs[c.id]) continue;
        const m = await api<WireMesh>("GET", `${base}/${sbase}/${sid}/candidates/${c.id}/mesh`);
        if (!live) return;
        const url = thumbnail(m);
        setThumbs((t) => ({ ...t, [c.id]: url }));
      }
    })().catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [cur, base, sbase, thumbs]);

  const run = async () => {
    setError(null);
    setThumbs({});
    setMorph(null);
    setExplain(null);
    const fixtures = pick("fixed");
    const loads = pick("load");
    if (!fixtures.length || !loads.length) return setError("Tick at least one fixed face and one loaded face.");
    const both = !useCarried && loads.every((r) => fixtures.includes(r));
    if (both) return setError("Every loaded face is also fixed, so the part would not feel the load. Tick the load on another face.");
    if (mode === "shape") return runShape(fixtures, loads);
    try {
      setBusy("run");
      const created = await api<Study>("POST", `${base}/branches/${encodeURIComponent(server.branch)}/gen/studies`, {
        tab, body, fixtures, loads: loadsFor(loads),
        keep: pick("keep").length ? [{ faces: pick("keep"), wall_mm: wall }] : [],
        material, target_safety_factor: sf, mass_reduction_pct: reduction, algorithms: algos, ...(element ? { element_mm: element } : {}),
      });
      setStudy(created);
      await api<Study>("POST", `${base}/gen-studies/${created.study_id}/run?wait_ms=0`, {});
      await follow("gen-studies", created.study_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const runShape = async (fixtures: string[], loads: string[]) => {
    try {
      setBusy("run");
      const n = Number(cage);
      const created = await api<ShapeStudy>("POST", `${base}/branches/${encodeURIComponent(server.branch)}/gen/shape-studies`, {
        tab, body, fixtures, loads: loadsFor(loads), keep: pick("keep").filter((r) => !fixtures.includes(r) && !loads.includes(r)),
        material, target_safety_factor: sf, lattice: [n, n, n], symmetry: sym, ...(maxMove ? { max_move_mm: maxMove } : {}),
      });
      setShape(created);
      await api("POST", `${base}/shape-studies/${created.study_id}/run?wait_ms=0`, {});
      await follow("shape-studies", created.study_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const cancel = () => cur && void api("POST", `${base}/${sbase}/${cur.study_id}/cancel`, {}).catch(() => undefined);

  /** Open an applied candidate. A bent solid brings the analysis along, so it is checked again at once, against the part it came from. */
  const openApplied = (id: string) => {
    onClose();
    openTab(id);
    if (mode !== "shape") return;
    if (useCarried && carried && tab) compareFeaWith(server.docId, id, tab, "the original part");
    requestFeaAutoLoad(server.docId, id);
    setAnalysisState({ mode: "stress", on: true });
    dock.open("analysis");
  };

  const apply = async (c: Candidate | ShapeCand) => {
    if (!cur) return;
    try {
      setBusy(`apply-${c.id}`);
      const r = await api<{ tab_id: string; tab_name: string; seq: number }>("POST", `${base}/${sbase}/${cur.study_id}/candidates/${c.id}/apply`, {});
      setApplied((a) => ({ ...a, [c.id]: { tab: r.tab_id, name: r.tab_name } }));
      toast({ title: `Added ${r.tab_name}`, description: `${fmt(c.mass_g)} g, safety factor ${fmt(c.safety_factor, 2)}. One undo removes it.`, tone: "success", action: { label: "Open", run: () => openApplied(r.tab_id) } });
      document.dispatchEvent(new CustomEvent("gc:generative-applied", { detail: { tab: r.tab_id, candidate: c.id, seq: r.seq } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const download = async (c: Candidate | ShapeCand) => {
    if (!cur) return;
    const r = await fetch(`/api${base}/${sbase}/${cur.study_id}/candidates/${c.id}/stl`, { credentials: "include" });
    if (!r.ok) return setError(`STL export failed (${r.status})`);
    save(await r.blob(), `${cur.study_id}-${c.id}.stl`);
  };

  const showMorph = async (c: Candidate | ShapeCand) => {
    if (!cur) return;
    setBusy(`morph-${c.id}`);
    try {
      if (mode === "shape") {
        const r = await api<LatticeMorph>("GET", `${base}/shape-studies/${cur.study_id}/candidates/${c.id}/morph`);
        setMorph({ id: c.id, frames: shapeFrames(r) });
        return;
      }
      const r = await api<{ frames: WireMesh[] }>("GET", `${base}/gen-studies/${cur.study_id}/candidates/${c.id}/morph?frames=12`);
      setMorph({ id: c.id, frames: r.frames });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const showExplain = async (c: Candidate) => {
    if (!study) return;
    const r = await api<{ explanation: string }>("GET", `${base}/gen-studies/${study.study_id}/candidates/${c.id}/explain`);
    setExplain({ id: c.id, text: r.explanation });
  };

  const running = cur && LIVE.includes(cur.status);
  const cands = study?.candidates ?? [];
  const scands = shape?.candidates ?? [];
  const shapeOn = mode === "shape";
  const paramOn = mode === "parametric";
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={paramOn ? "Parametric inverse design (Pareto)" : "Generative design"} size={800} className={`gen-dialog${paramOn ? " is-parametric" : ""}`}
      description={paramOn
        ? "Optimise your own editable CAD variables and feature dimensions across Mass, Cost, Stiffness, Safety Factor, and DFM. Scrub the Pareto frontier and write winning parameters back into your live feature tree."
        : "Lighter shapes for printing. Candidates that reach your target safety factor come first, lightest first; each shows its weight, its safety factor and its print checks."}
      footer={!paramOn && running ? <Button type="button" variant="ghost" size="lg" onClick={cancel} data-testid="gen-cancel">{phrase("Stop the study")}</Button> : undefined}>
      <div className="gen-body" data-testid="gen-dialog" data-status={study?.status ?? "setup"}>
        {!paramOn && error && <p className="gen-error" role="alert">{error}</p>}
        {!tab && <p className="gen-note">{phrase("Open the Component that holds the part, then start a study.")}</p>}
        {tab && paramOn && (
          <>
            <Segmented value={mode} onValueChange={(m) => (setMode(m), setMorph(null), setThumbs({}))} options={MODES} aria-label={phrase("Study kind")} />
            <ParametricPanel
              server={server}
              tab={tab}
              bodies={bodies}
              body={body}
              onBodyChange={setBody}
              faces={faces}
              describeFace={describe}
              readOnlyReason={readOnlyReason}
              onClose={onClose}
            />
          </>
        )}
        {tab && !paramOn && !cur?.candidates && !running && (
          <section className="gen-setup" aria-label={phrase("Study set-up")}>
            <Segmented value={mode} onValueChange={(m) => (setMode(m), setMorph(null), setThumbs({}))} options={MODES} aria-label={phrase("Study kind")} />
            {shapeOn && <p className="gen-note">{phrase("Bends the real solid with a lattice of handles: the output is a solid with one deform feature, editable afterwards. It removes less mass than topology. Fixed, loaded and kept faces are pinned (0.000 mm).")}</p>}
            {earlier && (
              <p className="gen-note" data-testid="gen-earlier">
                {`Your last study of this Component is still on the server (${earlier.n} candidate${earlier.n === 1 ? "" : "s"}).`}{" "}
                <Button type="button" variant="secondary" size="sm" onClick={() => (setMode(earlier.mode), setEarlier(null), void follow(earlier.mode === "shape" ? "shape-studies" : "gen-studies", earlier.id).catch((e) => setError(e instanceof Error ? e.message : String(e))))}>{phrase("Show it")}</Button>
              </p>
            )}
            {carried && useCarried && (
              <div className="gen-note" role="status" data-testid="gen-carried">
                <p>{phrase("From the analysis: the held faces, material, target and")} {carried.words.join("; ")}.</p>
                {carried.left.length > 0 && <p>{phrase("Left out:")} {carried.left.join("; ")}.</p>}
                <Button type="button" variant="secondary" size="sm" onClick={() => setUseCarried(false)}>{phrase("Set one load here instead")}</Button>
              </div>
            )}
            {bodies && bodies.length > 1 && (
              <Field label="Part (also the design space)"><Select value={body} onValueChange={setBody} options={bodies.map((b) => ({ value: b.id, label: b.name }))} /></Field>
            )}
            <div className="gen-faces" role="group" aria-label={phrase("Fixed, loaded and kept faces")}>
              <div className="gen-faces-head"><span>{phrase("Face")}</span><span>{phrase("Fixed")}</span><span>{phrase("Load")}</span><span>{phrase("Keep")}</span></div>
              {!bodies && <p className="gen-note">{phrase("Reading the part…")}</p>}
              {faces.map((f) => (
                <div key={f.ref} className="gen-face-row" data-ref={f.ref}>
                  <span className="gen-face-name">{describe(f)}</span>
                  <Checkbox checked={!!roles[f.ref]?.fixed} onCheckedChange={(v) => setRole(f.ref, "fixed", v)} label={`Fixed: ${describe(f)}`} hideLabel />
                  <Checkbox checked={!!roles[f.ref]?.load} onCheckedChange={(v) => setRole(f.ref, "load", v)} label={`Load on: ${describe(f)}`} hideLabel />
                  <Checkbox checked={!!roles[f.ref]?.keep} onCheckedChange={(v) => setRole(f.ref, "keep", v)} label={`Keep material around: ${describe(f)}`} hideLabel />
                </div>
              ))}
            </div>
            <div className="gen-form">
              {!(carried && useCarried) && (
                <>
                  <Field label="Load"><NumberInput value={force} onChange={(_, v) => v != null && setForce(v)} min={0.001} unit="N" /></Field>
                  <Field label="Load direction"><Select value={dir} onValueChange={setDir} options={DIRS} /></Field>
                </>
              )}
              <Field label="Material"><Select value={material} onValueChange={setMaterial} options={MATERIALS} /></Field>
              <Field label="Target safety factor" hint={GLOSSARY.target}><NumberInput value={sf} onChange={(_, v) => v != null && setSf(v)} min={0.1} max={20} step={0.1} /></Field>
              {shapeOn ? (
                <>
                  <Field label="Cage resolution"><Select value={cage} onValueChange={setCage} options={CAGES} /></Field>
                  <Field label="Max move (blank: 12 % of the diagonal)"><NumberInput value={maxMove ?? ""} onChange={(_, v) => setMaxMove(v && v > 0 ? v : null)} min={0.1} unit="mm" /></Field>
                  <Field label="Symmetry"><Select value={sym} onValueChange={setSym} options={SYMS} /></Field>
                </>
              ) : (
                <>
                  <Field label="Lighter by"><NumberInput value={reduction} onChange={(_, v) => v != null && setReduction(v)} min={0} max={95} unit="%" /></Field>
                  <Field label="Wall kept around kept faces"><NumberInput value={wall} onChange={(_, v) => v != null && setWall(v)} min={0} max={50} unit="mm" /></Field>
                  <Field label="Voxel size (blank: about 14,000 voxels)"><NumberInput value={element ?? ""} onChange={(_, v) => setElement(v && v > 0 ? v : null)} min={0.2} unit="mm" /></Field>
                </>
              )}
            </div>
            {!shapeOn && <fieldset className="gen-algos">
              <legend>{phrase("Algorithms")}</legend>
              {ALGOS.map((a) => (
                <Checkbox key={a.key} checked={algos.includes(a.key)} label={a.label}
                  onCheckedChange={(v) => setAlgos((s) => (v ? [...new Set([...s, a.key])] : s.filter((x) => x !== a.key)))} />
              ))}
            </fieldset>}
            <div className="gen-actions">
              <Button type="button" variant="secondary" size="lg" onClick={() => suggest(false)} data-testid="gen-suggest">{phrase("Suggest from holes")}</Button>
              <Button type="button" variant="primary" size="lg" onClick={() => void run()} loading={busy === "run"} disabled={(!shapeOn && !algos.length) || !bodies?.length} disabledReason={!algos.length ? "Choose at least one algorithm" : "The Component has no solid part"} data-testid="gen-run">{phrase("Run study")}</Button>
            </div>
          </section>
        )}
        {!paramOn && running && cur && (
          <section className="gen-progress" aria-live="polite" data-testid="gen-progress">
            <ProgressBar value={cur.progress} max={1} label={cur.phase} />
            <p className="gen-note">
              {cur.phase} · {cur.solves_used} solves of up to {cur.planned_solves} · {fmt((cur.elapsed_ms ?? 0) / 1000, 0)} s
              {study?.voxels && !shapeOn ? ` · ${study.voxels.design_elements.toLocaleString()} voxels of ${fmt(study.voxels.element_mm, 2)} mm` : ""}
            </p>
          </section>
        )}
        {!paramOn && shapeOn && shape && <CagePanel s={shape} />}
        {!paramOn && shapeOn && scands.length > 0 && shape && (
          <section className="gen-results" aria-label={phrase("Shape candidates")}>
            <Pick cands={scands} />
            <p className="gen-note" data-testid="gen-summary">
              {scands.length} solids from {shape.eval_calls} solves in {fmt((shape.wall_ms ?? 0) / 1000, 0)} s · source {fmt(shape.source_mass_g)} g at SF {fmt(shape.source_safety_factor ?? NaN, 2)} · target SF {fmt(shape.target_safety_factor, 2)} · {shape.material} · FEA {fmt(shape.element_mm, 2)} mm elements
              {shape.cma ? ` · CMA-ES λ ${shape.cma.lambda}, σ ${fmt(shape.cma.sigma[0], 3)} → ${fmt(shape.cma.sigma[shape.cma.sigma.length - 1], 3)}` : ""}
              {shape.message ? ` · ${shape.message}` : ""}
            </p>
            <ol className="gen-grid" data-testid="gen-grid">
              {scands.map((c) => (
                <ShapeCard key={c.id} c={c} lightest={c.id === lightestSafe(scands)?.id} sourceMass={shape.source_mass_g} a={{ apply: () => void apply(c), morph: () => void showMorph(c), stl: () => void download(c), busy, readOnlyReason, thumb: thumbs[c.id], applied: applied[c.id], open: () => openApplied(applied[c.id].tab) }} />
              ))}
            </ol>
            {morph && <Morph key={morph.id} frames={morph.frames} id={morph.id} />}
            <div className="gen-actions">
              <Button type="button" variant="secondary" size="lg" onClick={() => setShape(null)} data-testid="gen-new">{phrase("New study")}</Button>
            </div>
          </section>
        )}
        {!paramOn && !shapeOn && cands.length > 0 && study && (
          <section className="gen-results" aria-label={phrase("Candidates")}>
            <Pick cands={cands} />
            <p className="gen-note" data-testid="gen-summary">
              {cands.length} candidates from {study.eval_calls} solves in {fmt((study.wall_ms ?? 0) / 1000, 0)} s · source {fmt(study.source_mass_g)} g{study.target_mass_g ? ` · target ${fmt(study.target_mass_g)} g` : ""} · safety target {fmt(study.target_safety_factor, 2)} · {study.material}
              {study.message ? ` · ${study.message}` : ""}
            </p>
            <ol className="gen-grid" data-testid="gen-grid">
              {cands.map((c, i) => {
                const fam = familyOf(c.algorithm_key, c.algorithm);
                const twin = nearCopyOf({ ...c, family: fam }, cands.slice(0, i).map((e) => ({ ...e, family: familyOf(e.algorithm_key, e.algorithm) })));
                return (
                <li key={c.id} className="gen-card" data-testid={`gen-card-${c.id}`} data-rank={c.rank} data-mass-g={c.mass_g} data-sf={c.safety_factor} data-safe={c.safe ? "true" : "false"} data-rejected={c.rejected ? "true" : "false"} data-flags={c.flags.length}>
                  <div className="gen-thumb">{thumbs[c.id] ? <img src={thumbs[c.id]} alt={`${c.algorithm}, ${fmt(c.mass_g)} g`} /> : <span className="gen-note">{phrase("Drawing…")}</span>}</div>
                  <div className="gen-card-head"><strong>#{c.rank}</strong> <span>{fam}{c.id === lightestSafe(cands)?.id ? ": the lightest that passed" : ""}</span></div>
                  {twin && <p className="gen-note">{twin}</p>}
                  <div className="gen-nums">
                    <span>{fmt(c.mass_g)} g{c.mass_error_pct != null ? ` (${c.mass_error_pct > 0 ? "+" : ""}${fmt(c.mass_error_pct)} % vs target)` : ` (${fmt(100 * (1 - c.mass_g / study.source_mass_g), 0)} % lighter)`}</span>
                    <SfBadge c={c} />
                  </div>
                  <div className="gen-meta">
                    {orientationWords(c.orientation)} · thinnest {fmt(c.thinnest_member_mm, 2)} mm ({c.thinnest_member_mm >= PRINT_LIMITS.min_member_mm ? "passes" : "under"} the {PRINT_LIMITS.min_member_mm} mm limit) · overhang {fmt(c.overhang_pct)} % ({c.overhang_pct <= PRINT_LIMITS.overhang_area_pct ? "passes" : "over"} the {PRINT_LIMITS.overhang_area_pct} % limit)
                  </div>
                  <details className="gen-detail">
                    <summary>{phrase("Engineering detail")}</summary>
                    <p className="gen-meta">{c.algorithm} · {c.orientation} · {c.triangles.toLocaleString()} triangles{c.watertight ? ", watertight" : ", NOT watertight"} · governed by {c.governing} · {plain(c.solves)} solves, {plain(c.iterations)} iterations{c.converged ? ", converged" : ", not converged"} · tier {c.tier}{c.volume_mm3 != null ? ` · ${plain(c.volume_mm3)} mm³` : ""}</p>
                  </details>
                  {c.flags.length > 0 && <ul className="gen-flags">{c.flags.map((f) => <li key={f}>{f}</li>)}</ul>}
                  {applied[c.id] && (
                    <p className="gen-applied" role="status">
                      {phrase("Added as")} {applied[c.id].name} (one undo removes it).{" "}
                      <Button type="button" variant="secondary" size="lg" onClick={() => openApplied(applied[c.id].tab)} data-testid={`gen-open-${c.id}`}>{phrase("Open tab")}</Button>
                    </p>
                  )}
                  <div className="gen-card-actions">
                    <Button type="button" variant="primary" size="lg" onClick={() => void apply(c)} loading={busy === `apply-${c.id}`} disabled={!!readOnlyReason || c.rejected} disabledReason={readOnlyReason ?? "Rejected: a keep-out lost material or the mesh is open"} data-testid={`gen-apply-${c.id}`}>{phrase("Apply")}</Button>
                    <Button type="button" variant="secondary" size="lg" onClick={() => void showMorph(c)} loading={busy === `morph-${c.id}`} data-testid={`gen-morph-${c.id}`}>{phrase("Morph")}</Button>
                    <Button type="button" variant="ghost" size="lg" onClick={() => void download(c)} data-testid={`gen-stl-${c.id}`}>STL</Button>
                    <Button type="button" variant="ghost" size="lg" onClick={() => void showExplain(c)} data-testid={`gen-explain-${c.id}`}>{phrase("Why?")}</Button>
                  </div>
                </li>
                );
              })}
            </ol>
            {explain && <p className="gen-explain" data-testid="gen-explanation">{explain.text}</p>}
            {morph && <Morph key={morph.id} frames={morph.frames} id={morph.id} />}
            <div className="gen-actions">
              <Button type="button" variant="secondary" size="lg" onClick={() => setStudy(null)} data-testid="gen-new">{phrase("New study")}</Button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}

function Morph({ frames, id }: { frames: WireMesh[]; id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<MorphViewer | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const n = frames.length;
  const denom = Math.max(1, n - 1);
  const frameIndex = n > 0 ? Math.min(n - 1, Math.round(t * (n - 1))) : 0;
  useEffect(() => {
    if (!host.current) return;
    const v = new MorphViewer(host.current, frames, `Morph from the source part to candidate ${id}`);
    viewer.current = v;
    v.show(0);
    return () => v.dispose();
  }, [frames, id]);
  useEffect(() => {
    if (n > 0) viewer.current?.show(frameIndex);
  }, [frameIndex, n]);
  useEffect(() => {
    if (!playing || n <= 1) return;
    let dirn = 1;
    const h = setInterval(() => setT((x) => {
      let y = x + dirn / denom;
      if (y > 1 || y < 0) {
        dirn = -dirn;
        y = Math.min(1, Math.max(0, x + dirn / denom));
      }
      return Math.round(y * denom) / denom;
    }), 180);
    return () => clearInterval(h);
  }, [playing, n, denom]);
  const grab = async () => {
    const b = await viewer.current?.png();
    if (b) save(b, `morph-${id}-t${Math.round(t * 100)}.png`);
  };
  const frame = frames[frameIndex];
  return (
    <section className="gen-morph" aria-label={`Morph to ${id}`} data-testid="gen-morph" data-t={t.toFixed(3)} data-frame-triangles={frame?.triangles}>
      <div className="gen-morph-view" ref={host} />
      <div className="gen-morph-bar">
        <Button type="button" variant="secondary" size="lg" onClick={() => setPlaying((p) => !p)} aria-pressed={playing} disabled={n <= 1} disabledReason="Only one frame to display" data-testid="gen-morph-play">{playing ? "Pause" : "Play"}</Button>
        <Slider value={t} onValueChange={setT} min={0} max={1} step={1 / denom} aria-label={phrase("Source to candidate")} formatValue={(v) => `${Math.round(v * 100)} %`} showValue className="gen-morph-slider" />
        <Button type="button" variant="ghost" size="lg" onClick={() => void grab()} data-testid="gen-morph-grab">{phrase("Save frame")}</Button>
      </div>
      <p className="gen-note">{phrase("Frame")} {n > 0 ? frameIndex + 1 : 0} of {n}: {frame?.triangles.toLocaleString()} triangles{frame?.bytes ? `, ${((frame.bytes.positions + frame.bytes.indices) / 1024).toFixed(0)} KiB as base64 f32/u32` : ""}</p>
    </section>
  );
}
