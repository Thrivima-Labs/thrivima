import { ApiError } from "../api/http";
import type { Document } from "../doc/types";
import { persistBodiesToDisk, warmBodyCacheFromDisk } from "./bodyDiskCache";
import { decodeBatchLine, decodeResponse } from "./decodeClient";
import { exportFile } from "./exportFile";
import { withPartNames } from "./partNames";
import { readNdjson } from "./dfm/ndjson";
import type { ExportFormat, MeshQuality, RegenBatchItem, RegenLane, RegenOptions, RegenProvider, RegenResult } from "./regen";
import { BodyCache, mergeBodies } from "./regenCache";
import type { DecodedRegen } from "./regenDecode";
import { RegenQueue } from "./regenQueue";
import { markRegen } from "./regenTiming";

const BATCH_CHUNK = 128;
const BATCH_CONCURRENCY = 2;

/** Exact regeneration through the server's OCCT geometry service. */
export function serverRegen(docId: string, branch: string, at?: string): RegenProvider {
  // Lives as long as the provider: ServerDocument keeps one per document and branch.
  const cache = new BodyCache();
  /**
   * One request per identical regeneration. A page asks for the same tab more
   * than once — a tab used inside a nested sub-assembly, an instance repeated
   * a dozen times — and every copy is queued on the server behind the one
   * before it, so a duplicate costs a full wait and buys nothing. Joining the
   * answer already on its way is what makes the copy free.
   */
  const inflight = new Map<string, Promise<RegenResult>>();
  /**
   * The signal of the batch each in-flight part belongs to. A batch cancelled a moment ago (an assembly tab
   * closed and opened again, React mounting it twice) still has its parts in `inflight` until its fetch rejects;
   * joining them would only get a cancellation back and the parts would then be asked for one by one.
   */
  const inflightSignal = new WeakMap<Promise<RegenResult>, AbortSignal>();
  const joinable = (p: Promise<RegenResult> | undefined) => (p && !inflightSignal.get(p)?.aborted ? p : undefined);
  /** The editor's own requests first, the rest beside them without taking their workers (regenQueue.ts). */
  const queue = new RegenQueue();
  let batchSupported = true;
  const finalizeDecoded = (
    doc: Document,
    tab: string,
    cfg: string | null,
    lane: RegenLane,
    quality: MeshQuality,
    pool: Map<string, import("./regen").RegenBody>,
    got: { decoded: DecodedRegen; fetchMs: number; decodeMs: number; bytes: number; where: "worker" | "main" },
    start: number,
    refetched = false,
  ): { result: RegenResult; missing: boolean } => {
    const m0 = performance.now();
    const merged = mergeBodies(got.decoded.bodies, pool, got.decoded.rest.planes);
    if (merged.missing.length) return { result: null as unknown as RegenResult, missing: true };
    const end = performance.now();
    const r = got.decoded;
    if (r.status === "not_configured") {
      return { result: { bodies: [], features: {}, planes: {}, offline: true, message: "This server has no geometry kernel configured." }, missing: false };
    }
    cache.store(tab, cfg, lane, merged.bodies, quality);
    if (!at && lane === "model" && merged.reused < merged.bodies.length) {
      persistBodiesToDisk(docId, branch, tab, cfg, quality, merged.bodies);
    }
    queue.setWorkers(r.rest.timings?.workers);
    const client = { start, fetchMs: got.fetchMs, decodeMs: got.decodeMs, decodedIn: got.where, mergeMs: end - m0, end, bytes: got.bytes, ...(refetched ? { refetched } : {}) };
    markRegen(client);
    return { result: { bodies: withPartNames(merged.bodies, doc, tab), ...r.rest, planes: merged.planes, client }, missing: false };
  };
  /** `received`: the server has answered (the queue lets the next request go while this one decodes). */
  const run = async (doc: Document, tab: string, rollback?: string | null, configuration?: string | null, opts?: RegenOptions, received?: () => void): Promise<RegenResult> => {
    const signal = opts?.signal;
    const lane: RegenLane = opts?.lane ?? (opts?.preview?.length ? "preview" : "model");
    const cfg = configuration ?? null;
    const quality = opts?.meshQuality ?? "standard";
    const path = `/documents/${docId}/branches/${encodeURIComponent(branch)}/regenerate`;
    // Standard is the server's default: those requests stay byte for byte what they were.
    const req = { tab_id: tab, rollback: rollback ?? undefined, configuration: configuration ?? undefined, at, preview: opts?.preview?.length ? opts.preview : undefined, mesh_quality: quality === "standard" ? undefined : quality };
    const start = performance.now();
    const pool = cache.known(tab, cfg, lane, quality);
    if (!at && lane === "model" && !opts?.preview?.length && pool.size === 0) {
      await warmBodyCacheFromDisk(cache, docId, branch, [{ tab, configuration: cfg, quality }]);
    }
    const warmPool = pool.size ? pool : cache.known(tab, cfg, lane, quality);
    let got = await fetchDecoded(path, { ...req, known_bodies: warmPool.size ? [...warmPool.keys()] : undefined }, signal, received);
    let fetchMs = got.fetchMs;
    let decodeMs = got.decodeMs;
    let bytes = got.bytes;
    let m0 = performance.now();
    let merged = mergeBodies(got.decoded.bodies, warmPool, got.decoded.rest.planes);
    let refetched = false;
    if (merged.missing.length) {
      // The server named a body this page does not hold (another lane replaced it, or the hash is not ours): once more, in full.
      refetched = true;
      got = await fetchDecoded(path, req, signal);
      fetchMs += got.fetchMs;
      decodeMs += got.decodeMs;
      bytes += got.bytes;
      m0 = performance.now();
      merged = mergeBodies(got.decoded.bodies, new Map(), got.decoded.rest.planes);
      if (merged.missing.length) throw new ApiError(502, "The server sent parts by reference without being asked to.");
    }
    const end = performance.now();
    // A superseded request is dropped here, before the cache could learn bodies nobody will show.
    if (signal?.aborted) throw new DOMException("The regeneration was superseded", "AbortError");
    const r = got.decoded;
    if (r.status === "not_configured") return { bodies: [], features: {}, planes: {}, offline: true, message: "This server has no geometry kernel configured." };
    cache.store(tab, cfg, lane, merged.bodies, quality);
    if (!at && lane === "model" && !opts?.preview?.length && merged.reused < merged.bodies.length) {
      persistBodiesToDisk(docId, branch, tab, cfg, quality, merged.bodies);
    }
    queue.setWorkers(r.rest.timings?.workers);
    const client = { start, fetchMs, decodeMs, decodedIn: got.where, mergeMs: end - m0, end, bytes, ...(refetched ? { refetched } : {}) };
    markRegen(client);
    // Names people gave their parts live in the document (partNames.ts); every consumer gets them from here.
    return { bodies: withPartNames(merged.bodies, doc, tab), ...r.rest, planes: merged.planes, client };
  };
  return {
    previews: true,
    exportFile: (tab: string, format: ExportFormat, fileName?: string) =>
      exportFile(docId, branch, tab, format, fileName ? { fileName } : undefined),
    server: { docId, branch },
    // R7-B: the server's flat-pattern writer, as text (the assistant's flat_pattern tool).
    async flatFile(tab, format, bodyId, preview) {
      const r = await fetch(`/api/documents/${docId}/branches/${encodeURIComponent(branch)}/export`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tab_id: tab, format: format === "svg" ? "flat_svg" : "dxf", body_id: bodyId, preview: preview?.length ? preview : undefined }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new ApiError(r.status, j?.error?.message ?? r.statusText);
      }
      return r.text();
    },
    // R7-F: analysis and PMI at the branch head (or the viewed version's document is not analysed).
    analyze: (req, signal) => post<Record<string, unknown>>(`/documents/${docId}/branches/${encodeURIComponent(branch)}/analysis`, req, signal),
    pmi: (req, signal) => post<Record<string, unknown>>(`/documents/${docId}/branches/${encodeURIComponent(branch)}/pmi`, req, signal),
    // Structural analysis: fields come back as base64 f32 under a hash the panel quotes back.
    fea: (req, signal) => post<Record<string, unknown>>(`/documents/${docId}/branches/${encodeURIComponent(branch)}/fea`, req, signal),
    // Drawings: hidden lines of a sheet, for the Assistant's drawing tools (the Drawing tab has its own provider).
    drawingViews: (drawing, sheet, sources, signal) => post<Record<string, unknown>>(`/documents/${docId}/branches/${encodeURIComponent(branch)}/drawing-views`, { drawing, sheet_id: sheet, sources }, signal),
    // R7-I: manufacturability checks at the branch head.
    dfm: (req, signal) => post<Record<string, unknown>>(`/documents/${docId}/branches/${encodeURIComponent(branch)}/dfm`, req, signal),
    async dfmStream(req, onEvent, signal) {
      const r = await fetch(`/api/documents/${docId}/branches/${encodeURIComponent(branch)}/dfm`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...req, stream: true }),
        signal,
      });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({}));
        throw new ApiError(r.status, j?.error?.message ?? r.statusText, j);
      }
      // Aborting the fetch cancels the run on the server.
      await readNdjson(r.body, onEvent);
    },
    async regen(doc: Document, tab: string, rollback?: string | null, configuration?: string | null, opts?: RegenOptions): Promise<RegenResult> {
      // Only requests nobody can cancel join each other. An abortable request belongs
      // to an editor that is about to change the model, and joining one that started
      // before the change would answer with the model as it was — so those run alone,
      // exactly as before. A preview is a different question on every keystroke, and a
      // pick must not wait behind a model rebuild.
      const shared = !opts?.preview?.length && (opts?.lane ?? "model") === "model" && !opts?.signal;
      // The editor's own requests leave at once with a worker kept free for them; its model (a page
      // open, a tab switched to, the model after an edit) cancels background requests that would
      // take that worker, and they are asked again after it.
      if (!shared) return queue.foreground((received) => run(doc, tab, rollback, configuration, opts, received), !opts?.preview?.length && (opts?.lane ?? "model") === "model");
      // The document object is part of the key: a session replaces it on every op, so a
      // request made after an edit (an assembly refetching the part that just changed)
      // never joins one that left before the edit and would answer with the old model.
      // The quality too: an assembly drawing a part must not take the draft a BOM asked for.
      const key = [docVersion(doc), tab, configuration ?? "", rollback ?? "", at ?? "", opts?.meshQuality ?? "standard"].join("\u0000");
      const had = joinable(inflight.get(key));
      if (had) return had;
      // Nobody waits on these to edit: they fill in another tab's parts (an assembly, a drawing,
      // ghosts), so they leave after the editor's own and never take the worker it needs.
      const p = queue.background((signal, received) => run(doc, tab, rollback, configuration, { ...opts, signal }, received));
      inflight.set(key, p);
      const done = () => {
        if (inflight.get(key) === p) inflight.delete(key);
      };
      void p.then(done, done);
      return p;
    },
    async regenBatch(
      doc: Document,
      items: readonly RegenBatchItem[],
      onItem: (key: string, result: RegenResult) => void,
      onError: (key: string, err: unknown) => void,
      signal?: AbortSignal,
    ): Promise<void> {
      const regenSingle = this.regen.bind(this);
      const runFallback = async (list: readonly RegenBatchItem[]) => {
        await Promise.allSettled(list.map((it) =>
          regenSingle(doc, it.tab, null, it.configuration ?? null, { meshQuality: it.meshQuality })
            .then((r) => !signal?.aborted && onItem(it.key, r), (e) => !signal?.aborted && onError(it.key, e)),
        ));
      };
      if (!batchSupported) return runFallback(items);

      const batchPath = `/api/documents/${docId}/branches/${encodeURIComponent(branch)}/regenerate-batch`;
      const v = docVersion(doc);
      const pendingItems: RegenBatchItem[] = [];
      const joined: Promise<void>[] = [];
      for (const it of items) {
        const cfg = it.configuration ?? null;
        const q = it.meshQuality ?? "standard";
        const ikey = [v, it.tab, cfg ?? "", "", at ?? "", q].join("\u0000");
        const had = joinable(inflight.get(ikey));
        if (had) {
          joined.push(had.then(
            (r) => { if (!signal?.aborted) onItem(it.key, r); },
            (e) => {
              if (signal?.aborted) return;
              // The batch we joined was cancelled by its own caller (React re-running an assembly's effect, a tab
              // left): that is no answer for us, so ask again rather than show the part as failed for good.
              if (!isAbort(e)) return onError(it.key, e);
              return regenSingle(doc, it.tab, null, cfg, { meshQuality: it.meshQuality })
                .then((r) => { if (!signal?.aborted) onItem(it.key, r); }, (e2) => { if (!signal?.aborted) onError(it.key, e2); });
            },
          ));
        } else {
          pendingItems.push(it);
        }
      }

      // Pre-register inflight slots synchronously BEFORE awaiting IndexedDB so a concurrent
      // second caller on the same tick joins this batch cleanly.
      const pendingSlots = pendingItems.map((it) => {
        const cfg = it.configuration ?? null;
        const quality = it.meshQuality ?? "standard";
        const ikey = [v, it.tab, cfg ?? "", "", at ?? "", quality].join("\u0000");
        let resolve!: (r: RegenResult) => void;
        let reject!: (e: unknown) => void;
        const promise = new Promise<RegenResult>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        // Suppress unhandled rejection warnings when nobody joins via `inflight`.
        promise.catch(() => undefined);
        // A slot left by a batch its caller cancelled is no answer for anyone: take its place.
        if (!joinable(inflight.get(ikey))) {
          inflight.set(ikey, promise);
          if (signal) inflightSignal.set(promise, signal);
        }
        return { it, cfg, quality, ikey, pool: new Map<string, import("./regen").RegenBody>(), settled: false, resolve, reject, promise };
      });

      if (!at && pendingSlots.length && typeof indexedDB !== "undefined") {
        await warmBodyCacheFromDisk(
          cache,
          docId,
          branch,
          pendingSlots.map((s) => ({
            tab: s.it.tab,
            configuration: s.cfg,
            quality: s.quality,
          })),
        );
      }

      for (const s of pendingSlots) {
        s.pool = cache.known(s.it.tab, s.cfg, "model", s.quality);
      }

      const chunks: (typeof pendingSlots)[] = [];
      for (let off = 0; off < pendingSlots.length; off += BATCH_CHUNK) {
        chunks.push(pendingSlots.slice(off, off + BATCH_CHUNK));
      }

      const runFallbackSlots = async (slots: readonly (typeof pendingSlots)[number][]) => {
        for (const s of slots) {
          if (!s.settled && inflight.get(s.ikey) === s.promise) inflight.delete(s.ikey);
        }
        await Promise.allSettled(slots.map((s) =>
          regenSingle(doc, s.it.tab, null, s.cfg, { meshQuality: s.quality })
            .then(
              (r) => {
                if (!s.settled) {
                  s.settled = true;
                  s.resolve(r);
                }
                if (!signal?.aborted) onItem(s.it.key, r);
              },
              (e) => {
                if (!s.settled) {
                  s.settled = true;
                  s.reject(e);
                }
                if (!signal?.aborted) onError(s.it.key, e);
              },
            ),
        ));
      };

      const runChunk = async (typedSlots: typeof pendingSlots): Promise<void> => {
        if (signal?.aborted || !batchSupported) return;
        const start = performance.now();
        const settleOk = (slot: (typeof typedSlots)[number], r: RegenResult) => {
          if (slot.settled) return;
          slot.settled = true;
          if (inflight.get(slot.ikey) === slot.promise) inflight.delete(slot.ikey);
          slot.resolve(r);
          if (!signal?.aborted) onItem(slot.it.key, r);
        };
        const settleErr = (slot: (typeof typedSlots)[number], e: unknown) => {
          if (slot.settled) return;
          slot.settled = true;
          if (inflight.get(slot.ikey) === slot.promise) inflight.delete(slot.ikey);
          slot.reject(e);
          if (!signal?.aborted) onError(slot.it.key, e);
        };

        try {
          const r = await fetch(batchPath, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              at,
              items: typedSlots.map((s) => ({
                tab_id: s.it.tab,
                configuration: s.cfg ?? undefined,
                known_bodies: s.pool.size ? [...s.pool.keys()] : undefined,
                mesh_quality: s.quality === "standard" ? undefined : s.quality,
              })),
            }),
            signal,
          });
          if (r.status === 404 || r.status === 405 || r.status === 501) {
            batchSupported = false;
            const retrySlots = typedSlots.filter((s) => !s.settled);
            await runFallbackSlots(retrySlots);
            return;
          }
          if (!r.ok || !r.body) {
            const text = await r.text().catch(() => "");
            let j: { error?: { message?: string }; message?: string } | undefined;
            try { j = text ? JSON.parse(text) : undefined; } catch { /* non-JSON */ }
            throw new ApiError(r.status, j?.error?.message ?? j?.message ?? r.statusText, j);
          }

          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          const lineTasks: Promise<void>[] = [];
          const handleLine = (line: string) => {
            const bytes = line.length;
            const task = (async () => {
              const decodedLine = await decodeBatchLine(line, signal);
              const { batch } = decodedLine;
              const s = typedSlots[batch.index];
              if (!s) return;
              if (!batch.ok) {
                settleErr(s, new ApiError(batch.status ?? 500, batch.message ?? "Regeneration failed"));
                return;
              }
              const fetchMs = performance.now() - start;
              const fin = finalizeDecoded(doc, s.it.tab, s.cfg, "model", s.quality, s.pool, { decoded: decodedLine.result, fetchMs, decodeMs: decodedLine.ms, bytes, where: decodedLine.where }, start);
              if (fin.missing) {
                const res = await run(doc, s.it.tab, null, s.cfg, { meshQuality: s.quality, signal });
                settleOk(s, res);
              } else {
                settleOk(s, fin.result);
              }
            })().catch((e) => {
              if ((e as { name?: string })?.name === "AbortError") return;
              void e;
            });
            lineTasks.push(task);
          };

          for (;;) {
            const { value, done } = await reader.read();
            buf += done ? dec.decode() : dec.decode(value, { stream: true });
            let nl = buf.indexOf("\n");
            while (nl >= 0) {
              const line = buf.slice(0, nl).trim();
              buf = buf.slice(nl + 1);
              if (line) handleLine(line);
              nl = buf.indexOf("\n");
            }
            if (done) {
              const tail = buf.trim();
              if (tail) handleLine(tail);
              break;
            }
          }
          await Promise.allSettled(lineTasks);
          for (const s of typedSlots) {
            if (!s.settled) settleErr(s, signal?.aborted ? abortError() : new ApiError(502, "Stream ended before part result arrived"));
          }
        } catch (e) {
          for (const s of typedSlots) {
            if (!s.settled) {
              s.settled = true;
              if (inflight.get(s.ikey) === s.promise) inflight.delete(s.ikey);
              s.reject(e);
              if (!signal?.aborted) onError(s.it.key, e);
            }
          }
        }
      };

      // Run up to BATCH_CONCURRENCY chunk streams simultaneously so HTTP download,
      // server worker execution, and multi-worker JSON/base64 decoding overlap.
      let cursor = 0;
      const workerCount = Math.min(BATCH_CONCURRENCY, chunks.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < chunks.length && !signal?.aborted) {
            const chunk = chunks[cursor++];
            if (!batchSupported) {
              await runFallbackSlots(chunk.filter((s) => !s.settled));
              continue;
            }
            await runChunk(chunk);
          }
        }),
      );
      // A cancel keeps later chunks from starting, and the per-part fallback answers its caller directly: either way
      // these slots will never be answered. Left pending, a later caller joining one would wait for ever; rejected
      // as cancelled, it asks again on its own.
      for (const s of pendingSlots) {
        if (s.settled) continue;
        s.settled = true;
        if (inflight.get(s.ikey) === s.promise) inflight.delete(s.ikey);
        s.reject(abortError());
      }
      if (joined.length) await Promise.allSettled(joined);
    },
  };
}

function isAbort(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "AbortError";
}
function abortError(): Error {
  return Object.assign(new Error("Regeneration cancelled"), { name: "AbortError" });
}

/** A number per document object: sessions never mutate a document, they replace it. */
const versions = new WeakMap<Document, number>();
let nextVersion = 1;
function docVersion(doc: Document): number {
  let v = versions.get(doc);
  if (v == null) versions.set(doc, (v = nextVersion++));
  return v;
}

/** One POST, its body decoded off the main thread, with how long each took (also the guest provider's, guestRegen.ts). */
export async function fetchDecoded(path: string, body: unknown, signal?: AbortSignal, received?: () => void): Promise<{ decoded: DecodedRegen; fetchMs: number; decodeMs: number; bytes: number; where: "worker" | "main" }> {
  const t0 = performance.now();
  const r = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) {
    const text = await r.text();
    let json: unknown = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      /* non-JSON */
    }
    const msg = (json as { error?: { message?: string }; message?: string })?.error?.message ?? (json as { message?: string })?.message ?? r.statusText;
    throw new ApiError(r.status, msg, json);
  }
  // Bytes, not a Blob: Chrome keeps a Blob in its browser-side store, which refuses a few hundred megabytes (a big
  // import's mesh) when its disk or memory quota is short, and the fetch then fails as net::ERR_FAILED 200.
  const buf = r.status === 204 ? new ArrayBuffer(0) : await r.arrayBuffer();
  const bytes = buf.byteLength;
  const fetchMs = performance.now() - t0;
  received?.();
  const d = await decodeResponse(buf, signal);
  return { decoded: d.result, fetchMs, decodeMs: d.ms, bytes, where: d.where };
}

/**
 * `api()` from api/http.ts plus an AbortSignal, which `api()` does not take
 * yet: a superseded preview must cancel its request, not only be ignored.
 * Switch back to `api()` once it accepts a signal (S0).
 */
async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (r.status === 204) return undefined as T;
  const text = await r.text();
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON */
  }
  if (!r.ok) {
    const msg = (json as { error?: { message?: string }; message?: string })?.error?.message ?? (json as { message?: string })?.message ?? r.statusText;
    throw new ApiError(r.status, msg, json);
  }
  return json as T;
}
