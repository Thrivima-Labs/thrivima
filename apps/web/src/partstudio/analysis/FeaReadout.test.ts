import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { feaAdvice } from "@graphicad/ai-core/src/verdict";
import { at, FeaDetail, FeaVerdict, fmt } from "./FeaReadout";
import { FEA_RUN } from "./feaRun.fixture";

type Json = Record<string, any>;
const RUN: Json = FEA_RUN;

function render(out: Json, target = 2) {
  const sf = Number(out.min_safety_factor.value);
  const advice = feaAdvice({ sf, target, governedBy: out.min_safety_factor.governed_by });
  const html = renderToStaticMarkup(createElement(Fragment, null,
    createElement(FeaVerdict, { out, target, place: "near the Upright's front face", advice }),
    createElement(FeaDetail, { out })));
  const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  return { html, text };
}

/**
 * Every value the panel showed before the plain-words pass, by the run's key, in the format it showed it.
 * Each must still be reachable (shown, or under Engineering detail).
 */
const OLD_PANEL: [string, (o: Json) => string][] = [
  ["min_safety_factor.value", (o) => fmt(o.min_safety_factor.value, 3)],
  ["min_safety_factor.governed_by", () => "layers pulled apart"],
  ["critical_layer_band.height_mm", (o) => `${fmt(o.critical_layer_band.height_mm, 3)} mm of print height`],
  ["critical_layer_band.from_mm", (o) => fmt(o.critical_layer_band.from_mm, 3)],
  ["critical_layer_band.to_mm", (o) => fmt(o.critical_layer_band.to_mm, 3)],
  ["critical_layer_band.at_mm (location)", (o) => at(o.critical_layer_band.at_mm)],
  ["max_von_mises.mpa", (o) => `${fmt(o.max_von_mises.mpa)} MPa`],
  ["max_deflection.mm", (o) => `${fmt(o.max_deflection.mm)} mm`],
  ["mesh.tets", (o) => `${String(o.mesh.tets)} tetrahedra`],
  ["element_size_mm", (o) => `${fmt(o.element_size_mm)} mm`],
  ["mesh.volume_error_pct", (o) => `${o.mesh.volume_error_pct >= 0 ? "+" : ""}${fmt(o.mesh.volume_error_pct, 2)} %`],
  ["timings_ms.total (solve time)", (o) => `${fmt(o.timings_ms.total / 1000, 3)} s`],
];

/** Every scalar in the reply, with its path (the field arrays and legends are drawn, not listed). */
function leaves(v: unknown, path = ""): [string, string][] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap((x, i) => leaves(x, `${path}[${i}]`));
  if (typeof v === "object") return Object.entries(v as Json).flatMap(([k, x]) => (k === "field" || k === "legends" ? [] : leaves(x, path ? `${path}.${k}` : k)));
  if (typeof v === "number") return [[path, String(Number.isInteger(v) ? v : Number(v.toPrecision(6)))]];
  return [[path, String(v)]];
}

describe("FEA readout: field parity", () => {
  const { text } = render(RUN);

  it.each(OLD_PANEL)("still shows %s", (_key, show) => {
    expect(text).toContain(show(RUN));
  });

  it("reaches every value of the run reply, collapsed or not", () => {
    const all = leaves(RUN).filter(([p]) => p !== "ok");
    const missing = all.filter(([, s]) => !text.includes(s));
    expect(all.length).toBeGreaterThan(100);
    expect(missing).toEqual([]);
  });

  it("puts the numbers e2e/fea.mjs reads in the visible results list", () => {
    const { html } = render(RUN);
    const dl = html.slice(html.indexOf('class="ps-analysis-stats ps-fea-numbers"'), html.indexOf("</dl>")).replace(/<[^>]+>/g, " ");
    expect(Number(/Lowest safety factor\s*([\d.]+)/.exec(dl)?.[1])).toBe(Number(fmt(RUN.min_safety_factor.value, 3)));
    expect(dl).toContain(`${fmt(RUN.critical_layer_band.height_mm, 3)} mm of print height`);
    // The engineering detail is collapsed by default.
    expect(html).toMatch(/<details class="ps-fea-notes ps-fea-detail"><summary>Engineering detail<\/summary>/);
  });
});

describe("FEA readout: the verdict", () => {
  it("reads 4.67 against a target of 2 as safe by 2.3×, with what it would carry", () => {
    const { html, text } = render(RUN, 2);
    expect(html).toContain('data-verdict="safe"');
    expect(text).toContain("Safe by 2.3× · weakest at 7.8 mm up the print · bends 0.57 mm");
    expect(text).toContain("Would carry about 234 N before the layers pull apart");
    expect(text).toContain("Near the Upright's front face, 7.8 mm up from the bed: the layer that fails first.");
    expect(text).toContain("0.05 % (under 0.5 % is fine)");
    expect(html).toMatch(/aria-label="Verdict: Safe\. Safety factor 4\.67 against a target of 2: Safe by 2\.3×, weakest at 7\.8 mm up the print, bends 0\.57 mm\. Would carry about 234 N/);
    expect(html).toMatch(/aria-label="Safe: safety factor 4\.67, target 2"/);
  });

  it("is marginal under 1.5 times the target and not safe below it, in words and glyph as well as colour", () => {
    const m = render(RUN, 4);
    expect(m.html).toContain('data-verdict="marginal"');
    expect(m.text).toContain("Marginal: only 1.2× your target of 4");
    expect(m.html).toContain("ui-badge--warning");
    const n = render(RUN, 5);
    expect(n.html).toContain('data-verdict="not_safe"');
    expect(n.text).toContain("Not safe: safety factor 4.67 is under your target of 5");
    expect(n.text).toContain("What to change:");
    for (const r of [render(RUN, 2), m, n]) expect(r.html).toMatch(/class="ui-badge[^"]*"[^>]*><svg/);
  });
});

describe("FEA readout: whether to believe it", () => {
  const trust = (level: string, more: Json = {}) => ({ level, summary: `Summary of ${level}.`, reasons: [{ code: "thin_wall", level, text: "One element across the wall.", fix: "Use 0.5 mm elements." }], cautious_safety_factor: RUN.min_safety_factor.value, refine_to_mm: 0.5, ...more });
  it("never shows a pass the mesh cannot carry", () => {
    const { html, text } = render({ ...RUN, trust: trust("poor") }, 1);
    expect(html).toContain('data-verdict="unproven"');
    expect(html).toContain('data-trust="poor"');
    expect(text).toContain("Not proven");
    expect(text).toContain("Use 0.5 mm elements.");
  });
  it("decides on the cautious number", () => {
    const { html } = render({ ...RUN, trust: trust("check", { cautious_safety_factor: 0.9 }) }, 1);
    expect(html).toContain('data-verdict="not_safe"');
  });
  it("shows a run from before there was a trust block as it always was", () => {
    expect(render(RUN).html).not.toContain("data-trust");
  });
});
