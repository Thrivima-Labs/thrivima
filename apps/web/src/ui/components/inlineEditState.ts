/**
 * The InlineEdit state machine, kept free of React and the DOM so it can be
 * tested on its own (plan section 2.5: click or F2 edits; Enter or blur
 * commits; Esc reverts; validation shows inline).
 *
 *   idle --start--> editing --input--> editing (validated as you type)
 *   editing --enter--> idle + commit       (or stays editing with the error)
 *   editing --blur---> idle + commit       (or idle, reverted, when invalid:
 *                                           focus has gone, so the edit cannot stay open)
 *   editing --escape--> idle, reverted
 *
 * An unchanged value never commits. Enter and Esc return focus to the
 * display element; blur leaves focus where the user put it.
 */

export interface InlineEditState {
  editing: boolean;
  draft: string;
  error: string | null;
}

export type InlineEditEvent =
  | { type: "start"; value: string }
  | { type: "input"; draft: string }
  | { type: "enter" }
  | { type: "blur" }
  | { type: "escape" };

export interface InlineEditOptions {
  /** The committed value the edit started from. */
  value: string;
  /** Returns an error message, or null when the (trimmed) draft is acceptable. */
  validate?: (draft: string) => string | null | undefined;
  allowEmpty?: boolean;
  /** Message for an empty draft when empty is not allowed. */
  emptyMessage?: string;
  /** Trim surrounding whitespace before validating and committing (default true). */
  trim?: boolean;
}

export interface InlineEditTransition {
  state: InlineEditState;
  /** Present when the edit should be saved, with the value to save. */
  commit?: string;
  /** Whether focus should return to the display element. */
  restoreFocus?: boolean;
}

export const INLINE_EDIT_IDLE: InlineEditState = { editing: false, draft: "", error: null };

export function normalizeDraft(draft: string, o: Pick<InlineEditOptions, "trim">): string {
  return o.trim === false ? draft : draft.trim();
}

export function validateDraft(draft: string, o: InlineEditOptions): string | null {
  const v = normalizeDraft(draft, o);
  if (!v && !o.allowEmpty) return o.emptyMessage ?? "This can't be empty";
  return o.validate?.(v) ?? null;
}

export function inlineEditTransition(state: InlineEditState, event: InlineEditEvent, o: InlineEditOptions): InlineEditTransition {
  switch (event.type) {
    case "start":
      return state.editing ? { state } : { state: { editing: true, draft: event.value, error: null } };
    case "input":
      if (!state.editing) return { state };
      return { state: { editing: true, draft: event.draft, error: validateDraft(event.draft, o) } };
    case "escape":
      return state.editing ? { state: INLINE_EDIT_IDLE, restoreFocus: true } : { state };
    case "enter":
    case "blur": {
      if (!state.editing) return { state };
      const error = validateDraft(state.draft, o);
      if (error) return event.type === "enter" ? { state: { ...state, error } } : { state: INLINE_EDIT_IDLE };
      const next = normalizeDraft(state.draft, o);
      return { state: INLINE_EDIT_IDLE, commit: next !== o.value ? next : undefined, restoreFocus: event.type === "enter" };
    }
  }
}
