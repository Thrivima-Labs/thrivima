import type { CustomizerParam, Diagnostic, MeshDiff, MeshIn, Part } from "@graphicad/geometry";

export type WorkerRequest =
  | { id: number; type: "evaluate"; src: string; overrides: Record<string, unknown> }
  | { id: number; type: "export"; format: "stl" | "3mf" }
  | { id: number; type: "file"; name: string; bytes: Uint8Array }
  | { id: number; type: "mesh_diff"; before: MeshIn[]; after: MeshIn[] };

export interface EvaluateResult {
  parts: Part[];
  echoes: string[];
  diagnostics: Diagnostic[];
  params: CustomizerParam[];
  warnings: string[];
  ok: boolean;
  timings: { interpret: number; geometry: number };
}

export type WorkerResponse =
  | { id: number; type: "ready" }
  | { id: number; type: "result"; result: EvaluateResult }
  | { id: number; type: "export"; bytes: Uint8Array; mime: string }
  | { id: number; type: "error"; message: string }
  | { id: number; type: "ok" }
  | { id: number; type: "mesh_diff"; diff: MeshDiff };
