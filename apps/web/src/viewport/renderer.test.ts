import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { transmissionScale, transmissionTargetOf } from "./renderer";

describe("transmission", () => {
  it("renders the transmission pass at about one texel per CSS px", () => {
    expect(transmissionScale(1)).toBe(1);
    expect(transmissionScale(1.25)).toBe(1);
    expect(transmissionScale(2)).toBe(0.5);
  });
  it("finds the target three drew a transmissive material's background into", () => {
    const target = new THREE.WebGLRenderTarget(4, 4);
    const material = new THREE.MeshPhysicalMaterial({ transmission: 1 });
    const props = new Map<unknown, unknown>([[material, { uniforms: { transmissionSamplerMap: { value: target.texture } } }]]);
    const renderer = { properties: { get: (o: unknown) => props.get(o) } } as unknown as THREE.WebGLRenderer;
    expect(transmissionTargetOf(renderer, material)).toBe(target);
    // Not drawn yet, or not transmissive: nothing to free.
    expect(transmissionTargetOf(renderer, new THREE.MeshPhysicalMaterial())).toBeNull();
  });
});
