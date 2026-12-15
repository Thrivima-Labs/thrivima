import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditorSelection, EditorState, Compartment } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleLineComment } from "@codemirror/commands";
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { setDiagnostics, lintGutter } from "@codemirror/lint";
import { tags as t } from "@lezer/highlight";
import type { Diagnostic } from "@graphicad/geometry";
import { openscad, scadCompletions } from "./scadLanguage";

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: "var(--syn-keyword)", fontWeight: "500" },
  { tag: t.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.string, color: "var(--syn-string)" },
  { tag: t.number, color: "var(--syn-number)" },
  { tag: t.atom, color: "var(--syn-number)" },
  { tag: t.typeName, color: "var(--syn-module)" },
  { tag: t.function(t.variableName), color: "var(--syn-function)" },
  { tag: t.special(t.variableName), color: "var(--syn-special)" },
  { tag: t.operator, color: "var(--syn-operator)" },
]);

interface Props {
  value: string;
  onChange: (v: string) => void;
  diagnostics: Diagnostic[];
  readOnly?: boolean;
  /**
   * A right-click (or Shift+F10, or the ContextMenu key) in the code, with the
   * line under the pointer or the cursor (UX-B). Shift+right-click keeps the
   * browser's own menu.
   */
  onContextMenu?: (e: { line: number; text: string; selection: string; at: { x: number; y: number } }) => void;
}

/** What the OpenSCAD tab asks of the editor: show a line, comment lines, copy and select. */
export interface ScadEditorHandle {
  revealLine(line: number): void;
  toggleComment(): void;
  selectAll(): void;
  selection(): string;
  focus(): void;
}

export const ScadEditor = forwardRef<ScadEditorHandle, Props>(function ScadEditor({ value, onChange, diagnostics, readOnly = false, onContextMenu }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const ro = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const menuRef = useRef(onContextMenu);
  menuRef.current = onContextMenu;

  useImperativeHandle(ref, () => ({
    revealLine(line: number) {
      const v = view.current;
      if (!v) return;
      const l = v.state.doc.line(Math.min(Math.max(line, 1), v.state.doc.lines));
      v.dispatch({ selection: EditorSelection.cursor(l.from), effects: EditorView.scrollIntoView(l.from, { y: "center" }) });
      v.focus();
    },
    toggleComment() {
      if (view.current) toggleLineComment(view.current);
    },
    selectAll() {
      const v = view.current;
      if (!v) return;
      v.dispatch({ selection: EditorSelection.single(0, v.state.doc.length) });
      v.focus();
    },
    selection() {
      const v = view.current;
      return v ? v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to) : "";
    },
    focus() {
      view.current?.focus();
    },
  }));

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightSelectionMatches(),
          autocompletion({ override: [scadCompletions] }),
          lintGutter(),
          openscad,
          syntaxHighlighting(highlight),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
          ro.current.of(EditorState.readOnly.of(readOnly)),
          // Long lines wrap: nothing runs off the right edge of a narrow code pane.
          EditorView.lineWrapping,
          EditorView.domEventHandlers({
            contextmenu(e, v) {
              if (!menuRef.current || e.shiftKey) return false;
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
              const line = v.state.doc.lineAt(pos);
              e.preventDefault();
              menuRef.current({ line: line.number, text: line.text, selection: v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to), at: { x: e.clientX, y: e.clientY } });
              return true;
            },
            keydown(e, v) {
              if (!menuRef.current || !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return false;
              const head = v.state.selection.main.head;
              const line = v.state.doc.lineAt(head);
              const c = v.coordsAtPos(head);
              e.preventDefault();
              menuRef.current({ line: line.number, text: line.text, selection: v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to), at: { x: Math.round(c?.left ?? 0), y: Math.round(c?.bottom ?? 0) } });
              return true;
            },
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
          EditorView.theme({ "&": { height: "100%" }, ".cm-scroller": { fontFamily: "var(--font-mono)" } }),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
  }, []);

  // External value changes (version restore, sample load).
  useEffect(() => {
    const v = view.current!;
    if (v.state.doc.toString() !== value) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    view.current!.dispatch({ effects: ro.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useEffect(() => {
    const v = view.current!;
    const doc = v.state.doc;
    const ds = diagnostics.map((d) => {
      const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
      const from = Math.min(line.from + Math.max(d.col - 1, 0), line.to);
      return { from, to: Math.max(from, Math.min(line.to, from + 1)), severity: d.severity, message: d.message };
    });
    v.dispatch(setDiagnostics(v.state, ds));
  }, [diagnostics]);

  return <div ref={host} className="editor" />;
});
