/**
 * The 3D sketch's own section of its feature dialog (R6): how the next point
 * joins the chain (Line, Spline, Arc), the bend radius, and the points with
 * where each one is tied. Points are placed by clicking the model (the Part
 * Component routes picks here while "Place points" is on) or typed.
 * Modelled on SolidWorks' 3D sketch and Fusion's 3D sketch points.
 */
import { phrase } from "../../i18n";
import { Link2Off, Plus, Trash2, Waypoints } from "lucide-react";
import { useState } from "react";
import type { ParamValue } from "../../doc/types";
import { Button, Field, IconButton, NumberInput, Segmented, Toggle } from "../../ui";
import { addPoint, asGeometry, closeChain, linkFor, newChain, removePoint, setMode, setPoint, summary, unlinkPoint, withResolved, type Mode, type S3Geometry } from "./sketch3d";
import { VIEW_ONLY } from "../disabled";
import "./r6.css";

interface Props {
  params: Record<string, ParamValue>;
  /** The kernel's resolved point positions for this feature, when it has rebuilt it. */
  resolved?: Record<string, [number, number, number]>;
  /** Picks on the model place points. */
  placing: boolean;
  readOnly: boolean;
  describe(ref: string): string;
  onPlacing(on: boolean): void;
  onChange(key: string, value: ParamValue): void;
}

const MODES: { value: Mode; label: string }[] = [
  { value: "line", label: "Line" },
  { value: "spline", label: "Spline" },
  { value: "arc", label: "Arc" },
];

export function Sketch3dPanel(p: Props) {
  const g = withResolved(asGeometry(p.params.geometry?.t === "json" ? p.params.geometry.v : null), p.resolved);
  const set = (next: S3Geometry) => p.onChange("geometry", { t: "json", v: next });
  const [typed, setTyped] = useState<[string, string, string]>(["0", "0", "0"]);
  const typedNums = typed.map(Number) as [number, number, number];
  const typedOk = typedNums.every((v) => Number.isFinite(v));
  const lastPoint = g.points.find((q) => q.id === g.last);
  const hint = g.pending
    ? "Arc: click its end point."
    : p.placing
      ? lastPoint
        ? `Click the next point. A vertex ties it there, an edge keeps it on that edge, a face leaves it free.`
        : "Click the first point on a vertex, an edge or a face, or type one below."
      : "Turn on Place points to click points on the model.";
  return (
    <div className="ps-r6-s3">
      <div className="ps-r6-row">
        <Toggle checked={p.placing} disabled={p.readOnly} onCheckedChange={p.onPlacing} label="Place points" size="sm" className="ps-r6-place" />
        <Segmented aria-label={phrase("Join the next point with")} value={g.mode ?? "line"} onValueChange={(v) => !p.readOnly && set(setMode(g, v as Mode))} options={MODES} />
      </div>
      <p className="ps-r6-hint" role="status">{hint}</p>
      <Field label="Bend radius" hint="Rounds the corners between lines, for pipes and cables. 0 keeps them sharp.">
        <NumberInput
          aria-label={phrase("Bend radius")}
          value={g.bend_radius ?? 0}
          unit="mm"
          min={0}
          disabled={p.readOnly}
          onCommit={(_, v) => v != null && v >= 0 && set({ ...g, bend_radius: v })}
          onChange={() => {}}
        />
      </Field>
      <div className="ps-r6-row" role="group" aria-label={phrase("Type a point")}>
        {(["X", "Y", "Z"] as const).map((axis, i) => (
          <NumberInput
            key={axis}
            aria-label={`${axis} of a typed point`}
            className="ps-r6-xyz"
            value={typed[i]}
            unit="mm"
            disabled={p.readOnly}
            onChange={(t) => setTyped((cur) => cur.map((c, k) => (k === i ? t.replace(/\s*mm$/, "") : c)) as [string, string, string])}
          />
        ))}
        <IconButton
          label="Add the typed point"
          icon={Plus}
          size={28}
          disabled={p.readOnly || !typedOk}
          disabledReason={p.readOnly ? VIEW_ONLY : "Type X, Y and Z as numbers."}
          onClick={() => set(addPoint(g, typedNums).geometry)}
        />
      </div>
      <div className="ps-r6-row">
        <Button size="sm" variant="secondary" disabled={p.readOnly || !g.last} disabledReason={p.readOnly ? VIEW_ONLY : "Place a point first."} onClick={() => set(newChain(g))}>
          {phrase("New chain")}
        </Button>
        <Button size="sm" variant="secondary" disabled={p.readOnly || !g.last} disabledReason={p.readOnly ? VIEW_ONLY : "Place a chain of points first."} onClick={() => set(closeChain(g))}>
          <Waypoints size={14} aria-hidden="true" /> {phrase("Close")}
        </Button>
        <span className="ps-r6-summary">{summary(g)}</span>
      </div>
      {g.points.length > 0 && (
        <ol className="ps-r6-points" aria-label={phrase("Points")}>
          {g.points.map((q, i) => {
            const link = linkFor(g, q.id);
            return (
              <li key={q.id} className={q.id === g.last ? "is-last" : undefined}>
                <span className="ps-r6-pname">P{i + 1}</span>
                {link ? (
                  <span className="ps-r6-link" title={`${link.type === "coincident" ? "On" : "Along"} ${p.describe(link.ref)}`}>
                    {link.type === "coincident" ? "On " : "Along "}
                    {p.describe(link.ref)}
                  </span>
                ) : (
                  <span className="ps-r6-coords">
                    {[q.x, q.y, q.z].map((v, k) => (
                      <NumberInput
                        key={k}
                        aria-label={`${"XYZ"[k]} of P${i + 1}`}
                        className="ps-r6-xyz"
                        value={v}
                        unit="mm"
                        precision={3}
                        disabled={p.readOnly}
                        onChange={() => {}}
                        onCommit={(_, n) => n != null && set(setPoint(g, q.id, [q.x, q.y, q.z].map((c, j) => (j === k ? n : c))))}
                      />
                    ))}
                  </span>
                )}
                {link && <IconButton label={`Free P${i + 1}`} description="Keep the point where it is, untied" icon={Link2Off} size={24} disabled={p.readOnly} disabledReason={VIEW_ONLY} onClick={() => set(unlinkPoint(g, q.id))} />}
                <IconButton label={`Delete P${i + 1}`} description="Remove the point and the curves through it" icon={Trash2} size={24} disabled={p.readOnly} disabledReason={VIEW_ONLY} onClick={() => set(removePoint(g, q.id))} />
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
