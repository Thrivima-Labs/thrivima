/** Packed CSG tree produced by gc-wasm (`scad_evaluate`). */

export type Span = [offset: number, length: number];

export interface Frag {
  fn: number;
  fa: number;
  fs: number;
}

export type CsgNode =
  | { type: "empty" }
  | { type: "mesh"; v: Span; t: Span; prim?: unknown }
  | { type: "polygon"; contours: Span[] }
  | { type: "transform"; matrix: number[]; children: CsgNode[] }
  | { type: "color"; rgba: [number, number, number, number]; children: CsgNode[] }
  | { type: "union" | "difference" | "intersection" | "hull" | "minkowski"; children: CsgNode[] }
  | {
      type: "linear_extrude";
      height: number;
      center: boolean;
      twist: number;
      slices: number | null;
      scale: [number, number];
      frag: Frag;
      children: CsgNode[];
    }
  | { type: "rotate_extrude"; angle: number; frag: Frag; children: CsgNode[] }
  | { type: "offset"; r: number | null; delta: number | null; chamfer: boolean; frag: Frag; children: CsgNode[] }
  | { type: "projection"; cut: boolean; children: CsgNode[] }
  | { type: "resize"; size: [number, number, number]; auto: [boolean, boolean, boolean]; children: CsgNode[] };

export interface Diagnostic {
  severity: "error" | "warning";
  message: string;
  line: number;
  col: number;
}

export type Widget =
  | { widget: "number"; min: number | null; max: number | null; step: number | null }
  | { widget: "slider"; min: number; max: number; step: number }
  | { widget: "checkbox" }
  | { widget: "text"; max_length: number | null }
  | { widget: "dropdown"; options: { value: number | string; label: string }[] }
  | { widget: "vector"; min: number | null; max: number | null; step: number | null };

export type CustomizerParam = {
  name: string;
  group: string;
  description: string;
  default: number | string | boolean | number[];
} & Widget;

export interface ScadEvaluation {
  root: CsgNode;
  echoes: string[];
  diagnostics: Diagnostic[];
  params: CustomizerParam[];
  ok: boolean;
  stats: { nodes: number };
  floats: Float64Array;
  indices: Uint32Array;
}

/** A renderable part: one top-level object of the model. */
export interface Part {
  /** Flat xyz positions (unindexed triangles are not used; see `indices`). */
  positions: Float32Array;
  indices: Uint32Array;
  color: [number, number, number, number] | null;
  is2d: boolean;
  volume: number;
  bbox: { min: [number, number, number]; max: [number, number, number] };
}
