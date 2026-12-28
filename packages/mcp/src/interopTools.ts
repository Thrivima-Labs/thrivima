/**
 * File Interop & Electronics CAD MCP tools:
 * - `export_glb`: export a Part Studio or Assembly as binary glTF 2.0 (`.glb`) with PBR materials
 * - `import_kicad_pcb`: directly import a KiCad `.kicad_pcb` file into an Assembly board record
 * - `import_mesh`: import a Wavefront `.obj` or `.3mf` mesh into a Component with unit conversion & mesh summary
 * - `import_autodesk`: analyze & import Autodesk Fusion 360 (`.f3d`/`.f3z`) or Inventor (`.ipt`/`.iam`) files
 * - `export_dwg`: export a Drawing tab as native `.dwg`
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { Document, JsonSchema, ToolDef } from "@graphicad/ai-core";
import { localFilesEnabled, localPath, readMemoryFile } from "./localFiles";
import { RestError } from "./rest";

/** Minimal structural subset of `Rest` required by the interop tools. */
export interface InteropRest {
  document(id: string): Promise<{
    id: string;
    name: string;
    default_branch: string;
    branches: { id: string; name: string }[];
    role: string | null;
  }>;
  head(id: string, branch: string): Promise<{ id: string; name: string; seq: number; doc: Document }>;
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
  binary(method: string, path: string, body?: unknown): Promise<{ bytes: Uint8Array; filename?: string; type?: string }>;
  uploadBlob(id: string, name: string, bytes: Uint8Array): Promise<{ hash: string; size: number; name: string; mime: string }>;
}

const DOC_ARGS: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
};

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function formatError(e: unknown): { ok: false; error: string } {
  if (e instanceof RestError) {
    const m = /failed \(\d+\): (.*)\.$/s.exec(e.message);
    return { ok: false, error: m ? m[1] : e.message };
  }
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

function readLocalOrMemFile(path: string, pattern: RegExp, label: string): { name: string; bytes: Uint8Array } {
  const mem = readMemoryFile(path);
  if (mem) {
    if (!pattern.test(mem.name)) throw new Error(`${mem.name} is not ${label}`);
    return mem;
  }
  const p = localPath(path);
  if (!pattern.test(p)) throw new Error(`${basename(p)} is not ${label}`);
  const st = statSync(p);
  if (!st.isFile()) throw new Error(`${p} is not a file`);
  return { name: basename(p), bytes: new Uint8Array(readFileSync(p)) };
}

function resolveTabId(
  doc: Document,
  tabArg: unknown,
  allowedTypes: readonly string[],
  fallbackLabel: string,
): string {
  const tabs = Object.values(doc.tabs);
  if (typeof tabArg === "string" && tabArg.trim()) {
    const wanted = tabArg.trim();
    const byId = doc.tabs[wanted];
    if (byId && allowedTypes.includes(byId.kind.type)) return byId.id;
    const byName = tabs.find((t) => t.name === wanted && allowedTypes.includes(t.kind.type));
    if (byName) return byName.id;
    throw new Error(`no ${fallbackLabel} tab named or id'd \`${wanted}\``);
  }
  const first = tabs.find((t) => allowedTypes.includes(t.kind.type));
  if (!first) throw new Error(`document has no ${fallbackLabel} tab`);
  return first.id;
}

function writeExportFile(outputPath: string, bytes: Uint8Array): string {
  const dest = localPath(outputPath);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, bytes);
  return dest;
}

export function interopMcpTools(rest: InteropRest): ToolDef[] {
  const target = async (args: Record<string, unknown>) => {
    const info = await rest.document(String(args.document_id));
    return {
      id: info.id,
      branch: typeof args.branch === "string" && args.branch.trim() ? args.branch.trim() : info.default_branch ?? "main",
    };
  };

  return [
    {
      name: "export_glb",
      description:
        "Export a Component (Part Studio) or Assembly tab as a binary glTF 2.0 (.glb) file with PBR metallicRoughness materials and optional mm->m scaling.",
      parameters: obj(
        {
          ...DOC_ARGS,
          tab: { type: "string", minLength: 1, description: "Component or Assembly tab id or name (default: first Component or Assembly)" },
          body_id: { type: "string", minLength: 1, description: "Optional single body id to export (Part Studio only)" },
          scale_to_meters: { type: "boolean", description: "Scale coordinates from mm to metres (default true per glTF 2.0 spec)" },
          y_up: { type: "boolean", description: "Convert CAD Z-up to glTF Y-up (default true)" },
          quality: { type: "string", enum: ["draft", "standard", "fine"], description: "Tessellation quality (default standard)" },
          output_path: { type: "string", minLength: 1, description: "Local file path to write the .glb file; omit to return base64 summary" },
        },
        ["document_id"],
      ),
      async run(args) {
        try {
          const t = await target(args);
          const { doc } = await rest.head(t.id, t.branch);
          const tabId = resolveTabId(doc, args.tab, ["part_studio", "assembly"], "Component or Assembly");
          const body: Record<string, unknown> = {
            tab_id: tabId,
            format: "glb",
            scale_to_meters: args.scale_to_meters ?? true,
            y_up: args.y_up ?? true,
          };
          if (typeof args.body_id === "string") body.body_id = args.body_id;
          if (typeof args.quality === "string") body.quality = args.quality;

          const res = await rest.binary("POST", `/documents/${t.id}/branches/${encodeURIComponent(t.branch)}/export`, body);
          if (typeof args.output_path === "string" && localFilesEnabled()) {
            const written = writeExportFile(args.output_path, res.bytes);
            return {
              ok: true,
              format: "glb",
              tab_id: tabId,
              path: written,
              bytes: res.bytes.byteLength,
              filename: res.filename ?? basename(written),
            };
          }
          return {
            ok: true,
            format: "glb",
            tab_id: tabId,
            bytes: res.bytes.byteLength,
            filename: res.filename ?? "model.glb",
            content_base64: Buffer.from(res.bytes).toString("base64"),
          };
        } catch (e) {
          return formatError(e);
        }
      },
    },

    {
      name: "import_kicad_pcb",
      description:
        "Directly import a KiCad 6/7/8 (.kicad_pcb) file into an Assembly board record, extracting Edge.Cuts outline, thickness, mounting holes, edge connectors (USB-C, HDMI, RJ45, Barrel, Headers), and components.",
      mutates: true,
      parameters: obj(
        {
          ...DOC_ARGS,
          path: { type: "string", minLength: 1, description: "Local path to a .kicad_pcb file" },
          name: { type: "string", minLength: 1, description: "Optional board name (default: file stem)" },
          assembly_tab: { type: "string", minLength: 1, description: "Target Assembly tab id or name (optional)" },
          dry_run: { type: "boolean", description: "Parse and validate without saving changes" },
        },
        ["document_id", "path"],
      ),
      async run(args) {
        try {
          const file = readLocalOrMemFile(String(args.path), /\.kicad_pcb$/i, "a KiCad PCB (.kicad_pcb) file");
          const t = await target(args);
          const up = await rest.uploadBlob(t.id, file.name, file.bytes);
          const payload: Record<string, unknown> = {
            action: "import_kicad_pcb",
            kicad_pcb: { hash: up.hash, name: file.name },
            dry_run: Boolean(args.dry_run),
          };
          if (typeof args.name === "string" && args.name.trim()) payload.name = args.name.trim();
          if (typeof args.assembly_tab === "string" && args.assembly_tab.trim()) payload.tab = args.assembly_tab.trim();

          const res = await rest.request<Record<string, unknown>>(
            "POST",
            `/documents/${t.id}/branches/${encodeURIComponent(t.branch)}/electronics`,
            payload,
          );
          return { ok: true, blob_hash: up.hash, file_name: file.name, ...res };
        } catch (e) {
          return formatError(e);
        }
      },
    },

    {
      name: "import_mesh",
      description:
        "Import a Wavefront (.obj) or 3D Manufacturing Format (.3mf) mesh file into a Component with automatic unit conversion to millimetres, STL kernel bridge, and watertightness summary.",
      mutates: true,
      parameters: obj(
        {
          ...DOC_ARGS,
          path: { type: "string", minLength: 1, description: "Local path to an .obj or .3mf mesh file" },
          tab: { type: "string", minLength: 1, description: "Target Component tab id or name (optional)" },
          unit: {
            type: "string",
            enum: ["mm", "cm", "m", "in", "ft"],
            description: "Source unit for .obj files (default mm; .3mf reads unit from XML model)",
          },
          name: { type: "string", minLength: 1, description: "Optional imported feature/body name" },
          dry_run: { type: "boolean", description: "Analyze mesh without modifying the document" },
        },
        ["document_id", "path"],
      ),
      async run(args) {
        try {
          const file = readLocalOrMemFile(String(args.path), /\.(obj|3mf)$/i, "an OBJ (.obj) or 3MF (.3mf) mesh file");
          const format = file.name.toLowerCase().endsWith(".3mf") ? "3mf" : "obj";
          const t = await target(args);
          const up = await rest.uploadBlob(t.id, file.name, file.bytes);
          const payload: Record<string, unknown> = {
            blob_hash: up.hash,
            filename: file.name,
            format,
            dry_run: Boolean(args.dry_run),
          };
          if (typeof args.tab === "string" && args.tab.trim()) payload.tab_id = args.tab.trim();
          if (typeof args.unit === "string") payload.unit = args.unit;
          if (typeof args.name === "string" && args.name.trim()) payload.name = args.name.trim();

          const res = await rest.request<Record<string, unknown>>(
            "POST",
            `/documents/${t.id}/branches/${encodeURIComponent(t.branch)}/import-mesh`,
            payload,
          );
          return { ok: true, format, blob_hash: up.hash, file_name: file.name, ...res };
        } catch (e) {
          return formatError(e);
        }
      },
    },

    {
      name: "import_autodesk",
      description:
        "Analyze and convert an Autodesk Fusion 360 (.f3d/.f3z) or Autodesk Inventor (.ipt/.iam) file, extracting product tree metadata and any embedded STEP/STL geometry into the document.",
      mutates: true,
      parameters: obj(
        {
          ...DOC_ARGS,
          path: { type: "string", minLength: 1, description: "Local path to a .f3d, .f3z, .ipt, or .iam file" },
          name: { type: "string", minLength: 1, description: "Optional display name override" },
        },
        ["document_id", "path"],
      ),
      async run(args) {
        try {
          const file = readLocalOrMemFile(
            String(args.path),
            /\.(f3d|f3z|ipt|iam)$/i,
            "an Autodesk Fusion (.f3d, .f3z) or Inventor (.ipt, .iam) file",
          );
          const t = await target(args);
          const up = await rest.uploadBlob(t.id, file.name, file.bytes);
          const payload: Record<string, unknown> = {
            blob_hash: up.hash,
            filename: file.name,
          };
          if (typeof args.name === "string" && args.name.trim()) payload.name = args.name.trim();

          const res = await rest.request<Record<string, unknown>>(
            "POST",
            `/documents/${t.id}/autodesk/convert`,
            payload,
          );
          return { ok: true, source_blob_hash: up.hash, file_name: file.name, ...res };
        } catch (e) {
          return formatError(e);
        }
      },
    },

    {
      name: "export_dwg",
      description:
        "Export a Drawing tab as a native AutoCAD binary .dwg file (uses LibreDWG when available, or deterministic pure-Rust AutoCAD R12 AC1009 serializer).",
      parameters: obj(
        {
          ...DOC_ARGS,
          tab: { type: "string", minLength: 1, description: "Drawing tab id or name (default: first Drawing tab)" },
          sheet_id: { type: "string", minLength: 1, description: "Optional sheet id within the Drawing tab" },
          output_path: { type: "string", minLength: 1, description: "Local path to write the .dwg file; omit to return base64" },
        },
        ["document_id"],
      ),
      async run(args) {
        try {
          const t = await target(args);
          const { doc } = await rest.head(t.id, t.branch);
          const tabId = resolveTabId(doc, args.tab, ["drawing"], "Drawing");
          const body: Record<string, unknown> = { tab_id: tabId, format: "dwg" };
          if (typeof args.sheet_id === "string" && args.sheet_id.trim()) body.sheet_id = args.sheet_id.trim();

          const res = await rest.binary("POST", `/documents/${t.id}/branches/${encodeURIComponent(t.branch)}/export`, body);
          if (typeof args.output_path === "string" && localFilesEnabled()) {
            const written = writeExportFile(args.output_path, res.bytes);
            return {
              ok: true,
              format: "dwg",
              tab_id: tabId,
              path: written,
              bytes: res.bytes.byteLength,
              filename: res.filename ?? basename(written),
            };
          }
          return {
            ok: true,
            format: "dwg",
            tab_id: tabId,
            bytes: res.bytes.byteLength,
            filename: res.filename ?? "drawing.dwg",
            content_base64: Buffer.from(res.bytes).toString("base64"),
          };
        } catch (e) {
          return formatError(e);
        }
      },
    },
  ];
}
