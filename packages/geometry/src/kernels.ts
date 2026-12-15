/** Loads the two WASM kernels: gc-wasm (our Rust core) and Manifold. */
import ManifoldModule from "manifold-3d";
import type { ManifoldToplevel } from "manifold-3d";
import initGc, * as gc from "@graphicad/wasm";
import type { ScadEvaluation } from "./types";

export type Manifold3D = ManifoldToplevel;

let manifoldPromise: Promise<ManifoldToplevel> | null = null;
let gcPromise: Promise<void> | null = null;

export interface KernelSources {
  /** gc-wasm binary: URL (browser) or bytes (Node). Required by `loadGc`. */
  gcWasm?: URL | string | BufferSource;
  /** Manifold's wasm location (browser bundlers usually need this). */
  manifoldWasmUrl?: string;
}

export function loadManifold(sources: KernelSources = {}): Promise<ManifoldToplevel> {
  manifoldPromise ??= (async () => {
    const opts = sources.manifoldWasmUrl ? { locateFile: () => sources.manifoldWasmUrl! } : undefined;
    const m = await (ManifoldModule as unknown as (o?: object) => Promise<ManifoldToplevel>)(opts);
    m.setup();
    return m;
  })();
  return manifoldPromise;
}

export function loadGc(sources: KernelSources = {}): Promise<void> {
  gcPromise ??= (async () => {
    if (!sources.gcWasm) throw new Error("loadGc: pass the gc_wasm_bg.wasm URL or bytes as `gcWasm`");
    await initGc({ module_or_path: sources.gcWasm as never });
  })();
  return gcPromise;
}

export async function loadKernels(sources: KernelSources = {}): Promise<ManifoldToplevel> {
  const [m] = await Promise.all([loadManifold(sources), loadGc(sources)]);
  return m;
}

export interface ScadOptions {
  preview?: boolean;
  overrides?: Record<string, unknown>;
  libraries?: Record<string, string>;
}

/** Run the OpenSCAD interpreter (gc-wasm must be loaded). */
export function evaluateScad(src: string, options: ScadOptions = {}): ScadEvaluation {
  const r = gc.scad_evaluate(src, JSON.stringify(options));
  try {
    const parsed = JSON.parse(r.json);
    return { ...parsed, floats: new Float64Array(r.floats), indices: new Uint32Array(r.indices) };
  } finally {
    r.free();
  }
}

/** Register a font for OpenSCAD text() (gc-wasm must be loaded). */
export const registerFont = (name: string, bytes: Uint8Array) => gc.scad_register_font(name, bytes);
export const hasFonts = () => gc.scad_has_fonts();
/** Make a file available to OpenSCAD import()/surface(). */
export const registerFile = (name: string, bytes: Uint8Array) => gc.scad_register_file(name, bytes);

export const sketchSolve = (sketchJson: string): string => gc.sketch_solve(sketchJson);
export const sketchDrag = (sketchJson: string, point: string, x: number, y: number, analyse: boolean): string =>
  gc.sketch_drag(sketchJson, point, x, y, analyse);
export const exprEvaluate = (expr: string, variablesJson: string): string => gc.expr_evaluate(expr, variablesJson);
