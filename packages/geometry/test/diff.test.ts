import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { loadKernels, meshDiff, type Manifold3D, type MeshIn } from "../src";

let M: Manifold3D;
beforeAll(async () => {
  M = await loadKernels({ gcWasm: readFileSync(join(__dirname, "../../../packages/wasm/pkg/gc_wasm_bg.wasm")) });
});

/** Axis-aligned box with per-face (unwelded) vertices, like a B-rep tessellation. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): MeshIn {
  const c = (i: number): [number, number, number] => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const pos: number[] = [];
  const idx: number[] = [];
  for (const q of quads) {
    const b = pos.length / 3;
    for (const i of q) pos.push(...c(i));
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

it("reports added and removed material between versions", () => {
  // Plate grew from 40 to 50 mm long and lost a 10 mm notch at the start.
  const before = [box(0, 0, 0, 40, 20, 10)];
  const after = [box(10, 0, 0, 50, 20, 10)];
  const d = meshDiff(M, before, after);
  expect(d.skipped).toBe(0);
  expect(d.addedVolume).toBeCloseTo(2000, 3);
  expect(d.removedVolume).toBeCloseTo(2000, 3);
  expect(d.added?.bbox.min[0]).toBeCloseTo(40, 4);
  expect(d.removed?.bbox.max[0]).toBeCloseTo(10, 4);
});

it("identical versions have no diff", () => {
  const d = meshDiff(M, [box(0, 0, 0, 1, 1, 1)], [box(0, 0, 0, 1, 1, 1)]);
  expect(d.added).toBeNull();
  expect(d.removed).toBeNull();
});
