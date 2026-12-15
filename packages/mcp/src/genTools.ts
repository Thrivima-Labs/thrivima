/**
 * Generative design over MCP: the ai-core gen tools (create_gen_study,
 * run_gen_study, list_gen_candidates, compare_gen_candidates,
 * apply_gen_candidate, export_gen_candidate, explain_gen_candidate) and the
 * shape-study tools (create_shape_study … export_shape_candidate) on a
 * server document. The study runs on gc-server (gc-gen); every call returns
 * within 60 s (waits are bounded on both ends), and export writes the STL on
 * this machine and checks the file it wrote.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { JsonSchema, ToolDef } from "@graphicad/ai-core";
import { genTools, type GenHost, type GenStatus } from "@graphicad/ai-core/src/gen/tools";
import { shapeTools, type ShapeHost, type ShapeStatus } from "@graphicad/ai-core/src/gen/shapeTools";
import { parametricTools, type ParametricHost, type ParametricStatus } from "@graphicad/ai-core/src/gen/parametricTools";
import { localPath } from "./localFiles";
import type { Rest } from "./rest";

const DOC: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
};

export class McpGenHost implements GenHost, ShapeHost, ParametricHost {
  private readonly rest: Rest;
  private readonly doc: string;
  private readonly branch: string;
  constructor(rest: Rest, doc: string, branch: string) {
    this.rest = rest;
    this.doc = doc;
    this.branch = branch;
  }

  static async open(rest: Rest, document: string, branch?: string): Promise<McpGenHost> {
    const info = await rest.document(document);
    return new McpGenHost(rest, info.id, branch ?? info.default_branch ?? "main");
  }

  private base = (sid: string) => `/documents/${this.doc}/gen-studies/${encodeURIComponent(sid)}`;

  private async tabFor(want: string | undefined): Promise<string> {
    const head = await this.rest.head(this.doc, this.branch);
    const tabs = Object.values(head.doc.tabs).filter((t) => t.kind.type === "part_studio");
    const tab = want ? tabs.find((t) => t.id === want || t.name === want) : [...tabs].sort((a, b) => (a.order < b.order ? -1 : 1))[0];
    if (!tab) throw new Error(want ? `No Component tab ${JSON.stringify(want)}; Components: ${tabs.map((t) => t.name).join(", ")}` : "This document has no Component tab.");
    return tab.id;
  }

  private shapeBase = (sid: string) => `/documents/${this.doc}/shape-studies/${encodeURIComponent(sid)}`;
  async createShapeStudy(body: Record<string, unknown>): Promise<ShapeStatus> {
    const tab = await this.tabFor(body.tab as string | undefined);
    return this.rest.request<ShapeStatus>("POST", `/documents/${this.doc}/branches/${encodeURIComponent(this.branch)}/gen/shape-studies`, { ...body, tab });
  }
  runShape = (sid: string, waitMs: number) => this.rest.request<ShapeStatus>("POST", `${this.shapeBase(sid)}/run?wait_ms=${waitMs}`, {});
  shapeStatus = (sid: string, waitMs: number, full = false) => this.rest.request<ShapeStatus>("GET", `${this.shapeBase(sid)}?wait_ms=${waitMs}${full ? "&full=true" : ""}`);
  applyShape = (sid: string, cid: string, name?: string) => this.rest.request<Record<string, unknown>>("POST", `${this.shapeBase(sid)}/candidates/${encodeURIComponent(cid)}/apply`, name ? { name } : {});
  async shapeStl(sid: string, cid: string) {
    const r = await this.rest.binary("GET", `${this.shapeBase(sid)}/candidates/${encodeURIComponent(cid)}/stl`);
    return { bytes: r.bytes, filename: r.filename };
  }

  private paramBase = (sid: string) => `/documents/${this.doc}/parametric-studies/${encodeURIComponent(sid)}`;
  async discoverParametricVars(tab?: string): Promise<Record<string, unknown>> {
    const tabId = await this.tabFor(tab);
    return this.rest.request<Record<string, unknown>>("GET", `/documents/${this.doc}/branches/${encodeURIComponent(this.branch)}/parametric/discover?tab=${encodeURIComponent(tabId)}`);
  }
  async createParametricStudy(body: Record<string, unknown>): Promise<ParametricStatus> {
    const tab = await this.tabFor(body.tab as string | undefined);
    return this.rest.request<ParametricStatus>("POST", `/documents/${this.doc}/branches/${encodeURIComponent(this.branch)}/gen/parametric-studies`, { ...body, tab });
  }
  runParametric = (sid: string, waitMs: number) => this.rest.request<ParametricStatus>("POST", `${this.paramBase(sid)}/run?wait_ms=${waitMs}`, {});
  parametricStatus = (sid: string, waitMs: number, full = false) => this.rest.request<ParametricStatus>("GET", `${this.paramBase(sid)}?wait_ms=${waitMs}${full ? "&full=true" : ""}`);
  applyParametric = (sid: string, cid: string, opts?: { mode?: "variables" | "configuration"; name?: string }) =>
    this.rest.request<Record<string, unknown>>("POST", `${this.paramBase(sid)}/candidates/${encodeURIComponent(cid)}/apply`, { ...(opts?.mode ? { mode: opts.mode } : {}), ...(opts?.name ? { name: opts.name } : {}) });

  async createStudy(body: Record<string, unknown>): Promise<GenStatus> {
    const head = await this.rest.head(this.doc, this.branch);
    const tabs = Object.values(head.doc.tabs).filter((t) => t.kind.type === "part_studio");
    const want = body.tab as string | undefined;
    const tab = want ? tabs.find((t) => t.id === want || t.name === want) : [...tabs].sort((a, b) => (a.order < b.order ? -1 : 1))[0];
    if (!tab) throw new Error(want ? `No Component tab ${JSON.stringify(want)}; Components: ${tabs.map((t) => t.name).join(", ")}` : "This document has no Component tab.");
    return this.rest.request<GenStatus>("POST", `/documents/${this.doc}/branches/${encodeURIComponent(this.branch)}/gen/studies`, { ...body, tab: tab.id });
  }
  run = (sid: string, waitMs: number) => this.rest.request<GenStatus>("POST", `${this.base(sid)}/run?wait_ms=${waitMs}`, {});
  status = (sid: string, waitMs: number, full = false) => this.rest.request<GenStatus>("GET", `${this.base(sid)}?wait_ms=${waitMs}${full ? "&full=true" : ""}`);
  explain = (sid: string, cid: string) => this.rest.request<Awaited<ReturnType<GenHost["explain"]>>>("GET", `${this.base(sid)}/candidates/${encodeURIComponent(cid)}/explain`);
  apply = (sid: string, cid: string, name?: string) => this.rest.request<Record<string, unknown>>("POST", `${this.base(sid)}/candidates/${encodeURIComponent(cid)}/apply`, name ? { name } : {});
  async stl(sid: string, cid: string) {
    const r = await this.rest.binary("GET", `${this.base(sid)}/candidates/${encodeURIComponent(cid)}/stl`);
    return { bytes: r.bytes, filename: r.filename };
  }
  writeFile(path: string, bytes: Uint8Array): string {
    const p = localPath(path.startsWith("~/") ? `${homedir()}${path.slice(1)}` : path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, bytes);
    return p;
  }
}

export function genMcpTools(rest: Rest): ToolDef[] {
  // Schemas and descriptions come from ai-core; each call opens a host on its document.
  const make = (h: McpGenHost): ToolDef[] => [...genTools(h), ...shapeTools(h), ...parametricTools(h)];
  const shapes = make({} as McpGenHost);
  return shapes.map((t) => {
    const params = t.parameters as JsonSchema & { properties: Record<string, JsonSchema>; required?: string[] };
    return {
      ...t,
      parameters: { ...params, properties: { ...DOC, ...params.properties }, required: ["document_id", ...(params.required ?? [])] },
      example: { document_id: "<document_id>", ...(t.example ?? {}) },
      async run(args: Record<string, unknown>) {
        const { document_id, branch, ...rest2 } = args as { document_id: string; branch?: string } & Record<string, unknown>;
        const host = await McpGenHost.open(rest, document_id, branch);
        const tool = make(host).find((x) => x.name === t.name)!;
        return tool.run(rest2);
      },
    };
  });
}
