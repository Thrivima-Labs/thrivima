import { describe, expect, it, vi } from "vitest";
import { ASK_TTL_MS, askAssistant, askPrompt, onAssistantAsk } from "./ask";

describe("askPrompt", () => {
  it("names a single ref so the assistant can copy it", () => {
    expect(askPrompt("End face of Cube 1", ["face:ex.end"])).toBe("On End face of Cube 1 (`face:ex.end`): ");
    expect(askPrompt("Part 1", ["body:b1"])).toBe("On Part 1 (`body:b1`): ");
  });
});

describe("askAssistant", () => {
  it("delivers a queued ask once a listener mounts", () => {
    const got: string[] = [];
    askAssistant({ prompt: "On Face: " });
    const off = onAssistantAsk((a) => got.push(a.prompt));
    expect(got).toEqual(["On Face: "]);
    askAssistant({ prompt: "again" });
    expect(got).toEqual(["On Face: ", "again"]);
    off();
  });
});

describe("asks for one document", () => {
  it("wait for that document's Assistant, and only it takes them", () => {
    const got: string[] = [];
    askAssistant({ prompt: "make a plate", send: true, target: { docId: "d2" } });
    const other = onAssistantAsk((a) => got.push(`d1:${a.prompt}`), { docId: "d1", tabId: "t1" });
    expect(got).toEqual([]);
    const mine = onAssistantAsk((a) => got.push(`d2:${a.prompt}`), { docId: "d2", tabId: "t9" });
    expect(got).toEqual(["d2:make a plate"]);
    askAssistant({ prompt: "tab only", target: { docId: "d1", tabId: "t2" } });
    expect(got).toEqual(["d2:make a plate"]);
    askAssistant({ prompt: "anyone" });
    expect(got).toEqual(["d2:make a plate", "d1:anyone", "d2:anyone"]);
    other();
    mine();
    // The unclaimed tab-only ask is still queued: clear it for the next test.
    onAssistantAsk(() => undefined, { docId: "d1", tabId: "t2" })();
  });

  it("are kept for longer while their design is still on its way", () => {
    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);
    let waits = true;
    askAssistant({ prompt: "a hook", target: { docId: "d4" }, waits: () => waits });
    spy.mockReturnValue(now + 5 * ASK_TTL_MS);
    const got: string[] = [];
    onAssistantAsk((a) => got.push(a.prompt), { docId: "d4" })();
    askAssistant({ prompt: "a cup", target: { docId: "d4" }, waits: () => waits });
    spy.mockReturnValue(now + 10 * ASK_TTL_MS);
    waits = false;
    onAssistantAsk((a) => got.push(a.prompt), { docId: "d4" })();
    expect(got).toEqual(["a hook"]);
    spy.mockRestore();
  });

  it("are dropped when nobody took them within a minute", () => {
    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);
    askAssistant({ prompt: "stale", target: { docId: "d3" } });
    spy.mockReturnValue(now + ASK_TTL_MS + 1);
    const got: string[] = [];
    const off = onAssistantAsk((a) => got.push(a.prompt), { docId: "d3" });
    expect(got).toEqual([]);
    off();
    spy.mockRestore();
  });
});
