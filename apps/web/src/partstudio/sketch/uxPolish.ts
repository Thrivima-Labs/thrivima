/**
 * Sketching UX polish utilities:
 *  1. `allocateAutoDimName` — sequential `d1`, `d2`, ... auto-linked parameter names
 *  2. `HeadsUpDimController` — cursor-attached heads-up dimension HUD state machine
 *     (numeric/unit/expression entry, Tab cycling across width/height/radius/angle,
 *     Enter to lock & commit, Escape to cancel)
 *  3. `hitTestConstraintGlyph` — clickable constraint glyph hit-testing & action descriptors
 */

// ------------------------------------------------------------------ 1. Auto-named dimensions

export interface AllocateDimNameOptions {
  /** Prefix for generated dimension variable names (default `"d"`). */
  prefix?: string;
  /** When true, fills the lowest gap (`["d1", "d3"]` -> `"d2"`); default false (`"d4"`). */
  reuseGaps?: boolean;
}

/**
 * Allocates the next sequential parameter name (`d1`, `d2`, ...) for a sketch
 * dimension so every typed dimension can automatically bind to a named variable.
 */
export function allocateAutoDimName(
  existingNames: Iterable<string>,
  options: AllocateDimNameOptions = {},
): string {
  const prefix = options.prefix ?? "d";
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}(\\d+)$`, "i");
  const used = new Set<number>();
  let max = 0;

  for (const raw of existingNames) {
    const m = re.exec(raw.trim());
    if (!m) continue;
    const n = Number.parseInt(m[1], 10);
    if (Number.isInteger(n) && n > 0) {
      used.add(n);
      if (n > max) max = n;
    }
  }

  if (options.reuseGaps) {
    let candidate = 1;
    while (used.has(candidate)) candidate++;
    return `${prefix}${candidate}`;
  }
  return `${prefix}${max + 1}`;
}

// ------------------------------------------------------------------ 2. Heads-up cursor dimension HUD

export type HeadsUpFieldKind = "width" | "height" | "radius" | "diameter" | "angle" | "length" | "distance";

export interface HeadsUpFieldSpec {
  id: string;
  kind: HeadsUpFieldKind;
  label: string;
  unit?: string;
  initialValue: number;
  min?: number;
  max?: number;
}

export interface HeadsUpField {
  id: string;
  kind: HeadsUpFieldKind;
  label: string;
  unit: string;
  value: number;
  text: string;
  /** True once the user explicitly locked or typed a valid value for this field. */
  locked: boolean;
  /** True after the user has typed at least one character into the active field. */
  dirty: boolean;
  /** Preserved expression when the user typed a formula/variable (e.g. `"width / 2"`). */
  expr?: string;
  /** Auto-allocated dimension variable name (`d1`, `d2`, ...). */
  autoName?: string;
  min?: number;
  max?: number;
}

export interface HeadsUpDimState {
  active: boolean;
  cursor: { x: number; y: number };
  fields: HeadsUpField[];
  activeIndex: number;
  error: string | null;
}

export type HeadsUpKeyOutcome =
  | { action: "none"; state: HeadsUpDimState }
  | { action: "update"; state: HeadsUpDimState }
  | { action: "cycle"; state: HeadsUpDimState; activeField: HeadsUpField }
  | { action: "commit"; state: HeadsUpDimState; fields: HeadsUpField[] }
  | { action: "cancel"; state: HeadsUpDimState };

export interface HeadsUpDimOptions {
  /** Optional expression evaluator returning millimeters (for lengths) or degrees (for angles). */
  evaluate?: (text: string, kind: HeadsUpFieldKind) => number | null;
  /** Existing parameter names used to auto-allocate `d1`, `d2`, ... on lock/commit. */
  existingNames?: () => Iterable<string>;
}

const LENGTH_UNIT_TO_MM: Record<string, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  inch: 25.4,
  ft: 304.8,
};

const ANGLE_UNIT_TO_DEG: Record<string, number> = {
  deg: 1,
  "°": 1,
  rad: 180 / Math.PI,
};

/** Safe lightweight arithmetic expression evaluator (`+ - * / ( )`) for HUD numeric entry. */
function evalSimpleArithmetic(expr: string): number | null {
  const s = expr.trim();
  if (!s) return null;
  let i = 0;

  const skipWs = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    for (;;) {
      skipWs();
      if (s[i] === "+" || s[i] === "-") {
        const op = s[i++];
        const right = parseTerm();
        if (right === null) return null;
        left = op === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseUnary();
    if (left === null) return null;
    for (;;) {
      skipWs();
      if (s[i] === "*" || s[i] === "/") {
        const op = s[i++];
        const right = parseUnary();
        if (right === null) return null;
        if (op === "/") {
          if (right === 0) return null;
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number | null => {
    skipWs();
    if (s[i] === "+") {
      i++;
      return parseUnary();
    }
    if (s[i] === "-") {
      i++;
      const v = parseUnary();
      return v === null ? null : -v;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number | null => {
    skipWs();
    if (s[i] === "(") {
      i++;
      const inner = parseExpr();
      skipWs();
      if (inner === null || s[i] !== ")") return null;
      i++;
      return inner;
    }
    const start = i;
    let seenDot = false;
    while (i < s.length && (/[0-9]/.test(s[i]) || (s[i] === "." && !seenDot))) {
      if (s[i] === ".") seenDot = true;
      i++;
    }
    if (i === start) return null;
    const val = Number(s.slice(start, i));
    return Number.isFinite(val) ? val : null;
  };

  const out = parseExpr();
  skipWs();
  return out !== null && i === s.length ? out : null;
}

/** Parses a HUD numeric/unit/expression string into a numeric value (mm or deg). */
export function parseHeadsUpInput(
  rawText: string,
  kind: HeadsUpFieldKind,
  customEvaluate?: (text: string, kind: HeadsUpFieldKind) => number | null,
): { value: number; expr?: string } | null {
  const text = rawText.trim();
  if (!text) return null;

  const isAngle = kind === "angle";
  const unitMap = isAngle ? ANGLE_UNIT_TO_DEG : LENGTH_UNIT_TO_MM;
  const unitRe = isAngle ? /^(.+?)\s*(deg|rad|°)$/i : /^(.+?)\s*(mm|cm|m|in|inch|ft)$/i;

  let exprBody = text;
  let scale = 1;
  const m = unitRe.exec(text);
  if (m) {
    exprBody = m[1].trim();
    scale = unitMap[m[2].toLowerCase()] ?? 1;
  }

  const arith = evalSimpleArithmetic(exprBody);
  if (arith !== null && Number.isFinite(arith)) {
    const value = Math.round(arith * scale * 1e6) / 1e6;
    const isPlainNum = /^-?\d+(?:\.\d+)?$/.test(text);
    return isPlainNum ? { value } : { value, expr: text };
  }

  if (customEvaluate) {
    const evaluated = customEvaluate(text, kind);
    if (evaluated !== null && Number.isFinite(evaluated)) {
      return { value: Math.round(evaluated * 1e6) / 1e6, expr: text };
    }
  }
  return null;
}

const formatNum = (n: number): string => String(Math.round(n * 100) / 100);

export class HeadsUpDimController {
  private current: HeadsUpDimState = {
    active: false,
    cursor: { x: 0, y: 0 },
    fields: [],
    activeIndex: 0,
    error: null,
  };
  private readonly evaluate?: (text: string, kind: HeadsUpFieldKind) => number | null;
  private readonly existingNames?: () => Iterable<string>;
  private readonly allocatedInSession: string[] = [];

  constructor(options: HeadsUpDimOptions = {}) {
    this.evaluate = options.evaluate;
    this.existingNames = options.existingNames;
  }

  get state(): HeadsUpDimState {
    return {
      ...this.current,
      cursor: { ...this.current.cursor },
      fields: this.current.fields.map((f) => ({ ...f })),
    };
  }

  open(specs: readonly HeadsUpFieldSpec[], cursor: { x: number; y: number } = { x: 0, y: 0 }): HeadsUpDimState {
    this.allocatedInSession.length = 0;
    this.current = {
      active: specs.length > 0,
      cursor: { x: cursor.x, y: cursor.y },
      fields: specs.map((s) => ({
        id: s.id,
        kind: s.kind,
        label: s.label,
        unit: s.unit ?? (s.kind === "angle" ? "deg" : "mm"),
        value: s.initialValue,
        text: formatNum(s.initialValue),
        locked: false,
        dirty: false,
        min: s.min,
        max: s.max,
      })),
      activeIndex: 0,
      error: null,
    };
    return this.state;
  }

  moveCursor(x: number, y: number): void {
    this.current.cursor = { x, y };
  }

  /** Updates unlocked fields as the user drags the pointer, preserving any locked values. */
  updateLivePreview(values: Readonly<Record<string, number>>): HeadsUpDimState {
    if (!this.current.active) return this.state;
    for (const f of this.current.fields) {
      if (f.locked || f.dirty) continue;
      const next = values[f.id];
      if (typeof next === "number" && Number.isFinite(next)) {
        f.value = next;
        f.text = formatNum(next);
      }
    }
    return this.state;
  }

  private allocateNameFor(field: HeadsUpField): string {
    if (field.autoName) return field.autoName;
    const base = this.existingNames ? [...this.existingNames()] : [];
    const name = allocateAutoDimName([...base, ...this.allocatedInSession]);
    this.allocatedInSession.push(name);
    field.autoName = name;
    return name;
  }

  private validateAndLockActive(): boolean {
    const field = this.current.fields[this.current.activeIndex];
    if (!field) return false;
    const parsed = parseHeadsUpInput(field.text, field.kind, this.evaluate);
    if (!parsed) {
      this.current.error = `Invalid ${field.label.toLowerCase()} expression "${field.text}"`;
      return false;
    }
    if (field.min !== undefined && parsed.value < field.min) {
      this.current.error = `${field.label} must be >= ${field.min} ${field.unit}`;
      return false;
    }
    if (field.max !== undefined && parsed.value > field.max) {
      this.current.error = `${field.label} must be <= ${field.max} ${field.unit}`;
      return false;
    }
    field.value = parsed.value;
    field.expr = parsed.expr;
    field.locked = true;
    field.dirty = false;
    this.allocateNameFor(field);
    this.current.error = null;
    return true;
  }

  handleKey(key: string, modifiers: { shiftKey?: boolean } = {}): HeadsUpKeyOutcome {
    if (!this.current.active || this.current.fields.length === 0) {
      return { action: "none", state: this.state };
    }

    if (key === "Escape") {
      this.current = { ...this.current, active: false, error: null };
      return { action: "cancel", state: this.state };
    }

    const field = this.current.fields[this.current.activeIndex];

    if (key === "Tab") {
      if (field.dirty && !this.validateAndLockActive()) {
        return { action: "update", state: this.state };
      }
      const delta = modifiers.shiftKey ? -1 : 1;
      const len = this.current.fields.length;
      this.current.activeIndex = (this.current.activeIndex + delta + len) % len;
      this.current.error = null;
      const nextActive = this.current.fields[this.current.activeIndex];
      return { action: "cycle", state: this.state, activeField: { ...nextActive } };
    }

    if (key === "Enter") {
      if (!this.validateAndLockActive()) {
        return { action: "update", state: this.state };
      }
      // Assign auto-names to all fields on final commit
      for (const f of this.current.fields) {
        this.allocateNameFor(f);
      }
      const committed = this.current.fields.map((f) => ({ ...f }));
      this.current = { ...this.current, active: false, error: null };
      return { action: "commit", state: this.state, fields: committed };
    }

    if (key === "Backspace") {
      field.text = field.dirty ? field.text.slice(0, -1) : "";
      field.dirty = true;
      field.locked = false;
      this.current.error = null;
      return { action: "update", state: this.state };
    }

    // Printable single-character numeric, operator, unit, or variable token
    if (key.length === 1 && /^[0-9a-zA-Z._+\-*/()° ]$/.test(key)) {
      field.text = field.dirty ? field.text + key : key;
      field.dirty = true;
      field.locked = false;
      this.current.error = null;
      return { action: "update", state: this.state };
    }

    return { action: "none", state: this.state };
  }
}

// ------------------------------------------------------------------ 3. Clickable constraint glyphs

export interface ConstraintGlyph {
  id: string;
  /** Constraint kind (e.g. "horizontal", "perpendicular", "distance", "diameter"). */
  type: string;
  /** Screen-space X coordinate in pixels. */
  x: number;
  /** Screen-space Y coordinate in pixels. */
  y: number;
  /** Entity IDs bound by this constraint. */
  entityIds: readonly string[];
  /** True when a dimensional constraint is driven/reference rather than driving. */
  isReference?: boolean;
  label?: string;
}

export type ConstraintGlyphActionId = "inspect" | "toggle_reference" | "delete";

export interface ConstraintGlyphAction {
  id: ConstraintGlyphActionId;
  label: string;
  enabled: boolean;
  destructive?: boolean;
}

export interface ConstraintGlyphHit {
  glyph: ConstraintGlyph;
  distancePx: number;
  actions: ConstraintGlyphAction[];
}

const DIMENSIONAL_CONSTRAINT_TYPES = new Set([
  "distance",
  "h_distance",
  "v_distance",
  "horizontal_distance",
  "vertical_distance",
  "length",
  "radius",
  "diameter",
  "angle",
  "point_line_distance",
  "line_distance",
  "major_radius",
  "minor_radius",
]);

/**
 * Hit-tests screen-space sketch constraint glyphs within `radiusPx` of `cursor`
 * and returns the closest hit along with contextual popover actions (`inspect`,
 * `toggle_reference`, `delete`).
 */
export function hitTestConstraintGlyph(
  cursor: { x: number; y: number },
  glyphs: readonly ConstraintGlyph[],
  radiusPx = 12,
): ConstraintGlyphHit | null {
  const maxR = Math.max(0, radiusPx);
  let bestGlyph: ConstraintGlyph | null = null;
  let bestDist = Infinity;

  for (const glyph of glyphs) {
    const dist = Math.hypot(glyph.x - cursor.x, glyph.y - cursor.y);
    if (dist <= maxR && dist < bestDist) {
      bestDist = dist;
      bestGlyph = glyph;
    }
  }

  if (!bestGlyph) return null;

  const isDim = DIMENSIONAL_CONSTRAINT_TYPES.has(bestGlyph.type);
  const actions: ConstraintGlyphAction[] = [
    {
      id: "inspect",
      label: `Inspect ${bestGlyph.label ?? bestGlyph.type}`,
      enabled: true,
    },
    {
      id: "toggle_reference",
      label: bestGlyph.isReference ? "Make driving dimension" : "Make driven (reference)",
      enabled: isDim,
    },
    {
      id: "delete",
      label: `Delete ${bestGlyph.type}`,
      enabled: true,
      destructive: true,
    },
  ];

  return {
    glyph: bestGlyph,
    distancePx: Math.round(bestDist * 1000) / 1000,
    actions,
  };
}
