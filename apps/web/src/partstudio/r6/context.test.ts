import { describe, expect, it } from "vitest";
import type { Document } from "../../doc/types";
import type { RegenBody } from "../regen";
import { captureGeom, captureInstances, classifyPolyline, geomChanged, ghostBodies, IDENTITY, instancesChanged, invert, multiply, newContext, parseGhostRef, recapture, refKey, type M16, type StudioContext } from "./context";

const at = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

function doc(motorZ: number, cfg = "NEMA17-48"): Document {
  return {
    id: "d", name: "Arm", units: "mm",
    tabs: {
      motor: { id: "motor", name: "Motor", order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
      plate: { id: "plate", name: "Plate", order: "b", kind: { type: "part_studio", variables: {}, features: {} } },
      asm: {
        id: "asm", name: "Arm assembly", order: "c",
        kind: {
          type: "assembly",
          collections: {
            instances: {
              m1: { id: "m1", name: "NEMA 17", kind: "part", source: { tab: "motor", part: "ex", configuration: cfg }, transform: at(0, 0, motorZ), fixed: true, suppressed: false, hidden: false },
              p1: { id: "p1", name: "Plate", kind: "part", source: { tab: "plate", part: "pl" }, transform: at(0, 0, 50), fixed: false, suppressed: false, hidden: false },
            },
          },
        },
      },
    },
  } as unknown as Document;
}

// A motor-like part: top face at z = len, one M3 hole rim on it, as the kernel reports them.
function motor(len: number): RegenBody {
  const rim: number[] = [];
  for (let k = 0; k <= 32; k++) {
    const a = (2 * Math.PI * k) / 32;
    rim.push(15.5 + 1.5 * Math.cos(a), 15.5 + 1.5 * Math.sin(a), len);
  }
  return {
    id: "ex", name: "Motor", kind: "solid", positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
    faces: [{ ref: "face:ex.end", start: 0, count: 3 }],
    faceInfo: [
      { ref: "face:ex.end", start: 0, count: 3, type: "plane", origin: [0, 0, len], normal: [0, 0, 1] },
      { ref: "face:ho.hole.p1.wall0", start: 0, count: 0, type: "cylinder", origin: [17, 15.5, len - 2], axis: { origin: [15.5, 15.5, 0], dir: [0, 0, -1] }, radius: 1.5 },
    ],
    edges: [
      { ref: "edge:ex.end|ho.hole.p1.wall0", points: new Float32Array(rim) },
      { ref: "edge:ex.end|ex.side.l1", points: new Float32Array([-21, -21, len, 21, -21, len]) },
    ],
  };
}

describe("in-context snapshots", () => {
  it("places the other instances in the edited part's coordinates, never the studio's own", () => {
    const ctx = newContext(doc(0), "asm", "plate", "p1", null, new Date(0));
    expect(ctx.name).toBe("Arm assembly");
    expect(ctx.instances.map((i) => i.id)).toEqual(["m1"]);
    expect(ctx.instances[0].transform).toEqual(at(0, 0, -50));
    // A new part at the assembly origin sees the instances where they are.
    expect(captureInstances(doc(0), "asm", "plate", null)[0].transform).toEqual(at(0, 0, 0));
    expect(multiply(at(1, 2, 3), invert(at(1, 2, 3)))).toEqual(IDENTITY);
  });

  it("captures a flat face, a hole rim with its exact radius and a straight edge", () => {
    const b = motor(48);
    expect(captureGeom(b, "face:ex.end", at(0, 0, 0))).toEqual({ type: "plane", origin: [0, 0, 48], normal: [0, 0, 1] });
    const c = captureGeom(b, "edge:ex.end|ho.hole.p1.wall0", at(0, 0, 0));
    expect(c?.type).toBe("circle");
    if (c?.type === "circle") {
      expect(c.radius).toBe(1.5);
      expect(c.center.map((v) => Math.round(v * 1e3) / 1e3)).toEqual([15.5, 15.5, 48]);
    }
    expect(captureGeom(b, "edge:ex.end|ex.side.l1", at(0, 0, 10))).toEqual({ type: "line", start: [-21, -21, 58], end: [21, -21, 58], mid: [0, -21, 58] });
    expect(classifyPolyline([0, 0, 0, 1, 1, 0, 2, 0, 0, 5, 5, 5])).toBeNull();
  });

  it("shows the instances as context ghosts whose picks say which instance", () => {
    const ctx = newContext(doc(0), "asm", "plate", null);
    const g = ghostBodies("c1", ctx, () => motor(48));
    expect(g[0].role).toBe("context");
    expect(g[0].faces?.[0].ref).toBe("ctxsrc:m1:face:ex.end");
    expect(parseGhostRef("ctxsrc:m1:edge:a|b")).toEqual({ instance: "m1", ref: "edge:a|b" });
  });

  it("is out of date when the motor changes configuration, and Update context moves the captured face", () => {
    const base = newContext(doc(0), "asm", "plate", null);
    const face = captureGeom(motor(48), "face:ex.end", base.instances[0].transform)!;
    const ctx: StudioContext = { ...base, refs: { r1: { instance: "m1", ref: "face:ex.end", label: "NEMA 17 · face", geom: face } } };
    expect(refKey(ctx, "m1", "face:ex.end")).toBe("r1");
    expect(refKey(ctx, "m1", "face:other")).toBe("r2");
    const fresh = captureInstances(doc(0, "NEMA17-40"), "asm", "plate", null);
    expect(instancesChanged(ctx.instances, fresh)).toBe(true);
    const r = recapture(ctx, fresh, (i) => motor(i.source.configuration === "NEMA17-40" ? 40 : 48));
    expect(r.moved).toEqual(["r1"]);
    expect(r.context.refs.r1.geom).toEqual({ type: "plane", origin: [0, 0, 40], normal: [0, 0, 1] });
    expect(geomChanged(r.context.refs.r1.geom, face)).toBe(true);
    // The server stores the capture with sorted keys: that is not a change.
    expect(geomChanged({ normal: [0, 0, 1], origin: [0, 0, 48], type: "plane" } as never, face)).toBe(false);
  });
});
