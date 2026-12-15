/**
 * The OpenSCAD console's messages as one list (DT-13): errors first, then
 * warnings, then echoes, each with the line of code it is about when the
 * interpreter knows it. The console filters this list by kind and by text.
 */

export type ConsoleKind = "error" | "warning" | "echo";
export type ConsoleFilter = "all" | ConsoleKind;

export interface ConsoleLine {
  kind: ConsoleKind;
  text: string;
  /** 1-based line of code, when known. */
  line: number | null;
}

export function consoleLines(r: {
  diagnostics: readonly { severity: string; message: string; line: number }[];
  warnings: readonly string[];
  echoes: readonly string[];
}): ConsoleLine[] {
  const diag = r.diagnostics.map((d): ConsoleLine => ({ kind: d.severity === "error" ? "error" : "warning", text: d.message, line: d.line > 0 ? d.line : null }));
  return [
    ...diag.filter((d) => d.kind === "error"),
    ...diag.filter((d) => d.kind === "warning"),
    ...r.warnings.map((w): ConsoleLine => ({ kind: "warning", text: w, line: lineIn(w) })),
    ...r.echoes.map((e): ConsoleLine => ({ kind: "echo", text: e, line: null })),
  ];
}

/** "… in file x, line 12" and similar: the line a geometry warning names, if any. */
function lineIn(text: string): number | null {
  const m = /\bline (\d+)\b/i.exec(text);
  return m ? Number(m[1]) : null;
}

export function countKinds(lines: readonly ConsoleLine[]): Record<ConsoleFilter, number> {
  const c = { all: lines.length, error: 0, warning: 0, echo: 0 };
  for (const l of lines) c[l.kind]++;
  return c;
}

/** The lines of one kind (or all) whose text holds `query`, ignoring case. */
export function filterConsole(lines: readonly ConsoleLine[], kind: ConsoleFilter, query: string): ConsoleLine[] {
  const q = query.trim().toLowerCase();
  return lines.filter((l) => (kind === "all" || l.kind === kind) && (!q || l.text.toLowerCase().includes(q)));
}

/** A line as the console prints it and the clipboard gets it: "ERROR: … (line 3)". */
export function consoleText(l: ConsoleLine): string {
  return `${l.kind.toUpperCase()}: ${l.text}${l.line ? ` (line ${l.line})` : ""}`;
}
