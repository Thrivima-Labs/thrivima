/**
 * Export URDF: the robot an assembly describes, for LeRobot, ROS, MuJoCo or
 * PyBullet. Links are the rigid groups, joints the revolute and slider mates
 * with their axes, origins and limits, one STL per link, and mass and inertia
 * from each part's volume and density. The dialog shows what will be written
 * and every caveat (a density guessed, a mesh that is not closed, a part left
 * out) before the zip is saved; the structural check runs on the result.
 * It is built in, so no third-party exporter or add-in is needed.
 */
import { phrase } from "../../i18n";
import { Bot, CircleAlert, CircleCheck, Download, RefreshCw } from "lucide-react";
import { Button, Field, FloatingPanel, Input, Segmented, Select, Spinner } from "../../ui";
import { offWhen } from "../offWhen";
import type { MeshLod } from "./meshSimplify";
import type { RoundTrip } from "./robotCheck";
import type { CollisionMode, UrdfOutput } from "./urdf";

export interface RobotExportOptions {
  format: "urdf" | "mjcf" | "both";
  visual: MeshLod;
  collision: CollisionMode;
  /** The root is free (a legged or wheeled robot), not fixed to the world. */
  floatingBase?: boolean;
}
export const DEFAULT_ROBOT_OPTIONS: RobotExportOptions = { format: "urdf", visual: "full", collision: "visual", floatingBase: false };

export interface UrdfDialogProps {
  name: string;
  onName: (n: string) => void;
  busy: boolean;
  out: UrdfOutput | null;
  problems: string[];
  /** Instances left out (in no link that joints reach). */
  leftOut: number;
  joints: number;
  error: string | null;
  onDownload: () => void;
  onClose: () => void;
  options: RobotExportOptions;
  onOptions: (o: RobotExportOptions) => void;
  /** The round-trip check: the files' kinematics against the assembly's at random poses; null while it runs. */
  roundTrip: RoundTrip | null;
  roundTripError: string | null;
  onRecheck: () => void;
}

const mm = (v: number) => (v < 0.001 ? "under 0.001 mm" : `${v.toFixed(v < 0.1 ? 3 : 2)} mm`);

export function UrdfDialog(p: UrdfDialogProps) {
  const flagged = p.out?.links.filter((l) => l.densityFlagged).length ?? 0;
  return (
    <FloatingPanel title={phrase("Export robot")} icon={Bot} persistKey="assembly.urdf" className="dt-urdf" width={380} onDone={p.onClose} onCancel={p.onClose}>
      <div className="dt-links-body">
        <Field label="Robot name">
          <Input size={28} value={p.name} onChange={(e) => p.onName(e.target.value)} aria-label={phrase("Robot name")} />
        </Field>
        <Field label="Format">
          <Segmented size={28} aria-label={phrase("Robot file format")} value={p.options.format} onValueChange={(v) => p.onOptions({ ...p.options, format: v as RobotExportOptions["format"] })}
            options={[{ value: "urdf", label: "URDF" }, { value: "mjcf", label: "MJCF" }, { value: "both", label: "Both" }]} />
        </Field>
        <div className="dt-urdf-options">
          <Field label="Visual meshes">
            <Select size={28} aria-label={phrase("Visual mesh detail")} value={p.options.visual} onValueChange={(v) => p.onOptions({ ...p.options, visual: v as MeshLod })}
              options={[{ value: "full", label: "Full detail" }, { value: "high", label: "High (half the triangles)" }, { value: "medium", label: "Medium (a fifth)" }, { value: "low", label: "Low (a twentieth)" }]} />
          </Field>
          <Field label="Collision">
            <Select size={28} aria-label={phrase("Collision geometry")} value={p.options.collision} onValueChange={(v) => p.onOptions({ ...p.options, collision: v as CollisionMode })}
              options={[{ value: "visual", label: "Same as visual" }, { value: "hull", label: "Convex hulls" }, { value: "simplified", label: "Simplified mesh" }]} />
          </Field>
        </div>
        <Field label="Base">
          <Segmented size={28} aria-label={phrase("Robot base")} value={p.options.floatingBase ? "free" : "fixed"} onValueChange={(v) => p.onOptions({ ...p.options, floatingBase: v === "free" })}
            options={[{ value: "fixed", label: "Fixed to world" }, { value: "free", label: "Free (walks or drives)" }]} />
        </Field>
        {p.busy && <p className="dt-links-note" role="status"><Spinner size={16} /> {phrase("Computing masses and meshes…")}</p>}
        {p.error && <p className="dt-links-note dt-links-error" role="alert">{p.error}</p>}
        {p.out && !p.busy && (
          <>
            <table className="dt-urdf-table" aria-label={phrase("Links")}>
              <thead><tr><th scope="col">{phrase("Link")}</th><th scope="col" className="num">{phrase("Mass")}</th><th scope="col" className="num">{phrase("Triangles")}</th><th scope="col">{phrase("Notes")}</th></tr></thead>
              <tbody>
                {p.out.links.map((l) => (
                  <tr key={l.id} data-urdf-link={l.name} data-mass-g={Math.round(l.massKg * 1e4) / 10}>
                    <td className="ui-truncate">{l.name}</td>
                    <td className="num">{l.massKg >= 0.001 ? `${(l.massKg * 1000).toFixed(1)} g` : "—"}</td>
                    <td className="num">{(l.visualTriangles ?? l.triangles).toLocaleString("en")}</td>
                    <td>{[l.densityFlagged && "density guessed", l.openMesh && "mesh not closed", l.degenerate && "placeholder inertia", l.collisionPieces && `${l.collisionPieces} hull${l.collisionPieces === 1 ? "" : "s"}`].filter(Boolean).join(", ") || "OK"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="dt-links-note">
              {p.out.links.length} links, {p.joints} joints.
              {flagged ? ` ${flagged} links use PLA's density (1.24 g/cm³) for parts with no material: set materials in the Component or BOM for real masses.` : ""}
              {p.leftOut ? ` ${p.leftOut} parts are in no link a joint reaches and are left out.` : ""}
            </p>
            {p.problems.length ? (
              <div className="dt-links-note dt-links-error" role="alert"><CircleAlert size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> {p.problems.join(" ")}</div>
            ) : (
              <p className="dt-links-note dt-urdf-valid" role="status"><CircleCheck size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> {phrase("The URDF passes the structural check: one root, a tree, limits, meshes and inertias.")}</p>
            )}
            <div className="dt-interference-head dt-roundtrip" data-urdf-mm={p.roundTrip?.urdfMm} data-mjcf-mm={p.roundTrip?.mjcfMm ?? undefined}>
              {p.roundTripError ? (
                <p className="dt-grow dt-links-note dt-links-error" role="alert"><CircleAlert size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> {p.roundTripError}</p>
              ) : !p.roundTrip ? (
                <p className="dt-grow dt-links-note" role="status"><Spinner size={16} /> {phrase("Reading the files back and moving them like the assembly…")}</p>
              ) : (
                <p className={`dt-grow dt-links-note${p.roundTrip.urdfMm <= 0.1 && (p.roundTrip.mjcfMm ?? 0) <= 0.1 ? " dt-urdf-valid" : " dt-links-error"}`} role="status">
                  {p.roundTrip.urdfMm <= 0.1 && (p.roundTrip.mjcfMm ?? 0) <= 0.1 ? <CircleCheck size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> : <CircleAlert size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
                  {" "}Round trip: read back, the URDF{p.roundTrip.mjcfMm != null ? " and the MJCF" : ""} move{p.roundTrip.mjcfMm != null ? "" : "s"} like the assembly at {p.roundTrip.samples} random poses, within {mm(Math.max(p.roundTrip.urdfMm, p.roundTrip.mjcfMm ?? 0))}.
                </p>
              )}
              <Button size="sm" variant="ghost" icon={RefreshCw} {...offWhen(p.roundTrip || p.roundTripError ? null : "The check is running")} onClick={p.onRecheck}>{phrase("Check again")}</Button>
            </div>
            {p.out.warnings.length > 0 && (
              <details className="dt-urdf-warnings">
                <summary>{p.out.warnings.length} notes</summary>
                <ul>{p.out.warnings.map((w, k) => <li key={k}>{w}</li>)}</ul>
              </details>
            )}
            <Button variant="primary" icon={Download} onClick={p.onDownload}>{phrase("Download")} {p.name || "robot"}.zip</Button>
            <p className="dt-links-note">{p.options.format === "urdf" ? "robot.urdf" : p.options.format === "mjcf" ? "robot.xml (MJCF)" : "robot.urdf and robot.xml (MJCF)"} with the meshes, for LeRobot, ROS, MuJoCo or PyBullet.</p>
          </>
        )}
      </div>
    </FloatingPanel>
  );
}
