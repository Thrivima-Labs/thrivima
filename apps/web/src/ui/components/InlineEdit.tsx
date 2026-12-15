/**
 * InlineEdit: text that turns into a field in place, for renaming documents,
 * tabs, features and parts (D-14, plan section 2.5). Click it, or focus it
 * and press F2 or Enter; Enter or leaving the field commits, Esc reverts.
 * Validation shows under the field as the user types, without moving the
 * layout. The display element keeps the parent's font, so a heading stays a
 * heading. `editing` and `onEditingChange` let a caller open it, as "New
 * document" does with the new name.
 *
 * Enter and Esc are handled here and stopped, so a surrounding dialog does
 * not also commit or cancel (the innermost scope wins, plan section 2.6).
 */
import { CircleAlert, Pencil } from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { cx, ICON_STROKE } from "./cx";
import { ESCAPE_OWNER_ATTR } from "./escapeOwner";
import { INLINE_EDIT_IDLE, type InlineEditEvent, type InlineEditState, inlineEditTransition } from "./inlineEditState";
import { Tooltip } from "./Tooltip";
import "./InlineEdit.css";

export interface InlineEditProps {
  value: string;
  onCommit: (value: string) => void;
  /** Names the field ("Document name"); also used in the hint and the empty-value error. */
  ariaLabel: string;
  placeholder?: string;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  /** Focus and select the text when `editing` opens the editor (default true). */
  autoFocus?: boolean;
  /** Error message for an unacceptable (trimmed) value, or null. */
  validate?: (value: string) => string | null | undefined;
  allowEmpty?: boolean;
  maxLength?: number;
  /** Shows the value as plain text that cannot be edited (read-only access). */
  readOnly?: boolean;
  /** Why it cannot be edited, shown as a tooltip when read-only. */
  readOnlyReason?: string;
  className?: string;
  /**
   * When `editing` opens the editor: text typed before the field existed (a new
   * document's name, typed at once), put in the field with the caret after it;
   * `enter` commits it as if Enter was pressed.
   */
  typedAhead?: () => { text: string; enter: boolean } | null;
}

export function InlineEdit({
  value, onCommit, ariaLabel, placeholder, editing: editingProp, onEditingChange, autoFocus = true, validate, allowEmpty, maxLength, readOnly, readOnlyReason, className, typedAhead,
}: InlineEditProps) {
  const auto = useId();
  const [state, setState] = useState<InlineEditState>(INLINE_EDIT_IDLE);
  const stateRef = useRef(state);
  const inputRef = useRef<HTMLInputElement>(null);
  const viewRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const justStarted = useRef(false);
  const caretAtEnd = useRef(false);
  const errorRef = useRef<HTMLSpanElement>(null);
  const [errorAtEnd, setErrorAtEnd] = useState(false);
  const label = ariaLabel.charAt(0).toLowerCase() + ariaLabel.slice(1);

  const apply = (event: InlineEditEvent) => {
    const before = stateRef.current;
    const t = inlineEditTransition(before, event, {
      value, validate, allowEmpty, emptyMessage: `${ariaLabel} can't be empty`,
    });
    if (t.state !== before) {
      stateRef.current = t.state;
      setState(t.state);
    }
    if (t.restoreFocus) restoreFocus.current = true;
    if (t.state.editing && !before.editing) justStarted.current = true;
    if (t.state.editing !== before.editing) onEditingChange?.(t.state.editing);
    if (t.commit !== undefined) onCommit(t.commit);
  };

  // A caller can open or close the editor (the new-document flow opens it on the new name).
  // Once per opening: text typed ahead may have committed and closed it already (and StrictMode runs this twice).
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (editingProp !== true) opened.current = false;
    if (editingProp === true && !opened.current && !stateRef.current.editing && !readOnly) {
      opened.current = true;
      apply({ type: "start", value });
      if (!autoFocus) justStarted.current = false;
      const ahead = typedAhead?.();
      if (ahead) {
        apply({ type: "input", draft: maxLength ? ahead.text.slice(0, maxLength) : ahead.text });
        caretAtEnd.current = true;
        if (ahead.enter) apply({ type: "enter" });
      }
    }
    if (editingProp === false && stateRef.current.editing) apply({ type: "escape" });
    // Only changes of the prop drive this; apply reads the latest props when it runs.
  }, [editingProp]);

  useLayoutEffect(() => {
    if (state.editing && justStarted.current) {
      justStarted.current = false;
      inputRef.current?.focus();
      // Typed ahead: carry on typing after it, as if the field had been there all along.
      if (caretAtEnd.current) {
        const n = inputRef.current?.value.length ?? 0;
        inputRef.current?.setSelectionRange(n, n);
      } else inputRef.current?.select();
      caretAtEnd.current = false;
    } else if (!state.editing && restoreFocus.current) {
      restoreFocus.current = false;
      viewRef.current?.focus();
    }
  }, [state.editing]);

  // Keep the floating message inside the window: hang it from the right end when the left-aligned one would overflow.
  useLayoutEffect(() => {
    const el = errorRef.current;
    if (!el) return;
    const field = el.parentElement?.getBoundingClientRect();
    const width = el.getBoundingClientRect().width;
    setErrorAtEnd(!!field && field.left + width > document.documentElement.clientWidth - 8);
  }, [state.error]);

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      apply({ type: "enter" });
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      apply({ type: "escape" });
    }
  };

  const onViewKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "F2") {
      e.preventDefault();
      apply({ type: "start", value });
    }
  };

  const errorId = `${auto}error`;
  const hintId = `${auto}hint`;
  const shown = value || placeholder || "";

  if (readOnly) {
    const text = (
      <span className={cx("ui-inline-edit", "is-readonly", className)}>
        <span className="ui-inline-edit-view">
          <span className={cx("ui-inline-edit-text", !value && "is-placeholder")}>{shown}</span>
        </span>
      </span>
    );
    return readOnlyReason ? <Tooltip content={readOnlyReason}>{text}</Tooltip> : text;
  }

  return (
    <span className={cx("ui-inline-edit", state.editing && "is-editing", state.error && "is-invalid", className)} data-value={state.editing ? state.draft || placeholder : undefined}>
      {state.editing ? (
        <>
          <input
            ref={inputRef}
            className="ui-inline-edit-input"
            // A one-character intrinsic width, so the hidden copy of the text sizes the field.
            size={1}
            value={state.draft}
            placeholder={placeholder}
            maxLength={maxLength}
            aria-label={ariaLabel}
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? errorId : undefined}
            autoComplete="off"
            spellCheck={false}
            // Esc reverts the edit before the dialog around the field closes.
            {...{ [ESCAPE_OWNER_ATTR]: "" }}
            onChange={(e) => apply({ type: "input", draft: e.target.value })}
            onKeyDown={onInputKeyDown}
            onBlur={() => apply({ type: "blur" })}
          />
          {state.error && (
            <span ref={errorRef} className={cx("ui-inline-edit-error", errorAtEnd && "is-end")} id={errorId} role="alert">
              <CircleAlert size={14} {...ICON_STROKE} />
              {state.error}
            </span>
          )}
        </>
      ) : (
        <>
          <Tooltip content={`Edit ${label}`} shortcut="F2">
            <button ref={viewRef} type="button" className="ui-inline-edit-view" aria-describedby={hintId} onClick={() => apply({ type: "start", value })} onKeyDown={onViewKeyDown}>
              <span className={cx("ui-inline-edit-text", !value && "is-placeholder")}>{shown}</span>
              <Pencil className="ui-inline-edit-icon" size={12} {...ICON_STROKE} />
            </button>
          </Tooltip>
          <span id={hintId} className="ui-sr-only">
            {`Press Enter or F2 to edit the ${label}`}
          </span>
        </>
      )}
    </span>
  );
}
