import { describe, expect, it } from "vitest";
import { docIdOf, MAKE_EXAMPLES, nameFromPrompt } from "./make";

describe("nameFromPrompt", () => {
  it("keeps a short request, without its article or full stop", () => {
    expect(nameFromPrompt("A phone stand tilted 15°")).toBe("Phone stand tilted 15°");
    expect(nameFromPrompt("  round   cable clip.  ")).toBe("Round cable clip");
  });

  it("drops the request's verb", () => {
    expect(nameFromPrompt("Make me a bracket for a shelf")).toBe("Bracket for a shelf");
    expect(nameFromPrompt("please design an enclosure!")).toBe("Enclosure");
    expect(nameFromPrompt("Could you create the gear")).toBe("Gear");
  });

  it("keeps the whole request: abbreviations, greetings and line breaks do not end the name", () => {
    expect(nameFromPrompt("A 20 mm dia. shaft, 100 mm long")).toBe("20 mm dia. shaft, 100 mm long");
    expect(nameFromPrompt("A spacer approx. 20 mm thick")).toBe("Spacer approx. 20 mm thick");
    expect(nameFromPrompt("A bracket (e.g. for a shelf)")).toBe("Bracket (e.g. for a shelf)");
    expect(nameFromPrompt("A No. 6 screw boss")).toBe("No. 6 screw boss");
    expect(nameFromPrompt("Hi! Make me a bracket")).toBe("Hi! Make me a bracket");
    expect(nameFromPrompt("Make me a\nbracket")).toBe("Bracket");
    expect(nameFromPrompt("Make me a bracket. It should hold a 20 mm pipe")).toBe("Bracket. It should hold a 20 mm pipe");
  });

  it("drops leading dots and list bullets, not a leading point or sign", () => {
    expect(nameFromPrompt("\n\n... a spacer, 3 mm thick")).toBe("Spacer, 3 mm thick");
    expect(nameFromPrompt("- a cable clip")).toBe("Cable clip");
    expect(nameFromPrompt("• Make me a hook")).toBe("Hook");
    expect(nameFromPrompt(".5 mm shim")).toBe(".5 mm shim");
    expect(nameFromPrompt("-5 mm offset plate")).toBe("-5 mm offset plate");
  });

  it("keeps decimals", () => {
    expect(nameFromPrompt("A 2.5 mm shim for an M2.5 screw")).toBe("2.5 mm shim for an M2.5 screw");
    expect(nameFromPrompt("A spacer, approx.20 mm")).toBe("Spacer, approx.20 mm");
  });

  it("cuts a long request at a word, within 40 characters", () => {
    const name = nameFromPrompt("A 60 × 40 × 10 mm plate with four 5 mm corner holes");
    expect(name).toBe("60 × 40 × 10 mm plate with four 5 mm…");
    expect(name.length).toBeLessThanOrEqual(40);
  });

  it("does not end on a dangling small word or comma", () => {
    expect(nameFromPrompt("A shelf bracket for a 20 mm pipe with a long arm")).toBe("Shelf bracket for a 20 mm pipe…");
    expect(nameFromPrompt("Tray with dividers for screws, nuts, washers and bolts")).toBe("Tray with dividers for screws, nuts…");
  });

  it("cuts one very long word mid-word", () => {
    const name = nameFromPrompt("x".repeat(80));
    expect(name).toBe(`X${"x".repeat(38)}…`);
    expect(name.length).toBe(40);
  });

  it("never splits a surrogate pair", () => {
    expect(nameFromPrompt(`${"y".repeat(38)}😀😀😀`)).toBe(`Y${"y".repeat(37)}…`);
  });

  it("falls back to the usual name when nothing is left", () => {
    expect(nameFromPrompt("   ")).toBe("Untitled document");
    expect(nameFromPrompt("Make me a")).toBe("Untitled document");
    expect(nameFromPrompt("...")).toBe("Untitled document");
  });

  it("names every example within the limit", () => {
    for (const x of MAKE_EXAMPLES) expect(nameFromPrompt(x.prompt).length).toBeLessThanOrEqual(40);
  });
});

describe("docIdOf", () => {
  it("reads the id from server and local routes", () => {
    expect(docIdOf("d/01a2-x/main")).toBe("01a2-x");
    expect(docIdOf("d/01a2-x/main/ps_1")).toBe("01a2-x");
    expect(docIdOf("d/local-7")).toBe("local-7");
  });

  it("is null for other routes", () => {
    expect(docIdOf("learn/x")).toBeNull();
    expect(docIdOf("")).toBeNull();
  });
});

it("nameFromPrompt drops bullets and stray dots but keeps a sign, a point or a dotted word", () => {
  const cases: Record<string, string> = {
    "–5 mm offset plate": "–5 mm offset plate",
    "-5 mm offset plate": "-5 mm offset plate",
    ".5 mm shim": ".5 mm shim",
    ".NET adapter plate": ".NET adapter plate",
    "*Bracket*": "*Bracket*",
    "* make a bracket": "Bracket",
    "- make a plate": "Plate",
    "— a plate": "Plate",
    "...plate with holes": "Plate with holes",
    "… a cube": "Cube",
    "• Make me a phone stand": "Phone stand",
  };
  for (const [prompt, name] of Object.entries(cases)) expect(nameFromPrompt(prompt), prompt).toBe(name);
});
