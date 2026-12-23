import { describe, expect, it } from "vitest";
import { languageHint } from "./LanguageSheet";

describe("the Menu's Language row", () => {
  it("starts with the language that is on and shows others in their own letters", () => {
    expect(languageHint("en")).toBe("English · हिन्दी · മലയാളം …");
    expect(languageHint("ml")).toBe("മലയാളം · English · हिन्दी …");
    expect(languageHint("ja")).toBe("日本語 · English · हिन्दी …");
  });
});
