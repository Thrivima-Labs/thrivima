import { describe, expect, it, vi } from "vitest";
import { registerActiveDocTitle } from "../../shell/docTitle";
import { inferBuiltDocumentName, isGenericPartName, isUntitledDocName, maybeAutoNameDocument } from "./autoName";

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

  it("skips non-descriptive confirmation prompts", () => {
    expect(inferBuiltDocumentName({ prompt: "yes, go ahead", partNames: ["Part 1"] })).toBeNull();
    expect(inferBuiltDocumentName({ prompt: "continue", partNames: [] })).toBeNull();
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
