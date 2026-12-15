/**
 * The OpenSCAD tab's Customizer and console (owner S5). The Customizer is
 * built from the kit's controls: labels in sentence case from the variable
 * names, the comment before each variable as its description, and a context
 * menu per parameter (UX-B), and Apply to code writes the changed values into
 * the source (D-24). The console is a drawer under the view that opens by
 * itself when a build fails; it filters, clears, resizes, and an error line
 * jumps to the code.
 */
import { phrase } from "../i18n";
import { ChevronDown, ChevronUp, CircleAlert, Eraser, FileCheck2, List, MessageSquareText, RotateCcw, Search, TriangleAlert } from "lucide-react";
import { useId, useMemo, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { CustomizerParam } from "@graphicad/geometry";
import { offWhen } from "../tabs/offWhen";
import { countKinds, filterConsole, type ConsoleFilter, type ConsoleLine } from "../tabs/scad/consoleLines";
import { Button, Checkbox, IconButton, Input, NumberInput, plural, Segmented, Select, Slider, Tooltip, type IconComponent } from "../ui";

/** "corner_radius" → "Corner radius": a variable name as a label (sentence case). */
export function paramLabel(name: string): string {
  const words = name.replace(/^\$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

// ---------------------------------------------------------------- customizer

export function CustomizerPanel(props: {
  params: CustomizerParam[];
  values: Record<string, unknown>;
  onChange: (name: string, value: unknown) => void;
  onReset: () => void;
  /** Writes the changed values into the code (D-24); null hides the button. */
  onApply?: () => void;
  /** Why the values cannot be written into the code now, if they cannot. */
  applyReason?: string | null;
  /** Opens a parameter's context menu (UX-B) at a point of the screen. */
  onParamMenu?: (p: CustomizerParam, at: { x: number; y: number }) => void;
  readOnly?: boolean;
}) {
  const groups = useMemo(() => {
    const m = new Map<string, CustomizerParam[]>();
    for (const p of props.params) m.set(p.group, [...(m.get(p.group) ?? []), p]);
    return [...m.entries()];
  }, [props.params]);
  if (!props.params.length)
    return (
      <p className="dt-scad-note">
        {phrase("Annotate top-level variables to get controls here, for example")} <code>width = 20; // [10:1:50]</code>
      </p>
    );
  const changed = Object.keys(props.values).length;
  return (
    <div className="customizer dt-customizer">
      <div className="dt-customizer-head">
        <span className="dt-customizer-summary">{changed ? `${plural(changed, "value", "values")} changed` : "Default values"}</span>
        <div className="dt-customizer-actions">
          {props.onApply && (
            <Button size="sm" variant={changed ? "primary" : "secondary"} icon={FileCheck2} onClick={props.onApply}
              {...offWhen(props.applyReason ?? (changed ? null : "Change a value first: the code already holds these"))}>
              {phrase("Apply to code")}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={props.onReset} {...offWhen(changed ? null : "Every value is at its default")}>
            {phrase("Reset to defaults")}
          </Button>
        </div>
      </div>
      {groups.map(([group, ps]) => (
        <section key={group} className="param-group dt-param-group" aria-label={group}>
          <h3>{group}</h3>
          {ps.map((p) => (
            <ParamControl key={p.name} p={p} value={props.values[p.name] ?? p.default} changed={p.name in props.values} readOnly={props.readOnly}
              onChange={(v) => props.onChange(p.name, v)} onMenu={props.onParamMenu ? (at) => props.onParamMenu!(p, at) : undefined} />
          ))}
        </section>
      ))}
    </div>
  );
}

function ParamControl({ p, value, changed, readOnly, onChange, onMenu }: {
  p: CustomizerParam; value: unknown; changed: boolean; readOnly?: boolean; onChange: (v: unknown) => void; onMenu?: (at: { x: number; y: number }) => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = `p-${p.name.replace(/[^a-zA-Z0-9_-]/g, "")}-${uid}`;
  const labelId = `${id}-label`;
  const descId = p.description ? `${id}-desc` : undefined;
  const label = paramLabel(p.name);
  const menu = onMenu
    ? {
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault();
          onMenu({ x: e.clientX, y: e.clientY });
        },
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const r = (e.target as HTMLElement).getBoundingClientRect();
            onMenu({ x: Math.round(r.left + 12), y: Math.round(r.bottom) });
          }
        },
      }
    : {};
  const changedMark = changed ? <span className="dt-param-changed">{phrase("Changed")}</span> : null;
  const wrap = (control: ReactNode, inline = false) => (
    <div className={`param dt-param${inline ? " dt-param--inline" : ""}${changed ? " is-changed" : ""}`} data-param={p.name} {...menu}>
      {!inline && (
        <div className="dt-param-head">
          <label className="param-label" id={labelId} htmlFor={id}>{label}</label>
          {changedMark}
        </div>
      )}
      {!inline && p.description && <p className="dt-param-desc" id={descId}>{p.description}</p>}
      {control}
    </div>
  );
  const num = (v: number | null, f: (n: number) => void) => {
    if (v != null && Number.isFinite(v)) f(v);
  };
  switch (p.widget) {
    case "slider":
      return wrap(
        <div className="param-slider dt-param-slider">
          <Slider aria-labelledby={labelId} aria-describedby={descId} min={p.min} max={p.max} step={p.step} value={Number(value)} disabled={readOnly} onValueChange={(v) => onChange(v)} />
          <NumberInput id={id} size={28} inputClassName="num" className="dt-param-num" aria-describedby={descId} min={p.min} max={p.max} step={p.step} value={Number(value)} disabled={readOnly}
            onChange={(_t, v) => num(v, onChange)} />
        </div>,
      );
    case "number":
      return wrap(
        <NumberInput id={id} size={28} inputClassName="num wide" aria-describedby={descId} step={p.step ?? 1} min={p.min ?? undefined} max={p.max ?? undefined} value={Number(value)} disabled={readOnly}
          onChange={(_t, v) => num(v, onChange)} />,
      );
    case "checkbox":
      return wrap(
        <Checkbox id={id} checked={Boolean(value)} onCheckedChange={(v) => onChange(v)} label={<>{label}{changedMark}</>} description={p.description || undefined} disabled={readOnly} />,
        true,
      );
    case "dropdown":
      return wrap(
        <Select id={id} size={28} aria-labelledby={labelId} aria-describedby={descId} value={String(value)} disabled={readOnly}
          options={p.options.map((o) => ({ value: String(o.value), label: o.label }))}
          onValueChange={(s) => {
            const opt = p.options.find((o) => String(o.value) === s);
            onChange(opt ? opt.value : s);
          }} />,
      );
    case "text":
      return wrap(<Input id={id} size={28} aria-describedby={descId} maxLength={p.max_length ?? undefined} value={String(value)} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />);
    case "vector": {
      const arr = Array.isArray(value) ? (value as number[]) : [];
      const axes = arr.length <= 4 ? ["X", "Y", "Z", "W"] : arr.map((_, k) => String(k + 1));
      return wrap(
        <div className="vec dt-param-vec" role="group" aria-labelledby={labelId}>
          {arr.map((x, k) => (
            <NumberInput key={k} id={k === 0 ? id : undefined} size={28} inputClassName="num" aria-label={`${label} ${axes[k]}`} step={p.step ?? 1} value={x} disabled={readOnly}
              onChange={(_t, v) => num(v, (n) => onChange(arr.map((y, j) => (j === k ? n : y))))} />
          ))}
        </div>,
      );
    }
  }
}

// ---------------------------------------------------------------- console

export interface ConsoleDiagnostic {
  severity: string;
  message: string;
  line: number;
  col: number;
}

/** "interpret 13 ms · geometry 48 ms" */
export const timingText = (t: { interpret: number; geometry: number }) => `interpret ${t.interpret.toFixed(0)} ms · geometry ${t.geometry.toFixed(0)} ms`;

const KIND_ICON = { error: CircleAlert, warning: TriangleAlert, echo: MessageSquareText } as const;
const FILTERS: { value: ConsoleFilter; label: string; icon: IconComponent }[] = [
  { value: "all", label: "All", icon: List },
  { value: "error", label: "Errors", icon: CircleAlert },
  { value: "warning", label: "Warnings", icon: TriangleAlert },
  { value: "echo", label: "Echo", icon: MessageSquareText },
];

/**
 * The console drawer under the model (DT-13): its head always shows the
 * build's state; open, it can be resized from its top edge, filtered by kind
 * and by text, and cleared. Lines that name a line of code jump to it.
 */
export function ConsolePanel(props: {
  lines: ConsoleLine[];
  timings: { interpret: number; geometry: number } | null;
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  /** Hides the messages of this build until the next one. */
  onClear?: () => void;
  /** This build's messages were cleared. */
  cleared?: boolean;
  /** Shows a line of the code. */
  onJump?: (line: number) => void;
  /** Opens a line's menu (UX-B), or the console's own when `line` is null. */
  onLineMenu?: (line: ConsoleLine | null, at: { x: number; y: number }) => void;
  filter: ConsoleFilter;
  onFilter: (f: ConsoleFilter) => void;
  query: string;
  onQuery: (q: string) => void;
  /** The open drawer's height in px, and its splitter. */
  height: number;
  resize?: ReactNode;
}) {
  const counts = countKinds(props.lines);
  const shown = filterConsole(props.lines, props.filter, props.query);
  const bodyId = useId();
  const menuAt = (e: MouseEvent, line: ConsoleLine | null) => {
    if (!props.onLineMenu) return;
    e.preventDefault();
    e.stopPropagation();
    props.onLineMenu(line, { x: e.clientX, y: e.clientY });
  };
  const menuKey = (e: KeyboardEvent<HTMLElement>, line: ConsoleLine | null) => {
    if (!props.onLineMenu || !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    props.onLineMenu(line, { x: Math.round(r.left + 12), y: Math.round(Math.min(r.bottom, r.top + 28)) });
  };
  const filtered = props.filter !== "all" || props.query.trim() !== "";
  return (
    <section className={`console dt-console${props.open ? " is-open" : ""}`} aria-label={phrase("Console")} style={props.open ? { height: props.height } : undefined}>
      {props.open && props.resize}
      <header className="console-head" onContextMenu={(e) => menuAt(e, null)}>
        <IconButton size={24} icon={props.open ? ChevronDown : ChevronUp} label={props.open ? "Hide console" : "Show console"} aria-expanded={props.open} aria-controls={bodyId} onClick={props.onToggle} />
        <strong className="dt-console-state">{phrase("Console")}</strong>
        {counts.error > 0 && <span className="dt-console-errors"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{plural(counts.error, "error", "errors")}</span>}
        {counts.warning > 0 && <span className="warn-count"><TriangleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{plural(counts.warning, "warning", "warnings")}</span>}
        {!counts.error && !counts.warning && <span className="dt-console-count">{props.busy ? "Rebuilding…" : counts.all ? plural(counts.all, "message", "messages") : "No messages"}</span>}
        {props.timings && (
          <Tooltip content={timingText(props.timings)}>
            <span className="push-right dt-console-timings ui-truncate" tabIndex={0}>{timingText(props.timings)}</span>
          </Tooltip>
        )}
        {props.onClear && (
          <IconButton size={24} icon={Eraser} label="Clear the console" className={props.timings ? undefined : "push-right"} onClick={props.onClear}
            {...offWhen(counts.all ? null : "The console is empty")} />
        )}
      </header>
      {props.open && (
        <div className="dt-console-filter">
          <Segmented size={24} aria-label={phrase("Show messages")} value={props.filter} onValueChange={(v) => props.onFilter(v as ConsoleFilter)}
            options={FILTERS.map((f) => ({ value: f.value, icon: f.icon, label: `${f.label} ${counts[f.value]}` }))} />
          <Input size={24} type="search" className="dt-console-query" aria-label={phrase("Filter messages")} placeholder={phrase("Filter")} value={props.query}
            prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
            onChange={(e) => props.onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && props.query) {
                e.stopPropagation();
                props.onQuery("");
              }
            }} />
        </div>
      )}
      {props.open && (
        <div className="console-body mono" id={bodyId} role="log" aria-label={phrase("Console messages")} tabIndex={0}
          onContextMenu={(e) => menuAt(e, null)} onKeyDown={(e) => e.target === e.currentTarget && menuKey(e, null)}>
          {shown.map((l, i) => {
            const Glyph = KIND_ICON[l.kind];
            const label = l.kind === "error" ? "ERROR" : l.kind === "warning" ? "WARNING" : "ECHO";
            const content = (
              <>
                <Glyph size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
                <span>{label}: {l.text}{l.line ? <span className="muted"> (line {l.line})</span> : null}</span>
              </>
            );
            return l.line ? (
              <button key={i} type="button" className={`line dt-console-line ${l.kind}`} onClick={() => props.onJump?.(l.line!)}
                aria-label={`${label}: ${l.text}. Show line ${l.line} in the code`}
                onContextMenu={(e) => menuAt(e, l)} onKeyDown={(e) => menuKey(e, l)}>
                {content}
              </button>
            ) : (
              <div key={i} className={`line dt-console-line ${l.kind}`} onContextMenu={(e) => menuAt(e, l)}>{content}</div>
            );
          })}
          {!shown.length && (
            <p className="dt-scad-note">
              {filtered && counts.all ? "No messages match the filter." : props.cleared ? "Cleared. The next build's messages show here." : "No messages from this build."}
              {filtered && counts.all ? <> <Button size="sm" variant="ghost" onClick={() => { props.onFilter("all"); props.onQuery(""); }}>{phrase("Show all messages")}</Button></> : null}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
