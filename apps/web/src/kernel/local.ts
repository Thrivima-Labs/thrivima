/**
 * gc-wasm on the main thread for latency-critical, tiny calls (sketch solve
 * and drag, regions, optimistic op application). Heavy geometry stays in the
 * worker.
 */
import init, * as gc from "@graphicad/wasm";
import { applyOp } from "./slimApply";

let ready: Promise<void> | null = null;
let loaded = false;

export function loadLocalKernel(): Promise<void> {
  // The binary's URL comes through a dynamic import so that nothing in the
  // first-load graph names it: only pages that call this fetch it
  // (tools/check-bundle.mjs counts it for the document routes, not the dashboard).
  ready ??= import("@graphicad/wasm/pkg/gc_wasm_bg.wasm?url")
    .then(({ default: url }) => init({ module_or_path: url }))
    .then(() => {
      loaded = true;
    });
  // Lost on the way: the next one who needs it asks again.
  ready.catch(() => (ready = null));
  return ready;
}

export const isLocalKernelReady = () => loaded;

function call<T>(json: string): T {
  const v = JSON.parse(json);
  if (v && typeof v === "object" && "error" in v && Object.keys(v).length <= 2 && typeof v.error === "string" && !("doc" in v)) {
    throw new Error(v.error);
  }
  return v as T;
}

/** One mate DOF to hold at `value` (degrees or mm) in `local.assemblyDrive`; `dof` defaults to the mate's primary DOF. */
export interface AssemblyDrive {
  mate: string;
  dof?: "tx" | "ty" | "tz" | "rx" | "ry" | "rz";
  value: number;
}

export const local = {
  sketchSolve: <T>(sketch: unknown) => call<T>(gc.sketch_solve(JSON.stringify(sketch))),
  sketchDrag: <T>(sketch: unknown, point: string, x: number, y: number, analyse: boolean) =>
    call<T>(gc.sketch_drag(JSON.stringify(sketch), point, x, y, analyse)),
  /** Closed regions of a sketch; on a face, `bounds` (the rebuild's `sketchBounds`) are its edges and bound them too. */
  sketchRegions: <T>(sketch: unknown, construction: string[], bounds?: unknown) =>
    call<T>(
      bounds
        ? gc.sketch_regions_within(JSON.stringify(sketch), JSON.stringify(construction), JSON.stringify({ constraints: [], ...bounds }))
        : gc.sketch_regions(JSON.stringify(sketch), JSON.stringify(construction)),
    ),
  featureCatalog: <T>() => JSON.parse(gc.feature_catalog()) as T,
  /** Applies `op` in the kernel; only the tabs the op names are sent through it (slimApply.ts). */
  docApply: <D, O>(doc: D, op: O): { doc: D; inverse: O } => applyOp<D, O>(gc.doc_apply, doc, op),
  assemblySolve: <T>(asm: unknown) => call<T>(gc.assembly_solve(JSON.stringify(asm))),
  assemblyDrag: <T>(asm: unknown, instance: string, target: unknown, analyse: boolean) =>
    call<T>(gc.assembly_drag(JSON.stringify(asm), instance, JSON.stringify(target), analyse)),
  assemblyAnimate: <T>(asm: unknown, mate: string, value: number) => call<T>(gc.assembly_animate(JSON.stringify(asm), mate, value)),
  assemblyExplode: <T>(asm: unknown, t: number) => call<T>(gc.assembly_explode(JSON.stringify(asm), t)),
  /** Drive several mates in one solve (joint sliders, named poses). `analyse` adds DOF analysis (skip it per frame). */
  assemblyDrive: <T>(asm: unknown, drives: AssemblyDrive[], analyse = false) =>
    call<T>(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(analyse ? { drives, analyse } : drives))),
  bomGenerate: <T>(input: unknown, options: unknown) => call<T>(gc.bom_generate(JSON.stringify(input), JSON.stringify(options))),
  bomCsv: (bom: unknown, options: unknown = {}) => gc.bom_csv(JSON.stringify(bom), JSON.stringify(options)),
  orderKeyBetween: (a: string | null, b: string | null) => gc.order_key_between(a ?? "", b ?? ""),
  expr: (expr: string, vars: Record<string, string>): { value?: number; dim?: string; error?: string; variables?: Record<string, { value?: number; dim?: string; error?: string }> } =>
    JSON.parse(gc.expr_evaluate(expr, JSON.stringify(vars))),
};
