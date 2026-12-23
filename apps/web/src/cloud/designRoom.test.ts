import { describe, expect, it } from "vitest";
import { examplesNote, fullText } from "./designRoom";

describe("a full free account", () => {
  it("says what can still be changed, which after a trial is not every design", () => {
    expect(fullText({ created: 2, limit: 2 })).toBe("You can keep and change the designs you have, but not make new ones.");
    expect(fullText({ created: 7, limit: 2 })).toBe("You can keep your designs and change your first 2, but not make new ones.");
    expect(fullText({ created: 7, limit: 1 })).toBe("You can keep your designs and change your first one, but not make new ones.");
  });

  it("promises no more than it knows", () => {
    expect(fullText({})).toBe("You can keep the designs you have, but not make new ones.");
    expect(fullText({ limit: 2 })).toBe("You can keep the designs you have, but not make new ones.");
  });

  it("says before the tap what a ready-made design costs a free account", () => {
    const room = { full: false, created: 0, limit: 2, plans: false };
    expect(examplesNote({ ...room, examples: 2 })).toBeNull();
    expect(examplesNote({ ...room, examples: 0 })).toBe("Each one counts as a design. A free account can make 2.");
    expect(examplesNote({ ...room, full: true, examples: 1 })).toBe("You can still open 1 of these.");
    expect(examplesNote({ ...room, examples: null })).toBeNull();
  });
});
