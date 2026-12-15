import { describe, expect, it } from "vitest";
import { chordIds, clashesFor, findCollisions, overlapKind, reservedReason, sameChord, shortcutFromEvent, withoutChord, type BindingOwner } from "./conflicts";
import { matchesShortcut, type KeyLike, type Platform } from "./keys";

const owner = (id: string, scope: BindingOwner["scope"], ...bindings: string[]): BindingOwner => ({ id, label: id, scope, bindings });
const press = (key: string, o: Partial<KeyLike> = {}): KeyLike => ({ key, code: o.code ?? "", ctrlKey: !!o.ctrlKey, metaKey: !!o.metaKey, altKey: !!o.altKey, shiftKey: !!o.shiftKey });

describe("chords", () => {
  it("reads Mod as Ctrl elsewhere and as Cmd on macOS", () => {
    expect(sameChord("Mod+K", "Ctrl+K", "other")).toBe(true);
    expect(sameChord("Mod+K", "Ctrl+K", "mac")).toBe(false);
    expect(sameChord("Mod+K", "Meta+K", "mac")).toBe(true);
    expect(sameChord("Mod+K", "Meta+K", "other")).toBe(false);
    expect(chordIds("Mod+Shift+Z", "other")).toEqual(["cs+keyz"]);
    expect(chordIds("Mod+Shift+Z", "mac")).toEqual(["ms+keyz"]);
  });

  it("treats spellings of one key press as the same", () => {
    expect(sameChord("E", "KeyE", "other")).toBe(true);
    expect(sameChord("e", "E", "other")).toBe(true);
    expect(sameChord("Shift+E", "E", "other")).toBe(false);
    expect(sameChord("1", "Digit1", "other")).toBe(true);
    expect(sameChord("Shift+Digit1", "Digit1", "other")).toBe(false);
    expect(sameChord("Space", "Spacebar", "other")).toBe(true);
    expect(sameChord("Esc", "Escape", "other")).toBe(true);
    // A Delete binding also answers Backspace.
    expect(sameChord("Delete", "Backspace", "other")).toBe(true);
    // "?" matches with or without Shift (the layout decides).
    expect(sameChord("?", "Shift+?", "other")).toBe(true);
    expect(sameChord("Alt+E", "E", "other")).toBe(false);
  });

  it("never throws on a bad binding", () => {
    expect(sameChord("Bogus+K", "K", "other")).toBe(false);
  });
});

describe("when bindings collide", () => {
  it("modes shadow the rest on purpose; within a scope and among app, document and tab they conflict", () => {
    expect(overlapKind("tab", "document")).toBe("conflict");
    expect(overlapKind("app", "tab")).toBe("conflict");
    expect(overlapKind("tab", "tab")).toBe("conflict");
    expect(overlapKind("sketch", "sketch")).toBe("conflict");
    expect(overlapKind("sketch", "tab")).toBe("shadow");
    expect(overlapKind("document", "sketch")).toBe("shadow");
    expect(overlapKind("dialog", "tab")).toBe("shadow");
  });

  it("push to talk collides with app and document keys always, with the tab's and modes' only where Talk is", () => {
    expect(overlapKind("talk", "app")).toBe("conflict");
    expect(overlapKind("document", "talk")).toBe("conflict");
    expect(overlapKind("talk", "tab")).toBeNull();
    expect(overlapKind("talk", "tab", true)).toBe("conflict");
    expect(overlapKind("sketch", "talk", true)).toBe("conflict");
  });

  const owners = [
    owner("palette.open", "app", "Mod+K"),
    owner("view.fit", "tab", "F"),
    owner("sketch.tool.line", "sketch", "L", "Shift+L"),
    owner("cam.sim.play", "tab", "Space"),
    owner("voice.pushToTalk", "talk", "Space"),
  ];

  it("finds what a new key would take from another tool", () => {
    expect(clashesFor("view.top", "tab", "Ctrl+K", owners, { platform: "other" })).toMatchObject([{ owner: { id: "palette.open" }, binding: "Mod+K", kind: "conflict" }]);
    // On macOS Mod+K is Cmd+K, so Ctrl+K is free.
    expect(clashesFor("view.top", "tab", "Ctrl+K", owners, { platform: "mac" })).toEqual([]);
    // A hidden extra key counts too, as a note: sketching shadows the tab.
    expect(clashesFor("view.top", "tab", "Shift+L", owners, { platform: "other" })).toMatchObject([{ owner: { id: "sketch.tool.line" }, kind: "shadow" }]);
    // Its own key is no clash.
    expect(clashesFor("view.fit", "tab", "F", owners, { platform: "other" })).toEqual([]);
  });

  it("reserves the push-to-talk key where Talk is", () => {
    expect(clashesFor("view.top", "tab", "Space", owners, { platform: "other", talkHere: true }).map((c) => [c.owner.id, c.kind])).toEqual([
      ["cam.sim.play", "conflict"],
      ["voice.pushToTalk", "conflict"],
    ]);
    // In the Manufacture tab (no Talk) Space stays the simulator's.
    expect(clashesFor("view.top", "tab", "Space", owners, { platform: "other" }).map((c) => c.owner.id)).toEqual(["cam.sim.play"]);
    expect(clashesFor("edit.find", "document", "Space", owners, { platform: "other" }).map((c) => c.owner.id)).toEqual(["cam.sim.play", "voice.pushToTalk"]);
    expect(clashesFor("voice.pushToTalk", "talk", "Mod+K", owners, { platform: "other" })).toMatchObject([{ owner: { id: "palette.open" }, kind: "conflict" }]);
  });

  it("lists the collisions that exist now, each pair once", () => {
    const now = [...owners, owner("view.find", "tab", "Ctrl+K"), owner("view.left", "tab", "L")];
    const found = findCollisions(now, { platform: "other", talkHere: false }).map((c) => [c.a.id, c.b.id, c.kind]);
    expect(found).toEqual([
      ["palette.open", "view.find", "conflict"],
      ["sketch.tool.line", "view.left", "shadow"],
    ]);
    expect(findCollisions(now, { platform: "other", talkHere: true }).filter((c) => c.kind === "conflict").map((c) => [c.a.id, c.b.id])).toEqual([
      ["palette.open", "view.find"],
      ["cam.sim.play", "voice.pushToTalk"],
    ]);
  });

  it("taking a key over leaves the other tool's other keys", () => {
    expect(withoutChord(["L", "Shift+L"], "l", "other")).toEqual(["Shift+L"]);
    expect(withoutChord(["Mod+Shift+Z", "Mod+Y"], "Ctrl+Y", "other")).toEqual(["Mod+Shift+Z"]);
    expect(withoutChord(["Mod+Shift+Z", "Mod+Y"], "Ctrl+Y", "mac")).toEqual(["Mod+Shift+Z", "Mod+Y"]);
  });
});

describe("keys a tool cannot have", () => {
  it("refuses the browser's own keys, with the reason", () => {
    expect(reservedReason("Mod+W", "other")).toBe("Ctrl+W closes the browser tab, so the browser keeps it.");
    expect(reservedReason("Ctrl+W", "other")).toMatch(/closes the browser tab/);
    expect(reservedReason("Meta+W", "mac")).toBe("⌘W closes the browser tab, so the browser keeps it.");
    expect(reservedReason("Ctrl+W", "mac")).toBeNull();
    for (const s of ["Mod+T", "Mod+N", "Mod+Q", "Mod+Tab", "Mod+Shift+T"]) expect(reservedReason(s, "other")).toMatch(/browser|apps/);
  });

  it("refuses a modifier alone and the keys every view answers itself", () => {
    expect(reservedReason("Shift", "other")).toMatch(/needs a key/);
    expect(reservedReason("Ctrl+Alt", "other")).toMatch(/needs a key/);
    expect(reservedReason("Escape", "other")).toMatch(/backs out/);
    expect(reservedReason("Tab", "other")).toMatch(/between controls/);
    expect(reservedReason("Bogus+K", "other")).toMatch(/not a key/);
  });

  it("allows ordinary keys", () => {
    for (const s of ["Mod+Shift+E", "E", "Shift+Escape", "Space", "F5", "Alt+Digit1"]) expect(reservedReason(s, "other")).toBeNull();
  });
});

describe("recording a key press", () => {
  const roundTrip = (e: KeyLike, platform: Platform) => {
    const s = shortcutFromEvent(e, platform);
    expect(s).not.toBeNull();
    expect(matchesShortcut(s!, e, platform)).toBe(true);
    return s;
  };

  it("waits while only modifiers are down", () => {
    expect(shortcutFromEvent(press("Control", { ctrlKey: true }), "other")).toBeNull();
    expect(shortcutFromEvent(press("Shift", { shiftKey: true }), "other")).toBeNull();
    expect(shortcutFromEvent(press("Meta", { metaKey: true }), "mac")).toBeNull();
  });

  it("writes chords the dispatcher matches back", () => {
    expect(roundTrip(press("E", { ctrlKey: true, shiftKey: true, code: "KeyE" }), "other")).toBe("Mod+Shift+E");
    expect(roundTrip(press("k", { metaKey: true, code: "KeyK" }), "mac")).toBe("Mod+K");
    expect(roundTrip(press("k", { ctrlKey: true, code: "KeyK" }), "mac")).toBe("Ctrl+K");
    expect(roundTrip(press("k", { metaKey: true, code: "KeyK" }), "other")).toBe("Meta+K");
    expect(roundTrip(press(" ", { code: "Space" }), "other")).toBe("Space");
    expect(roundTrip(press("!", { shiftKey: true, code: "Digit1" }), "other")).toBe("Shift+Digit1");
    expect(roundTrip(press("?", { shiftKey: true, code: "Slash" }), "other")).toBe("?");
    expect(roundTrip(press("+", { shiftKey: true, code: "Equal" }), "other")).toBe("Plus");
    expect(roundTrip(press("F5", { code: "F5" }), "other")).toBe("F5");
    expect(roundTrip(press("ArrowUp", { altKey: true, code: "ArrowUp" }), "other")).toBe("Alt+ArrowUp");
    // Option+A types "å" on macOS: bind the key, not the character.
    expect(roundTrip(press("å", { altKey: true, code: "KeyA" }), "mac")).toBe("Alt+A");
  });
});
