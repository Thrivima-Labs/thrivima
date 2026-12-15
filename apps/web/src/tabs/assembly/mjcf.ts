/**
 * MJCF (MuJoCo) export of the robot model the URDF export builds
 * (`robotModel` in urdf.ts): the same links, frames, joints, limits, masses
 * and meshes, written as nested bodies. MuJoCo also reads URDF, but its URDF
 * importer drops what MJCF can say (joint ranges as hinge limits with
 * `limited`, collision groups, mesh assets shared by name), so robotics users
 * ask for MJCF itself; the two files share one `meshes/` folder.
 *
 * Conventions: a body's frame is its URDF link frame, so `pos`/`quat` are the
 * URDF joint origin, the joint sits at the body origin on its z axis, and
 * qpos = URDF q. Inertias are explicit (`inertiafromgeom="false"`): the
 * meshes only draw and collide. Visual geoms are in group 2 and never
 * collide; collision geoms are in group 3 (MuJoCo collides a mesh by its
 * convex hull, which is why the hull mode writes one piece per part).
 *
 * MuJoCo refuses a mesh of more than 200,000 faces, so a bigger link is drawn
 * from lossless pieces (`<link>_part<k>.stl`, from meshFiles), one geom each.
 * A free root (floating base or drive) starts with its lowest point on the
 * floor, and the "assembly" keyframe holds the pose the assembly was in.
 */
import type { M16 } from "./model";
import type { RobotModel } from "./urdf";

const fmt = (v: number) => (Math.abs(v) < 1e-12 ? "0" : String(Number(v.toPrecision(9))));
const vec = (v: readonly number[]) => v.map(fmt).join(" ");
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const comment = (s: string) => `<!-- ${s.replace(/-{2,}/g, (m) => m.split("").join(" ")).replace(/-$/, "- ")} -->`;

/** Unit quaternion (w, x, y, z) of a row-major rotation. */
export function quatOf(m: readonly number[]): [number, number, number, number] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const tr = m00 + m11 + m22;
  let w, x, y, z;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const n = Math.hypot(w, x, y, z) || 1;
  // One sign for one rotation: w ≥ 0.
  const k = w < 0 ? -1 / n : 1 / n;
  return [w * k, x * k, y * k, z * k];
}

const pos = (o: M16) => [o[3] / 1000, o[7] / 1000, o[11] / 1000];
/** A mesh asset name: the file's base name. */
const assetName = (path: string) => path.replace(/^meshes\//, "").replace(/\.stl$/, "");

/** The MJCF of a robot model whose meshes are in `mesh` (paths under `meshes/`). */
export function writeMjcf(model: RobotModel, mesh: { visual: Map<string, string>; visualParts?: Map<string, string[]>; collision: Map<string, string[]> }): string {
  const byName = new Map(model.links.map((l) => [l.name, l]));
  const childJoints = new Map<string, typeof model.joints>();
  for (const j of model.joints) childJoints.set(j.parent, [...(childJoints.get(j.parent) ?? []), j]);
  const assets: string[] = [];
  const seen = new Set<string>();
  const asset = (path: string) => {
    const n = assetName(path);
    if (!seen.has(n)) {
      seen.add(n);
      // "convex": the asset's own inertia (unused here) comes from its hull, which any triangle soup has.
      assets.push(`    <mesh name="${attr(n)}" file="${attr(path.replace(/^meshes\//, ""))}" inertia="convex"/>`);
    }
    return n;
  };
  const body = (name: string, depth: number, joint: (typeof model.joints)[number] | null): string[] => {
    const l = byName.get(name)!;
    const pad = "  ".repeat(depth);
    const out: string[] = [];
    if (joint) {
      const q = quatOf(joint.origin);
      out.push(`${pad}<body name="${attr(name)}" pos="${vec(pos(joint.origin))}" quat="${vec(q)}">`);
      if (joint.type === "revolute" || joint.type === "continuous") {
        const range = joint.type === "revolute" ? ` range="${fmt(joint.lower!)} ${fmt(joint.upper!)}"` : "";
        out.push(`${pad}  <joint name="${attr(joint.name)}" type="hinge" axis="0 0 1"${range} actuatorfrcrange="${fmt(-joint.effort)} ${fmt(joint.effort)}"/>`);
      } else if (joint.type === "prismatic") {
        out.push(`${pad}  <joint name="${attr(joint.name)}" type="slide" axis="0 0 1" range="${fmt(joint.lower!)} ${fmt(joint.upper!)}" actuatorfrcrange="${fmt(-joint.effort)} ${fmt(joint.effort)}"/>`);
      }
    } else {
      // A walking or wheeled robot moves on the floor: its root is free, not welded to the world, and starts standing on it.
      out.push(model.floating ? `${pad}<body name="${attr(name)}" pos="0 0 ${fmt(-model.groundZ)}">` : `${pad}<body name="${attr(name)}">`);
      if (model.floating) out.push(`${pad}  <freejoint name="${attr(name)}_free"/>`);
    }
    const I = l.inertia;
    out.push(`${pad}  <inertial pos="${vec(l.com)}" mass="${fmt(l.mass)}" fullinertia="${fmt(I[0])} ${fmt(I[4])} ${fmt(I[8])} ${fmt(I[1])} ${fmt(I[2])} ${fmt(I[5])}"/>`);
    const v = mesh.visualParts?.get(l.id) ?? (mesh.visual.has(l.id) ? [mesh.visual.get(l.id)!] : []);
    const cols = mesh.collision.get(l.id);
    const hasCols = !!cols?.length;
    for (const piece of v) out.push(`${pad}  <geom class="${hasCols ? "visual" : "visual_collision"}" mesh="${attr(asset(piece))}"/>`);
    for (const c of hasCols ? cols! : []) out.push(`${pad}  <geom class="collision" mesh="${attr(asset(c))}"/>`);
    for (const j of childJoints.get(name) ?? []) out.push(...body(j.child, depth + 1, j));
    out.push(`${pad}</body>`);
    return out;
  };
  const root = model.links[0];
  const tree = root ? body(root.name, 2, null) : [];
  // Joints coupled by a belt, gear or path drive follow their leader through an equality, not an actuator of their own.
  const equalities = model.joints.filter((j) => j.mimic).map((j) => `    <joint joint1="${attr(j.name)}" joint2="${attr(j.mimic!.joint)}" polycoef="${fmt(j.mimic!.offset)} ${fmt(j.mimic!.multiplier)} 0 0 0"/>`);
  // Wheels take a velocity command (rad/s, up to the motor's no-load speed); every other joint a position.
  const wheels = new Set(model.drive?.wheelJoints ?? []);
  const actuators = model.joints.filter((j) => j.type !== "fixed" && !j.mimic).map((j) => {
    if (wheels.has(j.name)) return `    <velocity name="${attr(j.name)}" joint="${attr(j.name)}" kv="${fmt(Math.max(0.1, j.effort / Math.max(j.velocity, 1e-6)))}" ctrlrange="${fmt(-j.velocity)} ${fmt(j.velocity)}"/>`;
    const range = j.lower != null && j.upper != null ? ` ctrlrange="${fmt(j.lower)} ${fmt(j.upper)}"` : "";
    return `    <position name="${attr(j.name)}" joint="${attr(j.name)}" kp="${j.type === "prismatic" ? 1000 : 10}"${range}/>`;
  });
  // The pose the assembly was in when exported: qpos follows MuJoCo's joint order (depth-first, as written above).
  const order: (typeof model.joints)[number][] = [];
  const walk = (name: string) => {
    for (const j of childJoints.get(name) ?? []) {
      if (j.type !== "fixed") order.push(j);
      walk(j.child);
    }
  };
  if (root) walk(root.name);
  const freeQpos = model.floating ? [0, 0, -model.groundZ, 1, 0, 0, 0] : [];
  const ctrl = model.joints.filter((j) => j.type !== "fixed" && !j.mimic).map((j) => (wheels.has(j.name) ? 0 : j.value));
  const keyframe = order.length || model.floating
    ? ["  <keyframe>", `    <key name="assembly" qpos="${[...freeQpos, ...order.map((j) => j.value)].map(fmt).join(" ")}"${ctrl.length ? ` ctrl="${ctrl.map(fmt).join(" ")}"` : ""}/>`, "  </keyframe>"]
    : [];
  const d = model.drive;
  const custom = d
    ? [
      "  <custom>",
      `    <text name="drive_type" data="${attr(d.kind)}"/>`,
      `    <text name="drive_base_body" data="${attr(d.baseLink)}"/>`,
      `    <numeric name="drive_wheelbase" data="${fmt(d.wheelbase / 1000)}"/>`,
      `    <numeric name="drive_track_width" data="${fmt(d.trackWidth / 1000)}"/>`,
      // Per wheel: x y radius rolling_x rolling_y roller_angle (rad; 0 for a plain wheel) in the base frame.
      ...d.wheels.map((w, k) => `    <numeric name="drive_wheel_${attr(d.wheelJoints[k])}" data="${[w.position[0] / 1000, w.position[1] / 1000, w.radius / 1000, w.rolling[0], w.rolling[1], ((w.rollerAngle ?? 0) * Math.PI) / 180].map(fmt).join(" ")}"/>`),
      "  </custom>",
    ]
    : [];
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    comment("Generated by Thrivima from an assembly: MJCF for MuJoCo."),
    comment("Units: metres, radians, kg. Bodies are the URDF links (same frames); qpos is the URDF q, 0 at each mate's zero."),
    comment("Inertias are written explicitly; meshes only draw (group 2) and collide (group 3)."),
    `<mujoco model="${attr(model.robot)}">`,
    `  <compiler angle="radian" meshdir="meshes" inertiafromgeom="false" autolimits="true"/>`,
    `  <default>`,
    `    <default class="visual"><geom type="mesh" contype="0" conaffinity="0" group="2"/></default>`,
    `    <default class="collision"><geom type="mesh" group="3"/></default>`,
    // The whole link's mesh collides by its convex hull, which swallows neighbouring links: such geoms touch the
    // world (the floor, objects) but not each other (contype 2 & conaffinity 1 = 0 between two of them).
    `    <default class="visual_collision"><geom type="mesh" group="2" contype="2" conaffinity="1"/></default>`,
    `  </default>`,
    `  <asset>`,
    ...assets,
    `  </asset>`,
    `  <worldbody>`,
    ...(d ? [`    <geom name="floor" type="plane" size="0 0 0.05" group="1"/>`] : []),
    ...tree,
    `  </worldbody>`,
    ...(equalities.length ? ["  <equality>", ...equalities, "  </equality>"] : []),
    ...(actuators.length ? ["  <actuator>", ...actuators, "  </actuator>"] : []),
    ...keyframe,
    ...custom,
    `</mujoco>`,
    "",
  ].join("\n");
}

/**
 * scene.xml: robot.xml on a floor with lights and a sky, ready for `python -m mujoco.viewer --mjcf scene.xml`.
 * robot.xml stays a plain model so it can be included in other scenes. A drive's robot.xml has its own floor.
 */
export function writeMjcfScene(model: RobotModel): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    comment("Generated by Thrivima: the robot on a floor. Open with: python -m mujoco.viewer --mjcf scene.xml"),
    `<mujoco model="${attr(model.robot)} scene">`,
    `  <include file="robot.xml"/>`,
    `  <statistic center="0 0 ${fmt(Math.max(0.05, -model.groundZ / 2))}" extent="${fmt(Math.max(0.3, -model.groundZ * 4))}"/>`,
    `  <visual>`,
    `    <headlight diffuse="0.6 0.6 0.6" ambient="0.3 0.3 0.3" specular="0 0 0"/>`,
    `    <global azimuth="135" elevation="-20" offwidth="1920" offheight="1080"/>`,
    `  </visual>`,
    `  <asset>`,
    `    <texture name="skybox" type="skybox" builtin="gradient" rgb1="0.35 0.4 0.48" rgb2="0.08 0.09 0.11" width="512" height="3072"/>`,
    `    <texture name="groundplane" type="2d" builtin="checker" mark="edge" rgb1="0.2 0.22 0.25" rgb2="0.16 0.18 0.21" markrgb="0.5 0.5 0.5" width="300" height="300"/>`,
    `    <material name="groundplane" texture="groundplane" texuniform="true" texrepeat="5 5" reflectance="0.1"/>`,
    `  </asset>`,
    `  <worldbody>`,
    `    <light pos="0 0 3" dir="0 0 -1" directional="true"/>`,
    ...(model.drive ? [] : [`    <geom name="floor" type="plane" size="0 0 0.05" material="groundplane"/>`]),
    `  </worldbody>`,
    `</mujoco>`,
    "",
  ].join("\n");
}
