// A part dragged with the mouse in an assembly is saved like any edit (it stays where it was dropped, teammates
// see it, Undo takes it back), but it is not a step anyone looks for in History: a session of nudging parts used
// to bury the real changes under dozens of rows. Moves made with the Transform tools keep their own rows.

/** What History calls a mouse drag: the label the assembly gives the edit. */
export const DRAG_LABEL = "Moved by dragging";

/** A mouse drag, or the undo or redo of one. */
export function isDragEntry(summary: string): boolean {
  return summary.replace(/^(Undo|Redo): /, "") === DRAG_LABEL;
}
