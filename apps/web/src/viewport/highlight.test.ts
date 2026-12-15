import { describe, expect, it } from "vitest";
import { bodyStyle, hasBodyRef, resolveHighlights } from "./highlight";

describe("resolveHighlights", () => {
  it("ranks selection over hover over highlights", () => {
    const s = resolveHighlights(new Set(["face:a"]), "face:a", [{ refs: ["face:a", "face:b"], style: "reference" }]);
    expect(s.get("face:a")).toBe("select");
    expect(s.get("face:b")).toBe("reference");
  });
  it("shows hover over a highlight", () => {
    expect(resolveHighlights(new Set(), "edge:1", [{ refs: ["edge:1"], style: "preview-add" }]).get("edge:1")).toBe("preselect");
  });
  it("lets a later highlight entry win", () => {
    const s = resolveHighlights(new Set(), null, [
      { refs: ["face:a"], style: "reference" },
      { refs: ["face:a"], style: "error" },
    ]);
    expect(s.get("face:a")).toBe("error");
  });
  it("is empty without selection, hover or highlights", () => {
    expect(resolveHighlights(new Set(), undefined, undefined).size).toBe(0);
  });
});

describe("body refs (PS-19)", () => {
  it("finds a body by its C1 ref and by its bare id", () => {
    expect(bodyStyle(resolveHighlights(new Set(["body:b1"]), null, []), "b1")).toBe("select");
    expect(bodyStyle(resolveHighlights(new Set(["b2"]), null, []), "b2")).toBe("select");
    expect(bodyStyle(resolveHighlights(new Set(["face:b1"]), null, []), "b1")).toBeUndefined();
  });
  it("matches hidden sets in either form", () => {
    expect(hasBodyRef(new Set(["body:b1"]), "b1")).toBe(true);
    expect(hasBodyRef(new Set(["b1"]), "b1")).toBe(true);
    expect(hasBodyRef(new Set(["body:b10"]), "b1")).toBe(false);
  });
});
