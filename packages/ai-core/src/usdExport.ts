/**
 * Native OpenUSD (`.usda` & 64-byte-aligned `.usdz`) exporter for NVIDIA Isaac Sim,
 * Isaac Lab, Omniverse, and USD-compliant robotics simulators.
 *
 * Pure TypeScript, zero external runtime dependencies. Reuses `compileAssemblyToMjcf`
 * so link frames, masses, inertias, joints, drives, props, cameras, and terrains match
 * MuJoCo 1:1.
 *
 * Schema compliance:
 * - `#usda 1.0`, `upAxis = "Z"`, `metersPerUnit = 1.0`
 * - `UsdPhysicsScene` (gravity direction & magnitude)
 * - `UsdPhysicsArticulationRootAPI` on robot root
 * - `UsdPhysicsRigidBodyAPI` + `UsdPhysicsMassAPI` + `UsdPhysicsCollisionAPI` + `UsdPhysicsMeshCollisionAPI`
 * - `UsdPhysicsRevoluteJoint` / `UsdPhysicsPrismaticJoint` / `UsdPhysicsFixedJoint` + `UsdPhysicsDriveAPI`
 * - `UsdGeomCamera`, `UsdGeomMesh`, `UsdGeomCube` / `UsdGeomCylinder` / `UsdGeomSphere`, `UsdShadeMaterial` (`UsdPreviewSurface`)
 * - `.usdz` packager following Apple/Pixar USDZ spec: uncompressed ZIP (method 0) with 64-byte aligned data offsets.
 */
import type { AssemblyData, AssemblySolve, M16 } from "./assembly";
import type { Drive } from "./library/drivetrain/kinematics";
import type { Document } from "./types";
import {
  colorToRgba,
  compileAssemblyToMjcf,
  mjcfName,
  propGeomSpecs,
  propInertial,
  type SimCompileOptions,
  type SimConfig,
  type SimPartMesh,
  type SimProgram,
  type SimProp,
} from "./sim";
import { buildTerrainThreeData, presetMetaOf } from "./simTerrain";

export interface UsdExportOutput {
  /** UTF-8 OpenUSD ASCII stage (`.usda`). */
  usda: string;
  /** Spec-compliant 64-byte-aligned uncompressed `.usdz` archive bytes. */
  usdz: Uint8Array;
  /** Default filename stem (e.g. `"mars_rover"`). */
  stem: string;
  /** Summary statistics for UI & MCP responses. */
  stats: {
    links: number;
    joints: number;
    cameras: number;
    props: number;
    hasTerrain: boolean;
    usdaBytes: number;
    usdzBytes: number;
  };
}

const f = (v: number): string => {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) return "0";
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? "0" : String(r);
};

function usdId(raw: string, fallback = "Prim"): string {
  let s = mjcfName(raw, fallback);
  if (/^[0-9]/.test(s)) s = `_${s}`;
  return s;
}

function quatFromM16(m: M16): [number, number, number, number] {
  const m00 = m[0], m01 = m[1], m02 = m[2];
  const m10 = m[4], m11 = m[5], m12 = m[6];
  const m20 = m[8], m21 = m[9], m22 = m[10];
  const tr = m00 + m11 + m22;
  let w: number, x: number, y: number, z: number;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(w, x, y, z) || 1;
  return [w / n, x / n, y / n, z / n];
}

function mulQuat(a: [number, number, number, number], b: [number, number, number, number]): [number, number, number, number] {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

function invQuat(q: [number, number, number, number]): [number, number, number, number] {
  return [q[0], -q[1], -q[2], -q[3]];
}

function rotVecByQuat(q: [number, number, number, number], v: [number, number, number]): [number, number, number] {
  const [w, x, y, z] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

function eulerDegToQuat(deg?: [number, number, number]): [number, number, number, number] {
  if (!deg) return [1, 0, 0, 0];
  const rx = ((deg[0] || 0) * Math.PI) / 360;
  const ry = ((deg[1] || 0) * Math.PI) / 360;
  const rz = ((deg[2] || 0) * Math.PI) / 360;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cx * cy * cz - sx * sy * sz,
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
  ];
}

function formatPointsM(positionsMm: ArrayLike<number>, localM?: M16): string {
  const pts: string[] = [];
  for (let i = 0; i < positionsMm.length; i += 3) {
    let x = positionsMm[i];
    let y = positionsMm[i + 1];
    let z = positionsMm[i + 2];
    if (localM) {
      const nx = localM[0] * x + localM[1] * y + localM[2] * z + localM[3];
      const ny = localM[4] * x + localM[5] * y + localM[6] * z + localM[7];
      const nz = localM[8] * x + localM[9] * y + localM[10] * z + localM[11];
      x = nx; y = ny; z = nz;
    }
    pts.push(`(${f(x / 1000)}, ${f(y / 1000)}, ${f(z / 1000)})`);
  }
  return `[${pts.join(", ")}]`;
}

function formatTriMesh(positionsMm: ArrayLike<number>, indices: ArrayLike<number>, localM?: M16): {
  counts: string;
  indicesStr: string;
  pointsStr: string;
} {
  const triCount = Math.floor(indices.length / 3);
  const counts = `[${Array(triCount).fill("3").join(", ")}]`;
  const idxArr: string[] = new Array(triCount * 3);
  for (let i = 0; i < triCount * 3; i++) idxArr[i] = String(indices[i]);
  return {
    counts,
    indicesStr: `[${idxArr.join(", ")}]`,
    pointsStr: formatPointsM(positionsMm, localM),
  };
}

export interface SimReadyUsdRef {
  usdaUrl: string;
  assetId: string;
  oem: string;
  license: string;
}

/** Extract native NVIDIA SimReady OpenUSD references (`collections.library.simready_usd_url`) for instances in `assembly`. */
export function extractSimReadyRefs(doc: Document | null | undefined, assembly: AssemblyData): Record<string, SimReadyUsdRef> {
  const out: Record<string, SimReadyUsdRef> = {};
  if (!doc) return out;
  for (const inst of Object.values(assembly.instances)) {
    if (inst.suppressed || inst.kind !== "part" || !inst.source?.tab) continue;
    const tab = doc.tabs[inst.source.tab];
    if (tab?.kind.type !== "part_studio") continue;
    const lib = (tab.kind as { collections?: { library?: Record<string, unknown> } }).collections?.library;
    const usdaUrl = typeof lib?.simready_usd_url === "string" ? lib.simready_usd_url.trim() : "";
    if (!usdaUrl) continue;
    const meta = (lib?.meta ?? {}) as { designation?: string; source?: string };
    const cfg = (lib?.["cfg:"] ?? {}) as { vendor?: string };
    out[inst.id] = {
      usdaUrl,
      assetId: typeof lib?.simready_asset_id === "string" ? lib.simready_asset_id : (meta.designation ?? inst.name),
      oem: typeof cfg.vendor === "string" && cfg.vendor ? cfg.vendor : "NVIDIA SimReady",
      license: typeof lib?.simready_license === "string" ? lib.simready_license : "cc-by-4.0",
    };
  }
  return out;
}

/**
 * Compile a Thrivima Assembly + Simulation setup into an NVIDIA Isaac Sim / OpenUSD
 * stage (`.usda`) and spec-compliant 64-byte-aligned `.usdz` package.
 */
export function compileAssemblyToUsd(
  assembly: AssemblyData,
  partMeshes: ReadonlyMap<string, SimPartMesh>,
  rawConfig?: Partial<SimConfig> | null,
  props: readonly SimProp[] = [],
  programs: readonly SimProgram[] = [],
  options: SimCompileOptions & { solve?: AssemblySolve | null; drives?: Record<string, Drive>; simreadyRefs?: Record<string, SimReadyUsdRef> } = {},
): UsdExportOutput {
  const compiled = compileAssemblyToMjcf(assembly, partMeshes, rawConfig ?? {}, props, programs, {
    ...options,
    includeExportMeshes: false,
  });
  const cfg = compiled.config;
  const stem = usdId(options.robotName || "robot", "robot");
  const rootName = stem.charAt(0).toUpperCase() + stem.slice(1);

  const grav = cfg.gravity;
  const gMag = Math.hypot(grav[0], grav[1], grav[2]);
  const gDir: [number, number, number] = gMag > 1e-6 ? [grav[0] / gMag, grav[1] / gMag, grav[2] / gMag] : [0, 0, -1];

  const lines: string[] = [];
  lines.push(`#usda 1.0`);
  lines.push(`(`);
  lines.push(`    defaultPrim = "World"`);
  lines.push(`    doc = "Exported by Thrivima CAD & Robotics Physics Platform (OpenUSD / NVIDIA Isaac Sim)"`);
  lines.push(`    metersPerUnit = 1`);
  lines.push(`    timeCodesPerSecond = 60`);
  lines.push(`    upAxis = "Z"`);
  lines.push(`)`);
  lines.push(``);
  lines.push(`def Xform "World"`);
  lines.push(`{`);
  lines.push(`    def PhysicsScene "PhysicsScene"`);
  lines.push(`    {`);
  lines.push(`        vector3f physics:gravityDirection = (${f(gDir[0])}, ${f(gDir[1])}, ${f(gDir[2])})`);
  lines.push(`        float physics:gravityMagnitude = ${f(gMag)}`);
  lines.push(`    }`);
  lines.push(``);
  lines.push(`    def DistantLight "SunLight"`);
  lines.push(`    {`);
  lines.push(`        float inputs:intensity = 2500`);
  lines.push(`        float3 xformOp:rotateXYZ = (35, 15, 45)`);
  lines.push(`        uniform token[] xformOpOrder = ["xformOp:rotateXYZ"]`);
  lines.push(`    }`);
  lines.push(``);

  // Materials scope
  const materialDefs: string[] = [];
  const matNameForHex = new Map<string, string>();
  const ensureMaterial = (
    color: string | readonly [number, number, number] | null | undefined,
    fallbackRgba: [number, number, number, number],
  ): string => {
    const rgba = colorToRgba(color ?? undefined, fallbackRgba);
    const key = rgba.map((c) => Math.round(c * 255)).join("_");
    const existing = matNameForHex.get(key);
    if (existing) return existing;
    const mName = `Mat_${key}`;
    matNameForHex.set(key, mName);
    materialDefs.push(
      `        def Material "${mName}"`,
      `        {`,
      `            token outputs:surface.connect = </World/Looks/${mName}/Shader.outputs:surface>`,
      `            def Shader "Shader"`,
      `            {`,
      `                uniform token info:id = "UsdPreviewSurface"`,
      `                color3f inputs:diffuseColor = (${f(rgba[0])}, ${f(rgba[1])}, ${f(rgba[2])})`,
      `                float inputs:metallic = 0.15`,
      `                float inputs:roughness = 0.45`,
      `                token outputs:surface`,
      `            }`,
      `        }`,
    );
    return mName;
  };

  // Terrain or Ground Plane
  const envLines: string[] = [];
  if (cfg.terrain) {
    const td = buildTerrainThreeData(cfg.terrain);
    const meshStr = formatTriMesh(td.positions, td.indices);
    const meta = presetMetaOf(cfg.terrain.preset);
    const matName = ensureMaterial(cfg.terrain.color ?? meta.defaultColor, [0.72, 0.36, 0.23, 1]);
    envLines.push(
      `    def Mesh "Terrain" (`,
      `        prepend apiSchemas = ["PhysicsCollisionAPI", "PhysicsMeshCollisionAPI", "MaterialBindingAPI"]`,
      `    )`,
      `    {`,
      `        uniform token physics:approximation = "none"`,
      `        rel material:binding = </World/Looks/${matName}>`,
      `        int[] faceVertexCounts = ${meshStr.counts}`,
      `        int[] faceVertexIndices = ${meshStr.indicesStr}`,
      `        point3f[] points = ${meshStr.pointsStr}`,
      `    }`,
    );
  } else if (cfg.floor) {
    const matName = ensureMaterial("#383e48", [0.22, 0.24, 0.28, 1]);
    envLines.push(
      `    def Mesh "GroundPlane" (`,
      `        prepend apiSchemas = ["PhysicsCollisionAPI", "MaterialBindingAPI"]`,
      `    )`,
      `    {`,
      `        rel material:binding = </World/Looks/${matName}>`,
      `        int[] faceVertexCounts = [4]`,
      `        int[] faceVertexIndices = [0, 1, 2, 3]`,
      `        point3f[] points = [(-25, -25, 0), (25, -25, 0), (25, 25, 0), (-25, 25, 0)]`,
      `    }`,
    );
  }

  // Robot Articulation Root + Links
  const robotBodies = compiled.bodyMap.filter((b) => !b.isProp);
  const bodyWorldPose = new Map<string, { posM: [number, number, number]; quat: [number, number, number, number] }>();
  const bodyUsdPath = new Map<string, string>();
  const robotLines: string[] = [];

  robotLines.push(`    def Xform "${rootName}" (`);
  robotLines.push(`        prepend apiSchemas = ["PhysicsArticulationRootAPI"]`);
  robotLines.push(`    )`);
  robotLines.push(`    {`);

  const groundLiftM = compiled.groundOffsetM || 0;
  for (const body of robotBodies) {
    const bUsd = usdId(body.bodyName, "Link");
    const bPath = `/World/${rootName}/${bUsd}`;
    bodyUsdPath.set(body.bodyName, bPath);

    const F = body.initialFrame;
    const posM: [number, number, number] = [F[3] / 1000, F[7] / 1000, F[11] / 1000 + groundLiftM];
    const quat = quatFromM16(F);
    bodyWorldPose.set(body.bodyName, { posM, quat });

    const isFixedBase = !body.floating && !compiled.jointMap.some((j) => j.childBody === body.bodyName);
    const schemas = isFixedBase
      ? `["PhysicsRigidBodyAPI", "PhysicsMassAPI"]`
      : `["PhysicsRigidBodyAPI", "PhysicsMassAPI"]`;

    robotLines.push(`        def Xform "${bUsd}" (`);
    robotLines.push(`            prepend apiSchemas = ${schemas}`);
    robotLines.push(`        )`);
    robotLines.push(`        {`);
    if (isFixedBase) {
      robotLines.push(`            bool physics:kinematicEnabled = true`);
    }
    robotLines.push(`            double3 xformOp:translate = (${f(posM[0])}, ${f(posM[1])}, ${f(posM[2])})`);
    robotLines.push(`            quatf xformOp:orient = (${f(quat[0])}, ${f(quat[1])}, ${f(quat[2])}, ${f(quat[3])})`);
    robotLines.push(`            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`);
    robotLines.push(`            float physics:mass = ${f(Math.max(1e-4, body.mass_kg))}`);
    robotLines.push(`            point3f physics:centerOfMass = (${f(body.com_m[0])}, ${f(body.com_m[1])}, ${f(body.com_m[2])})`);

    let meshIdx = 0;
    for (const iid of body.instanceIds) {
      const simRef = options.simreadyRefs?.[iid];
      const localM = body.localTransforms[iid];
      if (simRef?.usdaUrl) {
        const refUsd = usdId(`SimReady_${++meshIdx}`, "SimReadyAsset");
        const lp: [number, number, number] = localM ? [localM[3] / 1000, localM[7] / 1000, localM[11] / 1000] : [0, 0, 0];
        const lq = localM ? quatFromM16(localM) : ([1, 0, 0, 0] as [number, number, number, number]);
        robotLines.push(`            def Xform "${refUsd}" (`);
        robotLines.push(`                prepend references = @${simRef.usdaUrl}@`);
        robotLines.push(`                customData = {`);
        robotLines.push(`                    string simreadyAssetId = "${simRef.assetId.replace(/"/g, '\\"')}"`);
        robotLines.push(`                    string oem = "${simRef.oem.replace(/"/g, '\\"')}"`);
        robotLines.push(`                    string license = "${simRef.license.replace(/"/g, '\\"')}"`);
        robotLines.push(`                }`);
        robotLines.push(`            )`);
        robotLines.push(`            {`);
        robotLines.push(`                double3 xformOp:translate = (${f(lp[0])}, ${f(lp[1])}, ${f(lp[2])})`);
        robotLines.push(`                quatf xformOp:orient = (${f(lq[0])}, ${f(lq[1])}, ${f(lq[2])}, ${f(lq[3])})`);
        robotLines.push(`                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`);
        robotLines.push(`            }`);
        continue;
      }
      const pm = partMeshes.get(iid);
      if (!pm || !pm.positions.length || !pm.indices || !pm.indices.length) continue;
      const mUsd = `Mesh_${++meshIdx}`;
      const matName = ensureMaterial(pm.color, [0.68, 0.72, 0.78, 1]);
      const tri = formatTriMesh(pm.positions, pm.indices, localM);
      robotLines.push(`            def Mesh "${mUsd}" (`);
      robotLines.push(`                prepend apiSchemas = ["PhysicsCollisionAPI", "PhysicsMeshCollisionAPI", "MaterialBindingAPI"]`);
      robotLines.push(`            )`);
      robotLines.push(`            {`);
      robotLines.push(`                uniform token physics:approximation = "convexHull"`);
      robotLines.push(`                rel material:binding = </World/Looks/${matName}>`);
      robotLines.push(`                int[] faceVertexCounts = ${tri.counts}`);
      robotLines.push(`                int[] faceVertexIndices = ${tri.indicesStr}`);
      robotLines.push(`                point3f[] points = ${tri.pointsStr}`);
      robotLines.push(`            }`);
    }

    // Cameras mounted on this link
    for (const cam of compiled.cameraMap.filter((c) => c.bodyName === body.bodyName)) {
      const cUsd = usdId(cam.mjcfName, "Camera");
      const vAperture = 24; // mm standard 35mm sensor
      const focalLength = (vAperture * 0.5) / Math.tan(((cam.fovy || 60) * Math.PI) / 360);
      const aspect = cam.resolution[0] / Math.max(1, cam.resolution[1]);
      robotLines.push(`            def Camera "${cUsd}"`);
      robotLines.push(`            {`);
      robotLines.push(`                float focalLength = ${f(focalLength)}`);
      robotLines.push(`                float horizontalAperture = ${f(vAperture * aspect)}`);
      robotLines.push(`                float verticalAperture = ${f(vAperture)}`);
      robotLines.push(`                float2 clippingRange = (0.01, 1000)`);
      robotLines.push(`                double3 xformOp:translate = (${f(cam.posMm[0] / 1000)}, ${f(cam.posMm[1] / 1000)}, ${f(cam.posMm[2] / 1000)})`);
      robotLines.push(`                quatf xformOp:orient = (${f(cam.quat[0])}, ${f(cam.quat[1])}, ${f(cam.quat[2])}, ${f(cam.quat[3])})`);
      robotLines.push(`                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`);
      robotLines.push(`            }`);
    }

    robotLines.push(`        }`);
  }

  // Joints scope
  if (compiled.jointMap.length > 0) {
    robotLines.push(`        def Scope "Joints"`);
    robotLines.push(`        {`);
    for (const j of compiled.jointMap) {
      if (!j.parentBody || !j.childBody) continue;
      const pPath = bodyUsdPath.get(j.parentBody);
      const cPath = bodyUsdPath.get(j.childBody);
      const pPose = bodyWorldPose.get(j.parentBody);
      const cPose = bodyWorldPose.get(j.childBody);
      if (!pPath || !cPath || !pPose || !cPose) continue;

      const jUsd = usdId(j.jointName, "Joint");
      // Express child origin in parent frame: localPos0 = inv(pQuat) * (cPos - pPos), localRot0 = inv(pQuat) * cQuat
      const dp: [number, number, number] = [
        cPose.posM[0] - pPose.posM[0],
        cPose.posM[1] - pPose.posM[1],
        cPose.posM[2] - pPose.posM[2],
      ];
      const invP = invQuat(pPose.quat);
      const localPos0 = rotVecByQuat(invP, dp);
      const localRot0 = mulQuat(invP, cPose.quat);

      const usdType =
        j.kind === "fixed"
          ? "PhysicsFixedJoint"
          : j.kind === "prismatic"
            ? "PhysicsPrismaticJoint"
            : "PhysicsRevoluteJoint";

      const driveAxis = j.kind === "prismatic" ? "linear" : "angular";
      const hasDrive = j.kind !== "fixed" && j.actuatorIndex >= 0;
      if (hasDrive) {
        robotLines.push(`            def ${usdType} "${jUsd}" (`);
        robotLines.push(`                prepend apiSchemas = ["PhysicsDriveAPI:${driveAxis}"]`);
        robotLines.push(`            )`);
      } else {
        robotLines.push(`            def ${usdType} "${jUsd}"`);
      }
      robotLines.push(`            {`);
      robotLines.push(`                rel physics:body0 = <${pPath}>`);
      robotLines.push(`                rel physics:body1 = <${cPath}>`);
      robotLines.push(`                point3f physics:localPos0 = (${f(localPos0[0])}, ${f(localPos0[1])}, ${f(localPos0[2])})`);
      robotLines.push(`                quatf physics:localRot0 = (${f(localRot0[0])}, ${f(localRot0[1])}, ${f(localRot0[2])}, ${f(localRot0[3])})`);
      robotLines.push(`                point3f physics:localPos1 = (0, 0, 0)`);
      robotLines.push(`                quatf physics:localRot1 = (1, 0, 0, 0)`);
      if (j.kind !== "fixed") {
        robotLines.push(`                uniform token physics:axis = "Z"`);
      }
      if (j.kind === "revolute" && j.range) {
        robotLines.push(`                float physics:lowerLimit = ${f((j.range[0] * 180) / Math.PI)}`);
        robotLines.push(`                float physics:upperLimit = ${f((j.range[1] * 180) / Math.PI)}`);
      } else if (j.kind === "prismatic" && j.range) {
        robotLines.push(`                float physics:lowerLimit = ${f(j.range[0])}`);
        robotLines.push(`                float physics:upperLimit = ${f(j.range[1])}`);
      }
      if (hasDrive) {
        const isVel = j.actuatorMode === "velocity";
        const stiff = isVel ? 0 : (j.kind === "prismatic" ? 1000 : 100);
        const damp = isVel ? 10 : (j.kind === "prismatic" ? 50 : 5);
        robotLines.push(`                uniform token drive:${driveAxis}:physics:type = "force"`);
        robotLines.push(`                float drive:${driveAxis}:physics:stiffness = ${f(stiff)}`);
        robotLines.push(`                float drive:${driveAxis}:physics:damping = ${f(damp)}`);
        robotLines.push(`                float drive:${driveAxis}:physics:maxForce = ${f(j.effort)}`);
      }
      robotLines.push(`            }`);
    }
    robotLines.push(`        }`);
  }
  robotLines.push(`    }`);

  // World cameras
  for (const cam of compiled.cameraMap.filter((c) => c.bodyName === "world")) {
    const cUsd = usdId(cam.mjcfName, "WorldCamera");
    const vAperture = 24;
    const focalLength = (vAperture * 0.5) / Math.tan(((cam.fovy || 60) * Math.PI) / 360);
    const aspect = cam.resolution[0] / Math.max(1, cam.resolution[1]);
    robotLines.push(`    def Camera "${cUsd}"`);
    robotLines.push(`    {`);
    robotLines.push(`        float focalLength = ${f(focalLength)}`);
    robotLines.push(`        float horizontalAperture = ${f(vAperture * aspect)}`);
    robotLines.push(`        float verticalAperture = ${f(vAperture)}`);
    robotLines.push(`        double3 xformOp:translate = (${f(cam.posMm[0] / 1000)}, ${f(cam.posMm[1] / 1000)}, ${f(cam.posMm[2] / 1000)})`);
    robotLines.push(`        quatf xformOp:orient = (${f(cam.quat[0])}, ${f(cam.quat[1])}, ${f(cam.quat[2])}, ${f(cam.quat[3])})`);
    robotLines.push(`        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`);
    robotLines.push(`    }`);
  }

  // Scene Props
  const propLines: string[] = [];
  if (props.length > 0) {
    propLines.push(`    def Scope "Props"`);
    propLines.push(`    {`);
    for (const p of props) {
      const pUsd = usdId(p.name, "Prop");
      const q = eulerDegToQuat(p.rot_deg);
      const specs = propGeomSpecs(p);
      const matName = ensureMaterial(p.color, [0.85, 0.48, 0.37, 1]);
      if (p.dynamic) {
        const inert = propInertial(p);
        propLines.push(`        def Xform "${pUsd}" (`);
        propLines.push(`            prepend apiSchemas = ["PhysicsRigidBodyAPI", "PhysicsMassAPI"]`);
        propLines.push(`        )`);
        propLines.push(`        {`);
        propLines.push(`            float physics:mass = ${f(inert.mass)}`);
        propLines.push(`            float3 physics:diagonalInertia = (${f(inert.diagM2[0])}, ${f(inert.diagM2[1])}, ${f(inert.diagM2[2])})`);
      } else {
        propLines.push(`        def Xform "${pUsd}"`);
        propLines.push(`        {`);
      }
      propLines.push(`            double3 xformOp:translate = (${f(p.pos[0] / 1000)}, ${f(p.pos[1] / 1000)}, ${f(p.pos[2] / 1000)})`);
      propLines.push(`            quatf xformOp:orient = (${f(q[0])}, ${f(q[1])}, ${f(q[2])}, ${f(q[3])})`);
      propLines.push(`            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]`);

      for (const sp of specs) {
        const gUsd = usdId(sp.suffix, "Geom");
        const lpos: [number, number, number] = [sp.localPosMm[0] / 1000, sp.localPosMm[1] / 1000, sp.localPosMm[2] / 1000];
        if (sp.kind === "sphere") {
          propLines.push(`            def Sphere "${gUsd}" (prepend apiSchemas = ["PhysicsCollisionAPI", "MaterialBindingAPI"])`);
          propLines.push(`            {`);
          propLines.push(`                double radius = ${f(sp.sizeMm[0] / 2000)}`);
          propLines.push(`                rel material:binding = </World/Looks/${matName}>`);
          propLines.push(`            }`);
        } else if (sp.kind === "cylinder") {
          propLines.push(`            def Cylinder "${gUsd}" (prepend apiSchemas = ["PhysicsCollisionAPI", "MaterialBindingAPI"])`);
          propLines.push(`            {`);
          propLines.push(`                uniform token axis = "Z"`);
          propLines.push(`                double radius = ${f(sp.sizeMm[0] / 2000)}`);
          propLines.push(`                double height = ${f(sp.sizeMm[2] / 1000)}`);
          propLines.push(`                rel material:binding = </World/Looks/${matName}>`);
          propLines.push(`                double3 xformOp:translate = (${f(lpos[0])}, ${f(lpos[1])}, ${f(lpos[2])})`);
          propLines.push(`                uniform token[] xformOpOrder = ["xformOp:translate"]`);
          propLines.push(`            }`);
        } else {
          propLines.push(`            def Cube "${gUsd}" (prepend apiSchemas = ["PhysicsCollisionAPI", "MaterialBindingAPI"])`);
          propLines.push(`            {`);
          propLines.push(`                double size = 1`);
          propLines.push(`                rel material:binding = </World/Looks/${matName}>`);
          propLines.push(`                double3 xformOp:translate = (${f(lpos[0])}, ${f(lpos[1])}, ${f(lpos[2])})`);
          propLines.push(`                quatf xformOp:orient = (${f(sp.localQuat[0])}, ${f(sp.localQuat[1])}, ${f(sp.localQuat[2])}, ${f(sp.localQuat[3])})`);
          propLines.push(`                float3 xformOp:scale = (${f(sp.sizeMm[0] / 1000)}, ${f(sp.sizeMm[1] / 1000)}, ${f(sp.sizeMm[2] / 1000)})`);
          propLines.push(`                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]`);
          propLines.push(`            }`);
        }
      }
      propLines.push(`        }`);
    }
    propLines.push(`    }`);
  }

  if (materialDefs.length > 0) {
    lines.push(`    def Scope "Looks"`);
    lines.push(`    {`);
    lines.push(...materialDefs);
    lines.push(`    }`);
    lines.push(``);
  }
  lines.push(...envLines);
  lines.push(``);
  lines.push(...robotLines);
  if (propLines.length > 0) {
    lines.push(``);
    lines.push(...propLines);
  }
  lines.push(`}`);
  lines.push(``);

  const usda = lines.join("\n");
  const usdz = packUsdz(`${stem}.usda`, new TextEncoder().encode(usda));

  return {
    usda,
    usdz,
    stem,
    stats: {
      links: robotBodies.length,
      joints: compiled.jointMap.length,
      cameras: compiled.cameraMap.length,
      props: props.length,
      hasTerrain: Boolean(cfg.terrain),
      usdaBytes: new TextEncoder().encode(usda).byteLength,
      usdzBytes: usdz.byteLength,
    },
  };
}

// ------------------------------------------------------------------ 64-byte-aligned uncompressed USDZ packager

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Pack one or more files into a spec-compliant `.usdz` archive:
 * uncompressed ZIP (method 0) with 64-byte aligned local file data offsets.
 */
export function packUsdz(entryName: string, entryBytes: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(entryName);
  const crc = crc32(entryBytes);
  const size = entryBytes.byteLength;

  // Local file header is 30 + nameBytes.length + extraLen; pad extraLen so data starts at a multiple of 64.
  const baseHeaderLen = 30 + nameBytes.length;
  const rem = baseHeaderLen % 64;
  const extraLen = rem === 0 ? 0 : 64 - rem;
  const localHeaderLen = baseHeaderLen + extraLen;
  const cdOffset = localHeaderLen + size;
  const cdLen = 46 + nameBytes.length;
  const eocdLen = 22;

  const out = new Uint8Array(cdOffset + cdLen + eocdLen);
  const view = new DataView(out.buffer);

  // Local File Header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true); // version needed
  view.setUint16(6, 0, true); // flags
  view.setUint16(8, 0, true); // compression: STORE (0)
  view.setUint16(10, 0, true); // mod time
  view.setUint16(12, 0, true); // mod date
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, extraLen, true);
  out.set(nameBytes, 30);
  // extra padding bytes remain 0 (valid per USDZ spec)
  out.set(entryBytes, localHeaderLen);

  // Central Directory Entry
  let p = cdOffset;
  view.setUint32(p, 0x02014b50, true);
  view.setUint16(p + 4, 20, true);
  view.setUint16(p + 6, 20, true);
  view.setUint16(p + 8, 0, true);
  view.setUint16(p + 10, 0, true);
  view.setUint16(p + 12, 0, true);
  view.setUint16(p + 14, 0, true);
  view.setUint32(p + 16, crc, true);
  view.setUint32(p + 20, size, true);
  view.setUint32(p + 24, size, true);
  view.setUint16(p + 28, nameBytes.length, true);
  view.setUint16(p + 30, 0, true); // extra
  view.setUint16(p + 32, 0, true); // comment
  view.setUint16(p + 34, 0, true); // disk start
  view.setUint16(p + 36, 0, true); // internal attr
  view.setUint32(p + 38, 0, true); // external attr
  view.setUint32(p + 42, 0, true); // local header offset
  out.set(nameBytes, p + 46);

  // End of Central Directory
  p += cdLen;
  view.setUint32(p, 0x06054b50, true);
  view.setUint16(p + 4, 0, true);
  view.setUint16(p + 6, 0, true);
  view.setUint16(p + 8, 1, true);
  view.setUint16(p + 10, 1, true);
  view.setUint32(p + 12, cdLen, true);
  view.setUint32(p + 16, cdOffset, true);
  view.setUint16(p + 20, 0, true);

  return out;
}
