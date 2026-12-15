/**
 * "Show geometry for this line" (UX-B): which lines of OpenSCAD code make
 * geometry, and the code with one of them marked as the root (`!`), which
 * makes the interpreter build that statement alone. Plain text rules, so a
 * line is judged the way a reader would at a glance.
 */

const NOT_GEOMETRY = new Set(["module", "function", "include", "use", "else", "echo", "assert", "return"]);

/**
 * Whether a line starts a statement that makes geometry: a module call such
 * as `cube(10);` or `translate([1, 0, 0]) sphere(2);`, or `for`, `if`,
 * `let` and `intersection_for`, possibly after modifiers (`#`, `%`, `*`).
 * Assignments, definitions, comments and closing braces do not.
 */
export function geometryLine(text: string): boolean {
  const t = text.replace(/^\s*[!#%*\s]*/, "");
  const m = t.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/);
  if (!m) return false;
  if (NOT_GEOMETRY.has(m[1])) return false;
  // `x = foo(1);` is an assignment, not a call.
  return !/^[A-Za-z_$][A-Za-z0-9_$]*\s*=/.test(t);
}

/**
 * The code with the statement on `line` (1-based) marked as the root (`!`),
 * or null when that line makes no geometry. Modifiers already on the line
 * stay; a root modifier is not added twice.
 */
export function isolateLine(source: string, line: number): string | null {
  const lines = source.split("\n");
  const text = lines[line - 1];
  if (text == null || !geometryLine(text)) return null;
  const at = text.search(/\S/);
  const rest = text.slice(at);
  lines[line - 1] = rest.startsWith("!") ? text : `${text.slice(0, at)}!${rest}`;
  return lines.join("\n");
}
