/**
 * Which part a new mate moves, through the real solver (wasm `assembly_solve`): the first pick
 * moves to the second, which stays; a fixed first pick makes the second move instead.
 */
import { initSync } from "@graphicad/wasm";
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { solveDraftMate } from "./draftSolve";
import type { M16, SolveResult } from "./model";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const T = (x: number, y = 0, z = 0): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const pos = (m: M16) => [m[3], m[7], m[11]];

/** Three parts; the mate fastens a frame at a's x=10 to one at b's x=-10, both facing +X, so only a slide is needed. */
function asm(o: { fixed?: string[]; aAt?: number[]; bAt?: number[] } = {}) {
  const fixed = new Set(o.fixed ?? []);
  return {
    instances: [
      { id: "base", name: "Base", transform: T(-500), fixed: fixed.has("base") },
      { id: "a", name: "A", transform: T(...((o.aAt ?? [0, 0, 0]) as [number, number, number])), fixed: fixed.has("a") },
      { id: "b", name: "B", transform: T(...((o.bAt ?? [100, 40, 0]) as [number, number, number])), fixed: fixed.has("b") },
    ],
    connectors: [
      { id: "ca", instance: "a", origin: [10, 0, 0], x_axis: [0, 1, 0], z_axis: [1, 0, 0] },
      { id: "cb", instance: "b", origin: [-10, 0, 0], x_axis: [0, 1, 0], z_axis: [1, 0, 0] },
    ],
    mates: [{ id: "m", name: "Fasten", kind: "fastened", a: "ca", b: "cb", offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false }],
    relations: [],
  };
}

function draft(a: ReturnType<typeof asm>): SolveResult {
  return solveDraftMate(
    (pin) => JSON.parse(gc.assembly_solve(JSON.stringify({ ...a, instances: a.instances.map((i) => (i.id === pin ? { ...i, fixed: true } : i)) }))),
    { mateId: "m", moves: "a", stays: "b", fixed: (id) => !!a.instances.find((i) => i.id === id)?.fixed },
  );
}

describe("a new mate moves the first pick to the second", () => {
  it("two free parts: the second stays exactly where it was, the first comes to it", () => {
    const a = asm({ fixed: ["base"] });
    const r = draft(a);
    expect(r.mates.find((m) => m.id === "m")?.status).toBe("satisfied");
    const b = r.transforms.b ?? a.instances[2].transform;
    pos(b).forEach((v, i) => expect(v).toBeCloseTo([100, 40, 0][i], 9));
    // a's +X face meets b's -X face: a's origin 20 mm left of b's.
    pos(r.transforms.a).forEach((v, i) => expect(v).toBeCloseTo([80, 40, 0][i], 6));
  });

  it("the unpinned solve (the old behaviour) moves both, which is what the pin is for", () => {
    const a = asm({ fixed: ["base"] });
    const r = JSON.parse(gc.assembly_solve(JSON.stringify(a))) as SolveResult;
    const moved = (id: string) => pos(r.transforms[id]).some((v, i) => Math.abs(v - pos(a.instances.find((x) => x.id === id)!.transform)[i]) > 1e-6);
    expect(moved("a") && moved("b")).toBe(true);
  });

  it("a fixed first pick: the second moves to it instead", () => {
    const a = asm({ fixed: ["a"] });
    const r = draft(a);
    expect(r.mates.find((m) => m.id === "m")?.status).toBe("satisfied");
    pos(r.transforms.a ?? a.instances[1].transform).forEach((v) => expect(Math.abs(v)).toBeLessThan(1e-9));
    pos(r.transforms.b).forEach((v, i) => expect(v).toBeCloseTo([20, 0, 0][i], 6));
  });
});
