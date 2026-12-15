/**
 * Who answers Esc first (plan section 2.6: Esc backs out one level). A field
 * with an edit in progress reverts it before its dialog or popover closes.
 * Radix overlays listen for Esc on the document in the capture phase, ahead
 * of the field, so the field marks itself and the overlay steps aside:
 *
 * - a field with an edit to undo carries `data-ui-escape` (NumberInput while
 *   its text differs from what it had on focus, InlineEdit while editing);
 * - Dialog and Popover check the focused element in `onEscapeKeyDown` and,
 *   when it carries the mark, keep the overlay open (`leaveEscapeToField`);
 * - the field still sees the key: `escapeLeftToField(e)` tells it that the
 *   event was prevented only so the overlay would stay.
 */
const leftToField = new WeakSet<Event>();

/** The attribute a field sets while Esc would undo something in it. */
export const ESCAPE_OWNER_ATTR = "data-ui-escape";

/** Whether the focused element (or an ancestor) has an edit Esc would undo. */
export function fieldOwnsEscape(active: Element | null = typeof document === "undefined" ? null : document.activeElement): boolean {
  return !!active?.closest?.(`[${ESCAPE_OWNER_ATTR}]`);
}

/** Keeps an overlay open for this Esc, so the focused field can revert. */
export function leaveEscapeToField(e: Event): void {
  e.preventDefault();
  leftToField.add(e);
}

/** Whether `e` was prevented only so an overlay would leave Esc to the field. */
export function escapeLeftToField(e: Event): boolean {
  return leftToField.has(e);
}
