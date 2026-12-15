import { LucideProvider, Trash2 } from "lucide-react";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { accent, added, base, createCadIcon, glyphProblems, hidden, removed, tint } from "./createCadIcon";
import { ICON_DEFAULTS, Icon } from "./Icon";

const Sample = createCadIcon("sample-glyph", [
  base("M3 21h18"),
  added("M6 21V11h12v10"),
  accent("M12 9V3"),
  tint("M8 13h8v6H8z"),
  removed("M4 4h16"),
  hidden("M4 7h16"),
]);

// Rendered on the server: the markup shows exactly which attributes each part gets.
const html = (el: ReactElement) => renderToStaticMarkup(el);
const attr = (markup: string, name: string) => markup.match(new RegExp(`<svg[^>]* ${name}="([^"]*)"`))?.[1];
const paths = (markup: string) => [...markup.matchAll(/<path ([^>]*)>/g)].map((m) => m[1]);
const dashOf = (p: string) => p.match(/stroke-dasharray="([^"]*)"/)?.[1].split(" ").map(Number);

describe("createCadIcon", () => {
  it("renders like a Lucide icon: 24 grid, currentColor, round caps and joins, aria-hidden", () => {
    const m = html(h(Sample));
    expect(attr(m, "viewBox")).toBe("0 0 24 24");
    expect(attr(m, "stroke")).toBe("currentColor");
    expect(attr(m, "fill")).toBe("none");
    expect(attr(m, "stroke-linecap")).toBe("round");
    expect(attr(m, "stroke-linejoin")).toBe("round");
    expect(attr(m, "aria-hidden")).toBe("true");
    expect(attr(m, "class")).toBe("lucide ui-cad ui-cad--sample-glyph");
    expect(Sample.displayName).toBe("SampleGlyph");
    // Same attributes as a Lucide icon rendered the same way, apart from class and children.
    const lucide = html(h(Trash2));
    for (const a of ["width", "height", "viewBox", "stroke-width", "stroke", "fill"]) expect(attr(m, a)).toBe(attr(lucide, a));
  });

  it("maps each tone onto classes and one-colour fallback attributes", () => {
    const [b, a, ac, t, r, hid] = paths(html(h(Sample)));
    expect(b).not.toContain("class");
    expect(a).toContain('class="ui-cad-added"');
    expect(a).toContain('fill="currentColor"');
    expect(a).toContain('fill-opacity="0.2"');
    expect(ac).toContain('class="ui-cad-accent"');
    expect(ac).not.toContain("fill");
    expect(t).toContain('class="ui-cad-tint"');
    expect(t).toContain('stroke="none"');
    expect(r).toContain('class="ui-cad-removed"');
    expect(hid).toContain('class="ui-cad-hidden"');
    expect(dashOf(r)).toEqual(dashOf(hid));
  });

  it("keeps a 1.75 px stroke at every size with absoluteStrokeWidth, and fits dashes to it", () => {
    for (const size of [16, 20, 24]) {
      const m = html(h(Sample, { size, strokeWidth: 1.75, absoluteStrokeWidth: true }));
      expect(attr(m, "width")).toBe(String(size));
      const sw = Number(attr(m, "stroke-width"));
      expect(sw * (size / 24)).toBeCloseTo(1.75, 6);
      const [dash, gap] = dashOf(paths(m)[4])!;
      // The 16-unit line starts and ends on a dash, and the pattern scales with the stroke.
      const n = (16 - dash) / (dash + gap);
      expect(n).toBeCloseTo(Math.round(n), 2);
      expect(dash / sw).toBeCloseTo(0.4, 2);
    }
  });

  it("follows LucideProvider defaults, like Lucide icons", () => {
    const m = html(h(LucideProvider, { ...ICON_DEFAULTS, children: h(Sample) }));
    expect(attr(m, "width")).toBe("16");
    expect(Number(attr(m, "stroke-width"))).toBeCloseTo(2.625, 6);
  });

  it("measures dashes in screen pixels under nonScalingStroke", () => {
    const m = html(h(Sample, { size: 48, strokeWidth: 2, nonScalingStroke: true }));
    const [dash] = dashOf(paths(m)[4])!;
    expect(dash).toBeCloseTo(0.8, 6);
    expect(paths(m)[0]).toContain('vector-effect="non-scaling-stroke"');
  });

  it("is named, not hidden, when given an accessible name", () => {
    const m = html(h(Sample, { "aria-label": "Extrude", role: "img" }));
    expect(attr(m, "aria-label")).toBe("Extrude");
    expect(attr(m, "aria-hidden")).toBeUndefined();
  });

  it("reports authoring mistakes", () => {
    expect(glyphProblems([...base("M0 12h24")])[0]).toMatch(/outside the 24 px grid/);
    expect(glyphProblems([...removed("M4 4h4M4 8h4")])[0]).toMatch(/2 subpaths/);
    expect(glyphProblems([...accent("M4 4 L")])[0]).toMatch(/Bad path data/);
    expect(glyphProblems([...base("M2 2h20v20H2z"), ...hidden("M4 4h4")])).toEqual([]);
  });
});

describe("Icon", () => {
  it("applies the size and stroke convention and hides decorative icons", () => {
    const m = html(h(Icon, { icon: Sample, size: 20 }));
    expect(attr(m, "width")).toBe("20");
    expect(Number(attr(m, "stroke-width")) * (20 / 24)).toBeCloseTo(1.75, 6);
    expect(attr(m, "aria-hidden")).toBe("true");
    expect(attr(m, "class")).toBe("lucide ui-cad ui-cad--sample-glyph ui-icon");
  });

  it("names the icon when given a label and passes the mono tone as a class", () => {
    const m = html(h(Icon, { icon: Trash2, label: "Delete", tone: "mono", className: "x" }));
    expect(attr(m, "role")).toBe("img");
    expect(attr(m, "aria-label")).toBe("Delete");
    expect(attr(m, "aria-hidden")).toBeUndefined();
    expect(attr(m, "class")).toContain("ui-icon ui-icon-mono x");
  });
});
