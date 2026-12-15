/**
 * Assembly variants (design in context, M2; ADR 0012): a named recipe that
 * says, per instance, which Component iteration and configuration it uses,
 * and whether it is suppressed. Switching applies the recipe to the instances
 * in one batch, so Undo restores the previous build exactly and everything
 * downstream (BOM, drawings, exports) reads plain instances.
 *
 * Another document's part (crossDoc.ts) also records the version it pins, so
 * a variant can hold a supplier part at two versions. This document's own
 * instances never carry a `version` key (that key is what marks a link), so
 * applying a recipe never adds one to them.
 */
import type { Op } from "../../../doc/types";
import { isLinked } from "../crossDoc";
import type { Instance } from "../model";

export const VARIANT_COLLECTION = "variants";
export const STATE_COLLECTION = "state";
const ACTIVE = "variant";

export interface VariantPart {
  tab: string;
  configuration?: string | null;
  /** Linked instances only: the version they pin (null: the other document's workspace). Absent otherwise. */
  version?: string | null;
  suppressed?: boolean;
}

export interface Variant {
  id: string;
  name: string;
  order: string;
  parts: Record<string, VariantPart>;
}

/** The part of an instance a variant records. */
export const recipeOf = (i: Instance): VariantPart => ({
  tab: i.source.tab,
  configuration: i.source.configuration ?? null,
  ...(isLinked(i.source) ? { version: i.source.version ?? null } : {}),
  suppressed: !!i.suppressed,
});

// Undefined (own part) and null (a link to the workspace) are different sources.
const versionKey = (v: string | null | undefined) => (v === undefined ? "" : v === null ? "\u0000ws" : v);
export const samePart = (a: VariantPart, b: VariantPart) =>
  a.tab === b.tab && (a.configuration ?? null) === (b.configuration ?? null) && versionKey(a.version) === versionKey(b.version) && !!a.suppressed === !!b.suppressed;

export function variantsOf(collections: Record<string, Record<string, unknown>> | undefined): Variant[] {
  const raw = (collections?.[VARIANT_COLLECTION] ?? {}) as Record<string, Variant>;
  return Object.values(raw)
    .filter((v) => v && typeof v.id === "string" && typeof v.name === "string" && !!v.parts)
    // Order keys compare by code point (fractional keys), not by locale.
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : 1));
}

export function activeVariantId(collections: Record<string, Record<string, unknown>> | undefined): string | null {
  const st = collections?.[STATE_COLLECTION]?.[ACTIVE] as { id?: unknown } | undefined;
  return typeof st?.id === "string" ? st.id : null;
}

/** Instances whose source or suppression differs from what `v` says. Instances the variant does not name keep what they have. */
export function differingInstances(v: Variant, instances: readonly Instance[]): Instance[] {
  return instances.filter((i) => {
    const p = v.parts[i.id];
    // Compared as applied, so a version recorded for a part that is not a link counts for nothing.
    return p != null && !samePart(recipeOf(withPart(i, p)), recipeOf(i));
  });
}

/** True when the assembly no longer matches its active variant (the dot on the chip). */
export const isModified = (v: Variant | null, instances: readonly Instance[]) => !!v && (differingInstances(v, instances).length > 0 || instances.some((i) => !(i.id in v.parts)));

/** A variant recording every instance as it is now. */
export function captureVariant(id: string, name: string, order: string, instances: readonly Instance[]): Variant {
  return { id, name, order, parts: Object.fromEntries(instances.map((i) => [i.id, recipeOf(i)])) };
}

/** An instance with `p` applied (the source keeps its document and part; only a link takes a version). */
export function withPart(i: Instance, p: VariantPart): Instance {
  const source: Instance["source"] = { ...i.source, tab: p.tab, configuration: p.configuration ?? null };
  if (isLinked(i.source) && p.version !== undefined) source.version = p.version;
  return { ...i, suppressed: !!p.suppressed, source };
}

/**
 * Ops that switch the assembly to `v`: a set_entry for each instance that
 * changes, then the active marker. One batch, so it undoes as one step.
 */
export function applyVariantOps(tab: string, v: Variant, instances: readonly Instance[]): Op[] {
  const ops: Op[] = differingInstances(v, instances).map((i) => ({ op: "set_entry", tab, collection: "instances", id: i.id, value: withPart(i, v.parts[i.id]) }));
  ops.push({ op: "set_entry", tab, collection: STATE_COLLECTION, id: ACTIVE, value: { id: v.id } });
  return ops;
}

export const setVariantOp = (tab: string, v: Variant): Op => ({ op: "set_entry", tab, collection: VARIANT_COLLECTION, id: v.id, value: v });
export const removeVariantOp = (tab: string, id: string): Op => ({ op: "set_entry", tab, collection: VARIANT_COLLECTION, id, value: null });
export const clearActiveOp = (tab: string): Op => ({ op: "set_entry", tab, collection: STATE_COLLECTION, id: ACTIVE, value: null });

/** Preview sources for comparing with `v` without writing anything (blink compare). */
export function previewOf(v: Variant, instances: readonly Instance[]): Record<string, VariantPart> {
  return Object.fromEntries(differingInstances(v, instances).map((i) => [i.id, v.parts[i.id]]));
}

/** "Bracket to B, Spacer suppressed": what a switch changes, in words. */
export function describeChanges(v: Variant, instances: readonly Instance[], labelOf: (p: VariantPart) => string, nameOf: (i: Instance) => string): string[] {
  return differingInstances(v, instances).map((i) => {
    const p = v.parts[i.id];
    if (p.suppressed && !i.suppressed) return `${nameOf(i)} suppressed`;
    if (!p.suppressed && i.suppressed) return `${nameOf(i)} back in, ${labelOf(p)}`;
    return `${nameOf(i)} to ${labelOf(p)}`;
  });
}
