import { describe, expect, it } from "vitest";
import {
  annotatedFileName,
  annotationBounds,
  describeGrounding,
  formatAnnotationsContext,
  isClosedFreehand,
  mergeAnnotationsIntoContext,
  sampleViewportStroke,
  simplifyPoints,
  summarizeMarkPick,
  type AnnotationItem,
} from "./annotations";
import type { MarkPick } from "../../viewport/strokeSelect";

describe("image region annotations", () => {
  it("computes normalized bounds and detects closed freehand loops", () => {
    expect(annotationBounds({ points: [[0.8, 0.2], [0.2, 0.6]] })).toEqual({ x0: 0.2, y0: 0.2, x1: 0.8, y1: 0.6 });
    const loop = [[0.3, 0.3], [0.5, 0.3], [0.5, 0.5], [0.3, 0.5], [0.31, 0.31]] as const;
    const line = [[0.1, 0.1], [0.3, 0.1], [0.5, 0.1], [0.7, 0.1], [0.9, 0.1]] as const;
    expect(isClosedFreehand(loop)).toBe(true);
    expect(isClosedFreehand(line)).toBe(false);
  });

  it("downsamples freehand polylines while preserving endpoints", () => {
    const pts = simplifyPoints([[0.1, 0.1], [0.1005, 0.1005], [0.101, 0.101], [0.2, 0.2], [0.2002, 0.2002]]);
    expect(pts[0]).toEqual([0.1, 0.1]);
    expect(pts[pts.length - 1]).toEqual([0.2002, 0.2002]);
    expect(pts.length).toBe(3);
  });

  it("samples viewport strokes for rect, ellipse, arrow tip, pin and freehand", () => {
    const rectStroke = sampleViewportStroke({ tool: "rect", points: [[0.2, 0.2], [0.6, 0.6]] }, 1000, 500);
    expect(rectStroke.length).toBe(17);
    expect(rectStroke[0]).toEqual([200, 100]);
    expect(rectStroke[rectStroke.length - 1]).toEqual([200, 100]);

    const arrowStroke = sampleViewportStroke({ tool: "arrow", points: [[0.1, 0.1], [0.75, 0.5]] }, 800, 400);
    expect(arrowStroke).toEqual([[600, 200]]);

    const ellipseStroke = sampleViewportStroke({ tool: "ellipse", points: [[0.25, 0.25], [0.75, 0.75]] }, 400, 400);
    expect(ellipseStroke.length).toBe(21);
    expect(ellipseStroke[0][0]).toBeCloseTo(300, 3);
    expect(ellipseStroke[0][1]).toBeCloseTo(200, 3);
  });

  it("summarizes MarkPick 3D CAD grounding compactly", () => {
    const pick: MarkPick = {
      shape: "loop",
      selected: ["face:ex1.end"],
      edges: [{ ref: "edge:ex1.e1", inside: 0.9, along: 0, gap: 4, length: 40, dir: [1, 0, 0] }],
      corners: [{ ref: "vertex:ex1.v1", enclosed: true, gap: 5, edges: ["edge:ex1.e1"] }],
      faces: [{ ref: "face:ex1.end", share: 0.95 }],
      spot: { face: "face:ex1.end", point: [42.46, 18.02, 10.0], size: 26.38 },
    };
    const cad = summarizeMarkPick(pick);
    expect(cad).toEqual({
      face: "face:ex1.end",
      edges: ["edge:ex1.e1"],
      corners: ["vertex:ex1.v1"],
      selected: ["face:ex1.end"],
      spotMm: [42.5, 18, 10],
      sizeMm: 26.4,
    });
    expect(describeGrounding(cad)).toContain("face:ex1.end");
    expect(describeGrounding(cad)).toContain("[42.5, 18, 10] mm");
  });

  it("formats <annotated_regions> context and merges/replaces cleanly inside model context", () => {
    const items: AnnotationItem[] = [
      {
        id: "a1",
        tool: "rect",
        color: "red",
        weight: "medium",
        points: [[0.25, 0.2], [0.6, 0.5]],
        note: "add cooling vents",
        cad: { face: "face:f1.end", spotMm: [40, 25, 10], sizeMm: 30 },
      },
      {
        id: "a2",
        tool: "arrow",
        color: "cyan",
        weight: "medium",
        points: [[0.1, 0.8], [0.4, 0.7]],
        note: "increase fillet",
      },
    ];
    const fmt = formatAnnotationsContext(items, "View · Bracket · 12:00.png", { width: 1200, height: 800 });
    expect(fmt).not.toBeNull();
    expect(fmt!.count).toBe(2);
    expect(fmt!.text.startsWith("<annotated_regions>\n")).toBe(true);
    expect(fmt!.text.endsWith("\n</annotated_regions>")).toBe(true);
    const parsed = JSON.parse(fmt!.text.slice("<annotated_regions>\n".length, -"\n</annotated_regions>".length));
    expect(parsed.regions[0]).toMatchObject({
      id: 1,
      tool: "rect",
      box_pct: [25, 20, 60, 50],
      note: "add cooling vents",
      cad: { face: "face:f1.end", spot_mm: [40, 25, 10], size_mm: 30 },
    });
    expect(parsed.regions[1]).toMatchObject({
      id: 2,
      tool: "arrow",
      from_pct: [10, 80],
      points_to_pct: [40, 70],
      note: "increase fillet",
    });

    const baseCtx = { label: "Model context", text: "<model_context>\n{\"tab\":{\"name\":\"Bracket\"}}\n</model_context>", tokens: 12 };
    const merged = mergeAnnotationsIntoContext(baseCtx, fmt);
    expect(merged!.label).toBe("Model context + 2 annotated regions");
    expect(merged!.text).toContain("<model_context>");
    expect(merged!.text).toContain("<annotated_regions>");

    // Re-annotating replaces the previous block cleanly rather than duplicating it.
    const single = formatAnnotationsContext([items[0]], "View · Bracket · 12:00.png");
    const replaced = mergeAnnotationsIntoContext(merged, single);
    expect(replaced!.label).toBe("Model context + 1 annotated region");
    expect(replaced!.text.match(/<annotated_regions>/g)?.length).toBe(1);

    // Clearing annotations preserves the original model context.
    const cleared = mergeAnnotationsIntoContext(replaced, null);
    expect(cleared!.label).toBe("Model context");
    expect(cleared!.text).not.toContain("<annotated_regions>");
  });

  it("names annotated PNG files without duplicating suffix", () => {
    expect(annotatedFileName("View · Component 1 · 14:05.png")).toBe("View · Component 1 · 14:05 (annotated).png");
    expect(annotatedFileName("photo.jpg")).toBe("photo (annotated).png");
    expect(annotatedFileName("View · Component 1 · 14:05 (annotated).png")).toBe("View · Component 1 · 14:05 (annotated).png");
  });
});
