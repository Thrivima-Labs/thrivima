import { describe, expect, it } from "vitest";
import { IDENT, type AssemblyData, type AssemblySolve, type M16 } from "./assembly";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import type { Drive } from "./library/drivetrain/kinematics";
import {
  buildLinkFeedback,
  collectSimFeedbackForDoc,
  compileAssemblyToMjcf,
  computeConvexHull3D,
  computeMeshInertia,
  computeSimCadHash,
  downsampleTelemetry,
  evalProgram,
  readSimTab,
  sanitizeInertia,
  SIM_COLLECTIONS,
  SIM_MAX_TELEMETRY_SAMPLES,
  SIM_MIN_INERTIA_KG_M2,
  SIM_MIN_MASS_KG,
  symEigen3,
  writeBinaryStl,
  writeScenePropsThreeData,
  type SimPartMesh,
  type SimProgram,
  type SimProp,
} from "./sim";
import { describeFeaItem, FEA_COLLECTION, feaSetupOf } from "./fea";
import { SIM_TOOL_NAMES, type SimRunOutput, type SimRunner } from "./simTools";
import type { BodyView, Document, Op, RegenView } from "./types";

// ------------------------------------------------------------------ geometry fixtures

/** Closed outward-facing box mesh spanning [x0..x1] × [y0..y1] × [z0..z1] in mm (12 triangles). */
function closedBoxMesh(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    // -Z (bottom)
    0, 2, 1, 0, 3, 2,
    // +Z (top)
    4, 5, 6, 4, 6, 7,
    // -Y (front)
    0, 1, 5, 0, 5, 4,
    // +Y (back)
    3, 7, 6, 3, 6, 2,
    // -X (left)
    0, 4, 7, 0, 7, 3,
    // +X (right)
    1, 2, 6, 1, 6, 5,
  ]);
  return { positions, indices };
}

const translateM = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

/** Fixed 2-DOF robot arm: Base (fixed) --[Shoulder revolute ±90°]--> UpperArm --[Elbow revolute -120..120°]--> Forearm. */
function twoDofArmFixture() {
  const assembly: AssemblyData = {
    instances: {
      base: {
        id: "base", name: "Base", kind: "part",
        source: { document: "d1", tab: "ps1", part: "p_base" },
        transform: [...IDENT], fixed: true, suppressed: false, hidden: false,
      },
      upper: {
        id: "upper", name: "Upper Arm", kind: "part",
        source: { document: "d1", tab: "ps1", part: "p_upper" },
        transform: translateM(0, 0, 100), fixed: false, suppressed: false, hidden: false,
      },
      forearm: {
        id: "forearm", name: "Forearm", kind: "part",
        source: { document: "d1", tab: "ps1", part: "p_fore" },
        transform: translateM(0, 0, 300), fixed: false, suppressed: false, hidden: false,
      },
    },
    connectors: {
      c_base_top: { id: "c_base_top", instance: "base", origin: [0, 0, 100], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      c_upper_bot: { id: "c_upper_bot", instance: "upper", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      c_upper_top: { id: "c_upper_top", instance: "upper", origin: [0, 0, 200], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      c_fore_bot: { id: "c_fore_bot", instance: "forearm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
    },
    mates: {
      m_shoulder: {
        id: "m_shoulder", name: "Shoulder", kind: "revolute",
        a: "c_base_top", b: "c_upper_bot",
        offset: [0, 0, 0], angle_offset: 0, flip: false,
        limits: [{ dof: "rz", min: -90, max: 90 }], suppressed: false,
      },
      m_elbow: {
        id: "m_elbow", name: "Elbow", kind: "revolute",
        a: "c_upper_top", b: "c_fore_bot",
        offset: [0, 0, 0], angle_offset: 0, flip: false,
        limits: [{ dof: "rz", min: -120, max: 120 }], suppressed: false,
      },
    },
    relations: {},
    explode_steps: {},
    groups: {},
    path_drives: {},
  };

  const baseMesh = closedBoxMesh(-50, -50, 0, 50, 50, 100);
  const upperMesh = closedBoxMesh(-20, -20, 0, 20, 20, 200);
  const foreMesh = closedBoxMesh(-15, -15, 0, 15, 15, 180);

  const partMeshes = new Map<string, SimPartMesh>([
    ["base", { ...baseMesh, color: "#4a5568", density: 2.7, name: "Base" }],
    ["upper", { ...upperMesh, color: "#e07a5f", density: 1.24, name: "Upper Arm" }],
    ["forearm", { ...foreMesh, color: "#3d85c6", density: 1.24, name: "Forearm" }],
  ]);

  return { assembly, partMeshes };
}

/** Floating-base 4-wheel rover fixture (chassis + 4 continuous wheel mates, wheels extending to z = -40 mm). */
function fourWheelRoverFixture() {
  const wheelPos: [string, string, number, number][] = [
    ["w_fl", "FL Wheel", 120, 110],
    ["w_fr", "FR Wheel", 120, -110],
    ["w_rl", "RL Wheel", -120, 110],
    ["w_rr", "RR Wheel", -120, -110],
  ];
  const instances: AssemblyData["instances"] = {
    chassis: {
      id: "chassis", name: "Chassis", kind: "part",
      source: { document: "d1", tab: "ps1", part: "p_chassis" },
      transform: [...IDENT], fixed: false, suppressed: false, hidden: false,
    },
  };
  const connectors: AssemblyData["connectors"] = {};
  const mates: AssemblyData["mates"] = {};
  const partMeshes = new Map<string, SimPartMesh>([
    ["chassis", { ...closedBoxMesh(-150, -90, 0, 150, 90, 60), color: "#2d3748", density: 2.7, name: "Chassis" }],
  ]);

  for (const [wid, wname, x, y] of wheelPos) {
    instances[wid] = {
      id: wid, name: wname, kind: "part",
      source: { document: "d1", tab: "ps1", part: "p_wheel" },
      transform: translateM(x, y, 0), fixed: false, suppressed: false, hidden: false,
    };
    connectors[`c_ch_${wid}`] = { id: `c_ch_${wid}`, instance: "chassis", origin: [x, y, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] };
    connectors[`c_${wid}`] = { id: `c_${wid}`, instance: wid, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] };
    mates[`m_${wid}`] = {
      id: `m_${wid}`, name: wname, kind: "revolute",
      a: `c_ch_${wid}`, b: `c_${wid}`,
      offset: [0, 0, 0], angle_offset: 0, flip: false,
      limits: [], suppressed: false,
    };
    // Wheel extends from z = -40 mm to z = +40 mm (radius 40 mm -> lowest point is -0.04 m!).
    partMeshes.set(wid, { ...closedBoxMesh(-40, -15, -40, 40, 15, 40), color: "#1a202c", density: 1.15, name: wname });
  }

  const drive: Drive = {
    id: "drv1",
    name: "4WD Skid",
    kind: "differential",
    base: "chassis",
    wheels: wheelPos.map(([wid, wname]) => ({
      name: wname,
      instance: wid,
      mate: `m_${wid}`,
      radius: 40,
      motor: { no_load_rpm: 120, stall_torque: 2.5 },
    })),
  };

  const assembly: AssemblyData = {
    instances,
    connectors,
    mates,
    relations: {},
    explode_steps: {},
    groups: {},
    path_drives: {},
  };

  return { assembly, partMeshes, drive };
}

// ------------------------------------------------------------------ 1. evalProgram tests

describe("evalProgram", () => {
  it("evaluates constant programs in SI and converts friendly deg/mm units", () => {
    const siConst: SimProgram = { id: "p1", name: "J1", joint: "j1", mode: "position", constant: 1.25 };
    expect(evalProgram(siConst, 0)).toBeCloseTo(1.25);
    expect(evalProgram(siConst, 5)).toBeCloseTo(1.25);

    const degConst: SimProgram = { id: "p2", name: "J2", joint: "j2", mode: "position", unit: "deg", constant: 90 };
    expect(evalProgram(degConst, 1)).toBeCloseTo(Math.PI / 2, 10);

    const mmConst: SimProgram = { id: "p3", name: "Slide", joint: "j3", mode: "position", unit: "mm", constant: 50 };
    expect(evalProgram(mmConst, 2)).toBeCloseTo(0.05, 10);
  });

  it("interpolates keyframes piecewise-linearly, sorts defensively, and clamps endpoints", () => {
    const prog: SimProgram = {
      id: "pk", name: "Arm sweep", joint: "m_shoulder", mode: "position", unit: "deg",
      // Intentionally unsorted to verify defensive sorting
      keyframes: [
        { t: 3, value: 90 },
        { t: 1, value: 0 },
        { t: 2, value: 45 },
      ],
    };
    // Hold first value before t[0]
    expect(evalProgram(prog, 0)).toBeCloseTo(0, 10);
    expect(evalProgram(prog, 0.5)).toBeCloseTo(0, 10);
    // Linear interpolation between t=1 (0°) and t=2 (45°)
    expect(evalProgram(prog, 1.5)).toBeCloseTo((22.5 * Math.PI) / 180, 10);
    // Linear interpolation between t=2 (45°) and t=3 (90°)
    expect(evalProgram(prog, 2.5)).toBeCloseTo((67.5 * Math.PI) / 180, 10);
    // Hold last value after t[last]
    expect(evalProgram(prog, 3)).toBeCloseTo(Math.PI / 2, 10);
    expect(evalProgram(prog, 10)).toBeCloseTo(Math.PI / 2, 10);
  });

  it("evaluates sine waveforms with offset, phase_deg, and unit scaling", () => {
    const prog: SimProgram = {
      id: "ps", name: "Wave", joint: "m_elbow", mode: "position", unit: "deg",
      sine: { amp: 30, freq_hz: 0.5, offset: 15, phase_deg: 90 },
    };
    // t = 0: 15 + 30 * sin(90°) = 45°
    expect(evalProgram(prog, 0)).toBeCloseTo((45 * Math.PI) / 180, 10);
    // t = 0.5 s (quarter cycle at 0.5 Hz = +90° -> sin(180°) = 0): 15°
    expect(evalProgram(prog, 0.5)).toBeCloseTo((15 * Math.PI) / 180, 10);
    // t = 1.0 s (half cycle -> sin(270°) = -1): -15°
    expect(evalProgram(prog, 1.0)).toBeCloseTo((-15 * Math.PI) / 180, 10);
  });
});

// ------------------------------------------------------------------ 2. computeMeshInertia & binary STL tests

describe("computeMeshInertia & writeBinaryStl", () => {
  it("computes exact volume, COM, and inertia tensor on a closed 100×60×40 mm box", () => {
    const { positions, indices } = closedBoxMesh(0, 0, 0, 100, 60, 40);
    const res = computeMeshInertia(positions, indices, 2.0); // 2.0 g/cm³
    // Volume = 240,000 mm³ = 240 cm³ -> mass = 0.48 kg
    expect(res.volume_mm3).toBeCloseTo(240_000, 2);
    expect(res.mass).toBeCloseTo(0.48, 6);
    expect(res.com[0]).toBeCloseTo(0.05, 6);
    expect(res.com[1]).toBeCloseTo(0.03, 6);
    expect(res.com[2]).toBeCloseTo(0.02, 6);
    expect(res.openMesh).toBe(false);
    expect(res.clamped).toBe(false);
    // Analytical solid box inertia: Ixx = m*(ly²+lz²)/12, Iyy = m*(lx²+lz²)/12, Izz = m*(lx²+ly²)/12
    const m = 0.48, lx = 0.1, ly = 0.06, lz = 0.04;
    expect(res.fullinertia[0]).toBeCloseTo((m * (ly * ly + lz * lz)) / 12, 8);
    expect(res.fullinertia[1]).toBeCloseTo((m * (lx * lx + lz * lz)) / 12, 8);
    expect(res.fullinertia[2]).toBeCloseTo((m * (lx * lx + ly * ly)) / 12, 8);
    expect(Math.abs(res.fullinertia[3])).toBeLessThan(1e-10);
    expect(Math.abs(res.fullinertia[4])).toBeLessThan(1e-10);
    expect(Math.abs(res.fullinertia[5])).toBeLessThan(1e-10);
  });

  it("clamps empty, flat, and ultra-tiny meshes to MuJoCo-safe positive-definite inertia", () => {
    // 1. Empty mesh
    const empty = computeMeshInertia([], [], 1.24);
    expect(empty.mass).toBeGreaterThanOrEqual(SIM_MIN_MASS_KG);
    expect(empty.principal[0]).toBeGreaterThanOrEqual(SIM_MIN_INERTIA_KG_M2);
    expect(empty.clamped).toBe(true);

    // 2. Flat 2D sheet (zero volume!)
    const flat = computeMeshInertia([0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0], [0, 1, 2, 0, 2, 3], 1.24);
    expect(flat.mass).toBeGreaterThanOrEqual(SIM_MIN_MASS_KG);
    expect(flat.principal[0]).toBeGreaterThanOrEqual(SIM_MIN_INERTIA_KG_M2);
    expect(flat.principal[0] + flat.principal[1]).toBeGreaterThanOrEqual(flat.principal[2]);
    expect(flat.clamped).toBe(true);

    // 3. Microscopic 0.1 mm cube (mass ~1e-9 kg, inertia ~1e-18 kg·m²)
    const tinyBox = closedBoxMesh(0, 0, 0, 0.1, 0.1, 0.1);
    const tiny = computeMeshInertia(tinyBox.positions, tinyBox.indices, 1.24);
    expect(tiny.mass).toBeGreaterThanOrEqual(SIM_MIN_MASS_KG);
    expect(tiny.principal[0]).toBeGreaterThanOrEqual(SIM_MIN_INERTIA_KG_M2);
    expect(tiny.clamped).toBe(true);

    // 4. Triangle-inequality violation repaired by sanitizeInertia
    const bad = sanitizeInertia(0.5, [0.001, 0, 0, 0, 0.001, 0, 0, 0, 0.5]);
    expect(bad.clamped).toBe(true);
    const eig = symEigen3(bad.inertia).values;
    expect(eig[0]).toBeGreaterThanOrEqual(SIM_MIN_INERTIA_KG_M2);
    expect(eig[0] + eig[1]).toBeGreaterThanOrEqual(eig[2]);
  });

  it("writes valid binary STL with exact byte size 84 + 50 * triangles and metre scaling", () => {
    const { positions, indices } = closedBoxMesh(0, 0, 0, 100, 200, 300);
    const stl = writeBinaryStl(positions, indices, 0.001);
    expect(stl.byteLength).toBe(84 + 12 * 50);
    const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(dv.getUint32(80, true)).toBe(12);
    // Verify vertex coordinates are scaled to metres (max coordinate <= 0.3001 m)
    let maxCoord = 0;
    for (let t = 0; t < 12; t++) {
      const base = 84 + t * 50 + 12; // skip normal
      for (let v = 0; v < 9; v++) {
        maxCoord = Math.max(maxCoord, Math.abs(dv.getFloat32(base + v * 4, true)));
      }
    }
    expect(maxCoord).toBeCloseTo(0.3, 5);
  });
});

// ------------------------------------------------------------------ 3. compileAssemblyToMjcf tests

describe("compileAssemblyToMjcf", () => {
  it("compiles a fixed 2-DOF robot arm with hinges, limits, fullinertia, actuators, props, sensors & binary STLs", () => {
    const { assembly, partMeshes } = twoDofArmFixture();
    const props: SimProp[] = [
      { id: "pr_cube", name: "Payload Cube", shape: "box", size: [40, 40, 40], pos: [180, 0, 770], dynamic: true, mass_kg: 0.3, color: "#e07a5f" },
      { id: "pr_table", name: "Work Table", shape: "table", size: [600, 400, 750], pos: [200, 0, 0], dynamic: false, color: "#8d7b68" },
      { id: "pr_ramp", name: "Incline Ramp", shape: "ramp", size: [400, 200, 100], pos: [-300, 0, 0], dynamic: false, color: "#7a9e7e" },
    ];
    const programs: SimProgram[] = [
      { id: "pg1", name: "Shoulder Move", joint: "m_shoulder", mode: "position", unit: "deg", kp: 60, force_limit: 18, keyframes: [{ t: 0, value: 0 }, { t: 2, value: 45 }] },
      { id: "pg2", name: "Elbow Torque", joint: "Elbow", mode: "torque", unit: "nm", force_limit: 8, constant: 1.5 },
    ];

    const out = compileAssemblyToMjcf(assembly, partMeshes, {
      assembly_tab: "asm1",
      gravity: [0, 0, -9.81],
      timestep: 0.002,
      iterations: 60,
      floating_base: false,
      floor: true,
      joint_damping: 0.3,
      joint_armature: 0.02,
      collision_mode: "auto",
      duration: 3.0,
    }, props, programs, { robotName: "TwoDofArm" });

    // Robot links, joints, props, and binary STL assets
    expect(out.hasMobileDrive).toBe(false);
    expect(out.config.floating_base).toBe(false);
    expect(out.groundOffsetM).toBe(0);
    expect(out.bodyMap.filter((b) => !b.isProp)).toHaveLength(3);
    expect(out.bodyMap.filter((b) => b.isProp)).toHaveLength(3);
    expect(out.jointMap).toHaveLength(2);
    expect(out.propMap).toHaveLength(3);
    expect(out.meshes).toHaveLength(3);
    for (const m of out.meshes) {
      expect(m.triangles).toBe(12);
      expect(m.data.byteLength).toBe(84 + 12 * 50);
      expect(out.meshFiles[m.filename]).toBe(m.data);
    }

    // Robot XML checks: hinges, limits, explicit fullinertia, options, actuators, sensors, no freejoint on fixed base
    expect(out.robotXml).toContain('<option timestep="0.002" iterations="60" gravity="0 0 -9.81"/>');
    expect(out.robotXml).toContain('<joint damping="0.3" armature="0.02"/>');
    expect(out.robotXml).not.toContain("<freejoint");
    expect(out.robotXml).toContain('type="hinge" axis="0 0 1" limited="true"');
    expect(out.robotXml).toContain('actuatorfrcrange="-18 18"');
    expect(out.robotXml).toContain("fullinertia=");
    expect(out.robotXml).toContain('<position name="shoulder_act" joint="shoulder" kp="60"');
    expect(out.robotXml).toContain('<motor name="elbow_act" joint="elbow" gear="1" ctrlrange="-8 8" forcerange="-8 8"/>');
    expect(out.robotXml).toContain("<sensor>");
    expect(out.robotXml).toContain('<jointpos name="shoulder_pos" joint="shoulder"/>');
    expect(out.robotXml).toContain('<actuatorfrc name="shoulder_act_frc" actuator="shoulder_act"/>');
    expect(out.robotXml).toContain('<subtreecom name="base_com" body="base"/>');

    // Scene XML checks: includes robot.xml, floor, dynamic prop freejoint + inertial, table (top + 4 legs), tilted ramp
    expect(out.sceneXml).toContain('<include file="robot.xml"/>');
    expect(out.sceneXml).toContain('name="floor" type="plane"');
    expect(out.sceneXml).toContain('name="prop_payload_cube_free"');
    expect(out.sceneXml).toContain('mass="0.3" diaginertia=');
    // Table has tabletop + 4 legs
    expect(out.sceneXml).toContain('name="prop_work_table_top"');
    expect(out.sceneXml).toContain('name="prop_work_table_leg_fl"');
    expect(out.sceneXml).toContain('name="prop_work_table_leg_fr"');
    expect(out.sceneXml).toContain('name="prop_work_table_leg_bl"');
    expect(out.sceneXml).toContain('name="prop_work_table_leg_br"');
    // Ramp has tilted box slope geom with non-identity quaternion
    expect(out.sceneXml).toContain('name="prop_incline_ramp_slope"');
    expect(out.sceneXml).toMatch(/name="prop_incline_ramp_slope"[^>]*quat="/);
    // Keyframe is placed on sceneXml / runnableXml with exact nq (2 hinges + 7 dynamic prop freejoint = 9!)
    expect(out.robotXml).not.toContain("<keyframe>");
    const keyMatch = /<key name="assembly" qpos="([^"]+)"/.exec(out.sceneXml);
    expect(keyMatch).not.toBeNull();
    expect(keyMatch![1].split(" ")).toHaveLength(2 + 7);
    expect(out.runnableXml).toContain('<key name="assembly"');
    expect(out.runnableXml).not.toContain("<include");
    expect(out.checks.every((c) => c.ok)).toBe(true);

    // Three.js / viewRender prop geometry helper matches table (5 geoms) and ramp (1 tilted geom)
    const threeProps = writeScenePropsThreeData(props);
    expect(threeProps).toHaveLength(3);
    const tableRender = threeProps.find((p) => p.propId === "pr_table")!;
    expect(tableRender.geoms).toHaveLength(5);
    // Tabletop top surface must be at local z = 750 mm!
    const topPos = tableRender.geoms[0].positions;
    let maxZ = -Infinity;
    for (let i = 2; i < topPos.length; i += 3) maxZ = Math.max(maxZ, topPos[i]);
    expect(maxZ).toBeCloseTo(750, 3);
    // Ramp top surface must reach from (-200, z=0) to (+200, z=100)
    const rampRender = threeProps.find((p) => p.propId === "pr_ramp")!;
    expect(rampRender.geoms).toHaveLength(1);
    let rampMaxZ = -Infinity;
    for (let i = 2; i < rampRender.geoms[0].positions.length; i += 3) rampMaxZ = Math.max(rampMaxZ, rampRender.geoms[0].positions[i]);
    expect(rampMaxZ).toBeCloseTo(100, 3);
  });

  it("compiles a floating-base 4-wheel rover with freejoint, ground offset, and wheel velocity actuators", () => {
    const { assembly, partMeshes, drive } = fourWheelRoverFixture();
    // Omit floating_base to confirm auto-detection from mobile drive!
    const out = compileAssemblyToMjcf(assembly, partMeshes, {
      assembly_tab: "asm_rover",
      floor: true,
    }, [], [], { robotName: "Rover4WD", drives: [drive] });

    expect(out.hasMobileDrive).toBe(true);
    expect(out.config.floating_base).toBe(true);
    // Lowest wheel vertex was z = -40 mm -> groundOffsetM must lift root by +0.04 m!
    expect(out.groundOffsetM).toBeCloseTo(0.04, 6);
    expect(out.robotXml).toContain('<body name="chassis" pos="0 0 0.04">');
    expect(out.robotXml).toContain('<freejoint name="chassis_free"/>');

    // All 4 wheels become continuous hinges with <velocity> actuators carrying motor specs
    expect(out.jointMap).toHaveLength(4);
    for (const j of out.jointMap) {
      expect(j.kind).toBe("continuous");
      expect(j.actuatorMode).toBe("velocity");
      expect(j.effort).toBeCloseTo(2.5, 6);
      expect(j.velocity).toBeCloseTo((120 * 2 * Math.PI) / 60, 5);
    }
    expect((out.robotXml.match(/<velocity /g) ?? []).length).toBe(4);
    expect(out.robotXml).toContain('<text name="drive_type" data="differential"/>');

    // Keyframe qpos length = 7 (freejoint) + 4 (wheels) = 11, with z = 0.04
    const keyMatch = /<key name="assembly" qpos="([^"]+)"/.exec(out.robotXml);
    expect(keyMatch).not.toBeNull();
    const qpos = keyMatch![1].split(" ").map(Number);
    expect(qpos).toHaveLength(11);
    expect(qpos[2]).toBeCloseTo(0.04, 6);
    expect(qpos[3]).toBeCloseTo(1, 6); // qw = 1
  });

  it("handles box collision mode, analytical box-only parts, and multiple disconnected roots", () => {
    const { assembly } = twoDofArmFixture();
    // Add an unmated, unfixed loose part as a second disconnected root
    assembly.instances.loose = {
      id: "loose", name: "Loose Block", kind: "part",
      source: { document: "d1", tab: "ps1", part: "p_loose" },
      transform: translateM(250, 0, 50), fixed: false, suppressed: false, hidden: false,
    };
    const boxOnly = new Map<string, SimPartMesh>([
      ["base", { positions: [], box: { min: [-50, -50, 0], max: [50, 50, 100] }, density: 2.7 }],
      ["upper", { positions: [], box: { min: [-20, -20, 0], max: [20, 20, 200] }, density: 1.24 }],
      ["forearm", { positions: [], box: { min: [-15, -15, 0], max: [15, 15, 180] }, density: 1.24 }],
      ["loose", { positions: [], box: { min: [-25, -25, -25], max: [25, 25, 25] }, density: 1.0 }],
    ]);
    const out = compileAssemblyToMjcf(assembly, boxOnly, { collision_mode: "auto", floating_base: false });
    expect(out.meshes).toHaveLength(0);
    expect(out.robotXml).toContain('type="box"');
    // Fixed arm base has no freejoint, while loose disconnected block gets its own freejoint!
    expect(out.robotXml).not.toContain('name="base_free"');
    expect(out.robotXml).toContain('<freejoint name="loose_block_free"/>');
  });
});

// ------------------------------------------------------------------ 4. simTools end-to-end tests

function applyOp(doc: Document, op: Op): Document {
  if (op.op === "batch") return op.ops.reduce(applyOp, doc);
  if (op.op === "create_tab") return { ...doc, tabs: { ...doc.tabs, [op.tab.id]: op.tab } };
  if (op.op === "delete_tab") {
    const tabs = { ...doc.tabs };
    delete tabs[op.tab];
    return { ...doc, tabs };
  }
  if (op.op === "set_variable") {
    const t = doc.tabs[op.tab];
    if (!t || t.kind.type !== "part_studio") throw new Error(`Tab ${op.tab} is not a part_studio`);
    const variables = { ...t.kind.variables };
    if (op.expr === null) delete variables[op.name];
    else variables[op.name] = op.expr;
    return { ...doc, tabs: { ...doc.tabs, [op.tab]: { ...t, kind: { ...t.kind, variables } } } };
  }
  if (op.op === "set_doc_variable") {
    const variables = { ...(doc.variables ?? {}) };
    if (op.expr === null) delete variables[op.name];
    else variables[op.name] = op.expr;
    return { ...doc, variables };
  }
  if (op.op === "set_entry") {
    const t = doc.tabs[op.tab];
    if (!t || (t.kind.type !== "part_studio" && !("collections" in t.kind))) throw new Error(`Tab ${op.tab} has no collections`);
    const existingCols = "collections" in t.kind ? (t.kind.collections ?? {}) : {};
    const collections = { ...existingCols };
    const col = { ...(collections[op.collection] ?? {}) };
    if (op.value === null) delete col[op.id];
    else col[op.id] = op.value;
    collections[op.collection] = col;
    return { ...doc, tabs: { ...doc.tabs, [op.tab]: { ...t, kind: { ...t.kind, collections } as typeof t.kind } } };
  }
  return doc;
}

function createSimTestHost(opts: {
  withRunner?: boolean;
  physicsCoupledRunner?: boolean;
  forceDivergeWhen?: (input: Parameters<SimRunner["run"]>[0]) => boolean;
} = {}) {
  const { assembly } = twoDofArmFixture();
  const baseMesh = closedBoxMesh(-50, -50, 0, 50, 50, 100);
  const foreMesh = closedBoxMesh(-15, -15, 0, 15, 15, 180);

  let working: Document = {
    id: "d1",
    name: "Robot Doc",
    units: "mm",
    variables: { payload_scale: "1" },
    tabs: {
      ps1: {
        id: "ps1", name: "Arm Parts", order: "a",
        kind: {
          type: "part_studio", variables: { arm_len: "200 mm" }, features: {},
          collections: {
            parts: {
              p_base: { name: "Base", material: "Aluminum 6061" },
              p_upper: { name: "Upper Arm", material: "PLA" },
              p_fore: { name: "Forearm", material: "PLA" },
            },
          },
        },
      },
      asm1: {
        id: "asm1", name: "Robot Arm", order: "b",
        kind: {
          type: "assembly",
          collections: {
            instances: assembly.instances as unknown as Record<string, unknown>,
            connectors: assembly.connectors as unknown as Record<string, unknown>,
            mates: assembly.mates as unknown as Record<string, unknown>,
            relations: {},
            explode_steps: {},
            groups: {},
            path_drives: {},
          },
        },
      },
    },
  };

  let idSeq = 0;
  let lastRunInput: Parameters<SimRunner["run"]>[0] | null = null;
  let lastRenderInput: Parameters<NonNullable<SimRunner["renderView"]>>[0] | null = null;
  const ops: Op[] = [];

  // Mock assembly solver that tracks driven joint angles cleanly
  const currentAngles: Record<string, number> = { m_shoulder: 0, m_elbow: 0 };
  const makeSolve = (angles: Record<string, number>): AssemblySolve => ({
    status: "under_constrained",
    dof: 2,
    transforms: {
      base: [...IDENT],
      upper: translateM(angles.m_shoulder ?? 0, 0, 100),
      forearm: translateM((angles.m_shoulder ?? 0) + (angles.m_elbow ?? 0), 0, 300),
    },
    mates: [
      { id: "m_shoulder", status: "ok", values: [{ dof: "rz", value: angles.m_shoulder ?? 0 }] },
      { id: "m_elbow", status: "ok", values: [{ dof: "rz", value: angles.m_elbow ?? 0 }] },
    ],
  });

  const mockRunner: SimRunner = {
    async run(input): Promise<SimRunOutput> {
      lastRunInput = input;
      // Return 200 samples to verify run_physics_sim downsamples to <= 120 samples!
      const n = 200;
      const t = Array.from({ length: n }, (_, i) => (i / (n - 1)) * input.duration);
      const diverged = Boolean(opts.forceDivergeWhen?.(input));

      let shoulderTorque = 4.2;
      let elbowTorque = 1.8;
      if (opts.physicsCoupledRunner) {
        const upperMass = input.bodyMap.find((b) => b.bodyName === "upper_arm")?.mass_kg ?? 0.1;
        const foreMass = input.bodyMap.find((b) => b.bodyName === "forearm")?.mass_kg ?? 0.05;
        shoulderTorque = Number((upperMass * 18 + foreMass * 35).toFixed(4));
        elbowTorque = Number((foreMass * 22).toFixed(4));
      }

      return {
        duration: input.duration,
        steps: Math.round(input.duration / input.config.timestep),
        diverged,
        ...(diverged ? { diagnostic: "Numerical divergence detected in mock runner" } : {}),
        joint_peaks: [
          { joint: "Shoulder", mode: "position", peak_torque: shoulderTorque, peak_speed: 1.5, min_pos: 0, max_pos: 45, rated_effort: 18, saturated: shoulderTorque >= 18 },
          { joint: "Elbow", mode: "position", peak_torque: elbowTorque, peak_speed: 0.9, min_pos: -10, max_pos: 25, rated_effort: 10, saturated: elbowTorque >= 10 },
        ],
        contacts: [
          { geom_a: "forearm_geom", geom_b: "prop_payload_cube_geom", count: 42, peak_force_n: 12.5, first_t: 1.2, last_t: 2.0 },
        ],
        prop_displacements: [
          { prop: "Payload Cube", start_mm: [180, 0, 770], end_mm: [240, 10, 770], delta_mm: [60, 10, 0], max_z_mm: 775 },
        ],
        stability: { max_base_tilt_deg: 0, tipped_over: false, min_com_z_mm: 165, final_com_mm: [42, 0, 178] },
        // Include tiny overshoot on Shoulder (90.02° vs 90° limit) to verify apply_sim_pose clamping!
        final_joints: { Shoulder: 90.02, Elbow: -35 },
        telemetry: {
          t,
          joints: {
            Shoulder: { pos: t.map((x) => x * 20), torque: t.map(() => shoulderTorque / 2) },
          },
          total_contact_force_n: t.map(() => 5),
          com_z_mm: t.map(() => 170),
        },
        frames: [
          { t: 0, bodies: { base: [0, 0, 0, 1, 0, 0, 0] } },
          { t: input.duration, bodies: { base: [0, 0, 0, 1, 0, 0, 0] } },
        ],
      };
    },
    async renderView(input) {
      lastRenderInput = input;
      return { pngBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", width: 640, height: 480 };
    },
  };

  const host: DocHost = {
    doc: () => working,
    async apply(op) {
      working = applyOp(working, op);
      ops.push(op);
      return { ok: true };
    },
    async regenTab(tab): Promise<RegenView | null> {
      if (tab !== "ps1") return null;
      const ps = working.tabs.ps1?.kind;
      const rawLen = ps?.type === "part_studio" ? Number.parseFloat(ps.variables.arm_len ?? "200") : 200;
      const armLen = Number.isFinite(rawLen) && rawLen > 10 ? rawLen : 200;
      const upperMesh = closedBoxMesh(-20, -20, 0, 20, 20, armLen);
      const bodies: BodyView[] = [
        {
          id: "p_base", name: "Base",
          faces: [{ ref: "face:p_base.end", type: "plane", area: 10000, origin: [0, 0, 100], normal: [0, 0, 1] }],
          edges: [], bbox: { min: [-50, -50, 0], max: [50, 50, 100] }, mesh: baseMesh,
        },
        {
          id: "p_upper", name: "Upper Arm",
          faces: [
            { ref: "face:p_upper.start", type: "plane", area: 1600, origin: [0, 0, 0], normal: [0, 0, -1] },
            { ref: "face:p_upper.end", type: "plane", area: 1600, origin: [0, 0, armLen], normal: [0, 0, 1] },
          ],
          edges: [], bbox: { min: [-20, -20, 0], max: [20, 20, armLen] }, mesh: upperMesh,
        },
        {
          id: "p_fore", name: "Forearm",
          faces: [
            { ref: "face:p_fore.start", type: "plane", area: 900, origin: [0, 0, 0], normal: [0, 0, -1] },
            { ref: "face:p_fore.end", type: "plane", area: 900, origin: [0, 0, 180], normal: [0, 0, 1] },
          ],
          edges: [], bbox: { min: [-15, -15, 0], max: [15, 15, 180] }, mesh: foreMesh,
        },
      ];
      return { bodies, features: {} };
    },
    orderKeyBetween: (a, b) => (a ? `${a}m` : b ? "a" : "m"),
    newId: (prefix) => `${prefix}_${++idSeq}`,
    assembly: {
      solve: () => makeSolve(currentAngles),
      animate: (_asm, mate, value) => {
        currentAngles[mate] = value;
        return makeSolve(currentAngles);
      },
      drive: (_asm, drives) => {
        for (const d of drives) currentAngles[d.mate] = d.value;
        return makeSolve(currentAngles);
      },
    },
    ...(opts.withRunner !== false ? { simRunner: mockRunner } : {}),
  };

  const engine = createDocEngine(host);
  const tools = engine.tools();
  const run = (name: string, args: unknown): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`Tool ${name} not registered`);
    return runTool(host, tool, args);
  };

  return {
    host,
    tools,
    run,
    ops,
    getDoc: () => working,
    getLastRunInput: () => lastRunInput,
    getLastRenderInput: () => lastRenderInput,
    currentAngles,
  };
}

describe("simTools", () => {
  it("registers all the sim tools and supports create_tab with type sim", async () => {
    const { tools, run } = createSimTestHost();
    const names = new Set(tools.map((t) => t.name));
    for (const n of SIM_TOOL_NAMES) expect(names.has(n)).toBe(true);

    const created = await run("create_tab", { type: "sim", name: "Empty Sim" });
    expect(created).toMatchObject({ ok: true, tab: { name: "Empty Sim", type: "sim" } });

    const listed = await run("list_tabs", {});
    expect(listed.ok).toBe(true);
    expect((listed.tabs as { type: string; name: string }[]).some((t) => t.type === "sim" && t.name === "Empty Sim")).toBe(true);
  });

  it("builds, checks and updates a Try it scene in one call, and leaves other simulations without one", async () => {
    const { run, getDoc, ops, getLastRunInput } = createSimTestHost();
    await run("create_sim", { name: "Plain" });
    const plain = Object.values(getDoc().tabs).find((t) => t.name === "Plain")!;
    expect(readSimTab(plain).scene).toBeNull();
    expect(readSimTab(plain).config).not.toHaveProperty("passive");
    await run("delete_tab", { tab: "Plain", confirmed: true });

    const before = ops.length;
    const made = (await run("build_play_scene", { title: "Waving arm", theme: "workbench", see_through: ["Upper Arm"] })) as unknown as Record<string, any>;
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect(ops.length - before).toBe(1);
    expect(made.scene).toMatchObject({ title: "Waving arm", theme: "workbench", see_through: ["upper"], spin_joint: "Shoulder" });
    expect(made.roll_test.moving_joints.map((j: { joint: string }) => j.joint)).toEqual(["Shoulder", "Elbow"]);
    // The check rolls it down a slope, unpowered.
    expect(getLastRunInput()!.config.gravity[2]).toBeGreaterThan(-9.81);
    expect(getLastRunInput()!.jointMap.every((j) => j.actuatorIndex === -1)).toBe(true);
    const tab = getDoc().tabs[made.tab.id];
    const sim = readSimTab(tab);
    expect(sim.config).toMatchObject({ passive: true, floating_base: true, self_collision: false });
    expect(sim.config.joint_damping).toBeLessThan(0.2);
    expect(sim.config.gravity).toEqual([0, 0, -9.81]);
    expect(sim.props.length).toBeGreaterThan(1);
    expect(sim.runs).toHaveLength(0);

    // A second call changes the same tab, and only what it names.
    const own = { name: "Hoop", shape: "cylinder", size: [80, 80, 10], pos: [400, 0, 5] };
    const again = (await run("build_play_scene", { props: [own], motors: true })) as unknown as Record<string, any>;
    expect(again.tab.id).toBe(made.tab.id);
    const next = readSimTab(getDoc().tabs[made.tab.id]);
    expect(next.scene).toMatchObject({ title: "Waving arm", theme: "workbench" });
    expect(next.props.map((p) => p.name)).toEqual(["Hoop"]);
    expect(next.config).not.toHaveProperty("passive");
    expect((await run("build_play_scene", { spin_joint: "Knee" })).ok).toBe(false);
  });

  it("exercises the full simulation workflow: create_sim -> configure_sim -> props -> programs -> export_mjcf -> run -> read -> capture -> apply_sim_pose", async () => {
    const ctx = createSimTestHost();
    const { run } = ctx;

    // 1. create_sim (auto-selects sole assembly)
    const sim = await run("create_sim", { name: "Arm Drop Test", duration: 2.5, joint_damping: 0.25 });
    expect(sim).toMatchObject({
      ok: true,
      tab: { name: "Arm Drop Test", type: "sim" },
      assembly: { id: "asm1", name: "Robot Arm" },
      config: { assembly_tab: "asm1", duration: 2.5, joint_damping: 0.25, floor: true, floating_base: false },
    });
    const simTabId = (sim.tab as { id: string }).id;

    // Duplicate name rejected
    const dup = await run("create_sim", { name: "arm drop test" });
    expect(dup.ok).toBe(false);

    // 2. configure_sim (verifies timestep clamping)
    const cfg = await run("configure_sim", { gravity: [0, 0, -1.62], timestep: 0.004, collision_mode: "box" });
    expect(cfg).toMatchObject({
      ok: true,
      config: { gravity: [0, 0, -1.62], timestep: 0.004, collision_mode: "box", duration: 2.5 },
    });
    // Switch back to auto for STL checks
    await run("configure_sim", { gravity: [0, 0, -9.81], collision_mode: "auto" });

    // 3. add_sim_prop & remove_sim_prop
    const p1 = await run("add_sim_prop", {
      name: "Payload Cube", shape: "box", size: [40, 40, 40], pos: [180, 0, 770], dynamic: true, mass_kg: 0.3, color: "#e07a5f",
    });
    expect(p1).toMatchObject({ ok: true, prop: { name: "Payload Cube", shape: "box", dynamic: true, mass_kg: 0.3 } });

    const p2 = await run("add_sim_prop", {
      name: "Temp Sphere", shape: "sphere", size: [50, 50, 50], pos: [0, 200, 25], dynamic: true,
    });
    expect(p2.ok).toBe(true);

    const badProp = await run("add_sim_prop", { shape: "box", size: [0, 20, 20], pos: [0, 0, 10] });
    expect(badProp.ok).toBe(false);

    const rem = await run("remove_sim_prop", { prop: "Temp Sphere" });
    expect(rem).toMatchObject({ ok: true, removed: { name: "Temp Sphere" } });
    expect(readSimTab(ctx.getDoc().tabs[simTabId]).props).toHaveLength(1);

    // 4. set_sim_program (validates joint existence & friendly units)
    const badJoint = await run("set_sim_program", { joint: "Nonexistent", constant: 45 });
    expect(badJoint.ok).toBe(false);
    expect(String(badJoint.error)).toContain("Shoulder");

    const prog1 = await run("set_sim_program", {
      joint: "Shoulder",
      mode: "position",
      kp: 40,
      force_limit: 18,
      keyframes: [{ t: 0, value: 0 }, { t: 2, value: 45 }],
    });
    expect(prog1).toMatchObject({
      ok: true,
      program: { joint: "m_shoulder", mode: "position", unit: "deg", kp: 40, force_limit: 18 },
    });

    const prog2 = await run("set_sim_program", {
      joint: "Elbow",
      mode: "velocity",
      sine: { amp: 1.0, freq_hz: 0.5 },
    });
    expect(prog2).toMatchObject({
      ok: true,
      program: { joint: "m_elbow", mode: "velocity", unit: "rad/s" },
    });

    // 5. export_mjcf
    const exp = await run("export_mjcf", { include_runnable_xml: true });
    expect(exp.ok).toBe(true);
    expect(String(exp.robot_xml)).toContain('<position name="shoulder_act"');
    expect(String(exp.robot_xml)).toContain('<velocity name="elbow_act"');
    expect(String(exp.scene_xml)).toContain("prop_payload_cube");
    expect(String(exp.runnable_xml)).not.toContain("<include");
    expect((exp.meshes as unknown[]).length).toBe(3);
    expect((exp.checks as { ok: boolean }[]).every((c) => c.ok)).toBe(true);

    // 6. run_physics_sim (with mock runner)
    const simRun = await run("run_physics_sim", { capture_times: [0, 1.25, 2.5] });
    expect(simRun).toMatchObject({
      ok: true,
      saved: true,
      diverged: false,
      frames_captured: 2,
      final_joints: { Shoulder: 90.02, Elbow: -35 },
    });
    expect(ctx.getLastRunInput()?.duration).toBe(2.5);
    expect(ctx.getLastRunInput()?.capture_times).toEqual([0, 1.25, 2.5]);

    // Persisted telemetry must be downsampled to <= 120 samples!
    const storedRuns = readSimTab(ctx.getDoc().tabs[simTabId]).runs;
    expect(storedRuns).toHaveLength(1);
    expect(storedRuns[0].telemetry.t.length).toBeLessThanOrEqual(SIM_MAX_TELEMETRY_SAMPLES);
    expect(storedRuns[0].telemetry.t[0]).toBe(0);
    expect(storedRuns[0].telemetry.t.at(-1)).toBeCloseTo(2.5, 6);

    // 7. read_sim_results (list + single + include_telemetry)
    const listRes = await run("read_sim_results", { list: true });
    expect(listRes.ok).toBe(true);
    expect((listRes.runs as unknown[]).length).toBe(1);

    const detail = await run("read_sim_results", { include_telemetry: true });
    expect(detail.ok).toBe(true);
    expect(detail.run_id).toBe(simRun.run_id);
    expect((detail.telemetry as { t: number[] }).t.length).toBe(SIM_MAX_TELEMETRY_SAMPLES);

    // 8. capture_sim_view ("mid" -> t = 1.25 s, returns MCP/AI-compatible image block)
    const snap = await run("capture_sim_view", { time: "mid", view: "front" });
    expect(snap).toMatchObject({
      ok: true,
      time_s: 1.25,
      view: "front",
      width: 640,
      height: 480,
      image: { media_type: "image/png" },
    });
    expect(ctx.getLastRenderInput()?.time).toBeCloseTo(1.25, 6);
    expect(ctx.getLastRenderInput()?.view).toBe("front");

    // 9. apply_sim_pose (clamps 90.02° -> 90° and drives + commits assembly in ONE op!)
    const opsBefore = ctx.ops.length;
    const applied = await run("apply_sim_pose", {});
    expect(applied).toMatchObject({
      ok: true,
      assembly: { id: "asm1", name: "Robot Arm" },
      clamped: [{ joint: "Shoulder", from: 90.02, to: 90 }],
    });
    expect(ctx.ops.length).toBe(opsBefore + 1); // single undoable batch op!
    expect(ctx.currentAngles.m_shoulder).toBeCloseTo(90, 5);
    expect(ctx.currentAngles.m_elbow).toBeCloseTo(-35, 5);
  });

  it("returns clean errors when simRunner is unavailable", async () => {
    const { run } = createSimTestHost({ withRunner: false });
    await run("create_sim", {});
    const res = await run("run_physics_sim", {});
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/not available/i);
    const snap = await run("capture_sim_view", {});
    expect(snap.ok).toBe(false);
    expect(String(snap.error)).toMatch(/not available/i);
  });

  it("downsampleTelemetry preserves endpoints and leaves short arrays untouched", () => {
    const short = { t: [0, 1, 2], joints: { J1: { pos: [0, 10, 20], torque: [1, 2, 3] } }, total_contact_force_n: [0, 5, 0], com_z_mm: [100, 101, 102] };
    expect(downsampleTelemetry(short, 120)).toBe(short);

    const longT = Array.from({ length: 500 }, (_, i) => i * 0.01);
    const long = { t: longT, joints: { J1: { pos: longT, torque: longT } }, total_contact_force_n: longT, com_z_mm: longT };
    const ds = downsampleTelemetry(long, 60);
    expect(ds.t).toHaveLength(60);
    expect(ds.t[0]).toBe(0);
    expect(ds.t[59]).toBeCloseTo(4.99, 6);
    expect(ds.joints.J1.pos).toHaveLength(60);
    expect(SIM_COLLECTIONS.runs).toBe("runs");
  });
});

// ------------------------------------------------------------------ 5. Closed-loop CAD <-> Assembly <-> Simulation tests

describe("closed-loop Component <-> Assembly <-> Simulation communication", () => {
  it("computeSimCadHash detects Component variable, material, feature, BOM, and Assembly edits while ignoring FEA/run writes", async () => {
    const ctx = createSimTestHost();
    const created = await ctx.run("create_sim", { name: "Hash Sim" });
    expect(created.ok).toBe(true);
    const simId = (created.tab as { id: string }).id;

    const h0 = computeSimCadHash(ctx.getDoc(), simId);
    expect(h0).toMatch(/^[0-9a-f]{16}$/);
    expect(computeSimCadHash(ctx.getDoc(), simId)).toBe(h0);

    // Non-physics FEA write on ps1 must NOT change cad_hash
    await ctx.host.apply(
      { op: "set_entry", tab: "ps1", collection: FEA_COLLECTION, id: "ld1", value: { kind: "load", type: "force", faces: ["face:p_fore.end"], force_n: 20, direction: "-z" } },
      { kind: "other", label: "fea" },
    );
    expect(computeSimCadHash(ctx.getDoc(), simId)).toBe(h0);

    // 1. Component variable edit changes cad_hash
    await ctx.host.apply({ op: "set_variable", tab: "ps1", name: "arm_len", expr: "250 mm" }, { kind: "other", label: "var" });
    const hVar = computeSimCadHash(ctx.getDoc(), simId);
    expect(hVar).not.toBe(h0);

    // Reverting restores exact original hash (deterministic!)
    await ctx.host.apply({ op: "set_variable", tab: "ps1", name: "arm_len", expr: "200 mm" }, { kind: "other", label: "revert" });
    expect(computeSimCadHash(ctx.getDoc(), simId)).toBe(h0);

    // 2. Document variable edit changes cad_hash
    await ctx.host.apply({ op: "set_doc_variable", name: "payload_scale", expr: "2" }, { kind: "other", label: "doc var" });
    expect(computeSimCadHash(ctx.getDoc(), simId)).not.toBe(h0);
    await ctx.host.apply({ op: "set_doc_variable", name: "payload_scale", expr: "1" }, { kind: "other", label: "revert" });
    expect(computeSimCadHash(ctx.getDoc(), simId)).toBe(h0);

    // 3. Component material/density change changes cad_hash
    await ctx.host.apply(
      { op: "set_entry", tab: "ps1", collection: "parts", id: "p_fore", value: { name: "Forearm", material: "Steel" } },
      { kind: "other", label: "mat" },
    );
    expect(computeSimCadHash(ctx.getDoc(), simId)).not.toBe(h0);
    await ctx.host.apply(
      { op: "set_entry", tab: "ps1", collection: "parts", id: "p_fore", value: { name: "Forearm", material: "PLA" } },
      { kind: "other", label: "revert" },
    );
    expect(computeSimCadHash(ctx.getDoc(), simId)).toBe(h0);

    // 4. Assembly mate limit change changes cad_hash
    const mateBefore = (ctx.getDoc().tabs.asm1.kind as { collections: Record<string, Record<string, unknown>> }).collections.mates.m_shoulder as Record<string, unknown>;
    await ctx.host.apply(
      { op: "set_entry", tab: "asm1", collection: "mates", id: "m_shoulder", value: { ...mateBefore, limits: [{ dof: "rz", min: -45, max: 45 }] } },
      { kind: "other", label: "limit" },
    );
    expect(computeSimCadHash(ctx.getDoc(), simId)).not.toBe(h0);
  });

  it("buildLinkFeedback attributes contacts, adjacent joints, and saturation/impact warnings cleanly per link", () => {
    const { assembly, partMeshes } = twoDofArmFixture();
    const compiled = compileAssemblyToMjcf(assembly, partMeshes, { assembly_tab: "asm1", duration: 2.0 });
    const doc: Document = {
      id: "d1",
      name: "Doc",
      units: "mm",
      tabs: {
        ps1: {
          id: "ps1", name: "Arm Parts", order: "a",
          kind: {
            type: "part_studio", variables: {}, features: {},
            collections: { parts: { p_base: { name: "Base" }, p_upper: { name: "Upper Arm" }, p_fore: { name: "Forearm" } } },
          },
        },
      },
    };
    const fb = buildLinkFeedback(
      compiled,
      {
        joint_peaks: [
          { joint: "Shoulder", mode: "position", peak_torque: 18, peak_speed: 2, min_pos: 0, max_pos: 45, rated_effort: 18, saturated: true },
          { joint: "Elbow", mode: "position", peak_torque: 2.5, peak_speed: 1, min_pos: 0, max_pos: 30, rated_effort: 10, saturated: false },
        ],
        contacts: [
          { geom_a: "forearm_geom", geom_b: "floor", count: 15, peak_force_n: 65.4, first_t: 0.4, last_t: 0.8 },
        ],
      },
      doc,
      assembly,
    );

    expect(Object.keys(fb).sort()).toEqual(["base", "forearm", "upper_arm"]);
    expect(fb.forearm.part_studio_tab).toBe("ps1");
    expect(fb.forearm.part_id).toBe("p_fore");
    expect(fb.forearm.part_name).toBe("Forearm");
    expect(fb.forearm.peak_contact_force_n).toBeCloseTo(65.4, 3);
    expect(fb.forearm.contact_count).toBe(15);
    expect(fb.forearm.adjacent_joints.map((j) => j.joint)).toEqual(["Elbow"]);
    expect(fb.forearm.warnings.some((w) => w.includes("High contact impact"))).toBe(true);

    expect(fb.upper_arm.peak_contact_force_n).toBe(0);
    expect(fb.upper_arm.adjacent_joints.map((j) => j.joint).sort()).toEqual(["Elbow", "Shoulder"]);
    expect(fb.upper_arm.warnings.some((w) => w.includes("Joint Shoulder saturated"))).toBe(true);
    expect(fb.base.adjacent_joints.map((j) => j.joint)).toEqual(["Shoulder"]);
  });

  it("collectSimFeedbackForDoc & get_sim_cad_links report fresh vs stale feedback across Component, Assembly, and Sim tabs", async () => {
    const ctx = createSimTestHost();
    const sim = await ctx.run("create_sim", { name: "Arm Sim" });
    const simId = (sim.tab as { id: string }).id;

    // Run physics sim -> stamps cad_hash & link_feedback
    const runRes = await ctx.run("run_physics_sim", {});
    expect(runRes.ok).toBe(true);
    expect(typeof runRes.cad_hash).toBe("string");
    expect(runRes.link_feedback).toBeDefined();

    // read_sim_results reports stale: false + link_feedback
    const readFresh = await ctx.run("read_sim_results", {});
    expect(readFresh.ok).toBe(true);
    expect(readFresh.stale).toBe(false);
    expect((readFresh.link_feedback as Record<string, { peak_contact_force_n: number }>).forearm.peak_contact_force_n).toBeCloseTo(12.5, 3);

    // collectSimFeedbackForDoc checks
    const fbFresh = collectSimFeedbackForDoc(ctx.getDoc());
    const compFresh = fbFresh.forComponent("ps1");
    expect(compFresh).toHaveLength(1);
    expect(compFresh[0]).toMatchObject({
      simTabId: simId,
      assemblyTabId: "asm1",
      stale: false,
      diverged: false,
      tippedOver: false,
      maxContactForceN: 12.5,
      maxJointTorqueNm: 4.2,
    });
    expect(compFresh[0].links).toHaveLength(3);

    const asmFresh = fbFresh.forAssembly("asm1");
    expect(asmFresh).toHaveLength(1);
    expect(asmFresh[0]).toMatchObject({
      simTabId: simId,
      stale: false,
      maxContactForceN: 12.5,
      contactCount: 42,
    });

    // get_sim_cad_links tool returns complete bidirectional graph
    const linksTool = await ctx.run("get_sim_cad_links", {});
    expect(linksTool.ok).toBe(true);
    expect(linksTool.stale).toBe(false);
    expect(linksTool.docVariables).toEqual([{ name: "payload_scale", expr: "1" }]);
    expect((linksTool.joints as { name: string }[]).map((j) => j.name).sort()).toEqual(["Elbow", "Shoulder"]);
    const foreLink = (linksTool.links as { bodyName: string; material: string; density: number; variables: { name: string; expr: string }[]; feedback: { peak_contact_force_n: number } }[])
      .find((l) => l.bodyName === "forearm");
    expect(foreLink).toBeDefined();
    expect(foreLink!.material).toBe("PLA");
    expect(foreLink!.density).toBeCloseTo(1.24, 3);
    expect(foreLink!.variables).toEqual([{ name: "arm_len", expr: "200 mm" }]);
    expect(foreLink!.feedback.peak_contact_force_n).toBeCloseTo(12.5, 3);

    // Edit Component variable -> immediately marks sim STALE everywhere!
    await ctx.host.apply({ op: "set_variable", tab: "ps1", name: "arm_len", expr: "240 mm" }, { kind: "other", label: "change len" });

    const readStale = await ctx.run("read_sim_results", {});
    expect(readStale.stale).toBe(true);

    const fbStale = collectSimFeedbackForDoc(ctx.getDoc());
    expect(fbStale.forComponent("ps1")[0].stale).toBe(true);
    expect(fbStale.forAssembly("asm1")[0].stale).toBe(true);
    expect(fbStale.cadLinks(simId).stale).toBe(true);
  });

  it("sim_tune_cad_variable performs closed-loop variable/material/joint tuning with Before/After deltas and revert_if_worse", async () => {
    const ctx = createSimTestHost({ physicsCoupledRunner: true });
    await ctx.run("create_sim", { name: "Tune Sim", duration: 1.0 });

    // 1. Tune Component variable `arm_len`: 200 mm -> 120 mm (lighter upper arm -> lower peak torque!)
    // Also verifies baseline runs automatically when no prior run exists.
    const tuneGood = await ctx.run("sim_tune_cad_variable", {
      variable: "arm_len",
      expr: "120 mm",
    });
    expect(tuneGood.ok, JSON.stringify(tuneGood)).toBe(true);
    expect(tuneGood.baseline_reused).toBe(false);
    expect(tuneGood.improved).toBe(true);
    expect(tuneGood.worse).toBe(false);
    expect(tuneGood.reverted).toBe(false);
    expect(tuneGood.cad_hash_after).not.toBe(tuneGood.cad_hash_before);
    expect((tuneGood.total_mass as { delta_kg: number }).delta_kg).toBeLessThan(0);
    expect((tuneGood.max_joint_torque as { delta_nm: number; delta_pct: number }).delta_nm).toBeLessThan(0);
    expect((tuneGood.max_joint_torque as { delta_pct: number }).delta_pct).toBeLessThan(0);
    expect((ctx.getDoc().tabs.ps1.kind as { variables: Record<string, string> }).variables.arm_len).toBe("120 mm");

    // 2a. Tune Forearm material PLA -> Carbon fibre with revert_if_worse: true (heavier -> higher peak torque without saturation -> auto-revert!)
    const tuneWorseTorque = await ctx.run("sim_tune_cad_variable", {
      part: "Forearm",
      material: "Carbon fibre",
      revert_if_worse: true,
    });
    expect(tuneWorseTorque.ok, JSON.stringify(tuneWorseTorque)).toBe(true);
    expect(tuneWorseTorque.baseline_reused).toBe(true);
    expect(tuneWorseTorque.worse).toBe(true);
    expect(tuneWorseTorque.improved).toBe(false);
    expect(tuneWorseTorque.reverted).toBe(true);
    expect(String(tuneWorseTorque.revert_reason)).toMatch(/torque/i);
    expect((tuneWorseTorque.max_joint_torque as { delta_nm: number }).delta_nm).toBeGreaterThan(0);
    expect((tuneWorseTorque.total_mass as { delta_kg: number }).delta_kg).toBeGreaterThan(0);
    // Forearm material was automatically reverted back to PLA and latest run remains non-stale!
    const forePartAfterAl = ((ctx.getDoc().tabs.ps1.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> }).collections?.parts?.p_fore);
    expect(forePartAfterAl?.material).toBe("PLA");
    const afterRevertRead = await ctx.run("read_sim_results", {});
    expect(afterRevertRead.stale).toBe(false);

    // 2b. Tune Forearm material PLA -> Steel with revert_if_worse: true (saturates joints -> auto-revert!)
    const tuneSat = await ctx.run("sim_tune_cad_variable", {
      part: "Forearm",
      material: "Steel",
      revert_if_worse: true,
    });
    expect(tuneSat.ok, JSON.stringify(tuneSat)).toBe(true);
    expect(tuneSat.reverted).toBe(true);
    expect(String(tuneSat.revert_reason)).toMatch(/saturated/i);
    const forePart = ((ctx.getDoc().tabs.ps1.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> }).collections?.parts?.p_fore);
    expect(forePart?.material).toBe("PLA");

    // 3. Tune joint limits on linked Assembly
    const tuneLimit = await ctx.run("sim_tune_cad_variable", {
      joint: "Shoulder",
      limit_min: -60,
      limit_max: 60,
    });
    expect(tuneLimit.ok, JSON.stringify(tuneLimit)).toBe(true);
    const updatedMate = ((ctx.getDoc().tabs.asm1.kind as { collections: Record<string, Record<string, { limits: { dof: string; min?: number; max?: number }[] }>> }).collections.mates.m_shoulder);
    expect(updatedMate.limits[0]).toEqual({ dof: "rz", min: -60, max: 60 });

    // 4. Divergence triggers automatic rollback when revert_if_worse: true
    const divCtx = createSimTestHost({
      physicsCoupledRunner: true,
      forceDivergeWhen: (inp) => (inp.bodyMap.find((b) => b.bodyName === "forearm")?.mass_kg ?? 0) > 0.5,
    });
    await divCtx.run("create_sim", { name: "Div Sim", duration: 1.0 });
    const tuneDiv = await divCtx.run("sim_tune_cad_variable", {
      part: "Forearm",
      material: "Steel",
      revert_if_worse: true,
    });
    expect(tuneDiv.ok, JSON.stringify(tuneDiv)).toBe(true);
    expect(tuneDiv.reverted).toBe(true);
    expect(String(tuneDiv.revert_reason)).toMatch(/diverged/i);
    expect(((divCtx.getDoc().tabs.ps1.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> }).collections?.parts?.p_fore)?.material).toBe("PLA");
  });

  it("sync_sim_load_to_fea writes a compatible FEA force load on the Component tab without staling the sim", async () => {
    const ctx = createSimTestHost();
    await ctx.run("create_sim", { name: "FEA Bridge Sim" });
    const runRes = await ctx.run("run_physics_sim", {});
    expect(runRes.ok).toBe(true);

    // 1. Auto-select highest-loaded link (Forearm with 12.5 N contact force)
    const synced = await ctx.run("sync_sim_load_to_fea", {});
    expect(synced.ok, JSON.stringify(synced)).toBe(true);
    expect(synced).toMatchObject({
      component_tab: { id: "ps1", name: "Arm Parts" },
      part_id: "p_fore",
      part_name: "Forearm",
      body: "forearm",
      load_id: "sim_load_forearm",
      force_n: 12.5,
      force_source: "peak_contact_force",
      direction: "-z",
      faces: ["face:p_fore.end"],
      updated_existing: false,
      stale: false,
    });
    expect(String(synced.next)).toContain("run_fea");

    // Verify 100% compatibility with fea.ts helpers (feaSetupOf + describeFeaItem)
    const setup = feaSetupOf(ctx.getDoc().tabs.ps1);
    expect(setup.sim_load_forearm).toBeDefined();
    expect(setup.sim_load_forearm.kind).toBe("load");
    expect(setup.sim_load_forearm.type).toBe("force");
    expect(setup.sim_load_forearm.force_n).toBe(12.5);
    expect(describeFeaItem(setup.sim_load_forearm)).toContain("12.5 N");

    // Writing an FEA load must NOT mark the physics sim stale!
    const readAfterFea = await ctx.run("read_sim_results", {});
    expect(readAfterFea.stale).toBe(false);

    // 2. Re-syncing with safety_multiplier: 1.5 updates the same load entry in-place
    const resynced = await ctx.run("sync_sim_load_to_fea", { link: "Forearm", safety_multiplier: 1.5 });
    expect(resynced.ok).toBe(true);
    expect(resynced.updated_existing).toBe(true);
    expect(resynced.force_n).toBe(18.75);

    // 3. Syncing a non-contact link (Upper Arm) derives equivalent joint reaction force from adjacent joint peak torque
    const upperSync = await ctx.run("sync_sim_load_to_fea", { link: "Upper Arm" });
    expect(upperSync.ok, JSON.stringify(upperSync)).toBe(true);
    expect(upperSync.part_id).toBe("p_upper");
    expect(upperSync.force_source).toBe("joint_torque_reaction");
    expect(Number(upperSync.force_n)).toBeGreaterThan(0);
    expect(upperSync.faces).toEqual(["face:p_upper.end"]);
  });
});

// ------------------------------------------------------------------ 6. Large-assembly scalability & 3D convex hull fidelity

function uvSphereMesh(radiusMm: number, lat = 40, lon = 40): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= lat; i++) {
    const th = (Math.PI * i) / lat;
    for (let j = 0; j < lon; j++) {
      const ph = (2 * Math.PI * j) / lon;
      positions.push(
        radiusMm * Math.sin(th) * Math.cos(ph),
        radiusMm * Math.sin(th) * Math.sin(ph),
        radiusMm * Math.cos(th),
      );
    }
  }
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const jn = (j + 1) % lon;
      const a = i * lon + j;
      const b = (i + 1) * lon + j;
      const c = (i + 1) * lon + jn;
      const d = i * lon + jn;
      if (i > 0) indices.push(a, b, c);
      if (i < lat - 1) indices.push(a, c, d);
    }
  }
  return { positions, indices };
}

describe("large-assembly convex hull, deduplication, fastened-link fusion, and unmated guard", () => {
  it("computes exact lossless convex hull for boxes, compact high-fidelity hull for dense spheres, and null for flat sheets", () => {
    const box = closedBoxMesh(-20, -30, 0, 20, 30, 50);
    const boxHull = computeConvexHull3D(box.positions, 0.001);
    expect(boxHull).not.toBeNull();
    expect(boxHull!.triangles).toBe(12);
    expect(boxHull!.vertices).toBe(8);

    // 40×40 sphere = 3,120 triangles -> compact watertight convex hull (< 600 tris) with exact outer bounds!
    const sphere = uvSphereMesh(50, 40, 40);
    const sphereHull = computeConvexHull3D(sphere.positions, 0.001);
    expect(sphereHull).not.toBeNull();
    expect(sphereHull!.triangles).toBeLessThan(600);
    expect(sphereHull!.triangles).toBeGreaterThanOrEqual(40);
    let maxR = 0, minR = Infinity, maxX = -Infinity, minX = Infinity;
    for (let i = 0; i < sphereHull!.positionsM.length; i += 3) {
      const x = sphereHull!.positionsM[i], y = sphereHull!.positionsM[i + 1], z = sphereHull!.positionsM[i + 2];
      const r = Math.hypot(x, y, z);
      if (r > maxR) maxR = r;
      if (r < minR) minR = r;
      if (x > maxX) maxX = x;
      if (x < minX) minX = x;
    }
    expect(maxX).toBeCloseTo(0.05, 4);
    expect(minX).toBeCloseTo(-0.05, 4);
    expect(maxR).toBeCloseTo(0.05, 4);
    expect(minR).toBeGreaterThan(0.049);

    // Flat 2D sheet returns null so compiler falls back to exact box geom
    const flatHull = computeConvexHull3D([0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0], 0.001);
    expect(flatHull).toBeNull();
  });

  it("compiles a 190-body high-poly assembly with mesh dedup, fastened fusion, lean worker hulls, and unmated auto-guard", () => {
    const uniqueMeshes = Array.from({ length: 10 }, (_, k) => uvSphereMesh(15 + k * 2, 40, 40)); // 3,120 tris each!
    const instances: AssemblyData["instances"] = {};
    const connectors: AssemblyData["connectors"] = {};
    const mates: AssemblyData["mates"] = {};
    const partMeshes = new Map<string, SimPartMesh>();

    for (let i = 0; i < 190; i++) {
      const id = `p_${i}`;
      const partIdx = i % 10;
      const col = i % 15;
      const row = Math.floor(i / 15);
      instances[id] = {
        id,
        name: `Part_${partIdx} <${i + 1}>`,
        kind: "part",
        source: { document: "d1", tab: "ps1", part: `body_${partIdx}` },
        transform: translateM(col * 60, row * 60, 40),
        fixed: i === 0,
        suppressed: false,
        hidden: false,
      };
      partMeshes.set(id, {
        ...uniqueMeshes[partIdx],
        density: 2.7,
        name: `Part_${partIdx}`,
      });
    }

    // Fasten 20 hardware parts onto body 0 (should merge into 1 rigid body with 21 collision geoms!)
    for (let i = 1; i <= 20; i++) {
      connectors[`ca_${i}`] = { id: `ca_${i}`, instance: "p_0", origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
      connectors[`cb_${i}`] = { id: `cb_${i}`, instance: `p_${i}`, origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
      mates[`mf_${i}`] = {
        id: `mf_${i}`, name: `Fasten ${i}`, kind: "fastened", a: `ca_${i}`, b: `cb_${i}`,
        offset: [0, 0, 0], angle_offset: 0, flip: false, suppressed: false, limits: [],
      };
    }

    const assembly: AssemblyData = { instances, connectors, mates, relations: {}, explode_steps: {}, groups: {}, path_drives: {} };

    // 1. Default Auto mode: 10 deduplicated convex-hull worker meshes, 20 fastened merged, 169 unmated auto-fixed!
    const compiled = compileAssemblyToMjcf(assembly, partMeshes, { collision_mode: "auto", unmated_mode: "auto" }, [], [], { robotName: "Big190" });
    expect(compiled.stats.rawTriangles).toBe(190 * 3120);
    expect(compiled.stats.uniqueExportMeshes).toBe(10);
    expect(compiled.stats.uniqueWorkerMeshes).toBe(10);
    expect(compiled.stats.workerTriangles).toBeLessThan(6500); // > 90x triangle reduction!
    expect(compiled.stats.fastenedMergedCount).toBe(20);
    expect(compiled.stats.unmatedFixedCount).toBe(169);
    expect(compiled.bodyMap.filter((b) => !b.isProp)).toHaveLength(170); // 190 - 20 fastened merged
    expect(compiled.runnableXml).not.toContain('name="skybox"');
    expect(compiled.runnableXml).not.toContain("<freejoint");
    expect(compiled.warnings.some((w) => w.includes("unmated parts were kept fixed"))).toBe(true);

    // 2. Box mode: 0 worker STL bytes (workerMeshFiles completely empty) while export meshFiles keep visual meshes!
    const boxCompiled = compileAssemblyToMjcf(assembly, partMeshes, { collision_mode: "box", unmated_mode: "fixed" });
    expect(Object.keys(boxCompiled.workerMeshFiles)).toHaveLength(0);
    expect(boxCompiled.runnableXml).not.toContain('<geom class="visual"');
    expect(boxCompiled.runnableXml).not.toContain("<asset>");
    expect(Object.keys(boxCompiled.meshFiles)).toHaveLength(10);
    // Exact full-res CAD mass of merged root link matches between Auto and Box modes!
    expect(boxCompiled.bodyMap[0].mass_kg).toBeCloseTo(compiled.bodyMap[0].mass_kg, 6);

    // 3. Explicit unmated_mode: "free" lets user force dynamic freejoints when desired
    const freeCompiled = compileAssemblyToMjcf(assembly, partMeshes, { collision_mode: "box", unmated_mode: "free" });
    expect(freeCompiled.stats.unmatedFixedCount).toBe(0);
    expect((freeCompiled.runnableXml.match(/<freejoint /g) ?? []).length).toBe(169);
  });
});
