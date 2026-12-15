/**
 * Feature dialog drafts (plan §2.6, D-10). A dialog edits a draft; nothing
 * reaches the document until Done, which commits `commitOp`: one op, so one
 * history entry, and collaborators see nothing before it (PS-2). While the
 * user works, `previewOps` regenerate the draft on the server without saving.
 *
 * Pure functions: expressions are evaluated through the `Evaluate` passed in
 * (gc-core's evaluator in the app), so the rules are unit-tested in Node.
 */
import type { Feature, Op, ParamValue } from "../doc/types";
import { isVisible, type FeatureDef, type ParamSpec } from "./catalog";
import { missingRefs } from "./references";

export interface Draft {
  /** The feature's id; for a new feature, the id it will be added with. */
  id: string;
  kind: string;
  isNew: boolean;
  name: string;
  /** Order key: where a new feature goes, or the edited feature's own. */
  order: string;
  params: Record<string, ParamValue>;
  /** The name when the dialog opened, kept if the name field is cleared. */
  baseName: string;
}

export function newDraft(def: FeatureDef, at: { id: string; name: string; order: string }, prefill: Record<string, ParamValue> = {}): Draft {
  const params: Record<string, ParamValue> = {};
  for (const p of def.params) params[p.key] = p.default;
  return { id: at.id, kind: def.kind, isNew: true, name: at.name, order: at.order, params: { ...params, ...prefill }, baseName: at.name };
}

export function editDraft(f: Feature): Draft {
  return { id: f.id, kind: f.kind, isNew: false, name: f.name, order: f.order, params: { ...f.params }, baseName: f.name };
}

const finalName = (d: Draft) => d.name.trim() || d.baseName;

/** The feature the draft would add. */
export function draftFeature(d: Draft): Feature {
  return { id: d.id, name: finalName(d), order: d.order, kind: d.kind, params: d.params, suppressed: false };
}

const same = (a: ParamValue | undefined, b: ParamValue | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Parameters whose draft value differs from the feature in the document. */
export function changedKeys(d: Draft, current: Feature | undefined): string[] {
  if (!current) return Object.keys(d.params);
  return Object.keys(d.params).filter((k) => !same(d.params[k], current.params[k]));
}

/** True when Done would change something (Cancel can then just close). */
export function isDirty(d: Draft, current: Feature | undefined): boolean {
  return d.isNew || changedKeys(d, current).length > 0 || finalName(d) !== current?.name;
}

/**
 * Does cancelling this draft lose something the user entered? Esc anywhere in
 * a dialog cancels it, including Esc pressed on a selection field the user
 * took for an open list (QA THR-004), so such a cancel offers Restore. `start`
 * is `[params, name]` as JSON when the dialog opened; a draft still at its
 * start, or one that would change nothing, has nothing to restore.
 */
export function losesInput(d: Draft, start: string, current: Feature | undefined): boolean {
  return JSON.stringify([d.params, d.name]) !== start && isDirty(d, current);
}

/**
 * The single op Done commits, or null when nothing changed: a new feature is
 * one `add_feature` with its final parameters; an edit is one `batch` of
 * `set_param` (plus the rename, if any) against the feature as it stands now.
 */
export function commitOp(d: Draft, tab: string, current: Feature | undefined): Op | null {
  if (d.isNew) return { op: "add_feature", tab, feature: draftFeature(d) };
  if (!current) return null;
  const ops: Op[] = changedKeys(d, current).map((key) => ({ op: "set_param", tab, feature: d.id, key, value: d.params[key] }));
  if (finalName(d) !== current.name) ops.push({ op: "rename_feature", tab, feature: d.id, name: finalName(d) });
  return ops.length ? { op: "batch", ops } : null;
}

/** Ops that show the draft in a preview regeneration; empty when it equals the document. */
export function previewOps(d: Draft, tab: string, current: Feature | undefined): Op[] {
  if (d.isNew) return [{ op: "add_feature", tab, feature: draftFeature(d) }];
  if (!current) return [];
  return changedKeys(d, current).map((key) => ({ op: "set_param", tab, feature: d.id, key, value: d.params[key] }));
}

/** gc-core's expression evaluator, or a stand-in in tests. */
export type Evaluate = (text: string) => { value?: number | null; error?: string; dim?: string };

// gc-core units (crates/gc-core/src/units.rs). "m" is a whole unit and the start of "mm".
const UNITS = ["mm", "cm", "m", "um", "in", "ft", "deg", "rad"];

const isExprSpec = (s: ParamSpec) => s.kind.type === "length" || s.kind.type === "angle" || s.kind.type === "scalar" || s.kind.type === "count";

/**
 * True while an expression is still being typed, so it is not previewed
 * (plan §2.6): it does not evaluate (an unknown variable, a trailing
 * operator), or it ends in a unit that starts a longer one, as "4.5 m" does
 * on its way to "4.5 mm". Done still accepts "4.5 m": that is 4.5 metres.
 */
export function isIncompleteExpr(text: string, evaluate: Evaluate): boolean {
  const t = text.trim();
  if (!t) return true;
  if (t === "auto") return false;
  if (/[-+*/^%(,.<>=!&|]$/.test(t)) return true;
  const unit = /(?:\d|\))\s*([A-Za-z_]\w*)$/.exec(t)?.[1];
  if (unit && UNITS.some((u) => u !== unit && u.startsWith(unit))) return true;
  const r = evaluate(t);
  return !!r.error || r.value == null;
}

/**
 * Angle fields read "30°" (plan §2.5: value and unit together, "0°") while
 * the document keeps gc-core's "30 deg": its expressions have no "°"
 * (crates/gc-core/src/units.rs). Only the canonical "<number> deg" is shown
 * with the mark, so `angleStored(angleShown(s))` gives `s` back exactly.
 */
export const angleShown = (stored: string): string => stored.replace(/(\d|\.) deg\b/g, "$1°");
export const angleStored = (shown: string): string => shown.replace(/(\d|\.)\s*°/g, "$1 deg");

/** The expression text of a parameter, or null when it is not an expression. */
export const exprText = (v: ParamValue | undefined): string | null => (v?.t === "expr" ? v.v : null);

const visibleSpecs = (def: FeatureDef, params: Record<string, ParamValue>) =>
  def.params.filter((s) => s.kind.type !== "data" && isVisible(s, params, def));

/**
 * Fewest refs a field needs. A thin wall may come from open curves alone
 * (gc-features regen/thin.rs), so its regions may then be empty.
 */
function minRefs(s: ParamSpec, def: FeatureDef, params: Record<string, ParamValue>): number {
  if (s.kind.type !== "refs") return 0;
  if (s.key === "profiles") {
    const curves = def.params.find((p) => p.key === "thin_curves");
    const v = params.thin_curves;
    if (curves && isVisible(curves, params, def) && v?.t === "refs" && v.v.length > 0) return 0;
  }
  return s.kind.min;
}

/**
 * Why the draft cannot be previewed yet, or null when it can: a field still
 * being typed, or a selection the feature cannot do without.
 */
export function previewBlocker(def: FeatureDef, params: Record<string, ParamValue>, evaluate: Evaluate): string | null {
  for (const s of visibleSpecs(def, params)) {
    const v = params[s.key] ?? s.default;
    if (isExprSpec(s)) {
      const text = exprText(v);
      if (text != null && isIncompleteExpr(text, evaluate)) return `${s.label} is incomplete`;
    } else if (s.kind.type === "refs") {
      const n = v?.t === "refs" ? v.v.length : 0;
      if (n < minRefs(s, def, params)) return `${s.label} is empty`;
    }
  }
  const pair = unionPair(def, params);
  if (pair) return pair;
  return null;
}

/**
 * Feature kinds in the catalog that the kernel does not build yet: their
 * commands are off and Done stays off, with this reason (QA THR-007).
 */
const NOT_IN_KERNEL: Record<string, string> = {};
export const notInKernel = (kind: string): string | null => NOT_IN_KERNEL[kind] ?? null;

/**
 * Union takes its tools from the targets after the first (regen.rs), so its
 * Tools field is hidden and one target leaves nothing to unite: the kernel's
 * "select tool parts" names a field the dialog does not show (QA THR-006).
 */
function unionPair(def: FeatureDef, params: Record<string, ParamValue>): string | null {
  if (def.kind !== "boolean") return null;
  const op = params.operation ?? def.params.find((p) => p.key === "operation")?.default;
  if ((op?.t === "choice" ? op.v : null) !== "union") return null;
  const t = params.targets;
  const n = t?.t === "refs" ? t.v.length : 0;
  return n === 1 ? "Union joins two or more parts: pick another target." : null;
}

/**
 * Field errors that stop Done, keyed by parameter. The dialog shows them only
 * after Done was tried (plan §2.5 RefField: neutral until then).
 */
export function validateDraft(def: FeatureDef, params: Record<string, ParamValue>, evaluate: Evaluate): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const s of visibleSpecs(def, params)) {
    const v = params[s.key] ?? s.default;
    if (isExprSpec(s)) {
      const text = exprText(v);
      if (text == null) continue;
      if (!text.trim()) errors[s.key] = "Enter a value.";
      else if (text.trim() !== "auto") {
        const r = evaluate(text);
        if (r.error) errors[s.key] = sentence(r.error);
        else if (wrongDim(s.kind.type, r.dim)) errors[s.key] = `Expected ${s.kind.type === "angle" ? "an angle" : "a length"}, got ${r.dim}.`;
      }
    } else if (s.kind.type === "refs") {
      const n = v?.t === "refs" ? v.v.length : 0;
      if (n < minRefs(s, def, params)) errors[s.key] = missingRefs(s.kind.select, s.kind.min, s.kind.max);
    }
  }
  const pair = unionPair(def, params);
  if (pair && !errors.targets) errors.targets = pair;
  return errors;
}

/**
 * A length or angle field whose expression comes to another dimension: the
 * server refuses it ("50 / 3mm" is a length^-1), so Done must too. A bare
 * number is fine: the field gives it its unit.
 */
function wrongDim(kind: string, dim: string | undefined): boolean {
  if (!dim || dim === "scalar") return false;
  return (kind === "length" && dim !== "length") || (kind === "angle" && dim !== "angle");
}

/** gc-core messages are lower-case fragments ("unknown variable `w`"); fields show sentences. */
export function sentence(msg: string): string {
  const t = msg.trim().replace(/`/g, "\"");
  if (!t) return t;
  const s = t[0].toUpperCase() + t.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/**
 * A feature's rebuild message for people: the kernel's exception class name
 * ("OCCT Standard_Failure: …") says nothing to them (plan §2.6 copy rules).
 */
export function statusMessage(msg: string): string {
  return sentence(msg.replace(/^\s*OCCT\s+\w+:\s*/i, ""));
}

