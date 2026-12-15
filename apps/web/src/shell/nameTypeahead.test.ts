import { describe, expect, it } from "vitest";
import { typeaheadKey } from "./nameTypeahead";

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...mods });

describe("a new document's name typed before its field opens", () => {
  it("keeps every character, Backspace and Enter", () => {
    let b = { text: "", enter: false };
    for (const k of "Bracket 2") b = typeaheadKey(b, key(k)) ?? b;
    expect(b.text).toBe("Bracket 2");
    b = typeaheadKey(b, key("Backspace"))!;
    expect(b.text).toBe("Bracket ");
    b = typeaheadKey(b, key("Enter"))!;
    expect(b.enter).toBe(true);
    // Once finished, keys are the app's again.
    expect(typeaheadKey(b, key("e"))).toBeNull();
  });

  it("leaves shortcuts and keys like Tab alone; Enter on nothing is not a name", () => {
    const b = { text: "", enter: false };
    expect(typeaheadKey(b, key("a", { ctrlKey: true }))).toBeNull();
    expect(typeaheadKey(b, key("Tab"))).toBeNull();
    expect(typeaheadKey(b, key("Enter"))).toBeNull();
  });
});
