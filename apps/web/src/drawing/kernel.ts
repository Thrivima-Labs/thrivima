/**
 * The drawing WASM module (gc-wasm-drawing) is loaded only when a Drawing tab
 * opens, so the layout/rendering/PDF code never counts against first load.
 */
import type * as DrawingWasm from "@graphicad/wasm/pkg/gc_wasm_drawing.js";

type Mod = typeof DrawingWasm;
let mod: Promise<Mod> | null = null;

export function loadDrawingKernel(): Promise<Mod> {
  mod ??= Promise.all([import("@graphicad/wasm/pkg/gc_wasm_drawing.js"), import("@graphicad/wasm/pkg/gc_wasm_drawing_bg.wasm?url")]).then(
    async ([m, url]) => {
      await m.default({ module_or_path: url.default });
      return m;
    },
  );
  return mod;
}

function call<T>(json: string): T {
  const v = JSON.parse(json);
  if (v && typeof v === "object" && typeof v.error === "string" && Object.keys(v).length === 1) throw new Error(v.error);
  return v as T;
}

const s = (v: unknown) => (v == null ? "" : JSON.stringify(v));

/** Thin typed wrappers; every argument is JSON-encoded here. */
export function drawingApi(m: Mod) {
  return {
    svg: (drawing: unknown, sheet: string, geometry: unknown, props: unknown) => {
      const out = m.drawing_render_svg(s(drawing), sheet, s(geometry), s(props));
      if (out.startsWith("{")) call(out);
      return out;
    },
    displayList: <T>(drawing: unknown, sheet: string, geometry: unknown, props: unknown) =>
      call<T>(m.drawing_display_list(s(drawing), sheet, s(geometry), s(props))),
    autoLayout: <T>(drawing: unknown, sheet: string, source: unknown, bbox: unknown, views: string[] | null) =>
      call<T>(m.drawing_auto_layout(s(drawing), sheet, s(source), s(bbox), views ? s(views) : "")),
    /** `options`: `{ holes, callouts_only, thread_notes }` (crates/gc-drawing/src/autodim.rs). */
    autoDimension: <T>(drawing: unknown, sheet: string, view: string, geometry: unknown, options?: { holes?: unknown[]; callouts_only?: boolean; thread_notes?: unknown[] }) =>
      call<T>(m.drawing_auto_dimension(s(drawing), sheet, view, s(geometry), options ? s(options) : undefined)),
    moveView: <T>(drawing: unknown, sheet: string, view: string, x: number, y: number) => call<T>(m.drawing_move_view(s(drawing), sheet, view, x, y)),
    dxf: (drawing: unknown, sheet: string, geometry: unknown, props: unknown) => {
      const out = m.drawing_dxf(s(drawing), sheet, s(geometry), s(props));
      if (out.startsWith("{")) call(out);
      return out;
    },
    pdf: (drawing: unknown, sheets: string[], geometry: unknown, props: unknown) => m.drawing_pdf(s(drawing), s(sheets), s(geometry), s(props)),
    /** The layout pass (crates/gc-drawing/src/arrange.rs): `ids` may move, all movable ones when absent. */
    arrange: <T>(drawing: unknown, sheet: string, geometry: unknown, props: unknown, ids?: string[]) =>
      call<T>(m.drawing_arrange(s(drawing), sheet, s(geometry), s(props), ids ? s(ids) : "")),
  };
}
export type DrawingApi = ReturnType<typeof drawingApi>;

/**
 * Local mode's view geometry (crates/gc-drawing/src/meshhlr.rs): approximate
 * hidden lines from the meshes the browser has, shaped like the server's
 * drawing-views response.
 */
export function meshApi(m: Mod) {
  return {
    /** `part` "" for a whole tab; `indices` empty for consecutive triangles. */
    set: (tab: string, part: string, positions: Float32Array, indices: Uint32Array) => m.drawing_mesh_set(tab, part, positions, indices),
    clear: () => m.drawing_mesh_clear(),
    views: <T>(drawing: unknown, sheet: string | null, sources: unknown[]) => call<T>(m.drawing_mesh_views(s(drawing), sheet ?? "", s(sources))),
  };
}
