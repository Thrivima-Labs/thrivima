/// <reference lib="webworker" />
/**
 * Geometry worker: OpenSCAD interpretation (gc-wasm) and mesh booleans
 * (Manifold) run here so the UI thread only ever renders.
 */
import gcWasmUrl from "@graphicad/wasm/pkg/gc_wasm_bg.wasm?url";
import manifoldWasmUrl from "manifold-3d/manifold.wasm?url";
import { CsgEvaluator, evaluateScad, meshDiff, hasFonts, loadKernels, registerFile, registerFont, toBinaryStl, to3mfModelXml, toPart, type Manifold3D, type Part, type ScadEvaluation } from "@graphicad/geometry";
import type { WorkerRequest, WorkerResponse } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

let M: Manifold3D | null = null;
let last: ScadEvaluation | null = null;
const ready = loadKernels({ gcWasm: gcWasmUrl, manifoldWasmUrl }).then((m) => {
  M = m;
  post({ id: 0, type: "ready" });
});

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

async function loadFonts() {
  const fonts: [string, string][] = [
    ["Liberation Sans", "LiberationSans-Regular.ttf"],
    ["Liberation Sans:style=Bold", "LiberationSans-Bold.ttf"],
    ["Liberation Sans:style=Italic", "LiberationSans-Italic.ttf"],
  ];
  await Promise.all(
    fonts.map(async ([name, file]) => {
      const r = await fetch(new URL(`/fonts/${file}`, self.location.origin));
      if (r.ok) registerFont(name, new Uint8Array(await r.arrayBuffer()));
    }),
  );
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    await ready;
    if (!M) throw new Error("kernels not loaded");
    if (req.type === "mesh_diff") {
      const diff = meshDiff(M, req.before, req.after);
      const transfer = [diff.added, diff.removed].flatMap((p) => (p ? [p.positions.buffer, p.indices.buffer] : []));
      return post({ id: req.id, type: "mesh_diff", diff }, transfer);
    }
    if (req.type === "evaluate") {
      // Fonts are fetched only when a model actually uses text().
      if (/\btext\s*\(/.test(req.src) && !hasFonts()) await loadFonts();
      const t0 = performance.now();
      const ev = evaluateScad(req.src, { preview: true, overrides: req.overrides });
      const t1 = performance.now();
      const csg = new CsgEvaluator(M, ev);
      const parts = ev.ok ? csg.parts(ev.root) : [];
      const t2 = performance.now();
      last = ev;
      const transfer = parts.flatMap((p) => [p.positions.buffer, p.indices.buffer]);
      post(
        {
          id: req.id,
          type: "result",
          result: {
            parts,
            echoes: ev.echoes,
            diagnostics: ev.diagnostics,
            params: ev.params,
            warnings: csg.warnings.map((w) => w.message),
            ok: ev.ok,
            timings: { interpret: t1 - t0, geometry: t2 - t1 },
          },
        },
        transfer,
      );
    } else if (req.type === "file") {
      registerFile(req.name, req.bytes);
      post({ id: req.id, type: "ok" });
    } else if (req.type === "export") {
      if (!last) throw new Error("nothing to export yet");
      const csg = new CsgEvaluator(M, last);
      const g = csg.evaluate(last.root);
      if (g.kind !== "3d") throw new Error("export needs a 3D model");
      const part: Part = toPart(g.m, null, false);
      g.m.delete();
      if (req.format === "stl") {
        const bytes = toBinaryStl([part]);
        post({ id: req.id, type: "export", bytes, mime: "model/stl" }, [bytes.buffer]);
      } else {
        const bytes = new TextEncoder().encode(to3mfModelXml([part]));
        post({ id: req.id, type: "export", bytes, mime: "model/3mf+xml" }, [bytes.buffer]);
      }
    }
  } catch (err) {
    post({ id: req.id, type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
