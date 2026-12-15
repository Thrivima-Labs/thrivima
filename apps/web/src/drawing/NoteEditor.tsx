/**
 * A note's text edited where it sits on the sheet (DT-8), in the font and size
 * the kernel draws it at this zoom. Enter places it, Shift+Enter starts a new
 * line, Esc cancels and leaving the field keeps what was typed. A new note is
 * only created once it has text, so cancelling leaves nothing behind.
 */
import { phrase } from "../i18n";
import { useEffect, useId, useRef, useState } from "react";
import { Kbd } from "../ui";
import type { P2 } from "./model";

/** Cap height to font size (Helvetica metrics, as crates/gc-drawing/src/font.rs). */
const CAP = 0.718;

export interface NoteEditorProps {
  /** The note's top-left corner on the sheet (mm, y up), as `Note.position`. */
  at: P2;
  text: string;
  /** Sheet height in mm, to flip y. */
  sheetHeight: number;
  /** CSS px per sheet mm at the current zoom. */
  pxPerMm: number;
  /** Text cap height in mm (the drawing's font height). */
  capHeight: number;
  fresh: boolean;
  onCommit: (text: string) => void;
  onCancel: () => void;
}

export function NoteEditor({ at, text, sheetHeight, pxPerMm, capHeight, fresh, onCommit, onCancel }: NoteEditorProps) {
  const [draft, setDraft] = useState(text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const hintId = useId();
  useEffect(() => {
    // After the click that opened it has finished moving focus.
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.select();
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const t = draft.replace(/\s+$/, "");
    if (keep && t.trim() && t !== text) onCommit(t);
    else onCancel();
  };
  const h = capHeight * pxPerMm;
  const font = h / CAP;
  const line = 1.6 * h;
  // Inter's first baseline sits about 1.31 cap heights below the line box's top
  // at this line height; the kernel puts it one cap height below `at`.
  const top = (sheetHeight - at[1]) * pxPerMm + h - 1.307 * h;
  const pad = Math.max(2, Math.round(h * 0.25));
  return (
    <div className="dt-note-edit" style={{ left: at[0] * pxPerMm - pad - 1, top: top - pad - 1 }}>
      <textarea
        ref={ref}
        className="dt-note-editor"
        aria-label={fresh ? "New note text" : "Note text"}
        aria-describedby={hintId}
        value={draft}
        placeholder={phrase("Note text")}
        spellCheck
        rows={Math.max(1, draft.split("\n").length)}
        style={{ fontSize: font, lineHeight: `${line}px`, padding: pad, minWidth: Math.max(80, 8 * font) }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(true)}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            finish(true);
          }
        }}
      />
      <p id={hintId} className="dt-note-hint">
        <Kbd shortcut="Enter" /> {fresh ? "places it" : "saves"} · <Kbd shortcut="Shift+Enter" /> new line · <Kbd shortcut="Escape" /> {phrase("cancels")}
      </p>
    </div>
  );
}
