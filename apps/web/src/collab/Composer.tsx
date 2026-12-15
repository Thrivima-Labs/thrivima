/**
 * An inline text composer: comments, replies, review verdicts and release
 * rejections (CO-14: these used native prompts). Ctrl/Cmd+Enter sends; Esc
 * backs out one level: it closes the mention list, cancels an opened
 * composer, or leaves a field with a draft, before a second Esc closes the
 * dock panel.
 *
 * With `mentions`, typing "@" lists people (plan 4.10 task 5, CO-5): ↑/↓
 * choose, Enter or Tab inserts "@Name", and the comment is sent with
 * gc-server's `@[Name](user:<id>)` so the person is notified.
 */
import { phrase } from "../i18n";
import { CircleAlert, type LucideIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Avatar, Button, type ButtonVariant, friendlyError, Textarea } from "../ui";
import { cx } from "./cx";
import { presenceColor } from "./format";
import { decodeMentions, encodeMentions, insertMention, mentionQuery, type Person, rankPeople } from "./mentions";

export interface MentionSource {
  /** People for a query ("" lists the first few). */
  search: (query: string) => Promise<Person[]>;
  /** Why this person would not be notified, if so ("Can't see this document"). */
  note?: (person: Person) => string | null;
}

export interface ComposerProps {
  /** The field's accessible name ("Reply", "What needs to change?"). */
  label: string;
  placeholder?: string;
  submitLabel: string;
  submitIcon?: LucideIcon;
  submitVariant?: ButtonVariant;
  /** Text is needed before sending; the button says so while it is empty. */
  required?: string;
  /** Rejects with an error to keep the text and show friendlyError's message. */
  onSubmit: (text: string) => Promise<void> | void;
  /** Shows Cancel, which Esc also triggers. */
  onCancel?: () => void;
  autoFocus?: boolean;
  rows?: number;
  className?: string;
  /** Text to start from (editing a comment); its mentions stay mentions. */
  initial?: string;
  mentions?: MentionSource;
  /** The text field's id, so a command can move focus into it. */
  id?: string;
  /** Sending with no text is fine (an approval needs no words). */
  allowEmpty?: boolean;
}

export function Composer({ label, placeholder, submitLabel, submitIcon, submitVariant = "primary", required, onSubmit, onCancel, autoFocus, rows = 2, className, initial = "", mentions, id, allowEmpty }: ComposerProps) {
  const [start0] = useState(() => decodeMentions(initial));
  const [text, setText] = useState(start0.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picked = useRef<Person[]>(start0.people);
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null);
  const [options, setOptions] = useState<Person[]>([]);
  const [active, setActive] = useState(0);
  const caretAfter = useRef<number | null>(null);
  const listId = useId();
  const empty = !text.trim();
  const canSubmit = !busy && !(empty && !allowEmpty);
  const listOpen = !!mentions && !!query && options.length > 0;

  // People for the "@query" at the caret; the newest answer wins.
  const start = query?.start;
  const q = query?.query;
  useEffect(() => {
    if (!mentions || q == null) {
      setOptions([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      mentions
        .search(q)
        .then((people) => {
          if (!alive) return;
          setOptions(rankPeople(people, q));
          setActive(0);
        })
        .catch(() => alive && setOptions([]));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [mentions, start, q]);

  // The caret goes after an inserted mention once React has written the text.
  useLayoutEffect(() => {
    if (caretAfter.current == null || !field.current) return;
    field.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  }, [text]);

  const track = (el: HTMLTextAreaElement) => {
    if (!mentions) return;
    const m = el.selectionStart === el.selectionEnd ? mentionQuery(el.value, el.selectionStart) : null;
    setQuery((cur) => (cur?.start === m?.start && cur?.query === m?.query ? cur : m));
  };

  const pick = (p: Person) => {
    const el = field.current;
    if (!el || !query) return;
    const r = insertMention(text, query.start, el.selectionStart, p.name);
    picked.current.push(p);
    caretAfter.current = r.caret;
    setText(r.text);
    setQuery(null);
    el.focus();
  };

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(encodeMentions(text.trim(), picked.current));
      setText("");
      picked.current = [];
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (listOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
        return;
      }
      if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") {
        e.preventDefault();
        pick(options[active]);
        return;
      }
      if (e.key === "Escape") {
        // Closes the list only; the composer and the panel stay.
        e.preventDefault();
        e.stopPropagation();
        setQuery(null);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape" && (onCancel || !empty)) {
      // Handled here, so the dock does not close the panel and lose the draft.
      e.preventDefault();
      e.stopPropagation();
      if (onCancel) onCancel();
      // Out of the field but still in the panel, so the next Esc closes the panel.
      else e.currentTarget.form?.focus();
    }
  };

  return (
    <form
      className={cx("co-composer", className)}
      tabIndex={-1}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Textarea
        ref={field}
        id={id}
        aria-label={label}
        placeholder={placeholder ?? label}
        value={text}
        rows={rows}
        autoGrow
        maxRows={10}
        autoFocus={autoFocus}
        invalid={!!error}
        aria-autocomplete={mentions ? "list" : undefined}
        aria-expanded={mentions ? listOpen : undefined}
        aria-controls={listOpen ? listId : undefined}
        aria-activedescendant={listOpen ? `${listId}-${active}` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          track(e.target);
        }}
        onSelect={(e) => track(e.currentTarget)}
        onBlur={() => setQuery(null)}
        onKeyDown={onKeyDown}
      />
      {listOpen && (
        <ul className="co-mention-list" role="listbox" id={listId} aria-label={phrase("People to mention")}>
          {options.map((p, i) => {
            const note = mentions?.note?.(p) ?? null;
            return (
              <li
                key={p.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={cx("co-mention-option", i === active && "is-active")}
                // Keep the caret in the field: picking must not blur it first.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(p)}
              >
                <Avatar name={p.name} size={20} color={presenceColor(p.id)} />
                <span className="co-mention-name">{p.name}</span>
                {note ? <span className="co-mention-note">{note}</span> : p.email && <span className="co-mention-email">{p.email}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p className="co-error" role="alert">
          <CircleAlert size={14} aria-hidden="true" />
          {error}
        </p>
      )}
      <div className="co-composer-actions">
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {phrase("Cancel")}
          </Button>
        )}
        <Button type="submit" variant={submitVariant} size="sm" icon={submitIcon} loading={busy} disabled={!canSubmit} disabledReason={required ?? "Write something first"}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
