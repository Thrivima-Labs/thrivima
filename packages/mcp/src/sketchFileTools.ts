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

/** The uploaded DXF's hash: given, or uploaded now from its text or a (local or in-memory) path. */
async function dxfHash(rest: Rest, doc: string, a: { dxf?: string; hash?: string; path?: string }): Promise<string> {
  if (a.hash) return a.hash;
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
  return (await rest.uploadBlob(doc, name, bytes)).hash;
}

/** The layers among `all` named in `only` (all when absent), or why a name does not fit. */
function chosen<T extends { name: string }>(all: T[], only?: string[]): { layers: T[] } | { error: string } {
  if (!only) return { layers: all };
  const names = all.map((l) => l.name);
  const bad = only.filter((n) => !names.includes(n));
  if (bad.length) return { error: `The file has no layer ${bad.map((b) => JSON.stringify(b)).join(", ")} with geometry; its layers are ${names.join(", ")}.` };
  return { layers: all.filter((l) => only.includes(l.name)) };
}

const LAYERS: JsonSchema = { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, description: "Only these layers (names as the file has them; the result lists them); default every layer" };

export function sketchFileTools(rest: Rest): ToolDef[] {
  return [
    {
      name: "insert_dxf_into_sketch",
      description:
        "Insert a DXF drawing into an existing sketch: the server's DXF reader (the app's DXF import) reads it (unit from $INSUNITS or `units`; DWG and binary DXF are refused with what to do), and every layer's (or only the layers named in layers) lines, arcs, circles, polylines and splines are pasted into the sketch under fresh ids, placed as_is (default), or with the drawing's box centre or bottom-left corner at `at`. Give the DXF as text (dxf), an uploaded file's hash (hash, from list_files or an attachment), or with a local MCP server a file path. One undo step; the result has the sketch's DOF and regions, and the reader's report.",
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
          layers: LAYERS,
        },
        required: ["document_id", "sketch"],
        additionalProperties: false,
      },
      mutates: true,
      help: "The reader is gc-dxf on the server, so the same file reads the same in the app's DXF import and here; layers come in together (one paste per layer, handles <id>_<layer>.e1…).",
      example: { document_id: "<document_id>", sketch: "Sketch 1", dxf: "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n40\n21\n0\n0\nENDSEC\n0\nEOF\n", at: [0, 0], anchor: "center" },
      async run(args) {
        const a = args as { document_id: string; branch?: string; tab?: string; sketch: string; dxf?: string; hash?: string; path?: string; units?: string; at?: [number, number]; anchor?: string; id?: string; layers?: string[] };
        const given = [a.dxf, a.hash, a.path].filter((x) => x != null).length;
        if (given !== 1) return { ok: false, error: "Give exactly one of dxf (the file's text), hash (an uploaded file) or path (a local file)." };
        const hash = await dxfHash(rest, a.document_id, a);
        const read = await rest.request<{ unit: string; unit_source: string; scale_to_mm: number; counts?: Record<string, number>; skipped?: Record<string, number>; warnings?: string[]; layers: DxfLayer[] }>(
          "POST",
          `/documents/${a.document_id}/blobs/${encodeURIComponent(hash)}/dxf`,
          { layers: "single", ...(a.units ? { units: a.units } : {}) },
        );
        const pick = chosen((read.layers ?? []).filter((l) => l.geometry && (l.geometry.entities?.length ?? 0) > 0), a.layers);
        if ("error" in pick) return { ok: false, error: pick.error };
        const layers = pick.layers;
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
    {
      name: "import_dxf",
      description:
        "Import a DXF into a Component as new sketches on a plane, exactly as the app's Import > DXF does: one sketch per layer in a folder named after the file (sketches: per_layer, the default when two or more layers hold geometry) or every layer in one sketch (single), from all layers or only those named in layers (leave out a drawing's dimension, text or title-block layers). Closed outlines become regions to extrude. Give the DXF as text (dxf), an uploaded file's hash (hash, from import_url, list_attachments or an attachment) or, with a local MCP server, a path. One undo step. Use insert_dxf_into_sketch to paste into a sketch that exists.",
      parameters: {
        type: "object",
        properties: {
          document_id: { type: "string", description: "Document id (from list_documents or create_document)" },
          branch: { type: "string", description: "Branch (default main)" },
          tab: { type: "string", description: "Component tab id or name (default the first)" },
          dxf: { type: "string", minLength: 10, description: "The DXF file's text (ASCII DXF)" },
          hash: { type: "string", minLength: 8, description: "An uploaded file's hash" },
          path: { type: "string", minLength: 1, description: "A DXF file on this machine (local MCP server only)" },
          plane: { type: "string", minLength: 1, description: "top (default), front, right, or a plane ref (plane:…)" },
          sketches: { type: "string", enum: ["per_layer", "single"], description: "One sketch per layer, or one for all (default per_layer when two or more layers hold geometry)" },
          layers: LAYERS,
          units: { type: "string", enum: ["mm", "cm", "m", "in", "ft"], description: "Read the file in this unit instead of its $INSUNITS" },
        },
        required: ["document_id"],
        additionalProperties: false,
      },
      example: { document_id: "<document_id>", hash: "<hash from import_url>", plane: "top", sketches: "per_layer", layers: ["OUTLINE", "HOLES"] },
      mutates: true,
      async run(args) {
        const a = args as { document_id: string; branch?: string; tab?: string; dxf?: string; hash?: string; path?: string; plane?: string; sketches?: "per_layer" | "single"; layers?: string[]; units?: string };
        const given = [a.dxf, a.hash, a.path].filter((x) => x != null).length;
        if (given !== 1) return { ok: false, error: "Give exactly one of dxf (the file's text), hash (an uploaded file) or path (a local file)." };
        const hash = await dxfHash(rest, a.document_id, a);
        const host = await RemoteHost.open(rest, a.document_id, a.branch, a.tab);
        const { branch, tab } = host.target;
        if (host.doc().tabs[tab]?.kind.type !== "part_studio") return { ok: false, error: `${host.doc().tabs[tab]?.name ?? tab} is not a Component: give tab.` };
        type Planned = { unit: string; unit_source: string; scale_to_mm: number; mode: string; skipped?: Record<string, number>; warnings?: string[]; layers: DxfLayer[]; plan?: { op: unknown; sketches: { id: string; name: string }[]; folder?: { name: string } } };
        let r: Planned;
        try {
          r = await rest.request<Planned>("POST", `/documents/${a.document_id}/blobs/${encodeURIComponent(hash)}/dxf`, {
            tab,
            branch,
            geometry: false,
            ...(a.plane ? { plane: a.plane } : {}),
            ...(a.sketches ? { layers: a.sketches } : {}),
            ...(a.layers ? { only_layers: a.layers } : {}),
            ...(a.units ? { units: a.units } : {}),
          });
        } catch (e) {
          return { ok: false, error: `${e instanceof Error ? e.message : String(e)} Nothing was saved.` };
        }
        if (!r.plan?.sketches.length) return { ok: false, error: "The DXF has no geometry to import. Nothing was saved." };
        const applied = await rest.postOp(a.document_id, branch, r.plan.op as never, `Agent: imported ${r.plan.folder?.name ?? "a DXF"}`);
        // The sketches rebuild like any edit: say which did not.
        const rg = await rest.regenerate(a.document_id, branch, tab).catch(() => null);
        const status = (id: string) => (rg as { features?: Record<string, { status?: string; message?: string }> } | null)?.features?.[id];
        const failed = r.plan.sketches.filter((s) => status(s.id)?.status && status(s.id)!.status !== "ok").map((s) => ({ sketch: s.name, message: status(s.id)!.message }));
        return {
          ok: true,
          seq: applied.seq,
          hash,
          mode: r.mode,
          sketches: r.plan.sketches,
          ...(r.plan.folder ? { folder: r.plan.folder.name } : {}),
          layers: r.layers.map((l) => ({ name: l.name, entities: l.entities, open_ends: l.open_ends ?? 0, imported: !a.layers || a.layers.includes(l.name) })),
          unit: r.unit,
          unit_source: r.unit_source,
          ...(r.skipped && Object.keys(r.skipped).length ? { skipped: r.skipped } : {}),
          ...(r.warnings?.length ? { warnings: r.warnings } : {}),
          ...(failed.length ? { failed } : {}),
          document: { id: a.document_id, branch, tab },
          undo: "One change: undo it in the app (Ctrl+Z) to remove the whole import.",
        };
      },
    },
  ];
}
