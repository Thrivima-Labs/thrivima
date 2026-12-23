import { describe, expect, it } from "vitest";
import { copyName, docIdOf, MAKE_EXAMPLES, nameFromPrompt } from "./make";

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

describe("nameFromPrompt, short (the simple view)", () => {
  const short = (p: string) => nameFromPrompt(p, { short: true });
  it("names the thing, not its sizes", () => {
    const cases: Record<string, string> = {
      "A box for my earphones, 8 cm wide": "Box for my earphones",
      "A box 8 cm wide for my earphones": "Box",
      "A shelf that is 20 cm long": "Shelf",
      "a pencil case with a lid": "Pencil case",
      "Tray with dividers for screws, nuts, washers and bolts": "Tray",
      "A bracket (e.g. for a shelf)": "Bracket",
      "Make me a bracket. It should hold a 20 mm pipe": "Bracket",
      "A shelf bracket for a 20 mm pipe": "Shelf bracket",
      "A plate 60 × 40 × 10": "Plate",
      "A tray 7.5cm deep": "Tray",
      "A washer dia. twelve": "Washer dia. twelve",
    };
    for (const [p, name] of Object.entries(cases)) expect(short(p), p).toBe(name);
  });

  it("knows how people ask", () => {
    expect(short("I want a phone stand")).toBe("Phone stand");
    expect(short("Hi! I need a hook for my bag")).toBe("Hook for my bag");
    expect(short("can I have a small robot please")).toBe("Small robot please");
    expect(short("lets make a castle")).toBe("Castle");
    expect(short("I want to make a car for my brother")).toBe("Car for my brother");
    expect(short("I would like you to make me a vase, 20 cm tall")).toBe("Vase");
  });

  it("names the thing where the request only says 'something'", () => {
    const cases: Record<string, string> = {
      "I want to make something that holds my phone while I am cooking in the kitchen so I can read recipes": "Phone holder",
      "I want to make something to hold my phone": "Phone holder",
      "Hi can you make me something that can hold 5 pens, blue": "5 pen holder",
      "i'm looking for something small that holds my grandmother's glasses": "Grandmother's glasses holder",
      "something to hang my keys on by the door": "Key hanger",
      "a thing I can put my brushes in": "Brush holder",
      "a thing that I can put my brushes in": "Brush holder",
      "something to keep my batteries together": "Battery holder",
      "something that keeps my door open": "Keeps my door open",
      "something that holds my door open": "Door holder",
      "something that holds it": "Holds it",
      "a part that stops the drawer from closing": "Stops the drawer from closing",
      "something that looks like a cat": "Cat",
      "something that is round": "Something round",
      "something for my desk": "Something for my desk",
      "something cool": "Something cool",
      "a tool to open jars": "Tool to open jars",
      "A box to hold my pens": "Box to hold my pens",
    };
    for (const [p, name] of Object.entries(cases)) expect(short(p), p).toBe(name);
    expect(short("I want to make something")).toBe("My design");
  });

  it("keeps what is not a size", () => {
    expect(short("A 60 × 40 × 10 mm plate")).toBe("60 × 40 × 10 mm plate");
    expect(short("10 cm box")).toBe("10 cm box");
    expect(short("A No. 6 screw boss")).toBe("No. 6 screw boss");
    expect(short("A stand for 3 pens")).toBe("Stand for 3 pens");
  });

  it("drops a part it has no room for whole, never half a word", () => {
    expect(short("A castle for my little brother and his toys")).toBe("Castle for my little brother");
    expect(short("a box for my grandmother's glasses")).toBe("Box for grandmother's glasses");
    expect(short("A stand for my grandmother's reading glasses")).toBe("Stand");
    expect(short("A round cable holder for the desk")).toBe("Round cable holder");
    expect(short("Beautiful wonderful colourful flower vase")).toBe("Beautiful wonderful colourful");
    expect(short("z".repeat(60))).toBe(`Z${"z".repeat(29)}`);
  });

  it("is 30 characters or fewer, and never empty", () => {
    for (const p of MAKE_EXAMPLES.map((x) => x.prompt).concat("y".repeat(23) + "😀😀", "एक बड़ा सुंदर फूलदान मेरी माँ के लिए बनाओ")) {
      expect(short(p).length, p).toBeLessThanOrEqual(30);
      expect(short(p).length, p).toBeGreaterThan(1);
    }
    for (const p of ["  ", "...", "make me a", "with"]) expect(short(p).trim(), p).not.toBe("");
    expect(short("   ")).toBe("My design");
  });
});

describe("copyName", () => {
  it("counts copies instead of piling up the word", () => {
    expect(copyName("Flat plate", ["Flat plate"])).toBe("Flat plate 2");
    expect(copyName("Flat plate 2", ["Flat plate", "Flat plate 2"])).toBe("Flat plate 3");
    expect(copyName("Flat plate", ["Flat plate", "flat plate 2"])).toBe("Flat plate 3");
    expect(copyName("Flat plate copy copy", ["Flat plate", "Flat plate copy copy"])).toBe("Flat plate 2");
  });
  it("leaves a number that is part of the name", () => {
    expect(copyName("Size 8", ["Size 8"])).toBe("Size 8 2");
    expect(copyName("M10", ["M10"])).toBe("M10 2");
  });
});
