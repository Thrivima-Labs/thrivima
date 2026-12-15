/**
 * gc-wasm in Node: the same build the browser loads, for the document op
 * engine (apply ops locally to check them), the sketch solver and region
 * finder, unit-aware expressions, order keys and the feature catalogue.
 * The exact B-rep kernel stays on the server; this is everything else.
 */
import { readFileSync } from "node:fs";
import * as gc from "@graphicad/wasm";
import { wasmFile } from "./wasmFile";
import { allowStaleFromEnv, enforce, inspect } from "./wasmStamp";
import type { Document, EvalResult, FeatureDef, Op, Region, Sketch, SolveResult } from "@graphicad/ai-core";

let ready = false;
let allowStale = allowStaleFromEnv();

const wasmPath = (): string => wasmFile("gc_wasm_bg.wasm");

/** --allow-stale-wasm: load a build that does not match the checkout, with a warning. */
export function allowStaleWasm(allow = true): void {
  allowStale = allow;
}

/**
 * Load gc-wasm, refusing a build older than the checkout (see wasmStamp.ts):
 * a stale build loads fine and silently serves an old feature catalogue.
 * Throws StaleWasmError unless allowStaleWasm() or GC_ALLOW_STALE_WASM.
 */
export function loadKernel(): void {
  if (ready) return;
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(wasmPath());
  } catch {
    throw new Error("The GraphiCAD WASM build is missing (packages/wasm/pkg). Run `node tools/build-wasm.mjs` in the repository first.");
  }
  enforce(inspect(wasmPath(), bytes), { allowStale, warn: (m) => process.stderr.write(`${m}\n`) });
  gc.initSync({ module: bytes });
  ready = true;
}

const call = <T>(json: string): T => {
  const v = JSON.parse(json);
  if (v && typeof v === "object" && typeof v.error === "string" && !("doc" in v)) throw new Error(v.error);
  return v as T;
};

let catalogCache: FeatureDef[] | null = null;

export const kernel = {
  catalog(): FeatureDef[] {
    loadKernel();
    catalogCache ??= JSON.parse(gc.feature_catalog()) as FeatureDef[];
    return catalogCache;
  },
  docApply(doc: Document, op: Op): Document {
    loadKernel();
    const r = JSON.parse(gc.doc_apply(JSON.stringify(doc), JSON.stringify(op)));
    if (r.error) throw new Error(r.error);
    return r.doc as Document;
  },
  solve(s: Sketch): SolveResult {
    loadKernel();
    return call<SolveResult>(gc.sketch_solve(JSON.stringify(s)));
  },
  regions(s: Sketch, construction: string[]): Region[] {
    loadKernel();
    return call<Region[]>(gc.sketch_regions(JSON.stringify(s), JSON.stringify(construction)));
  },
  evaluate(expr: string, variables: Record<string, string>): EvalResult {
    loadKernel();
    return JSON.parse(gc.expr_evaluate(expr, JSON.stringify(variables))) as EvalResult;
  },
  orderKeyBetween(a: string | null, b: string | null): string {
    loadKernel();
    return gc.order_key_between(a ?? "", b ?? "");
  },
};
