/**
 * Test support: an in-memory gc-server REST layer as a `fetch`. Documents
 * hold real gc-core documents (ops applied with gc-wasm); regenerate returns
 * statuses and stand-in solids (a box per new-body extrude, sized from its
 * sketch's region) and honours `preview`. Enough to test the MCP server's
 * tools without a kernel; the live smoke test covers the real one.
 */
import type { Document, Feature, Op } from "@graphicad/ai-core";
import { kernel } from "./kernel";

/** One history record, with the states around it (the mock's stand-in for stored inverses). */
interface MockRecord {
  seq: number;
  user: string;
  kind: "do" | "undo" | "redo";
  of?: number;
  before: Document;
  summary: string;
}

interface MockBranch {
  doc: Document;
  seq: number;
  /** History by seq; the undo/redo stacks of the token's user ("u1"), as gc-server keeps them per user. */
  log?: Map<number, MockRecord>;
  undo?: number[];
  redo?: number[];
}

interface Doc {
  id: string;
  name: string;
  project_id: string;
  branches: Map<string, MockBranch>;
  versions: { id: string; name: string; seq: number; created_at: number }[];
  ops: Op[];
}

export interface MockServer {
  fetch: typeof fetch;
  docs: Map<string, Doc>;
  /** Make a feature fail to rebuild. */
  failWhen: ((f: Feature) => string | null) | null;
  requests: string[];
  /** What `…/blobs/{hash}/analyze` answers: the shape of testdata/step/assembly_mm.step. */
  analysis: unknown;
  /** R7-G2: files uploaded to each document. */
  files: Map<string, { hash: string; name: string; size: number; mime: string; created_at: number }[]>;
  /** Bodies of every `…/analysis` request, in order. */
  analyses: Record<string, unknown>[];
  /** Called after each op the token's user posts (tests inject another user's edit here). */
  afterOp: ((doc: string, branch: string) => void) | null;
  /** Another user's edit: on the branch's history, on nobody's undo stack of ours. */
  foreignOp(doc: string, branch: string, op: Op): void;
  /** Archives imported (`POST /documents/import-archive`), raw bytes. */
  imports: Uint8Array[];
  /** What `GET /documents/{id}/used-by` answers per document; a document not here gets 404, as a server without the index. */
  usedBy: Map<string, unknown>;
}

const record = (b: MockBranch, user: string, kind: MockRecord["kind"], before: Document, summary: string, of?: number) => {
  b.seq++;
  (b.log ??= new Map()).set(b.seq, { seq: b.seq, user, kind, of, before, summary });
  const undo = (b.undo ??= []);
  const redo = (b.redo ??= []);
  if (user !== "u1") return;
  if (kind === "do") {
    undo.push(b.seq);
    redo.length = 0;
  } else if (kind === "undo") {
    b.undo = undo.filter((x) => x !== of);
    redo.push(b.seq);
  } else {
    b.redo = redo.filter((x) => x !== of);
    undo.push(b.seq);
  }
};

/** What a Deform feature's rebuild reports (gc-features regen/deform.rs), for the stand-in regenerate. */
export function deformStatus(f: Feature): { status: string; message?: string; data: Record<string, unknown> } {
  const p = f.params;
  const moves = p.moves?.t === "json" && Array.isArray(p.moves.v) ? p.moves.v.length : 0;
  const g2 = p.continuity?.t === "choice" && p.continuity.v === "g2";
  const warnings = g2 ? ["the v1 border of face:box:1 meets face:box:0 (plane) at a 90.0° edge: curvature continuity (G2) only exists across a tangent joint, so that border was built G1"] : [];
  return {
    status: warnings.length ? "warning" : "ok",
    ...(warnings.length ? { message: warnings.join("; ") } : {}),
    data: {
      mode: "face_cage",
      faces_changed: moves ? 1 : 0,
      max_deviation_mm: 0.0001,
      refit_tolerance_mm: 0.05,
      refit_ok: true,
      border_tangent_gap_deg: [{ face: "face:box:1", side: "v1", requested: g2 ? "g2" : "g1", achieved: "g1", gap_deg: 0 }],
      worst_border_gap_deg: 0,
      warnings,
      cages: [{ face: "face:box:1", grid: [4, 4], closed: [false, false], surface: "plane", offsets: Array.from({ length: 16 }, (_, q) => (q === 5 ? [0, 0, 5] : [0, 0, 0])), samples: { n: [25, 25], points: [], normals: [] } }],
    },
  };
}

const T = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const BRACKET = {
  file_name: "assembly_mm.step", size: 25584, format: "step", unit: "millimetre", unit_mm: 1, healed: true,
  products: [
    { id: "0:1:1:1", name: "Bracket assembly", display_name: "Bracket assembly", kind: "assembly", solids: 0, shells: 0, faces: 0, face_count: 0, bbox: null, volume: null, color: null, instances: 0 },
    { id: "0:1:1:2", name: "Plate", display_name: "Plate", kind: "part", solids: 1, shells: 0, faces: 0, face_count: 6, bbox: [[0, 0, 0], [40, 20, 5]], volume: 4000, color: [0.8, 0.2, 0.2], instances: 1 },
    { id: "0:1:1:3", name: "Pin set", display_name: "Pin set", kind: "assembly", solids: 0, shells: 0, faces: 0, face_count: 0, bbox: null, volume: null, color: null, instances: 0 },
    { id: "0:1:1:4", name: "Pin", display_name: "Pin", kind: "part", solids: 1, shells: 0, faces: 0, face_count: 3, bbox: [[-3, -3, 0], [3, 3, 12]], volume: 339.3, color: [0.2, 0.4, 0.9], instances: 2 },
  ],
  instances: [
    { path: "4", parent: null, product: "0:1:1:1", name: "", transform: T(0, 0, 0) },
    { path: "4/0", parent: "4", product: "0:1:1:2", name: "Plate:1", transform: T(0, 0, 0) },
    { path: "4/1", parent: "4", product: "0:1:1:3", name: "Pin set:1", transform: T(0, 0, 5) },
    { path: "4/1/2", parent: "4/1", product: "0:1:1:4", name: "Pin:1", transform: T(10, 10, 0) },
    { path: "4/1/3", parent: "4/1", product: "0:1:1:4", name: "Pin:2", transform: T(30, 10, 0) },
  ],
  leaves: [
    { path: "4/0", product: "0:1:1:2", transform: T(0, 0, 0), color: null },
    { path: "4/1/2", product: "0:1:1:4", transform: T(10, 10, 5), color: null },
    { path: "4/1/3", product: "0:1:1:4", transform: T(30, 10, 5), color: null },
  ],
  summary: { parts: 2, instances: 3, placements: 3, assemblies: 2, solids: 2, shells: 0, faces: 0, bbox: [[0, 0, 0], [40, 20, 17]] },
  warnings: [],
  analyze_ms: 12,
};

const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const err = (status: number, message: string) => json(status, { error: { code: "bad_request", message } });

function f32b64(values: number[]): string {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeFloatLE(v, i * 4));
  return buf.toString("base64");
}

export function mockServer(): MockServer {
  const docs = new Map<string, Doc>();
  const blobBytes = new Map<string, Uint8Array>();
  let n = 0;
  const m: MockServer = {
    docs, failWhen: null, requests: [], analysis: BRACKET, files: new Map(), analyses: [], afterOp: null, imports: [], usedBy: new Map(), fetch: undefined as unknown as typeof fetch,
    foreignOp(doc, branch, op) {
      const b = docs.get(doc)!.branches.get(branch)!;
      const before = b.doc;
      b.doc = kernel.docApply(b.doc, op);
      record(b, "u2", "do", before, op.op);
    },
  };

  const regen = (doc: Document, tab: string) => {
    const t = doc.tabs[tab];
    const features: Record<string, { status: string; message?: string; data?: unknown }> = {};
    const bodies: unknown[] = [];
    if (t?.kind.type !== "part_studio") return { tab_id: tab, bodies, features };
    for (const f of Object.values(t.kind.features)) {
      const msg = m.failWhen?.(f) ?? null;
      features[f.id] = msg ? { status: "error", message: msg } : f.kind === "deform" ? deformStatus(f) : { status: "ok" };
      if (msg || f.kind !== "extrude" || (f.params.operation?.t === "choice" && f.params.operation.v !== "new")) continue;
      const depth = f.params.depth?.t === "expr" ? Number.parseFloat(f.params.depth.v) || 10 : 10;
      const face = (name: string, z: number, nz: number) => ({ ref: `face:${f.id}.${name}`, start: 0, count: 0, type: "plane", area: 100, origin: [0, 0, z], normal: [0, 0, nz], axis: null, radius: null });
      bodies.push({
        id: f.id,
        name: `Part ${bodies.length + 1}`,
        kind: "solid",
        positions: f32b64([-5, -5, 0, 5, 5, depth]),
        normals: "",
        indices: "",
        faces: [face("end", depth, 1), face("start", 0, -1)],
        edges: [{ ref: `edge:${f.id}.end|${f.id}.side.a`, points: f32b64([-5, -5, depth, 5, -5, depth]) }],
        mass: { volume: 100 * depth, area: 400, com: [0, 0, depth / 2] },
      });
    }
    // Where the time went, as gc-server reports it (api/vc.rs, geometry.rs).
    const timings = { total_ms: 1250, load_ms: 2, sources_ms: 0, blobs_ms: 0, queued_ms: 1200, regen_ms: 30, output_ms: 15, workers: 6, cache: "hit" };
    return { tab_id: tab, bodies, features, planes: {}, timings };
  };

  m.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    m.requests.push(`${method} ${path}`);
    if (!String((init?.headers as Record<string, string> | undefined)?.authorization ?? "").startsWith("Bearer gcp_")) return err(401, "sign in required");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const raw = !!headers["content-type"] && headers["content-type"] !== "application/json";
    const body = init?.body && !raw ? JSON.parse(String(init.body)) : undefined;
    let mm: RegExpMatchArray | null;
    if (method === "GET" && path === "/projects") return json(200, [{ id: "p1", name: "Designs", org_id: "o1", document_count: docs.size }]);
    if (method === "GET" && path === "/auth/me") return json(200, { user: { id: "u1", name: "Ada", email: "a@x" }, orgs: [{ id: "o1", name: "Org" }] });
    if (method === "GET" && path === "/documents") return json(200, [...docs.values()].map((d) => ({ id: d.id, name: d.name, project_id: d.project_id, project_name: "Designs", updated_at: 0, role: "owner" })));
    if (method === "POST" && path === "/documents") {
      const id = `d${++n}`;
      const doc: Document = { id, name: body.name, units: "mm", tabs: {} };
      if (body.template !== "blank" && body.template !== "scad") doc.tabs.ps1 = { id: "ps1", name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: {} } };
      if (body.template === "scad" || body.template === "default") doc.tabs.sc1 = { id: "sc1", name: "main.scad", order: "W", kind: { type: "scad", source: "" } };
      docs.set(id, { id, name: body.name, project_id: body.project_id, branches: new Map([["main", { doc, seq: 0 }]]), versions: [], ops: [] });
      return json(201, { id, name: body.name, default_branch: "main", branches: [{ id: "b1", name: "main" }], role: "owner" });
    }
    if ((mm = path.match(/^\/documents\/([^/]+)$/)) && method === "GET") {
      const d = docs.get(mm[1]);
      return d ? json(200, { id: d.id, name: d.name, default_branch: "main", branches: [...d.branches.keys()].map((name) => ({ id: name, name })), role: "owner" }) : err(404, "document not found");
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/branches$/)) && method === "GET") {
      const d = docs.get(mm[1]);
      return d ? json(200, [...d.branches.keys()].map((name) => ({ id: name, name, head_seq: d.branches.get(name)!.seq }))) : err(404, "document not found");
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/branches$/)) && method === "POST") {
      const d = docs.get(mm[1])!;
      d.branches.set(body.name, structuredClone(d.branches.get("main")!));
      return json(201, { id: body.name, name: body.name });
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/used-by$/)) && method === "GET") {
      const u = m.usedBy.get(mm[1]);
      return u ? json(200, u) : err(404, `no route ${method} ${path}`);
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/versions$/)) && method === "GET") {
      const d = docs.get(mm[1]);
      return d ? json(200, d.versions) : err(404, "document not found");
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/versions$/)) && method === "POST") {
      const d = docs.get(mm[1])!;
      const v = { id: `v${d.versions.length + 1}`, name: body.name, seq: d.branches.get(body.branch ?? "main")!.seq, created_at: d.versions.length + 1 };
      d.versions.push(v);
      return json(201, v);
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/export-audit$/))) return json(200, { allowed: true, audit_id: 1 });
    if ((mm = path.match(/^\/documents\/([^/]+)\/archive$/)) && method === "GET") {
      const d = docs.get(mm[1]);
      if (!d) return err(404, "document not found");
      return new Response(new TextEncoder().encode(`PK\u0003\u0004 archive of ${d.id} at seq ${d.branches.get("main")!.seq}`), { status: 200, headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${d.name}.thrivima.zip"` } });
    }
    if (path === "/documents/import-archive" && method === "POST") {
      const bytes = init?.body as Uint8Array;
      if (!url.searchParams.get("project_id")) return err(400, "missing field `project_id`");
      if (!new TextDecoder().decode(bytes.slice(0, 2)).startsWith("PK")) return err(400, "not a ZIP archive");
      m.imports.push(bytes);
      const id = `d${++n}`;
      const name = url.searchParams.get("name") ?? "Imported";
      const doc: Document = { id, name, units: "mm", tabs: { ps1: { id: "ps1", name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } } };
      docs.set(id, { id, name, project_id: url.searchParams.get("project_id")!, branches: new Map([["main", { doc, seq: 3 }]]), versions: [], ops: [] });
      return json(201, { document_id: id, name, branch: "main", head_seq: 3, tabs: 1, ops: 3, blobs: 0, versions: 0, verified: true, source: { document_id: "elsewhere", schema_version: 1 } });
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/blobs$/)) && method === "POST") {
      const bytes = init?.body as Uint8Array;
      const name = decodeURIComponent(headers["x-filename"] ?? "");
      if (!name) return err(400, "the X-Filename header names the uploaded file");
      // R7-G2: stored per document by content (the server uses blake3; any content hash will do here).
      let h = 0x811c9dc5;
      for (const x of bytes) h = Math.imul(h ^ x, 0x01000193) >>> 0;
      const f = { hash: `h${bytes.length}x${h.toString(16)}`, size: bytes.length, name, mime: "application/octet-stream", created_at: 0 };
      blobBytes.set(`${mm[1]}:${f.hash}`, new Uint8Array(bytes));
      const list = (m.files.get(mm[1]) ?? []).filter((x) => x.hash !== f.hash);
      m.files.set(mm[1], [...list, f]);
      return json(201, f);
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/blobs$/)) && method === "GET") return json(200, m.files.get(mm[1]) ?? []);
    if ((mm = path.match(/^\/documents\/([^/]+)\/blobs\/([^/]+)$/)) && method === "GET") {
      const hash = decodeURIComponent(mm[2]);
      const f = (m.files.get(mm[1]) ?? []).find((x) => x.hash === hash);
      if (!f) return err(404, "file not found");
      const raw = blobBytes.get(`${mm[1]}:${hash}`) ?? new Uint8Array();
      return new Response(raw.slice(), { status: 200, headers: { "content-type": f.mime } });
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/attachments\/([^/]+)(\/read)?$/))) {
      const f = (m.files.get(mm[1]) ?? []).find((x) => x.hash === decodeURIComponent(mm![2]));
      if (!f) return err(404, "file not found");
      const kind = /\.(png|jpe?g|webp|gif)$/i.test(f.name) ? "image" : /\.pdf$/i.test(f.name) ? "pdf" : /\.(step|stp|iges|igs)$/i.test(f.name) ? "cad" : /\.stl$/i.test(f.name) ? "mesh" : "text";
      if (mm[3]) return json(200, { name: f.name, kind, range: body?.pages ?? null, text: `(${f.name})` });
      return json(200, { hash: f.hash, name: f.name, kind, size: f.size, tokens: { native: 100, text: 50 }, warnings: [], model_text: `(${f.name})` });
    }
    if ((mm = path.match(/^\/documents\/([^/]+)\/blobs\/([^/]+)\/analyze$/)) && method === "POST") return json(200, { ...(m.analysis as object), hash: mm[2] });
    mm = path.match(/^\/documents\/([^/]+)\/branches\/([^/]+)(\/[a-z]+)?$/);
    if (mm) {
      const d = docs.get(mm[1]);
      const b = d?.branches.get(decodeURIComponent(mm[2]));
      if (!d || !b) return err(404, "not found");
      const sub = mm[3] ?? "";
      if (sub === "" && method === "GET") return json(200, { id: mm[2], name: mm[2], seq: b.seq, content_hash: "x", doc: b.doc });
      if (sub === "/ops" && method === "POST") {
        const before = b.doc;
        try {
          b.doc = kernel.docApply(b.doc, body.op);
        } catch (e) {
          return err(400, String(e));
        }
        const summary = body.op.op === "batch" ? `${body.op.ops.length} changes` : body.op.op;
        record(b, "u1", "do", before, summary);
        d.ops.push(body.op);
        m.afterOp?.(d.id, mm[2]);
        return json(200, { seq: b.seq, summary });
      }
      if ((sub === "/undo" || sub === "/redo") && method === "POST") {
        // gc-server's rules (session.rs Session::step): own records only, all or nothing, a stale to_seq is a 409.
        const redo = sub === "/redo";
        const stack = [...((redo ? b.redo : b.undo) ?? [])];
        let targets: number[];
        if (body?.to_seq != null) {
          if (redo) return err(400, "to_seq applies to undo only; pass count to redo");
          const to = Number(body.to_seq);
          if (to > b.seq) return json(409, { error: { code: "conflict", message: `to_seq ${to} is ahead of the branch head (${b.seq}); nothing was undone` } });
          const foreign = [...(b.log?.values() ?? [])].find((r) => r.seq > to && r.user !== "u1");
          if (foreign) return json(409, { error: { code: "conflict", message: `the branch moved: seq ${foreign.seq} after to_seq ${to} is another user's edit (head is ${b.seq}); nothing was undone` } });
          targets = stack.filter((x) => x > to).reverse();
        } else {
          const count = Number(body?.count ?? 1);
          if (!stack.length) return err(400, `nothing to ${redo ? "redo" : "undo"}`);
          if (count > stack.length) return err(400, `asked to ${redo ? "redo" : "undo"} ${count} edits but only ${stack.length} of yours can be ${redo ? "redone" : "undone"} on this branch; nothing was ${redo ? "redone" : "undone"}`);
          targets = stack.slice(-count).reverse();
        }
        const ops = [];
        for (const t of targets) {
          const rec = b.log!.get(t)!;
          const before = b.doc;
          // Stack discipline: reverting the top record gives back the state before it.
          b.doc = rec.before;
          const summary = `${redo ? "Redo" : "Undo"}: ${rec.summary.replace(/^(Undo|Redo): /, "")}`;
          record(b, "u1", redo ? "redo" : "undo", before, summary, t);
          ops.push({ seq: b.seq, kind: redo ? "redo" : "undo", of: t, summary });
        }
        return json(200, { [redo ? "redone" : "undone"]: ops.length, head_seq: b.seq, ops });
      }
      if (sub === "/regenerate" && method === "POST") {
        let doc = b.doc;
        for (const [i, op] of ((body.preview ?? []) as Op[]).entries()) {
          try {
            doc = kernel.docApply(doc, op);
          } catch (e) {
            return err(400, `preview op ${i} is invalid: ${String(e)}`);
          }
        }
        return json(200, regen(doc, body.tab_id));
      }
      if (sub === "/analysis" && method === "POST") {
        m.analyses.push(body);
        let doc = b.doc;
        for (const [i, op] of ((body.preview ?? []) as Op[]).entries()) {
          try {
            doc = kernel.docApply(doc, op);
          } catch (e) {
            return err(400, `preview op ${i} is invalid: ${String(e)}`);
          }
        }
        if (body.kind === "feature_status") {
          const st = (regen(doc, body.tab).features as Record<string, unknown>)[body.feature];
          return st ? json(200, st) : err(400, `no feature \`${body.feature}\` was rebuilt`);
        }
        if (body.kind === "face_uv") {
          return json(200, { face: body.face, surface: "plane", cage_ok: true, why_not: null, closed: [false, false], grid: body.grid ?? [4, 4], u_runs_along: [1, 0, 0], v_runs_along: [0, 1, 0], nodes: [], sides: [] });
        }
        if (body.kind === "raycast") {
          const rays = (body.rays as { origin: number[]; direction: number[] }[]) ?? [];
          return json(200, {
            ok: true,
            kind: "raycast",
            body_count: 1,
            rays: rays.map((r, i) => ({
              index: i,
              origin: r.origin,
              direction: r.direction,
              hit_count: 1,
              nearest: { body_id: "b1", body_name: "Part 1", face: "face:F1.start", t_mm: 5, point: [0, 0, 0], normal: [0, 0, -1], uv: [0, 0] },
              hits: [{ body_id: "b1", body_name: "Part 1", face: "face:F1.start", t_mm: 5, point: [0, 0, 0], normal: [0, 0, -1], uv: [0, 0] }],
            })),
          });
        }
        if (body.kind === "section_area") {
          const sweep = body.sweep as { end_origin: number[]; steps: number } | undefined;
          if (sweep) {
            return json(200, {
              ok: true,
              kind: "section_area",
              origin: body.origin,
              end_origin: sweep.end_origin,
              normal: body.normal,
              steps: sweep.steps,
              summary: { min_area_mm2: 200, max_area_mm2: 200, mean_area_mm2: 200 },
              stations: Array.from({ length: sweep.steps }, (_, step) => ({ step, fraction: sweep.steps > 1 ? step / (sweep.steps - 1) : 0, distance_mm: step * 10, origin: body.origin, total_area_mm2: 200, bodies: [{ id: "b1", name: "Part 1", area_mm2: 200 }] })),
            });
          }
          return json(200, { ok: true, kind: "section_area", origin: body.origin, normal: body.normal, total_area_mm2: 200, bodies: [{ id: "b1", name: "Part 1", area_mm2: 200 }] });
        }
        if (body.kind === "boundary_normals") {
          const pts = (body.points as number[][]) ?? [];
          return json(200, {
            ok: true,
            kind: "boundary_normals",
            tolerance_mm: body.tolerance_mm ?? 0.001,
            points: pts.map((pt, i) => ({
              index: i,
              point: pt,
              on_boundary: true,
              is_crease: i > 0,
              distance_mm: 0,
              normals: i > 0 ? [[1, 0, 0], [0, 0, 1]] : [[0, 0, 1]],
              faces: i > 0 ? ["face:F1.side.l1", "face:F1.end"] : ["face:F1.end"],
              bodies: ["b1"],
            })),
          });
        }
        if (body.kind === "exact_interference") {
          return json(200, {
            ok: true,
            kind: "exact_interference",
            summary: { pairs_checked: 1, overlapping: 0, touching: 0, separate: 1, total_overlap_volume_mm3: 0, min_clearance_gap_mm: 2.5 },
            pairs: [{ body_a: { id: "b1", name: "Part 1" }, body_b: { id: "b2", name: "Part 2" }, status: "separate", overlap_volume_mm3: 0, clearance_gap_mm: 2.5 }],
          });
        }
        return err(400, `unknown analysis \`${body.kind}\``);
      }
      if (sub === "/export" && method === "POST") return new Response(new TextEncoder().encode(`ISO-10303-21; ${body.format}`), { status: 200, headers: { "content-disposition": 'attachment; filename="part.step"' } });
    }
    return err(404, `no route ${method} ${path}`);
  }) as typeof fetch;
  return m;
}
