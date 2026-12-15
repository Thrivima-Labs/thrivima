/**
 * Live: the transactional tools and document archives through the real
 * `graphicad-mcp` binary against a real gc-server (GC_LIVE_URL, default
 * http://127.0.0.1:8080) and its kernel. Skipped when no server answers.
 *
 * The archive round trip compares what must survive (tab map, each tab's
 * features as kind + params, op count, blob hashes, instance transforms)
 * and never `content_hash`, which differs between builds that serialise
 * transforms differently (`0` vs `0.0`).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Document } from "@graphicad/ai-core";
import { Rest } from "./rest";

const URL_ = process.env.GC_LIVE_URL ?? "http://127.0.0.1:8080";
const up = await fetch(`${URL_}/api/health`).then((r) => r.ok, () => false);
const STEP = fileURLToPath(new URL("../../../testdata/step/assembly_mm.step", import.meta.url));

let client: Client;
let rest: Rest;
type Result = Record<string, unknown> & { ok: boolean };

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse((r.content as { text: string }[])[0].text) as Result;
}

const featureNames = (doc: Document) => Object.values(doc.tabs).flatMap((t) => (t.kind.type === "part_studio" ? Object.values(t.kind.features).map((f) => f.name) : []));

/** Per tab: name, type, and each feature's kind + params. */
function digest(doc: Document): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(doc.tabs).map(([id, t]) => [id, { name: t.name, type: t.kind.type, features: t.kind.type === "part_studio" ? Object.fromEntries(Object.entries(t.kind.features).map(([fid, f]) => [fid, [f.kind, f.params, !!f.suppressed]])) : null }]),
  );
}

function transforms(doc: Document): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const t of Object.values(doc.tabs)) {
    if (t.kind.type !== "assembly") continue;
    for (const [id, i] of Object.entries(t.kind.collections?.instances ?? {})) out[`${t.name}/${id}`] = (i as { transform: number[] }).transform;
  }
  return out;
}

describe.skipIf(!up)("live: transactions and archives against gc-server", () => {
  beforeAll(async () => {
    const email = `mcp-tx-${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`;
    const reg = await fetch(`${URL_}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "MCP tx", email, password: "mcp-smoke-password" }) });
    expect(reg.status).toBe(201);
    const session = ((await reg.json()) as { token: string }).token;
    const tok = await fetch(`${URL_}/api/auth/tokens`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "mcp tx", expires_in_days: 1 }) });
    const token = ((await tok.json()) as { secret: string }).secret;
    rest = new Rest({ url: URL_, token });
    const bin = fileURLToPath(new URL("../bin/graphicad-mcp.mjs", import.meta.url));
    client = new Client({ name: "tx-live", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, GC_URL: URL_, GC_TOKEN: token } as Record<string, string>, stderr: "ignore" }));
  });
  afterAll(async () => {
    await client?.close();
  });

  it("batch on the kernel: kept when expectations hold, rolled back to the exact document when step 3 fails", async () => {
    const d = await call("create_document", { name: "Live batch" });
    const id = (d.document as { id: string }).id;
    const sk = await call("create_sketch", { document_id: id, plane: "plane:top", entities: [{ type: "rectangle", id: "p", center: [0, 0], width: 60, height: 40, fixed: true }] });
    const region = (sk.regions as { ref: string }[])[0].ref;
    expect(await call("set_variable", { document_id: id, name: "h", value: 10 })).toMatchObject({ ok: true });
    const kept = await call("batch", {
      document_id: id,
      steps: [
        { tool: "add_extrude", args: { profiles: [region], depth: "h", name: "Plate" }, expect: { part_count: 1, body_volume_mm3: { approx: 24000, tol: 0.5 } } },
        { tool: "regenerate", expect: { "parts[0].size_mm": [60, 40, 10] } },
      ],
    });
    expect(kept, JSON.stringify(kept).slice(0, 600)).toMatchObject({ ok: true, changes: 1 });

    const before = await rest.head(id, "main");
    const r = await call("batch", {
      document_id: id,
      steps: [
        { tool: "set_variable", args: { name: "h", value: 20 } },
        { tool: "regenerate", expect: { body_volume_mm3: { approx: 48000, tol: 0.5 } } },
        { tool: "add_extrude", args: { profiles: [region], depth: 5, name: "Boss", operation: "new" }, expect: { part_count: 3 } },
      ],
    });
    expect(r, JSON.stringify(r).slice(0, 800)).toMatchObject({ ok: false, failed_step: 2, rolled_back: 2 });
    expect(String(r.reason)).toMatch(/part_count: wanted 3, got 2/);
    const after = await rest.head(id, "main");
    expect(after.doc.tabs).toEqual(before.doc.tabs);
    expect(featureNames(after.doc)).toEqual(featureNames(before.doc));
    expect(after.seq).toBe(before.seq + 4);
    const regen = await call("regenerate", { document_id: id });
    expect((regen.parts as { volume_mm3: number }[])[0].volume_mm3).toBeCloseTo(24000, 1);
    console.log(`[evidence] batch rollback: seq ${before.seq} → ${after.seq} (2 steps + 2 undos), features ${featureNames(before.doc).length} → ${featureNames(after.doc).length}, volume ${(regen.parts as { volume_mm3: number }[])[0].volume_mm3}`);

    // try_variables on the same document: measured on the kernel, then reverted.
    const t = await call("try_variables", { document_id: id, variables: { h: 25 } });
    expect(t, JSON.stringify(t).slice(0, 600)).toMatchObject({ ok: true, reverted: true, variables: { h: { from: "10 mm", to: "25 mm" } } });
    expect((t.measurements as { body_volume_mm3: number }).body_volume_mm3).toBeCloseTo(60000, 0);
    const back = await rest.head(id, "main");
    expect(back.doc.tabs).toEqual(before.doc.tabs);
    console.log(`[evidence] try_variables h=25: ${(t.measurements as { body_volume_mm3: number }).body_volume_mm3} mm³ measured, reverted; head ${back.seq}`);
  });

  it("archive round trip of a STEP assembly import: tabs, features, ops, blobs and transforms survive", async () => {
    const d = await call("create_document", { name: "Live archive" });
    const id = (d.document as { id: string }).id;
    const imp = await call("import_file", { document_id: id, path: STEP, mode: "assembly" });
    expect(imp, JSON.stringify(imp).slice(0, 600)).toMatchObject({ ok: true });
    // Some history after the import, including an undo record.
    expect(await call("set_variable", { document_id: id, name: "t", value: 3 })).toMatchObject({ ok: true });
    expect(await call("set_variable", { document_id: id, name: "t", value: 4 })).toMatchObject({ ok: true });
    expect(await call("undo", { document_id: id })).toMatchObject({ ok: true, undone: 1 });
    const src = await rest.head(id, "main");

    const dir = mkdtempSync(join(tmpdir(), "gc-archive-live-"));
    const path = join(dir, "live.thrivima.zip");
    const ex = await call("export_document_archive", { document_id: id, path });
    expect(ex).toMatchObject({ ok: true });
    const im = await call("import_document_archive", { path });
    expect(im, JSON.stringify(im)).toMatchObject({ ok: true, verified: true, ops: src.seq });
    const copy = String(im.document_id);
    const dst = await rest.head(copy, "main");

    expect(dst.seq).toBe(src.seq);
    expect(Object.fromEntries(Object.entries(dst.doc.tabs).map(([k, t]) => [k, t.name]))).toEqual(Object.fromEntries(Object.entries(src.doc.tabs).map(([k, t]) => [k, t.name])));
    expect(digest(dst.doc)).toEqual(digest(src.doc));
    const ts = transforms(src.doc);
    expect(Object.keys(ts).length).toBeGreaterThan(1);
    expect(transforms(dst.doc)).toEqual(ts);
    const blobs = async (doc: string) => (await rest.request<{ hash: string }[]>("GET", `/documents/${doc}/blobs`)).map((b) => b.hash).sort();
    expect(await blobs(copy)).toEqual(await blobs(id));
    expect((await blobs(id)).length).toBe(1);
    // The copy rebuilds to the same parts.
    // A Component the import made (the template's Component 1 is empty).
    const studio = (imp.part_studios as string[])[0];
    const vol = async (doc: string) => ((await call("regenerate", { document_id: doc, tab: studio })).parts as { volume_mm3: number }[]).map((p) => p.volume_mm3);
    const [va, vb] = [await vol(id), await vol(copy)];
    expect(va.length).toBeGreaterThan(0);
    expect(vb).toEqual(va);
    console.log(`[evidence] archive: ${ex.bytes} bytes, sha256 ${String(ex.sha256).slice(0, 12)}…; ops ${src.seq}=${dst.seq}; tabs ${Object.keys(src.doc.tabs).length}; instances ${Object.keys(ts).length} (transforms equal); blobs ${(await blobs(id)).join(",").slice(0, 16)}…; volumes ${JSON.stringify(va)} = ${JSON.stringify(vb)}`);
  });
});
