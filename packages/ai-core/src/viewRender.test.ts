import { describe, expect, it } from "vitest";
import { MATERIALS } from "./materials";
import { BOM_MATERIAL_PRESETS, MATERIAL_PRESETS, PRESETS, presetFor } from "./materialPresets";
import { partLook, QUALITIES, renderView, type RenderMesh } from "./viewRender";

/** An axis-aligned box with its own vertices and normals per face, as kernel meshes come. */
function box(lo: number[], hi: number[], extra: Partial<RenderMesh> = {}): RenderMesh {
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi;
  const P: number[] = [], N: number[] = [], I: number[] = [];
  const quad = (q: number[][], n: number[]) => {
    const k = P.length / 3;
    for (const v of q) P.push(...v), N.push(...n);
    I.push(k, k + 1, k + 2, k, k + 2, k + 3);
  };
  quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
  quad([[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]], [0, 0, -1]);
  quad([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
  quad([[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], [0, 1, 0]);
  quad([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
  quad([[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], [-1, 0, 0]);
  return { positions: P, indices: I, normals: N, ...extra };
}

/** A cylinder along Z with smooth sides. */
function cylinder(cx: number, cy: number, z0: number, z1: number, r: number, seg: number, extra: Partial<RenderMesh> = {}): RenderMesh {
  const P: number[] = [], N: number[] = [], I: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
    P.push(cx + r * c, cy + r * s, z0, cx + r * c, cy + r * s, z1);
    N.push(c, s, 0, c, s, 0);
  }
  for (let i = 0; i < seg; i++) I.push(i * 2, i * 2 + 2, i * 2 + 3, i * 2, i * 2 + 3, i * 2 + 1);
  const top = P.length / 3;
  P.push(cx, cy, z1);
  N.push(0, 0, 1);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * 2 * Math.PI;
    P.push(cx + r * Math.cos(a), cy + r * Math.sin(a), z1);
    N.push(0, 0, 1);
  }
  for (let i = 0; i < seg; i++) I.push(top, top + 1 + i, top + 2 + i);
  return { positions: P, indices: I, normals: N, ...extra };
}

const px = (r: { rgba: Uint8Array; width: number }, x: number, y: number) => [...r.rgba.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 3)];
const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const BG = [246, 247, 249];

describe("renderView materials", () => {
  it("colours a face by its part's material, and grey only without one", () => {
    const at = (appearance: RenderMesh["appearance"]) => px(renderView([box([0, 0, 0], [20, 20, 5], { appearance })], { width: 96, height: 96, view: "top", quality: "draft" }), 48, 48);
    const pla = at({ preset: "pla" }), brass = at({ preset: "Brass" }), pcb = at({ preset: "FR-4 (PCB)" }), none = at(null), tinted = at({ preset: "abs", tint: [0.9, 0.1, 0.1] });
    expect(pla[2]).toBeGreaterThan(pla[0] + 60); // blue
    expect(brass[0]).toBeGreaterThan(brass[2] + 40); // warm
    expect(pcb[1]).toBeGreaterThan(pcb[0] + 30); // green
    expect(tinted[0]).toBeGreaterThan(tinted[1] + 80); // the tint wins over the preset colour
    // No material: CAD satin, a neutral grey.
    expect(Math.max(...none) - Math.min(...none)).toBeLessThan(30);
    expect(new Set([pla, brass, pcb, none].map(String)).size).toBe(4);
  });

  it("explicit values override the preset", () => {
    const at = (appearance: RenderMesh["appearance"]) => px(renderView([box([0, 0, 0], [20, 20, 5], { appearance })], { width: 64, height: 64, view: "top", quality: "draft" }), 32, 32);
    const red = at({ rgb: [0.8, 0.05, 0.05], metalness: 0, roughness: 0.6 });
    expect(red[0]).toBeGreaterThan(red[1] + 80);
    expect(at({ preset: "steel", metalness: 0, roughness: 0.9 })).not.toEqual(at({ preset: "steel" }));
  });

  it("a metal face is darker where it reflects the dark horizon than where it reflects the bright ceiling", () => {
    // Seen from the top: a flat face reflects straight up; a face tilted 50° toward the bottom of the picture
    // reflects just below the horizon (away from the softboxes and the key light's highlight).
    const s = Math.sin((50 * Math.PI) / 180), c = Math.cos((50 * Math.PI) / 180);
    const flat: RenderMesh = { positions: [0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0], indices: [0, 1, 2, 0, 2, 3], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1] };
    const tz = 20 * Math.tan((50 * Math.PI) / 180);
    const tilted: RenderMesh = { positions: [30, 0, 0, 50, 0, 0, 50, 20, tz, 30, 20, tz], indices: [0, 1, 2, 0, 2, 3], normals: Array(4).fill([0, -s, c]).flat() };
    const scene = (preset: string) => [flat, tilted].map((m) => ({ ...m, appearance: { preset } }));
    const r = renderView(scene("stainless-steel-304"), { width: 200, height: 100, view: "top", quality: "draft", shadow: false, outlines: false });
    // Picture scale 0.85 × 100 / (bounding diameter 58.4) ≈ 1.46 px/mm around x = 25: the flat face's middle is at x ≈ 78, the tilted one's at x ≈ 122.
    const [bright, dark] = [lum(px(r, 78, 50)), lum(px(r, 122, 50))];
    expect(bright).toBeGreaterThan(dark * 1.5);
    // A white plastic under the same lights: the difference is the lighting, not the environment, and far smaller.
    const p = renderView(scene("acetal-pom"), { width: 200, height: 100, view: "top", quality: "draft", shadow: false, outlines: false });
    expect(lum(px(p, 78, 50)) / lum(px(p, 122, 50))).toBeLessThan(bright / dark);
  });

  it("keeps the selection colour and outline for a highlighted part", () => {
    const r = renderView([box([0, 0, 0], [10, 10, 10], { appearance: { preset: "pla" } }), box([20, 0, 0], [30, 10, 10], { highlight: true, appearance: { preset: "pla" } })], { width: 160, height: 80, view: "front", quality: "draft", shadow: false });
    // About 2 px/mm around x = 15: the parts' middles are at x ≈ 60 and x ≈ 100.
    const hl = px(r, 100, 40), other = px(r, 60, 40);
    expect(hl[0]).toBeGreaterThan(hl[2] + 60); // orange, whatever its material
    expect(other[2]).toBeGreaterThan(other[0]); // blue PLA
    // The highlighted part's silhouette is drawn in the outline colour.
    const row = Array.from({ length: 160 }, (_, x) => px(r, x, 40));
    expect(row.some((c) => lum(c) < 70)).toBe(true);
  });
});

describe("renderView light, shadow and anti-aliasing", () => {
  it("puts a soft shadow under a floating part, and none with shadow: false", () => {
    const part = [box([0, 0, 6], [10, 10, 16], { appearance: { preset: "abs" } })];
    const on = renderView(part, { width: 200, height: 160, view: "iso", quality: "draft", ground: 0, outlines: false });
    const off = renderView(part, { width: 200, height: 160, view: "iso", quality: "draft", ground: 0, outlines: false, shadow: false });
    let bg = 0, shaded = 0;
    for (let y = 0; y < 160; y++) {
      for (let x = 0; x < 200; x++) {
        const a = px(off, x, y);
        if (String(a) !== String(BG)) continue;
        bg++;
        if (lum(px(on, x, y)) < lum(BG) - 10) shaded++;
      }
    }
    expect(bg).toBeGreaterThan(10_000); // without the shadow, everything off the part is the plain background
    expect(shaded).toBeGreaterThan(150);
    // And the shadow is below the part in the picture.
    let lowest = 0;
    for (let y = 0; y < 160; y++) for (let x = 0; x < 200; x++) if (String(px(off, x, y)) !== String(BG)) lowest = y;
    let below = 0;
    for (let y = lowest; y < 160; y++) for (let x = 0; x < 200; x++) if (lum(px(on, x, y)) < lum(BG) - 6) below++;
    expect(below).toBeGreaterThan(20);
  });

  it("lights downward faces from the hemisphere instead of leaving them black", () => {
    const r = renderView([box([0, 0, 0], [20, 20, 20], { appearance: { preset: "abs" } })], { width: 96, height: 96, view: "bottom", quality: "draft", shadow: false });
    expect(lum(px(r, 48, 48))).toBeGreaterThan(60);
  });

  it("supersampling softens the stair steps on a slanted edge", () => {
    // A plate turned 17° about Z, from the top: its long edges cross pixel rows at a shallow slope.
    const t = (17 * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    const corners = [[-40, -10], [40, -10], [40, 10], [-40, 10]].map(([x, y]) => [x * c - y * s, x * s + y * c]);
    const plate: RenderMesh = { positions: corners.flatMap(([x, y]) => [x, y, 0]), indices: [0, 1, 2, 0, 2, 3], normals: Array(4).fill([0, 0, 1]).flat(), appearance: { preset: "petg" } };
    const step = (quality: "draft" | "standard" | "hero") => {
      const r = renderView([plate], { width: 200, height: 120, view: "top", quality, shadow: false, outlines: false });
      // Along each column, the largest jump between vertical neighbours: the full contrast where an edge is a hard step.
      let sum = 0, n = 0;
      for (let x = 40; x < 160; x++) {
        let mx = 0;
        for (let y = 1; y < 120; y++) mx = Math.max(mx, Math.abs(lum(px(r, x, y)) - lum(px(r, x, y - 1))));
        sum += mx;
        n++;
      }
      return sum / n;
    };
    const [draft, standard, hero] = [step("draft"), step("standard"), step("hero")];
    expect(standard).toBeLessThan(draft * 0.8);
    expect(hero).toBeLessThan(standard);
  });

  it("perspective: a photographic camera that still frames the model", () => {
    const r = renderView([box([0, 0, 0], [10, 10, 10])], { width: 120, height: 90, perspective: true, fov: 35, quality: "draft" });
    expect(r.camera.projection).toBe("perspective");
    expect(r.camera.fov).toBe(35);
    expect(r.covered).toBeGreaterThan(120 * 90 * 0.1);
    expect(px(r, 0, 0)).toEqual(BG);
    // Nearer is bigger: the cube's near vertical edge is longer on screen than in the orthographic view's proportions.
    const o = renderView([box([0, 0, 0], [10, 10, 10])], { width: 120, height: 90, quality: "draft" });
    expect(o.camera.projection).toBe("orthographic");
    expect(r.rgba).not.toEqual(o.rgba);
  });
});

describe("renderView budgets", () => {
  it("draft stays under 1.5 s for a 300-part assembly at 1600×1200", () => {
    const presets = ["aluminium-6061", "pla", "tpu-95a", "anodised-aluminium", "pcb-fr4", "carbon-fibre", "brass", null];
    const meshes: RenderMesh[] = [];
    for (let i = 0; i < 300; i++) {
      const x = (i % 20) * 30, y = Math.floor(i / 20) * 30;
      const p = presets[i % presets.length];
      meshes.push(i % 3 ? cylinder(x + 11, y + 11, 0, 10 + (i % 5) * 8, 9, 192, { appearance: p ? { preset: p } : null }) : box([x, y, 0], [x + 22, y + 22, 6 + (i % 7) * 3], { appearance: p ? { preset: p } : null }));
    }
    const triangles = meshes.reduce((n, m) => n + m.indices.length / 3, 0);
    expect(triangles).toBeGreaterThan(100_000);
    renderView(meshes.slice(0, 5), { width: 320, height: 240, quality: "draft" }); // warm the JIT, as a running server is
    const t0 = performance.now();
    const r = renderView(meshes, { width: 1600, height: 1200, quality: "draft" });
    const ms = performance.now() - t0;
    expect(r.stats).toMatchObject({ quality: "draft", samples: 1, triangles });
    expect(ms).toBeLessThan(1500);
  });

  it("maps qualities to supersampling: 1, 2×2, 4×4", () => {
    expect([QUALITIES.draft.ss, QUALITIES.standard.ss, QUALITIES.hero.ss]).toEqual([1, 2, 4]);
    const r = renderView([box([0, 0, 0], [5, 5, 5])], { width: 32, height: 32 });
    expect(r.stats).toMatchObject({ quality: "standard", samples: 4 });
  });
});

describe("presets and part looks", () => {
  it("every BOM material has a preset, and the new ones are physically what they say", () => {
    expect(Object.keys(MATERIALS).filter((m) => !presetFor(m))).toEqual([]);
    expect(Object.keys(BOM_MATERIAL_PRESETS).sort()).toEqual(Object.keys(MATERIALS).sort());
    expect(PRESETS["tpu-95a"]).toMatchObject({ metalness: 0, roughness: 0.7 });
    expect(PRESETS["anodised-aluminium"]).toMatchObject({ metalness: 1, roughness: 0.45 });
    expect(PRESETS["pcb-fr4"]).toMatchObject({ metalness: 0, roughness: 0.4 });
    expect(PRESETS["carbon-fibre"].clearcoat).toBeGreaterThan(0.5);
    for (const id of MATERIAL_PRESETS) expect(PRESETS[id].hex).toMatch(/^#[0-9a-f]{6}$/);
    expect(["anodized aluminum", "carbon fiber", "PCB", "tpu"].map(presetFor)).toEqual(["anodised-aluminium", "carbon-fibre", "pcb-fr4", "tpu-95a"]);
  });

  it("partLook follows the app's order: BOM material, then the Component's material and colour", () => {
    expect(partLook({})).toBeNull();
    expect(partLook({ part: { material: "nonsense" } })).toBeNull();
    expect(partLook({ part: { material: "PLA" } })).toEqual({ preset: "PLA" });
    expect(partLook({ part: { material: "PLA", color: [1, 0, 0] } })).toEqual({ preset: "PLA", tint: [1, 0, 0] });
    expect(partLook({ part: { color: [0, 2, 0.5] } })).toEqual({ tint: [0, 1, 0.5] });
    expect(partLook({ bomMaterial: "Brass", part: { material: "PLA", color: [1, 0, 0] } })).toEqual({ preset: "Brass" });
  });
});

describe("renderView framing", () => {
  // A small part and a tall mast far from it: fitting everything shrinks the part to a few pixels.
  const part = box([0, 0, 0], [20, 20, 20]);
  const mast = box([300, 0, 0], [310, 10, 1200]);
  const coverage = (r: ReturnType<typeof renderView>) => r.covered;

  it("fits everything by default, and says so", () => {
    const r = renderView([part, mast], { width: 160, height: 120, quality: "draft" });
    expect(r.framed).toMatchObject({ by: "all", meshes: 2 });
    expect(r.camera.target).toEqual([155, 10, 600]);
  });

  it("frame.meshes fits only those: the rest is still drawn, the part fills the picture", () => {
    const all = renderView([part, mast], { width: 160, height: 120, quality: "draft", shadow: false });
    const r = renderView([part, mast], { width: 160, height: 120, quality: "draft", shadow: false, frame: { meshes: [0] } });
    expect(r.framed).toEqual({ by: "meshes", target: [10, 10, 10], radius: Math.hypot(20, 20, 20) / 2, meshes: 1 });
    expect(r.camera.target).toEqual([10, 10, 10]);
    expect(coverage(r)).toBeGreaterThan(coverage(all) * 5);
    // A subset that names nothing drawable fits everything, as without one.
    expect(renderView([part, mast], { width: 64, height: 48, quality: "draft", frame: { meshes: [7] } }).framed).toMatchObject({ by: "all" });
  });

  it("frame.target and frame.radius fit a sphere given outright, in perspective too, without smearing what is behind the camera", () => {
    const r = renderView([part, mast], { width: 160, height: 120, quality: "draft", frame: { target: [10, 10, 10], radius: 40 } });
    expect(r.framed).toEqual({ by: "target", target: [10, 10, 10], radius: 40, meshes: 2 });
    const p = renderView([part, mast, box([-5000, -5000, -10], [5000, 5000, -5])], { width: 160, height: 120, quality: "draft", perspective: true, frame: { meshes: [0] } });
    expect(p.framed.by).toBe("meshes");
    expect(p.covered).toBeGreaterThan(0);
    expect(p.covered).toBeLessThanOrEqual(160 * 120);
  });
});

/** A UV sphere with exact normals. */
function sphere(r: number, seg = 48): RenderMesh {
  const P: number[] = [], N: number[] = [], I: number[] = [];
  for (let j = 0; j <= seg; j++) {
    const v = (j / seg) * Math.PI;
    for (let i = 0; i <= seg; i++) {
      const u = (i / seg) * 2 * Math.PI;
      const n = [Math.sin(v) * Math.cos(u), Math.sin(v) * Math.sin(u), Math.cos(v)];
      N.push(...n);
      P.push(r * n[0], r * n[1], r * n[2]);
    }
  }
  for (let j = 0; j < seg; j++)
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i, b = a + seg + 1;
      I.push(a, b, a + 1, a + 1, b, b + 1);
    }
  return { positions: P, indices: I, normals: N };
}

/** A concave trough along X (inside of a half cylinder of radius r), faceted into `seg` strips, exact normals. */
function trough(r: number, len: number, seg: number): RenderMesh {
  const P: number[] = [], N: number[] = [], I: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = Math.PI + (i / seg) * Math.PI; // the lower half, seen from above
    const y = r * Math.cos(a), z = r * Math.sin(a);
    const n = [0, -Math.cos(a), -Math.sin(a)]; // toward the axis: up and in
    P.push(-len / 2, y, z, len / 2, y, z);
    N.push(...n, ...n);
  }
  for (let i = 0; i < seg; i++) I.push(i * 2, i * 2 + 1, i * 2 + 3, i * 2, i * 2 + 3, i * 2 + 2);
  return { positions: P, indices: I, normals: N };
}

describe("renderView occlusion and zebra", () => {
  const mean = (r: { rgba: Uint8Array; width: number }, x0: number, y0: number, x1: number, y1: number) => {
    let s = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) (s += lum(px(r, x, y))), n++;
    return s / n;
  };

  it("does not darken a gently concave, tessellated face as if it were occluded (horizon bias)", () => {
    // Radius 8, 10 facets: the facets depart from their interpolated normals by ~9°, the curve by more across the AO radius.
    const m = trough(8, 30, 10);
    const o = { width: 160, height: 160, view: "top" as const, shadow: false, outlines: false, frame: { target: [0, 0, -6] as [number, number, number], radius: 9 } };
    const withAo = renderView([m], { ...o, quality: "standard" });
    const without = renderView([m], { ...o, quality: "draft" });
    // Before the bias this darkened the trough by 25 levels (of 255); with it, by none.
    expect(Math.abs(mean(withAo, 50, 40, 110, 120) - mean(without, 50, 40, 110, 120))).toBeLessThan(1.5);
  });

  it("still darkens a real crease", () => {
    const floor = box([-20, -20, -1], [20, 20, 0]);
    const wall = box([-20, 0, 0], [20, 2, 20]);
    const o = { width: 200, height: 200, view: "iso" as const, shadow: false, outlines: false };
    const withAo = renderView([floor, wall], { ...o, quality: "standard" });
    const without = renderView([floor, wall], { ...o, quality: "draft" });
    // Find the floor pixels next to the wall's foot: the biggest drop anywhere between the two pictures is the crease.
    let drop = 0;
    for (let y = 0; y < 200; y += 2) for (let x = 0; x < 200; x += 2) drop = Math.max(drop, lum(px(without, x, y)) - lum(px(withAo, x, y)));
    expect(drop).toBeGreaterThan(20);
  });

  it("zebra draws black and white bands on a sphere, none on a flat face seen square on, and skips materials", () => {
    const s = renderView([sphere(10)], { width: 160, height: 160, view: "front", quality: "draft", shadow: false, outlines: false, zebra: true });
    const lums: number[] = [];
    for (let y = 40; y < 120; y += 2) for (let x = 40; x < 120; x += 2) lums.push(lum(px(s, x, y)));
    expect(Math.min(...lums)).toBeLessThan(40);
    expect(Math.max(...lums)).toBeGreaterThan(200);
    // Many band changes across the middle row: stripes, not two halves.
    let changes = 0;
    for (let x = 30; x < 130; x++) if ((lum(px(s, x, 80)) > 128) !== (lum(px(s, x + 1, 80)) > 128)) changes++;
    expect(changes).toBeGreaterThan(6);
    // A plane seen square on in the orthographic camera reflects one direction: one band.
    const flat = renderView([box([0, 0, 0], [20, 20, 2], { appearance: { preset: "pla" } })], { width: 96, height: 96, view: "top", quality: "draft", shadow: false, outlines: false, zebra: true });
    const c = px(flat, 48, 48);
    expect(Math.max(...c) - Math.min(...c)).toBeLessThan(4); // grey, not the PLA blue
    expect(px(flat, 30, 30)).toEqual(c);
  });
});

describe("renderView opacity and translucency (G10)", () => {
  it("renders a translucent outer box (opacity 0.25) so a bright inner cube shows clearly through", () => {
    const inner = box([-5, -5, -5], [5, 5, 5], { appearance: { rgb: [0.95, 0.05, 0.05], metalness: 0, roughness: 0.6 } });
    const outerOpaque = box([-12, -12, -12], [12, 12, 12], { appearance: { rgb: [0.05, 0.85, 0.05], metalness: 0, roughness: 0.5 } });
    const outerGhost = { ...outerOpaque, opacity: 0.25 };
    const opts = { width: 120, height: 120, view: "front" as const, quality: "draft" as const, shadow: false, outlines: false };

    const onlyInner = renderView([inner], opts);
    const solid = renderView([outerOpaque, inner], opts);
    const ghost = renderView([outerGhost, inner], opts);
    const ghostSS = renderView([outerGhost, inner], { ...opts, quality: "standard" });

    const cInner = px(onlyInner, 60, 60);
    const cSolid = px(solid, 60, 60);
    const cGhost = px(ghost, 60, 60);
    const cGhostSS = px(ghostSS, 60, 60);

    // Solid outer green box completely hides the red inner cube.
    expect(cSolid[1]).toBeGreaterThan(cSolid[0] + 60);
    // Translucent 0.25 outer green box lets the bright red inner cube show strongly through,
    // while still blending a green tint over it!
    expect(cGhost[0]).toBeGreaterThan(cSolid[0] + 80);
    expect(cGhost[0]).toBeGreaterThan(cGhost[1] + 40);
    expect(cGhost[1]).toBeGreaterThan(cInner[1] + 20);
    // Works identically with 2x2 supersampling too.
    expect(cGhostSS[0]).toBeGreaterThan(cGhostSS[1] + 40);
    expect(cGhostSS[1]).toBeGreaterThan(cInner[1] + 20);
    // Where only the translucent outer box sits (outside inner cube ±12 px, inside outer box ±29 px from center 60),
    // it tints the light background green.
    const rim = px(ghost, 38, 60);
    expect(rim[1]).toBeGreaterThan(rim[0] + 10);
    expect(rim[1]).toBeGreaterThan(rim[2] + 10);
  });

  it("skips meshes with opacity <= 0.001 completely, reads part appearance opacity in partLook, and carries instance opacity in drawList", async () => {
    const { drawList } = await import("./drawList");
    const inner = box([-5, -5, -5], [5, 5, 5], { appearance: { rgb: [0.95, 0.05, 0.05], metalness: 0, roughness: 0.6 } });
    const hiddenOuter = box([-12, -12, -12], [12, 12, 12], { appearance: { rgb: [0.05, 0.85, 0.05], opacity: 0 } });
    const opts = { width: 96, height: 96, view: "front" as const, quality: "draft" as const, shadow: false, outlines: false };
    const a = renderView([inner], opts);
    const b = renderView([hiddenOuter, inner], opts);
    expect(b.framed.meshes).toBe(1);
    expect(px(b, 48, 48)).toEqual(px(a, 48, 48));
    expect(partLook({ part: { material: "PLA", appearance: { opacity: 0.25 } } })).toEqual({ preset: "PLA", opacity: 0.25 });
    expect(partLook({ part: { appearance: { opacity: 0.3 } } })).toEqual({ opacity: 0.3 });
    expect(partLook({ bomMaterial: "Brass", part: { appearance: { opacity: 0.4 } } })).toEqual({ preset: "Brass", opacity: 0.4 });
    const list = drawList([
      { id: "i1", name: "Pump Body 1", kind: "part", source: { document: "d", tab: "ps", part: "p1" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], appearance: { opacity: 0.25 } } as never,
      { id: "i2", name: "Gear 1", kind: "part", source: { document: "d", tab: "ps", part: "p2" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    ], () => null);
    expect(list.leaves[0].opacity).toBe(0.25);
    expect(list.leaves[1].opacity).toBeUndefined();
  });
});
