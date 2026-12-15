import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "../doc/types";
import { setDecodeWorkerFactory } from "./decodeClient";
import { BodyCache, mergeBodies, MAX_KNOWN_BODIES, sameOutcome } from "./regenCache";
import type { RegenBody } from "./regen";
import { response, serverBody, unchanged } from "./regenFixtures";
import { serverRegen } from "./serverRegen";

const doc = { tabs: {} } as unknown as Document;
const H = (n: number) => n.toString(16).padStart(16, "0");

interface Call { url: string; body: { tab_id: string; configuration?: string; known_bodies?: string[]; preview?: unknown[] } }
let calls: Call[];
let answers: ((c: Call) => unknown)[];

beforeEach(() => {
  calls = [];
  answers = [];
  setDecodeWorkerFactory(() => null);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const c: Call = { url, body: JSON.parse(init.body as string) };
    calls.push(c);
    const next = answers.shift();
    if (!next) throw new Error("unexpected request");
    const signal = init.signal;
    const out = await next(c);
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  setDecodeWorkerFactory(null);
});

/** Answers the server's way: bodies whose hash the request named come back as markers. */
const server = (bodies: [id: string, seed: number, hash: string][]) => (c: Call) =>
  response(bodies.map(([id, seed, hash]) => (c.body.known_bodies?.includes(hash) ? unchanged(id, hash) : serverBody(id, seed, hash))));

describe("serverRegen: delta merge", () => {
  it("sends known_bodies and reuses an unchanged body by reference", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)], ["b", 2, H(2)]]));
    const r1 = await p.regen(doc, "t1");
    expect(calls[0].body.known_bodies).toBeUndefined();
    expect(calls[0].url).toBe("/api/documents/d1/branches/main/regenerate");

    // b changed (new hash); a did not.
    answers.push(server([["a", 1, H(1)], ["b", 3, H(3)]]));
    const r2 = await p.regen(doc, "t1");
    expect(new Set(calls[1].body.known_bodies)).toEqual(new Set([H(1), H(2)]));
    expect(r2.bodies[0]).toBe(r1.bodies[0]);
    expect(r2.bodies[0].positions).toBe(r1.bodies[0].positions);
    expect(r2.bodies[1]).not.toBe(r1.bodies[1]);
    expect(r2.bodies[1].hash).toBe(H(3));
    expect(r2.timings?.bodies_unchanged).toBe(1);
    expect(r2.client?.decodedIn).toBe("main");
    expect(r2.client?.refetched).toBeUndefined();
  });

  it("takes only the name from an unchanged marker, keeping the arrays", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    const r1 = await p.regen(doc, "t1");
    answers.push(() => response([unchanged("a", H(1), "Bracket")]));
    const r2 = await p.regen(doc, "t1");
    expect(r2.bodies[0].name).toBe("Bracket");
    expect(r2.bodies[0].positions).toBe(r1.bodies[0].positions);
    expect(r2.bodies[0].edges).toBe(r1.bodies[0].edges);
    expect(r2.bodies[0].faceInfo).toBe(r1.bodies[0].faceInfo);
  });

  it("refetches once without known_bodies when a hash is not held here", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    // The server names a body this page never had.
    answers.push(() => response([unchanged("a", H(1)), unchanged("z", H(26))]));
    answers.push(server([["a", 1, H(1)], ["z", 9, H(26)]]));
    const r = await p.regen(doc, "t1");
    expect(calls).toHaveLength(3);
    expect(calls[2].body.known_bodies).toBeUndefined();
    expect(r.bodies.map((b) => b.id)).toEqual(["a", "z"]);
    expect(r.client?.refetched).toBe(true);
  });

  it("treats a known hash under another id as missing", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    answers.push(() => response([unchanged("other", H(1))]));
    answers.push(server([["other", 1, H(7)]]));
    const r = await p.regen(doc, "t1");
    expect(calls).toHaveLength(3);
    expect(r.bodies[0].id).toBe("other");
  });

  it("drops a superseded response and never merges it into what it knows", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    const ac = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    answers.push(async () => {
      await gate;
      return response([serverBody("a", 5, H(5))]);
    });
    const stale = p.regen(doc, "t1", null, null, { signal: ac.signal });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    ac.abort();
    release();
    await expect(stale).rejects.toMatchObject({ name: "AbortError" });
    // The next request still names the body that was drawn, not the stale one.
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    expect(calls[2].body.known_bodies).toEqual([H(1)]);
  });

  it("keeps tabs, configurations and lanes apart: none evicts another", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    const t1 = await p.regen(doc, "t1");
    answers.push(server([["b", 2, H(2)]]));
    await p.regen(doc, "t2");
    answers.push(server([["a", 3, H(3)]]));
    await p.regen(doc, "t1", null, "Large");
    answers.push(server([["a", 4, H(4)]]));
    await p.regen(doc, "t1", "f3", null, { lane: "pick" });
    expect(calls[1].body.known_bodies).toBeUndefined(); // t2 knows nothing of t1
    expect(calls[2].body.known_bodies).toBeUndefined(); // nor does another configuration
    expect(calls[2].body.configuration).toBe("Large");
    expect(calls[3].body.known_bodies).toEqual([H(1)]); // the pick model may name the model's bodies

    // After all that, t1's model still holds its body, by reference.
    answers.push(server([["a", 1, H(1)]]));
    const again = await p.regen(doc, "t1");
    expect(new Set(calls[4].body.known_bodies)).toEqual(new Set([H(1), H(4)]));
    expect(again.bodies[0]).toBe(t1.bodies[0]);
  });

  it("asks for draft only when told, and keeps the editor's standard bodies apart from it", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    const model = await p.regen(doc, "t1");
    expect(calls[0].body).not.toHaveProperty("mesh_quality"); // standard requests are as they always were

    // A BOM's draft request names the standard body; the server answers with it by reference.
    answers.push(server([["a", 1, H(1)]]));
    const bom = await p.regen(doc, "t1", null, null, { meshQuality: "draft" });
    expect((calls[1].body as { mesh_quality?: string }).mesh_quality).toBe("draft");
    expect(calls[1].body.known_bodies).toEqual([H(1)]);
    expect(bom.bodies[0]).toBe(model.bodies[0]);

    // A draft of a changed part, then the editor again: its own standard body comes first, the draft
    // is named too (harmless: the server never answers standard with it) and evicts nothing.
    answers.push(server([["a", 2, H(2)]]));
    await p.regen(doc, "t1", null, null, { meshQuality: "draft" });
    answers.push(server([["a", 1, H(1)]]));
    const again = await p.regen(doc, "t1");
    expect(calls[3].body.known_bodies).toEqual([H(1), H(2)]);
    expect(again.bodies[0]).toBe(model.bodies[0]);
  });

  it("lets Done reuse the bodies the dialog's last preview drew", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    answers.push(server([["a", 8, H(8)]]));
    const preview = await p.regen(doc, "t1", null, null, { preview: [{ op: "noop" } as never] });
    expect(calls[1].body.preview).toHaveLength(1);
    answers.push(server([["a", 8, H(8)]]));
    const done = await p.regen(doc, "t1");
    expect(done.bodies[0]).toBe(preview.bodies[0]);
  });

  it("works with a server that sends no hashes", async () => {
    const p = serverRegen("d1", "main");
    answers.push(() => response([serverBody("a", 1)]));
    await p.regen(doc, "t1");
    answers.push(() => response([serverBody("a", 1)], { timings: { total_ms: 12 } }));
    const r = await p.regen(doc, "t1");
    expect(calls[1].body.known_bodies).toBeUndefined();
    expect(r.timings).toEqual({ total_ms: 12 });
  });
});

describe("BodyCache and mergeBodies", () => {
  const body = (id: string, hash?: string) => ({ id, name: id, hash, positions: new Float32Array(3), indices: new Uint32Array(3), kind: "solid", faceInfo: [] }) as RegenBody;

  it("caps known_bodies at the contract's limit", () => {
    const c = new BodyCache();
    c.store("t", null, "model", Array.from({ length: MAX_KNOWN_BODIES + 10 }, (_, i) => body(`b${i}`, H(i))));
    expect(c.known("t", null, "model").size).toBe(MAX_KNOWN_BODIES);
  });

  it("forgets the least recently stored entry first", () => {
    const c = new BodyCache(2);
    c.store("t1", null, "model", [body("a", H(1))]);
    c.store("t2", null, "model", [body("b", H(2))]);
    c.store("t3", null, "model", [body("c", H(3))]);
    expect(c.last("t1", null, "model")).toBeUndefined();
    expect(c.last("t3", null, "model")).toHaveLength(1);
  });

  it("reports what it could not match", () => {
    const a = body("a", H(1));
    const m = mergeBodies([{ id: "a", name: "a", hash: H(1), unchanged: true }, { id: "b", name: "b", hash: H(2), unchanged: true }], new Map([[H(1), a]]));
    expect(m.bodies).toEqual([a]);
    expect(m.bodies[0]).toBe(a);
    expect(m.missing).toEqual([H(2)]);
    expect(m.reused).toBe(1);
  });

  it("keeps the face frames of a body the server calls unchanged (they are not sent again)", () => {
    const fr = (z: number) => ({ origin: [0, 0, z] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] });
    const full = { ...body("a", H(1)), faceInfo: [{ ref: "face:a.top", start: 0, count: 3, type: "plane" }] } as RegenBody;
    const first = mergeBodies([full], new Map(), { "face:a.top": fr(5), "feature:p1": fr(9) });
    expect(first.bodies[0].facePlanes).toEqual({ "face:a.top": fr(5) });
    const again = mergeBodies([{ id: "a", name: "a", hash: H(1), unchanged: true }], new Map([[H(1), first.bodies[0]]]), { "feature:p1": fr(9) });
    expect(again.planes).toEqual({ "feature:p1": fr(9), "face:a.top": fr(5) });
  });
});

describe("sameOutcome", () => {
  it("holds for the echo of an edit that changed nothing, whatever the times", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    const first = await p.regen(doc, "t1");
    answers.push((c) => ({ ...server([["a", 1, H(1)]])(c), features: { f1: { status: "ok", ms: 3 } }, timings: { total_ms: 2 } }));
    const echo = await p.regen(doc, "t1");
    expect(sameOutcome(first, echo)).toBe(true);
  });

  it("fails when a body, a name or a feature state differs", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    const first = await p.regen(doc, "t1");
    answers.push(server([["a", 2, H(2)]]));
    expect(sameOutcome(first, await p.regen(doc, "t1"))).toBe(false);
    expect(sameOutcome(first, { ...first, bodies: [{ ...first.bodies[0], name: "Bracket" }] })).toBe(false);
    expect(sameOutcome(first, { ...first, features: { f1: { status: "error", message: "x" } } })).toBe(false);
    expect(sameOutcome(null, first)).toBe(false);
  });
});

describe("serverRegen: one request per identical regeneration", () => {
  it("joins the answer already on its way instead of queueing a second copy", async () => {
    const p = serverRegen("d1", "main");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    answers.push(async (c) => {
      await gate;
      return server([["a", 1, H(1)]])(c);
    });
    const a = p.regen(doc, "t1");
    const b = p.regen(doc, "t1");
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(calls.length).toBe(1);
    // Both callers see the same bodies, so a repeated instance draws from one decode.
    expect(rb.bodies[0]).toBe(ra.bodies[0]);
  });

  it("asks again once the first answer has landed", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    answers.push(server([["a", 1, H(1)]]));
    await p.regen(doc, "t1");
    expect(calls.length).toBe(2);
  });

  it("does not join a draft request to a standard one", async () => {
    const p = serverRegen("d1", "main");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    answers.push(async (c) => {
      await gate;
      return server([["a", 1, H(1)]])(c);
    });
    answers.push(server([["a", 2, H(2)]]));
    const a = p.regen(doc, "t1");
    const b = p.regen(doc, "t1", null, null, { meshQuality: "draft" });
    release();
    await Promise.all([a, b]);
    expect(calls.length).toBe(2);
  });

  it("does not share a preview, and does not share across configurations", async () => {
    const p = serverRegen("d1", "main");
    answers.push(server([["a", 1, H(1)]]));
    answers.push(server([["a", 1, H(1)]]));
    const preview = [{ t: "set_param", feature: "f1", param: "depth", value: { t: "expr", v: "3 mm" } }] as never;
    await Promise.all([p.regen(doc, "t1", null, null, { preview }), p.regen(doc, "t1", null, null, { preview })]);
    expect(calls.length).toBe(2);
  });

  it("does not join a request made from the document before an edit", async () => {
    const p = serverRegen("d1", "main");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    answers.push(async (c) => {
      await gate;
      return server([["a", 1, H(1)]])(c);
    });
    answers.push(server([["a", 2, H(2)]]));
    const before = { tabs: {} } as unknown as Document;
    const after = { tabs: {} } as unknown as Document; // the session's next object, after an op
    const old = p.regen(before, "t1");
    const fresh = p.regen(after, "t1");
    release();
    const [ro, rf] = await Promise.all([old, fresh]);
    expect(calls.length).toBe(2);
    expect(rf.bodies[0].hash).toBe(H(2));
    expect(ro.bodies[0].hash).toBe(H(1));
  });

  it("hands a failure to every joined caller, then asks again", async () => {
    const p = serverRegen("d1", "main");
    let fail!: () => void;
    const gate = new Promise<void>((r) => (fail = r));
    answers.push(async () => {
      await gate;
      throw new Error("server went away");
    });
    const a = p.regen(doc, "t1");
    const b = p.regen(doc, "t1");
    fail();
    await expect(a).rejects.toThrow("server went away");
    await expect(b).rejects.toThrow("server went away");
    expect(calls.length).toBe(1);
    // A failure is not remembered: the next request goes out.
    answers.push(server([["a", 1, H(1)]]));
    const r = await p.regen(doc, "t1");
    expect(r.bodies[0].hash).toBe(H(1));
    expect(calls.length).toBe(2);
  });

  it("never shares a request that can be aborted: the editor's next edit must not join it", async () => {
    const p = serverRegen("d1", "main");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    answers.push(async (c) => {
      await gate;
      return server([["a", 1, H(1)]])(c);
    });
    answers.push(server([["a", 1, H(1)]]));
    const a = new AbortController();
    const b = new AbortController();
    const first = p.regen(doc, "t1", null, null, { signal: a.signal });
    const second = p.regen(doc, "t1", null, null, { signal: b.signal });
    release();
    await Promise.all([first, second]);
    expect(calls.length).toBe(2);
  });
});

describe("serverRegen: regenBatch", () => {
  it("decodes streamed NDJSON lines out of order and warms BodyCache", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { items?: { tab_id: string; known_bodies?: string[] }[]; tab_id?: string };
      calls.push({ url, body: body as never });
      if (url.endsWith("/regenerate-batch")) {
        const ndjson = [
          JSON.stringify({ index: 1, ok: true, result: response([serverBody("b", 2, H(2))]) }),
          JSON.stringify({ index: 0, ok: true, result: response([serverBody("a", 1, H(1))]) }),
          JSON.stringify({ index: 2, ok: false, status: 404, message: "missing" }),
        ].join("\n") + "\n";
        return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      return new Response(JSON.stringify(response([serverBody("a", 1, H(1))])), { status: 200 });
    }));

    const p = serverRegen("d1", "main");
    const got: Record<string, string> = {};
    const errs: Record<string, unknown> = {};
    await p.regenBatch!(
      doc,
      [
        { key: "k1", tab: "t1" },
        { key: "k2", tab: "t2" },
        { key: "k3", tab: "t3" },
      ],
      (k, r) => { got[k] = r.bodies[0].hash!; },
      (k, e) => { errs[k] = e; },
    );
    expect(got).toEqual({ k1: H(1), k2: H(2) });
    expect(Object.keys(errs)).toEqual(["k3"]);
    // Follow-up regen knows H(1) from the batch.
    await p.regen(doc, "t1");
    expect(calls[1].body.known_bodies).toEqual([H(1)]);
  });

  it("asks again when the batch it joined is cancelled by its caller (an effect run twice)", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Call["body"];
      calls.push({ url, body });
      if (url.endsWith("/regenerate-batch")) {
        await held;
        if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
        throw new Error("the cancelled batch must not answer");
      }
      return new Response(JSON.stringify(response([serverBody(body.tab_id, 1, H(1))])), { status: 200 });
    }));
    const p = serverRegen("d1", "main");
    const first = new AbortController();
    const firstRun = p.regenBatch!(doc, [{ key: "k1", tab: "t1" }, { key: "k2", tab: "t2" }], () => {}, () => {}, first.signal);
    const got: Record<string, string> = {};
    const errs: string[] = [];
    // The second run starts while the first batch is still on its way, so it joins it; then the first is cancelled.
    const second = p.regenBatch!(doc, [{ key: "k1", tab: "t1" }, { key: "k2", tab: "t2" }], (k, r) => { got[k] = r.bodies[0].hash!; }, (k) => errs.push(k));
    first.abort();
    release();
    await Promise.all([firstRun, second]);
    expect(errs).toEqual([]);
    expect(got).toEqual({ k1: H(1), k2: H(1) });
    expect(calls.filter((c) => c.url.endsWith("/regenerate")).map((c) => c.body.tab_id).sort()).toEqual(["t1", "t2"]);
  });

  it("does not join a batch its caller already cancelled: the next run sends its own batch", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let batches = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Call["body"];
      calls.push({ url, body });
      if (url.endsWith("/regenerate-batch") && batches++ === 0) {
        await held;
        throw new DOMException("aborted", "AbortError");
      }
      if (url.endsWith("/regenerate-batch")) {
        const items = (body as unknown as { items: { tab_id: string }[] }).items;
        const ndjson = items.map((it, index) => JSON.stringify({ index, ok: true, result: response([serverBody(it.tab_id, 1, H(1))]) })).join("\n") + "\n";
        return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      return new Response(JSON.stringify(response([serverBody(body.tab_id, 1, H(1))])), { status: 200 });
    }));
    const p = serverRegen("d1", "main");
    const first = new AbortController();
    const firstRun = p.regenBatch!(doc, [{ key: "k1", tab: "t1" }, { key: "k2", tab: "t2" }], () => {}, () => {}, first.signal);
    // An assembly tab closed and opened again (React mounting it twice): cancelled before the next run starts.
    first.abort();
    const got: Record<string, string> = {};
    const second = p.regenBatch!(doc, [{ key: "k1", tab: "t1" }, { key: "k2", tab: "t2" }], (k, r) => { got[k] = r.bodies[0].hash!; }, () => {});
    release();
    await Promise.all([firstRun, second]);
    expect(got).toEqual({ k1: H(1), k2: H(1) });
    // One batch for both parts, not a /regenerate per part.
    expect(calls.filter((c) => c.url.endsWith("/regenerate-batch"))).toHaveLength(2);
    expect(calls.filter((c) => c.url.endsWith("/regenerate"))).toHaveLength(0);
  });

  it("a cancelled batch leaves nothing behind for the chunks it never started: the next run gets every part", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Call["body"];
      calls.push({ url, body });
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      const items = (body as unknown as { items: { tab_id: string }[] }).items;
      const ndjson = items.map((it, index) => JSON.stringify({ index, ok: true, result: response([serverBody(it.tab_id, 1, H(1))]) })).join("\n") + "\n";
      return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }));
    const p = serverRegen("d1", "main");
    // More parts than two chunks hold, so a cancel leaves a chunk that never starts.
    const items = Array.from({ length: 300 }, (_, i) => ({ key: `k${i}`, tab: `t${i}` }));
    const first = new AbortController();
    const firstRun = p.regenBatch!(doc, items, () => {}, () => {}, first.signal);
    first.abort();
    await firstRun;
    const got = new Set<string>();
    const failed: string[] = [];
    await p.regenBatch!(doc, items, (k) => got.add(k), (k) => failed.push(k));
    expect(failed).toEqual([]);
    expect(got.size).toBe(300);
    expect(calls.filter((c) => c.url.endsWith("/regenerate"))).toHaveLength(0);
  });

  it("falls back to single /regenerate when batch returns 404", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Call["body"];
      calls.push({ url, body });
      if (url.endsWith("/regenerate-batch")) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(JSON.stringify(response([serverBody(body.tab_id, 1, H(body.tab_id === "t1" ? 1 : 2))])), { status: 200 });
    }));

    const p = serverRegen("d1", "main");
    const got: Record<string, string> = {};
    await p.regenBatch!(
      doc,
      [{ key: "k1", tab: "t1" }, { key: "k2", tab: "t2" }],
      (k, r) => { got[k] = r.bodies[0].hash!; },
      () => {},
    );
    expect(got).toEqual({ k1: H(1), k2: H(2) });
    expect(calls.map((c) => c.url)).toEqual([
      "/api/documents/d1/branches/main/regenerate-batch",
      "/api/documents/d1/branches/main/regenerate",
      "/api/documents/d1/branches/main/regenerate",
    ]);
  });

  it("settles concurrent joined callers on 404 batch fallback instead of hanging", async () => {
    let releaseBatch!: () => void;
    const batchGate = new Promise<void>((r) => (releaseBatch = r));
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Call["body"];
      calls.push({ url, body });
      if (url.endsWith("/regenerate-batch")) {
        await batchGate;
        return new Response("Not Found", { status: 404 });
      }
      return new Response(JSON.stringify(response([serverBody(body.tab_id, 1, H(body.tab_id === "t1" ? 11 : 12))])), { status: 200 });
    }));

    const p = serverRegen("d1", "main");
    const got1: Record<string, string> = {};
    const got2: Record<string, string> = {};
    const b1 = p.regenBatch!(
      doc,
      [{ key: "k1", tab: "t1" }, { key: "k2", tab: "t2" }],
      (k, r) => { got1[k] = r.bodies[0].hash!; },
      () => {},
    );
    // Concurrent joiners: both a direct regen() and a second regenBatch() join t1's pending slot.
    const directJoin = p.regen(doc, "t1");
    const b2 = p.regenBatch!(
      doc,
      [{ key: "j1", tab: "t1" }],
      (k, r) => { got2[k] = r.bodies[0].hash!; },
      () => {},
    );

    releaseBatch();
    const [rDirect] = await Promise.all([directJoin, b1, b2]);
    expect(rDirect.bodies[0].hash).toBe(H(11));
    expect(got1).toEqual({ k1: H(11), k2: H(12) });
    expect(got2).toEqual({ j1: H(11) });
  });

  it("chunks >128 items and finishes all chunks across concurrent batch requests", async () => {
    const batchSizes: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { items: { tab_id: string }[] };
      calls.push({ url, body: body as never });
      if (url.endsWith("/regenerate-batch")) {
        batchSizes.push(body.items.length);
        const ndjson = body.items
          .map((it, index) => JSON.stringify({ index, ok: true, result: response([serverBody(it.tab_id, 1, H(index + 1))]) }))
          .join("\n") + "\n";
        return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      return new Response(JSON.stringify(response([])), { status: 200 });
    }));

    const p = serverRegen("d1", "main");
    const items = Array.from({ length: 140 }, (_, i) => ({ key: `k${i}`, tab: `t${i}` }));
    const got: Record<string, string> = {};
    await p.regenBatch!(doc, items, (k, r) => { got[k] = r.bodies[0].id; }, () => {});
    expect(batchSizes).toEqual([128, 12]);
    expect(Object.keys(got).length).toBe(140);
  });
});
