import { describe, expect, it } from "vitest";
import { atMenuKey, deleteMentionBefore, filterMentions, inCode, insertMention, mentionQuery, mentionScore, mentionsIn, referenceLine, referencesBlock, sentMentions, uniqueLabels, withoutMention, type AtMenu, type Mention } from "./mentions";

const m = (ref: string, label: string, kind: string, group: string): Mention => ({ ref, label, kind, group });
const list = uniqueLabels([
  m("edge:x", "Edge of Extrude 1", "Edge", "Selected"),
  m("body:b1", "Part 1", "Part", "Parts"),
  m("body:b2", "Part 2", "Part", "Parts"),
  m("body:b12", "Part 12", "Part", "Parts"),
  m("feature:f1", "Extrude 1", "Extrude", "Features"),
  m("feature:f2", "Fillet 1", "Fillet", "Features"),
  m("feature:f3", "Part 1", "Sketch", "Features"),
  m("body:b1", "Part 1", "Part", "Selected"),
]);

describe("@ mentions", () => {
  it("finds the @word being typed, also with spaces in it, and not inside an email", () => {
    expect(mentionQuery("fillet @Par", 11)).toEqual({ start: 7, query: "Par" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("fillet @Part 2 edges", 14)).toEqual({ start: 7, query: "Part 2" });
    expect(mentionQuery("mail me@home", 12)).toBeNull();
    expect(mentionQuery("line one\n@x", 11)).toEqual({ start: 9, query: "x" });
  });

  it("a selected item listed again below is not a clash", () => {
    const l = uniqueLabels([m("feature:f2", "Extrude 2", "Extrude", "Selected"), m("feature:f2", "Extrude 2", "Extrude", "Features")]);
    expect(l.map((x) => [x.label, x.group])).toEqual([["Extrude 2", "Selected"]]);
  });

  it("makes clashing names unique and lists each ref once", () => {
    expect(list.map((x) => x.label)).toEqual(["Edge of Extrude 1", "Part 1 (part)", "Part 2", "Part 12", "Extrude 1", "Fillet 1", "Part 1 (sketch)"]);
  });

  it("filters: names that start with the query first, then words, then kinds", () => {
    expect(filterMentions(list, "fil").map((x) => x.label)).toEqual(["Fillet 1"]);
    expect(filterMentions(list, "1").map((x) => x.ref)).toContain("feature:f1");
    expect(filterMentions(list, "extrude").map((x) => x.label)).toEqual(["Extrude 1", "Edge of Extrude 1"]);
    expect(filterMentions(list, "sketch").map((x) => x.label)).toEqual(["Part 1 (sketch)"]);
    // Empty: the selection and the first few of each group.
    expect(filterMentions(list, "").length).toBeLessThanOrEqual(8);
  });

  it("inserts the name, finds whole names back in the text, and removes one", () => {
    const r = insertMention("fillet @Pa only", 7, 10, "Part 2");
    expect(r).toEqual({ text: "fillet @Part 2 only", caret: 15 });
    const text = "fillet @Part 12 and @Part 2, not @Part 1 (part)";
    expect(mentionsIn(text, list).map((x) => x.ref)).toEqual(["body:b12", "body:b2", "body:b1"]);
    expect(mentionsIn("@Part 123", list)).toEqual([]);
    expect(withoutMention("fillet @Part 2 edges", list[2])).toBe("fillet edges");
  });

  it("tells the model the exact refs", () => {
    expect(referencesBlock([{ label: "Part 2", ref: "body:b2", kind: "Part" }])).toContain("- @Part 2 = body:b2 (Part)");
    expect(referencesBlock([])).toBe("");
  });

  it("does not open inside a word, a code fence or inline code", () => {
    expect(mentionQuery("bolt@Part", 9)).toBeNull();
    const fenced = "make this:\n```scad\nmodule m() { @Pa";
    expect(mentionQuery(fenced, fenced.length)).toBeNull();
    expect(inCode(fenced, fenced.length)).toBe(true);
    const closed = "```\ncode\n```\nthen @Pa";
    expect(mentionQuery(closed, closed.length)).toEqual({ start: closed.length - 3, query: "Pa" });
    expect(mentionQuery("call `obj @Pa", 13)).toBeNull();
    expect(mentionQuery("call `obj` on @Pa", 17)).toEqual({ start: 14, query: "Pa" });
  });
});

describe("@ ranking", () => {
  const items = uniqueLabels([
    m("feature:h1", "Hole 1", "Hole", "Features"),
    m("feature:h3", "Mounting holes", "Hole", "Features"),
    m("feature:x1", "Extrude 1", "Extrude", "Features"),
    m("body:b1", "Housing", "Part", "Parts"),
    m("variable:hole_d", "hole_d", "Variable", "Variables"),
    m("tab:t2", "Lid", "Component", "Studios"),
  ]);

  it("ranks prefix, then word start, then substring, then kind, then fuzzy", () => {
    const q = (s: string) => (x: Mention) => mentionScore(x, s);
    expect(q("hole")(items[0])).toBe(0);
    expect(q("holes")(items[1])).toBe(1);
    expect(q("ole")(items[0])).toBe(2);
    expect(q("extrude")(m("feature:z", "Base", "Extrude", "Features"))).toBe(3);
    expect(q("hl1")(items[0])).toBeGreaterThanOrEqual(4);
    expect(q("hl1")(items[0])).toBeLessThan(5);
    expect(q("zz")(items[0])).toBe(-1);
    // A single character never matches fuzzily: too many false hits.
    expect(q("q")(items[0])).toBe(-1);
  });

  it("finds fuzzy matches, tighter spread first", () => {
    expect(filterMentions(items, "mtg").map((x) => x.label)).toEqual(["Mounting holes"]);
    // "h…s" spans 3 of 14 letters in "Mounting holes", 2 of 7 in "Housing"; "Hole 1" has no s.
    expect(filterMentions(items, "hs").map((x) => x.label)).toEqual(["Mounting holes", "Housing"]);
    const ranked = filterMentions([m("a", "Hxxxxxxxxxs", "K", "G"), m("b", "Hs", "K", "G")], "hs").map((x) => x.ref);
    expect(ranked).toEqual(["b", "a"]);
  });

  it("keeps groups together, the group with the best match first", () => {
    const got = filterMentions(items, "ho").map((x) => [x.group, x.label]);
    expect(got).toEqual([
      ["Features", "Hole 1"],
      ["Features", "Mounting holes"],
      ["Parts", "Housing"],
      ["Variables", "hole_d"],
    ]);
    // Each group appears in one run: never Features, Parts, Features.
    const groups = got.map((g) => g[0]);
    expect(groups.filter((g, i) => i === 0 || g !== groups[i - 1])).toEqual([...new Set(groups)]);
  });

  it("finds variables and other Components by name and by group", () => {
    expect(filterMentions(items, "variab").map((x) => x.ref)).toEqual(["variable:hole_d"]);
    expect(filterMentions(items, "lid").map((x) => x.ref)).toEqual(["tab:t2"]);
  });
});

describe("@ list keys", () => {
  const menu: AtMenu = { start: 0, caret: 1, items: list.slice(0, 3), active: 0 };

  it("moves with the arrows, wrapping both ways", () => {
    expect(atMenuKey(menu, { key: "ArrowDown" }).menu?.active).toBe(1);
    expect(atMenuKey(menu, { key: "ArrowUp" }).menu?.active).toBe(2);
    expect(atMenuKey({ ...menu, active: 2 }, { key: "ArrowDown" }).menu?.active).toBe(0);
  });

  it("accepts the active row with Enter or Tab and closes", () => {
    for (const key of ["Enter", "Tab"]) {
      const r = atMenuKey({ ...menu, active: 1 }, { key });
      expect(r).toEqual({ handled: true, menu: null, accept: list[1] });
    }
  });

  it("closes on Escape and leaves Ctrl+Enter (send) and typing alone", () => {
    expect(atMenuKey(menu, { key: "Escape" })).toEqual({ handled: true, menu: null });
    expect(atMenuKey(menu, { key: "Enter", ctrlKey: true }).handled).toBe(false);
    expect(atMenuKey(menu, { key: "Enter", metaKey: true }).handled).toBe(false);
    expect(atMenuKey(menu, { key: "a" }).handled).toBe(false);
    // An empty list: Enter is a new line, Escape still closes.
    expect(atMenuKey({ ...menu, items: [] }, { key: "Enter" }).handled).toBe(false);
    expect(atMenuKey({ ...menu, items: [] }, { key: "Escape" }).menu).toBeNull();
  });

  it("accepting by keyboard inserts the exact @name and a space", () => {
    const text = "fillet @fil";
    const r = atMenuKey({ start: 7, caret: 11, items: filterMentions(list, "fil"), active: 0 }, { key: "Enter" });
    expect(r.accept?.label).toBe("Fillet 1");
    expect(insertMention(text, 7, 11, r.accept!.label)).toEqual({ text: "fillet @Fillet 1 ", caret: 17 });
    // In the middle of a sentence it replaces only the @word, and the chip's name is found back.
    const mid = insertMention("round @Fi the edges", 6, 9, "Fillet 1");
    expect(mid.text).toBe("round @Fillet 1 the edges");
    expect(mentionsIn(mid.text, list).map((x) => x.ref)).toEqual(["feature:f2"]);
  });
});

describe("@ chips", () => {
  it("Backspace at the end of a name takes the whole name, as a chip would", () => {
    const text = "fillet @Part 12 now";
    expect(deleteMentionBefore(text, 15, list)).toEqual({ text: "fillet  now", caret: 7 });
    // Longest name wins: "@Part 12" is not cut as "@Part 1" plus a "2".
    expect(deleteMentionBefore("@Part 12", 8, list)?.text).toBe("");
    // Inside a name or after a space: an ordinary Backspace.
    expect(deleteMentionBefore(text, 14, list)).toBeNull();
    expect(deleteMentionBefore(text, 16, list)).toBeNull();
  });
});

describe("what the model reads", () => {
  it("gives the canonical ref and one human line per mention", () => {
    expect(referenceLine({ label: "Mounting holes", ref: "feature:f3", kind: "Hole", detail: "Ø6 · through · 4 holes" })).toBe("- @Mounting holes = feature:f3 (Hole, Ø6 · through · 4 holes)");
    expect(referenceLine({ label: "Part 2", ref: "body:b2", kind: "Part" })).toBe("- @Part 2 = body:b2 (Part)");
  });

  it("marks a deleted item stale instead of dropping it", () => {
    const picked = [{ ...list[4], detail: "10 mm" }, list[5]];
    const sent = sentMentions("make @Extrude 1 and @Fillet 1 deeper", picked, (ref) => ref !== "feature:f2");
    expect(sent).toEqual([
      { label: "Extrude 1", ref: "feature:f1", kind: "Extrude", detail: "10 mm" },
      { label: "Fillet 1", ref: "feature:f2", kind: "Fillet", stale: true },
    ]);
    const block = referencesBlock(sent);
    expect(block).toContain("- @Extrude 1 = feature:f1 (Extrude, 10 mm)\n");
    expect(block).toMatch(/- @Fillet 1 = feature:f2 \(Fillet\) \[STALE: no longer in the model/);
  });

  it("sends only the names still in the text", () => {
    expect(sentMentions("just @Part 2", list, () => true).map((x) => x.ref)).toEqual(["body:b2"]);
  });
});

