import { describe, expect, it } from "vitest";
import {
  collectMateTriads, flipZ, frameToWorld, inferConnectorAt, invertRigid, samePose, snapConnector, storedFromFrame, transformPoint, transformsDiffer, worldToPart,
  type ConnectorFrame, type MateWorld, type SnapEdge,
} from "./mateFrame";

const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function frame(origin: ConnectorFrame["origin"], z: ConnectorFrame["z"], x: ConnectorFrame["x"] = [1, 0, 0]): ConnectorFrame {
  return { origin, x, z };
}

describe("inferConnectorAt", () => {
  it("sits a planar connector on the face where the pointer hit", () => {
    const c = inferConnectorAt({ origin: [0, 0, 0], normal: [0, 0, 2] }, [10, 4, 0.3]);
    expect(c).not.toBeNull();
    expect(c!.origin[0]).toBeCloseTo(10);
    expect(c!.origin[1]).toBeCloseTo(4);
    expect(c!.origin[2]).toBeCloseTo(0);
    expect(c!.z[2]).toBeCloseTo(1);
    expect(c!.x[0] * c!.z[0] + c!.x[1] * c!.z[1] + c!.x[2] * c!.z[2]).toBeCloseTo(0);
  });

  it("keeps a round face's connector on the axis, at the hit's height", () => {
    const c = inferConnectorAt({ axis: { origin: [0, 0, 0], dir: [0, 0, 2] }, origin: [5, 0, 0] }, [8, 1, 12]);
    expect(c!.origin[0]).toBeCloseTo(0);
    expect(c!.origin[1]).toBeCloseTo(0);
    expect(c!.origin[2]).toBeCloseTo(12);
    expect(c!.z[2]).toBeCloseTo(1);
  });

  it("falls back to the face origin when nothing was hit", () => {
    const c = inferConnectorAt({ origin: [3, 0, 1], normal: [0, 0, 1] }, null);
    expect(c!.origin).toEqual([3, 0, 1]);
  });

  it("returns nothing for a face with no direction", () => {
    expect(inferConnectorAt({}, [1, 2, 3])).toBeNull();
    expect(inferConnectorAt({ normal: [0, 0, 0] }, [1, 0, 0])).toBeNull();
  });
});

function line(ref: string, a: [number, number, number], b: [number, number, number]): SnapEdge {
  return { ref, points: [...a, ...b] };
}

/** A closed circle in the XY plane, first point repeated at the end. */
function loop(ref: string, cx: number, cy: number, cz: number, r: number): SnapEdge {
  const pts: number[] = [];
  const n = 16;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a), cz);
  }
  return { ref, points: pts };
}

describe("snapConnector", () => {
  const top = { ref: "face:top", type: "plane", origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  const square: SnapEdge[] = [
    line("edge:front|top", [-10, -10, 0], [10, -10, 0]),
    line("edge:back|top", [-10, 10, 0], [10, 10, 0]),
    line("edge:left|top", [-10, -10, 0], [-10, 10, 0]),
    line("edge:right|top", [10, -10, 0], [10, 10, 0]),
  ];

  it("sits in the middle of a face when the pointer is there", () => {
    const s = snapConnector(top, square, [1, 0.4, 0.2]);
    expect(s!.snap).toBe("center");
    expect(s!.frame.origin[0]).toBeCloseTo(0);
    expect(s!.frame.origin[1]).toBeCloseTo(0);
    expect(s!.frame.z[2]).toBeCloseTo(1);
  });

  it("snaps to the midpoint of the nearest edge", () => {
    const s = snapConnector(top, square, [1, -9.2, 0]);
    expect(s!.snap).toBe("edge");
    expect(s!.frame.origin[0]).toBeCloseTo(0);
    expect(s!.frame.origin[1]).toBeCloseTo(-10);
    // The red axis follows the edge.
    expect(Math.abs(s!.frame.x[0])).toBeCloseTo(1);
  });

  it("snaps to a corner", () => {
    const s = snapConnector(top, square, [9.2, -9.4, 0]);
    expect(s!.snap).toBe("vertex");
    expect(s!.frame.origin[0]).toBeCloseTo(10);
    expect(s!.frame.origin[1]).toBeCloseTo(-10);
  });

  it("ignores edges of other faces", () => {
    const s = snapConnector(top, [line("edge:front|side", [0, -10, 0], [0, -10, 5])], [0, -9, 0]);
    expect(s!.snap).toBe("center");
  });

  it("snaps a hole to its circle center", () => {
    const s = snapConnector(top, [...square, loop("edge:hole|top", 20, 0, 0, 4)], [20.4, 0.6, 0]);
    expect(s!.snap).toBe("circle");
    expect(s!.frame.origin[0]).toBeCloseTo(20);
    expect(s!.frame.origin[1]).toBeCloseTo(0);
  });

  it("keeps a cylinder on its axis and picks the near end", () => {
    const cyl = {
      ref: "face:side", type: "cylinder", origin: [0, 0, 10] as [number, number, number],
      axis: { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] }, radius: 5,
    };
    const edges = [loop("edge:side|top", 0, 0, 20, 5), loop("edge:side|bottom", 0, 0, 0, 5)];
    const mid = snapConnector(cyl, edges, [5, 0, 10]);
    expect(mid!.snap).toBe("center");
    expect(mid!.frame.origin[2]).toBeCloseTo(10);
    expect(mid!.frame.origin[0]).toBeCloseTo(0);
    const end = snapConnector(cyl, edges, [5, 0, 1]);
    expect(end!.snap).toBe("circle");
    expect(end!.frame.origin[2]).toBeCloseTo(0);
    expect(end!.frame.z[2]).toBeCloseTo(1);
  });

  it("stays on the center until the pointer comes up to an edge", () => {
    expect(snapConnector(top, square, [0, -9.2, 0], 0.5)!.snap).toBe("center");
    expect(snapConnector(top, square, [0, -9.2, 0], 2)!.snap).toBe("edge");
  });

  it("uses the face center when nothing was hit", () => {
    const s = snapConnector(top, square, null);
    expect(s!.snap).toBe("center");
    expect(s!.frame.origin).toEqual([0, 0, 0]);
  });
});

describe("frames in the assembly", () => {
  it("moves a connector with its part", () => {
    // 90° about Z, then translate by 10 along X. Row-major.
    const m = [0, -1, 0, 10, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const w = frameToWorld(frame([1, 0, 0], [0, 0, 1], [1, 0, 0]), m);
    expect(w!.origin[0]).toBeCloseTo(10);
    expect(w!.origin[1]).toBeCloseTo(1);
    expect(w!.z[2]).toBeCloseTo(1);
    expect(w!.x[0]).toBeCloseTo(0);
    expect(w!.x[1]).toBeCloseTo(1);
  });

  it("round-trips a world point back into the part", () => {
    const m = [1, 0, 0, 5, 0, 1, 0, -2, 0, 0, 1, 4, 0, 0, 0, 1];
    const back = worldToPart(transformPoint(m, [1, 2, 3]), m);
    expect(back[0]).toBeCloseTo(1);
    expect(back[1]).toBeCloseTo(2);
    expect(back[2]).toBeCloseTo(3);
    expect(transformPoint(invertRigid(m), transformPoint(m, [8, 0, 1]))[0]).toBeCloseTo(8);
  });

  it("flips only Z", () => {
    const f = flipZ(frame([1, 2, 3], [0, 0, 1], [0, 1, 0]));
    expect(f.origin).toEqual([1, 2, 3]);
    expect(f.x[0]).toBeCloseTo(0);
    expect(f.x[1]).toBeCloseTo(1);
    expect(f.x[2]).toBeCloseTo(0);
    expect(f.z[0]).toBeCloseTo(0);
    expect(f.z[1]).toBeCloseTo(0);
    expect(f.z[2]).toBeCloseTo(-1);
  });
});

describe("collectMateTriads", () => {
  const joined: MateWorld = {
    id: "m1",
    name: "Fastened 1",
    a: frame([0, 0, 0], [0, 0, 1]),
    b: frame([0.1, 0, 0], [0, 0, 1]),
  };
  const apart: MateWorld = {
    id: "m2",
    name: "Distance 1",
    a: frame([0, 0, 0], [0, 0, 1]),
    b: frame([0, 0, 20], [0, 0, 1]),
  };

  it("draws one joint when the two connectors already meet", () => {
    const d = collectMateTriads({ mates: [joined] });
    expect(d).toHaveLength(1);
    expect(d[0].role).toBe("joint");
    expect(d[0].label).toBe("Fastened 1");
    expect(d[0].pending).toBe(false);
  });

  it("draws both ends when a mate has not pulled them together", () => {
    const d = collectMateTriads({ mates: [{ ...apart, status: "unsatisfied" }] });
    expect(d.map((t) => t.role)).toEqual(["a", "b"]);
    expect(d.every((t) => t.error)).toBe(true);
    expect(d[0].label).toBe("Distance 1 A");
  });

  it("skips a suppressed mate and a mate with nothing visible", () => {
    expect(collectMateTriads({ mates: [{ ...joined, suppressed: true }] })).toEqual([]);
    expect(collectMateTriads({ mates: [{ ...joined, a: null, b: null }] })).toEqual([]);
  });

  it("keeps a connector whose other part is hidden", () => {
    const d = collectMateTriads({ mates: [{ ...apart, b: null }] });
    expect(d).toHaveLength(1);
    expect(d[0].role).toBe("a");
  });

  it("steps the second label aside when two mates share a joint", () => {
    const d = collectMateTriads({ mates: [joined, { ...joined, id: "m9", name: "Revolute 1" }] });
    expect(d.map((t) => t.nudge)).toEqual([0, 1]);
    expect(d[1].label).toBe("Revolute 1");
  });

  it("shows a pick, and skips a preview that lands on it", () => {
    const spot = frame([5, 0, 0], [0, 0, 1]);
    const d = collectMateTriads({
      mates: [],
      pending: [{ id: "pending-a", frame: spot, role: "a", label: "A" }],
      preview: { a: spot, b: frame([5.1, 0, 0], [0, 0, 1]) },
    });
    expect(d).toHaveLength(1);
    expect(d[0].label).toBe("A");
    expect(d[0].pending).toBe(true);
  });

  it("shows the landing when the parts still have to move", () => {
    const d = collectMateTriads({
      mates: [],
      pending: [{ id: "pending-a", frame: frame([0, 0, 0], [0, 0, 1]), role: "a", label: "A" }],
      preview: { a: frame([30, 0, 0], [0, 0, 1]), b: frame([30, 0, 0], [0, 0, 1]) },
    });
    expect(d.map((t) => t.label)).toEqual(["A", "Preview"]);
  });

  it("marks the focused mate", () => {
    const d = collectMateTriads({ mates: [{ ...joined, selected: true }] });
    expect(d[0].selected).toBe(true);
  });
});

describe("stored connectors", () => {
  it("keeps the frame it was given", () => {
    const s = storedFromFrame("c1", "i1", frame([1, 2, 3], [0, 1, 0], [1, 0, 0]));
    expect(s).toEqual({ id: "c1", instance: "i1", origin: [1, 2, 3], x_axis: [1, 0, 0], z_axis: [0, 1, 0] });
  });

  it("notices a moved transform", () => {
    expect(transformsDiffer(IDENT, IDENT)).toBe(false);
    const moved = [...IDENT];
    moved[3] = 2;
    expect(transformsDiffer(IDENT, moved)).toBe(true);
  });
});

describe("samePose", () => {
  it("treats opposite mate axes at one point as the same joint", () => {
    expect(samePose(frame([0, 0, 0], [0, 0, 1]), frame([0.2, 0, 0], [0, 0, -1]))).toBe(true);
    expect(samePose(frame([0, 0, 0], [0, 0, 1]), frame([0, 0, 5], [0, 0, 1]))).toBe(false);
  });
});
