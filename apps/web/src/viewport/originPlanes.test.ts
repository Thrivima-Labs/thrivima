import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { labelCovered, labelSamples, originPlaneSize, originPlanesVisible, visibleOriginPlanes } from "./originPlanes";
import type { Vec3 } from "./types";

describe("originPlanesVisible", () => {
  const off = { hasVisibleBodies: false, planeSelected: false, planeHovered: false, pickingPlane: false };
  it("follows auto: empty scenes, a chosen plane, or a plane field", () => {
    expect(originPlanesVisible({ ...off, mode: "auto" })).toBe(true);
    expect(originPlanesVisible({ ...off, mode: "auto", hasVisibleBodies: true })).toBe(false);
    expect(originPlanesVisible({ ...off, mode: "auto", hasVisibleBodies: true, planeSelected: true })).toBe(true);
    expect(originPlanesVisible({ ...off, mode: "auto", hasVisibleBodies: true, planeHovered: true })).toBe(true);
    expect(originPlanesVisible({ ...off, mode: "auto", hasVisibleBodies: true, pickingPlane: true })).toBe(true);
  });
  it("honours always and never", () => {
    expect(originPlanesVisible({ ...off, mode: "always", hasVisibleBodies: true })).toBe(true);
    expect(originPlanesVisible({ ...off, mode: "never" })).toBe(false);
    expect(originPlanesVisible({ ...off, mode: undefined })).toBe(true);
  });
});

describe("visibleOriginPlanes", () => {
  const none = new Set<string>();
  it("skips a plane the user hid, except while picking", () => {
    const hidden = new Set(["plane:top"]);
    expect([...visibleOriginPlanes({ mode: "auto", hasVisibleBodies: false, highlighted: none, pickingPlane: false, hidden })]).toEqual([
      "plane:front",
      "plane:right",
    ]);
    expect([...visibleOriginPlanes({ mode: "auto", hasVisibleBodies: true, highlighted: none, pickingPlane: true, hidden })]).toEqual([
      "plane:top",
      "plane:front",
      "plane:right",
    ]);
    expect([...visibleOriginPlanes({ mode: "always", hasVisibleBodies: true, highlighted: none, pickingPlane: false, hidden })]).toEqual([
      "plane:front",
      "plane:right",
    ]);
  });
});

describe("originPlaneSize", () => {
  it("is at least 60 mm and grows with the model", () => {
    expect(originPlaneSize(null)).toBe(60);
    expect(originPlaneSize(50)).toBe(60);
    expect(originPlaneSize(200)).toBe(120);
  });
});

describe("plane labels never read over a part in front (F16)", () => {
  it("samples the label box's corners and middles", () => {
    const pts = labelSamples(100, 50, 40, 20);
    expect(pts).toHaveLength(9);
    expect(pts[0]).toEqual([101, 51]);
    expect(pts[4]).toEqual([120, 60]);
    expect(pts[8]).toEqual([139, 69]);
    // Not laid out yet: the anchor alone.
    expect(labelSamples(100, 50, 0, 0)).toEqual([[100, 50]]);
  });

  // Looking along +y at the Front plane from 200 mm away, 800 × 600 px.
  const camera = new THREE.PerspectiveCamera(40, 800 / 600, 1, 2000);
  camera.position.set(0, -200, 0);
  camera.up.set(0, 0, 1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const view = { camera, width: 800, height: 600 };
  const anchor = new THREE.Vector3(-30, 0, 30);
  const box = { dx: 0, dy: 0 };
  const size = { w: 40, h: 19 };
  /** A part whose front face (y = −10) covers x ≥ x0 on screen: it hides what lies behind it. */
  const partFrom = (x0: number) => (w: Vec3) => w[0] >= x0 && w[1] > -10;

  it("hides a label whose text runs onto a part in front of it, though its corner is clear", () => {
    // The anchor (x = −30) is clear of the part; the label's right end (x ≈ −24) is not.
    expect(partFrom(-27)(anchor.toArray() as Vec3)).toBe(false);
    expect(labelCovered(anchor, size, box, view, partFrom(-27))).toBe(true);
  });
  it("shows a label beside a part, and one with no size yet tests its anchor", () => {
    expect(labelCovered(anchor, size, box, view, partFrom(0))).toBe(false);
    expect(labelCovered(anchor, { w: 0, h: 0 }, box, view, partFrom(-27))).toBe(false);
    expect(labelCovered(anchor, { w: 0, h: 0 }, box, view, partFrom(-40))).toBe(true);
  });
  it("tests every sample at the anchor's depth, a little behind it", () => {
    const depths: number[] = [];
    labelCovered(anchor, size, box, view, (w) => (depths.push(w[1]), false));
    expect(depths).toHaveLength(9);
    for (const d of depths) {
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThan(2);
    }
  });
  it("hides a label lying on a part's face (a plane level with the face)", () => {
    // The part's front face is the Front plane itself (y = 0).
    expect(labelCovered(anchor, size, box, view, (w) => w[1] > 0)).toBe(true);
    // A face 5 mm behind the plane does not cover it.
    expect(labelCovered(anchor, size, box, view, (w) => w[1] > 5)).toBe(false);
  });
});

describe("plane features (the Plane tool's results)", async () => {
  // Node has no DOM: the labels need only these few members.
  class El {
    style: Record<string, string> = {};
    classList = { toggle() {}, add() {}, remove() {} };
    textContent = "";
    className = "";
    parentNode = null;
    setAttribute() {}
    addEventListener() {}
    remove() {}
  }
  const g = globalThis as unknown as { document?: unknown; Element?: unknown };
  g.document ??= { createElement: () => new El() };
  g.Element ??= El;
  const { OriginPlanes } = await import("./originPlanes");
  const { LineMaterial } = await import("three/addons/lines/LineMaterial.js");
  const palette = { tone: () => ({ color: new THREE.Color(), alpha: 1 }) } as never;
  const make = () => {
    const pl = new OriginPlanes({ get: () => new LineMaterial() } as never);
    pl.setPalette(palette);
    return pl;
  };
  // A plane at x = 50 facing +X (the Right plane's axes), as a mid plane between x = 40 and x = 60 is.
  const mid = { ref: "feature:mid", label: "Mid plane", origin: [50, 10, 5] as Vec3, x: [0, 1, 0] as Vec3, y: [0, 0, 1] as Vec3, n: [1, 0, 0] as Vec3 };
  const along = (o: Vec3, d: Vec3) => new THREE.Ray(new THREE.Vector3(...o), new THREE.Vector3(...d).normalize());

  it("is picked where its frame is, not through the world origin", () => {
    const pl = make();
    pl.setFeaturePlanes([mid]);
    pl.update(new Set(["feature:mid"]), new Map(), 60);
    const hits = pl.pick(along([0, 0, 5], [1, 0, 0]));
    expect(hits.map((h) => h.ref)).toEqual(["feature:mid"]);
    expect(hits[0].point[0]).toBeCloseTo(50, 9);
    expect(hits[0].depth).toBeCloseTo(50, 9);
    // Off its square (30 mm either side of its origin in y and z): no hit.
    expect(pl.pick(along([0, 50, 5], [1, 0, 0]))).toEqual([]);
  });

  it("gives Normal to its own origin, and the origin planes the world origin", () => {
    const pl = make();
    pl.setFeaturePlanes([mid]);
    expect(pl.frameOf("feature:mid")).toEqual({ origin: [50, 10, 5], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] });
    expect(pl.frameOf("plane:right")?.origin).toEqual([0, 0, 0]);
    expect(pl.frameOf("feature:gone")).toBeNull();
  });

  it("draws only the planes it is told to, and drops planes that are gone", () => {
    const pl = make();
    pl.setFeaturePlanes([mid]);
    pl.update(new Set(), new Map(), 60);
    expect(pl.group.visible).toBe(false);
    expect(pl.pick(along([0, 0, 5], [1, 0, 0]))).toEqual([]);
    pl.update(new Set(["feature:mid"]), new Map(), 60);
    expect(pl.group.visible).toBe(true);
    pl.setFeaturePlanes([]);
    expect(pl.frameOf("feature:mid")).toBeNull();
    expect(pl.pick(along([0, 0, 5], [1, 0, 0]))).toEqual([]);
  });
});
