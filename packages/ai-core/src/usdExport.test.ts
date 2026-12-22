import { describe, expect, it } from "vitest";
import type { AssemblyData } from "./assembly";
import type { SimPartMesh, SimProp } from "./sim";
import { compileAssemblyToUsd } from "./usdExport";

function boxMesh(lx: number, ly: number, lz: number) {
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
}

describe("OpenUSD (.usda / .usdz) exporter for NVIDIA Isaac Sim", () => {
  it("exports an articulated robot with UsdPhysics, DriveAPI, Camera, Mars Terrain, Props, and 64-byte-aligned .usdz", () => {
    const asm: AssemblyData = {
      instances: {
        base: {
          id: "base",
          name: "Chassis",
          source: { tab: "ps1", part: "base" },
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 50, 0, 0, 0, 1],
          fixed: false,
          suppressed: false,
          hidden: false,
        },
        arm: {
          id: "arm",
          name: "Arm",
          source: { tab: "ps1", part: "arm" },
          transform: [1, 0, 0, 120, 0, 1, 0, 0, 0, 0, 1, 100, 0, 0, 0, 1],
          fixed: false,
          suppressed: false,
          hidden: false,
        },
      },
      connectors: {
        ca: { id: "ca", instance: "base", origin: [80, 0, 50], z_axis: [0, 0, 1], x_axis: [1, 0, 0] },
        cb: { id: "cb", instance: "arm", origin: [-40, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] },
      },
      mates: {
        m1: {
          id: "m1",
          name: "Shoulder",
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
      ["base", { ...boxMesh(200, 160, 80), density: 2.7, name: "Chassis", color: "#3b82f6" }],
      ["arm", { ...boxMesh(160, 40, 40), density: 1.24, name: "Arm", color: "#f97316" }],
    ]);
    const props: SimProp[] = [
      { id: "p1", name: "Crate", shape: "box", size: [100, 100, 100], pos: [400, 0, 50], dynamic: true, mass_kg: 0.5 },
    ];

    const out = compileAssemblyToUsd(
      asm,
      partMeshes,
      {
        floating_base: true,
        gravity: [0, 0, -3.721],
        terrain: { preset: "mars", size_x_mm: 10_000, size_y_mm: 10_000, max_height_mm: 400, grid: 16, seed: 7 },
        cameras: [{ id: "cam1", name: "Mast Cam", pos_mm: [80, 0, 100], fovy: 65 }],
      },
      props,
      [],
      { robotName: "Mars Rover" },
    );

    expect(out.usda).toContain("#usda 1.0");
    expect(out.usda).toContain('upAxis = "Z"');
    expect(out.usda).toContain("metersPerUnit = 1");
    expect(out.usda).toContain("float physics:gravityMagnitude = 3.721");
    expect(out.usda).toContain('prepend apiSchemas = ["PhysicsArticulationRootAPI"]');
    expect(out.usda).toContain("PhysicsRigidBodyAPI");
    expect(out.usda).toContain("PhysicsMassAPI");
    expect(out.usda).toContain("def PhysicsRevoluteJoint");
    expect(out.usda).toContain("PhysicsDriveAPI:angular");
    expect(out.usda).toContain("float physics:lowerLimit = -90");
    expect(out.usda).toContain("float physics:upperLimit = 90");
    expect(out.usda).toContain('def Camera "mast_cam"');
    expect(out.usda).toContain('def Mesh "Terrain"');
    expect(out.usda).toContain('def Scope "Props"');
    expect(out.stats.links).toBe(2);
    expect(out.stats.joints).toBe(1);
    expect(out.stats.cameras).toBe(1);
    expect(out.stats.hasTerrain).toBe(true);

    // Verify USDZ spec: PK\x03\x04 local header, STORE method (0), and exact 64-byte data offset alignment!
    const view = new DataView(out.usdz.buffer, out.usdz.byteOffset, out.usdz.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(8, true)).toBe(0); // STORE uncompressed
    const nameLen = view.getUint16(26, true);
    const extraLen = view.getUint16(28, true);
    const dataOffset = 30 + nameLen + extraLen;
    expect(dataOffset % 64).toBe(0);
    const extracted = new TextDecoder().decode(out.usdz.subarray(dataOffset, dataOffset + view.getUint32(18, true)));
    expect(extracted).toBe(out.usda);
  });
});
