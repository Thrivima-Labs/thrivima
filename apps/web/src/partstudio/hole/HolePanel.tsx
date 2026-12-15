/**
 * R8-A: the Hole wizard's own parts of the feature dialog, loaded lazily with
 * the standards tables (gc-core in the drawing WASM, hole/standards.ts).
 * Modelled on SolidWorks' Hole Wizard (standard → size from the tables → the
 * fastener sizes the head; a live callout) and Fusion 360's Hole (separate
 * drill and thread depths, class from the tables). The catalogue's generic
 * fields stay; these replace Size and Thread class with pickers fed by the
 * tables, add the callout preview, and put gc-core's messages on the field
 * they belong to. Nothing here is a table or a default of its own.
 *
 * The cosmetic Thread dialog's Designation gets the same treatment: the
 * parsed thread under the field, or the nearest sizes when it is not one.
 */
import { phrase } from "../../i18n";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo } from "react";
import type { ParamValue } from "../../doc/types";
import { Field, Input, Select, Spinner } from "../../ui";
import type { FeatureDef } from "../catalog";
import { VIEW_ONLY } from "../disabled";
import { holeQuery, rawParam } from "./request";
import { useStandards, type StandardsKernel } from "./standards";
import "./hole.css";

export interface HoleIssue {
  field: string;
  message: string;
}

export interface HoleWizardProps {
  part: "size" | "class" | "designation" | "preview";
  def: FeatureDef;
  params: Record<string, ParamValue>;
  variables: Record<string, string>;
  readOnly: boolean;
  /** The resolver's complaint, shown on its field (preview reports it; the size and class fields show it). */
  issue?: HoleIssue | null;
  /** Keys of the fields the dialog shows now: a complaint about a hidden one is spelled out in the preview. */
  visible?: readonly string[];
  onIssue?: (issue: HoleIssue | null) => void;
  onChange: (key: string, value: ParamValue) => void;
}

interface Resolved {
  ok: boolean;
  error?: string;
  field?: string;
  drill?: number;
  drill_source?: string;
  lines?: string[];
  warnings?: string[];
  fastener?: string | null;
  thread_class?: string;
  thread?: { designation: string; family: string; internal_class: string };
}

interface ThreadRow {
  designation: string;
  family: string;
  series: string;
  major: number;
  pitch: number;
  tpi?: number;
  tap_drill: number;
  tap_drill_label: string;
  internal_class: string;
  external_class: string;
  standard: string;
  clearance?: [number, number, number];
  classes: { internal: string[]; external: string[] };
}

const text = (v: ParamValue | undefined) => (v && (v.t === "text" || v.t === "choice" || v.t === "expr") ? v.v : "");
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

function useResolved(k: StandardsKernel | null, def: FeatureDef, params: Record<string, ParamValue>, variables: Record<string, string>): Resolved | null {
  const q = holeQuery(def, params, variables);
  const key = JSON.stringify(q);
  return useMemo(() => {
    if (!k) return null;
    try {
      return k.resolveHole(q.request, q.depth, q.through) as unknown as Resolved;
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), field: "" };
    }
    // `key` stands for the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k, key]);
}

function lookup(k: StandardsKernel | null, designation: string, standard: string): { row?: ThreadRow; external?: string; error?: string } | null {
  if (!k || !designation.trim()) return null;
  try {
    const r = k.lookupThread(designation, standard) as { ok: boolean; thread?: ThreadRow; callout_external?: string; error?: string };
    return r.ok ? { row: r.thread, external: r.callout_external } : { error: r.error };
  } catch {
    return null;
  }
}

function describeRow(r: ThreadRow, type = "tapped"): string {
  if (type === "clearance" && r.clearance) return `${r.designation} · clearance ⌀${r.clearance.map(fmt).join(" / ⌀")} mm (close / normal / loose)`;
  const pitch = r.tpi ? `${fmt(r.tpi)} TPI` : `pitch ${fmt(r.pitch)} mm`;
  const tap = r.tap_drill_label === fmt(r.tap_drill) ? `⌀${fmt(r.tap_drill)}` : `${r.tap_drill_label} (⌀${fmt(r.tap_drill)})`;
  return `${r.designation} · ⌀${fmt(r.major)} mm, ${pitch} · tap drill ${tap} · ${r.standard}`;
}

// The callout symbols as drawn on drawings (gc-drawing font.rs), since UI fonts rarely have ⌴ ⌵ ↧.
// The character stays in the text for copying, finding and screen readers.
const SYMBOLS: Record<string, { name: string; path: string; fill?: string }> = {
  "⌴": { name: "counterbore", path: "M0.1 0.25V0.9H0.8V0.25" },
  "⌵": { name: "countersink", path: "M0.1 0.25L0.45 1L0.8 0.25" },
  "↧": { name: "depth", path: "M0.15 0.25H0.65M0.4 0.25V0.85", fill: "M0.4 1L0.28 0.75H0.52Z" },
};

function CalloutText({ text: t }: { text: string }) {
  const parts = t.split(/([⌴⌵↧])/u);
  return (
    <>
      {parts.map((part, i) => {
        const sym = SYMBOLS[part];
        if (!sym) return part;
        return (
          <span key={i} className="hole-sym" title={sym.name}>
            <svg viewBox="0 0 0.9 1" aria-hidden="true" focusable="false">
              <path d={sym.path} />
              {sym.fill && <path d={sym.fill} className="is-fill" />}
            </svg>
            <span className="ui-sr-only">{part}</span>
          </span>
        );
      })}
    </>
  );
}

export default function HoleWizardPart(p: HoleWizardProps) {
  const k = useStandards();
  if (p.part === "designation") return <DesignationField {...p} k={k} />;
  if (p.part === "size") return <SizeField {...p} k={k} />;
  if (p.part === "class") return <ClassField {...p} k={k} />;
  return <Preview {...p} k={k} />;
}

type WithKernel = HoleWizardProps & { k: StandardsKernel | null };

function SizeField({ k, def, params, readOnly, issue, onChange }: WithKernel) {
  const listId = useId();
  const standard = text(rawParam(def, params, "standard")) || "iso";
  const type = text(rawParam(def, params, "type")) || "clearance";
  const size = text(rawParam(def, params, "size"));
  const sizes = useMemo(() => {
    if (!k) return [] as string[];
    const cat = k.catalog() as { standards: { id: string; sizes: string[] }[] };
    const all = cat.standards.find((s) => s.id === standard)?.sizes ?? [];
    // Tapered tapped holes take the taper sizes; the others the parallel ones.
    if (standard === "bsp") return all.filter((s) => (type === "tapered_tapped" ? s.startsWith("Rc") : !s.startsWith("Rc")));
    if (standard === "npt") return all.filter((s) => s.endsWith(" NPT") || s.endsWith(" NPTF"));
    return all;
  }, [k, standard, type]);
  const parsed = lookup(k, size, standard);
  const error = issue?.field === "size" ? issue.message : undefined;
  const hint = !k ? "Loading the standards tables…" : parsed?.row ? describeRow(parsed.row, type) : `${sizes.length} sizes in this standard; type or pick one`;
  return (
    <div data-param="size">
      <Field label="Size" htmlFor="fp-size" error={error} hint={error ? undefined : hint}>
        <Input
          id="fp-size"
          value={size}
          list={listId}
          autoComplete="off"
          spellCheck={false}
          disabled={readOnly}
          title={readOnly ? VIEW_ONLY : undefined}
          onChange={(e) => onChange("size", { t: "text", v: e.target.value })}
        />
      </Field>
      <datalist id={listId}>
        {sizes.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}

function ClassField({ k, def, params, readOnly, issue, onChange }: WithKernel) {
  const standard = text(rawParam(def, params, "standard")) || "iso";
  const size = text(rawParam(def, params, "size"));
  const stored = text(rawParam(def, params, "thread_class")).trim();
  const parsed = lookup(k, size, standard);
  const row = parsed?.row;
  const internal = row?.classes.internal ?? [];
  const value = !stored || stored === "auto" || (stored === "6H" && standard !== "iso") ? "auto" : stored;
  const options = [
    { value: "auto", label: row ? (row.internal_class ? `Auto (${row.internal_class})` : "Auto (none)") : "Auto" },
    ...internal.map((c) => ({ value: c, label: c })),
    ...(value !== "auto" && !internal.includes(value) ? [{ value, label: value }] : []),
  ];
  const noClasses = !!row && internal.length === 0;
  const reason = readOnly ? VIEW_ONLY : !k ? "Loading the standards tables…" : noClasses ? `${row.designation} has no tolerance class to choose (${row.standard})` : !row ? "Choose a size first" : null;
  const error = issue?.field === "thread_class" ? issue.message : undefined;
  const hint = reason ?? (row?.family === "iso_metric" ? "ISO 965-1 internal class: grade 4–8, position G or H" : row?.family === "unified" ? "ASME B1.1: 1B loose, 2B standard, 3B close" : undefined);
  return (
    <div data-param="thread_class">
      <Field label="Thread class" htmlFor="fp-thread_class" error={error} hint={error ? undefined : hint}>
        <Select
          id="fp-thread_class"
          value={value}
          options={options}
          disabled={readOnly || !k || noClasses}
          invalid={!!error}
          onValueChange={(v) => onChange("thread_class", { t: "text", v })}
        />
      </Field>
    </div>
  );
}

function Preview({ k, def, params, variables, visible, onIssue }: WithKernel) {
  const r = useResolved(k, def, params, variables);
  const issue: HoleIssue | null = r && !r.ok ? { field: r.field ?? "", message: r.error ?? "This hole cannot be made" } : null;
  const issueKey = issue ? `${issue.field}\u0000${issue.message}` : "";
  useEffect(() => {
    onIssue?.(issue);
    // The key stands for the issue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueKey]);
  useEffect(() => () => onIssue?.(null), [onIssue]);
  const end = text(rawParam(def, params, "end"));
  const label = (key: string) => def.params.find((s) => s.key === key)?.label ?? key;
  return (
    <section className="hole-preview" aria-label={phrase("Hole callout")}>
      <h3 className="hole-preview-title ui-caption">{phrase("Callout")}</h3>
      <div className="hole-preview-body" role="status" aria-live="polite">
        {!k ? (
          <p className="hole-preview-line is-quiet">
            <Spinner size={12} label="Loading the standards tables" /> {phrase("Loading the standards tables…")}
          </p>
        ) : r?.ok ? (
          <>
            <ul className="hole-callout" data-testid="hole-callout">
              {(r.lines ?? []).map((l, i) => (
                <li key={i}>
                  <CalloutText text={l} />
                </li>
              ))}
            </ul>
            {rawParam(def, params, "series")?.v === true && (
              <p className="hole-preview-line is-quiet">
                <Info size={14} aria-hidden="true" />
                <span>{phrase("Hole series: the head and a clearance hole in the first part, clearance in the middle ones, this in the last.")}</span>
              </p>
            )}
            <p className="hole-preview-line is-quiet" data-testid="hole-drill">
              {`Drill ⌀${fmt(r.drill ?? 0)} mm · ${r.drill_source ?? ""}`}
              {end === "up_to_face" ? " · depth from the face picked, on rebuild" : ""}
            </p>
            {(r.warnings ?? []).map((w) => (
              <p key={w} className="hole-preview-line is-warning">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>{w}</span>
              </p>
            ))}
          </>
        ) : issue ? (
          <p className="hole-preview-line is-error" data-testid="hole-error">
            <CircleAlert size={14} aria-hidden="true" />
            <span>{visible?.includes(issue.field) ? `${label(issue.field)}: see the message on the field.` : `${issue.field ? `${label(issue.field)}: ` : ""}${issue.message}`}</span>
          </p>
        ) : (
          <p className="hole-preview-line is-quiet">
            <Info size={14} aria-hidden="true" /> {phrase("Choose a size")}
          </p>
        )}
      </div>
    </section>
  );
}

function DesignationField({ k, def, params, readOnly, onChange }: WithKernel) {
  const value = text(rawParam(def, params, "designation"));
  const parsed = lookup(k, value, "");
  const error = parsed?.error;
  // As written on a shaft (the class and hand it carries); a hole prints its internal class.
  const hint = !k ? "Loading the standards tables…" : parsed?.row ? describeRow({ ...parsed.row, designation: parsed.external ?? parsed.row.designation }) : "M6x1, 1/4-20 UNC, G1/4, 1/8-27 NPT";
  return (
    <div data-param="designation">
      <Field label="Designation" htmlFor="fp-designation" error={error} hint={error ? undefined : hint}>
        <Input
          id="fp-designation"
          value={value}
          autoComplete="off"
          spellCheck={false}
          disabled={readOnly}
          title={readOnly ? VIEW_ONLY : undefined}
          onChange={(e) => onChange("designation", { t: "text", v: e.target.value })}
        />
      </Field>
    </div>
  );
}
