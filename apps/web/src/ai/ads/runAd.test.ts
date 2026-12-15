import { describe, expect, it } from "vitest";
import { AD_STYLES, adPrompt, sizeOf } from "./adStyles";
import { ImageError, type ImagePart } from "./nanoBanana";
import { failAll, makeAdImages, newAdEntry, pickPart, stylesOf, withTile, type Generate } from "./runAd";

const ref: ImagePart = { mimeType: "image/png", data: "REF" };
const product = { name: "M5 thumb screw", material: "Stainless steel", size: [10, 10, 24.25] as const };

describe("prompts", () => {
  it("keep the modelled geometry exactly, and add no text", () => {
    for (const s of AD_STYLES) {
      const p = adPrompt(s, product);
      expect(p).toMatch(/Keep its shape, proportions, holes, edges and every detail exactly/);
      expect(p).toMatch(/No text, labels, logos, watermarks or borders/);
      expect(p).toContain("“M5 thumb screw”");
      expect(p).toContain("made of Stainless steel");
      expect(p).toContain("about 10 × 10 × 24.3 mm");
      expect(p).toContain(s.brief);
    }
  });

  it("the main listing is on pure white, as marketplaces ask", () => {
    expect(adPrompt(AD_STYLES[0], product)).toMatch(/pure white background \(RGB 255, 255, 255\)/);
    expect(AD_STYLES.map((s) => s.label)).toEqual(["Main listing", "Lifestyle", "Close-up", "Size and scale"]);
  });

  it("leaves out a default part name, and keeps the render's colour when there is no material", () => {
    const p = adPrompt(AD_STYLES[1], { name: "Part 2" });
    expect(p).not.toContain("called");
    expect(p).toContain("Keep the colour and finish shown in the render.");
  });

  it("measures a part's size from its mesh", () => {
    expect(sizeOf(new Float32Array([0, 0, 0, 10, 20, 0, -5, 3, 7]))).toEqual([15, 20, 7]);
    expect(sizeOf(new Float32Array([]))).toBeUndefined();
  });
});

describe("making the pictures", () => {
  it("makes all four, two at a time, reporting each as it lands", async () => {
    let inFlight = 0, most = 0;
    const prompts: string[] = [];
    const generate: Generate = async (prompt) => {
      prompts.push(prompt);
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { mimeType: "image/png", data: String(prompts.length) };
    };
    const got: number[] = [];
    await makeAdImages({ product, reference: ref, generate, onImage: (i) => got.push(i), onError: () => undefined });
    expect(got.sort()).toEqual([0, 1, 2, 3]);
    expect(most).toBe(2);
    expect(prompts.some((p) => p.includes("Lifestyle image"))).toBe(true);
  });

  it("retries once when trying again may help, and reports what still fails", async () => {
    const calls: Record<number, number> = {};
    const generate: Generate = async (prompt) => {
      const i = AD_STYLES.findIndex((s) => prompt.includes(s.brief));
      calls[i] = (calls[i] ?? 0) + 1;
      if (i === 1 && calls[i] === 1) throw new ImageError("busy", true);
      if (i === 2) throw new ImageError("Gemini refused the API key.");
      return ref;
    };
    const ok: number[] = [], failed: [number, string][] = [];
    await makeAdImages({ product, reference: ref, generate, retryDelayMs: 1, onImage: (i) => ok.push(i), onError: (i, m) => failed.push([i, m]) });
    expect(ok.sort()).toEqual([0, 1, 3]);
    expect(calls[1]).toBe(2);
    // Not worth a second try: the key is wrong.
    expect(calls[2]).toBe(1);
    expect(failed).toEqual([[2, "Gemini refused the API key."]]);
  });

  it("makes only the tiles asked for (a retry), and stops when stopped", async () => {
    const got: number[] = [];
    await makeAdImages({ product, reference: ref, only: [3], generate: async () => ref, onImage: (i) => got.push(i), onError: () => undefined });
    expect(got).toEqual([3]);
    const ctl = new AbortController();
    ctl.abort();
    const late: number[] = [];
    await makeAdImages({ product, reference: ref, signal: ctl.signal, generate: async () => ref, onImage: (i) => late.push(i), onError: (i) => late.push(i) });
    expect(late).toEqual([]);
  });

  it("aborts remaining workers immediately on 402 limit error and surfaces LimitInfo once", async () => {
    let calls = 0;
    const limit = { kind: "monthly" as const, message: "Monthly AI limit reached." };
    const generate: Generate = async (_prompt, _ref, signal) => {
      calls++;
      if (calls === 1) throw new ImageError(limit.message, false, 402, limit);
      // Second concurrent worker stays pending until aborted by the 402 fatal error.
      return await new Promise<ImagePart>((_, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    };
    const failed: [number, string][] = [];
    const limits: unknown[] = [];
    await makeAdImages({
      product,
      reference: ref,
      generate,
      onImage: () => undefined,
      onError: (i, m) => failed.push([i, m]),
      onLimit: (l) => limits.push(l),
    });
    // Only the initial 2 concurrent workers started; tiles 2 and 3 were never sent.
    expect(calls).toBe(2);
    expect(limits).toEqual([limit]);
    // Every tile receives an error so none stay stuck spinning.
    expect(failed.map(([i]) => i).sort()).toEqual([0, 1, 2, 3]);
    expect(failed.every(([, m]) => m === limit.message)).toBe(true);
  });
});

describe("the card's state", () => {
  it("starts with four tiles at work, and follows each one", () => {
    const ad = newAdEntry("b1", { name: "Bracket" });
    expect(ad.tiles.map((t) => t.status)).toEqual(["working", "working", "working", "working"]);
    const one = withTile(ad, 2, { status: "done" });
    expect(one.tiles[2].status).toBe("done");
    expect(failAll(one, "no picture").tiles.map((t) => t.status)).toEqual(["error", "error", "done", "error"]);
  });
});

describe("a picture the user describes", () => {
  it("is one tile whose prompt carries their words and still keeps the shape", () => {
    const ad = newAdEntry("b1", { name: "Desk organizer", material: "PLA" }, "  on an oak desk at sunset ");
    expect(ad.prompt).toBe("on an oak desk at sunset");
    expect(ad.tiles).toEqual([{ style: "custom", label: "Your picture", status: "working" }]);
    const [style] = stylesOf(ad.prompt);
    const p = adPrompt(style, ad.product);
    expect(p).toContain("“on an oak desk at sunset”");
    expect(p).toMatch(/Keep its shape, proportions, holes, edges and every detail exactly/);
    expect(p).toMatch(/3D-printed plastic part/);
    expect(p).not.toMatch(/e-commerce/);
  });

  it("without words, the four standard pictures", () => {
    expect(newAdEntry("b1", { name: "x" }, "   ").tiles).toHaveLength(4);
    expect(stylesOf(undefined)).toBe(AD_STYLES);
  });
});

describe("pickPart", () => {
  const box = (id: string, s: number) => ({ id, name: id.toUpperCase(), positions: [0, 0, 0, s, 0, 0, 0, s, s] });
  const bodies = [box("a", 5), box("b", 20), { id: "empty", name: "E", positions: [] }];
  const nameOf = (b: { name: string }) => b.name;
  it("takes the part asked for by id, body ref or name", () => {
    expect(pickPart(bodies, [], "a", nameOf)?.id).toBe("a");
    expect(pickPart(bodies, [], "body:a", nameOf)?.id).toBe("a");
    expect(pickPart(bodies, [], "b", nameOf)?.id).toBe("b");
    expect(pickPart(bodies, [], "nope", nameOf)).toBeUndefined();
    expect(pickPart(bodies, [], "empty", nameOf)).toBeUndefined();
  });
  it("else the selected part, else the biggest", () => {
    expect(pickPart(bodies, ["face:x", "body:a"], undefined, nameOf)?.id).toBe("a");
    expect(pickPart(bodies, [], undefined, nameOf)?.id).toBe("b");
  });
});
