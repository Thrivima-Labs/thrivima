/**
 * An expression field that completes variable names (plan §4.6 item 14):
 * typing a letter lists the Component's variables that match, ↑/↓ move,
 * Enter or Tab takes one, Esc closes the list (a second Esc is the field's
 * own). A field whose value uses a variable carries a Σ marker that names it.
 *
 * It is the kit's NumberInput with an ARIA combobox list beside it, rendered
 * into <body> so a dialog's scroll box never clips it.
 */
import { phrase } from "../i18n";
import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { NumberInput, type NumberInputProps } from "../ui";
import { complete, completions, variablesIn, wordAt } from "./variables";
import "./exprInput.css";

export interface ExprInputProps extends NumberInputProps {
  /** Variable names and their expressions, for completion and the Σ marker. */
  variables: Record<string, string>;
  /** The Σ marker; off where the expression is the point of the cell (the Variables table). Default on. */
  marker?: boolean;
}

export const ExprInput = forwardRef<HTMLInputElement, ExprInputProps>(function ExprInput({ variables, marker = true, onKeyDown, onBlur, onChange, value, suffix, ...rest }, outer) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(outer, () => input.current!, []);
  const listId = `${useId().replace(/:/g, "")}-vars`;
  const names = useMemo(() => Object.keys(variables), [variables]);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(false);
  const text = String(value);
  const word = caret != null ? wordAt(text, caret) : null;
  const options = word && !closed && !rest.disabled && !rest.readOnly ? completions(names, word.prefix) : [];
  const open = options.length > 0;
  const used = marker ? variablesIn(text, names) : [];

  const take = (name: string) => {
    const el = input.current;
    const at = caret ?? text.length;
    const next = complete(text, at, name);
    onChange(next.text, null);
    setClosed(true);
    requestAnimationFrame(() => {
      el?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (open) {
      const k = e.key;
      if (k === "ArrowDown" || k === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (i + (k === "ArrowDown" ? 1 : options.length - 1)) % options.length);
        return;
      }
      if (k === "Enter" || k === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        take(options[Math.min(active, options.length - 1)]);
        return;
      }
      if (k === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setClosed(true);
        return;
      }
    }
    onKeyDown?.(e);
  };

  const track = () => {
    const el = input.current;
    if (el) setCaret(el.selectionStart);
  };

  return (
    <>
      <NumberInput
        ref={input}
        {...rest}
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${Math.min(active, options.length - 1)}` : undefined}
        suffix={
          used.length ? (
            <span className="ps-sigma" title={`Uses ${used.join(", ")}`}>
              <span aria-hidden="true">Σ</span>
              <span className="ui-sr-only">{phrase("uses the variable")}{used.length > 1 ? "s" : ""} {used.join(", ")}</span>
            </span>
          ) : (
            suffix
          )
        }
        onChange={(t, v) => {
          setClosed(false);
          setActive(0);
          onChange(t, v);
          requestAnimationFrame(track);
        }}
        onKeyDown={keyDown}
        onKeyUp={track}
        onClick={track}
        onFocus={(e) => {
          track();
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setCaret(null);
          setClosed(false);
          onBlur?.(e);
        }}
      />
      {open && <Options id={listId} anchor={input} options={options} active={Math.min(active, options.length - 1)} values={variables} onPick={take} onHover={setActive} />}
    </>
  );
});

function Options({ id, anchor, options, active, values, onPick, onHover }: {
  id: string;
  anchor: React.RefObject<HTMLInputElement | null>;
  options: string[];
  active: number;
  values: Record<string, string>;
  onPick(name: string): void;
  onHover(i: number): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  // Under the field's box (its frame, not the bare <input>), in page coordinates.
  useLayoutEffect(() => {
    const el = list.current;
    const box = anchor.current?.closest(".ui-input") ?? anchor.current;
    if (!el || !box) return;
    const place = () => {
      const r = box.getBoundingClientRect();
      el.style.left = `${Math.round(r.left)}px`;
      el.style.top = `${Math.round(r.bottom + 4)}px`;
      el.style.minWidth = `${Math.round(r.width)}px`;
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor]);
  return createPortal(
    <ul ref={list} id={id} className="ps-var-options" role="listbox" aria-label={phrase("Variables")}>
      {options.map((n, i) => (
        <li
          key={n}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === active}
          className={i === active ? "is-active" : undefined}
          // Keep focus in the field: the list is part of it.
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => onHover(i)}
          onClick={() => onPick(n)}
        >
          <span className="ps-var-option-name mono">{n}</span>
          <span className="ps-var-option-expr mono">{values[n]}</span>
        </li>
      ))}
    </ul>,
    document.body,
  );
}
