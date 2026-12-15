/**
 * What a feature is, in a word or two: the tree's type word, the hover card
 * and the Assistant's @ list all say it the same way
 * (docs/design/feature-icon-language.md).
 */
import type { Feature } from "../doc/types";
import type { FactParam } from "../ui/icons/featureClass";
import type { FeatureDef } from "./catalog";

/** The choice that refines a feature's glyph and class: a mate's type, an extrude's or boolean's operation. */
export function operationOf(f: Feature): string | undefined {
  const op = f.kind === "mate" ? f.params.type : f.params.operation;
  return op?.t === "choice" ? op.v : undefined;
}

/** What the feature is, in a word or two: "Hole", "Extrude cut", "Subtract", "Revolute mate". */
export function featureTypeWord(f: Feature, def: Pick<FeatureDef, "label"> | undefined): string {
  const label = def?.label ?? f.kind.replace(/_/g, " ");
  const op = operationOf(f);
  if (f.kind === "boolean" && op) return op[0].toUpperCase() + op.slice(1);
  if (f.kind === "mate" && op) return `${op[0].toUpperCase()}${op.slice(1).replace(/_/g, " ")} mate`;
  if (op === "remove") return `${label} cut`;
  if (op === "intersect") return `${label} intersect`;
  return label;
}

/** The type label adds nothing when the name already starts with it ("Hole 3"), and only noise. */
export function nameSaysType(name: string, type: string): boolean {
  const n = name.trim().toLowerCase();
  const t = type.toLowerCase();
  if (n === t || n.startsWith(`${t} `)) return true;
  // "Extrude 3" that became a cut still says what it is; "Mate 1" does not say "Revolute mate".
  const head = t.split(" ")[0];
  return head.length > 3 && n.startsWith(`${head} `) && /\d$/.test(n);
}

/** Catalogue defaults as FactParams, for parameters a feature never set (featureFacts). */
export const defaultsOf = (def: FeatureDef | undefined) => (key: string) => def?.params.find((p) => p.key === key)?.default as FactParam | undefined;
