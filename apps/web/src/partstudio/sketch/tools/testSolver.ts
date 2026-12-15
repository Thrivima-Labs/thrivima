/**
 * Test support: loads the real gc-sketch solver (the gc-wasm build the app
 * ships) the way sketchOps.test.ts does, and checks shared by the advanced
 * tools' tests. Imported by tests only.
 */
import { initSync } from "@graphicad/wasm";
import { local } from "../../../kernel/local";
import { constraintRefs, entityPoints, pointMap, type Sketch, type SolveResult } from "../sketchModel";

// The tests run in Node, but the app's tsconfig is for the browser and has no
// Node types: load fs by a specifier TypeScript does not resolve.
const NODE_FS: string = "node:fs";

export async function loadSolver() {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
}

export const solve = (s: Sketch) => local.sketchSolve<SolveResult>(s);
export const drag = (s: Sketch, p: string, x: number, y: number) => local.sketchDrag<SolveResult>(s, p, x, y, true);
export const regions = (s: Sketch, construction: string[]) => local.sketchRegions<unknown[]>(s, construction);

/** References to points or entities the sketch lacks. */
export function danglingRefs(s: Sketch): string[] {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
}

export const pos = (s: Sketch, id: string): [number, number] => {
  const p = pointMap(s).get(id);
  if (!p) throw new Error(`no point ${id}`);
  return [p.x, p.y];
};

/** `s` with its solved positions. */
export const solved = (s: Sketch): Sketch => {
  const r = solve(s);
  return { ...s, points: r.sketch.points, entities: r.sketch.entities };
};
