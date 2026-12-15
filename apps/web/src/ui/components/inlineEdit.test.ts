import { describe, expect, it } from "vitest";
import { INLINE_EDIT_IDLE, type InlineEditEvent, type InlineEditOptions, type InlineEditState, inlineEditTransition, validateDraft } from "./inlineEditState";

const opts: InlineEditOptions = { value: "Bracket", emptyMessage: "Name can't be empty" };

/** Runs events from idle and returns the last transition plus every commit seen. */
function run(events: InlineEditEvent[], o: InlineEditOptions = opts) {
  let state: InlineEditState = INLINE_EDIT_IDLE;
  const commits: string[] = [];
  let last = { state } as ReturnType<typeof inlineEditTransition>;
  for (const e of events) {
    last = inlineEditTransition(state, e, o);
    state = last.state;
    if (last.commit !== undefined) commits.push(last.commit);
  }
  return { ...last, commits };
}

describe("inline edit", () => {
  it("starts editing with the current value as the draft", () => {
    const t = run([{ type: "start", value: "Bracket" }]);
    expect(t.state).toEqual({ editing: true, draft: "Bracket", error: null });
  });

  it("commits a changed, trimmed value on Enter and returns focus", () => {
    const t = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "  Bracket v2 " }, { type: "enter" }]);
    expect(t.state).toEqual(INLINE_EDIT_IDLE);
    expect(t.commits).toEqual(["Bracket v2"]);
    expect(t.restoreFocus).toBe(true);
  });

  it("commits on blur without taking focus back", () => {
    const t = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "Hinge" }, { type: "blur" }]);
    expect(t.commits).toEqual(["Hinge"]);
    expect(t.restoreFocus).toBe(false);
  });

  it("does not commit an unchanged value", () => {
    const t = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "Bracket " }, { type: "enter" }]);
    expect(t.commits).toEqual([]);
    expect(t.state.editing).toBe(false);
  });

  it("reverts on Escape", () => {
    const t = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "Oops" }, { type: "escape" }]);
    expect(t.commits).toEqual([]);
    expect(t.state).toEqual(INLINE_EDIT_IDLE);
    expect(t.restoreFocus).toBe(true);
  });

  it("validates while typing and clears the error once fixed", () => {
    const empty = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "   " }]);
    expect(empty.state.error).toBe("Name can't be empty");
    const fixed = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "" }, { type: "input", draft: "B" }]);
    expect(fixed.state.error).toBeNull();
  });

  it("keeps editing with the error when Enter is pressed on an invalid draft", () => {
    const t = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "" }, { type: "enter" }]);
    expect(t.state).toEqual({ editing: true, draft: "", error: "Name can't be empty" });
    expect(t.commits).toEqual([]);
  });

  it("reverts an invalid draft on blur, since the field can no longer stay open", () => {
    const t = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "" }, { type: "blur" }]);
    expect(t.state).toEqual(INLINE_EDIT_IDLE);
    expect(t.commits).toEqual([]);
  });

  it("runs the caller's validator on the trimmed draft", () => {
    const o: InlineEditOptions = { value: "Part 1", validate: (v) => (v === "Part 2" ? "A part named Part 2 already exists" : null) };
    const t = run([{ type: "start", value: "Part 1" }, { type: "input", draft: " Part 2 " }, { type: "enter" }], o);
    expect(t.state.error).toBe("A part named Part 2 already exists");
    expect(validateDraft("Part 3", o)).toBeNull();
  });

  it("allows empty values when asked, and can keep whitespace", () => {
    expect(run([{ type: "start", value: "x" }, { type: "input", draft: "" }, { type: "enter" }], { value: "x", allowEmpty: true }).commits).toEqual([""]);
    expect(run([{ type: "start", value: "x" }, { type: "input", draft: " y " }, { type: "enter" }], { value: "x", trim: false }).commits).toEqual([" y "]);
  });

  it("ignores events that do not apply to the current state", () => {
    expect(run([{ type: "enter" }]).state).toEqual(INLINE_EDIT_IDLE);
    expect(run([{ type: "blur" }]).commits).toEqual([]);
    expect(run([{ type: "input", draft: "x" }]).state.editing).toBe(false);
    const twice = run([{ type: "start", value: "Bracket" }, { type: "input", draft: "Hin" }, { type: "start", value: "Bracket" }]);
    expect(twice.state.draft).toBe("Hin");
  });
});
