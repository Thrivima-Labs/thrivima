/**
 * NumericKeypad (mobile pass): a compact on-screen keypad for typing values
 * on a touch phone, in the sketch's dimension editor and the feature
 * dialogs. Digits, operators, brackets and units go in at the caret; Enter
 * commits through the field's own key handler; "abc" hands over to the
 * system keyboard for variable names. The phone's own keyboard stays down
 * while the keypad is up (inputmode="none"), so the two never stack.
 *
 * Mount NumericKeypadHost once per page. It watches focus, so the fields
 * themselves change nothing; NumberInput already asks for a decimal keyboard.
 *
 * Nothing hides under a keyboard: the host publishes the height the keypad,
 * or the phone's own keyboard where the browser overlays it (iOS), covers as
 * --ui-kb-h with html[data-kb]; on phones mobile.css lifts the document and
 * its sheets above it, and the focused field scrolls into view.
 */
import { phrase } from "../../i18n";
import { Check, Delete, Keyboard } from "lucide-react";
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PHONE_QUERY } from "../lib/media";
import { cx } from "./cx";
import "./NumericKeypad.css";

/** Value fields that get the keypad: NumberInput (role spinbutton) in a dimension editor or a dialog over the canvas. */
export const KEYPAD_FIELDS = '.dim-editor input[role="spinbutton"], .feature-dialog input[role="spinbutton"], .ui-floating input[role="spinbutton"], input[data-keypad]';

type Key = { label: string; insert?: string; action?: "back" | "enter" | "abc"; wide?: boolean; name?: string };
const KEYS: Key[] = [
  { label: "7" }, { label: "8" }, { label: "9" }, { label: "+" }, { label: "-", name: "Minus" }, { label: "", action: "back", name: "Delete" },
  { label: "4" }, { label: "5" }, { label: "6" }, { label: "*", name: "Times" }, { label: "/", name: "Divided by" }, { label: "mm", insert: " mm" },
  { label: "1" }, { label: "2" }, { label: "3" }, { label: "(" }, { label: ")" }, { label: "in", insert: " in" },
  { label: "", action: "abc", name: "Letters (system keyboard)" }, { label: "0" }, { label: "." , name: "Point" }, { label: "=" }, { label: "deg", insert: " deg", name: "Degrees" }, { label: "", action: "enter", name: "Enter" },
];

const isPhoneTouch = () =>
  typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(PHONE_QUERY).matches && window.matchMedia("(pointer: coarse)").matches;

/** Inserts text at the caret the way typing does, so React's onChange sees it. */
export function insertAtCaret(input: HTMLInputElement, text: string): void {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.setRangeText(text, start, end, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Deletes the selection, or the character before the caret. */
export function backspace(input: HTMLInputElement): void {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  if (start === end && start === 0) return;
  input.setRangeText("", start === end ? start - 1 : start, end, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Publishes the larger of `covered` (the keypad) and what the system keyboard
 * covers of the layout viewport, as --ui-kb-h and html[data-kb]. Where the
 * browser resizes the layout for its keyboard (interactive-widget) the
 * keyboard part is 0. A pinch-zoomed page is not a keyboard.
 */
export function useKeyboardInset(covered: number): void {
  const [system, setSystem] = useState(0);
  useEffect(() => {
    const vv = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!vv) return;
    const on = () => {
      const inset = window.innerHeight - vv.height - vv.offsetTop;
      setSystem(vv.scale < 1.05 && inset > 80 ? Math.round(inset) : 0);
    };
    vv.addEventListener("resize", on);
    vv.addEventListener("scroll", on);
    on();
    return () => {
      vv.removeEventListener("resize", on);
      vv.removeEventListener("scroll", on);
    };
  }, []);
  const h = Math.max(covered, system);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (h > 0) {
      root.style.setProperty("--ui-kb-h", `${h}px`);
      root.setAttribute("data-kb", "");
    } else {
      root.style.removeProperty("--ui-kb-h");
      root.removeAttribute("data-kb");
    }
    return () => {
      root.style.removeProperty("--ui-kb-h");
      root.removeAttribute("data-kb");
    };
  }, [h]);
}

export function NumericKeypadHost() {
  const [field, setField] = useState<HTMLInputElement | null>(null);
  // Fields the user switched to letters keep the system keyboard until they lose focus.
  const letters = useRef(new WeakSet<HTMLInputElement>());
  // The field "abc" is refocusing: its blur is not the user leaving it.
  const switching = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const target = (t: EventTarget | null) => (t instanceof HTMLInputElement && t.matches(KEYPAD_FIELDS) ? t : null);
    // Before focus, so the phone never raises its own keyboard under the keypad.
    const onDown = (e: Event) => {
      const input = target(e.target);
      if (input && isPhoneTouch() && !letters.current.has(input)) input.inputMode = "none";
    };
    const onFocusIn = (e: FocusEvent) => {
      const input = target(e.target);
      if (!input || !isPhoneTouch() || letters.current.has(input)) return;
      input.inputMode = "none";
      setField(input);
    };
    const onFocusOut = (e: FocusEvent) => {
      const input = target(e.target);
      if (!input || switching.current === input) return;
      // Leaving the field for good: its decimal keyboard comes back for next time.
      if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest(".ui-keypad"))) {
        letters.current.delete(input);
        input.inputMode = "decimal";
        setField((f) => (f === input ? null : f));
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  // The keypad's height, for the inset; the field then scrolls into the room left above it.
  const [padH, setPadH] = useState(0);
  useLayoutEffect(() => {
    const el = field ? document.querySelector<HTMLElement>(".ui-keypad") : null;
    if (!el) {
      setPadH(0);
      return;
    }
    const measure = () => setPadH(Math.round(el.getBoundingClientRect().height));
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [field]);
  useKeyboardInset(padH);
  useEffect(() => {
    if (!field || !padH) return;
    const f = requestAnimationFrame(() => field.scrollIntoView?.({ block: "nearest" }));
    return () => cancelAnimationFrame(f);
  }, [field, padH]);

  // A field that leaves the page (the dialog closed) takes the keypad with it.
  useEffect(() => {
    if (!field) return;
    const t = window.setInterval(() => {
      if (!field.isConnected || document.activeElement !== field) setField(null);
    }, 250);
    return () => window.clearInterval(t);
  }, [field]);

  if (!field) return null;
  const press = (k: Key) => {
    if (k.action === "back") backspace(field);
    else if (k.action === "enter") {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      if (document.activeElement !== field || !field.isConnected) setField(null);
    } else if (k.action === "abc") {
      letters.current.add(field);
      field.inputMode = "text";
      setField(null);
      // A new focus raises the system keyboard with letters.
      switching.current = field;
      field.blur();
      field.focus();
      switching.current = null;
    } else insertAtCaret(field, k.insert ?? k.label);
  };
  // Keys never take focus: the caret stays in the field.
  const keep = (e: PointerEvent<HTMLButtonElement>) => e.preventDefault();
  return <NumericKeypad onKey={press} onPointerDownKey={keep} />;
}

export function NumericKeypad({ onKey, onPointerDownKey }: { onKey: (k: Key) => void; onPointerDownKey?: (e: PointerEvent<HTMLButtonElement>) => void }) {
  return (
    <div className="ui-keypad" role="group" aria-label={phrase("Number keypad")}>
      {KEYS.map((k, i) => {
        const Icon = k.action === "back" ? Delete : k.action === "enter" ? Check : k.action === "abc" ? Keyboard : null;
        return (
          <button
            key={i}
            type="button"
            tabIndex={-1}
            className={cx("ui-keypad-key", k.action && `is-${k.action}`, /^[0-9.]$/.test(k.label) && "is-digit")}
            aria-label={k.name ?? k.label}
            onPointerDown={onPointerDownKey}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKey(k)}
          >
            {Icon ? <Icon size={20} aria-hidden="true" /> : <span aria-hidden="true">{k.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
