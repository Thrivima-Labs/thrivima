/** Messages between the Manufacture tab and its worker (camWorker.ts). */
type Mesh = { positions: Float32Array; indices: Uint32Array };

export type CamWorkerRequest = { id: number } & (
  | { type: "library" }
  | { type: "feeds"; input: unknown }
  | ({ type: "analyze" } & Mesh)
  | ({ type: "generate"; job: unknown } & Mesh)
  | { type: "post"; post: unknown; program: unknown }
  | { type: "parse_gcode"; text: string }
  | ({ type: "sim_new"; request: unknown } & Mesh)
  | { type: "sim_seek"; index: number; rapidRate: number }
  | { type: "sim_deviation"; tolerance: number }
);

export type CamWorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
