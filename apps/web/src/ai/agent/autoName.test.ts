import { describe, expect, it, vi } from "vitest";
import type { Document } from "../../doc/types";
import { registerActiveDocTitle } from "../../shell/docTitle";
import {
  inferBuiltComponentName,
  inferBuiltDocumentName,
  isDefaultComponentName,
  isGenericPartName,
  isUntitledDocName,
  maybeAutoNameDocument,
  planAutoNameComponent,
} from "./autoName";

function makeDoc(tabs: Record<string, { name: string; features?: Record<string, unknown>; library?: boolean; parts?: Record<string, { name?: string }> }>): Document {
  return {
    id: "doc-1",
    name: "Untitled part",
    units: "mm",
    tabs: Object.fromEntries(
      Object.entries(tabs).map(([id, t], i) => [
        id,
        {
          id,
          name: t.name,
          order: String.fromCharCode(65 + i),
          kind: {
            type: "part_studio" as const,
            variables: {},
            features: (t.features ?? {}) as never,
            ...(t.library || t.parts
              ? {
                  collections: {
                    ...(t.library ? { library: { meta: { family: "cots-step", variant: "x", version: 1, designation: "X", description: "X" } } } : {}),
                    ...(t.parts ? { parts: t.parts } : {}),
                  },
                }
              : {}),
          },
        },
      ]),
    ),
  };
}

describe("autoName", () => {
  it("recognizes untitled placeholder document names", () => {
    expect(isUntitledDocName("")).toBe(true);
    expect(isUntitledDocName("Untitled")).toBe(true);
    expect(isUntitledDocName("Untitled part")).toBe(true);
    expect(isUntitledDocName("Untitled document")).toBe(true);
    expect(isUntitledDocName("Untitled script")).toBe(true);
    expect(isUntitledDocName("Untitled part 2")).toBe(true);
    expect(isUntitledDocName("Desk organizer")).toBe(false);
    expect(isUntitledDocName("L-bracket")).toBe(false);
  });

  it("recognizes default placeholder Component names while preserving user-given names", () => {
    expect(isDefaultComponentName("")).toBe(true);
    expect(isDefaultComponentName("Component 1")).toBe(true);
    expect(isDefaultComponentName("Component 2")).toBe(true);
    expect(isDefaultComponentName("Part Studio 1")).toBe(true);
    expect(isDefaultComponentName("Untitled")).toBe(true);
    expect(isDefaultComponentName("Untitled component")).toBe(true);

    // User-given names must NEVER be classified as default placeholders.
    expect(isDefaultComponentName("Motor Mount")).toBe(false);
    expect(isDefaultComponentName("Chassis")).toBe(false);
    expect(isDefaultComponentName("Box")).toBe(false);
    expect(isDefaultComponentName("Component 1 copy")).toBe(false);
    expect(isDefaultComponentName("My Part")).toBe(false);
  });

  it("recognizes generic body placeholder names", () => {
    expect(isGenericPartName("Part 1")).toBe(true);
    expect(isGenericPartName("Body 2")).toBe(true);
    expect(isGenericPartName("Extrude 1")).toBe(true);
    expect(isGenericPartName("Mounting bracket")).toBe(false);
  });

  it("prefers a single meaningful named part over the raw prompt", () => {
    expect(inferBuiltDocumentName({ prompt: "make me a thing", partNames: ["Mounting bracket"] })).toBe("Mounting bracket");
    expect(inferBuiltDocumentName({ prompt: "make me a bracket for a shelf", partNames: ["Part 1"] })).toBe("Bracket for a shelf");
    expect(inferBuiltDocumentName({ prompt: "design an L-bracket 60x40x5mm", partNames: ["Base plate", "Flange"] })).toBe("L-bracket 60x40x5mm");
  });

  it("skips non-descriptive confirmation and incremental dress-up prompts for Component naming", () => {
    expect(inferBuiltDocumentName({ prompt: "yes, go ahead", partNames: ["Part 1"] })).toBeNull();
    expect(inferBuiltDocumentName({ prompt: "continue", partNames: [] })).toBeNull();
    expect(inferBuiltComponentName({ prompt: "add 2mm fillets to all edges", partNames: ["Part 1"] })).toBeNull();
    expect(inferBuiltComponentName({ prompt: "change thickness to 5mm", partNames: [] })).toBeNull();
    // If a meaningful part name exists, use it even on an edit prompt.
    expect(inferBuiltComponentName({ prompt: "add 2mm fillets to all edges", partNames: ["Bearing Housing"] })).toBe("Bearing Housing");
  });

  it("plans intelligent Component rename ONLY when user has not named it, and deduplicates against other tabs", () => {
    const f1 = { f1: { id: "f1", name: "Extrude 1", order: "a", kind: "extrude", suppressed: false, params: {} } };

    // Default-named Component with a named part -> uses part name
    const d1 = makeDoc({ t1: { name: "Component 1", features: f1, parts: { b1: { name: "Chassis Baseplate" } } } });
    expect(planAutoNameComponent(d1, "t1", { prompt: "design an rc car base" })).toEqual({ tab: "t1", name: "Chassis Baseplate" });

    // Default-named Component without part name -> infers from build prompt
    const d2 = makeDoc({ t1: { name: "Component 1", features: f1 } });
    expect(planAutoNameComponent(d2, "t1", { prompt: "build a pillow block bearing housing" })).toEqual({ tab: "t1", name: "Pillow block bearing housing" });

    // User-given Component name -> strict priority, NEVER overwritten!
    const dUser = makeDoc({ t1: { name: "My Custom Frame", features: f1, parts: { b1: { name: "Chassis Baseplate" } } } });
    expect(planAutoNameComponent(dUser, "t1", { prompt: "build an rc car chassis" })).toBeNull();

    // Colliding tab name -> deduplicates cleanly ("Bearing Housing 2")
    const dDup = makeDoc({
      t1: { name: "Bearing Housing", features: f1 },
      t2: { name: "Component 2", features: f1, parts: { b1: { name: "Bearing Housing" } } },
    });
    expect(planAutoNameComponent(dDup, "t2", { prompt: "make bearing housing" })).toEqual({ tab: "t2", name: "Bearing Housing 2" });

    // Library / COTS tabs and empty tabs are untouched
    const dLib = makeDoc({ t1: { name: "Component 1", features: f1, library: true } });
    expect(planAutoNameComponent(dLib, "t1", { prompt: "insert bearing" })).toBeNull();
    const dEmpty = makeDoc({ t1: { name: "Component 1", features: {} } });
    expect(planAutoNameComponent(dEmpty, "t1", { prompt: "make a bracket" })).toBeNull();
  });

  it("renames an untitled document once and never overwrites a user-chosen name", () => {
    let name = "Untitled part";
    const rename = vi.fn((n: string) => {
      name = n;
    });
    const dispose = registerActiveDocTitle({ docId: "doc-1", getName: () => name, rename });
    try {
      expect(maybeAutoNameDocument("doc-other", { prompt: "make a bracket" })).toBeNull();
      expect(rename).not.toHaveBeenCalled();

      expect(maybeAutoNameDocument("doc-1", { prompt: "make an L-bracket with two M5 holes", partNames: ["Part 1"] })).toBe("L-bracket with two M5 holes");
      expect(rename).toHaveBeenCalledWith("L-bracket with two M5 holes");
      expect(name).toBe("L-bracket with two M5 holes");

      // Subsequent edits must keep the renamed title.
      expect(maybeAutoNameDocument("doc-1", { prompt: "add fillets to all edges", partNames: ["Part 1"] })).toBeNull();
      expect(rename).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });
});
