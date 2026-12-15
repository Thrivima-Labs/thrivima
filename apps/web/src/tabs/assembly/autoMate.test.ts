import { describe, expect, it } from "vitest";
import type { M16 } from "@graphicad/ai-core";
import type { FaceInfo, RegenBody } from "../../partstudio/regen";
import { proposeAutoMates, type AutoMateInstance } from "./autoMate";

const IDENT: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const translate = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const boxPositions = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
  new Float32Array([x0, y0, z0, x1, y1, z1]);

describe("proposeAutoMates", () => {
  it("proposes Revolute for coaxial bore + shaft with seating flange", () => {
    const base: AutoMateInstance = { id: "a", name: "Housing", fixed: true, transform: IDENT };
    const shaft: AutoMateInstance = { id: "b", name: "Shaft", fixed: false, transform: translate(0, 0, 2) };
    const baseFaces: FaceInfo[] = [
      { ref: "face:f1.bore", start: 0, count: 6, type: "cylinder", area: 300, radius: 6, axis: { origin: [0, 0, 5], dir: [0, 0, 1] } },
      { ref: "face:f1.top", start: 6, count: 6, type: "plane", area: 400, origin: [0, 0, 10], normal: [0, 0, 1] },
    ];
    const shaftFaces: FaceInfo[] = [
      { ref: "face:f2.pin", start: 0, count: 6, type: "cylinder", area: 280, radius: 6, axis: { origin: [0, 0, 5], dir: [0, 0, 1] } },
      { ref: "face:f2.shoulder", start: 6, count: 6, type: "plane", area: 200, origin: [0, 0, 8], normal: [0, 0, -1] },
    ];
    const bodies = new Map([
      ["a", { positions: boxPositions(-20, -20, 0, 20, 20, 10), faceInfo: baseFaces }],
      ["b", { positions: boxPositions(-10, -10, 0, 10, 10, 20), faceInfo: shaftFaces }],
    ]);
    const res = proposeAutoMates({ instances: [base, shaft], bodies });
    expect(res).toHaveLength(1);
    expect(res[0].kind).toBe("revolute");
    expect(res[0].a.instance).toBe("b"); // unfixed shaft moves to fixed housing
    expect(res[0].b.instance).toBe("a");
    expect(res[0].confidence).toBe("high");
  });

  it("recognizes multi-hole bolt pattern as a single Fastened mate", () => {
    const plateA: AutoMateInstance = { id: "a", name: "Base Plate", fixed: true, transform: IDENT };
    const plateB: AutoMateInstance = { id: "b", name: "Flange", fixed: false, transform: IDENT };
    const holes = (prefix: string, zFace: number, nz: number): FaceInfo[] => [
      { ref: `face:${prefix}.h1`, start: 0, count: 6, type: "cylinder", area: 80, radius: 3, axis: { origin: [-20, 0, 5], dir: [0, 0, 1] } },
      { ref: `face:${prefix}.h2`, start: 6, count: 6, type: "cylinder", area: 80, radius: 3, axis: { origin: [20, 0, 5], dir: [0, 0, 1] } },
      { ref: `face:${prefix}.face`, start: 12, count: 6, type: "plane", area: 2000, origin: [0, 0, zFace], normal: [0, 0, nz] },
    ];
    const bodies = new Map([
      ["a", { positions: boxPositions(-30, -20, 0, 30, 20, 10), faceInfo: holes("a", 10, 1) }],
      ["b", { positions: boxPositions(-30, -20, 10, 30, 20, 20), faceInfo: holes("b", 10, -1) }],
    ]);
    const res = proposeAutoMates({ instances: [plateA, plateB], bodies });
    expect(res).toHaveLength(1);
    expect(res[0].kind).toBe("fastened");
    expect(res[0].reason).toContain("2 coaxial");
  });

  it("proposes Slider for two orthogonal guide planes", () => {
    const rail: AutoMateInstance = { id: "r", name: "Rail", fixed: true, transform: IDENT };
    const carriage: AutoMateInstance = { id: "c", name: "Carriage", fixed: false, transform: IDENT };
    const bodies = new Map<string, Pick<RegenBody, "positions" | "faceInfo">>([
      [
        "r",
        {
          positions: boxPositions(0, -10, 0, 100, 10, 10),
          faceInfo: [
            { ref: "face:r.top", start: 0, count: 6, type: "plane", area: 2000, origin: [50, 0, 10], normal: [0, 0, 1] },
            { ref: "face:r.side", start: 6, count: 6, type: "plane", area: 1000, origin: [50, 10, 5], normal: [0, 1, 0] },
          ],
        },
      ],
      [
        "c",
        {
          positions: boxPositions(40, -10, 10, 60, 15, 25),
          faceInfo: [
            { ref: "face:c.bot", start: 0, count: 6, type: "plane", area: 400, origin: [50, 0, 10], normal: [0, 0, -1] },
            { ref: "face:c.side", start: 6, count: 6, type: "plane", area: 200, origin: [50, 10, 5], normal: [0, -1, 0] },
          ],
        },
      ],
    ]);
    const res = proposeAutoMates({ instances: [rail, carriage], bodies });
    expect(res).toHaveLength(1);
    expect(res[0].kind).toBe("slider");
  });

  it("auto-relaxes a conflicting Fastened candidate to Revolute when solver reports conflict", () => {
    const a: AutoMateInstance = { id: "a", name: "A", fixed: true, transform: IDENT };
    const b: AutoMateInstance = { id: "b", name: "B", fixed: false, transform: IDENT };
    const bodies = new Map<string, Pick<RegenBody, "positions" | "faceInfo">>([
      ["a", { positions: boxPositions(0, 0, 0, 20, 20, 10), faceInfo: [{ ref: "face:a.top", start: 0, count: 6, type: "plane", area: 400, origin: [10, 10, 10], normal: [0, 0, 1] }] }],
      ["b", { positions: boxPositions(0, 0, 10, 20, 20, 20), faceInfo: [{ ref: "face:b.bot", start: 0, count: 6, type: "plane", area: 400, origin: [10, 10, 10], normal: [0, 0, -1] }] }],
    ]);
    const res = proposeAutoMates({
      instances: [a, b],
      bodies,
      validate: (cand) => (cand.kind === "fastened" ? "conflict" : "ok"),
    });
    expect(res).toHaveLength(1);
    expect(res[0].kind).toBe("revolute");
    expect(res[0].relaxedFrom).toBe("fastened");
  });

  it("omits attach on connectors whose computed frame differs from raw face centroid/normal", () => {
    // Coaxial + seating intersection: computed connector origin is axis-plane intersection, not cylinder centroid.
    const base: AutoMateInstance = { id: "a", name: "Housing", fixed: true, transform: IDENT };
    const shaft: AutoMateInstance = { id: "b", name: "Shaft", fixed: false, transform: translate(0, 0, 2) };
    const bodies = new Map<string, Pick<RegenBody, "positions" | "faceInfo">>([
      ["a", {
        positions: boxPositions(-20, -20, 0, 20, 20, 10),
        faceInfo: [
          { ref: "face:f1.bore", start: 0, count: 6, type: "cylinder", area: 300, radius: 6, axis: { origin: [0, 0, 5], dir: [0, 0, 1] } },
          { ref: "face:f1.top", start: 6, count: 6, type: "plane", area: 400, origin: [0, 0, 10], normal: [0, 0, 1] },
        ],
      }],
      ["b", {
        positions: boxPositions(-10, -10, 0, 10, 10, 20),
        faceInfo: [
          { ref: "face:f2.pin", start: 0, count: 6, type: "cylinder", area: 280, radius: 6, axis: { origin: [0, 0, 5], dir: [0, 0, 1] } },
          { ref: "face:f2.shoulder", start: 6, count: 6, type: "plane", area: 200, origin: [0, 0, 8], normal: [0, 0, -1] },
        ],
      }],
    ]);
    const rev = proposeAutoMates({ instances: [base, shaft], bodies })[0];
    expect(rev.a.attach).toBeUndefined();
    expect(rev.b.attach).toBeUndefined();

    // Orthogonal-guide Slider: Z axis is the cross product of the two plane normals, not the face normal.
    const rail: AutoMateInstance = { id: "r", name: "Rail", fixed: true, transform: IDENT };
    const carriage: AutoMateInstance = { id: "c", name: "Carriage", fixed: false, transform: IDENT };
    const railBodies = new Map<string, Pick<RegenBody, "positions" | "faceInfo">>([
      ["r", {
        positions: boxPositions(0, -10, 0, 100, 10, 10),
        faceInfo: [
          { ref: "face:r.top", start: 0, count: 6, type: "plane", area: 2000, origin: [50, 0, 10], normal: [0, 0, 1] },
          { ref: "face:r.side", start: 6, count: 6, type: "plane", area: 1000, origin: [50, 10, 5], normal: [0, 1, 0] },
        ],
      }],
      ["c", {
        positions: boxPositions(40, -10, 10, 60, 15, 25),
        faceInfo: [
          { ref: "face:c.bot", start: 0, count: 6, type: "plane", area: 400, origin: [50, 0, 10], normal: [0, 0, -1] },
          { ref: "face:c.side", start: 6, count: 6, type: "plane", area: 200, origin: [50, 10, 5], normal: [0, -1, 0] },
        ],
      }],
    ]);
    const sl = proposeAutoMates({ instances: [rail, carriage], bodies: railBodies })[0];
    expect(sl.kind).toBe("slider");
    expect(sl.a.attach).toBeUndefined();
    expect(sl.b.attach).toBeUndefined();

    // Planar contact: non-asBuilt keeps attach on both; asBuilt omits attach on B (uses A's frame in B's local space).
    const pA: AutoMateInstance = { id: "a", name: "A", fixed: true, transform: IDENT };
    const pB: AutoMateInstance = { id: "b", name: "B", fixed: false, transform: IDENT };
    const planarBodies = new Map<string, Pick<RegenBody, "positions" | "faceInfo">>([
      ["a", { positions: boxPositions(0, 0, 0, 20, 20, 10), faceInfo: [{ ref: "face:a.top", start: 0, count: 6, type: "plane", area: 400, origin: [10, 10, 10], normal: [0, 0, 1] }] }],
      ["b", { positions: boxPositions(5, 5, 10, 25, 25, 20), faceInfo: [{ ref: "face:b.bot", start: 0, count: 6, type: "plane", area: 400, origin: [15, 15, 10], normal: [0, 0, -1] }] }],
    ]);
    const nonAsBuilt = proposeAutoMates({ instances: [pA, pB], bodies: planarBodies, asBuilt: false })[0];
    expect(nonAsBuilt.a.attach).toBeDefined();
    expect(nonAsBuilt.b.attach).toBeDefined();
    const asBuilt = proposeAutoMates({ instances: [pA, pB], bodies: planarBodies, asBuilt: true })[0];
    expect(asBuilt.a.attach).toBeDefined();
    expect(asBuilt.b.attach).toBeUndefined();
  });
});
