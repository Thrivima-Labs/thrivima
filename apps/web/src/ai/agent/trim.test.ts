/** Context trimming: what a shortened tool result keeps, and what is never touched. */
import { describe, expect, it } from "vitest";
import type { LlmMessage } from "./llm";
import { compactResult, lastExchange, messagesSize, TRIM_TO, trimMessages } from "./trim";

const big = (n: number) => "x".repeat(n);

describe("trim", () => {
  it("a shortened result keeps ok, the summary and the refs later calls need", () => {
    const full = JSON.stringify({ ok: true, summary: "Added Sketch 1", sketch: { id: "f1", name: "Sketch 1", plane: "plane:top", frame: { origin: [0, 0, 0] } }, regions: [{ ref: "region:f1:a", area_mm2: 10, holes: 0, boundary: ["a"], inside: [0, 0] }], points: [{ ref: "spoint:f1:p", handle: "p", at: [1, 2] }], dimensions: [big(5000)] });
    const c = JSON.parse(compactResult(full));
    expect(c).toMatchObject({ ok: true, summary: "Added Sketch 1", sketch: { id: "f1", name: "Sketch 1" }, regions: [{ ref: "region:f1:a" }], points: [{ ref: "spoint:f1:p", handle: "p" }], trimmed: true });
    expect(c.dimensions).toBeUndefined();
    expect(compactResult(JSON.stringify(c))).toBe(JSON.stringify(c));
  });

  it("never touches the system prompt, this request or assistant messages; drops old turns in user-first pairs", () => {
    const ms: LlmMessage[] = [
      { role: "system", content: big(1000) },
      { role: "user", content: big(3000) },
      { role: "assistant", content: big(3000) },
      { role: "user", content: "now" },
      { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "t", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "1", content: JSON.stringify({ ok: true, summary: "s", faces: [big(4000)] }) },
      { role: "assistant", content: null, tool_calls: [{ id: "2", type: "function", function: { name: "t", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "2", content: JSON.stringify({ ok: true, summary: "newest", data: big(500) }) },
    ];
    trimMessages(ms, 3, 2500, 1);
    expect(ms[0].content).toHaveLength(1000);
    expect(ms[1]).toMatchObject({ role: "user", content: "now" });
    expect(ms.find((m) => m.tool_call_id === "1")?.content).toMatch(/"trimmed":true/);
    expect(ms.find((m) => m.tool_call_id === "2")?.content).toMatch(/newest/);
    expect(messagesSize(ms)).toBeLessThan(2500);
  });
});

describe("a stable prefix for the provider's cache", () => {
  it("trims well below the budget in one go, so the next steps only append", () => {
    const result = (id: string) => ({ role: "tool" as const, tool_call_id: id, content: JSON.stringify({ ok: true, summary: id, data: big(1000) }) });
    const call = (id: string) => ({ role: "assistant" as const, content: null, tool_calls: [{ id, type: "function" as const, function: { name: "t", arguments: "{}" } }] });
    const ms: LlmMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "go" }];
    for (let i = 0; i < 10; i++) ms.push(call(`c${i}`), result(`c${i}`));
    const budget = messagesSize(ms) - 100;
    expect(trimMessages(ms, 1, budget, 2)).toBeGreaterThan(0);
    expect(messagesSize(ms)).toBeLessThanOrEqual(budget * TRIM_TO);
    // The next step adds one more result and stays under the budget: nothing earlier is rewritten.
    const before = JSON.stringify(ms);
    ms.push(call("c10"), result("c10"));
    expect(trimMessages(ms, 1, budget, 2)).toBe(0);
    expect(JSON.stringify(ms).startsWith(before.slice(0, -1))).toBe(true);
  });
});

describe("R7-G: attachments count at their cost", () => {
  it("drops an earlier turn whose attachments are large, never this request's", () => {
    const big = { type: "gc_attachment" as const, document: "d", hash: "h", id: "a1", tokens: 50_000 };
    const messages: LlmMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "text", text: "read this" }, big] },
      { role: "assistant", content: "done" },
      { role: "user", content: [{ type: "text", text: "and this" }, { ...big, id: "a2" }] },
    ];
    expect(messagesSize(messages)).toBeGreaterThan(400_000);
    trimMessages(messages, 3, 240_000);
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(messages[1].content)).toContain('"a2"');
  });

  it("cuts a chat down to its last question and answer, so a yes still says yes to something", () => {
    const chat: LlmMessage[] = [
      { role: "user", content: "a box" },
      { role: "assistant", content: "Here is your box." },
      { role: "user", content: [{ type: "text", text: `Without the lid. ${big(9000)}` }, { type: "image_url", image_url: { url: big(9000) } }] },
      { role: "assistant", content: `${big(9000)} Shall I take the lid away?` },
    ];
    const kept = lastExchange(chat);
    expect(kept.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(kept[0].content).toMatch(/^Without the lid\./);
    expect(kept[1].content).toMatch(/Shall I take the lid away\?$/);
    expect(messagesSize(kept)).toBeLessThan(2100);
    // Nothing answered yet, or nothing at all: nothing to keep, and it would have to open with the user.
    expect(lastExchange([{ role: "assistant", content: "Hello" }])).toEqual([]);
    expect(lastExchange([])).toEqual([]);
  });
});
