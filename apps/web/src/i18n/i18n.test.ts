import { afterEach, describe, expect, it } from "vitest";
import { relativeTime } from "../ui/format/time";
import { localized } from "../ui/commands/registry";
import { nameMatches } from "../learn/coach";
import { uiLocale } from "../ui/format/locale";
import { currentLanguage, phrase, setLanguage, t, tn } from "./i18n";
import { detectLanguage, LANGUAGES } from "./languages";
import { en, type Messages } from "./messages/en";
import es from "./messages/es";
import hi from "./messages/hi";
import ja from "./messages/ja";
import ml from "./messages/ml";
import ru from "./messages/ru";
import zhCN from "./messages/zh-CN";

const TRANSLATIONS: Record<string, Messages> = { hi, ml, "zh-CN": zhCN, ru, ja, es };
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
/** Languages without a "one" form (Chinese, Japanese) need only `_other`. */
const ONE_OPTIONAL = new Set(["zh-CN", "ja"]);

afterEach(() => setLanguage("en", { remember: false }));

describe("translations", () => {
  it("cover every language offered", () => {
    expect(Object.keys(TRANSLATIONS).sort()).toEqual(LANGUAGES.filter((l) => l.code !== "en").map((l) => l.code).sort());
  });

  for (const [code, messages] of Object.entries(TRANSLATIONS)) {
    describe(code, () => {
      it("translate every English phrase", () => {
        const missing = (Object.keys(en) as (keyof typeof en)[]).filter((k) => !(k in messages) && !(ONE_OPTIONAL.has(code) && k.endsWith("_one")));
        expect(missing).toEqual([]);
      });

      it("keep each phrase's {placeholders}", () => {
        const own = messages as Record<string, string>;
        for (const [key, value] of Object.entries(own)) {
          const base = key.replace(/_(zero|one|two|few|many|other)$/, "_other") as keyof typeof en;
          const source = en[base] ?? en[key as keyof typeof en];
          expect(source, `${key} is not an English key`).toBeDefined();
          expect(placeholders(value), key).toEqual(placeholders(source));
        }
      });

      it("keep the product name", () => {
        expect(messages["help.learn"]).toContain("Thrivima");
        expect(messages["common.needsServer"]).toContain("Thrivima");
      });
    });
  }
});

describe("t and tn", () => {
  it("fill values and fall back to English", async () => {
    expect(t("home.moved", { name: "Bracket", project: "Fixtures" })).toBe("Moved “Bracket” to Fixtures");
    await setLanguage("ja", { remember: false });
    expect(currentLanguage()).toBe("ja");
    expect(t("home.moved", { name: "Bracket", project: "Fixtures" })).toBe("「Bracket」を Fixtures に移動しました");
  });

  it("pick each language's plural form", async () => {
    expect(tn("home.listLabel", 1, { title: "Recent" })).toBe("Recent: 1 document");
    expect(tn("home.listLabel", 1204, { title: "Recent" })).toBe("Recent: 1,204 documents");
    await setLanguage("ru", { remember: false });
    expect(tn("home.listLabel", 1, { title: "Недавние" })).toBe("Недавние: 1 документ");
    expect(tn("home.listLabel", 3, { title: "Недавние" })).toBe("Недавние: 3 документа");
    expect(tn("home.listLabel", 5, { title: "Недавние" })).toBe("Недавние: 5 документов");
    await setLanguage("ja", { remember: false });
    expect(tn("home.listLabel", 1, { title: "最近" })).toBe("最近：1 件のドキュメント");
  });

  it("move dates and relative times into the language", async () => {
    const now = Date.UTC(2026, 10, 3, 12);
    await setLanguage("es", { remember: false });
    expect(uiLocale()).toMatch(/^es(-|$)/);
    expect(relativeTime(now - 24 * 3600_000, now, { timeZone: "UTC" })).toBe("ayer");
    await setLanguage("en", { remember: false });
    expect(relativeTime(now - 24 * 3600_000, now, { timeZone: "UTC" })).toBe("Yesterday");
  });
});

describe("detectLanguage", () => {
  it("takes the first offered browser language", () => {
    expect(detectLanguage(["fr-FR", "ja-JP", "en"])).toBe("ja");
    expect(detectLanguage(["zh-TW"])).toBe("zh-CN");
    expect(detectLanguage(["hi-IN", "en-IN"])).toBe("hi");
    expect(detectLanguage(["ml-IN", "en-IN"])).toBe("ml");
    expect(detectLanguage(["kn-IN", "en-IN"])).toBe("en");
    expect(detectLanguage([])).toBe("en");
  });
});

describe("phrases from data", () => {
  it("translate whole English labels only, and leave English alone", async () => {
    expect(phrase("Extrude")).toBe("Extrude");
    await setLanguage("ja", { remember: false });
    expect(phrase("Extrude")).toBe("押し出し");
    // A name that only starts with a phrase is the user's, not ours.
    expect(phrase("Extrude 1")).toBe("Extrude 1");
  });

  it("keep a translated command findable by its English name", async () => {
    await setLanguage("ja", { remember: false });
    const c = localized({ id: "feature.extrude", label: "Extrude", group: "feature", keywords: ["Solid"], run: () => {} });
    expect(c.label).toBe("押し出し");
    expect(c.id).toBe("feature.extrude");
    expect(c.keywords).toContain("Extrude");
  });
});

describe("lessons find translated controls", () => {
  it("match a control by the English its label was translated from", async () => {
    await setLanguage("ja", { remember: false });
    expect(nameMatches("押し出し", "Extrude")).toBe(true);
    expect(nameMatches(phrase("Sketch on Top"), /^Sketch on/)).toBe(true);
    expect(nameMatches("押し出し", "Revolve")).toBe(false);
    await setLanguage("en", { remember: false });
    expect(nameMatches("Extrude", "Extrude")).toBe(true);
  });
});
