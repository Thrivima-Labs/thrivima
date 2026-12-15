import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CamLayer } from "./camLayer";
import type { OverlayContext } from "../viewport/types";

function makeOverlay(): { ctx: OverlayContext; scene: THREE.Scene; render: ReturnType<typeof vi.fn> } {
  const scene = new THREE.Scene();
  const render = vi.fn();
  const ctx = { scene, render } as unknown as OverlayContext;
  return { ctx, scene, render };
}

describe("CamLayer GPU disposal and stock caching (5.34)", () => {
  const origDocument = globalThis.document;
  const origGetComputedStyle = globalThis.getComputedStyle;
  let cssStockColor = "#888888";

  beforeEach(() => {
    cssStockColor = "#888888";
    (globalThis as unknown as { document: unknown }).document = { documentElement: {} };
    (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = () => ({
      getPropertyValue: (token: string) => (token === "--cam-stock" ? cssStockColor : "#3366ff"),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { document: unknown }).document = origDocument;
    (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = origGetComputedStyle;
  });

  it("disposes tool geometries/materials and clears the segment cache on dispose()", () => {
    const { ctx, scene } = makeOverlay();
    const layer = new CamLayer(ctx);
    layer.setToolpaths([{
      op: "op1",
      dim: false,
      moves: [{ kind: "cut", to: [10, 0, 0], feed: 500 } as never],
    }]);
    layer.setTool([10, 20, 0], { diameter: 6, flute_length: 18, stickout: 24, holder_diameter: 22 });

    const priv = layer as unknown as { tool: THREE.Group | null; cache: Map<string, unknown> };
    expect(priv.tool).not.toBeNull();
    expect(priv.cache.size).toBe(1);

    const disposeSpies: ReturnType<typeof vi.spyOn>[] = [];
    priv.tool!.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) disposeSpies.push(vi.spyOn(m.geometry, "dispose"));
      if (m.material) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) disposeSpies.push(vi.spyOn(mat, "dispose"));
      }
    });
    // Tool group has cutter body + holder (2 geometries + 2 materials = 4 disposable GPU resources).
    expect(disposeSpies.length).toBe(4);

    layer.dispose();

    for (const spy of disposeSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(priv.tool).toBeNull();
    expect(priv.cache.size).toBe(0);
    expect(scene.children.length).toBe(0);
  });

  it("disposes temporary BoxGeometry in setStock() and skips rebuilding when bounds and theme color are unchanged", () => {
    const { ctx, render } = makeOverlay();
    const layer = new CamLayer(ctx);
    const boxDispose = vi.spyOn(THREE.BoxGeometry.prototype, "dispose");

    const stock = { min: [0, 0, -10], max: [50, 40, 0] };
    layer.setStock(stock, true);
    expect(boxDispose).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);

    // Calling again with identical bounds & visibility does not allocate/rebuild or re-render.
    layer.setStock({ min: [0, 0, -10], max: [50, 40, 0] }, true);
    expect(boxDispose).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);

    // Theme change updates the stock lines cleanly and disposes the temporary BoxGeometry.
    cssStockColor = "#cccccc";
    layer.setStock(stock, true);
    expect(boxDispose).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenCalledTimes(2);

    // Changing bounds rebuilds once and disposes the temporary BoxGeometry.
    layer.setStock({ min: [0, 0, -20], max: [60, 40, 0] }, true);
    expect(boxDispose).toHaveBeenCalledTimes(3);
    expect(render).toHaveBeenCalledTimes(3);

    layer.dispose();
  });
});
