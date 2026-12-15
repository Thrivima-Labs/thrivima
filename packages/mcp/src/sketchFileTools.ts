/**
 * Files into an existing sketch (feat/sketch-depth): `insert_dxf_into_sketch`
 * reads a DXF with the server's own reader (crate gc-dxf, the same one the
 * app's DXF import uses: `POST …/blobs/{hash}/dxf`) and pastes its layers'
 * geometry into a sketch through edit_sketch's `geometry` shape, so the paste
 * is solved, checked and undone like any sketch edit. SVG needs no server:
 * edit_sketch's `svg` shape reads it.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { createEngine, type JsonSchema, type ToolDef } from "@graphicad/ai-core";
import { RemoteHost } from "./host";
import { localPath, readMemoryFile } from "./localFiles";
import type { Rest } from "./rest";

const xy: JsonSchema = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "[x, y] on the sketch plane, in the document unit" };

interface DxfLayer {
  name: string;
  entities: number;
  open_ends?: number;
  geometry?: { points: unknown[]; entities: unknown[]; constraints?: unknown[] };
}

export function sketchFileTools(rest: Rest): ToolDef[] {
  return [
    {
      name: "insert_dxf_into_sketch",
      description:
        "Insert a DXF drawing into an existing sketch: the server's DXF reader (the app's DXF import) reads it (unit from $INSUNITS or `units`; DWG and binary DXF are refused with what to do), and every layer's lines, arcs, circles, polylines and splines are pasted into the sketch under fresh ids, placed as_is (default), or with the drawing's box centre or bottom-left corner at `at`. Give the DXF as text (dxf), an uploaded file's hash (hash, from list_files or an attachment), or with a local MCP server a file path. One undo step; the result has the sketch's DOF and regions, and the reader's report.",
      parameters: {
        type: "object",
        properties: {
          document_id: { type: "string", description: "Document id (from list_documents or create_document)" },
          branch: { type: "string", description: "Branch (default main)" },
          tab: { type: "string", description: "Component tab id or name (default the first)" },
          sketch: { type: "string", description: 'The sketch: a feature id or name ("Sketch 1")' },
          dxf: { type: "string", minLength: 10, description: "The DXF file's text (ASCII DXF)" },
          hash: { type: "string", minLength: 8, description: "An uploaded file's hash" },
          path: { type: "string", minLength: 1, description: "A DXF file on this machine (local MCP server only)" },
          units: { type: "string", enum: ["mm", "cm", "m", "in", "ft"], description: "Read the file in this unit instead of its $INSUNITS" },
          at: xy,
          anchor: { type: "string", enum: ["as_is", "center", "bottom_left"], description: "as_is (default), or the drawing's box centre / bottom-left corner at `at`" },
          id: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]*$", description: "Handle prefix for what is pasted (default dxf)" },
        },
        required: ["document_id", "sketch"],
        additionalProperties: false,
      },
      mutates: true,
      help: "The reader is gc-dxf on the server, so the same file reads the same in the app's DXF import and here; layers come in together (one paste per layer, handles <id>_<layer>.e1…).",
      example: { document_id: "<document_id>", sketch: "Sketch 1", dxf: "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n40\n21\n0\n0\nENDSEC\n0\nEOF\n", at: [0, 0], anchor: "center" },
      async run(args) {
        const a = args as { document_id: string; branch?: string; tab?: string; sketch: string; dxf?: string; hash?: string; path?: string; units?: string; at?: [number, number]; anchor?: string; id?: string };
        const given = [a.dxf, a.hash, a.path].filter((x) => x != null).length;
        if (given !== 1) return { ok: false, error: "Give exactly one of dxf (the file's text), hash (an uploaded file) or path (a local file)." };
        let hash = a.hash;
        if (!hash) {
          let name = "drawing.dxf";
          let bytes: Uint8Array;
          if (a.dxf != null) bytes = new TextEncoder().encode(a.dxf);
          else {
            const mem = readMemoryFile(a.path!);
            if (mem) [name, bytes] = [mem.name, mem.bytes];
            else {
              const p = localPath(a.path!);
              [name, bytes] = [basename(p), new Uint8Array(readFileSync(p))];
            }
          }
          hash = (await rest.uploadBlob(a.document_id, name, bytes)).hash;
        }
        const read = await rest.request<{ unit: string; unit_source: string; scale_to_mm: number; counts?: Record<string, number>; skipped?: Record<string, number>; warnings?: string[]; layers: DxfLayer[] }>(
          "POST",
          `/documents/${a.document_id}/blobs/${encodeURIComponent(hash)}/dxf`,
          { layers: "single", ...(a.units ? { units: a.units } : {}) },
        );
        const layers = (read.layers ?? []).filter((l) => l.geometry && (l.geometry.entities?.length ?? 0) > 0);
        if (!layers.length) return { ok: false, error: "The DXF has no geometry the sketch can take." };
        const prefix = a.id ?? "dxf";
        const tag = (n: string) => n.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "") || "layer";
        // One paste per layer, placed as one drawing: the box of all layers decides `at`.
        const all = layers.flatMap((l) => (l.geometry!.points as { x: number; y: number }[]) ?? []);
        const box = { x0: Math.min(...all.map((p) => p.x)), y0: Math.min(...all.map((p) => p.y)), x1: Math.max(...all.map((p) => p.x)), y1: Math.max(...all.map((p) => p.y)) };
        const host = await RemoteHost.open(rest, a.document_id, a.branch, a.tab);
        const k = host.doc().units === "in" ? 25.4 : 1;
        const ref = a.anchor === "bottom_left" ? [box.x0, box.y0] : [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
        const shift = a.at && a.anchor && a.anchor !== "as_is" ? [a.at[0] * k - ref[0], a.at[1] * k - ref[1]] : a.at ? [a.at[0] * k, a.at[1] * k] : [0, 0];
        const add_entities = layers.map((l) => ({ type: "geometry", id: layers.length > 1 ? `${prefix}_${tag(l.name)}` : prefix, sketch: l.geometry, at: [shift[0] / k, shift[1] / k], anchor: "as_is" }));
        const out = await createEngine(host).run("edit_sketch", { sketch: a.sketch, add_entities });
        return {
          ...out,
          dxf: { hash, unit: read.unit, unit_source: read.unit_source, scale_to_mm: read.scale_to_mm, layers: layers.map((l) => ({ name: l.name, entities: l.entities, open_ends: l.open_ends ?? 0 })), ...(read.skipped && Object.keys(read.skipped).length ? { skipped: read.skipped } : {}), ...(read.warnings?.length ? { warnings: read.warnings } : {}) },
          document: { id: a.document_id, branch: host.target.branch, tab: host.target.tab },
        };
      },
    },
  ];
}
