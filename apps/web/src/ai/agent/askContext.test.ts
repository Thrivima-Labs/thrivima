import { describe, expect, it } from "vitest";
import { captureName, contextLabel } from "./AgentPanel";
import { historyOf, withContext, type ChatEntry } from "./conversation";

describe("Capture window as context", () => {
  it("names the picture after the tab and the time", () => {
    expect(captureName("Component 1", new Date(2026, 10, 16, 9, 5))).toBe("View · Component 1 · 09:05.png");
    expect(captureName("A/B: C?", new Date(2026, 10, 16, 14, 30))).toBe("View · A-B- C- · 14:30.png");
  });
  it("says when the rebuild profile goes too", () => {
    expect(contextLabel(false)).toBe("Model context");
    expect(contextLabel(true)).toBe("Model context + rebuild profile");
  });
});

describe("model context in the conversation", () => {
  const ctx = { label: "Model context", text: "<model_context>\n{\"tab\":{\"kind\":\"part_studio\"}}\n</model_context>", tokens: 12 };
  it("goes after the user's words, and stays with the message in later turns", () => {
    expect(withContext({ content: "Explain this", context: ctx })).toBe(`Explain this\n\n${ctx.text}`);
    expect(withContext({ content: "Plain" })).toBe("Plain");
    const entries: ChatEntry[] = [
      { id: "1", role: "user", content: "Explain this", context: ctx },
      { id: "2", role: "assistant", content: "It is the top face." },
      { id: "3", role: "user", content: "And the edge?" },
    ];
    const h = historyOf(entries);
    expect(h[0]).toEqual({ role: "user", content: `Explain this\n\n${ctx.text}` });
    expect(h[2]).toEqual({ role: "user", content: "And the edge?" });
  });
});
