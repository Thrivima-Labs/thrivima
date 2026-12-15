/**
 * Path drives in the Assembly tab's Mates list: each conveyor belt or chain is
 * a row that opens like a group onto its nodes, and the selected one gets a
 * panel with its numbers (length, whole links and slack, wrap per node, the
 * belt speed v = ω·r), its parameters, a belt-travel slider that turns the
 * driving joint (so the items on the belt move), and attach/detach.
 */
import { phrase } from "../../i18n";
import { ChevronRight, CircleAlert, Link2Off, Pause, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import type { PathDrive, PathDriveResult, Resolved } from "@graphicad/ai-core/src/pathDrive";
import { wrapDeg } from "@graphicad/ai-core/src/pathDrive";
import { Badge, Button, disabledOf, Field, IconButton, InlineEdit, NumberInput, Select, Slider, Toggle, Tooltip, plural } from "../../ui";
import { PathChain, PathConveyor } from "../icons";

const r1 = (v: number) => Math.round(v * 10) / 10;
const NODE_WORDS: Record<string, string> = { pulley: "Pulley", sprocket: "Sprocket", idler: "Idler", tensioner: "Tensioner", rail: "Rail" };

export function PathDriveRows({ drives, results, nameOf, selected, onSelect, onDelete, readOnly, open, onToggle }: {
  drives: readonly PathDrive[];
  results: readonly PathDriveResult[] | undefined;
  nameOf: (instance: string) => string;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onDelete: (d: PathDrive) => void;
  readOnly: boolean;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  if (!drives.length) return null;
  return (
    <ul className="list dt-list dt-path-list" aria-label={phrase("Path drives")}>
      {drives.map((d) => {
        const res = results?.find((r) => r.id === d.id);
        const Icon = d.kind === "chain" ? PathChain : PathConveyor;
        const isOpen = open.has(d.id);
        const bad = res && (res.status === "invalid" || res.status === "unsatisfied");
        const summary = res
          ? d.kind === "chain" ? `${res.links ?? "?"} links · ${r1(res.length)} mm` : `${r1(res.length)} mm ${d.closed ? "loop" : "run"}`
          : `${plural(d.nodes.length, "node", "nodes")}`;
        return (
          <li key={d.id} className={`dt-path${selected === d.id ? " is-selected" : ""}`} data-path-drive={d.id}>
            <div className={`list-row dt-row dt-group-row${selected === d.id ? " is-selected" : ""}`}>
              <IconButton size={24} icon={ChevronRight} className={`dt-path-twisty${isOpen ? " is-open" : ""}`} label={isOpen ? `Collapse ${d.name}` : `Expand ${d.name}`} pressed={isOpen} onClick={() => onToggle(d.id)} />
              <button type="button" className="dt-row-main dt-mate-row" aria-current={selected === d.id ? "true" : undefined} onClick={() => onSelect(selected === d.id ? null : d.id)}>
                <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                <span className="dt-mate-text">
                  <span className="ui-truncate dt-mate-name">{d.name}</span>
                  <span className="ui-truncate dt-mate-parts" title={bad ? res?.message : undefined}>{bad ? res?.message ?? "Cannot be made" : `${d.kind === "chain" ? "Chain" : "Conveyor belt"} · ${summary}`}</span>
                </span>
              </button>
              {(res?.warnings?.length ?? 0) > 0 && (
                <Tooltip content={res!.warnings!.join(" ")}>
                  <span className="dt-mate-state dt-mate-state--warn"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{phrase("Check")}</span>
                </Tooltip>
              )}
              {!readOnly && <IconButton className="dt-row-action" size={24} icon={Trash2} label={`Delete ${d.name}`} onClick={() => onDelete(d)} />}
            </div>
            {isOpen && (
              <ul className="dt-path-nodes" aria-label={`${d.name} nodes`}>
                {d.nodes.map((n, i) => (
                  <li key={n.id} className="dt-path-node" data-path-node={n.id}>
                    <span className="ui-truncate">{n.instance ? nameOf(n.instance) : `Rail ${i + 1}`}</span>
                    <span className="dt-path-node-kind">{NODE_WORDS[n.kind] ?? n.kind}{n.teeth ? ` ${n.teeth}T` : ""}{d.tensioner === n.id ? " · takes up slack" : ""}</span>
                  </li>
                ))}
                {d.attached.map((a) => (
                  <li key={a.instance} className="dt-path-node is-item" data-path-item={a.instance}>
                    <span className="ui-truncate">{nameOf(a.instance)}</span>
                    <span className="dt-path-node-kind">{phrase("Rides on it")}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface PathDrivePanelProps {
  drive: PathDrive;
  result: PathDriveResult | undefined;
  resolved: Resolved | null;
  nameOf: (instance: string) => string;
  readOnly: boolean;
  /** Selected instances that are not nodes: what Attach would attach. */
  attachable: string[];
  onChange: (next: PathDrive) => void;
  /** Belt travel from the assembled pose, mm, while the slider is held or the belt runs. */
  travel: number;
  onTravel: (mm: number) => void;
  onTravelEnd: () => void;
  playing: boolean;
  onPlay: () => void;
  rpm: number;
  onRpm: (rpm: number) => void;
  /** Why the belt cannot be run (no joint and read-only, …). */
  runReason: string | null;
}

export function PathDrivePanel(p: PathDrivePanelProps) {
  const { drive: d, result: res, resolved, nameOf } = p;
  const [renaming, setRenaming] = useState(false);
  const edit = (patch: Partial<PathDrive>) => p.onChange({ ...d, ...patch });
  const length = res?.length ?? resolved?.path.length ?? 0;
  const links = res?.links ?? resolved?.links ?? null;
  const di = d.driver ? d.nodes.findIndex((n) => n.id === d.driver) : d.nodes.findIndex((n) => n.mate);
  const rd = di >= 0 ? res?.nodes[di]?.radius ?? resolved?.radius[di] ?? 0 : 0;
  const omega = (2 * Math.PI * p.rpm) / 60;
  const v = omega * rd;
  const warnings = res?.warnings ?? resolved?.warnings ?? [];
  const nodeName = (i: number) => (i >= 0 && i < d.nodes.length && d.nodes[i].instance ? nameOf(d.nodes[i].instance!) : `Rail ${i + 1}`);
  const ti = d.tensioner ? d.nodes.findIndex((n) => n.id === d.tensioner) : -1;
  const span = Math.max(10, Math.round(length));
  return (
    <section className="dt-path-panel" aria-label={`${d.name} settings`} data-path-panel={d.id}>
      <header className="dt-path-head">
        {renaming ? (
          <InlineEdit className="dt-grow" value={d.name} ariaLabel="Path drive name" editing onEditingChange={(on) => !on && setRenaming(false)} onCommit={(name) => { edit({ name: name.trim() || d.name }); setRenaming(false); }} />
        ) : (
          <button type="button" className="dt-path-name ui-truncate" onDoubleClick={() => !p.readOnly && setRenaming(true)} title={phrase("Double-click to rename")}>{d.name}</button>
        )}
        <Badge size="sm" tone="neutral">{d.kind === "chain" ? "Chain" : "Conveyor belt"}</Badge>
      </header>
      <dl className="dt-path-stats">
        <dt>{phrase("Length")}</dt><dd data-path-length={length}>{r1(length)} mm</dd>
        {d.kind === "chain" && (
          <>
            <dt>{phrase("Links")}</dt><dd data-path-links={links ?? ""}>{links ?? "–"} × {d.pitch} mm, even for roller chain</dd>
            <dt>{phrase("Slack")}</dt>
            <dd>{r1(res?.slack ?? resolved?.slack ?? 0)} mm{ti >= 0 ? `, taken up by ${nodeName(ti)} (${r1(res?.tensioner_travel ?? resolved?.tensionerTravel ?? 0)} mm)` : ""}</dd>
          </>
        )}
        <dt>{phrase("Belt speed")}</dt>
        <dd data-path-speed={v}>v = ω·r = {r1(omega * 100) / 100} rad/s × {r1(rd)} mm = <strong>{r1(v)} mm/s</strong></dd>
      </dl>
      <table className="dt-path-nodes-table">
        <thead><tr><th scope="col">{phrase("Node")}</th><th scope="col">r</th><th scope="col">{phrase("Wrap")}</th><th scope="col" title={phrase("Turns of its joint per turn of the driving joint")}>{phrase("Ratio")}</th></tr></thead>
        <tbody>
          {d.nodes.map((n, i) => {
            const wrap = res?.nodes[i]?.wrap ?? (resolved ? wrapDeg(resolved, i) : 0);
            const ratio = res?.nodes[i]?.ratio;
            return (
              <tr key={n.id} className={i === di ? "is-driver" : undefined}>
                <th scope="row" className="ui-truncate">{nodeName(i)}{i === di ? " (driving)" : ""}</th>
                <td>{r1(res?.nodes[i]?.radius ?? resolved?.radius[i] ?? 0)}</td>
                <td>{Math.round(wrap)}°</td>
                <td>{ratio != null ? String(Math.round(ratio * 1000) / 1000) : "–"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {warnings.map((w) => (
        <p key={w} className="dt-path-warning" role="note"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{w}</p>
      ))}

      <div className="dt-path-run" role="group" aria-label={`Run ${d.name}`}>
        <Slider aria-label={phrase("Belt travel")} min={-span} max={span} step={0.5} value={Math.max(-span, Math.min(span, p.travel))} onValueChange={p.onTravel} onValueCommit={() => p.onTravelEnd()} disabled={!!p.runReason} />
        <NumberInput size={24} aria-label={phrase("Belt travel (mm)")} className="dt-drive-value" value={r1(p.travel)} unit="mm" step={5} disabled={!!p.runReason}
          onChange={(_t, x) => x != null && Number.isFinite(x) && p.onTravel(x)} onCommit={() => p.onTravelEnd()} />
        <IconButton size={24} icon={p.playing ? Pause : Play} label={p.playing ? "Stop the belt" : `Run ${d.name} at ${p.rpm} rpm`} pressed={p.playing} onClick={p.onPlay} {...disabledOf({ disabled: !!p.runReason, disabledReason: p.runReason ?? "" })} />
      </div>
      {p.runReason && <p className="dt-panel-note">{p.runReason}</p>}

      <div className="dt-path-fields">
        <Field label="Driving speed" hint="Turns per minute of the driving joint">
          <NumberInput size={24} value={p.rpm} unit="rpm" step={10} min={0} onChange={(_t, x) => x != null && x >= 0 && p.onRpm(x)} />
        </Field>
        <Field label="Width">
          <NumberInput size={24} value={d.width} unit="mm" min={0.1} disabled={p.readOnly} onCommit={(_t, x) => x != null && x > 0 && edit({ width: x })} onChange={() => {}} />
        </Field>
        {d.kind === "belt" ? (
          <>
            <Field label="Thickness">
              <NumberInput size={24} value={d.thickness} unit="mm" min={0} disabled={p.readOnly} onCommit={(_t, x) => x != null && x >= 0 && edit({ thickness: x })} onChange={() => {}} />
            </Field>
            <Field label="Tread">
              <Select size={24} aria-label={phrase("Tread")} disabled={p.readOnly} value={d.tread ?? "flat"} options={[{ value: "flat", label: "Flat" }, { value: "ribbed", label: "Ribbed" }, { value: "chevron", label: "Chevron" }]}
                onValueChange={(t) => edit({ tread: t as PathDrive["tread"] })} />
            </Field>
            <Toggle size="sm" label="Cleats" checked={!!d.cleats} disabled={p.readOnly} onCheckedChange={(on) => edit({ cleats: on ? { spacing: 100, height: 10 } : null })} />
            {d.cleats && (
              <>
                <Field label="Cleat spacing" hint="Evened out to whole cleats round a closed belt">
                  <NumberInput size={24} value={d.cleats.spacing} unit="mm" min={1} disabled={p.readOnly} onCommit={(_t, x) => x != null && x > 0 && edit({ cleats: { ...d.cleats!, spacing: x } })} onChange={() => {}} />
                </Field>
                <Field label="Cleat height">
                  <NumberInput size={24} value={d.cleats.height} unit="mm" min={0} disabled={p.readOnly} onCommit={(_t, x) => x != null && x >= 0 && edit({ cleats: { ...d.cleats!, height: x } })} onChange={() => {}} />
                </Field>
              </>
            )}
          </>
        ) : (
          <>
            <Field label="Link pitch">
              <NumberInput size={24} value={d.pitch} unit="mm" min={1} disabled={p.readOnly} onCommit={(_t, x) => x != null && x > 0 && edit({ pitch: x })} onChange={() => {}} />
            </Field>
            <Field label="Tensioner">
              <Select size={24} aria-label={phrase("Tensioner")} disabled={p.readOnly} value={d.tensioner ?? "__none"}
                options={[{ value: "__none", label: "None" }, ...d.nodes.filter((n) => !n.mate).map((n) => ({ value: n.id, label: nodeName(d.nodes.indexOf(n)) }))]}
                onValueChange={(t) => edit({ tensioner: t === "__none" ? null : t, nodes: d.nodes.map((n) => (n.id === t && n.kind !== "rail" ? { ...n, kind: "tensioner" } : n.kind === "tensioner" && n.id !== t ? { ...n, kind: "idler" } : n)) })} />
            </Field>
          </>
        )}
        <Toggle size="sm" label="Closed loop" checked={d.closed} disabled={p.readOnly} onCheckedChange={(closed) => edit({ closed })} />
      </div>

      <div className="dt-path-attach">
        <div className="dt-path-attach-head">
          <span className="ui-caption">{phrase("Riding on it")}</span>
          <Button size="sm" variant="secondary" {...disabledOf({ disabled: p.readOnly || !p.attachable.length, disabledReason: p.readOnly ? "This document is read-only" : "Select the parts to carry first" })}
            onClick={() => edit({ attached: [...d.attached, ...p.attachable.filter((id) => !d.attached.some((a) => a.instance === id)).map((instance) => ({ instance }))] })}>
            {phrase("Attach")} {p.attachable.length ? plural(p.attachable.length, "part", "parts") : "selected"}
          </Button>
        </div>
        {d.attached.length ? (
          <ul className="dt-path-items">
            {d.attached.map((a) => (
              <li key={a.instance}>
                <span className="ui-truncate">{nameOf(a.instance)}</span>
                {!p.readOnly && <IconButton size={24} icon={Link2Off} label={`Detach ${nameOf(a.instance)}`} onClick={() => edit({ attached: d.attached.filter((x) => x.instance !== a.instance) })} />}
              </li>
            ))}
          </ul>
        ) : (
          <p className="dt-panel-note">{phrase("Select parts sitting on the belt and press Attach: they travel with it.")}</p>
        )}
      </div>
    </section>
  );
}
