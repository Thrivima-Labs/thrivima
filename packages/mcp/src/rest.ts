/**
 * The gc-server REST API, as the MCP server uses it (services/gc-server/
 * README.md). A personal access token authenticates every request. `fetch`
 * is injectable so tests can stand in a mocked server.
 */
import type { Document, MeshQuality, MeshStats, Op, UsedByResponse } from "@graphicad/ai-core";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Readable } from "node:stream";

/**
 * How long one request may take. Rebuilding a heavy Component (shells and
 * booleans on free-form surfaces) can take minutes, and Node's fetch gives
 * up after five minutes without response headers ("fetch failed") while the
 * server goes on. GC_REQUEST_TIMEOUT_MS overrides it.
 */
export const REQUEST_TIMEOUT_MS = Number(process.env.GC_REQUEST_TIMEOUT_MS) > 0 ? Number(process.env.GC_REQUEST_TIMEOUT_MS) : 30 * 60_000;

/** fetch on node:http(s), with REQUEST_TIMEOUT_MS instead of fetch's fixed five minutes; asks for compressed answers and decompresses them. */
export function longFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const u = new URL(String(url));
  const send = u.protocol === "https:" ? httpsRequest : httpRequest;
  const headers: Record<string, string> = { "accept-encoding": "br, gzip, deflate", ...((init.headers as Record<string, string> | undefined) ?? {}) };
  return new Promise((resolve, reject) => {
    const req = send(u, { method: init.method ?? "GET", headers }, (res) => {
      const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const body: Readable = enc === "br" ? res.pipe(createBrotliDecompress()) : enc === "gzip" ? res.pipe(createGunzip()) : enc === "deflate" ? res.pipe(createInflate()) : res;
      const chunks: Buffer[] = [];
      body.on("data", (c: Buffer) => chunks.push(c));
      body.on("error", reject);
      body.on("end", () => {
        const status = res.statusCode ?? 502;
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && k !== "content-encoding" && k !== "content-length") h.set(k, Array.isArray(v) ? v.join(", ") : v);
        resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, statusText: res.statusMessage, headers: h }));
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () =>
      req.destroy(new Error(`no answer from the server after ${Math.round(REQUEST_TIMEOUT_MS / 60_000)} minutes; it may still be working on it, so check the document before trying again`)),
    );
    req.on("error", reject);
    if (init.body !== undefined && init.body !== null) req.write(init.body as string);
    req.end();
  });
}

export class RestError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface RestConfig {
  /** Server root, e.g. http://127.0.0.1:8080 (the API is under /api). */
  url: string;
  /** Personal access token (gcp_…), from POST /api/auth/tokens. */
  token: string;
  fetch?: typeof fetch;
}

export interface ServerFace {
  ref: string;
  type: string;
  area?: number;
  origin?: [number, number, number];
  normal?: [number, number, number];
  axis?: { origin: [number, number, number]; dir: [number, number, number] } | null;
  radius?: number | null;
}

export interface ServerBody {
  id: string;
  name: string;
  kind: string;
  /** Base64 little-endian float32 xyz. */
  positions: string;
  /** Base64 little-endian u32 triangle indices. */
  indices?: string;
  /** Base64 little-endian float32 vertex normals. */
  normals?: string;
  faces: ServerFace[];
  edges: { ref: string; points: string; free?: boolean }[];
  /** `inertia`: row-major, about `com`, unit density (mm⁵); solids only. */
  mass?: { volume: number; area: number; com: [number, number, number]; inertia?: number[] };
  /** The B-rep's exact box (absent for an unchanged import: use the mesh's). */
  bbox?: { min: [number, number, number]; max: [number, number, number] } | null;
  /** R7-B: sheet-metal rules, flat pattern, bend table and checks. */
  sheet?: unknown;
  /** The display mesh's quality, deflections and triangle shape (packages/protocol MeshStats). */
  mesh_stats?: MeshStats;
}

export interface RegenResponse {
  tab_id?: string;
  status?: string;
  bodies?: ServerBody[];
  features?: Record<string, { status: "ok" | "warning" | "error"; message?: string; data?: Record<string, unknown> }>;
  /** Frame members, end caps and gussets by part id (R7-C weldments). */
  members?: Record<string, unknown>;
  planes?: Record<string, { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number]; n: [number, number, number] }>;
  /** Hole feature locations in part space (smart fasteners). */
  holes?: { feature: string; point: [number, number, number]; axis: [number, number, number]; size: string; kind: string; standard?: string; callout?: string; spec?: Record<string, unknown> }[];
  /** R8-A: thread notes per threaded face (ai-core RegenView.threads). */
  threads?: { feature: string; body: string; face: string; designation: string; class: string; internal: boolean; length: number; note?: string }[];
  /** R8-B: every thread, its representation in effect and what a modeled one cost (ai-core ThreadModelView). */
  thread_models?: unknown[];
  thread_cache?: Record<string, unknown>;
  /** Where the server's time went: total_ms, load_ms, sources_ms, blobs_ms, queued_ms, regen_ms, output_ms… (packages/protocol RegenerateTimings). */
  timings?: Record<string, number | string | boolean>;
}

export interface BranchHead {
  id: string;
  name: string;
  seq: number;
  doc: Document;
}

/** `POST …/blobs/{hash}/analyze` (packages/protocol `ImportAnalysis`). */
export interface ImportAnalysisResponse {
  hash: string;
  file_name: string;
  size: number;
  format: string;
  unit: string;
  unit_mm: number;
  products: { id: string; name: string; display_name: string; kind: string; solids: number; shells: number; faces: number; face_count: number; bbox: [number[], number[]] | null; volume: number | null; color: number[] | null; instances: number }[];
  instances: { path: string; parent: string | null; product: string; name: string; transform: number[] }[];
  leaves: { path: string; product: string; transform: number[]; color: number[] | null }[];
  summary: { parts: number; instances: number; placements: number; assemblies: number; solids: number; shells: number; faces: number; bbox: [number[], number[]] | null };
  warnings: string[];
  analyze_ms: number;
}

/** `POST …/undo` and `…/redo` (services/gc-server api/vc.rs). */
export interface StepResponse {
  undone?: number;
  redone?: number;
  head_seq: number;
  ops: { seq: number; kind: "undo" | "redo"; of: number; summary: string }[];
}

/** `POST /documents/import-archive` (services/gc-server api/archive.rs). */
export interface ArchiveImport {
  document_id: string;
  name: string;
  branch: string;
  head_seq: number;
  tabs: number;
  ops: number;
  blobs: number;
  versions: number;
  verified: boolean;
  source: Record<string, unknown>;
}

export class Rest {
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly cfg: RestConfig;

  constructor(cfg: RestConfig) {
    this.cfg = cfg;
    this.base = `${cfg.url.replace(/\/+$/, "")}/api`;
    this.f = cfg.fetch ?? (longFetch as typeof fetch);
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let r: Response;
    try {
      r = await this.f(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.cfg.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      // "fetch failed" alone says nothing: name the request and the cause.
      const cause = e instanceof Error ? ((e.cause as Error | undefined)?.message ?? e.message) : String(e);
      throw new Error(`${method} ${path}: ${cause}`);
    }
    if (r.status === 204) return undefined as T;
    const text = await r.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!r.ok) {
      const err = (json as { error?: { message?: string; code?: string } } | undefined)?.error;
      const hint = r.status === 401 ? " Check GC_TOKEN (a personal access token from POST /api/auth/tokens)." : "";
      throw new RestError(r.status, `${method} ${path} failed (${r.status}): ${err?.message ?? (text.slice(0, 200) || r.statusText)}.${hint}`, err?.code);
    }
    return json as T;
  }

  async binary(method: string, path: string, body?: unknown): Promise<{ bytes: Uint8Array; filename?: string; type?: string }> {
    const r = await this.f(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.cfg.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) {
      const text = await r.text();
      let msg = text.slice(0, 200);
      try {
        msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg;
      } catch {
        /* not JSON */
      }
      throw new RestError(r.status, `${method} ${path} failed (${r.status}): ${msg}`);
    }
    const disposition = r.headers.get("content-disposition") ?? "";
    const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1];
    return { bytes: new Uint8Array(await r.arrayBuffer()), filename, type: r.headers.get("content-type") ?? undefined };
  }

  /** Raw bytes as the body (uploads). */
  async upload<T>(path: string, bytes: Uint8Array, headers: Record<string, string>): Promise<T> {
    const r = await this.f(`${this.base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.token}`, "content-type": "application/octet-stream", ...headers },
      body: bytes as unknown as BodyInit,
    });
    const text = await r.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!r.ok) {
      const err = (json as { error?: { message?: string; code?: string } } | undefined)?.error;
      throw new RestError(r.status, `POST ${path} failed (${r.status}): ${err?.message ?? (text.slice(0, 200) || r.statusText)}.`, err?.code);
    }
    return json as T;
  }

  /** Upload a file to a document (CAD import); the same bytes again return the same hash. */
  uploadBlob = (id: string, name: string, bytes: Uint8Array) =>
    this.upload<{ hash: string; size: number; name: string; mime: string }>(`/documents/${id}/blobs`, bytes, { "x-filename": encodeURIComponent(name) });
  /** What is inside an uploaded STEP or IGES file (the import dialog's analysis). */
  analyzeBlob = (id: string, hash: string, heal = true) => this.request<ImportAnalysisResponse>("POST", `/documents/${id}/blobs/${hash}/analyze`, { heal });

  /** Search the external COTS STEP catalog (`GET /api/cots/search`). */
  searchCots = (params: { q?: string; category?: string; family?: string; page?: number; page_size?: number }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.category) qs.set("category", params.category);
    if (params.family) qs.set("family", params.family);
    if (params.page) qs.set("page", String(params.page));
    if (params.page_size) qs.set("page_size", String(params.page_size));
    return this.request<Record<string, unknown>>("GET", `/cots/search?${qs.toString()}`);
  };
  /** Fetch external COTS part metadata (`GET /api/cots/parts/{part_id}`). */
  getCotsPart = (partId: string) => this.request<Record<string, unknown>>("GET", `/cots/parts/${encodeURIComponent(partId)}`);
  /** Inspect a public vendor product URL (`POST /api/cots/inspect-url`). */
  inspectVendorUrl = (url: string) => this.request<Record<string, unknown>>("POST", "/cots/inspect-url", { url });
  /** Search live Indian electronics/robotics storefronts (`GET /api/cots/vendors/search`). */
  searchVendors = (params: { q: string; vendors?: string[]; limit?: number; in_stock_only?: boolean }) => {
    const qs = new URLSearchParams({ q: params.q });
    if (params.vendors?.length) qs.set("vendors", params.vendors.join(","));
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.in_stock_only) qs.set("in_stock_only", "true");
    return this.request<Record<string, unknown>>("GET", `/cots/vendors/search?${qs.toString()}`);
  };
  /** Fetch and analyze a COTS STEP/IGES/STL file into a document's blob store (`POST /api/documents/{id}/cots/fetch`). */
  fetchCots = (id: string, req: { part_id?: string; url?: string; file_name?: string; heal?: boolean }) =>
    this.request<Record<string, unknown>>("POST", `/documents/${encodeURIComponent(id)}/cots/fetch`, req);
  /** Search NVIDIA SimReady Central robotics & AI factory OpenUSD assets (`GET /api/cots/simready/search`). */
  searchSimReady = (params: { q?: string; oem?: string; category?: string; page?: number; page_size?: number }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.oem) qs.set("oem", params.oem);
    if (params.category) qs.set("category", params.category);
    if (params.page) qs.set("page", String(params.page));
    if (params.page_size) qs.set("page_size", String(params.page_size));
    return this.request<Record<string, unknown>>("GET", `/cots/simready/search?${qs.toString()}`);
  };
  /** Fetch and convert an NVIDIA SimReady OpenUSD asset into a document (`POST /api/documents/{id}/simready/fetch`). */
  fetchSimReady = (id: string, req: { asset_id: string; name?: string; allow_custom_license?: boolean; max_tris?: number }) =>
    this.request<Record<string, unknown>>("POST", `/documents/${encodeURIComponent(id)}/simready/fetch`, req);

  me = () => this.request<{ user: { id: string; name: string; email: string }; orgs: { id: string; name: string }[] }>("GET", "/auth/me");
  projects = () => this.request<{ id: string; name: string; org_id: string; document_count: number }[]>("GET", "/projects");
  createProject = (org_id: string, name: string) => this.request<{ id: string; name: string }>("POST", "/projects", { org_id, name });
  documents = (q?: { q?: string; project_id?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (q?.q) qs.set("q", q.q);
    if (q?.project_id) qs.set("project_id", q.project_id);
    if (q?.limit) qs.set("limit", String(q.limit));
    const s = qs.toString();
    return this.request<{ id: string; name: string; project_id: string; project_name: string; updated_at: number; role: string | null }[]>("GET", `/documents${s ? `?${s}` : ""}`);
  };
  createDocument = (project_id: string, name: string, template: string, description?: string) =>
    this.request<{ id: string; name: string; default_branch: string }>("POST", "/documents", { project_id, name, template, ...(description ? { description } : {}) });
  document = (id: string) => this.request<{ id: string; name: string; default_branch: string; branches: { id: string; name: string }[]; role: string | null }>("GET", `/documents/${id}`);
  head = (id: string, branch: string) => this.request<BranchHead>("GET", `/documents/${id}/branches/${encodeURIComponent(branch)}`);
  /** `label` names the edit in history ("Agent: added Sketch 2"); servers without labels ignore it. */
  postOp = (id: string, branch: string, op: Op, label?: string) =>
    this.request<{ seq: number; summary: string }>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/ops`, label ? { op, label } : { op });
  regenerate = (id: string, branch: string, tab_id: string, opts: { preview?: Op[]; configuration?: string; rollback?: string; at?: string; mesh_quality?: MeshQuality } = {}) =>
    this.request<RegenResponse>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/regenerate`, { tab_id, ...(opts.preview?.length ? { preview: opts.preview } : {}), ...(opts.configuration ? { configuration: opts.configuration } : {}), ...(opts.rollback ? { rollback: opts.rollback } : {}), ...(opts.at ? { at: opts.at } : {}), ...(opts.mesh_quality && opts.mesh_quality !== "standard" ? { mesh_quality: opts.mesh_quality } : {}) });
  async regenerateBatch(
    id: string,
    branch: string,
    items: readonly { tab_id: string; configuration?: string; rollback?: string; mesh_quality?: MeshQuality }[],
    opts: { at?: string } = {},
  ): Promise<(RegenResponse | null)[]> {
    const out: (RegenResponse | null)[] = new Array(items.length).fill(null);
    if (!items.length) return out;
    const CHUNK = 256;
    const path = `${this.base}/documents/${id}/branches/${encodeURIComponent(branch)}/regenerate-batch`;
    let batchSupported = true;
    for (let off = 0; off < items.length; off += CHUNK) {
      const slice = items.slice(off, off + CHUNK);
      if (batchSupported) {
        const r = await this.f(path, {
          method: "POST",
          headers: { authorization: `Bearer ${this.cfg.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            ...(opts.at ? { at: opts.at } : {}),
            items: slice.map((it) => ({
              tab_id: it.tab_id,
              ...(it.configuration ? { configuration: it.configuration } : {}),
              ...(it.rollback ? { rollback: it.rollback } : {}),
              ...(it.mesh_quality && it.mesh_quality !== "standard" ? { mesh_quality: it.mesh_quality } : {}),
            })),
          }),
        });
        if (r.status === 404 || r.status === 405 || r.status === 501) {
          batchSupported = false;
        } else if (!r.ok) {
          const text = await r.text().catch(() => "");
          throw new RestError(r.status, `POST ${path} failed (${r.status}): ${text.slice(0, 200) || r.statusText}`);
        } else {
          const text = await r.text();
          for (const rawLine of text.split("\n")) {
            const line = rawLine.trim();
            if (!line) continue;
            try {
              const env = JSON.parse(line) as { index: number; ok: boolean; result?: RegenResponse };
              if (env.ok && env.result && env.index >= 0 && env.index < slice.length) {
                out[off + env.index] = env.result;
              }
            } catch {
              /* ignore malformed line */
            }
          }
          continue;
        }
      }
      // Fallback when talking to an older server without /regenerate-batch: bounded parallelism.
      let cursor = 0;
      const CONC = 6;
      await Promise.all(
        Array.from({ length: Math.min(CONC, slice.length) }, async () => {
          while (cursor < slice.length) {
            const i = cursor++;
            const it = slice[i];
            try {
              out[off + i] = await this.regenerate(id, branch, it.tab_id, {
                configuration: it.configuration,
                rollback: it.rollback,
                at: opts.at,
                mesh_quality: it.mesh_quality,
              });
            } catch {
              out[off + i] = null;
            }
          }
        }),
      );
    }
    return out;
  }
  exportFile = (id: string, branch: string, tab_id: string, format: string, body_id?: string, opts: { thread_geometry?: boolean } = {}) => this.binary("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/export`, { tab_id, format, ...(body_id ? { body_id } : {}), ...(opts.thread_geometry ? { thread_geometry: true } : {}) });
  exportAudit = (id: string, body: Record<string, unknown>) => this.request<unknown>("POST", `/documents/${id}/export-audit`, body);
  createBranch = (id: string, name: string, from?: string) => this.request<{ id: string; name: string }>("POST", `/documents/${id}/branches`, { name, ...(from ? { from } : {}) });
  createVersion = (id: string, name: string, description?: string, branch?: string) =>
    this.request<{ id: string; name: string; seq: number }>("POST", `/documents/${id}/versions`, { name, ...(description ? { description } : {}), ...(branch ? { branch } : {}) });

  // ---- drawings, version control and reviews (the document-level tools)
  drawingViews = (id: string, branch: string, body: { drawing: unknown; sheet_id: string | null; sources: unknown[] }) =>
    this.request<{ views: Record<string, unknown>; bboxes: ([number[], number[]] | null)[]; holes?: Record<string, never[]> }>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/drawing-views`, body);
  // R7-F: analysis and 3D PMI (evaluate, propose, export STEP AP242).
  analysis = (id: string, branch: string, body: unknown) => this.request<Record<string, unknown>>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/analysis`, body);
  pmi = (id: string, branch: string, body: unknown) => this.request<Record<string, unknown>>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/pmi`, body);
  /** Structural analysis (gc_features regen/fea.rs): the server answers within 60 s. */
  fea = (id: string, branch: string, body: unknown) => this.request<Record<string, unknown>>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/fea`, body);
  /** Multi-physics simulation (thermal, modal, buckling, fatigue, CFD, beam, nonlinear, drop-impact). */
  multiphysics = (id: string, branch: string | undefined, body: Record<string, unknown>) =>
    this.request<Record<string, unknown>>("POST", `/documents/${id}/branches/${encodeURIComponent(branch ?? "main")}/multiphysics`, body);
  // R7-I: design for manufacturing (run, or action: "catalog").
  dfm = (id: string, branch: string, body: unknown) => this.request<Record<string, unknown>>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/dfm`, body);
  camGeometry = (id: string, branch: string, body: unknown) =>
    this.request<{ sections: { z: number; loops: number[][] }[] }>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/cam-geometry`, body);
  branches = (id: string) => this.request<{ id: string; name: string; protected?: boolean; head_seq?: number; created_at?: number }[]>("GET", `/documents/${id}/branches`);
  /** A document as it was at a version (linked sub-assemblies read their source this way). */
  versionDoc = (id: string, version: string) => this.request<{ doc: Document }>("GET", `/documents/${id}/versions/${encodeURIComponent(version)}`);
  versions = (id: string) => this.request<{ id: string; name: string; branch_id?: string; seq?: number; created_at?: number; description?: string }[]>("GET", `/documents/${id}/versions`);
  /** Documents that link to this one (the relationship graph's used-by index); 404 on servers without it. */
  usedBy = (id: string) => this.request<UsedByResponse>("GET", `/documents/${id}/used-by`);
  history = (id: string, branch: string, limit = 20) => this.request<{ entries?: { seq: number; summary: string; author?: { name?: string }; at?: number }[] } & Record<string, unknown>>("GET", `/documents/${id}/branches/${encodeURIComponent(branch)}/history?limit=${limit}`);
  diff = (id: string, from: string, to: string) => this.request<Record<string, unknown>>("GET", `/documents/${id}/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  mergePreview = (id: string, source: string, target: string) => this.request<{ clean: boolean; conflicts: { path: string; kind?: string; [k: string]: unknown }[]; unresolved: string[] }>("POST", `/documents/${id}/merge/preview`, { source, target });
  merge = (id: string, source: string, target: string, resolutions: Record<string, unknown> = {}) => this.request<Record<string, unknown>>("POST", `/documents/${id}/merge`, { source, target, resolutions });
  reviews = (id: string, status?: string) => this.request<Record<string, unknown>[]>("GET", `/documents/${id}/reviews${status ? `?status=${status}` : ""}`);
  review = (id: string, r: string) => this.request<Record<string, unknown>>("GET", `/documents/${id}/reviews/${r}`);
  createReview = (id: string, body: { title: string; description?: string; source: string; target: string; reviewers?: string[] }) => this.request<Record<string, unknown>>("POST", `/documents/${id}/reviews`, body);
  reviewVerdict = (id: string, r: string, verdict: "approve" | "request-changes", comment?: string) => this.request<Record<string, unknown>>("POST", `/documents/${id}/reviews/${r}/${verdict}`, comment ? { comment } : {});
  mergeReview = (id: string, r: string, resolutions: Record<string, unknown> = {}) => this.request<Record<string, unknown>>("POST", `/documents/${id}/reviews/${r}/merge`, { resolutions });
  // ---- transactions (transactionTools.ts) and document archives
  /** Undo your own edits on a branch: `count` of them, or back to the state at `to_seq` (409 if someone else wrote since). */
  undo = (id: string, branch: string, body: { count?: number; to_seq?: number } = {}) => this.request<StepResponse>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/undo`, body);
  redo = (id: string, branch: string, body: { count?: number } = {}) => this.request<StepResponse>("POST", `/documents/${id}/branches/${encodeURIComponent(branch)}/redo`, body);
  /** The whole document (op log, files, tab map) as a ZIP. */
  archive = (id: string, branch?: string) => this.binary("GET", `/documents/${id}/archive${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`);
  importArchive = (project_id: string, bytes: Uint8Array, name?: string) =>
    this.upload<ArchiveImport>(`/documents/import-archive?project_id=${encodeURIComponent(project_id)}${name ? `&name=${encodeURIComponent(name)}` : ""}`, bytes, { "content-type": "application/zip" });
  searchUsers = (q: string) => this.request<{ id: string; name: string; email: string }[]>("GET", `/users?q=${encodeURIComponent(q)}`);
}
