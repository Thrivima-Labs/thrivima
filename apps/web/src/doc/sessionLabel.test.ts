import { beforeAll, describe, expect, it } from "vitest";
import { loadWasm } from "../ai/agent/fakeStudio";
import { cleanLabel, LocalSession } from "./session";
import type { Document, Op } from "./types";

beforeAll(loadWasm);

describe("history labels", () => {
  it("are one tidy line of at most 200 characters, like the server keeps them", () => {
    expect(cleanLabel(undefined)).toBeUndefined();
    expect(cleanLabel(" \n ")).toBeUndefined();
    expect(cleanLabel(" Assistant:\n added  4 holes ")).toBe("Assistant: added 4 holes");
    const cut = cleanLabel("word ".repeat(100))!;
    expect([...cut]).toHaveLength(200);
    expect(cut.endsWith("d…")).toBe(true);
  });

  it("name a local edit and its undo", () => {
    const doc: Document = { id: "d", name: "D", tabs: { t: { id: "t", name: "PS", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } } } as unknown as Document;
    const s = new LocalSession(doc, `test.${Math.random()}`);
    const add = (id: string): Op => ({ op: "add_feature", tab: "t", feature: { id, name: id, kind: "sketch", order: `V${id}`, params: {}, suppressed: false } }) as Op;
    expect(s.apply({ op: "batch", ops: [add("a"), add("b")] }, { label: "Assistant: added 2 sketches" })).toBe(true);
    expect(s.apply({ op: "batch", ops: [add("c"), add("d")] })).toBe(true);
    expect(s.history().map((h) => h.summary)).toEqual(["Assistant: added 2 sketches", "2 changes"]);
    s.undo();
    s.undo();
    expect(s.history().at(-1)?.summary).toBe("Undo: Assistant: added 2 sketches");
  });
});
