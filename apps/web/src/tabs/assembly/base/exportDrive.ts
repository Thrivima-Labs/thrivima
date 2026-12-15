/**
 * The assembly's mobile base for the robot export (urdf.ts, mjcf.ts): the
 * drive's wheel and steering joints with the geometry the kinematics read
 * from the parts, so the files say which way each wheel rolls the base.
 * Loaded with the export, never at first load.
 */
import type { Document } from "@graphicad/ai-core";
import { driveAssemblyOf, driveGeometry, DRIVE_KINDS } from "@graphicad/ai-core/src/library";
import type { UrdfDrive } from "../urdf";

/** The first live drive of assembly `tabId`, or undefined (none, or its wheels cannot be read). */
export function urdfDriveOf(doc: Document, tabId: string): UrdfDrive | undefined {
  const asm = driveAssemblyOf(doc, tabId);
  for (const d of asm.drives) {
    if (d.suppressed) continue;
    let g;
    try {
      g = driveGeometry(asm, d.id);
    } catch {
      continue;
    }
    return {
      name: d.name || d.id, kind: d.kind, holonomic: !!DRIVE_KINDS.find((k) => k.id === d.kind)?.holonomic, baseFrame: g.base_frame,
      wheelbase: g.wheelbase, trackWidth: g.track_width,
      wheels: g.wheels.map((w, k) => {
        const m = d.wheels[k].motor;
        return {
          name: w.name, joint: w.mate, position: w.position, radius: w.radius, rolling: w.rolling,
          ...(w.roller_angle != null ? { rollerAngle: w.roller_angle } : {}),
          ...(w.steer ? { steerJoint: w.steer.mate, steerSign: w.steer.sign } : {}),
          ...(m ? { maxSpeed: (m.no_load_rpm * 2 * Math.PI) / 60, stallTorque: m.stall_torque } : {}),
        };
      }),
    };
  }
  return undefined;
}
