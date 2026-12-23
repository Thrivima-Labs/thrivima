import { describe, expect, it } from "vitest";
import { parsePhoneView } from "./simpleView";

describe("parsePhoneView", () => {
  it("opens a phone simple until someone asks for all tools", () => {
    expect(parsePhoneView(null)).toBe("simple");
    expect(parsePhoneView("nonsense")).toBe("simple");
    expect(parsePhoneView("full")).toBe("full");
  });
});
