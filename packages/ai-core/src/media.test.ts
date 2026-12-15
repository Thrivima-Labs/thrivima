/**
 * R7-G: reference images headless. Placement math, the calibration builder
 * and edge tracing on a synthetic photo, then the tools end to end through
 * the engine: add_canvas reads the image size, calibrate_canvas sets the
 * width, view_canvas returns the crop and its mapping, trace_canvas's
 * suggestion goes straight into create_sketch.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { calibrate, imageToPlane, placementOf, planeToImage, traceGray, type GrayImage, type ImagePlacement } from "./media";
import { emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, Feature, PartStudio } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};

/** A 400×200 photo: a dark 300×120 plate with a Ø60 hole at (110, 100), on white. */
function bracketPhoto(): GrayImage {
  const w = 400;
  const h = 200;
  const data = new Uint8Array(w * h).fill(235);
  for (let y = 40; y < 160; y++) {
    for (let x = 50; x < 350; x++) {
      const inHole = (x + 0.5 - 110) ** 2 + (y + 0.5 - 100) ** 2 < 30 ** 2;
      data[y * w + x] = inHole ? 235 : 30;
    }
  }
  return { width: w, height: h, data };
}

const base: ImagePlacement = { width: 200, height: 100, x: 10, y: 5, rotation: 0, flipH: false, flipV: false, opacity: 0.5, px: { width: 400, height: 200 } };

describe("placement", () => {
  it("maps pixels to the plane and back, rotated and flipped", () => {
    expect(imageToPlane(base, 200, 100)).toEqual([10, 5]);
    expect(imageToPlane(base, 0, 0)).toEqual([-90, 55]);
    for (const p of [{ ...base, rotation: 30 }, { ...base, flipH: true, rotation: -75 }, { ...base, flipV: true }]) {
      const [x, y] = imageToPlane(p, 37, 151);
      const [u, v] = planeToImage(p, x, y);
      expect(u).toBeCloseTo(37, 9);
      expect(v).toBeCloseTo(151, 9);
    }
    // Turned 90°: the image's right edge points up the plane's Y.
    const [x, y] = imageToPlane({ ...base, rotation: 90 }, 400, 100);
    expect(x).toBeCloseTo(10, 9);
    expect(y).toBeCloseTo(105, 9);
  });

  it("reads a feature's params, and calibrates from two points", () => {
    const params: Feature["params"] = { pixels: { t: "json", v: { width: 1000, height: 500 } }, width: { t: "expr", v: "80 mm" }, rotation: { t: "expr", v: "15 deg" }, flip_h: { t: "bool", v: true } };
    const p = placementOf(params)!;
    expect(p).toMatchObject({ width: 80, height: 40, rotation: 15, flipH: true, flipV: false, opacity: 0.5 });
    expect(placementOf({})).toBeNull();
    // 250 px between the points should be 50 mm: 1000 px are 200 mm.
    expect(calibrate(p, [100, 100], [350, 100], 50)).toEqual({ width: 200 });
    expect(calibrate(p, [100, 100], [101, 100], 50)).toHaveProperty("error");
    expect(calibrate(p, [100, 100], [300, 100], 0)).toHaveProperty("error");
  });
});

describe("tracing", () => {
  it("finds the plate's outline and its hole as a circle", () => {
    const { loops, threshold } = traceGray(bracketPhoto());
    expect(threshold).toBeGreaterThan(30);
    expect(threshold).toBeLessThan(235);
    expect(loops).toHaveLength(2);
    const [outer, hole] = loops;
    expect(outer.hole).toBe(false);
    // The outline encloses the whole plate; the hole is its own loop.
    expect(Math.abs(outer.area - 300 * 120)).toBeLessThan(40);
    expect(outer.points.length).toBeLessThanOrEqual(8);
    expect(hole.hole).toBe(true);
    expect(hole.circle!.radius).toBeGreaterThan(28.5);
    expect(hole.circle!.radius).toBeLessThan(31.5);
    expect(hole.circle!.center[0]).toBeCloseTo(110, 0);
    expect(hole.circle!.center[1]).toBeCloseTo(100, 0);
    // Inverted, the white background's frame and the hole's disc are the shapes.
    expect(traceGray(bracketPhoto(), { invert: true }).loops.some((l) => l.circle)).toBe(true);
  });
});

describe("tools through the engine", () => {
  function host() {
    const h = wasmHost(emptyDoc());
    const photo = bracketPhoto();
    return Object.assign(h, {
      imageInfo: async (hash: string) => (hash === "photo" ? { width: 400, height: 200, name: "bracket.jpg" } : null),
      renderImage: async (_hash: string, req: { rect?: [number, number, number, number]; edge?: number; format: "png" | "gray" }) => {
        const [x, y, w, hh] = req.rect ?? [0, 0, 400, 200];
        if (req.format === "png") return { media_type: "image/png", data: "iVBORw0KGgo=", width: w, height: hh };
        const data = new Uint8Array(w * hh);
        for (let j = 0; j < hh; j++) for (let i = 0; i < w; i++) data[j * w + i] = photo.data[(y + j) * 400 + x + i];
        return { media_type: "application/x-gray8", data, width: w, height: hh };
      },
    });
  }

  it("adds a canvas, calibrates it to 50 mm, views and traces it into a sketch", async () => {
    const h = host();
    const e = createEngine(h);
    const missing = await e.run("add_canvas", { plane: ["plane:top"], image: "nope" });
    expect(missing.error).toMatch(/No image with hash nope/);
    const add = await e.run("add_canvas", { plane: ["plane:top"], image: "photo", width: 100, name: "Bracket photo" });
    expect(add.error).toBeUndefined();
    const id = (add.feature as { id: string }).id;
    const f = psOf(h.working).features[id];
    expect(f.params.pixels).toEqual({ t: "json", v: { width: 400, height: 200 } });
    expect(f.params.file_name).toEqual({ t: "text", v: "bracket.jpg" });

    // The plate is 300 px long: make it 50 mm.
    const cal = await e.run("calibrate_canvas", { feature: "Bracket photo", a_px: [50, 100], b_px: [350, 100], distance: 50 });
    expect(cal).toMatchObject({ ok: true, width_mm: 66.666667 });
    const after = psOf(h.working).features[id];
    expect(after.params.width).toEqual({ t: "expr", v: "66.666667 mm" });
    expect(after.params.calibration).toEqual({ t: "json", v: { a: [50, 100], b: [350, 100], distance: 50 } });
    expect(h.changes.at(-1)!.label).toBe("Calibrated Bracket photo");

    const view = await e.run("view_canvas", { feature: id, rect: [-10, -10, 10, 10] });
    expect(view.ok).toBe(true);
    expect(view.image).toMatchObject({ media_type: "image/png" });
    const m = view.mapping as { origin: [number, number]; u_axis: [number, number] };
    expect(m.u_axis[0]).toBeCloseTo(66.666667 / 400, 6);

    const tr = await e.run("trace_canvas", { feature: id });
    expect(tr.ok).toBe(true);
    const shapes = (tr.create_sketch as { entities: { type: string; diameter?: number }[] }).entities;
    const circle = shapes.find((s) => s.type === "circle")!;
    // Ø60 px at 1/6 mm per px: Ø10 mm.
    expect(circle.diameter).toBeGreaterThan(9.5);
    expect(circle.diameter).toBeLessThan(10.5);
    const sk = await e.run("create_sketch", { ...(tr.create_sketch as object), name: "Traced" });
    expect(sk.error).toBeUndefined();
    expect((sk.regions as unknown[]).length).toBeGreaterThan(0);
  });

  it("a decal needs faces and an image", async () => {
    const e = createEngine(host());
    const r = await e.run("add_decal", { image: "photo" });
    expect(r.ok).toBe(false);
    expect(await e.run("calibrate_canvas", { feature: "none", a: [0, 0], b: [1, 0], distance: 1 })).toMatchObject({ ok: false });
  });
});
