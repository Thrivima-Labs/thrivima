/**
 * Automatic naming for brand-new untitled documents after the Assistant builds
 * a part or script in them, so recent lists show e.g. "Mounting bracket"
 * instead of "Untitled part". Never touches documents the user already named.
 */
import { getActiveDocTitle } from "../../shell/docTitle";
import { nameFromPrompt } from "../../shell/home/make";

const UNTITLED_NAME = /^untitled(?:\s+(?:part|document|script|component|model|assembly|drawing))?(?:\s+\d+)?$/i;
const GENERIC_PART = /^(?:part|body|solid|component|extrude|revolve|sweep|loft|sketch|feature|shell|fillet|chamfer|hole|cut|pocket|box|cylinder|cube|object|unnamed|untitled)(?:\s*[-_#]?\s*\d+)?$/i;
const NON_DESCRIPTIVE_PROMPT = /^(?:(?:yes|yeah|yep|no|ok|okay|sure)[,\s]+)?(?:go ahead|continue|proceed|do it|try again|retry|fix it|fix|undo|redo|help|thanks|thank you|yes|yeah|yep|no|ok|okay|sure|go)[.!?\s]*$/i;

const MAX_LEN = 40;

/** True when a document still has one of the default untitled names. */
export function isUntitledDocName(name: string): boolean {
  const t = name.trim();
  return !t || UNTITLED_NAME.test(t);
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
 * Pick a clean document title from the built part names (when a single
 * meaningful non-generic part name exists) or from the user's build prompt.
 * Returns null if no meaningful title can be inferred.
 */
export function inferBuiltDocumentName(opts: { prompt: string; partNames?: readonly string[] }): string | null {
  const distinctParts = [...new Set((opts.partNames ?? []).map((n) => n.trim()).filter((n) => n && !isGenericPartName(n)))];
  if (distinctParts.length === 1) {
    const candidate = clampName(distinctParts[0]!);
    if (candidate && !isUntitledDocName(candidate)) return candidate;
  }
  const stripped = opts.prompt
    .replace(/@[A-Za-z0-9_.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || NON_DESCRIPTIVE_PROMPT.test(stripped)) return null;
  const fromPrompt = nameFromPrompt(stripped);
  if (!fromPrompt || isUntitledDocName(fromPrompt)) return null;
  return fromPrompt;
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
