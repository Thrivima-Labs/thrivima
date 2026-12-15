import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { describe, expect, it } from "vitest";
import { brepEdgeGeometry, brepSegmentRefs, EdgeMaterials, meshEdgeGeometry } from "./edges";

/** Segment pairs of a polyline. */
const pairs = (pts: number[][]) => new Float32Array(pts.slice(0, -1).flatMap((p, i) => [...p, ...pts[i + 1]]));
const ring = (n: number, r = 3) => Array.from({ length: n + 1 }, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n), 0]);

describe("edge geometry", () => {
  it("gives kernel and mesh edges their neighbours, so curves mitre and corners keep caps", () => {
    const { geometry, refOfSegment } = brepEdgeGeometry([{ ref: "edge:1", points: new Float32Array(ring(48).flat()) }]);
    expect(refOfSegment).toHaveLength(48);
    expect(brepSegmentRefs([{ ref: "edge:1", points: new Float32Array(ring(48).flat()) }])).toEqual(refOfSegment);
    const join = geometry.getAttribute("instanceJoin");
    expect(join.count).toBe(48);
    // A closed ring: every end is joined to the next segment.
    for (let i = 0; i < join.count; i++) expect([join.getX(i), join.getY(i)]).toEqual([1, 1]);
    // A box's edges meet in threes at its corners: no end is joined.
    const box = meshEdgeGeometry(new THREE.BoxGeometry(1, 1, 1));
    const bj = box.getAttribute("instanceJoin");
    expect(bj.count).toBe(12);
    for (let i = 0; i < bj.count; i++) expect([bj.getX(i), bj.getY(i)]).toEqual([0, 0]);
    expect(pairs([[0, 0, 0], [1, 0, 0]]).length).toBe(6);
  });
});

describe("edge materials", () => {
  it("mitres translucent edges and leaves opaque ones with round caps", () => {
    const patched = (m: LineMaterial) => {
      const shader = { vertexShader: m.vertexShader, fragmentShader: m.fragmentShader, uniforms: {} } as unknown as THREE.WebGLProgramParametersWithUniforms;
      m.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      return shader.vertexShader.includes("instanceJoin");
    };
    const mats = new EdgeMaterials();
    const edge = mats.get({ color: new THREE.Color(0, 0, 0), opacity: 0.7, width: 1.25 });
    expect(patched(edge)).toBe(true);
    expect((edge.defaultAttributeValues as Record<string, number[]>).instanceJoin).toEqual([0, 0]);
    expect(patched(mats.get({ color: new THREE.Color(1, 0.5, 0), opacity: 1, width: 3, chrome: true }))).toBe(false);
  });
  it("draws highlight lines exactly in their colour (chrome), model edges tone mapped", () => {
    const mats = new EdgeMaterials();
    expect(mats.get({ color: new THREE.Color(1, 0.5, 0), opacity: 1, width: 3, chrome: true }).toneMapped).toBe(false);
    expect(mats.get({ color: new THREE.Color(0, 0, 0), opacity: 0.7, width: 1.25 }).toneMapped).toBe(true);
  });
});
