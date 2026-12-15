import { describe, expect, it } from "vitest";
import { helpHash } from "./help";

describe("helpHash", () => {
  it("keeps today's Learn URLs", () => {
    expect(helpHash("tool:fillet")).toBe("#/learn/tool:fillet");
    expect(helpHash("guide:sketching")).toBe("#/learn/guide:sketching");
  });
  it("opens Learn home without a topic", () => {
    expect(helpHash("")).toBe("#/learn");
  });
  it("keeps a topic in one route segment", () => {
    expect(helpHash("guide:a/b c")).toBe("#/learn/guide:a%2Fb%20c");
  });
});
