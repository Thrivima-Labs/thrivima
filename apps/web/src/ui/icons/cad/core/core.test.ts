import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TabKind } from "../../../../doc/types";
import type { CadIcon } from "../../createCadIcon";
import * as Core from "./index";
import { ELEMENT_KIND_ICONS, FEATURE_KIND_ICONS, elementKindIcon, featureKindIcon, type ElementKind } from "./catalog";

// The feature catalogue is defined in Rust; the web app only sees it through wasm at runtime.
import featuresRs from "../../../../../../../crates/gc-core/src/features.rs?raw";

const sources = import.meta.glob<string>(["./*.ts", "!./*.test.ts"], { query: "?raw", import: "default", eager: true });
const isGlyph = (v: unknown) => typeof v === "object" && v !== null && (v as { $$typeof?: symbol }).$$typeof === Symbol.for("react.forward_ref");
const glyphs = Object.entries(Core).filter(([, v]) => isGlyph(v)) as [string, CadIcon][];

// Compile-time: every TabKind has an element glyph and there are no extra keys.
const kinds: Record<TabKind["type"], CadIcon> = ELEMENT_KIND_ICONS;
const backwards: Record<ElementKind, unknown> = {} as Record<TabKind["type"], unknown>;
void kinds;
void backwards;

describe("core glyph set", () => {
  it("has the plan's 40 glyphs plus New body, Import, R6's six curve, frame and derive glyphs and R7-B's six sheet-metal glyphs and R7-E's four form glyphs and the curve pattern, each with a unique class", () => {
    expect(glyphs.length).toBe(54 + 4 + 1 + 1);
    const classes = glyphs.map(([, G]) => renderToStaticMarkup(createElement(G)).match(/ui-cad--([a-z0-9-]+)/)?.[1]);
    expect(new Set(classes).size).toBe(glyphs.length);
  });

  it("documents every glyph with a one-line 'Label: what it shows.' JSDoc", () => {
    const docs = new Map<string, string>();
    for (const src of Object.values(sources)) {
      for (const m of src.matchAll(/\/\*\* ([^:\n]+): ([^\n]+?)\s*\*\/\s*export const (\w+)/g)) docs.set(m[3], m[2]);
    }
    expect(glyphs.map(([n]) => n).filter((n) => !docs.has(n))).toEqual([]);
  });

  it("keeps every glyph on the grid, parseable, with one subpath per dashed part", async () => {
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await import("./index");
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([]);
    warn.mockRestore();
  });
});

describe("catalogue maps", () => {
  it("covers every feature kind in gc-core's catalogue, and nothing else", () => {
    // R7-C's catalogue rows are `def("kind", …)` calls (gc_wasm size budget).
    const rustKinds = [...featuresRs.matchAll(/kind: "([a-z0-9_]+)"|\bdef\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1] ?? m[2]).sort();
    expect(rustKinds.length).toBeGreaterThan(20);
    expect(Object.keys(FEATURE_KIND_ICONS).sort()).toEqual(rustKinds);
  });

  it("refines a feature's glyph by its operation", () => {
    expect(featureKindIcon("extrude")).toBe(Core.Extrude);
    expect(featureKindIcon("extrude", "remove")).toBe(Core.ExtrudeCut);
    expect(featureKindIcon("extrude", "add")).toBe(Core.Extrude);
    expect(featureKindIcon("boolean")).toBe(Core.BooleanUnion);
    expect(featureKindIcon("boolean", "subtract")).toBe(Core.BooleanSubtract);
    expect(featureKindIcon("boolean", "intersect")).toBe(Core.BooleanIntersect);
    expect(featureKindIcon("shell")).toBe(Core.ShellBody);
    expect(featureKindIcon("no_such_kind")).toBe(Core.CustomFeature);
    expect(featureKindIcon("toString")).toBe(Core.CustomFeature);
  });

  it("maps element tab kinds", () => {
    expect(elementKindIcon("part_studio")).toBe(Core.PartStudioTab);
    expect(elementKindIcon("scad")).toBe(Core.OpenScadTab);
    expect(elementKindIcon("unknown")).toBe(Core.PartStudioTab);
  });
});
