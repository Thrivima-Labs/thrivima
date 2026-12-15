import * as THREE from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MATERIALS } from "../tabs/bomData";
import {
  appearanceFor, BOM_MATERIAL_PRESETS, bodyAppearance, bodyLook, MATERIAL_PRESETS, MaterialCache, PRESETS, presetFor,
  TRANSMISSION_FALLBACK_OPACITY, wantsTransmission,
} from "./materials";
import { fileTokenBlocks, useFileTokens } from "./testing";
import { PRESET_EXTRA_HEX } from "@graphicad/ai-core/src/materialPresets";
import { BODY_EMISSIVE, BODY_TINT } from "./highlight";
import { mixSrgb, parseColor, resolveToken, setTokenBlocks, srgb, viewportPalette } from "./theme";
import type { MaterialPreset, ViewBody } from "./types";

const body = (extra: Partial<ViewBody> = {}): ViewBody => ({
  id: "b1",
  positions: new Float32Array(9),
  indices: new Uint32Array([0, 1, 2]),
  ...extra,
});

describe("presets", () => {
  it("covers every MaterialPreset id: the 18 swatches plus OpenSCAD colours", () => {
    const ids: MaterialPreset[] = [
      "cad-satin", "aluminium-6061", "steel", "stainless-steel-304", "brass", "copper", "titanium-ti6al4v",
      "abs", "pla", "petg", "nylon-pa12", "acetal-pom", "polycarbonate", "wood-oak",
      "tpu-95a", "anodised-aluminium", "pcb-fr4", "carbon-fibre", "scad-color",
    ];
    expect([...MATERIAL_PRESETS].sort()).toEqual([...ids].sort());
  });
  it("uses the physical values of plan section 3.4", () => {
    expect(PRESETS["cad-satin"]).toMatchObject({ metalness: 0, roughness: 0.4, clearcoat: 0.35, clearcoatRoughness: 0.3, specularIntensity: 0.6 });
    expect(PRESETS["aluminium-6061"]).toMatchObject({ metalness: 1, roughness: 0.32 });
    expect(PRESETS["stainless-steel-304"]).toMatchObject({ metalness: 1, roughness: 0.22 });
    expect(PRESETS.petg).toMatchObject({ roughness: 0.22, clearcoat: 0.5, clearcoatRoughness: 0.15 });
    expect(PRESETS["nylon-pa12"]).toMatchObject({ roughness: 0.85, sheen: 0.4, sheenRoughness: 0.8 });
    expect(PRESETS.polycarbonate).toMatchObject({ roughness: 0.05, transmission: 0.9, thickness: 2, ior: 1.586 });
    expect(PRESETS["scad-color"]).toMatchObject({ roughness: 0.42, clearcoat: 0.25, specularIntensity: 0.6 });
    for (const p of Object.values(PRESETS)) {
      expect(p.metalness === 0 || p.metalness === 1).toBe(true);
      expect(p.roughness).toBeGreaterThan(0);
      expect(p.roughness).toBeLessThanOrEqual(1);
    }
  });
  it("takes every colour from a token defined in both themes", () => {
    const blocks = fileTokenBlocks();
    const tokens = Object.values(PRESETS).flatMap((p) => [p.token, ...(p.sheenToken ? [p.sheenToken] : [])]);
    for (const theme of ["dark", "light"] as const) {
      expect(tokens.filter((t) => parseColor(resolveToken(blocks, theme, t) ?? "") === null), theme).toEqual([]);
    }
    expect(resolveToken(blocks, "dark", PRESETS["aluminium-6061"].token)).toBe("#d4d8dc");
    expect(resolveToken(blocks, "dark", PRESETS["wood-oak"].token)).toBe("#b08a5a");
  });
  it("matches the colours the headless renderer uses (ai-core materialPresets hex) in every theme", () => {
    // capture_view has no CSS: it reads `hex`. A token changed here without the table would split the two pictures.
    const blocks = fileTokenBlocks();
    for (const theme of ["dark", "light"] as const) {
      const off = Object.entries(PRESETS).filter(([, p]) => resolveToken(blocks, theme, p.token)?.toLowerCase() !== p.hex);
      expect(off.map(([id]) => id), theme).toEqual([]);
      const extra = Object.entries(PRESET_EXTRA_HEX).filter(([token, hex]) => resolveToken(blocks, theme, token)?.toLowerCase() !== hex);
      expect(extra, theme).toEqual([]);
    }
  });
});

describe("BOM materials", () => {
  it("maps every name the BOM offers onto a preset", () => {
    const names = Object.keys(MATERIALS);
    expect(names.filter((n) => presetFor(n) === null)).toEqual([]);
    expect(Object.keys(BOM_MATERIAL_PRESETS).sort()).toEqual([...names].sort());
    // Seventeen materials, seventeen distinct presets.
    expect(new Set(names.map(presetFor)).size).toBe(names.length);
  });
  it("matches names in any case and accepts preset ids", () => {
    expect(presetFor("aluminium 6061")).toBe("aluminium-6061");
    expect(presetFor("  Acetal (POM) ")).toBe("acetal-pom");
    expect(presetFor("brass")).toBe("brass");
    expect(presetFor("unobtainium")).toBeNull();
    expect(presetFor("")).toBeNull();
    expect(presetFor(null)).toBeNull();
  });
});

describe("appearanceFor", () => {
  it("resolves a material name, then a colour, then CAD satin (plan 3.4 order)", () => {
    expect(appearanceFor("Brass")).toEqual({ preset: "brass" });
    expect(appearanceFor(null, [0.2, 0.4, 0.6, 1])).toEqual({ preset: "scad-color", tint: [0.2, 0.4, 0.6] });
    expect(appearanceFor()).toEqual({ preset: "cad-satin" });
    expect(appearanceFor("Unknown alloy")).toEqual({ preset: "cad-satin" });
  });
  it("tints a material with an explicit colour and keeps its alpha", () => {
    expect(appearanceFor("PLA", [1, 0, 0])).toEqual({ preset: "pla", tint: [1, 0, 0] });
    expect(appearanceFor("pla", [1, 0, 0, 0.5])).toEqual({ preset: "pla", tint: [1, 0, 0], opacity: 0.5 });
  });
  it("gives bodies without an appearance their own colour, else satin", () => {
    expect(bodyAppearance(body({ color: [0.27, 0.51, 0.71, 1] }))).toEqual({ preset: "scad-color", tint: [0.27, 0.51, 0.71] });
    expect(bodyAppearance(body())).toEqual({ preset: "cad-satin" });
    expect(bodyAppearance(body({ appearance: { preset: "copper" }, color: [1, 1, 1, 1] }))).toEqual({ preset: "copper" });
  });
});

describe("bodyLook", () => {
  const tx = { transmission: true };
  it("draws solids from the front only and sheets, surfaces and ghosts from both sides", () => {
    expect(bodyLook(body(), tx).doubleSide).toBe(false);
    expect(bodyLook(body({ kind: "mesh" }), tx).doubleSide).toBe(false);
    expect(bodyLook(body({ kind: "sheet" }), tx).doubleSide).toBe(true);
    expect(bodyLook(body({ kind: "surface" }), tx).doubleSide).toBe(true);
    expect(bodyLook(body({ ghost: true }), tx)).toMatchObject({ doubleSide: true, opacity: 0.25, depthWrite: false });
  });
  it("applies the role styles", () => {
    expect(bodyLook(body({ role: "context" }), tx)).toMatchObject({ opacity: 0.35, depthWrite: false, edgeAlpha: 0.35 });
    expect(bodyLook(body({ role: "preview-add" }), tx)).toMatchObject({ preset: null, color: { token: "--preview-add" }, opacity: 0.85 });
    expect(bodyLook(body({ role: "diff-removed" }), tx)).toMatchObject({ preset: null, color: { token: "--preview-remove" }, opacity: 0.85 });
    // The unchanged model stays outlined: its edges keep their strength.
    const unchanged = bodyLook(body({ role: "diff-unchanged" }), tx);
    expect(unchanged.opacity).toBeCloseTo(0.22);
    expect(unchanged).toMatchObject({ depthWrite: false, edgeAlpha: 1 });
    expect(bodyLook(body({ role: "normal" }), tx)).toMatchObject({ opacity: 1, depthWrite: true });
  });
  it("uses transmission for one clear part on a capable GPU, else falls back to translucency", () => {
    const pc = body({ appearance: { preset: "polycarbonate" } });
    expect(bodyLook(pc, tx)).toMatchObject({ transmission: true, opacity: 1, depthWrite: true });
    expect(bodyLook(pc, { transmission: false })).toMatchObject({ transmission: false, opacity: TRANSMISSION_FALLBACK_OPACITY, depthWrite: false, edgeAlpha: 1 });
    // Context stays context: a clear part in the background fades like any other.
    expect(bodyLook({ ...pc, role: "context" }, { transmission: false }).edgeAlpha).toBeCloseTo(0.35);
    expect(wantsTransmission(pc)).toBe(true);
    expect(wantsTransmission(body())).toBe(false);
    expect(wantsTransmission(body({ appearance: { preset: "polycarbonate" }, role: "diff-unchanged" }))).toBe(false);
    // Faded context does not count: it would never use transmission itself.
    expect(wantsTransmission(body({ appearance: { preset: "polycarbonate" }, role: "context" }))).toBe(false);
  });
});

describe("MaterialCache", () => {
  beforeAll(useFileTokens);
  afterAll(() => setTokenBlocks(null));
  const cache = () => new MaterialCache(() => viewportPalette("dark"));

  it("shares one material between bodies that look the same", () => {
    const c = cache();
    const a = c.face(bodyLook(body(), { transmission: true }), "shaded", null);
    const b = c.face(bodyLook(body({ id: "b2" }), { transmission: true }), "shaded", null);
    expect(a).toBe(b);
    expect(c.face(bodyLook(body(), { transmission: true }), "shaded", "select")).not.toBe(a);
    expect(c.size).toBe(2);
  });
  it("builds physical materials in sRGB-decoded token colours, front side for solids", () => {
    const m = cache().face(bodyLook(body(), { transmission: true }), "shaded", null) as THREE.MeshPhysicalMaterial;
    expect(m).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(m.color.getHexString(THREE.SRGBColorSpace)).toBe("98a2ae");
    expect(m.side).toBe(THREE.FrontSide);
    expect([m.roughness, m.clearcoat, m.metalness]).toEqual([0.4, 0.35, 0]);
    // Faces sit behind their edges.
    expect([m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits]).toEqual([true, 1, 1]);
  });
  it("tints in sRGB", () => {
    const look = bodyLook(body({ color: [70 / 255, 130 / 255, 180 / 255, 1] }), { transmission: true });
    const m = cache().face(look, "shaded", null) as THREE.MeshPhysicalMaterial;
    expect(m.color.getHexString(THREE.SRGBColorSpace)).toBe("4682b4");
    expect(m.emissiveIntensity).toBe(1);
    expect(m.emissive.getHex()).toBe(0);
  });
  it("lights a highlighted body in the highlight's colour (D-5), not just its glow", () => {
    const steelblue = srgb(parseColor("#4682b4")!);
    const amber = srgb(parseColor("#ff9f1a")!);
    const look = bodyLook(body({ color: [70 / 255, 130 / 255, 180 / 255, 1] }), { transmission: true });
    const m = cache().face(look, "shaded", "select") as THREE.MeshPhysicalMaterial;
    expect(m.color.getHexString(THREE.SRGBColorSpace)).toBe(mixSrgb(steelblue, amber, BODY_TINT.select).getHexString(THREE.SRGBColorSpace));
    const { r, g, b } = m.color.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    expect(r > g && g > b).toBe(true);
    expect(m.emissive.getHexString(THREE.SRGBColorSpace)).toBe("ff9f1a");
    expect(m.emissiveIntensity).toBe(BODY_EMISSIVE.select);
    // Hover is a lighter touch, in --preselect.
    const h = cache().face(look, "shaded", "preselect") as THREE.MeshPhysicalMaterial;
    expect(h.emissive.getHexString(THREE.SRGBColorSpace)).toBe("ffc66d");
    expect(BODY_TINT.preselect).toBeLessThan(BODY_TINT.select);
    // A theme's satin part turns amber the same way.
    const satin = cache().face(bodyLook(body(), { transmission: true }), "shaded", "select") as THREE.MeshPhysicalMaterial;
    const s = satin.color.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    expect(s.r > s.g && s.g > s.b).toBe(true);
  });
  it("puts see-through faces further back than opaque ones, so coplanar opaque faces win", () => {
    const c = cache();
    const opaque = c.face(bodyLook(body(), { transmission: true }), "shaded", null);
    const faded = c.face(bodyLook(body({ role: "diff-unchanged" }), { transmission: true }), "shaded", null);
    const xray = c.face(bodyLook(body(), { transmission: true }), "xray", null);
    expect([opaque.polygonOffsetFactor, opaque.polygonOffsetUnits]).toEqual([1, 1]);
    for (const m of [faded, xray]) {
      expect(m.depthWrite).toBe(false);
      expect(m.polygonOffsetFactor).toBeGreaterThan(opaque.polygonOffsetFactor);
      expect(m.polygonOffsetUnits).toBeGreaterThan(opaque.polygonOffsetUnits);
    }
  });
  it("makes x-ray translucent and the line modes depth-only", () => {
    const c = cache();
    const look = bodyLook(body(), { transmission: true });
    const x = c.face(look, "xray", null) as THREE.MeshPhysicalMaterial;
    expect([x.opacity, x.transparent, x.depthWrite]).toEqual([0.25, true, false]);
    const d = c.face(look, "depth", "select");
    expect([d.colorWrite, d.depthWrite]).toEqual([false, true]);
    // Depth-only faces ignore highlights: one material for all of them.
    expect(c.face(look, "depth", null)).toBe(d);
  });
  it("disposes what no body uses on sweep, and everything on clear", () => {
    const c = cache();
    const keep = c.face(bodyLook(body(), { transmission: true }), "shaded", null);
    const drop = c.face(bodyLook(body({ appearance: { preset: "brass" } }), { transmission: true }), "shaded", null);
    let disposed = 0;
    drop.addEventListener("dispose", () => disposed++);
    c.sweep(new Set([keep]));
    expect(disposed).toBe(1);
    expect(c.size).toBe(1);
    c.clear();
    expect(c.size).toBe(0);
  });
});
