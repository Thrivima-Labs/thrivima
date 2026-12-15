/**
 * gc-cam in Node for the MCP server's CAM tools (create_setup,
 * add_cam_operation, generate_toolpaths, simulate, post_gcode): the same
 * gc-wasm-cam module the browser's Manufacture tab runs in its worker.
 */
import { readFileSync } from "node:fs";
import * as cam from "@graphicad/wasm/pkg/gc_wasm_cam.js";
import type { CamKernel, CamOutput } from "@graphicad/ai-core";
import { wasmFile } from "./wasmFile";

let ready = false;
function load(): void {
  if (ready) return;
  let bytes: Buffer;
  try {
    bytes = readFileSync(wasmFile("gc_wasm_cam_bg.wasm"));
  } catch {
    throw new Error("The GraphiCAD CAM WASM build is missing (packages/wasm/pkg). Run `node tools/build-wasm.mjs` in the repository first.");
  }
  cam.initSync({ module: bytes });
  ready = true;
}

const parse = <T>(json: string): T => {
  const v = JSON.parse(json);
  if (v && typeof v === "object" && typeof v.error === "string" && Object.keys(v).length === 1) throw new Error(v.error);
  return v as T;
};

export const camKernel: CamKernel = {
  async library() {
    load();
    return parse(cam.cam_library());
  },
  async feeds(input) {
    load();
    try {
      return parse(cam.cam_feeds(JSON.stringify(input)));
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  },
  async generate(job, positions, indices) {
    load();
    return parse<CamOutput>(cam.cam_generate(JSON.stringify(job), positions, indices));
  },
  async simulate(req, positions, indices, tolerance) {
    load();
    const info = parse<{ total: number }>(cam.sim_new(JSON.stringify(req), positions, indices));
    const frame = parse<{ events: Awaited<ReturnType<CamKernel["simulate"]>>["events"] }>(cam.sim_seek(info.total));
    const deviation = positions.length ? parse<NonNullable<Awaited<ReturnType<CamKernel["simulate"]>>["deviation"]>>(cam.sim_deviation(tolerance)) : null;
    return { events: frame.events, deviation, total: info.total };
  },
  async post(post, program) {
    load();
    return parse(cam.cam_post(JSON.stringify(post), JSON.stringify(program)));
  },
};
