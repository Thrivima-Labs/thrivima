import { describe, expect, it } from "vitest";
import { CMF_FINISH_IDS, EDITORIAL_PALETTES, resolveCmfFinish } from "./cmfPresets";
import { parseColorText } from "./featureColors";

describe("CMF editorial finishes & colors", () => {
  it("resolves all curated CMF finishes case- and separator-insensitively", () => {
    expect(CMF_FINISH_IDS.length).toBeGreaterThanOrEqual(20);
    const teal = resolveCmfFinish("matte_teal");
    expect(teal).not.toBeNull();
    expect(teal?.material).toBe("PLA");
    expect(resolveCmfFinish("matte-teal")?.id).toBe("matte_teal");
    expect(resolveCmfFinish("Deep Satin Teal")?.id).toBe("matte_teal");

    const smoked = resolveCmfFinish("smoked_acrylic");
    expect(smoked?.material).toBe("Polycarbonate");
    expect(smoked?.opacity).toBeCloseTo(0.55, 2);
  });

  it("ensures every editorial 60-30-10 palette references valid CMF finishes", () => {
    for (const pal of Object.values(EDITORIAL_PALETTES)) {
      expect(resolveCmfFinish(pal.primary)).not.toBeNull();
      expect(resolveCmfFinish(pal.secondary)).not.toBeNull();
      expect(resolveCmfFinish(pal.neutral)).not.toBeNull();
      expect(resolveCmfFinish(pal.accent)).not.toBeNull();
    }
  });

  it("parses editorial color names in parseColorText", () => {
    for (const name of ["ivory", "sage", "charcoal", "terracotta", "ochre", "blush", "light sage", "dark teal"]) {
      const rgb = parseColorText(name);
      expect(rgb).not.toBeNull();
      expect(rgb!).toHaveLength(3);
    }
  });
});
