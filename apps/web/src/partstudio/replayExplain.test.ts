import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import type { RegenResult } from "./regen";
import { explainReplayStart, explainReplayStep, speakableText } from "./replayExplain";
import { obliqueAnglesFromDirection, planReplayCamera } from "./replayCamera";

describe("replayExplain", () => {
  it("converts CAD shorthand into clean spoken words", () => {
    expect(speakableText("Ø6 mm through · R3 · 45° · 10 × 20 mm")).toContain("6 millimeters diameter");
    expect(speakableText("Ø6 mm through · R3 · 45°")).toContain("3 millimeters radius");
    expect(speakableText("45°")).toContain("45 degrees");
  });

  it("explains sketch, base extrude, hole, and fillet design intent", () => {
    const sketch: Feature = {
      id: "sk1",
      name: "Base Sketch",
      kind: "sketch",
      order: "a",
      suppressed: false,
      params: {
        plane: { t: "refs", v: ["plane:top"] },
        sketch: {
          t: "json",
          v: {
            entities: { l1: { type: "line" }, l2: { type: "line" }, c1: { type: "circle" } },
            constraints: { k1: {}, k2: {} },
          },
        },
      },
    };
    const extrude: Feature = {
      id: "ex1",
      name: "Main Body",
      kind: "extrude",
      order: "b",
      suppressed: false,
      params: {
        profiles: { t: "refs", v: ["region:sk1:r0"] },
        depth: { t: "expr", v: "20 mm" },
        operation: { t: "choice", v: "new" },
      },
    };
    const fillet: Feature = {
      id: "fl1",
      name: "Edge Fillet",
      kind: "fillet",
      order: "c",
      suppressed: false,
      params: {
        edges: { t: "refs", v: ["edge:ex1.e1", "edge:ex1.e2"] },
        radius: { t: "expr", v: "3 mm" },
      },
    };
    const all = [sketch, extrude, fillet];

    const start = explainReplayStart("Bracket", all.length);
    expect(start.speech).toContain("Bracket");
    expect(start.speech).toContain("3 features");

    const s0 = explainReplayStep({ feature: sketch, index: 0, total: 3, allFeatures: all });
    expect(s0.caption).toContain("Top plane");
    expect(s0.caption).toContain("Main Body");
    expect(s0.highlightStyle).toBe("select");

    const s1 = explainReplayStep({ feature: extrude, index: 1, total: 3, allFeatures: all });
    expect(s1.caption).toContain("20 mm");
    expect(s1.highlightStyle).toBe("preview-add");

    const s2 = explainReplayStep({ feature: fillet, index: 2, total: 3, allFeatures: all });
    expect(s2.caption).toContain("stress concentrations");
    expect(s2.speech).toContain("3 millimeters radius");
    expect(s2.speech).toContain("completes");
  });
});

describe("replayCamera", () => {
  it("computes valid oblique angles from vertical and horizontal normals without pole gimbal", () => {
    const top = obliqueAnglesFromDirection([0, 0, 1]);
    expect(top.phi).toBeGreaterThan(0.4);
    expect(top.phi).toBeLessThan(1.5);
    const front = obliqueAnglesFromDirection([0, -1, 0]);
    expect(Number.isFinite(front.theta)).toBe(true);
    expect(front.phi).toBeGreaterThan(0.4);
  });

  it("frames sketch planes and feature faces cleanly", () => {
    const sk: Feature = { id: "sk1", name: "Sketch 1", kind: "sketch", order: "a", suppressed: false, params: {} };
    const ex: Feature = { id: "ex1", name: "Extrude 1", kind: "extrude", order: "b", suppressed: false, params: {} };
    const res: RegenResult = {
      bodies: [
        {
          id: "b1",
          kind: "solid",
          positions: new Float32Array([0, 0, 0, 40, 30, 10]),
          indices: new Uint32Array([0, 1, 0]),
          faces: [{ ref: "face:ex1.top", start: 0, count: 3 }],
          faceInfo: [{ ref: "face:ex1.top", start: 0, count: 3, type: "plane", area: 1200, origin: [20, 15, 10], normal: [0, 0, 1] }],
        },
      ],
      features: {},
      planes: {},
      sketchFrames: { sk1: { origin: [0, 0, 0], n: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] } },
    };
    expect(planReplayCamera({ index: -1, total: 2 }).kind).toBe("iso");
    const skPlan = planReplayCamera({ feature: sk, index: 0, total: 2, nextResult: res });
    expect(skPlan.kind).toBe("focus");
    expect(skPlan.sphere?.center).toEqual([0, 0, 0]);

    const exPlan = planReplayCamera({ feature: ex, index: 1, total: 2, nextResult: res });
    expect(exPlan.kind).toBe("focus");
    expect(exPlan.durationMs).toBeGreaterThan(0);
  });
});
