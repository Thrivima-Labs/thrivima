/**
 * Parametric Inverse Design (Multi-Objective Pareto Studio):
 * Optimise the Component's OWN editable CAD variables and feature parameters
 * (never dead meshes) across Mass, Unit Cost, Stiffness/Deflection, Safety Factor,
 * and DFM — then scrub a live Pareto trade-off slider and write winning parameters
 * straight back into the feature tree (1 undo step) or a Design Table configuration.
 */
import { phrase } from "../../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, CircleCheck, CircleX, SlidersHorizontal, Sparkles } from "lucide-react";
import { api } from "../../api/http";
import { Badge, Button, Checkbox, Field, Input, NumberInput, ProgressBar, Select, Slider, toast } from "../../ui";
import { MorphViewer, type WireMesh } from "./render";
import type { ParametricCandidate, ParametricSensitivity, ParametricStatus } from "@graphicad/ai-core/src/gen/parametricTools";

export interface ParametricFace {
  ref: string;
  type: string;
  area?: number;
  origin?: number[];
  normal?: number[];
  radius?: number;
}

export interface ParametricBody {
  id: string;
  name: string;
  kind?: string;
  faces?: ParametricFace[];
}

interface DiscoveredVar {
  id: string;
  source: "variable" | "doc_variable" | "feature_param";
  label: string;
  expr: string;
  baseline: number;
  min: number;
  max: number;
  step: number;
  kind: "continuous" | "integer";
  unit?: string | null;
  recommended: boolean;
}

interface DiscoverResponse {
  ok: boolean;
  tab: string;
  variables: DiscoveredVar[];
  fea: { has_setup: boolean; material?: string | null; fixtures: string[]; loads_count: number };
  default_process: string;
  materials: { key: string; label: string; density_g_cm3: number }[];
  processes: { key: string; label: string }[];
}

interface VarRow extends DiscoveredVar {
  enabled: boolean;
}

export interface ParametricPanelProps {
  server: { docId: string; branch: string };
  tab: string;
  bodies: ParametricBody[] | null;
  body: string;
  onBodyChange: (id: string) => void;
  faces: ParametricFace[];
  describeFace: (f: ParametricFace) => string;
  readOnlyReason: string | null;
  onClose: () => void;
}

const fmt = (v: number | null | undefined, d = 1) => (v != null && Number.isFinite(v) ? v.toFixed(d) : "–");
const fmtDelta = (v: number | null | undefined) => {
  if (v == null || !Number.isFinite(v) || Math.abs(v) < 0.05) return "0%";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
};

const DIRS = ["-z", "+z", "-x", "+x", "-y", "+y"].map((d) => ({ value: d, label: `${d.toUpperCase()} direction` }));
const BUDGETS = [
  { value: "14", label: "Quick (14 evals)" },
  { value: "28", label: "Balanced (28 evals)" },
  { value: "48", label: "Thorough (48 evals)" },
  { value: "72", label: "Deep (72 evals)" },
];
const QUANTITIES = [
  { value: "1", label: "1 (prototype)" },
  { value: "10", label: "10 (small batch)" },
  { value: "100", label: "100 (pilot run)" },
  { value: "1000", label: "1,000 (production)" },
];
const OBJECTIVE_OPTS = [
  { key: "mass", label: "Minimise mass" },
  { key: "cost", label: "Minimise unit cost" },
  { key: "deflection", label: "Maximise stiffness", needsFea: true },
  { key: "safety_factor", label: "Maximise safety factor", needsFea: true },
  { key: "dfm", label: "Minimise DFM issues" },
];

type AxisKey = "mass_g" | "unit_cost_usd" | "max_deflection_mm" | "safety_factor";

const AXIS_META: Record<AxisKey, { label: string; short: string; unit: string; lowerBetter: boolean }> = {
  mass_g: { label: "Mass (g)", short: "Mass", unit: "g", lowerBetter: true },
  unit_cost_usd: { label: "Unit Cost (USD)", short: "Cost", unit: "$", lowerBetter: true },
  max_deflection_mm: { label: "Max Deflection (mm)", short: "Deflection", unit: "mm", lowerBetter: true },
  safety_factor: { label: "Safety Factor", short: "SF", unit: "", lowerBetter: false },
};

const PRESET_LABELS: Record<string, string> = {
  lightest: "Lightest",
  balanced: "Balanced (Knee)",
  cheapest: "Cheapest",
  stiffest: "Stiffest",
  strongest: "Strongest",
};

const SOURCE_TAG: Record<DiscoveredVar["source"], string> = {
  variable: "Var",
  doc_variable: "Doc",
  feature_param: "Feature",
};

export function ParametricPanel({
  server,
  tab,
  bodies,
  body,
  onBodyChange,
  faces,
  describeFace,
  readOnlyReason,
}: ParametricPanelProps) {
  const base = `/documents/${server.docId}`;
  const br = encodeURIComponent(server.branch);

  const [discover, setDiscover] = useState<DiscoverResponse | null>(null);
  const [rows, setRows] = useState<VarRow[]>([]);
  const [material, setMaterial] = useState("al6061");
  const [process, setProcess] = useState("cnc_milling");
  const [quantity, setQuantity] = useState("100");
  const [maxEvals, setMaxEvals] = useState("28");
  const [objectives, setObjectives] = useState<string[]>(["mass", "cost"]);
  const [runDfm, setRunDfm] = useState(true);
  const [requireDfmClean, setRequireDfmClean] = useState(false);
  const [minSf, setMinSf] = useState<number | null>(2.0);
  const [maxDefl, setMaxDefl] = useState<number | null>(null);
  const [maxCost, setMaxCost] = useState<number | null>(null);

  // FEA controls
  const [useFea, setUseFea] = useState(false);
  const [useCustomFea, setUseCustomFea] = useState(false);
  const [feaRoles, setFeaRoles] = useState<Record<string, { fixed: boolean; load: boolean }>>({});
  const [forceN, setForceN] = useState(100);
  const [forceDir, setForceDir] = useState("-z");

  // Study execution & results
  const [study, setStudy] = useState<ParametricStatus | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [axisX, setAxisX] = useState<AxisKey>("mass_g");
  const [axisY, setAxisY] = useState<AxisKey>("unit_cost_usd");
  const [meshes, setMeshes] = useState<Record<string, WireMesh>>({});
  const [configName, setConfigName] = useState("");
  const [appliedInfo, setAppliedInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const poll = useRef<AbortController | null>(null);

  // Auto-discover optimisable variables & FEA setup on the open tab.
  useEffect(() => {
    const ac = new AbortController();
    setDiscover(null);
    setError(null);
    api<DiscoverResponse>("GET", `${base}/branches/${br}/parametric/discover?tab=${encodeURIComponent(tab)}`, undefined, { signal: ac.signal })
      .then((d) => {
        setDiscover(d);
        let picked = 0;
        setRows(
          d.variables.map((v) => {
            const on = v.recommended && picked < 5;
            if (on) picked++;
            return { ...v, enabled: on };
          }),
        );
        if (d.default_process) setProcess(d.default_process);
        if (d.fea.material) setMaterial(d.fea.material);
        if (d.fea.has_setup) {
          setUseFea(true);
          setUseCustomFea(false);
          setObjectives(["mass", "cost", "deflection"]);
        } else {
          setUseFea(false);
          setUseCustomFea(false);
          setObjectives(["mass", "cost"]);
        }
      })
      .catch((e) => !ac.signal.aborted && setError(e instanceof Error ? e.message : String(e)));
    return () => ac.abort();
  }, [base, br, tab]);

  useEffect(() => () => poll.current?.abort(), []);

  const updateRow = (id: string, patch: Partial<VarRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const toggleObjective = (key: string, checked: boolean) => {
    setObjectives((prev) => (checked ? [...new Set([...prev, key])] : prev.filter((k) => k !== key)));
  };

  const follow = useCallback(
    async (sid: string) => {
      poll.current?.abort();
      const ac = new AbortController();
      poll.current = ac;
      for (;;) {
        const s = await api<ParametricStatus>("GET", `${base}/parametric-studies/${sid}?wait_ms=1500`, undefined, { signal: ac.signal });
        if (ac.signal.aborted) return;
        setStudy(s);
        if (!["running", "queued", "planned"].includes(s.status)) {
          const initial = s.presets?.balanced ?? s.presets?.lightest ?? s.pareto?.[0]?.id ?? s.baseline?.id ?? null;
          setSelectedId(initial);
          if (s.has_fea) {
            setAxisX("mass_g");
            setAxisY("max_deflection_mm");
          } else {
            setAxisX("mass_g");
            setAxisY("unit_cost_usd");
          }
          return s;
        }
      }
    },
    [base],
  );

  const runStudy = async () => {
    setError(null);
    setAppliedInfo(null);
    setMeshes({});
    const activeVars = rows.filter((r) => r.enabled);
    if (!activeVars.length) return setError("Tick at least one variable or feature parameter to optimise.");
    for (const v of activeVars) {
      if (!(v.max > v.min)) return setError(`Variable ${v.label}: max (${v.max}) must be greater than min (${v.min}).`);
    }
    const activeObjs = objectives.filter((o) => useFea || (o !== "deflection" && o !== "safety_factor"));
    if (!activeObjs.length) return setError("Select at least one optimisation objective.");

    const payload: Record<string, unknown> = {
      tab,
      ...(body ? { body } : {}),
      variables: activeVars.map((v) => ({ id: v.id, label: v.label, min: v.min, max: v.max, step: v.step > 0 ? v.step : undefined, kind: v.kind })),
      objectives: activeObjs,
      constraints: {
        ...(useFea && minSf && minSf > 0 ? { min_safety_factor: minSf } : {}),
        ...(useFea && maxDefl && maxDefl > 0 ? { max_deflection_mm: maxDefl } : {}),
        ...(maxCost && maxCost > 0 ? { max_cost_usd: maxCost } : {}),
        require_dfm_clean: requireDfmClean,
      },
      material,
      process,
      quantity: Math.max(1, Number(quantity) || 10),
      run_dfm: runDfm,
      use_tab_fea: useFea && !useCustomFea,
      max_evals: Number(maxEvals) || 28,
    };

    if (useFea && (useCustomFea || !discover?.fea.has_setup)) {
      const fixRefs = Object.entries(feaRoles)
        .filter(([, r]) => r.fixed)
        .map(([ref]) => ref);
      const loadRefs = Object.entries(feaRoles)
        .filter(([, r]) => r.load)
        .map(([ref]) => ref);
      if (!fixRefs.length || !loadRefs.length) {
        return setError("Structural FEA is enabled: tick at least one Fixed face and one Load face (or turn FEA off for fast Mass + Cost + DFM optimisation).");
      }
      payload.fixtures = fixRefs;
      payload.loads = [{ faces: loadRefs, magnitude_n: forceN, direction: forceDir }];
      payload.use_tab_fea = false;
    }

    try {
      setBusy("run");
      const created = await api<ParametricStatus>("POST", `${base}/branches/${br}/gen/parametric-studies`, payload);
      setStudy(created);
      await api<ParametricStatus>("POST", `${base}/parametric-studies/${created.study_id}/run?wait_ms=0`, {});
      await follow(created.study_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const cancelStudy = () => {
    if (!study) return;
    void api("POST", `${base}/parametric-studies/${study.study_id}/cancel`, {}).catch(() => undefined);
  };

  // Prefetch 3D preview meshes for the Pareto frontier + baseline so slider scrubbing is instant.
  useEffect(() => {
    if (!study || !study.pareto?.length) return;
    const ids = [...new Set([...(study.baseline ? [study.baseline.id] : []), ...study.pareto.map((p) => p.id)])];
    const sid = study.study_id;
    let alive = true;
    void (async () => {
      for (const cid of ids) {
        if (!alive || meshes[cid]) continue;
        try {
          const m = await api<WireMesh>("GET", `${base}/parametric-studies/${sid}/candidates/${encodeURIComponent(cid)}/mesh`);
          if (!alive) return;
          setMeshes((prev) => (prev[cid] ? prev : { ...prev, [cid]: m }));
        } catch {
          // ignore mesh preview errors on individual points
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [study, base, meshes]);

  // Also fetch mesh on-demand if user clicks a non-Pareto scatter point.
  useEffect(() => {
    if (!study || !selectedId || meshes[selectedId]) return;
    const sid = study.study_id;
    let alive = true;
    void api<WireMesh>("GET", `${base}/parametric-studies/${sid}/candidates/${encodeURIComponent(selectedId)}/mesh`)
      .then((m) => alive && setMeshes((prev) => ({ ...prev, [selectedId]: m })))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [study, selectedId, meshes, base]);

  const pareto = study?.pareto ?? [];
  const allPoints = study?.all_points ?? pareto;
  const selected: ParametricCandidate | null = useMemo(
    () => allPoints.find((p) => p.id === selectedId) ?? pareto[0] ?? study?.baseline ?? null,
    [allPoints, selectedId, pareto, study?.baseline],
  );
  const sliderIndex = useMemo(() => {
    if (!selected) return 0;
    const idx = pareto.findIndex((p) => p.id === selected.id);
    return idx >= 0 ? idx : 0;
  }, [pareto, selected]);

  const applyCandidate = async (mode: "variables" | "configuration") => {
    if (!study || !selected) return;
    setError(null);
    try {
      setBusy(`apply-${mode}`);
      const r = await api<{ ok: boolean; mode: string; tab_id: string; configuration?: string; seq: number }>(
        "POST",
        `${base}/parametric-studies/${study.study_id}/candidates/${encodeURIComponent(selected.id)}/apply`,
        { mode, ...(mode === "configuration" && configName.trim() ? { name: configName.trim() } : {}) },
      );
      const msg =
        mode === "configuration"
          ? `Saved configuration "${r.configuration ?? selected.id}" to Design Table (${fmt(selected.mass_g)} g, $${fmt(selected.unit_cost_usd, 2)}). One undo removes it.`
          : `Updated live feature tree to ${selected.id} (${fmt(selected.mass_g)} g, $${fmt(selected.unit_cost_usd, 2)}). One undo restores previous values.`;
      setAppliedInfo(msg);
      toast({ title: mode === "configuration" ? "Configuration saved" : "Feature tree updated", description: msg, tone: "success" });
      document.dispatchEvent(new CustomEvent("gc:generative-applied", { detail: { tab: r.tab_id, candidate: selected.id, seq: r.seq } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const running = study && ["running", "queued", "planned"].includes(study.status);
  const done = study && !running && (study.pareto?.length ?? 0) > 0;
  const materialOpts = (discover?.materials ?? [{ key: "al6061", label: "Aluminium 6061-T6" }, { key: "petg", label: "PETG" }]).map((m) => ({ value: m.key, label: m.label }));
  const processOpts = (discover?.processes ?? [{ key: "cnc_milling", label: "CNC Milling (3-axis)" }, { key: "fdm", label: "FDM 3D Print" }]).map((p) => ({ value: p.key, label: p.label }));

  const axisOpts: { value: AxisKey; label: string }[] = useMemo(() => {
    const opts: { value: AxisKey; label: string }[] = [
      { value: "mass_g", label: AXIS_META.mass_g.label },
      { value: "unit_cost_usd", label: AXIS_META.unit_cost_usd.label },
    ];
    if (study?.has_fea) {
      opts.push({ value: "max_deflection_mm", label: AXIS_META.max_deflection_mm.label });
      opts.push({ value: "safety_factor", label: AXIS_META.safety_factor.label });
    }
    return opts;
  }, [study?.has_fea]);

  return (
    <div className="pareto-root" data-testid="pareto-panel">
      {error && (
        <p className="gen-error" role="alert">
          {error}
        </p>
      )}

      {/* ---------------- SETUP SCREEN ---------------- */}
      {!running && !done && (
        <section className="gen-setup" aria-label={phrase("Parametric inverse design set-up")}>
          <p className="gen-note">
            {phrase("Optimises")} <strong>{phrase("your own editable CAD variables and feature dimensions")}</strong> with surrogate-assisted multi-objective search (LHS + RBF NSGA-II). Every Pareto point rebuilds as a real B-rep solid with live unit-cost, DFM, and optional FEA — never a dead mesh.
          </p>

          {bodies && bodies.length > 1 && (
            <Field label="Target part">
              <Select value={body} onValueChange={onBodyChange} options={bodies.map((b) => ({ value: b.id, label: b.name }))} />
            </Field>
          )}

          {/* Auto-discovered editable variables & feature parameters */}
          <div className="pareto-vars" role="group" aria-label={phrase("Design variables and parameters")}>
            <div className="pareto-vars-head">
              <span>{phrase("Use")}</span>
              <span>{phrase("Parameter")}</span>
              <span>{phrase("Current")}</span>
              <span>{phrase("Min")}</span>
              <span>{phrase("Max")}</span>
              <span>{phrase("Step")}</span>
            </div>
            {!discover && <p className="gen-note pareto-pad">{phrase("Discovering editable variables and feature dimensions…")}</p>}
            {discover && rows.length === 0 && (
              <p className="gen-note pareto-pad">
                No numeric variables or editable feature dimensions found on this Component. Add a variable (e.g. <code>#wall = 4 mm</code>) or an Extrude/Shell/Fillet/Rib feature first.
              </p>
            )}
            {rows.map((r) => (
              <div key={r.id} className={`pareto-var-row ${r.enabled ? "is-on" : ""}`} data-var-id={r.id}>
                <Checkbox checked={r.enabled} onCheckedChange={(v) => updateRow(r.id, { enabled: v })} label={`Optimise ${r.label}`} hideLabel />
                <span className="pareto-var-name">
                  <strong>{r.label}</strong>
                  <Badge tone={r.source === "variable" ? "accent" : "neutral"} size="sm">
                    {SOURCE_TAG[r.source]}
                  </Badge>
                </span>
                <span className="pareto-num">{r.expr}</span>
                <NumberInput value={r.min} onChange={(_, v) => v != null && updateRow(r.id, { min: v })} step={r.step || 0.5} aria-label={`${r.label} min`} />
                <NumberInput value={r.max} onChange={(_, v) => v != null && updateRow(r.id, { max: v })} step={r.step || 0.5} aria-label={`${r.label} max`} />
                <NumberInput value={r.step} onChange={(_, v) => v != null && v > 0 && updateRow(r.id, { step: v })} min={0.05} step={0.1} aria-label={`${r.label} step`} />
              </div>
            ))}
          </div>

          {/* Process, Material, Quantity, Budget */}
          <div className="gen-form">
            <Field label="Material">
              <Select value={material} onValueChange={setMaterial} options={materialOpts} />
            </Field>
            <Field label="Manufacturing process">
              <Select value={process} onValueChange={setProcess} options={processOpts} />
            </Field>
            <Field label="Batch quantity (costing)">
              <Select value={quantity} onValueChange={setQuantity} options={QUANTITIES} />
            </Field>
            <Field label="Search budget">
              <Select value={maxEvals} onValueChange={setMaxEvals} options={BUDGETS} />
            </Field>
          </div>

          {/* Objectives */}
          <fieldset className="gen-algos">
            <legend>{phrase("Pareto objectives (trade-off axes)")}</legend>
            {OBJECTIVE_OPTS.map((o) => {
              const disabled = !!o.needsFea && !useFea;
              return (
                <Checkbox
                  key={o.key}
                  checked={!disabled && objectives.includes(o.key)}
                  disabled={disabled}
                  label={o.label}
                  onCheckedChange={(v) => toggleObjective(o.key, v)}
                />
              );
            })}
          </fieldset>

          {/* Constraints & FEA toggle */}
          <div className="pareto-constraints">
            <div className="pareto-toggles">
              <Checkbox checked={runDfm} onCheckedChange={setRunDfm} label="Run live DFM checks" />
              <Checkbox checked={requireDfmClean} disabled={!runDfm} onCheckedChange={setRequireDfmClean} label="Hard constraint: 0 DFM errors" />
              <Checkbox
                checked={useFea}
                onCheckedChange={(v) => {
                  setUseFea(v);
                  if (v && !objectives.includes("deflection")) setObjectives((prev) => [...prev, "deflection"]);
                }}
                label={discover?.fea.has_setup ? `Include Structural FEA (existing setup: ${discover.fea.fixtures.length} fixed, ${discover.fea.loads_count} load)` : "Include Structural FEA (pick fixed & load faces)"}
              />
            </div>

            <div className="gen-form">
              {useFea && (
                <>
                  <Field label="Min safety factor">
                    <NumberInput value={minSf ?? ""} onChange={(_, v) => setMinSf(v && v > 0 ? v : null)} min={0.1} max={20} step={0.1} />
                  </Field>
                  <Field label="Max deflection (optional)">
                    <NumberInput value={maxDefl ?? ""} onChange={(_, v) => setMaxDefl(v && v > 0 ? v : null)} min={0.001} step={0.05} unit="mm" />
                  </Field>
                </>
              )}
              <Field label="Max unit cost (optional)">
                <NumberInput value={maxCost ?? ""} onChange={(_, v) => setMaxCost(v && v > 0 ? v : null)} min={0.1} step={1} unit="$" />
              </Field>
            </div>

            {useFea && discover?.fea.has_setup && (
              <div className="pareto-toggles">
                <Checkbox checked={useCustomFea} onCheckedChange={setUseCustomFea} label="Override tab's FEA fixtures/loads for this study" />
              </div>
            )}

            {useFea && (useCustomFea || !discover?.fea.has_setup) && (
              <div className="pareto-fea-pick">
                <div className="gen-faces" role="group" aria-label={phrase("FEA fixed and loaded faces")}>
                  <div className="gen-faces-head pareto-fea-head">
                    <span>{phrase("Face")}</span>
                    <span>{phrase("Fixed")}</span>
                    <span>{phrase("Load")}</span>
                  </div>
                  {faces.map((f) => (
                    <div key={f.ref} className="gen-face-row pareto-fea-head">
                      <span className="gen-face-name">{describeFace(f)}</span>
                      <Checkbox
                        checked={!!feaRoles[f.ref]?.fixed}
                        onCheckedChange={(v) => setFeaRoles((r) => ({ ...r, [f.ref]: { ...(r[f.ref] ?? { fixed: false, load: false }), fixed: v } }))}
                        label={`Fixed: ${describeFace(f)}`}
                        hideLabel
                      />
                      <Checkbox
                        checked={!!feaRoles[f.ref]?.load}
                        onCheckedChange={(v) => setFeaRoles((r) => ({ ...r, [f.ref]: { ...(r[f.ref] ?? { fixed: false, load: false }), load: v } }))}
                        label={`Load: ${describeFace(f)}`}
                        hideLabel
                      />
                    </div>
                  ))}
                </div>
                <div className="gen-form">
                  <Field label="Load force">
                    <NumberInput value={forceN} onChange={(_, v) => v != null && setForceN(v)} min={0.01} unit="N" />
                  </Field>
                  <Field label="Load direction">
                    <Select value={forceDir} onValueChange={setForceDir} options={DIRS} />
                  </Field>
                </div>
              </div>
            )}
          </div>

          <div className="gen-actions">
            <Button
              type="button"
              variant="primary"
              size="lg"
              icon={Sparkles}
              onClick={() => void runStudy()}
              loading={busy === "run"}
              disabled={!rows.some((r) => r.enabled) || !bodies?.length}
              disabledReason={!bodies?.length ? "Component has no solid part" : "Select at least one parameter"}
              data-testid="pareto-run"
            >
              {phrase("Find Pareto Frontier")}
            </Button>
          </div>
        </section>
      )}

      {/* ---------------- RUNNING PROGRESS ---------------- */}
      {running && study && (
        <section className="gen-progress" aria-live="polite" data-testid="pareto-progress">
          <ProgressBar value={study.progress} max={1} label={study.phase} />
          <p className="gen-note">
            {study.phase} · {study.evals_used} / {study.planned_evals} B-rep evaluations · {study.feasible_count} feasible · {study.pareto_count} on Pareto front · {fmt((study.elapsed_ms ?? 0) / 1000, 0)} s
          </p>
          <div className="gen-actions">
            <Button type="button" variant="ghost" size="lg" onClick={cancelStudy} data-testid="pareto-cancel">
              Stop &amp; keep best
            </Button>
          </div>
        </section>
      )}

      {/* ---------------- INTERACTIVE PARETO STUDIO ---------------- */}
      {done && study && selected && (
        <section className="pareto-results" aria-label={phrase("Pareto frontier explorer")} data-testid="pareto-results">
          <div className="pareto-summary-bar">
            <Badge tone={study.has_strict_feasible ? "success" : "warning"} variant="solid" icon={study.has_strict_feasible ? CircleCheck : CircleAlert}>
              {study.has_strict_feasible ? `${pareto.length} Pareto-optimal designs` : "Closest valid designs"}
            </Badge>
            <span className="gen-note">
              {study.evals_used} real B-rep rebuilds in {fmt((study.wall_ms ?? 0) / 1000, 1)} s · {study.feasible_count} feasible
              {study.rebuild_failed_count ? ` · ${study.rebuild_failed_count} unbuildable skipped` : ""} · {study.material} · {study.process.replace("_", " ")} (qty {study.quantity})
            </span>
          </div>

          {study.message && <p className="gen-note">{study.message}</p>}

          {/* Preset quick-picks + live Pareto trade-off slider */}
          <div className="pareto-slider-panel">
            <div className="pareto-presets" role="group" aria-label={phrase("Pareto trade-off presets")}>
              {Object.entries(study.presets ?? {}).map(([preset, cid]) => (
                <Button
                  key={preset}
                  type="button"
                  size="sm"
                  variant={selected.id === cid ? "primary" : "secondary"}
                  onClick={() => setSelectedId(cid)}
                  data-testid={`pareto-preset-${preset}`}
                >
                  {PRESET_LABELS[preset] ?? preset}
                </Button>
              ))}
              {study.baseline && (
                <Button
                  type="button"
                  size="sm"
                  variant={selected.id === study.baseline.id ? "primary" : "ghost"}
                  onClick={() => setSelectedId(study.baseline!.id)}
                  data-testid="pareto-preset-baseline"
                >
                  {phrase("Baseline")}
                </Button>
              )}
            </div>

            {pareto.length > 1 && (
              <div className="pareto-slider-row">
                <span className="pareto-slider-end">{phrase("Lightest")}</span>
                <Slider
                  value={sliderIndex}
                  onValueChange={(idx) => {
                    const p = pareto[Math.round(idx)];
                    if (p) setSelectedId(p.id);
                  }}
                  min={0}
                  max={pareto.length - 1}
                  step={1}
                  aria-label={phrase("Pareto trade-off slider")}
                  formatValue={(v) => `${pareto[Math.round(v)]?.id ?? ""} (${Math.round(v) + 1}/${pareto.length})`}
                  showValue
                  className="gen-morph-slider"
                />
                <span className="pareto-slider-end">{study.has_fea ? "Stiffest / Heaviest" : "Heaviest"}</span>
              </div>
            )}
          </div>

          {/* Stage: 3D Live Preview + Interactive SVG Pareto Chart */}
          <div className="pareto-stage">
            <div className="pareto-preview-box">
              <div className="pareto-box-head">
                <strong>
                  {selected.id === "base" ? "Baseline" : `Candidate ${selected.id}`}
                </strong>
                <div className="pareto-badges">
                  {selected.badges
                    .filter((b) => b !== "dfm_clean")
                    .map((b) => (
                      <Badge key={b} tone={b === "balanced" ? "accent" : "success"} size="sm">
                        {PRESET_LABELS[b] ?? b}
                      </Badge>
                    ))}
                  {!selected.feasible && (
                    <Badge tone="danger" size="sm" icon={CircleX}>
                      {phrase("Constraint missed")}
                    </Badge>
                  )}
                </div>
              </div>
              <LiveCandidateMesh mesh={meshes[selected.id]} label={`3D preview of ${selected.id}`} />
            </div>

            <div className="pareto-chart-box">
              <div className="pareto-box-head">
                <strong>{phrase("Pareto Frontier")}</strong>
                <div className="pareto-axis-picks">
                  <Select value={axisX} onValueChange={(v) => setAxisX(v as AxisKey)} options={axisOpts} aria-label={phrase("X axis")} />
                  <span className="gen-note">{phrase("vs")}</span>
                  <Select value={axisY} onValueChange={(v) => setAxisY(v as AxisKey)} options={axisOpts} aria-label={phrase("Y axis")} />
                </div>
              </div>
              <ParetoScatterChart
                points={allPoints}
                pareto={pareto}
                baselineId={study.baseline?.id}
                selectedId={selected.id}
                axisX={axisX}
                axisY={axisY}
                onSelect={setSelectedId}
              />
            </div>
          </div>

          {/* Engineering Scorecard vs Baseline */}
          <div className="pareto-scorecard">
            <div className="pareto-metric">
              <span className="pareto-metric-k">{phrase("Mass")}</span>
              <strong className="pareto-metric-v">{fmt(selected.mass_g)} g</strong>
              <span className={`pareto-delta ${selected.mass_delta_pct <= 0 ? "good" : "warn"}`}>{fmtDelta(selected.mass_delta_pct)} vs base</span>
            </div>
            <div className="pareto-metric">
              <span className="pareto-metric-k">Unit Cost (qty {study.quantity})</span>
              <strong className="pareto-metric-v">${fmt(selected.unit_cost_usd, 2)}</strong>
              <span className={`pareto-delta ${selected.cost_delta_pct <= 0 ? "good" : "warn"}`}>
                {fmtDelta(selected.cost_delta_pct)} · mat ${fmt(selected.cost_split.material, 2)} / mach ${fmt(selected.cost_split.machine, 2)}
              </span>
            </div>
            {study.has_fea && (
              <>
                <div className="pareto-metric">
                  <span className="pareto-metric-k">{phrase("Safety Factor")}</span>
                  <strong className="pareto-metric-v">{fmt(selected.safety_factor, 2)}</strong>
                  <span className="gen-meta">Max σ {fmt(selected.max_von_mises_mpa, 1)} MPa</span>
                </div>
                <div className="pareto-metric">
                  <span className="pareto-metric-k">{phrase("Max Deflection")}</span>
                  <strong className="pareto-metric-v">{fmt(selected.max_deflection_mm, 3)} mm</strong>
                  <span className={`pareto-delta ${(selected.deflection_delta_pct ?? 0) <= 0 ? "good" : "warn"}`}>{fmtDelta(selected.deflection_delta_pct)} vs base</span>
                </div>
              </>
            )}
            <div className="pareto-metric">
              <span className="pareto-metric-k">{phrase("Manufacturability (DFM)")}</span>
              <strong className="pareto-metric-v">{selected.dfm_errors === 0 ? "Clean" : `${selected.dfm_errors} err`}</strong>
              <span className="gen-meta">
                {selected.dfm_warnings} warn · {selected.setups} setup{selected.setups === 1 ? "" : "s"}
              </span>
            </div>
          </div>

          {selected.violation_reasons?.length > 0 && (
            <ul className="gen-flags">
              {selected.violation_reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}

          {/* Parameter Diff + Sensitivity Table */}
          <div className="pareto-diff-table">
            <div className="pareto-diff-head">
              <span>{phrase("Parameter")}</span>
              <span>{phrase("Baseline")}</span>
              <span>Selected ({selected.id})</span>
              <span>{phrase("Change")}</span>
              <span>{phrase("Driver Sensitivity")}</span>
            </div>
            {study.variables.map((v) => {
              const p = selected.parameters?.[v.id];
              const sens: ParametricSensitivity | undefined = study.sensitivity?.find((s) => s.var_id === v.id);
              return (
                <div key={v.id} className="pareto-diff-row">
                  <strong>{v.label}</strong>
                  <span className="pareto-num">{fmt(v.baseline, 2)}{v.unit ? ` ${v.unit}` : ""}</span>
                  <strong className="pareto-num pareto-val-accent">{p ? p.expr : fmt(v.baseline, 2)}</strong>
                  <span className="pareto-num gen-meta">{p ? fmtDelta(p.delta_pct) : "0%"}</span>
                  <div className="pareto-sens-cell">
                    {sens && (
                      <>
                        <div className="pareto-sens-bar">
                          <div className="pareto-sens-fill" style={{ width: `${Math.round(sens.importance * 100)}%` }} />
                        </div>
                        <span className="gen-meta">{sens.summary}</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {appliedInfo && (
            <p className="gen-applied" role="status" data-testid="pareto-applied">
              {appliedInfo}
            </p>
          )}

          {/* Apply Actions: Write straight to real editable feature tree OR Design Table configuration */}
          <div className="pareto-apply-bar">
            {study.can_save_config && (
              <Input
                value={configName}
                onChange={(e) => setConfigName(e.target.value)}
                placeholder={`Config name (default: Pareto ${selected.id})`}
                aria-label={phrase("Configuration name")}
                className="pareto-cfg-input"
              />
            )}
            <div className="gen-actions">
              <Button type="button" variant="ghost" size="lg" onClick={() => setStudy(null)} data-testid="pareto-new">
                {phrase("New study")}
              </Button>
              {study.can_save_config && (
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => void applyCandidate("configuration")}
                  loading={busy === "apply-configuration"}
                  disabled={!!readOnlyReason || !selected.rebuild_ok}
                  disabledReason={readOnlyReason ?? "Candidate failed to rebuild"}
                  data-testid="pareto-save-config"
                >
                  {phrase("Save as Configuration")}
                </Button>
              )}
              <Button
                type="button"
                variant="primary"
                size="lg"
                icon={SlidersHorizontal}
                onClick={() => void applyCandidate("variables")}
                loading={busy === "apply-variables"}
                disabled={!!readOnlyReason || !selected.rebuild_ok}
                disabledReason={readOnlyReason ?? "Candidate failed to rebuild"}
                data-testid="pareto-apply"
              >
                {phrase("Apply to Feature Tree")}
              </Button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/** Single-frame 3D preview driven by MorphViewer so scrubbing updates cleanly with 1 WebGL context. */
function LiveCandidateMesh({ mesh, label }: { mesh?: WireMesh; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<MorphViewer | null>(null);
  useEffect(() => {
    if (!host.current || !mesh) return;
    const v = new MorphViewer(host.current, [mesh], label);
    v.show(0);
    viewer.current = v;
    return () => {
      v.dispose();
      viewer.current = null;
    };
  }, [mesh, label]);
  return (
    <div className="pareto-mesh-wrap">
      {mesh ? <div ref={host} className="pareto-mesh-canvas" /> : <span className="gen-note">{phrase("Rendering 3D preview…")}</span>}
    </div>
  );
}

/** Interactive SVG 2D Pareto Frontier scatter plot with click-to-select points. */
function ParetoScatterChart({
  points,
  pareto,
  baselineId,
  selectedId,
  axisX,
  axisY,
  onSelect,
}: {
  points: ParametricCandidate[];
  pareto: ParametricCandidate[];
  baselineId?: string;
  selectedId: string;
  axisX: AxisKey;
  axisY: AxisKey;
  onSelect: (id: string) => void;
}) {
  const val = (p: ParametricCandidate, k: AxisKey): number | null => {
    const v = p[k];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const valid = points.filter((p) => p.rebuild_ok && val(p, axisX) != null && val(p, axisY) != null);
  const W = 380;
  const H = 220;
  const pad = { l: 48, r: 16, t: 16, b: 34 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const xs = valid.map((p) => val(p, axisX)!);
  const ys = valid.map((p) => val(p, axisY)!);
  const xMin = xs.length ? Math.min(...xs) : 0;
  const xMax = xs.length ? Math.max(...xs) : 1;
  const yMin = ys.length ? Math.min(...ys) : 0;
  const yMax = ys.length ? Math.max(...ys) : 1;
  const xSpan = Math.max(1e-6, xMax - xMin);
  const ySpan = Math.max(1e-6, yMax - yMin);
  const sx = (x: number) => pad.l + ((x - xMin) / xSpan) * plotW;
  const sy = (y: number) => pad.t + plotH - ((y - yMin) / ySpan) * plotH;

  const front = pareto
    .filter((p) => p.rebuild_ok && val(p, axisX) != null && val(p, axisY) != null)
    .sort((a, b) => val(a, axisX)! - val(b, axisX)!);
  const frontPath = front.map((p, i) => `${i === 0 ? "M" : "L"}${sx(val(p, axisX)!).toFixed(1)},${sy(val(p, axisY)!).toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="pareto-svg" role="img" aria-label={`Pareto plot: ${AXIS_META[axisX].label} versus ${AXIS_META[axisY].label}`}>
      {/* Grid */}
      {[0, 0.5, 1].map((t) => {
        const y = pad.t + plotH * (1 - t);
        const x = pad.l + plotW * t;
        const yv = yMin + t * ySpan;
        const xv = xMin + t * xSpan;
        return (
          <g key={t}>
            <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} className="pareto-grid" />
            <text x={pad.l - 6} y={y + 3} textAnchor="end" className="pareto-tick">
              {axisY === "max_deflection_mm" ? yv.toFixed(2) : yv.toFixed(1)}
            </text>
            <text x={x} y={H - 16} textAnchor="middle" className="pareto-tick">
              {axisX === "max_deflection_mm" ? xv.toFixed(2) : xv.toFixed(1)}
            </text>
          </g>
        );
      })}
      <text x={pad.l + plotW / 2} y={H - 3} textAnchor="middle" className="pareto-axis-label">
        {AXIS_META[axisX].label}
      </text>
      <text x={12} y={pad.t + plotH / 2} textAnchor="middle" transform={`rotate(-90 12 ${pad.t + plotH / 2})`} className="pareto-axis-label">
        {AXIS_META[axisY].label}
      </text>

      {/* Pareto frontier polyline */}
      {front.length >= 2 && <path d={frontPath} className="pareto-curve" fill="none" />}

      {/* Explored points */}
      {valid.map((p) => {
        const cx = sx(val(p, axisX)!);
        const cy = sy(val(p, axisY)!);
        const isBase = p.id === baselineId;
        const isSel = p.id === selectedId;
        const cls = p.pareto ? "pareto-dot is-front" : p.feasible ? "pareto-dot is-feas" : "pareto-dot is-infeas";
        return (
          <g key={p.id} className="pareto-pt" onClick={() => onSelect(p.id)} style={{ cursor: "pointer" }}>
            <title>
              {`${p.id}${p.badges.length ? ` (${p.badges.join(", ")})` : ""}: ${fmt(p.mass_g)} g, $${fmt(p.unit_cost_usd, 2)}${p.safety_factor != null ? `, SF ${fmt(p.safety_factor, 2)}` : ""}`}
            </title>
            {isBase ? (
              <polygon points={`${cx},${cy - 6} ${cx + 6},${cy} ${cx},${cy + 6} ${cx - 6},${cy}`} className={`pareto-base ${isSel ? "is-sel" : ""}`} />
            ) : (
              <circle cx={cx} cy={cy} r={isSel ? 7 : p.pareto ? 5 : 3.5} className={`${cls} ${isSel ? "is-sel" : ""}`} />
            )}
          </g>
        );
      })}
    </svg>
  );
}
