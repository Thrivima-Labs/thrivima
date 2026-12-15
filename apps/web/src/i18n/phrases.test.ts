import { beforeAll, describe, expect, it } from "vitest";
import { catalog } from "../partstudio/catalog";
import { catalogStrings } from "../partstudio/featureText";
import { loadSolver } from "../partstudio/sketch/tools/testSolver";
import es from "./phrases/es";
import hi from "./phrases/hi";
import ja from "./phrases/ja";
import ml from "./phrases/ml";
import ru from "./phrases/ru";
import zhCN from "./phrases/zh-CN";
import learnEs from "./learn/es";
import learnHi from "./learn/hi";
import learnJa from "./learn/ja";
import learnMl from "./learn/ml";
import learnRu from "./learn/ru";
import learnZhCN from "./learn/zh-CN";

const PHRASEBOOKS: Record<string, Readonly<Record<string, string>>> = Object.fromEntries(Object.entries({ hi, ml, "zh-CN": zhCN, ru, ja, es }).map(([k, b]) => [k, { ...b.ui, ...b.catalog }]));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

beforeAll(loadSolver);

describe("phrasebooks", () => {
  for (const [code, book] of Object.entries(PHRASEBOOKS)) {
    describe(code, () => {
      it("translate every phrase of the feature catalogue", () => {
        // gc-core's catalogue is in English: a new feature or field needs its words here (GLOSSARY.md).
        const missing = catalogStrings(catalog()).filter((s) => !(s in book));
        expect(missing).toEqual([]);
      });

      it("keep names, placeholders and units", () => {
        for (const [en, tr] of Object.entries(book)) {
          expect(tr.trim(), en).not.toBe("");
          expect(placeholders(tr), en).toEqual(placeholders(en));
          if (en.includes("Thrivima")) expect(tr, en).toContain("Thrivima");
          if (en.includes("OpenSCAD")) expect(tr, en).toContain("OpenSCAD");
        }
      });
    });
  }
});

const LEARN: Record<string, Readonly<Record<string, string>>> = { hi: learnHi, ml: learnMl, "zh-CN": learnZhCN, ru: learnRu, ja: learnJa, es: learnEs };

describe("Learn text", () => {
  for (const [code, book] of Object.entries(LEARN)) {
    it(`${code} keeps placeholders, product names and link targets`, () => {
      expect(Object.keys(book).length).toBeGreaterThan(3000);
      const targets = (s: string) => [...s.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]).sort();
      for (const [en, tr] of Object.entries(book)) {
        expect(tr.trim(), en).not.toBe("");
        expect(placeholders(tr), en).toEqual(placeholders(en));
        expect(targets(tr), en).toEqual(targets(en));
        if (en.includes("Thrivima")) expect(tr, en).toContain("Thrivima");
      }
    });
  }
});
