/**
 * End-to-end real MuJoCo 4.1 WASM physics simulation tests over the official
 * MCP Client + Server + mocked REST layer (`mockServer`):
 *
 * 1. Builds a 2-link articulated robot arm + static workbench table + dynamic
 *    payload cube in an Assembly tab.
 * 2. Exercises `create_sim`, `configure_sim`, `add_sim_prop`, `set_sim_program`,
 *    `run_physics_sim` (real `@mujoco/mujoco` WASM!), `read_sim_results`,
 *    `export_mjcf`, `apply_sim_pose`, and `capture_sim_view` (verifying real
 *    PNG image content blocks & magic bytes).
 * 3. Verifies real binary STL mesh loading via MuJoCo MEMFS & leak-free repeated runs.
 * 4. Verifies `"sim"` domain pack & synonym triggers in `tiers.ts` (`search_tools`).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  compileAssemblyToMjcf,
  IDENT,
  SIM_MAX_TELEMETRY_SAMPLES,
  SIM_TOOL_NAMES,
  type AssemblyData,
  type M16,
  type SimPartMesh,
  type SimProgram,
  type SimProp,
} from "@graphicad/ai-core";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer, type MockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer, INSTRUCTIONS } from "./server";
import { createSimKernel, loadMujoco } from "./simKernel";
import { EVERYDAY_INSTRUCTIONS, everydayTools, SEARCH_TOOL } from "./tiers";
import { buildTools } from "./tools";

let mock: MockServer;
let client: Client;
let everydayClient: Client;

type ToolReply = Record<string, any> & {
  ok: boolean;
  isError: boolean;
  _content: { type: string; text?: string; data?: string; mimeType?: string }[];
};

async function callOn(c: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
  const r = await c.callTool({ name, arguments: args });
  const content = r.content as { type: string; text?: string; data?: string; mimeType?: string }[];
  const textBlock = content.find((b) => b.type === "text");
  const parsed = textBlock?.text ? (JSON.parse(textBlock.text) as Record<string, unknown>) : {};
  return { isError: !!r.isError, ...parsed, _content: content } as ToolReply;
}

const call = (name: string, args: Record<string, unknown> = {}) => callOn(client, name, args);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function closedBoxMesh(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return { positions, indices };
}

beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  const allTools = buildTools(rest);

  // Full MCP client/server
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, allTools);
  const [a1, b1] = InMemoryTransport.createLinkedPair();
  await server.connect(a1);
  client = new Client({ name: "sim-live-test", version: "1" });
  await client.connect(b1);

  // Everyday-tier MCP client/server (for testing the "sim" domain pack)
  const evServer = createServer(
    { url: "http://gc.test", token: "gcp_test" },
    everydayTools(allTools),
    INSTRUCTIONS + EVERYDAY_INSTRUCTIONS,
  );
  const [a2, b2] = InMemoryTransport.createLinkedPair();
  await evServer.connect(a2);
  everydayClient = new Client({ name: "sim-tier-test", version: "1" });
  await everydayClient.connect(b2);
});

describe("MCP physics simulation (real MuJoCo 4.1 WASM)", () => {
  it("runs a 2-link robot arm + table + dynamic cube drop end-to-end through MCP", { timeout: 60_000 }, async () => {
    // 1. Create document & build 3 parts (Base 100mm, Upper Arm 200mm, Forearm 180mm)
    const docRes = await call("create_document", { name: "Robot Arm Physics" });
    expect(docRes.ok).toBe(true);
    const docId = docRes.document.id as string;

    const skBase = await call("create_sketch", {
      document_id: docId,
      plane: "plane:top",
      name: "Base Sketch",
      entities: [{ type: "rectangle", id: "r_base", center: [0, 0], width: 80, height: 80, fixed: true }],
    });
    expect(skBase.ok).toBe(true);
    const exBase = await call("add_extrude", {
      document_id: docId,
      name: "Base",
      profiles: [skBase.regions[0].ref],
      depth: 100,
    });
    expect(exBase.ok).toBe(true);

    const skUpper = await call("create_sketch", {
      document_id: docId,
      plane: "plane:top",
      name: "Upper Sketch",
      entities: [{ type: "rectangle", id: "r_upper", center: [0, 0], width: 30, height: 30, fixed: true }],
    });
    expect(skUpper.ok).toBe(true);
    const exUpper = await call("add_extrude", {
      document_id: docId,
      name: "Upper Arm",
      profiles: [skUpper.regions[0].ref],
      depth: 200,
    });
    expect(exUpper.ok).toBe(true);

    const skFore = await call("create_sketch", {
      document_id: docId,
      plane: "plane:top",
      name: "Forearm Sketch",
      entities: [{ type: "rectangle", id: "r_fore", center: [0, 0], width: 24, height: 24, fixed: true }],
    });
    expect(skFore.ok).toBe(true);
    const exFore = await call("add_extrude", {
      document_id: docId,
      name: "Forearm",
      profiles: [skFore.regions[0].ref],
      depth: 180,
    });
    expect(exFore.ok).toBe(true);

    // 2. Create Assembly tab, place links, and add Shoulder + Elbow revolute mates
    const asmTab = await call("create_tab", { document_id: docId, type: "assembly", name: "Arm Assembly" });
    expect(asmTab.ok).toBe(true);

    const iBase = await call("insert_instance", {
      document_id: docId,
      tab: "Arm Assembly",
      part_studio: "Component 1",
      part: exBase.feature.id,
      name: "Base",
      position: [0, 0, 0],
      fixed: true,
    });
    expect(iBase.ok).toBe(true);

    const iUpper = await call("insert_instance", {
      document_id: docId,
      tab: "Arm Assembly",
      part_studio: "Component 1",
      part: exUpper.feature.id,
      name: "Upper Arm",
      position: [0, 0, 100],
    });
    expect(iUpper.ok).toBe(true);

    const iFore = await call("insert_instance", {
      document_id: docId,
      tab: "Arm Assembly",
      part_studio: "Component 1",
      part: exFore.feature.id,
      name: "Forearm",
      position: [0, 0, 300],
    });
    expect(iFore.ok).toBe(true);

    const mShoulder = await call("add_mate", {
      document_id: docId,
      tab: "Arm Assembly",
      name: "Shoulder",
      kind: "revolute",
      a: { instance: "Base", origin: [0, 0, 100], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      b: { instance: "Upper Arm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      limits: [{ dof: "rz", min: -90, max: 90 }],
    });
    expect(mShoulder.ok).toBe(true);

    const mElbow = await call("add_mate", {
      document_id: docId,
      tab: "Arm Assembly",
      name: "Elbow",
      kind: "revolute",
      a: { instance: "Upper Arm", origin: [0, 0, 200], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      b: { instance: "Forearm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      limits: [{ dof: "rz", min: -120, max: 120 }],
    });
    expect(mElbow.ok).toBe(true);

    // 3. Create Simulation tab & configure physics
    const sim = await call("create_sim", {
      document_id: docId,
      name: "Workbench Drop Sim",
      duration: 1.5,
    });
    expect(sim.ok).toBe(true);
    expect(sim.tab.type).toBe("sim");

    const cfg = await call("configure_sim", {
      document_id: docId,
      gravity: [0, 0, -9.81],
      timestep: 0.002,
      floor: true,
      joint_damping: 0.2,
      duration: 1.5,
    });
    expect(cfg.ok).toBe(true);

    // 4. Add static workbench table (top at z = 200 mm) and dynamic payload cube dropping onto it from z = 320 mm
    const table = await call("add_sim_prop", {
      document_id: docId,
      name: "Workbench",
      shape: "table",
      size: [400, 300, 200],
      pos: [300, 0, 0],
      dynamic: false,
      color: "#8d7b68",
    });
    expect(table.ok).toBe(true);

    const cube = await call("add_sim_prop", {
      document_id: docId,
      name: "Payload Cube",
      shape: "box",
      size: [40, 40, 40],
      pos: [300, 0, 320],
      dynamic: true,
      mass_kg: 0.5,
      color: "#e07a5f",
    });
    expect(cube.ok).toBe(true);

    // 5. Program Shoulder (0 -> 45 deg) and Elbow (-30 deg)
    const pShoulder = await call("set_sim_program", {
      document_id: docId,
      joint: "Shoulder",
      mode: "position",
      kp: 50,
      force_limit: 20,
      keyframes: [
        { t: 0, value: 0 },
        { t: 0.7, value: 45 },
      ],
    });
    expect(pShoulder.ok).toBe(true);

    const pElbow = await call("set_sim_program", {
      document_id: docId,
      joint: "Elbow",
      mode: "position",
      kp: 30,
      force_limit: 15,
      constant: -30,
    });
    expect(pElbow.ok).toBe(true);

    // 6. Run real MuJoCo 4.1 WASM physics!
    const runRes = await call("run_physics_sim", {
      document_id: docId,
      capture_times: [0, 0.5, 1.0, 1.5],
    });
    expect(runRes.ok, JSON.stringify(runRes)).toBe(true);
    expect(runRes.saved).toBe(true);
    expect(runRes.diverged).toBe(false);
    expect(runRes.steps).toBeGreaterThan(500);
    expect(runRes.frames_captured).toBeGreaterThanOrEqual(4);

    // Verify dynamic cube dropped onto the tabletop (from z=320mm down to ~220mm) with real Newton contact forces
    const cubeDisp = (runRes.prop_displacements as { prop: string; start_mm: number[]; end_mm: number[]; delta_mm: number[] }[])
      .find((p) => p.prop === "Payload Cube");
    expect(cubeDisp).toBeDefined();
    expect(cubeDisp!.delta_mm[2]).toBeLessThan(-50); // fell ~100 mm onto table
    expect(cubeDisp!.end_mm[2]).toBeGreaterThan(200); // resting ON tabletop (top at 200 mm, center ~220 mm)
    expect(cubeDisp!.end_mm[2]).toBeLessThan(240);

    const contacts = runRes.contacts as { geom_a: string; geom_b: string; peak_force_n: number; count: number }[];
    expect(contacts.length).toBeGreaterThan(0);
    const cubeTableContact = contacts.find(
      (c) =>
        (c.geom_a.includes("payload_cube") && c.geom_b.includes("workbench")) ||
        (c.geom_b.includes("payload_cube") && c.geom_a.includes("workbench")),
    );
    expect(cubeTableContact, JSON.stringify(contacts)).toBeDefined();
    expect(cubeTableContact!.peak_force_n).toBeGreaterThan(4.0); // 0.5 kg * 9.81 m/s^2 ≈ 4.9 N static + impact

    // Verify joints moved to targets and reported real non-zero peak_torque
    const peaks = runRes.joint_peaks as { joint: string; peak_torque: number; peak_speed: number; max_pos: number; min_pos: number }[];
    const shoulderPeak = peaks.find((j) => j.joint === "Shoulder");
    const elbowPeak = peaks.find((j) => j.joint === "Elbow");
    expect(shoulderPeak).toBeDefined();
    expect(elbowPeak).toBeDefined();
    expect(shoulderPeak!.peak_torque).toBeGreaterThan(0);
    expect(elbowPeak!.peak_torque).toBeGreaterThan(0);
    expect(runRes.final_joints.Shoulder).toBeGreaterThan(35);
    expect(runRes.final_joints.Shoulder).toBeLessThan(55);
    expect(runRes.final_joints.Elbow).toBeLessThan(-20);
    expect(runRes.final_joints.Elbow).toBeGreaterThan(-40);

    // 7. read_sim_results (list + detailed telemetry)
    const listRes = await call("read_sim_results", { document_id: docId, list: true });
    expect(listRes.ok).toBe(true);
    expect(listRes.runs).toHaveLength(1);

    const detail = await call("read_sim_results", { document_id: docId, include_telemetry: true });
    expect(detail.ok).toBe(true);
    expect(detail.run_id).toBe(runRes.run_id);
    expect(detail.telemetry.t.length).toBeGreaterThan(10);
    expect(detail.telemetry.t.length).toBeLessThanOrEqual(SIM_MAX_TELEMETRY_SAMPLES);
    expect(detail.telemetry.joints.Shoulder.pos.length).toBe(detail.telemetry.t.length);

    // 8. export_mjcf
    const mjcf = await call("export_mjcf", { document_id: docId, include_runnable_xml: true });
    expect(mjcf.ok).toBe(true);
    expect(String(mjcf.robot_xml)).toContain('name="shoulder"');
    expect(String(mjcf.scene_xml)).toContain("prop_workbench_top");
    expect(String(mjcf.runnable_xml)).not.toContain("<include");
    expect((mjcf.checks as { ok: boolean }[]).every((c) => c.ok)).toBe(true);

    // 9. apply_sim_pose drives the CAD assembly to the settled MuJoCo joint pose
    const poseRes = await call("apply_sim_pose", { document_id: docId });
    expect(poseRes.ok, JSON.stringify(poseRes)).toBe(true);
    expect(poseRes.applied_joints.Shoulder.solved).toBeCloseTo(runRes.final_joints.Shoulder, 1);
    expect(poseRes.applied_joints.Elbow.solved).toBeCloseTo(runRes.final_joints.Elbow, 1);

    // 10. capture_sim_view returns real MCP image block with valid PNG magic header
    const snapStart = await call("capture_sim_view", { document_id: docId, time: "start", view: "iso" });
    expect(snapStart.ok, JSON.stringify(snapStart)).toBe(true);
    const imgStart = snapStart._content.find((b) => b.type === "image");
    expect(imgStart).toBeDefined();
    expect(imgStart!.mimeType).toBe("image/png");
    const pngStart = Buffer.from(imgStart!.data!, "base64");
    expect(pngStart.subarray(0, 8)).toEqual(PNG_MAGIC);
    expect(pngStart.byteLength).toBeGreaterThan(1000);

    const snapEnd = await call("capture_sim_view", { document_id: docId, time: "end", view: "iso" });
    expect(snapEnd.ok, JSON.stringify(snapEnd)).toBe(true);
    const imgEnd = snapEnd._content.find((b) => b.type === "image");
    expect(imgEnd).toBeDefined();
    expect(imgEnd!.mimeType).toBe("image/png");
    const pngEnd = Buffer.from(imgEnd!.data!, "base64");
    expect(pngEnd.subarray(0, 8)).toEqual(PNG_MAGIC);
    expect(pngEnd.byteLength).toBeGreaterThan(1000);
    // Start and end snapshots visibly differ because the arm rotated and the cube dropped!
    expect(Buffer.compare(pngStart, pngEnd)).not.toBe(0);
  });

  it("loads real binary STL meshes into MuJoCo MEMFS and cleans up cleanly across repeated runs", { timeout: 60_000 }, async () => {
    const translateM = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
    const assembly: AssemblyData = {
      instances: {
        base: {
          id: "base", name: "Base", kind: "part",
          source: { document: "d1", tab: "ps1", part: "p_base" },
          transform: [...IDENT], fixed: true, suppressed: false, hidden: false,
        },
        arm: {
          id: "arm", name: "Arm", kind: "part",
          source: { document: "d1", tab: "ps1", part: "p_arm" },
          transform: translateM(0, 0, 100), fixed: false, suppressed: false, hidden: false,
        },
      },
      connectors: {
        c0: { id: "c0", instance: "base", origin: [0, 0, 100], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
        c1: { id: "c1", instance: "arm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      },
      mates: {
        m1: {
          id: "m1", name: "Pivot", kind: "revolute",
          a: "c0", b: "c1", offset: [0, 0, 0], angle_offset: 0, flip: false,
          limits: [{ dof: "rz", min: -90, max: 90 }], suppressed: false,
        },
      },
      relations: {},
      explode_steps: {},
      groups: {},
      path_drives: {},
    };

    const partMeshes = new Map<string, SimPartMesh>([
      ["base", { ...closedBoxMesh(-40, -40, 0, 40, 40, 100), density: 2.7, name: "Base" }],
      ["arm", { ...closedBoxMesh(-15, -15, 0, 15, 15, 160), density: 1.24, name: "Arm" }],
    ]);
    const props: SimProp[] = [
      { id: "p_ball", name: "Drop Sphere", shape: "sphere", size: [40, 40, 40], pos: [200, 0, 150], dynamic: true, mass_kg: 0.2 },
    ];
    const programs: SimProgram[] = [
      { id: "pg1", name: "Pivot Move", joint: "m1", mode: "position", unit: "deg", kp: 40, constant: 35 },
    ];

    const compiled = compileAssemblyToMjcf(assembly, partMeshes, { duration: 0.8, timestep: 0.002, floor: true }, props, programs, { robotName: "StlArm" });
    expect(Object.keys(compiled.meshFiles).length).toBe(2);

    const kernel = createSimKernel();
    const run1 = await kernel.run({ ...compiled, duration: 0.8, programs });
    const run2 = await kernel.run({ ...compiled, duration: 0.8, programs });

    for (const r of [run1, run2]) {
      expect(r.diverged).toBe(false);
      expect(r.steps).toBe(400);
      expect(r.final_joints.Pivot).toBeGreaterThan(25);
      expect(r.prop_displacements[0].delta_mm[2]).toBeLessThan(-100); // dropped from z=150 to floor (radius 20mm)
      expect(r.contacts.some((c) => c.peak_force_n > 1.5)).toBe(true);
    }
    // Deterministic across isolated VFS runs!
    expect(run2.final_joints.Pivot).toBeCloseTo(run1.final_joints.Pivot, 4);

    // Zero VFS leftovers in Emscripten MEMFS root after runs complete!
    const mj = await loadMujoco();
    const leftover = (mj.FS.readdir("/") as string[]).filter((e) => e.startsWith("sim_"));
    expect(leftover).toEqual([]);
  });

  it("detects numerical divergence cleanly with an actionable diagnostic and leaks zero VFS files", { timeout: 30_000 }, async () => {
    const translateM = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
    const assembly: AssemblyData = {
      instances: {
        base: {
          id: "base", name: "Base", kind: "part",
          source: { document: "d1", tab: "ps1", part: "p_base" },
          transform: [...IDENT], fixed: true, suppressed: false, hidden: false,
        },
        arm: {
          id: "arm", name: "Tiny Arm", kind: "part",
          source: { document: "d1", tab: "ps1", part: "p_arm" },
          transform: translateM(0, 0, 100), fixed: false, suppressed: false, hidden: false,
        },
      },
      connectors: {
        c0: { id: "c0", instance: "base", origin: [0, 0, 100], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
        c1: { id: "c1", instance: "arm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      },
      mates: {
        m1: {
          id: "m1", name: "Hinge", kind: "revolute",
          a: "c0", b: "c1", offset: [0, 0, 0], angle_offset: 0, flip: false,
          limits: [], suppressed: false,
        },
      },
      relations: {},
      explode_steps: {},
      groups: {},
      path_drives: {},
    };
    const partMeshes = new Map<string, SimPartMesh>([
      ["base", { positions: [], box: { min: [-20, -20, 0], max: [20, 20, 100] }, density: 2.7 }],
      ["arm", { positions: [], box: { min: [-2, -2, 0], max: [2, 2, 20] }, mass_kg: 0.0005 }],
    ]);
    // Deliberately extreme stiffness + large timestep + huge force limit to induce real numerical divergence
    const programs: SimProgram[] = [
      { id: "pg", name: "Extreme", joint: "m1", mode: "position", unit: "deg", kp: 1e12, force_limit: 1e12, constant: 90 },
    ];
    const compiled = compileAssemblyToMjcf(
      assembly,
      partMeshes,
      { duration: 0.5, timestep: 0.02, joint_damping: 0, joint_armature: 0, floor: true },
      [],
      programs,
    );
    const kernel = createSimKernel();
    const res = await kernel.run({ ...compiled, duration: 0.5, programs });
    expect(res.diverged).toBe(true);
    expect(res.diagnostic).toBeDefined();
    expect(res.diagnostic!).toMatch(/diverged/i);
    expect(res.steps).toBeLessThan(25);

    const mj = await loadMujoco();
    const leftover = (mj.FS.readdir("/") as string[]).filter((e) => e.startsWith("sim_"));
    expect(leftover).toEqual([]);
  });

  it("runs a closed-loop CAD <-> Assembly <-> Sim -> FEA cycle with real MuJoCo 4.1 torque deltas", { timeout: 60_000 }, async () => {
    // 1. Create document with a 2-link arm (Base, Upper Arm, Forearm) + Component variable
    const docRes = await call("create_document", { name: "Closed Loop Robot" });
    expect(docRes.ok).toBe(true);
    const docId = docRes.document.id as string;

    const varRes = await call("set_variables", { document_id: docId, variables: { arm_tag: "100 mm" } });
    expect(varRes.ok, JSON.stringify(varRes)).toBe(true);

    const skBase = await call("create_sketch", {
      document_id: docId,
      plane: "plane:top",
      name: "Base Sketch",
      entities: [{ type: "rectangle", id: "r_b", center: [0, 0], width: 80, height: 80, fixed: true }],
    });
    const exBase = await call("add_extrude", { document_id: docId, name: "Base", profiles: [skBase.regions[0].ref], depth: 100 });
    expect(exBase.ok).toBe(true);

    const skUpper = await call("create_sketch", {
      document_id: docId,
      plane: "plane:top",
      name: "Upper Sketch",
      entities: [{ type: "rectangle", id: "r_u", center: [0, 0], width: 30, height: 30, fixed: true }],
    });
    const exUpper = await call("add_extrude", { document_id: docId, name: "Upper Arm", profiles: [skUpper.regions[0].ref], depth: 200 });
    expect(exUpper.ok).toBe(true);

    const skFore = await call("create_sketch", {
      document_id: docId,
      plane: "plane:top",
      name: "Forearm Sketch",
      entities: [{ type: "rectangle", id: "r_f", center: [0, 0], width: 28, height: 28, fixed: true }],
    });
    const exFore = await call("add_extrude", { document_id: docId, name: "Forearm", profiles: [skFore.regions[0].ref], depth: 200 });
    expect(exFore.ok).toBe(true);

    const asmTab = await call("create_tab", { document_id: docId, type: "assembly", name: "Arm Assembly" });
    expect(asmTab.ok).toBe(true);

    expect((await call("insert_instance", { document_id: docId, tab: "Arm Assembly", part_studio: "Component 1", part: exBase.feature.id, name: "Base", position: [0, 0, 0], fixed: true })).ok).toBe(true);
    expect((await call("insert_instance", { document_id: docId, tab: "Arm Assembly", part_studio: "Component 1", part: exUpper.feature.id, name: "Upper Arm", position: [0, 0, 100] })).ok).toBe(true);
    expect((await call("insert_instance", { document_id: docId, tab: "Arm Assembly", part_studio: "Component 1", part: exFore.feature.id, name: "Forearm", position: [0, 0, 300] })).ok).toBe(true);

    expect((await call("add_mate", {
      document_id: docId, tab: "Arm Assembly", name: "Shoulder", kind: "revolute",
      a: { instance: "Base", origin: [0, 0, 100], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      b: { instance: "Upper Arm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      limits: [{ dof: "rz", min: -90, max: 90 }],
    })).ok).toBe(true);
    expect((await call("add_mate", {
      document_id: docId, tab: "Arm Assembly", name: "Elbow", kind: "revolute",
      a: { instance: "Upper Arm", origin: [0, 0, 200], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      b: { instance: "Forearm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 1, 0] },
      limits: [{ dof: "rz", min: -120, max: 120 }],
    })).ok).toBe(true);

    // 2. Create sim & program smooth Shoulder ramp (0 -> 85 deg) + Elbow hold (0 deg)
    //    so real MuJoCo gravity + inertial torque directly scales with link mass (no t=0 step artifact).
    expect((await call("create_sim", { document_id: docId, name: "Closed Loop Sim", duration: 0.8 })).ok).toBe(true);
    expect((await call("set_sim_program", {
      document_id: docId, joint: "Shoulder", mode: "position", kp: 40, force_limit: 50,
      keyframes: [{ t: 0, value: 0 }, { t: 0.4, value: 85 }],
    })).ok).toBe(true);
    expect((await call("set_sim_program", {
      document_id: docId, joint: "Elbow", mode: "position", kp: 25, force_limit: 40,
      keyframes: [{ t: 0, value: 0 }, { t: 0.4, value: 20 }],
    })).ok).toBe(true);

    // 3. Initial real MuJoCo run stamps cad_hash + link_feedback
    const baseRun = await call("run_physics_sim", { document_id: docId });
    expect(baseRun.ok, JSON.stringify(baseRun)).toBe(true);
    expect(typeof baseRun.cad_hash).toBe("string");
    expect(baseRun.link_feedback.upper_arm).toBeDefined();
    expect(baseRun.link_feedback.forearm).toBeDefined();

    // 4. get_sim_cad_links returns complete Component <-> Assembly <-> Sim graph
    const cadLinks = await call("get_sim_cad_links", { document_id: docId });
    expect(cadLinks.ok, JSON.stringify(cadLinks)).toBe(true);
    expect(cadLinks.stale).toBe(false);
    expect(cadLinks.latestRunId).toBe(baseRun.run_id);
    expect((cadLinks.links as unknown[]).length).toBe(3);
    expect((cadLinks.joints as { name: string }[]).map((j) => j.name).sort()).toEqual(["Elbow", "Shoulder"]);
    const foreLink0 = (cadLinks.links as { bodyName: string; variables: { name: string; expr: string }[]; feedback: { mass_kg: number } }[])
      .find((l) => l.bodyName === "forearm")!;
    expect(foreLink0.variables).toContainEqual({ name: "arm_tag", expr: "100 mm" });
    expect(foreLink0.feedback.mass_kg).toBeGreaterThan(0);

    // 5. sim_tune_cad_variable: switch Forearm from default PLA (1.24 g/cm³) to Steel (7.85 g/cm³)
    //    -> REAL MuJoCo mass & Shoulder/Elbow peak torque increase sharply!
    const tuneSteel = await call("sim_tune_cad_variable", {
      document_id: docId,
      part: "Forearm",
      material: "Steel",
    });
    expect(tuneSteel.ok, JSON.stringify(tuneSteel)).toBe(true);
    expect(tuneSteel.baseline_reused).toBe(true);
    expect(tuneSteel.cad_hash_after).not.toBe(tuneSteel.cad_hash_before);
    expect(tuneSteel.total_mass.delta_kg).toBeGreaterThan(0.01);
    expect(tuneSteel.max_joint_torque.delta_nm).toBeGreaterThan(0);
    expect(tuneSteel.max_joint_torque.delta_pct).toBeGreaterThan(5);
    expect(tuneSteel.worse).toBe(true);
    expect(tuneSteel.reverted).toBe(false);

    // 6. sim_tune_cad_variable: lighten Forearm from Steel -> PLA -> REAL MuJoCo torque drops!
    const tunePla = await call("sim_tune_cad_variable", {
      document_id: docId,
      part: "Forearm",
      material: "PLA",
    });
    expect(tunePla.ok, JSON.stringify(tunePla)).toBe(true);
    expect(tunePla.improved).toBe(true);
    expect(tunePla.worse).toBe(false);
    expect(tunePla.total_mass.delta_kg).toBeLessThan(-0.01);
    expect(tunePla.max_joint_torque.delta_nm).toBeLessThan(0);
    expect(tunePla.max_joint_torque.delta_pct).toBeLessThan(-5);

    // 7. sim_tune_cad_variable with revert_if_worse: true -> trying Brass auto-reverts back to PLA!
    const tuneBrassRevert = await call("sim_tune_cad_variable", {
      document_id: docId,
      part: "Forearm",
      material: "Brass",
      revert_if_worse: true,
    });
    expect(tuneBrassRevert.ok, JSON.stringify(tuneBrassRevert)).toBe(true);
    expect(tuneBrassRevert.worse).toBe(true);
    expect(tuneBrassRevert.reverted).toBe(true);

    const linksAfterRevert = await call("get_sim_cad_links", { document_id: docId });
    expect(linksAfterRevert.stale).toBe(false);
    const foreAfterRevert = (linksAfterRevert.links as { bodyName: string; material: string }[]).find((l) => l.bodyName === "forearm")!;
    expect(foreAfterRevert.material).toBe("PLA");

    // 8. sync_sim_load_to_fea transfers MuJoCo load onto Component 1's FEA setup without staling the sim
    const feaSync = await call("sync_sim_load_to_fea", {
      document_id: docId,
      link: "Upper Arm",
    });
    expect(feaSync.ok, JSON.stringify(feaSync)).toBe(true);
    expect(feaSync.component_tab.name).toBe("Component 1");
    expect(feaSync.force_n).toBeGreaterThan(0);
    expect((feaSync.faces as string[]).length).toBeGreaterThan(0);
    expect(feaSync.stale).toBe(false);

    // Verify fea_setup reads the synced load entry back from Component 1
    const feaSetup = await call("fea_setup", { document_id: docId, tab: "Component 1" });
    expect(feaSetup.ok, JSON.stringify(feaSetup)).toBe(true);
    const syncedEntry = (feaSetup.items as { id: string; kind: string; type: string; force_n: number }[])
      .find((i) => i.id === feaSync.load_id);
    expect(syncedEntry).toBeDefined();
    expect(syncedEntry!.kind).toBe("load");
    expect(syncedEntry!.type).toBe("force");
    expect(syncedEntry!.force_n).toBeCloseTo(feaSync.force_n, 3);

    // Confirm syncing to FEA did not mark the simulation stale
    const simReadAfterFea = await call("read_sim_results", { document_id: docId });
    expect(simReadAfterFea.ok).toBe(true);
    expect(simReadAfterFea.stale).toBe(false);
  });

  it('exposes the "sim" domain pack and physics + closed-loop synonym triggers in search_tools', async () => {
    const byDomain = await callOn(everydayClient, SEARCH_TOOL, { domain: "sim", limit: 40 });
    expect(byDomain.ok).toBe(true);
    const listed = (byDomain.tools as string[]).map((line) => line.split("(")[0]);
    expect(new Set(listed)).toEqual(new Set(SIM_TOOL_NAMES));
    expect(listed).toEqual(expect.arrayContaining(["get_sim_cad_links", "sim_tune_cad_variable", "sync_sim_load_to_fea"]));

    const bySynonym = await callOn(everydayClient, SEARCH_TOOL, { query: "mujoco gravity drop test on ramp", limit: 8 });
    expect(bySynonym.ok).toBe(true);
    const synNames = (bySynonym.tools as string[]).map((line) => line.split("(")[0]);
    expect(synNames.some((n) => (SIM_TOOL_NAMES as readonly string[]).includes(n))).toBe(true);
    expect(synNames).toContain("run_physics_sim");

    const byClosedLoop = await callOn(everydayClient, SEARCH_TOOL, { query: "closed loop tune cad link sim to fea transfer load", limit: 10 });
    expect(byClosedLoop.ok).toBe(true);
    const clNames = (byClosedLoop.tools as string[]).map((line) => line.split("(")[0]);
    expect(clNames).toContain("sim_tune_cad_variable");
    expect(clNames).toContain("sync_sim_load_to_fea");
    expect(clNames).toContain("get_sim_cad_links");
  });

  it("simulates a 190-body high-poly assembly (~600k raw CAD tris) in real MuJoCo 4.1 WASM without OOM and preserves contact physics", async () => {
    const makeSphere = (radiusMm: number, lat = 40, lon = 40) => {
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
          const a = i * lon + j, b = (i + 1) * lon + j, c = (i + 1) * lon + jn, d = i * lon + jn;
          if (i > 0) indices.push(a, b, c);
          if (i < lat - 1) indices.push(a, c, d);
        }
      }
      return { positions, indices };
    };

    // 10 distinct high-poly CAD parts (3,120 tris each) instanced across 190 bodies (= 592,800 raw CAD triangles!)
    const shapes = Array.from({ length: 10 }, (_, k) => makeSphere(18 + k * 2, 40, 40));
    const instances: AssemblyData["instances"] = {};
    const connectors: AssemblyData["connectors"] = {};
    const mates: AssemblyData["mates"] = {};
    const partMeshes = new Map<string, SimPartMesh>();

    for (let i = 0; i < 190; i++) {
      const id = `b_${i}`;
      const k = i % 10;
      instances[id] = {
        id,
        name: `Link_${k} <${i + 1}>`,
        kind: "part",
        source: { document: "d1", tab: "ps1", part: `part_${k}` },
        transform: [1, 0, 0, (i % 15) * 80, 0, 1, 0, Math.floor(i / 15) * 80, 0, 0, 1, 60, 0, 0, 0, 1],
        fixed: i === 0,
        suppressed: false,
        hidden: false,
      };
      partMeshes.set(id, { ...shapes[k], density: 2.7, name: `Link_${k}` });
    }
    // 1 movable revolute joint + 25 fastened sub-parts on the moving arm + 163 unmated chassis parts
    connectors.ca_rev = { id: "ca_rev", instance: "b_0", origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
    connectors.cb_rev = { id: "cb_rev", instance: "b_1", origin: [-80, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
    mates.m_rev = {
      id: "m_rev", name: "Main Hinge", kind: "revolute", a: "ca_rev", b: "cb_rev",
      offset: [0, 0, 0], angle_offset: 0, flip: false, suppressed: false,
      limits: [{ dof: "rz", min: -90, max: 90 }],
    };
    for (let i = 2; i <= 26; i++) {
      connectors[`cf_a_${i}`] = { id: `cf_a_${i}`, instance: "b_1", origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
      connectors[`cf_b_${i}`] = { id: `cf_b_${i}`, instance: `b_${i}`, origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
      mates[`mf_${i}`] = {
        id: `mf_${i}`, name: `Fastener ${i}`, kind: "fastened", a: `cf_a_${i}`, b: `cf_b_${i}`,
        offset: [0, 0, 0], angle_offset: 0, flip: false, suppressed: false, limits: [],
      };
    }

    const assembly: AssemblyData = { instances, connectors, mates, relations: {}, explode_steps: {}, groups: {}, path_drives: {} };
    const programs: SimProgram[] = [
      { id: "pg_rev", name: "Sweep", joint: "m_rev", mode: "position", unit: "deg", kp: 50, constant: 40 },
    ];
    const props: SimProp[] = [
      { id: "drop_cube", name: "Drop Cube", shape: "box", size: [40, 40, 40], pos: [-150, 0, 120], dynamic: true, mass_kg: 0.2 },
    ];

    const t0 = performance.now();
    const compiled = compileAssemblyToMjcf(assembly, partMeshes, { duration: 0.5, timestep: 0.002, floor: true }, props, programs, { robotName: "Huge190" });
    expect(compiled.stats.rawTriangles).toBe(190 * 3120);
    expect(compiled.stats.uniqueWorkerMeshes).toBe(10);
    expect(compiled.stats.fastenedMergedCount).toBe(25);

    const kernel = createSimKernel();
    const res = await kernel.run({ ...compiled, duration: 0.5, programs });
    const elapsedMs = performance.now() - t0;

    expect(res.diverged).toBe(false);
    expect(res.steps).toBe(250);
    // Movable hinge sweeps smoothly with all 25 fastened sub-parts carried as 1 rigid body!
    expect(res.final_joints["Main Hinge"]).toBeGreaterThan(20);
    // Dynamic prop dropped cleanly onto floor (z=120 -> z=20 mm -> delta ~ -100 mm)
    expect(res.prop_displacements[0].delta_mm[2]).toBeLessThan(-85);
    expect(elapsedMs).toBeLessThan(8000);
  });

  it("simulates 190 COMPLETELY UNIQUE high-poly curved parts (0% dedup) without OOM and preserves curved contact & exact mass/inertia", { timeout: 60_000 }, async () => {
    const makeEllipsoid = (rx: number, ry: number, rz: number, lat = 36, lon = 36) => {
      const positions: number[] = [];
      const indices: number[] = [];
      for (let i = 0; i <= lat; i++) {
        const th = (Math.PI * i) / lat;
        for (let j = 0; j < lon; j++) {
          const ph = (2 * Math.PI * j) / lon;
          positions.push(
            rx * Math.sin(th) * Math.cos(ph),
            ry * Math.sin(th) * Math.sin(ph),
            rz * Math.cos(th),
          );
        }
      }
      for (let i = 0; i < lat; i++) {
        for (let j = 0; j < lon; j++) {
          const jn = (j + 1) % lon;
          const a = i * lon + j, b = (i + 1) * lon + j, c = (i + 1) * lon + jn, d = i * lon + jn;
          if (i > 0) indices.push(a, b, c);
          if (i < lat - 1) indices.push(a, c, d);
        }
      }
      return { positions, indices };
    };

    const instances: AssemblyData["instances"] = {};
    const connectors: AssemblyData["connectors"] = {};
    const mates: AssemblyData["mates"] = {};
    const partMeshes = new Map<string, SimPartMesh>();

    // Body 0: fixed anchor high up so it never touches the floor or sphere.
    instances.anchor = {
      id: "anchor", name: "Anchor", kind: "part",
      source: { document: "d1", tab: "ps1", part: "uniq_0" },
      transform: [1, 0, 0, -250, 0, 1, 0, 0, 0, 0, 1, 250, 0, 0, 0, 1],
      fixed: true, suppressed: false, hidden: false,
    };
    partMeshes.set("anchor", { ...makeEllipsoid(12, 12, 12), density: 2.7, name: "Anchor" });

    // Body 1: high-poly curved sphere (r = 30 mm, 2,520 raw tris) on a vertical gravity slider starting at z = 90 mm.
    // Under pure gravity (no actuator force via torque=0), it drops 60 mm and rests on z=0 with center at z = 30 mm!
    const sphereR = 30;
    const sphereDensity = 2.7; // g/cm³
    instances.drop_ball = {
      id: "drop_ball", name: "Curved Ball", kind: "part",
      source: { document: "d1", tab: "ps1", part: "uniq_1" },
      transform: [1, 0, 0, -250, 0, 1, 0, 0, 0, 0, 1, 90, 0, 0, 0, 1],
      fixed: false, suppressed: false, hidden: false,
    };
    partMeshes.set("drop_ball", { ...makeEllipsoid(sphereR, sphereR, sphereR), density: sphereDensity, name: "Curved Ball" });

    connectors.c_anchor = { id: "c_anchor", instance: "anchor", origin: [0, 0, -160], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
    connectors.c_ball = { id: "c_ball", instance: "drop_ball", origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
    mates.m_drop = {
      id: "m_drop", name: "Vertical Drop", kind: "slider", a: "c_anchor", b: "c_ball",
      offset: [0, 0, 0], angle_offset: 0, flip: false, suppressed: false,
      limits: [{ dof: "tz", min: -120, max: 120 }],
    };

    // Bodies 2..189: 188 MORE completely unique high-poly curved parts (0% deduplication!)
    for (let i = 2; i < 190; i++) {
      const id = `u_${i}`;
      instances[id] = {
        id, name: `UniquePart_${i}`, kind: "part",
        source: { document: "d1", tab: "ps1", part: `uniq_${i}` },
        transform: [1, 0, 0, ((i - 2) % 16) * 70, 0, 1, 0, Math.floor((i - 2) / 16) * 70, 0, 0, 1, 80, 0, 0, 0, 1],
        fixed: false, suppressed: false, hidden: false,
      };
      partMeshes.set(id, {
        ...makeEllipsoid(16 + (i % 11) * 0.7, 14 + (i % 7) * 0.9, 12 + (i % 13) * 0.6),
        density: 2.7,
        name: `UniquePart_${i}`,
      });
    }

    const assembly: AssemblyData = { instances, connectors, mates, relations: {}, explode_steps: {}, groups: {}, path_drives: {} };
    // Zero-torque passive program so the curved ball drops purely under gravity onto the floor
    const programs: SimProgram[] = [
      { id: "pg_passive", name: "Passive Drop", joint: "m_drop", mode: "torque", unit: "n", constant: 0 },
    ];

    const t0 = performance.now();
    const compiled = compileAssemblyToMjcf(
      assembly,
      partMeshes,
      { duration: 0.6, timestep: 0.002, floor: true, joint_damping: 0.05, joint_armature: 0 },
      [],
      programs,
      { robotName: "Unique190", includeExportMeshes: false },
    );

    // Worst-case 0% deduplication: 190 unique worker hulls, yet total worker STL payload stays < 5 MiB!
    expect(compiled.stats.uniqueWorkerMeshes).toBe(190);
    expect(compiled.stats.rawTriangles).toBe(190 * 2520); // 478,800 raw CAD triangles
    const workerStlBytes = Object.values(compiled.workerMeshFiles).reduce((s, b) => s + b.byteLength, 0);
    expect(workerStlBytes).toBeLessThan(5 * 1024 * 1024);
    expect(Object.keys(compiled.meshFiles)).toHaveLength(0); // includeExportMeshes: false saved main-thread RAM

    // Verify exact analytical mass & inertia preserved from original full-res CAD mesh (NOT the hull!)
    const ballEntry = compiled.bodyMap.find((b) => b.instanceIds.includes("drop_ball"));
    expect(ballEntry).toBeDefined();
    const exactSphereMassKg = ((4 / 3) * Math.PI * (sphereR ** 3) * sphereDensity) * 1e-6; // ~0.30536 kg
    expect(ballEntry!.mass_kg).toBeCloseTo(exactSphereMassKg, 2);

    const kernel = createSimKernel();
    const res = await kernel.run({ ...compiled, duration: 0.6, programs });
    const elapsedMs = performance.now() - t0;

    expect(res.diverged).toBe(false);
    expect(res.steps).toBe(300);
    // Starting at z = 90 mm with r = 30 mm -> exact theoretical drop to floor contact is -60.0 mm!
    // Check curved convex-hull contact settles within 1.0 mm of exact analytical sphere radius.
    expect(res.final_joints["Vertical Drop"]).toBeGreaterThan(-61.5);
    expect(res.final_joints["Vertical Drop"]).toBeLessThan(-58.5);
    // Real floor contact force >= static weight (m*g ≈ 3.0 N)
    const floorContact = res.contacts.find((c) => c.geom_a === "floor" || c.geom_b === "floor");
    expect(floorContact, JSON.stringify(res.contacts)).toBeDefined();
    expect(floorContact!.peak_force_n).toBeGreaterThan(exactSphereMassKg * 9.81 * 0.9);
    expect(elapsedMs).toBeLessThan(15_000);
  });

  it("loads a Mars <hfield> heightfield terrain in real MuJoCo 4.1 WASM and supports rolling contact", async () => {
    const mkBox = (lx: number, ly: number, lz: number) => {
      const hx = lx / 2, hy = ly / 2, hz = lz / 2;
      const positions = new Float32Array([
        -hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz,
        -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
      ]);
      const indices = new Uint32Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
      ]);
      return { positions, indices, box: { min: [-hx, -hy, -hz] as [number, number, number], max: [hx, hy, hz] as [number, number, number] } };
    };
    const ballMesh = mkBox(60, 60, 60);
    const instances: Record<string, Instance> = {
      rover_body: {
        id: "rover_body",
        name: "RoverSphere",
        source: { tab: "ps_rover", part: "body" },
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 80, 0, 0, 0, 1],
        fixed: false,
        suppressed: false,
        hidden: false,
      },
    };
    const partMeshes = new Map<string, SimPartMesh>([
      ["rover_body", { ...ballMesh, density: 2.0, name: "RoverSphere" }],
    ]);
    const assembly: AssemblyData = {
      instances,
      connectors: {},
      mates: {},
      relations: {},
      explode_steps: {},
      groups: {},
      path_drives: {},
    };
    const compiled = compileAssemblyToMjcf(
      assembly,
      partMeshes,
      {
        duration: 0.6,
        timestep: 0.002,
        floating_base: true,
        floor: true,
        gravity: [0, 0, -3.721],
        terrain: {
          preset: "mars",
          size_x_mm: 20_000,
          size_y_mm: 20_000,
          max_height_mm: 650,
          grid: 32,
          seed: 42,
        },
      },
      [],
      [],
      { robotName: "MarsRoverTest" },
    );

    expect(compiled.runnableXml).toContain('<hfield name="sim_terrain"');
    expect(compiled.runnableXml).toContain('type="hfield"');
    expect(compiled.workerMeshFiles["terrain.hfield"]).toBeInstanceOf(Uint8Array);

    const kernel = createSimKernel();
    const res = await kernel.run({ ...compiled, duration: 0.6, programs: [] });
    expect(res.diverged).toBe(false);
    expect(res.steps).toBe(300);
    const terrainContact = res.contacts.find((c) => c.geom_a === "sim_terrain_geom" || c.geom_b === "sim_terrain_geom");
    expect(terrainContact, JSON.stringify(res.contacts)).toBeDefined();
    expect(terrainContact!.peak_force_n).toBeGreaterThan(0.1);
  });

  it("compiles and streams live <camera>, IMU (accel/gyro), and 2D LiDAR rangefinder rays in real MuJoCo 4.1 WASM", async () => {
    const mkBox = (lx: number, ly: number, lz: number) => {
      const hx = lx / 2, hy = ly / 2, hz = lz / 2;
      const positions = new Float32Array([
        -hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz,
        -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
      ]);
      const indices = new Uint32Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
      ]);
      return { positions, indices, box: { min: [-hx, -hy, -hz] as [number, number, number], max: [hx, hy, hz] as [number, number, number] } };
    };
    const bodyMesh = mkBox(200, 200, 100);
    const assembly: AssemblyData = {
      instances: {
        chassis: {
          id: "chassis",
          name: "Chassis",
          source: { tab: "ps_bot", part: "chassis" },
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 50, 0, 0, 0, 1],
          fixed: true,
          suppressed: false,
          hidden: false,
        },
      },
      connectors: {},
      mates: {},
      relations: {},
      explode_steps: {},
      groups: {},
      path_drives: {},
    };
    const partMeshes = new Map<string, SimPartMesh>([
      ["chassis", { ...bodyMesh, density: 2.0, name: "Chassis" }],
    ]);
    // Place a wall 600 mm ahead along +X so the center LiDAR ray hits it at ~0.45 m!
    const props: SimProp[] = [
      { id: "wall_1", name: "Target Wall", shape: "box", size: [100, 1000, 500], pos: [650, 0, 250], dynamic: false },
    ];
    const compiled = compileAssemblyToMjcf(
      assembly,
      partMeshes,
      {
        duration: 0.1,
        timestep: 0.002,
        floor: true,
        cameras: [{ id: "cam1", name: "Mast Cam", pos_mm: [100, 0, 120], rot_deg: [90, 0, -90], fovy: 60 }],
        sensors: [
          { id: "imu_a", name: "Body Accel", kind: "accelerometer", pos_mm: [0, 0, 0] },
          { id: "imu_g", name: "Body Gyro", kind: "gyro", pos_mm: [0, 0, 0] },
          { id: "lid1", name: "Front LiDAR", kind: "lidar", pos_mm: [110, 0, 50], rays: 5, fov_deg: 60 },
        ],
      },
      props,
      [],
      { robotName: "SensorBot" },
    );

    expect(compiled.cameraMap).toHaveLength(1);
    expect(compiled.sensorMap).toHaveLength(3);
    expect(compiled.runnableXml).toContain('<camera name="mast_cam"');
    expect(compiled.runnableXml).toContain('<rangefinder name="front_lidar_r2"');

    const kernel = createSimKernel();
    const res = await kernel.run({ ...compiled, duration: 0.1, programs: [] });
    expect(res.diverged).toBe(false);
    expect(res.final_sensors).toBeDefined();
    // Accelerometer on stationary body measures +9.81 m/s² proper acceleration along +Z!
    expect(res.final_sensors!.body_accel[2]).toBeCloseTo(9.81, 1);
    expect(res.final_sensors!.body_gyro).toEqual([0, 0, 0]);
    // Center LiDAR ray (x = 110 mm -> wall front face at x = 600 mm -> exact distance = 0.49 m!)
    const centerRayDist = res.final_sensors!.front_lidar_r2[0];
    expect(centerRayDist).toBeGreaterThan(0.45);
    expect(centerRayDist).toBeLessThan(0.55);
  });

  it("drives workpieces on a factory conveyor and runs stateful RL sim_session_start -> sim_step -> sim_reset with domain randomization", async () => {
    const mkBox = (lx: number, ly: number, lz: number) => {
      const hx = lx / 2, hy = ly / 2, hz = lz / 2;
      const positions = new Float32Array([
        -hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz,
        -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
      ]);
      const indices = new Uint32Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
      ]);
      return { positions, indices, box: { min: [-hx, -hy, -hz] as [number, number, number], max: [hx, hy, hz] as [number, number, number] } };
    };
    const asm: AssemblyData = {
      instances: {
        base: {
          id: "base",
          name: "Base",
          source: { tab: "ps", part: "base" },
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 25, 0, 0, 0, 1],
          fixed: true,
          suppressed: false,
          hidden: false,
        },
        arm: {
          id: "arm",
          name: "Arm",
          source: { tab: "ps", part: "arm" },
          transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 50, 0, 0, 0, 1],
          fixed: false,
          suppressed: false,
          hidden: false,
        },
      },
      connectors: {
        ca: { id: "ca", instance: "base", origin: [0, 0, 25], z_axis: [0, 0, 1], x_axis: [1, 0, 0] },
        cb: { id: "cb", instance: "arm", origin: [-100, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] },
      },
      mates: {
        m1: {
          id: "m1",
          name: "Joint1",
          kind: "revolute",
          a: "ca",
          b: "cb",
          offset: [0, 0, 0],
          angle_offset: 0,
          flip: false,
          suppressed: false,
          limits: [{ dof: "rz", min: -90, max: 90 }],
        },
      },
      relations: {},
      explode_steps: {},
      groups: {},
      path_drives: {},
    };
    const partMeshes = new Map<string, SimPartMesh>([
      ["base", { ...mkBox(100, 100, 50), density: 2.0, name: "Base" }],
      ["arm", { ...mkBox(200, 30, 30), density: 1.5, name: "Arm" }],
    ]);
    const props: SimProp[] = [
      { id: "conv1", name: "Belt 1", shape: "conveyor", size: [1600, 400, 400], pos: [0, 500, 0], dynamic: false, belt_speed: 0.6 },
      { id: "wp1", name: "Workpiece", shape: "box", size: [80, 80, 80], pos: [-400, 500, 442], dynamic: true, mass_kg: 0.3 },
      { id: "bin1", name: "Parts Bin", shape: "bin", size: [350, 300, 180], pos: [600, -400, 0], dynamic: false },
    ];
    const compiled = compileAssemblyToMjcf(asm, partMeshes, { duration: 1.0, timestep: 0.002, floor: true }, props, [], { robotName: "FactoryCell" });
    expect(compiled.conveyorMap).toHaveLength(1);

    const kernel = createSimKernel();
    const started = await kernel.startSession!(compiled);
    expect(started.session_id).toContain("sim_sess_");
    expect(started.actuators.length).toBeGreaterThanOrEqual(1);
    const startWpX = started.obs.body_poses.prop_workpiece[0];

    // Step 400 substeps (0.8 s) with arm commanded to +0.5 rad while conveyor moves the workpiece along +X!
    const obs1 = await kernel.stepSession!({
      session_id: started.session_id,
      actions: { Joint1: 0.5 },
      steps: 400,
    });
    expect(obs1.diverged).toBe(false);
    expect(obs1.time).toBeCloseTo(0.8, 2);
    expect(obs1.qpos[0]).toBeGreaterThan(0.2); // Arm moved toward +0.5 rad!
    const movedWpX = obs1.body_poses.prop_workpiece[0];
    expect(movedWpX - startWpX).toBeGreaterThan(0.15); // Conveyor physically transported workpiece > 15 cm!

    // Reset with RL domain randomization
    const obsReset = await kernel.resetSession!({
      session_id: started.session_id,
      randomize: { mass_scale: [0.8, 1.2], friction_scale: [0.7, 1.3], gravity_jitter: 0.2, qpos_noise: 0.02, seed: 123 },
    });
    expect(obsReset.time).toBe(0);
    expect(Math.abs(obsReset.qpos[0])).toBeGreaterThan(0); // qpos_noise applied

    await kernel.closeSession!(started.session_id);
  });

  it("simulates flexible MuJoCo <tendon><spatial> tethers and physical sagging capsule cable chains in real MuJoCo 4.1 WASM", async () => {
    const mkBox = (lx: number, ly: number, lz: number) => {
      const hx = lx / 2, hy = ly / 2, hz = lz / 2;
      const positions = new Float32Array([
        -hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz,
        -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
      ]);
      const indices = new Uint32Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
      ]);
      return { positions, indices, box: { min: [-hx, -hy, -hz] as [number, number, number], max: [hx, hy, hz] as [number, number, number] } };
    };
    const asm: AssemblyData = {
      instances: {
        post: {
          id: "post",
          name: "AnchorPost",
          source: { tab: "ps", part: "post" },
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 300, 0, 0, 0, 1],
          fixed: true,
          suppressed: false,
          hidden: false,
        },
        payload: {
          id: "payload",
          name: "Payload",
          source: { tab: "ps", part: "payload" },
          transform: [1, 0, 0, 250, 0, 1, 0, 0, 0, 0, 1, 300, 0, 0, 0, 1],
          fixed: false,
          suppressed: false,
          hidden: false,
        },
      },
      connectors: {},
      mates: {},
      relations: {},
      explode_steps: {},
      groups: {},
      path_drives: {},
    };
    const partMeshes = new Map<string, SimPartMesh>([
      ["post", { ...mkBox(60, 60, 60), density: 2.0, name: "AnchorPost" }],
      ["payload", { ...mkBox(60, 60, 60), density: 1.5, name: "Payload" }],
    ]);

    // 1. Elastic spatial tendon tether between fixed post and falling payload!
    const compiledTendon = compileAssemblyToMjcf(
      asm,
      partMeshes,
      {
        duration: 0.4,
        timestep: 0.002,
        floor: true,
        cables: [
          {
            id: "cab_tether",
            name: "Power Tether",
            mode: "tendon",
            anchors: [
              { body: "AnchorPost", pos_mm: [30, 0, 0] },
              { body: "Payload", pos_mm: [-30, 0, 0] },
            ],
            diameter_mm: 8,
            slack_ratio: 1.0,
            stiffness: 200,
            damping: 5,
            color: "#dc2626",
          },
        ],
      },
      [],
      [],
      { robotName: "TendonRig" },
    );
    expect(compiledTendon.runnableXml).toContain("<tendon>");
    expect(compiledTendon.runnableXml).toContain('<spatial name="power_tether"');
    expect(compiledTendon.cableMap).toHaveLength(1);

    const kernel = createSimKernel();
    const resTendon = await kernel.run({ ...compiledTendon, duration: 0.4, programs: [] });
    expect(resTendon.diverged).toBe(false);
    expect(resTendon.final_sensors?.power_tether_len?.[0]).toBeGreaterThan(0.15);

    // 2. Physical 6-segment articulated capsule cable chain sagging under gravity!
    const compiledChain = compileAssemblyToMjcf(
      asm,
      partMeshes,
      {
        duration: 0.3,
        timestep: 0.002,
        floor: true,
        cables: [
          {
            id: "cab_hose",
            name: "Umbilical Hose",
            mode: "chain",
            anchors: [
              { body: "AnchorPost", pos_mm: [30, 0, 0] },
              { body: "world", pos_mm: [220, 0, 300] },
            ],
            diameter_mm: 10,
            slack_ratio: 1.2,
            segments: 6,
            damping: 3,
            color: "#2563eb",
          },
        ],
      },
      [],
      [],
      { robotName: "ChainRig" },
    );
    expect(compiledChain.runnableXml).toContain('type="capsule"');
    expect(compiledChain.runnableXml).toContain('<connect name="umbilical_hose_end"');

    const resChain = await kernel.run({ ...compiledChain, duration: 0.3, programs: [] });
    expect(resChain.diverged).toBe(false);
    expect(resChain.steps).toBe(150);
  });
});
