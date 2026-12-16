import { describe, expect, it } from "vitest";
import { attachmentTools, partsOf, type ChatAttachment } from "./attachments";
import { admit, duplicateOf, fingerprintOf, limiter, MAX_FILES_PER_CHAT, MAX_FILES_PER_MESSAGE, MAX_MESSAGE_TOKENS, planMessage, settled, type PendingAttachment } from "./attachPlan";
import { historyOf, type ChatEntry } from "./conversation";
import { httpModel } from "./llm";
import type { AgentTransaction } from "./transaction";

/** R7-G2's mixed message: three images, a STEP, an IGES, an STL and two PDFs. */
const MIXED: ChatAttachment[] = [
  { id: "a1", name: "photo.png", kind: "image", size: 21_000, info: { width: 800, height: 400, tokens: { native: 435, text: 435 } } },
  { id: "a2", name: "bracket.jpg", kind: "image", size: 48_000, info: { width: 1024, height: 768, tokens: { native: 1036, text: 1036 } } },
  { id: "a3", name: "render.webp", kind: "image", size: 9_000, info: { width: 512, height: 512, tokens: { native: 361, text: 361 } } },
  { id: "a4", name: "plate.step", kind: "cad", size: 160_000, info: { parts: 1, tokens: { native: 420, text: 420 } } },
  { id: "a5", name: "block.igs", kind: "cad", size: 30_000, info: { parts: 1, tokens: { native: 310, text: 310 } } },
  { id: "a6", name: "case.stl", kind: "mesh", size: 684, info: { tokens: { native: 90, text: 90 } } },
  { id: "a7", name: "servo.pdf", kind: "pdf", size: 1_400, info: { pages: 2, tokens: { native: 3_260, text: 60 } } },
  { id: "a8", name: "motor.pdf", kind: "pdf", size: 900, info: { pages: 1, tokens: { native: 1_640, text: 40 } } },
].map((a, i) => ({ ...a, document: "doc1", hash: `hash${i + 1}` }) as ChatAttachment);

const chips = (list: ChatAttachment[]): PendingAttachment[] => list.map((a) => ({ ...a, key: `c-${a.id}`, status: "ready", fingerprint: fingerprintOf(a) }));

describe("several files on one message", () => {
  it("admits files one by one: refusals have their own reason, the rest attach", () => {
    const files = Array.from({ length: 23 }, (_, i) => ({ name: `f${i}.png`, size: 10 + i, lastModified: 1 }));
    files.push({ name: "virus.exe", size: 5, lastModified: 1 }, { name: "empty.pdf", size: 0, lastModified: 1 });
    const d = admit(files, [], 0);
    expect(d.filter((x) => x.ok)).toHaveLength(MAX_FILES_PER_MESSAGE);
    expect(d.slice(20, 23).every((x) => !x.ok && /20 files per message/.test(x.reason!))).toBe(true);
    expect(d[23].reason).toMatch(/virus\.exe: attach images/);
    expect(d[24].reason).toMatch(/empty/);
    // The same file again (picker or drop) is refused; refused chips don't count.
    const pending = chips(MIXED.slice(0, 2));
    const again = admit([{ name: "photo.png", size: 21_000, lastModified: 0 }, { name: "new.pdf", size: 3 }], pending, 0);
    expect(again.map((x) => x.ok)).toEqual([false, true]);
    expect(again[0].reason).toMatch(/Already attached/);
    expect(admit([{ name: "x.pdf", size: 3 }], [], MAX_FILES_PER_CHAT)[0].reason).toMatch(/new chat/);
    // Same bytes under another name: found by content hash once uploaded.
    const twin = { ...pending[0], key: "c-twin", id: "a9", name: "copy.png" };
    expect(duplicateOf("hash1", twin.key, [...pending, twin])?.id).toBe("a1");
  });

  it("costs each chip for Claude: images and PDF pages natively, CAD and STL as text", () => {
    const plan = planMessage(chips(MIXED), [], { native: true, vision: true });
    expect([...plan.chips.values()].map((c) => c.tokens)).toEqual([435, 1036, 361, 420, 310, 90, 3260, 1640]);
    expect(plan.tokens).toBe(7552);
    expect(plan.sent).toBe(8);
    expect([...plan.chips.values()].every((c) => c.sent && !c.note)).toBe(true);
  });

  it("an OpenAI-compatible text model: PDFs as text, images say they are not seen, everything still sends", () => {
    const plan = planMessage(chips(MIXED), [], { native: false, vision: false });
    const c = (id: string) => plan.chips.get(`c-${id}`)!;
    expect(c("a1").short).toBe("not seen");
    expect(c("a7")).toMatchObject({ tokens: 60, short: "as text", sent: true });
    expect(c("a4").note).toBeUndefined();
    expect(plan.sent).toBe(8);
  });

  it("Claude's 100 native PDF pages per request: a later PDF goes as text, earlier turns first", () => {
    const big = { ...MIXED[6], info: { pages: 100, tokens: { native: 160_000, text: 9_000 } } };
    const plan = planMessage(chips([MIXED[7]]), [big], { native: true, vision: true });
    expect(plan.chips.get("c-a8")).toMatchObject({ tokens: 40, short: "as text" });
  });

  it("files past the message's token budget are refused one by one and stay for the next message", () => {
    const heavy = (id: string) => ({ ...MIXED[6], id, hash: id, info: { pages: 30, tokens: { native: 80_000, text: 500 } } });
    const plan = planMessage(chips([heavy("b1"), heavy("b2"), MIXED[0], heavy("b3")]), [], { native: true, vision: true });
    expect([...plan.chips.values()].map((c) => c.sent)).toEqual([true, true, true, false]);
    expect(plan.chips.get("c-b3")!.reason).toMatch(new RegExp(`${MAX_MESSAGE_TOKENS / 1000}k`));
  });

  it("sends every file in attach order, to both providers, in one request", async () => {
    const parts = partsOf(MIXED.map((a, i) => (i === 6 ? { ...a, pages: "1-2" } : a)));
    expect(parts.map((p) => (p.type === "gc_attachment" ? p.id : ""))).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    expect(parts[6]).toMatchObject({ pages: "1-2", hash: "hash7", tokens: 3260 });
    for (const provider of [{ baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-5-5", apiKey: "k", dialect: "anthropic" as const }, { baseUrl: "https://api.openai.com/v1", model: "gpt-4o", apiKey: "k" }]) {
      const sent: { messages: { role: string; content: unknown }[]; vision: boolean; dialect?: string }[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
      }) as typeof fetch;
      try {
        await httpModel(provider)({ messages: [{ role: "user", content: [{ type: "text", text: "Compare these." }, ...parts] }], tools: [] });
      } finally {
        globalThis.fetch = real;
      }
      expect(sent).toHaveLength(1);
      const content = sent[0].messages[0].content as { type: string; id?: string }[];
      expect(content.filter((p) => p.type === "gc_attachment").map((p) => p.id)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
      expect(sent[0].vision).toBe(true);
      expect(sent[0].dialect).toBe(provider.dialect);
    }
  });

  it("earlier messages keep their files, as references, on every later turn", () => {
    const entries: ChatEntry[] = [
      { id: "e1", role: "user", content: "Compare these.", attachments: MIXED.slice(0, 5) },
      { id: "e2", role: "assistant", content: "Done." },
      { id: "e3", role: "user", content: "And these.", attachments: MIXED.slice(5) },
    ];
    const h = historyOf(entries);
    const ids = h.flatMap((m) => (Array.isArray(m.content) ? m.content.flatMap((p) => (p.type === "gc_attachment" ? [p.id] : [])) : []));
    expect(ids).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    expect(settled(chips([MIXED[0]])[0])).toEqual(MIXED[0]);
  });

  it("list_attachments and read_attachment take every file of the chat", async () => {
    const [list, read, imp] = attachmentTools({} as AgentTransaction, MIXED);
    const out = (await list.run({})) as unknown as { count: number; attachments: { id: string; format: string }[] };
    expect(out.count).toBe(8);
    expect(out.attachments.map((a) => a.format)).toEqual(["Image", "Image", "Image", "STEP", "IGES", "STL mesh", "PDF", "PDF"]);
    const real = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ text: "…" }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      for (const a of MIXED) expect((await read.run({ id: a.id })).ok).toBe(true);
      expect((await read.run({ id: "motor.pdf", pages: "1" })).ok).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
    expect(urls.slice(0, 8)).toEqual(MIXED.map((a) => `/api/documents/doc1/attachments/${a.hash}/read`));
    expect(urls[8]).toBe("/api/documents/doc1/attachments/hash8/read");
    const pdf = await imp.run({ id: "a7" });
    expect(pdf).toMatchObject({ ok: false });
    expect(String(pdf.error)).toMatch(/not a STEP, IGES or STL file/);
    // STL attachments are importable (calls blobs/{hash}/analyze).
    const analyzeUrls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      analyzeUrls.push(url);
      return new Response(JSON.stringify({ error: { message: "mock stop" } }), { status: 400, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      await imp.run({ id: "a6" });
    } finally {
      globalThis.fetch = real;
    }
    expect(analyzeUrls).toEqual(["/api/documents/doc1/blobs/hash6/analyze"]);
  });

  it("uploads at most four at once", async () => {
    const run = limiter(4);
    let active = 0;
    let peak = 0;
    await Promise.all(Array.from({ length: 9 }, () => run(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    })));
    expect(peak).toBe(4);
  });
});
