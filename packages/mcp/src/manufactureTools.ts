/**
 * The manufacturing hand-off tools (ai-core manufacture/tools.ts) on a server
 * document: cut_list, nest_sheets, frame_cut_list, print_check and
 * instructions_pdf. They read the document as the server rebuilds it and write
 * files only to a path or folder the caller names, on this machine (so not on
 * the hosted endpoint, where localPath refuses).
 *
 * `cut_list` was already the weldment cut list of one Component, and the
 * agents' prompts and the weldment tests call it. It stays that when the
 * Component has frame members and no flat parts; `kind` chooses explicitly.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { assemblyData, solverInput, type JsonSchema, type ToolDef } from "@graphicad/ai-core";
import { manufactureTools, type ManufactureDoc, type ManufactureHost } from "@graphicad/ai-core/src/manufacture";
import { RemoteDocHost } from "./docTools";
import { localPath } from "./localFiles";
import type { Rest } from "./rest";
import type { Tab } from "@graphicad/ai-core";

const DOC: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
  configuration: { type: "string", minLength: 1, description: "Show this configuration of the Components that have it (default: Default)" },
};

class McpManufactureHost implements ManufactureHost {
  private readonly dh: RemoteDocHost;
  readonly branch: string;
  private readonly configuration: string | null;
  private constructor(dh: RemoteDocHost, configuration: string | null) {
    this.dh = dh;
    this.branch = dh.branch;
    this.configuration = configuration;
  }

  static async open(rest: Rest, document: string, branch: string | undefined, configuration: string | undefined): Promise<McpManufactureHost> {
    return new McpManufactureHost(await RemoteDocHost.open(rest, document, branch), configuration ?? null);
  }

  async load(need: { poses?: boolean } = {}): Promise<ManufactureDoc> {
    const doc = this.dh.doc();
    const tabs = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
    const studios: ManufactureDoc["studios"] = [];
    for (const t of tabs) {
      if (t.kind.type !== "part_studio") continue;
      const { type: _type, ...ps } = t.kind;
      void _type;
      // A configuration applies to the studios that define it; the others show Default.
      const cfg = this.configuration && ps.configurations?.[this.configuration] ? this.configuration : null;
      studios.push({ id: t.id, name: t.name, ps, regen: await this.dh.regenTab(t.id, cfg) });
    }
    const assemblies: ManufactureDoc["assemblies"] = tabs
      .filter((t): t is Tab & { kind: { type: "assembly"; collections: Record<string, Record<string, unknown>> } } => t.kind.type === "assembly")
      .map((t) => {
        const data = assemblyData(t.kind.collections);
        let poses: Record<string, number[]> | undefined;
        if (need.poses && Object.keys(data.instances).length) {
          try {
            poses = this.dh.assembly.solve(solverInput(data)).transforms;
          } catch {
            poses = undefined; // the saved transforms are used, with a warning in the result
          }
        }
        return { id: t.id, name: t.name, data, ...(poses ? { poses } : {}) };
      });
    return { name: doc.name, studios, assemblies };
  }

  writeFile(path: string, bytes: Uint8Array): string {
    const p = localPath(path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, bytes);
    return p;
  }
  join = (dir: string, rel: string) => join(localPath(dir), rel);
  deflate = (b: Uint8Array) => new Uint8Array(deflateSync(b));
}

/**
 * The tools with document arguments. `existing` holds the tools already built, to find the weldment `cut_list`
 * this one stands in front of.
 */
export function manufactureMcpTools(rest: Rest, existing: ToolDef[]): ToolDef[] {
  const legacy = existing.find((t) => t.name === "cut_list");
  const template = manufactureTools({ load: async () => ({ name: "", studios: [], assemblies: [] }) });
  return template.map((t): ToolDef => {
    const wrapped: ToolDef = {
      ...t,
      parameters: { ...t.parameters, properties: { ...DOC, ...(t.parameters.properties ?? {}) }, required: ["document_id", ...(t.parameters.required ?? [])] },
      async run(args) {
        const { document_id, branch, configuration, ...rest_ } = args as Record<string, unknown> & { document_id: string; branch?: string; configuration?: string };
        const host = await McpManufactureHost.open(rest, document_id, branch, configuration);
        const real = manufactureTools(host).find((x) => x.name === t.name)!;
        return { ...(await real.run(rest_)), document: { id: document_id, branch: host.branch } };
      },
    };
    if (t.name !== "cut_list" || !legacy) return wrapped;
    return {
      ...wrapped,
      description: `${t.description} Frames: kind frame is the weldment cut list of one Component (grouped members with end angles, plates, stock per profile and the weld table, as before); auto (default) gives that when the Component has frame members and no flat parts, else the flat cut list. frame_cut_list covers every Component, with bar plans.`,
      parameters: {
        ...wrapped.parameters,
        properties: {
          ...wrapped.parameters.properties,
          kind: { type: "string", enum: ["auto", "flat", "frame"], description: "flat: sheet-metal and plate cut list; frame: the weldment cut list of one Component; auto (default)" },
          tab: { type: "string", minLength: 1, description: "Component tab id or name (flat: same as studio); default the first (frame) or all (flat)" },
        },
      },
      async run(args) {
        const { kind = "auto", tab: tabArg, dry_run, ...rest_ } = args as Record<string, unknown> & { kind?: string; tab?: string; dry_run?: boolean };
        // tab and studio are one argument (aliases.ts); the frame list used to read only tab.
        const tab = tabArg ?? (rest_.studio as string | undefined);
        const flat = () => wrapped.run({ ...rest_, ...(tab && !rest_.studio ? { studio: tab } : {}), ...(dry_run ? { dry_run } : {}) });
        const frame = async () => {
          const { document_id, branch, path } = rest_ as { document_id: string; branch?: string; path?: string };
          const r = await legacy.run({ document_id, ...(branch ? { branch } : {}), ...(tab ? { tab } : {}), ...(path && !dry_run ? { path } : {}) });
          return { ...r, kind: "frame", ...(dry_run ? { dry_run: true, ...(path ? { would_write: path } : {}) } : {}) };
        };
        if (kind === "flat") return flat();
        if (kind === "frame") return frame();
        const f = await flat();
        if (f.ok && Array.isArray(f.rows) && f.rows.length) return { ...f, kind: "flat", note: "Frame members are listed by frame_cut_list (or cut_list with kind frame)." };
        const fr = await frame();
        const rows = (fr as unknown as { rows?: unknown[] }).rows;
        return fr.ok && Array.isArray(rows) && rows.length ? fr : { ...f, kind: "flat" };
      },
    };
  });
}
