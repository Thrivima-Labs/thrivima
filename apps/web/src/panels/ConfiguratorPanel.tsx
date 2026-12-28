/**
 * Parametric Configurator Panel — lets users browse built-in and document-saved
 * parametric generators (Gridfinity bins/baseplates, electronics enclosures,
 * cabinets, structural steel plates), adjust parameters with live sliders and
 * inputs, inspect icLogic design-rule warnings & generated feature steps, and
 * click "Generate in Component" to execute the parametric plan.
 */
import type { Document } from "@graphicad/ai-core";
import {
  buildConfiguratorPlan,
  getConfigurator,
  listConfigurators,
  type ConfiguratorParam,
  type ConfiguratorPlan,
  type ConfiguratorSpec,
  type ConfiguratorValues,
} from "@graphicad/ai-core/src/configurator";
import { Boxes, ChevronDown, ChevronRight, Play, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { offWhen } from "../tabs/offWhen";
import { Badge, Button, Checkbox, Input, NumberInput, Select, Slider } from "../ui";

export interface ConfiguratorPanelProps {
  /** Optional document to also expose custom configurators saved in collections["configurators"]. */
  doc?: Document | null;
  /** Initial configurator ID to select (defaults to "gridfinity_bin"). */
  initialConfiguratorId?: string;
  /** Disable execution when the document is read-only. */
  readOnly?: boolean;
  /** Optional explanation shown in tooltip when read-only. */
  readOnlyReason?: string | null;
  /** External loading state while the plan is executing. */
  busy?: boolean;
  /** Invoked when the user clicks "Generate in Component". */
  onExecute: (plan: ConfiguratorPlan, values: ConfiguratorValues) => void | Promise<void>;
  /** Optional CSS class for embedding in sidebars or floating panels. */
  className?: string;
}

function defaultsOf(spec: ConfiguratorSpec): ConfiguratorValues {
  const out: ConfiguratorValues = {};
  for (const p of spec.params) out[p.name] = p.default;
  return out;
}

const styles: Record<string, CSSProperties> = {
  root: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    padding: 12,
    background: "var(--bg-panel)",
    color: "var(--text)",
    fontSize: 12,
    height: "100%",
    overflowY: "auto",
    boxSizing: "border-box",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBottom: 8,
    borderBottom: "1px solid var(--border-subtle)",
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontWeight: 600,
    fontSize: 13,
  },
  categoryRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 4,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: 10,
    borderRadius: 6,
    background: "var(--bg-raised)",
    border: "1px solid var(--border-subtle)",
  },
  desc: {
    margin: 0,
    color: "var(--text-secondary)",
    lineHeight: 1.45,
  },
  group: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    paddingTop: 6,
    borderTop: "1px solid var(--border-subtle)",
  },
  groupTitle: {
    margin: 0,
    fontSize: 11,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: "var(--text-tertiary)",
  },
  paramRow: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  paramHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  paramLabel: {
    fontWeight: 500,
    color: "var(--text)",
  },
  paramUnit: {
    fontSize: 11,
    color: "var(--text-tertiary)",
  },
  paramDesc: {
    margin: 0,
    fontSize: 11,
    color: "var(--text-tertiary)",
  },
  sliderRow: {
    display: "grid",
    gridTemplateColumns: "1fr 84px",
    alignItems: "center",
    gap: 8,
  },
  warningBox: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: 8,
    borderRadius: 6,
    background: "var(--warning-soft)",
    border: "1px solid var(--warning)",
    color: "var(--text)",
  },
  errorBox: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: 8,
    borderRadius: 6,
    background: "var(--danger-soft)",
    border: "1px solid var(--danger)",
    color: "var(--text)",
  },
  warnItem: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    fontSize: 11,
    lineHeight: 1.4,
  },
  stepsToggle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    background: "transparent",
    border: "none",
    padding: 0,
    color: "var(--text)",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
  stepList: {
    margin: 0,
    paddingLeft: 18,
    display: "flex",
    flexDirection: "column",
    gap: 4,
    color: "var(--text-secondary)",
    fontSize: 11,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 8,
    borderTop: "1px solid var(--border-subtle)",
    marginTop: "auto",
  },
};

export function ConfiguratorPanel({
  doc,
  initialConfiguratorId = "gridfinity_bin",
  readOnly = false,
  readOnlyReason,
  busy = false,
  onExecute,
  className,
}: ConfiguratorPanelProps) {
  const summaries = useMemo(() => listConfigurators({ doc }), [doc]);
  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const s of summaries) set.add(s.category);
    return ["all", ...Array.from(set)];
  }, [summaries]);

  const [category, setCategory] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<string>(() =>
    summaries.some((s) => s.id === initialConfiguratorId)
      ? initialConfiguratorId
      : (summaries[0]?.id ?? "gridfinity_bin"),
  );
  const [valuesById, setValuesById] = useState<Record<string, ConfiguratorValues>>({});
  const [showSteps, setShowSteps] = useState<boolean>(false);
  const [running, setRunning] = useState<boolean>(false);

  const visibleSummaries = useMemo(
    () => (category === "all" ? summaries : summaries.filter((s) => s.category === category)),
    [summaries, category],
  );

  useEffect(() => {
    if (visibleSummaries.length > 0 && !visibleSummaries.some((s) => s.id === selectedId)) {
      setSelectedId(visibleSummaries[0].id);
    }
  }, [visibleSummaries, selectedId]);

  const spec = useMemo(() => getConfigurator(selectedId, doc) ?? getConfigurator(summaries[0]?.id ?? "", doc), [selectedId, doc, summaries]);

  const currentValues = useMemo<ConfiguratorValues>(() => {
    if (!spec) return {};
    return { ...defaultsOf(spec), ...(valuesById[spec.id] ?? {}) };
  }, [spec, valuesById]);

  const built = useMemo(() => {
    if (!spec) return null;
    return buildConfiguratorPlan(spec, currentValues);
  }, [spec, currentValues]);

  const groupedParams = useMemo(() => {
    if (!spec) return [] as [string, ConfiguratorParam[]][];
    const map = new Map<string, ConfiguratorParam[]>();
    for (const p of spec.params) {
      const g = p.group ?? "Parameters";
      map.set(g, [...(map.get(g) ?? []), p]);
    }
    return [...map.entries()];
  }, [spec]);

  const setParamValue = (name: string, next: number | boolean | string) => {
    if (!spec) return;
    setValuesById((prev) => ({
      ...prev,
      [spec.id]: {
        ...(prev[spec.id] ?? defaultsOf(spec)),
        [name]: next,
      },
    }));
  };

  const resetDefaults = () => {
    if (!spec) return;
    setValuesById((prev) => ({
      ...prev,
      [spec.id]: defaultsOf(spec),
    }));
  };

  const handleExecute = async () => {
    if (!built || !built.ok || running || busy) return;
    setRunning(true);
    try {
      await onExecute(built.plan, built.values);
    } finally {
      setRunning(false);
    }
  };

  const disabledReason = readOnly
    ? (readOnlyReason ?? "This document is read-only.")
    : !built || !built.ok
      ? "Fix parameter validation issues before generating."
      : busy || running
        ? "Generation is already running."
        : null;

  return (
    <div className={className} style={styles.root} data-panel="configurator">
      <div style={styles.header}>
        <div style={styles.titleRow}>
          <Boxes size={15} />
          <span>Parametric Configurator</span>
        </div>
        <Badge tone="neutral" size="sm">
          {summaries.length} generators
        </Badge>
      </div>

      <div style={styles.categoryRow} role="tablist" aria-label="Configurator categories">
        {categories.map((cat) => (
          <Button
            key={cat}
            size="sm"
            variant={category === cat ? "primary" : "ghost"}
            onClick={() => setCategory(cat)}
          >
            {cat === "all" ? "All" : cat.charAt(0).toUpperCase() + cat.slice(1)}
          </Button>
        ))}
      </div>

      <Select
        size={28}
        aria-label="Select parametric configurator"
        value={spec?.id ?? ""}
        options={visibleSummaries.map((s) => ({
          value: s.id,
          label: `${s.name} (${s.category})`,
        }))}
        onValueChange={(id) => setSelectedId(id)}
      />

      {spec && (
        <>
          <div style={styles.card}>
            <div style={styles.paramHead}>
              <strong style={{ fontSize: 13 }}>{spec.name}</strong>
              <div style={{ display: "flex", gap: 4 }}>
                <Badge tone="accent" size="sm">
                  {spec.category}
                </Badge>
                <Badge tone="neutral" variant="outline" size="sm">
                  v{spec.version}
                </Badge>
              </div>
            </div>
            <p style={styles.desc}>{spec.description}</p>
          </div>

          {groupedParams.map(([group, params]) => (
            <section key={group} style={styles.group} aria-label={group}>
              <h4 style={styles.groupTitle}>{group}</h4>
              {params.map((param) => (
                <ConfiguratorParamRow
                  key={param.name}
                  param={param}
                  value={currentValues[param.name] ?? param.default}
                  readOnly={readOnly}
                  onChange={(v) => setParamValue(param.name, v)}
                />
              ))}
            </section>
          ))}

          {built && !built.ok && (
            <div style={styles.errorBox} role="alert">
              {built.issues.map((issue) => (
                <div key={issue.param} style={styles.warnItem}>
                  <TriangleAlert size={13} style={{ flexShrink: 0, color: "var(--danger)" }} />
                  <span>
                    <strong>{issue.param}:</strong> {issue.message}
                  </span>
                </div>
              ))}
            </div>
          )}

          {built && built.ok && (
            <div style={styles.card}>
              <div style={styles.paramHead}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600 }}>
                  <Sparkles size={13} style={{ color: "var(--accent-text)" }} />
                  Plan Preview
                </span>
                <div style={{ display: "flex", gap: 4 }}>
                  <Badge tone="neutral" size="sm">
                    {Object.keys(built.plan.variables).length} vars
                  </Badge>
                  <Badge tone="neutral" size="sm">
                    {built.plan.steps.length} steps
                  </Badge>
                </div>
              </div>
              <p style={styles.desc}>{built.plan.summary}</p>

              {built.plan.warnings.length > 0 && (
                <div style={styles.warningBox} role="status">
                  {built.plan.warnings.map((w, idx) => (
                    <div key={idx} style={styles.warnItem}>
                      <TriangleAlert size={13} style={{ flexShrink: 0, color: "var(--warning)" }} />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                style={styles.stepsToggle}
                onClick={() => setShowSteps((s) => !s)}
                aria-expanded={showSteps}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {showSteps ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  Generated feature steps
                </span>
                <span style={{ color: "var(--text-tertiary)", fontSize: 11 }}>
                  {showSteps ? "Hide" : "Show"}
                </span>
              </button>

              {showSteps && (
                <ol style={styles.stepList}>
                  {built.plan.steps.map((step, i) => (
                    <li key={`${step.tool}-${i}`}>
                      <code>{step.tool}</code>
                      {step.note ? ` — ${step.note}` : ""}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          <div style={styles.footer}>
            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={resetDefaults} {...offWhen(readOnly ? (readOnlyReason ?? "Read-only") : null)}>
              Reset
            </Button>
            <Button
              size="md"
              variant="primary"
              icon={Play}
              loading={running || busy}
              onClick={() => void handleExecute()}
              {...offWhen(disabledReason)}
            >
              Generate in Component
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function ConfiguratorParamRow({
  param,
  value,
  readOnly,
  onChange,
}: {
  param: ConfiguratorParam;
  value: number | boolean | string;
  readOnly: boolean;
  onChange: (value: number | boolean | string) => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const inputId = `cfg-${param.name}-${uid}`;
  const labelId = `${inputId}-label`;

  if (param.type === "boolean") {
    return (
      <div style={styles.paramRow} data-configurator-param={param.name}>
        <Checkbox
          id={inputId}
          checked={Boolean(value)}
          disabled={readOnly}
          label={param.label}
          description={param.description}
          onCheckedChange={(checked) => onChange(Boolean(checked))}
        />
      </div>
    );
  }

  return (
    <div style={styles.paramRow} data-configurator-param={param.name}>
      <div style={styles.paramHead}>
        <label id={labelId} htmlFor={inputId} style={styles.paramLabel}>
          {param.label}
        </label>
        {param.unit && <span style={styles.paramUnit}>{param.unit}</span>}
      </div>
      {param.description && <p style={styles.paramDesc}>{param.description}</p>}

      {(param.type === "number" || param.type === "integer") &&
        param.min !== undefined &&
        param.max !== undefined && (
          <div style={styles.sliderRow}>
            <Slider
              aria-labelledby={labelId}
              min={param.min}
              max={param.max}
              step={param.step ?? (param.type === "integer" ? 1 : 0.5)}
              value={Number(value)}
              disabled={readOnly}
              onValueChange={(v) => onChange(param.type === "integer" ? Math.round(v) : v)}
            />
            <NumberInput
              id={inputId}
              size={28}
              min={param.min}
              max={param.max}
              step={param.step ?? (param.type === "integer" ? 1 : 0.5)}
              value={Number(value)}
              disabled={readOnly}
              onChange={(_text, parsed) => {
                if (parsed !== null && Number.isFinite(parsed)) {
                  onChange(param.type === "integer" ? Math.round(parsed) : parsed);
                }
              }}
            />
          </div>
        )}

      {(param.type === "number" || param.type === "integer") &&
        (param.min === undefined || param.max === undefined) && (
          <NumberInput
            id={inputId}
            size={28}
            min={param.min}
            max={param.max}
            step={param.step ?? (param.type === "integer" ? 1 : 0.5)}
            value={Number(value)}
            disabled={readOnly}
            onChange={(_text, parsed) => {
              if (parsed !== null && Number.isFinite(parsed)) {
                onChange(param.type === "integer" ? Math.round(parsed) : parsed);
              }
            }}
          />
        )}

      {param.type === "enum" && (
        <Select
          id={inputId}
          size={28}
          aria-labelledby={labelId}
          value={String(value)}
          disabled={readOnly}
          options={(param.options ?? []).map((opt) =>
            typeof opt === "string" ? { value: opt, label: opt } : opt,
          )}
          onValueChange={(v) => onChange(v)}
        />
      )}

      {param.type === "string" && (
        <Input
          id={inputId}
          size={28}
          value={String(value)}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}
