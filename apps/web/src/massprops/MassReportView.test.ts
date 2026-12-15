import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatInertia, MassReportView } from "./MassReportView";
import { massReport } from "./report";
import { boxInertia } from "./rigid";

const unitBox = boxInertia(6000, 10, 20, 30);
const report = massReport(
  [
    { id: "a", name: "Base", material: "Aluminium 6061", density: 2.7, volume: 6000, area: 2200, com: [5, 10, 15], unitInertia: unitBox, source: "brep" },
    { id: "b", name: "Lid", density: 2.7, volume: 6000, area: 2200, com: [105, 10, 15], unitInertia: unitBox, source: "brep" },
    { id: "c", name: "Cable", volume: 100, com: [0, 0, 0] },
  ],
  { support: { support: [[0, 0, 0], [110, 0, 0], [110, 20, 0], [0, 20, 0]] } },
);

const html = (extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(MassReportView, {
    report, units: "mm", scope: "All parts (3).", itemLabel: "Part", showMarker: true, onShowMarker: () => undefined,
    materialHint: "Set a material.", ...extra,
  }));

describe("MassReportView", () => {
  it("renders every section of the expanded panel", () => {
    const out = html();
    // Totals: 2 × 16.2 g, flagged partial; the centre between the two weighed parts.
    expect(out).toMatch(/data-mass-g="32\.4(0000\d*)?"/);
    expect(out).toMatch(/32\.4 g<span class="mp-partial"> partial<\/span>/);
    expect(out).toContain('data-com-mm="55,10,15"');
    expect(out).toContain("1 of 3 parts have no material: the mass, centre of mass and inertia leave them out (partial totals). Set a material.");
    for (const label of ["Inertia tensor", "Principal moments and axes", "Stability", "Mass properties by part", "Where the centre of mass is"]) expect(out).toContain(`aria-label="${label}"`);
    expect(out).toMatch(/I1<\/th>/);
    // The stance is 20 mm deep around a centre 10 mm in: 10 mm margin, 15 mm up.
    expect(out).toContain(`data-margin-mm="10"`);
    expect(out).toContain("Tips over at <strong class=\"num\">33.7°</strong>");
    // Shares of the mass, and the unweighed part named.
    expect(out).toMatch(/<tr data-part="a">.*50\.0<\/td><\/tr>/);
    expect(out).toMatch(/<tr data-part="c">.*no material/);
  });

  it("shows editable densities when they can be changed", () => {
    expect(html()).not.toContain('aria-label="Density of Base"');
    expect(html({ onDensity: () => undefined })).toContain('aria-label="Density of Base"');
  });

  it("formats inertia in kg·mm²", () => {
    expect(formatInertia(1755)).toBe("1.755 kg·mm²");
    expect(formatInertia(0)).toBe("0 kg·mm²");
    expect(formatInertia(2.5e12)).toBe("2.500e+9 kg·mm²");
  });
});
