/**
 * R7-B: the Component's Flat pattern panel, loaded when first opened. The
 * sheet-metal part laid flat with its bend lines (up and down told apart by
 * line style and words, not colour alone), the bend table, the bend checks
 * with what to change, and DXF, SVG and JSON downloads. The data is the
 * rebuild's,
 * so it is exactly what sheet_metal_info and flat_pattern give an agent.
 */
import { phrase } from "../../i18n";
import { Download, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import type { SheetView } from "@graphicad/ai-core";
import { Button, FloatingPanel, Select } from "../../ui";
import { FlatPattern } from "../../ui/icons/cad/core";
import { download, safeFileName } from "../../tabs/exports";
import type { RegenBody } from "../regen";
import { why } from "../disabled";
import { bendNote, flatDrawing } from "./flatView";
import "./sheet.css";

export interface FlatPatternPanelProps {
  parts: (RegenBody & { sheet: SheetView })[];
  part: string;
  onPart(id: string): void;
  studio: string;
  onClose(): void;
  /** Server files (DXF, SVG); null with the reason they cannot be written. */
  onExport: ((format: "dxf" | "flat_svg", bodyId: string) => void) | null;
  exportReason: string | null;
  /** Select a bend's face in the view. */
  onSelectRef(ref: string): void;
  /** Open the feature that holds the rules; null with why it cannot. */
  onEditRules: ((featureId: string) => void) | null;
  rulesReason: string | null;
}

const mm = (v: number) => `${Math.round(v * 1000) / 1000} mm`;
const deg = (v: number) => `${Math.round(v * 100) / 100}°`;

export default function FlatPatternPanel(p: FlatPatternPanelProps) {
  const body = p.parts.find((b) => b.id === p.part) ?? p.parts[0];
  const sheet = body?.sheet;
  const flat = sheet?.flat ?? null;
  const drawing = useMemo(() => (flat ? flatDrawing(flat) : null), [flat]);
  const name = body?.name ?? "Sheet";
  const rules = sheet?.rules;
  const allowance = !rules ? "" : rules.allowance === "k_factor" ? `K ${sheet!.k_factor}` : `${rules.allowance === "bend_allowance" ? "BA" : "BD"} ${mm(rules.allowance_value ?? 0)} at 90° (K ${Math.round(sheet!.k_factor * 1000) / 1000})`;
  const exportWhy = p.exportReason ?? (flat ? null : "There is no flat pattern to export.");
  const json = () => {
    if (!body || !sheet) return;
    const data = { part: body.id, name, rules: sheet.rules, thickness: sheet.thickness, bend_radius: sheet.bend_radius, k_factor: sheet.k_factor, flat: sheet.flat, checks: sheet.checks };
    download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${safeFileName(`${p.studio} ${name}`, "flat-pattern")} flat pattern.json`);
  };
  return (
    <FloatingPanel
      className="ps-dialog ps-flat-panel"
      persistKey="partstudio.flat-pattern"
      title={phrase("Flat pattern")}
      icon={FlatPattern}
      onDone={p.onClose}
      onCancel={p.onClose}
      width={520}
      footer={
        <div className="ps-flat-actions">
          <Button size="sm" variant="ghost" {...why(p.rulesReason)} onClick={() => sheet && p.onEditRules?.(sheet.base_feature)}>
            <SlidersHorizontal size={14} aria-hidden="true" /> {phrase("Rules")}
          </Button>
          <span className="ps-flat-spacer" />
          <Button size="sm" variant="secondary" {...why(exportWhy)} onClick={() => body && p.onExport?.("dxf", body.id)}>
            <Download size={14} aria-hidden="true" /> DXF
          </Button>
          <Button size="sm" variant="secondary" {...why(exportWhy)} onClick={() => body && p.onExport?.("flat_svg", body.id)}>
            <Download size={14} aria-hidden="true" /> SVG
          </Button>
          <Button size="sm" variant="secondary" {...why(flat ? null : "There is no flat pattern.")} onClick={json}>
            <Download size={14} aria-hidden="true" /> JSON
          </Button>
        </div>
      }
    >
      {p.parts.length > 1 && (
        <div className="ps-flat-part">
          <Select aria-label={phrase("Sheet-metal part")} value={body?.id ?? ""} onValueChange={p.onPart} options={p.parts.map((b) => ({ value: b.id, label: b.name ?? b.id }))} />
        </div>
      )}
      {!flat || !drawing ? (
        <p className="ps-flat-empty">{sheet?.unfolded_by ? `${name} is unfolded by a feature: the part itself is the flat.` : sheet?.checks.find((c) => c.kind === "unfold_failed")?.message ?? `${name} has no flat pattern yet.`}</p>
      ) : (
        <>
          <figure className="ps-flat-figure">
            <svg viewBox={drawing.viewBox} role="img" aria-label={`Flat pattern of ${name}: ${mm(flat.size[0])} by ${mm(flat.size[1])}, ${flat.bends.length} bend${flat.bends.length === 1 ? "" : "s"}`} preserveAspectRatio="xMidYMid meet">
              <path className="ps-flat-outline" d={drawing.outline} style={{ strokeWidth: drawing.stroke * 1.5 }} />
              {drawing.bends.map((b) => (
                <g key={b.id} className={`ps-flat-bend ${b.up ? "is-up" : "is-down"}`}>
                  {b.extent.map(([a, c], i) => (
                    <line key={i} className="ps-flat-extent" x1={a[0]} y1={a[1]} x2={c[0]} y2={c[1]} style={{ strokeWidth: drawing.stroke, strokeDasharray: `${drawing.stroke * 2} ${drawing.stroke * 3}` }} />
                  ))}
                  <line
                    className="ps-flat-line"
                    x1={b.line[0][0]} y1={b.line[0][1]} x2={b.line[1][0]} y2={b.line[1][1]}
                    style={{ strokeWidth: drawing.stroke * 2, strokeDasharray: b.up ? `${drawing.stroke * 12} ${drawing.stroke * 6}` : `${drawing.stroke * 12} ${drawing.stroke * 4} ${drawing.stroke * 2} ${drawing.stroke * 4}` }}
                  />
                  <text className="ps-flat-label" x={b.label.x} y={b.label.y} fontSize={drawing.text} textAnchor="middle" dy={-drawing.text * 0.4} transform={`rotate(${b.label.angle} ${b.label.x} ${b.label.y})`}>
                    {b.label.text}
                  </text>
                </g>
              ))}
            </svg>
            <figcaption className="ps-flat-legend">
              <span className="ps-flat-key is-up" aria-hidden="true" /> {phrase("Up: folds towards you")}
              <span className="ps-flat-key is-down" aria-hidden="true" /> {phrase("Down: folds away")}
            </figcaption>
          </figure>
          <dl className="ps-flat-facts">
            <div><dt>{phrase("Flat size")}</dt><dd>{mm(flat.size[0])} × {mm(flat.size[1])}</dd></div>
            <div><dt>{phrase("Thickness")}</dt><dd>{mm(sheet!.thickness)}{rules?.gauge ? ` (${rules.gauge} ga)` : ""}</dd></div>
            <div><dt>{phrase("Bend radius")}</dt><dd>{mm(sheet!.bend_radius)}</dd></div>
            <div><dt>{phrase("Allowance")}</dt><dd>{allowance}</dd></div>
          </dl>
        </>
      )}
      {!!sheet?.checks.length && (
        <ul className="ps-flat-checks" aria-label={phrase("Bend checks")}>
          {sheet.checks.map((c, i) => (
            <li key={`${c.kind}:${i}`} className="ps-flat-check">
              <TriangleAlert size={16} aria-hidden="true" className="ps-flat-warn" />
              <span>
                <span className="ui-sr-only">{phrase("Warning:")} </span>
                {c.message} <span className="ps-flat-fix">{c.fix}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!!flat?.bends.length && (
        <table className="ps-flat-table">
          <caption className="ui-sr-only">{phrase("Bend table of")} {name}</caption>
          <thead>
            <tr>
              <th scope="col">{phrase("Bend")}</th>
              <th scope="col">{phrase("Direction")}</th>
              <th scope="col" className="num">{phrase("Angle")}</th>
              <th scope="col" className="num">{phrase("Radius")}</th>
              <th scope="col" className="num">{phrase("Allowance")}</th>
              <th scope="col" className="num">{phrase("Length")}</th>
            </tr>
          </thead>
          <tbody>
            {flat.bends.map((b) => (
              <tr key={b.id}>
                <td>
                  <button type="button" className="ps-flat-bendref" onClick={() => p.onSelectRef(b.face)} aria-label={`${b.id}: ${bendNote(b)}, select it in the view`}>
                    {b.id}
                  </button>
                </td>
                <td>{b.direction === "up" ? "Up" : "Down"}</td>
                <td className="num">{deg(b.angle)}</td>
                <td className="num">{mm(b.radius)}</td>
                <td className="num">{mm(b.allowance)}</td>
                <td className="num">{mm(b.length)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </FloatingPanel>
  );
}
