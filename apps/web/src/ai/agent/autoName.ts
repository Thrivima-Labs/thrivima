/**
 * Automatic naming for brand-new untitled documents and default-named
 * Components ("Component 1", "Part Studio 1", …) after the Assistant builds
 * in them, so tab strips and recent lists show e.g. "Bearing Housing" instead
 * of "Component 1" / "Untitled part".
 *
 * User-chosen names ALWAYS have strict priority: if a document or Component
 * tab does not have a default placeholder name, it is never overwritten.
 */
import type { Document } from "../../doc/types";
import { getActiveDocTitle } from "../../shell/docTitle";
import { nameFromPrompt } from "../../shell/home/make";
import { uniqueName } from "../../shell/tabs";

const UNTITLED_NAME = /^untitled(?:\s+(?:part|document|script|component|model|assembly|drawing))?(?:\s+\d+)?$/i;
const DEFAULT_COMPONENT_NAME = /^(?:(?:component|part\s*studio|part)(?:\s+\d+)?|untitled(?:\s+(?:part|document|component|model))?(?:\s+\d+)?)$/i;
const GENERIC_PART = /^(?:part|body|solid|component|extrude|revolve|sweep|loft|sketch|feature|shell|fillet|chamfer|hole|cut|pocket|box|cylinder|cube|object|unnamed|untitled)(?:\s*[-_#]?\s*\d+)?$/i;
const NON_DESCRIPTIVE_PROMPT = /^(?:(?:yes|yeah|yep|no|ok|okay|sure)[,\s]+)?(?:go ahead|continue|proceed|do it|try again|retry|fix it|fix|undo|redo|help|thanks|thank you|yes|yeah|yep|no|ok|okay|sure|go)[.!?\s]*$/i;
/** Incremental edit/dress-up prompts that shouldn't become a Component's name when no part name exists. */
const INCREMENTAL_EDIT_PROMPT = /^(?:please\s+)?(?:add|make|change|increase|decrease|reduce|resize|update|move|rotate|flip|mirror|delete|remove|fix|adjust|set|edit|modify|apply|put|fillet|chamfer|shell|draft|round|bevel)\s+(?:a\s+|an\s+|the\s+|all\s+|some\s+|more\s+|its\s+|this\s+|that\s+)?(?:(?:\d+(?:\.\d+)?\s*(?:mm|cm|m|in|deg|°)\s+)?)(?:fillets?|chamfers?|holes?|rounds?|edges?|faces?|radius|radii|thickness|height|width|depth|length|diameter|size|color|colour|material|tolerance|offset|draft|it|them|this|that)\b/i;

const MAX_LEN = 40;

/** True when a document still has one of the default untitled names. */
export function isUntitledDocName(name: string): boolean {
  const t = name.trim();
  return !t || UNTITLED_NAME.test(t);
}

/**
 * True ONLY when a Component tab still has an auto-generated placeholder name
 * (e.g. "Component 1", "Component 2", "Part Studio 1", "Untitled").
 * Any user-given name (e.g. "Motor Mount", "Box", "Chassis", "Component 1 copy") returns false.
 */
export function isDefaultComponentName(name: string): boolean {
  const t = name.trim();
  return !t || DEFAULT_COMPONENT_NAME.test(t);
}

/** True when a part body name is just a default placeholder like "Part 1" or "Body 2". */
export function isGenericPartName(name: string): boolean {
  const t = name.trim();
  return !t || GENERIC_PART.test(t);
}

function clampName(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_LEN) return clean;
  const cut = clean.slice(0, MAX_LEN - 1);
  const sp = cut.lastIndexOf(" ");
  const head = sp >= MAX_LEN / 2 ? cut.slice(0, sp) : cut;
  return `${head.replace(/[\s,;:.\-–—(]+$/, "")}…`;
}

/**
 * Pick a clean title from the built part names (when a single meaningful
 * non-generic part name exists) or from the user's build prompt.
 * Returns null if no meaningful title can be inferred.
 */
export function inferBuiltDocumentName(opts: { prompt: string; partNames?: readonly string[] }): string | null {
  const distinctParts = [...new Set((opts.partNames ?? []).map((n) => n.trim()).filter((n) => n && !isGenericPartName(n)))];
  if (distinctParts.length === 1) {
    const candidate = clampName(distinctParts[0]!);
    if (candidate && !isUntitledDocName(candidate) && !isDefaultComponentName(candidate)) return candidate;
  }
  const stripped = opts.prompt
    .replace(/@[A-Za-z0-9_.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || NON_DESCRIPTIVE_PROMPT.test(stripped)) return null;
  const fromPrompt = nameFromPrompt(stripped);
  if (!fromPrompt || isUntitledDocName(fromPrompt) || isDefaultComponentName(fromPrompt)) return null;
  return fromPrompt;
}

/**
 * Pick an intelligent Component tab name from the built part names (preferring
 * an AI/user-named part in that Component) or from a descriptive build prompt.
 * Avoids turning incremental edit commands ("add 2mm fillets to all edges") into tab names.
 */
export function inferBuiltComponentName(opts: {
  prompt: string;
  partNames?: readonly string[];
  existingTabNames?: readonly string[];
}): string | null {
  const distinctParts = [...new Set((opts.partNames ?? []).map((n) => n.trim()).filter((n) => n && !isGenericPartName(n)))];
  let candidate: string | null = null;
  if (distinctParts.length === 1) {
    const c = clampName(distinctParts[0]!);
    if (c && !isDefaultComponentName(c)) candidate = c;
  }
  if (!candidate) {
    const stripped = opts.prompt
      .replace(/@[A-Za-z0-9_.-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!stripped || NON_DESCRIPTIVE_PROMPT.test(stripped) || INCREMENTAL_EDIT_PROMPT.test(stripped)) return null;
    const fromPrompt = nameFromPrompt(stripped);
    if (!fromPrompt || isDefaultComponentName(fromPrompt)) return null;
    candidate = clampName(fromPrompt);
  }
  if (!candidate || isDefaultComponentName(candidate)) return null;
  return opts.existingTabNames?.length ? uniqueName(candidate, opts.existingTabNames) : candidate;
}

/**
 * Plan a `rename_tab` for a Component tab ONLY if:
 * - It is a non-library `part_studio` tab with at least one feature,
 * - It still has a default placeholder name (`isDefaultComponentName`) — user-given names are NEVER overwritten,
 * - A meaningful, unique name can be inferred from its named part(s) or the user's build prompt.
 */
export function planAutoNameComponent(
  doc: Document,
  tabId: string,
  opts: { prompt: string; partNames?: readonly string[] },
): { tab: string; name: string } | null {
  const tab = doc.tabs[tabId];
  if (!tab || tab.kind.type !== "part_studio") return null;
  if (tab.kind.collections?.library?.meta) return null;
  if (!isDefaultComponentName(tab.name)) return null;
  const featureCount = Object.keys(tab.kind.features ?? {}).length;
  if (featureCount === 0) return null;

  const partProps = Object.values((tab.kind.collections?.parts ?? {}) as Record<string, { name?: string }>)
    .map((p) => (typeof p?.name === "string" ? p.name.trim() : ""))
    .filter(Boolean);
  const allPartNames = [...(opts.partNames ?? []), ...partProps];
  const otherTabNames = Object.values(doc.tabs)
    .filter((t) => t.id !== tabId)
    .map((t) => t.name);

  const next = inferBuiltComponentName({
    prompt: opts.prompt,
    partNames: allPartNames,
    existingTabNames: otherTabNames,
  });
  if (!next || next === tab.name) return null;
  return { tab: tabId, name: next };
}

/**
 * Rename the open document if it still has an untitled placeholder name and
 * a meaningful name can be inferred from what the Assistant just built.
 */
export function maybeAutoNameDocument(
  docId: string | undefined,
  opts: { prompt: string; partNames?: readonly string[] },
): string | null {
  const active = getActiveDocTitle(docId);
  if (!active || !isUntitledDocName(active.getName())) return null;
  const next = inferBuiltDocumentName(opts);
  if (!next || isUntitledDocName(next)) return null;
  active.rename(next);
  return next;
}
