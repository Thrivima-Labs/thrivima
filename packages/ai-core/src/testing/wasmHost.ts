/**
 * Test support: an EngineHost backed by the real gc-wasm build (document ops,
 * sketch solver, regions, expressions, catalogue) with a pluggable rebuild,
 * so engine tests exercise the same code paths the app and the MCP server do.
 * Node only; not exported from the package index.
 */
import { readFileSync } from "node:fs";
import * as gc from "@graphicad/wasm";
import type { ApplyOutcome, ChangeInfo, EngineHost } from "../engine";
import type { Document, FeatureDef, FeatureStatus, Op, RegenView, Region, Sketch, SolveResult } from "../types";
import { judge, partStudio } from "../verify";

let loaded = false;
export function loadWasm(): void {
  if (loaded) return;
  gc.initSync({ module: readFileSync(new URL("../../../wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
  loaded = true;
}

const call = <T>(json: string): T => {
  const v = JSON.parse(json);
  if (v && typeof v === "object" && typeof v.error === "string" && !("doc" in v)) throw new Error(v.error);
  return v as T;
};

export function docApply(doc: Document, op: Op): Document {
  const r = JSON.parse(gc.doc_apply(JSON.stringify(doc), JSON.stringify(op)));
  if (r.error) throw new Error(r.error);
  return r.doc as Document;
}

export function emptyDoc(tab = "ps1"): Document {
  return { id: "d1", name: "Test", units: "mm", tabs: { [tab]: { id: tab, name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } } };
}

export interface TestHost extends EngineHost {
  ops: Op[];
  changes: ChangeInfo[];
  working: Document;
  setRegen(fn: ((doc: Document) => RegenView) | null): void;
  readOnly: string | null;
  destructiveOk: boolean;
}

export function wasmHost(init: Document = emptyDoc(), opts: { kernel?: string | null; regen?: (doc: Document) => RegenView } = {}): TestHost {
  loadWasm();
  let n = 0;
  let regenFn = opts.regen ?? null;
  let last: RegenView | null = regenFn ? regenFn(init) : null;
  const catalog = JSON.parse(gc.feature_catalog()) as FeatureDef[];
  const h: TestHost = {
    ops: [],
    changes: [],
    working: init,
    readOnly: null,
    destructiveOk: false,
    setRegen(fn) {
      regenFn = fn;
      last = fn ? fn(h.working) : null;
    },
    doc: () => h.working,
    tabId: () => Object.keys(h.working.tabs)[0],
    catalog: () => catalog,
    regen: () => last,
    async apply(op, change): Promise<ApplyOutcome> {
      let next: Document;
      try {
        next = docApply(h.working, op);
      } catch (e) {
        return { ok: false, error: `The change does not apply: ${e instanceof Error ? e.message : String(e)}` };
      }
      if (!regenFn) {
        h.working = next;
        h.ops.push(op);
        h.changes.push(change);
        return { ok: true, statuses: {}, warnings: [], verified: false };
      }
      const before = last?.features ?? {};
      const r = regenFn(next);
      const v = judge(before, r.features, next, h.tabId());
      if (v.failures.length) return { ok: false, error: "rebuild failed", failures: v.failures };
      h.working = next;
      last = r;
      h.ops.push(op);
      h.changes.push(change);
      return { ok: true, statuses: r.features, warnings: v.warnings, verified: true };
    },
    solve: (s: Sketch) => call<SolveResult>(gc.sketch_solve(JSON.stringify(s))),
    regions: (s: Sketch, c: string[]) => call<Region[]>(gc.sketch_regions(JSON.stringify(s), JSON.stringify(c))),
    evaluate: (expr, vars) => JSON.parse(gc.expr_evaluate(expr, JSON.stringify(vars))),
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: () => `f${++n}`,
    selection: () => [],
    readOnlyReason: () => h.readOnly,
    kernelReason: () => opts.kernel ?? null,
    allowDestructive: () => h.destructiveOk,
  };
  return h;
}

/** Every feature rebuilds; no bodies. For tests about ops, not geometry. */
export const allOk = (doc: Document): RegenView => {
  const ps = partStudio(doc, Object.keys(doc.tabs)[0]);
  const features: Record<string, FeatureStatus> = {};
  for (const id of Object.keys(ps?.features ?? {})) features[id] = { status: "ok" };
  return { bodies: [], features };
};
