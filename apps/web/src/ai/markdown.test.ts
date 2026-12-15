import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";
import { looksFormatted, parseMarkdown } from "./markdownParse";
import { parseTex } from "./latex";

const html = (text: string) => renderToStaticMarkup(h(Markdown, { text }));

describe("parseMarkdown", () => {
  it("turns a lead-in sentence plus dashes into a paragraph and a bullet list", () => {
    const blocks = parseMarkdown("What it is:\n- Hollow tray: 88 × 60 mm\n- Four Ø6 standoffs");
    expect(blocks[0]).toMatchObject({ t: "p" });
    expect(blocks[1]).toMatchObject({
      t: "ul",
      items: [
        { c: [{ t: "text", v: "Hollow tray: 88 × 60 mm" }] },
        { c: [{ t: "text", v: "Four Ø6 standoffs" }] },
      ],
    });
  });

  it("keeps **bold**, `refs` and $TeX$ in one paragraph", () => {
    const blocks = parseMarkdown("Added **Hole 1** on `face:ex.end`: $M3 \\times 0.5$.");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      t: "p",
      c: [
        { t: "text", v: "Added " },
        { t: "strong", c: [{ t: "text", v: "Hole 1" }] },
        { t: "text", v: " on " },
        { t: "code", v: "face:ex.end" },
        { t: "text", v: ": " },
        { t: "math", v: "M3 \\times 0.5" },
        { t: "text", v: "." },
      ],
    });
  });

  it("does not treat a `$` in an unclosed amount as math", () => {
    const blocks = parseMarkdown("About $20 without a close");
    expect(blocks[0]).toEqual({ t: "p", c: [{ t: "text", v: "About $20 without a close" }] });
  });
});

describe("Markdown", () => {
  it("renders the Raspberry Pi case reply with bullets and bold names", () => {
    const markup = html(`Added **Raspberry Pi Case** as a new body.

What it is:
- Hollow tray: 88 × 60 × 30 mm inner cavity, 2.5 mm walls and floor
- Four Ø6 × 5 mm PCB standoffs

Next steps I can do: add a lid.`);
    expect(markup).toContain("<strong>Raspberry Pi Case</strong>");
    expect(markup).toMatch(/<ul><li>Hollow tray/);
    expect(markup).toContain("<li>Four Ø6 × 5 mm PCB standoffs</li>");
    expect(markup).not.toContain("<p>What it is:\n- Hollow");
  });

  it("renders inline and display TeX", () => {
    const inline = html("Hole: $M3 \\times 0.5$ at $\\varnothing 3.4~\\mathrm{mm}$.");
    expect(inline).toContain("×");
    expect(inline).toContain("Ø");
    expect(inline).toContain("mm");
    expect(inline).toContain('class="ai-tex"');
    const display = html("$$\n\\frac{d}{2}\n$$");
    expect(display).toContain("ai-tex--display");
    expect(display).toContain("ai-tex-frac");
  });
});

describe("parseTex", () => {
  it("turns \\times, \\mathrm and a fraction into nodes", () => {
    expect(parseTex("M3 \\times 0.5")).toEqual([
      { t: "it", v: "M" },
      { t: "t", v: "3 " },
      { t: "t", v: "×" },
      { t: "t", v: " 0.5" },
    ]);
    expect(parseTex("\\mathrm{mm}")).toEqual([{ t: "rm", c: [{ t: "it", v: "mm" }] }]);
    expect(parseTex("\\frac{d}{2}")).toEqual([
      { t: "frac", n: [{ t: "it", v: "d" }], d: [{ t: "t", v: "2" }] },
    ]);
  });

  it("preserves visible \\left / \\right delimiters while dropping invisible dots", () => {
    const flat = (tex: string) => parseTex(tex).map((n) => ("v" in n ? n.v : "")).join("");
    expect(flat("\\left( a + b \\right)")).toBe("( a + b )");
    expect(flat("\\left[ x \\right]")).toBe("[ x ]");
    expect(flat("\\left| y \\right|")).toBe("| y |");
    expect(flat("\\left. z \\right.")).toBe(" z ");
    expect(html("$\\left( d + 2 \\right)$")).toContain("(");
    expect(html("$\\left( d + 2 \\right)$")).toContain(")");
  });
});

describe("looksFormatted", () => {
  it("previews lists, bold and math, but not an Ask-assistant face seed", () => {
    expect(looksFormatted("add a hole")).toBe(false);
    expect(looksFormatted("On Face of Raspberry Pi Case (`face:ex.script.19`): ")).toBe(false);
    expect(looksFormatted("- a\n- b")).toBe(true);
    expect(looksFormatted("Added **Hole 1**")).toBe(true);
    expect(looksFormatted("size $M3$")).toBe(true);
  });
});
