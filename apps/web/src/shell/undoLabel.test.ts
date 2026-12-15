import { describe, expect, it } from "vitest";
import { documentUndoLabel, imperative, nextUndoSummary } from "./undoLabel";

const h = (summary: string, user = "you", seq = 0) => ({ seq, user, time: 0, summary });

describe("document undo label", () => {
  it("names the last edit, as an instruction", () => {
    expect(documentUndoLabel({ history: () => [h("Added Extrude 1"), h("Deleted Fillet 1")] })).toBe("Undo: Delete Fillet 1");
    expect(imperative("Renamed tab to Bracket")).toBe("Rename tab to Bracket");
  });

  it("follows undo and redo like the session's stack", () => {
    const history = [h("Added Extrude 1"), h("Deleted Fillet 1"), h("Undo: Deleted Fillet 1")];
    expect(nextUndoSummary(history)).toBe("Added Extrude 1");
    expect(nextUndoSummary([...history, h("Redo: Deleted Fillet 1")])).toBe("Deleted Fillet 1");
  });

  it("counts only this user's edits in a shared document", () => {
    const history = [h("Added Extrude 1", "u1"), h("Added Fillet 1", "u2")];
    expect(nextUndoSummary(history, "u1")).toBe("Added Extrude 1");
  });

  it("says plain Undo when the history does not tell", () => {
    expect(documentUndoLabel({ history: () => [] })).toBe("Undo");
    expect(documentUndoLabel({ history: () => [h("Added Extrude 1"), h("Undo: Added Extrude 1")] })).toBe("Undo");
  });
});
