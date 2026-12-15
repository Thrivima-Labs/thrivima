import { describe, expect, it } from "vitest";
import { searchTopics } from "./search";
import { TAB_TOPICS, tabTopicFor } from "./tabTopics";
import { linkTarget } from "./topics";

const tools = [
  { kind: "fillet", label: "Fillet", summary: "Round edges.", category: "Solid" },
  { kind: "hole", label: "Hole", summary: "Drilled, counterbored or tapped holes.", category: "Solid" },
];

describe("Learn search", () => {
  it("finds a tool by its name", () => {
    expect(searchTopics("fil", tools)[0]).toMatchObject({ topic: "tool:fillet", title: "Fillet" });
  });
  it("needs every word typed", () => {
    // "round" is only in Fillet and "holes" only in Hole: neither tool matches both.
    // (Guides and lessons that discuss round holes legitimately match.)
    expect(searchTopics("round holes", tools).filter((h) => h.topic.startsWith("tool:"))).toEqual([]);
    expect(searchTopics("zzqx holes", tools)).toEqual([]);
  });
  it("finds the tabs' own tools and guides", () => {
    const topics = searchTopics("customizer", tools).map((h) => h.topic);
    expect(topics).toContain("tool:openscad");
    expect(topics).toContain("lesson:customizer");
  });
  it("finds the assistant guide", () => {
    expect(searchTopics("assistant", tools).map((h) => h.topic)).toContain("guide:assistant");
  });
  it("is empty with nothing typed", () => {
    expect(searchTopics("  ", tools)).toEqual([]);
  });
});

describe("help topics", () => {
  it("has a page for every tab's help", () => {
    for (const id of ["openscad", "assembly", "mate", "drawing", "drawing-views", "drawing-datum", "bom"]) expect(tabTopicFor(id)).toBeDefined();
    expect(tabTopicFor("nonsense")).toBeUndefined();
    expect(Object.keys(TAB_TOPICS).length).toBeGreaterThan(0);
  });
  it("follows only help topics and commands in guides", () => {
    expect(linkTarget("guide:variables")).toEqual({ kind: "topic", topic: "guide:variables" });
    expect(linkTarget("cmd:panel.versions")).toEqual({ kind: "command", id: "panel.versions" });
    expect(linkTarget("https://example.com")).toBeNull();
  });
});
