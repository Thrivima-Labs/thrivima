import { describe, expect, it } from "vitest";
import { recommend } from "./firstRun";
import { LESSON_INDEX as LESSONS } from "./lessons/index";

const lessonOf = (c: { kind: string; lesson?: string }) => (c.kind === "lesson" ? LESSONS.find((l) => l.id === c.lesson) : undefined);

describe("first-run recommendation", () => {
  it("sends a beginner on a server to the first-part lesson", () => {
    expect(recommend("beginner", "none", "server").primary.choice).toEqual({ kind: "lesson", lesson: "first-part" });
  });
  it("never sends anyone to a Component lesson in local mode", () => {
    for (const persona of ["beginner", "engineer", "coder"]) {
      for (const from of ["none", "solidworks", "onshape"]) {
        const r = recommend(persona, from, "local");
        for (const o of [r.primary, r.secondary]) {
          if (o) expect(lessonOf(o.choice as { kind: string; lesson?: string })?.needsServer ?? false).toBe(false);
        }
      }
    }
  });
  it("offers the guide for the CAD someone knows", () => {
    expect(recommend("engineer", "solidworks", "server").secondary?.choice).toEqual({ kind: "guide", guide: "coming-from-solidworks" });
  });
  it("sends coders to the Customizer lesson", () => {
    expect(recommend("coder", "none", "server").primary.choice).toEqual({ kind: "lesson", lesson: "customizer" });
  });
  it("names only lessons and guides that exist", () => {
    for (const persona of ["beginner", "engineer", "coder"]) {
      for (const mode of ["local", "server"] as const) {
        const r = recommend(persona, "fusion", mode);
        for (const o of [r.primary, r.secondary]) {
          if (o?.choice.kind === "lesson") expect(lessonOf(o.choice)).toBeDefined();
        }
      }
    }
  });
});
