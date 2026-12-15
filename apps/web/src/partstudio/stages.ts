/**
 * The feature list as progress (docs/design/IA.md section 3): what each
 * feature is for, what it builds on, and what a failure holds up. Everything
 * here is read from fields the document already has (kind, operation,
 * references, order) and from the last rebuild; nothing is stored, and the
 * rebuild order is never touched. A stage is a way of looking at the list.
 *
 * - `relationsOf`: who builds on whom, from the references in each feature.
 * - `stagesOf`: one stage per feature. A feature that shapes material has a
 *   stage of its own; one that only supports others (a sketch, a plane, a
 *   curve) takes the stage of the first feature that builds on it.
 * - `stageLayout`: the stages in a fixed order, each holding its features in
 *   rebuild order, with runs of small like steps gathered into one row.
 * - `troubleOf`: which failures are causes, which are consequences.
 */
import type { Feature } from "../doc/types";
import { featureClass } from "../ui/icons/featureClass";
import { operationOf } from "./featureType";
import type { Indexed } from "./folderLayout";
import { refsIn } from "./references";

// ---------------------------------------------------------------- relations

export interface Relations {
  /** Feature id → the features it builds on, in rebuild order. */
  uses: ReadonlyMap<string, readonly string[]>;
  /** Feature id → the features that build on it, in rebuild order. */
  usedBy: ReadonlyMap<string, readonly string[]>;
}

/** A ref names features inside it: "region:<sketch>:r1", "edge:<f>.side.a|<g>.end", "body:<f>". */
const REF_PARTS = /[:|.+,;#\s]+/;

export function relationsOf(features: readonly Feature[]): Relations {
  const index = new Map(features.map((f, i) => [f.id, i]));
  const uses = new Map<string, string[]>();
  const usedBy = new Map<string, string[]>();
  for (const f of features) {
    const found = new Set<string>();
    for (const ref of refsIn(f.params)) for (const part of ref.split(REF_PARTS)) if (part !== f.id && index.has(part)) found.add(part);
    const list = [...found].sort((a, b) => index.get(a)! - index.get(b)!);
    uses.set(f.id, list);
    for (const u of list) {
      const by = usedBy.get(u);
      if (by) by.push(f.id);
      else usedBy.set(u, [f.id]);
    }
  }
  for (const f of features) if (!usedBy.has(f.id)) usedBy.set(f.id, []);
  return { uses, usedBy };
}

// ---------------------------------------------------------------- stages

export type StageId = "base" | "add" | "cut" | "stiffen" | "finish" | "place" | "study" | "spare";

export interface StageInfo {
  id: StageId;
  label: string;
  /** What belongs here, for the header's tooltip. */
  hint: string;
}

/** In the order a part is usually made, which is the order the list shows them in. */
export const STAGES: readonly StageInfo[] = [
  { id: "base", label: "Base", hint: "Where each part starts: its first solid, or the file it came from." },
  { id: "add", label: "Additions", hint: "Material added to a part: bosses, walls, pattern copies." },
  { id: "cut", label: "Cuts", hint: "Material taken away: holes, pockets, slots, splits." },
  { id: "stiffen", label: "Stiffening", hint: "Ribs, gussets, end caps and welds." },
  { id: "finish", label: "Finishing", hint: "Changes to faces and edges that exist: fillets, chamfers, shells, drafts, threads." },
  { id: "place", label: "Placement", hint: "Mates that put one part against another." },
  { id: "study", label: "Study", hint: "Shape taken from a study: deformed faces and lattices." },
  { id: "spare", label: "Not used yet", hint: "Sketches, curves and planes that no feature builds on." },
];

const STAGE_INFO = new Map(STAGES.map((s) => [s.id, s]));
export const stageInfo = (id: StageId): StageInfo => STAGE_INFO.get(id)!;

/** Kinds that only carry others: their stage is their first user's. */
const SUPPORT = new Set(["sketch", "sketch3d", "helix", "composite_curve", "plane", "canvas"]);
const STIFFEN = new Set(["rib", "gusset", "end_cap", "weld_bead"]);
/** Kinds that bring a part of their own, whatever came before. */
const STARTS_A_PART = new Set(["import", "derived", "scad", "script", "sheet_metal", "frame"]);

export interface StageContext {
  relations: Relations;
  /** Ids of the parts the last rebuild made; a part's id is the feature that started it. Empty before a rebuild. */
  bodyIds?: ReadonlySet<string>;
}

/** The stage a feature has by its own nature, or null for one that only supports others. */
function ownStage(f: Feature, first: boolean, ctx: StageContext, byId: ReadonlyMap<string, Feature>, seen: Set<string>): StageId | null {
  if (SUPPORT.has(f.kind)) return null;
  if (f.kind === "mate") return "place";
  if (f.kind === "deform") return "study";
  if (STIFFEN.has(f.kind)) return "stiffen";
  const op = operationOf(f);
  const cls = featureClass(f.kind, op);
  if (cls === "pattern") {
    // A pattern, a mirror or a move belongs with what it repeats; copies of a whole part are additions.
    for (const id of ctx.relations.uses.get(f.id) ?? []) {
      const target = byId.get(id);
      if (!target || seen.has(id)) continue;
      seen.add(id);
      const s = ownStage(target, false, ctx, byId, seen);
      if (s) return s === "base" ? "add" : s;
    }
    return "add";
  }
  if (cls === "cut" || f.kind === "split") return "cut";
  if (cls === "modify" || f.kind === "decal") return "finish";
  // What is left adds material or brings a part in.
  if (op === "new" || STARTS_A_PART.has(f.kind) || ctx.bodyIds?.has(f.id) || first) return "base";
  return "add";
}

/** One stage for every feature. */
export function stagesOf(features: readonly Feature[], ctx: StageContext): Map<string, StageId> {
  const byId = new Map(features.map((f) => [f.id, f]));
  const out = new Map<string, StageId>();
  let shaped = false;
  for (const f of features) {
    const s = ownStage(f, !shaped, ctx, byId, new Set([f.id]));
    if (!s) continue;
    // The first feature that makes material starts the part, even when the document says "add".
    if (!shaped && (s === "base" || s === "add")) shaped = true;
    out.set(f.id, s);
  }
  // Supports take their first user's stage; later features first, so a plane under a sketch under a rib is settled in one pass.
  for (let i = features.length - 1; i >= 0; i--) {
    const f = features[i];
    if (out.has(f.id)) continue;
    const user = (ctx.relations.usedBy.get(f.id) ?? []).map((id) => out.get(id)).find((s): s is StageId => !!s && s !== "spare");
    out.set(f.id, user ?? "spare");
  }
  return out;
}

// ---------------------------------------------------------------- layout

/** What makes two neighbouring features "the same small step". */
function bundleKey(f: Feature): string | null {
  if (SUPPORT.has(f.kind)) return null;
  if (f.kind === "fillet" || f.kind === "chamfer") return "edges";
  const op = operationOf(f);
  return op ? `${f.kind}:${op}` : f.kind;
}

/** What a gathered run is called. */
export function bundleLabel(members: readonly Indexed[], typeWord: (f: Feature) => string): string {
  const f = members[0].f;
  if (f.kind === "fillet" || f.kind === "chamfer") return "Corner treatment";
  const word = typeWord(f);
  return /s$/.test(word) ? word : `${word}s`;
}

/** A run this long or longer is gathered into one row; two rows are quicker to read than to open. */
export const BUNDLE_MIN = 3;

export type StageItem = { type: "feature"; f: Feature; i: number } | { type: "bundle"; id: string; members: Indexed[] };

export interface StageGroup {
  id: StageId;
  info: StageInfo;
  /** Every feature of the stage, in rebuild order. */
  members: Indexed[];
  /** The rows: features, and runs of like steps gathered. */
  items: StageItem[];
}

/** The stages that have features, in stage order; rebuild order inside each. */
export function stageLayout(features: readonly Feature[], stages: ReadonlyMap<string, StageId>): StageGroup[] {
  const by = new Map<StageId, Indexed[]>();
  features.forEach((f, i) => {
    const s = stages.get(f.id) ?? "spare";
    const list = by.get(s);
    if (list) list.push({ f, i });
    else by.set(s, [{ f, i }]);
  });
  return STAGES.filter((s) => by.has(s.id)).map((info) => {
    const members = by.get(info.id)!;
    const items: StageItem[] = [];
    for (let at = 0; at < members.length; ) {
      const key = bundleKey(members[at].f);
      let end = at + 1;
      // Next to each other in the rebuild too: steps taken one after another are the ones with one purpose.
      while (key && end < members.length && bundleKey(members[end].f) === key && members[end].i === members[end - 1].i + 1) end++;
      if (key && end - at >= BUNDLE_MIN) items.push({ type: "bundle", id: members[at].f.id, members: members.slice(at, end) });
      else for (let k = at; k < end; k++) items.push({ type: "feature", ...members[k] });
      at = end;
    }
    return { id: info.id, info, members, items };
  });
}

/** Where the rollback bar is drawn among the rows that are showing. */
export type StageBarSpot = { at: "top" } | { at: "end" } | { at: "after"; key: string };

export const stageKey = (id: StageId) => `stage:${id}`;
export const bundleRowKey = (id: string) => `bundle:${id}`;

/**
 * The row the bar follows: the last feature that rebuilds, or the closed
 * bundle or stage that holds it. With stages the rows are not in rebuild
 * order, so the bar marks a row, and rows after it in the rebuild are greyed
 * wherever they are drawn (as with folders).
 */
export function stageBarSpot(groups: readonly StageGroup[], index: number, last: number, stageOpen: (id: StageId) => boolean, bundleOpen: (id: string) => boolean): StageBarSpot {
  if (index < 0) return { at: "top" };
  if (index >= last) return { at: "end" };
  for (const g of groups) {
    for (const it of g.items) {
      const holds = it.type === "feature" ? it.i === index : it.members.some((m) => m.i === index);
      if (!holds) continue;
      if (!stageOpen(g.id)) return { at: "after", key: stageKey(g.id) };
      if (it.type === "feature") return { at: "after", key: `feature:${it.f.id}` };
      return bundleOpen(it.id) ? { at: "after", key: `feature:${it.members.find((m) => m.i === index)!.f.id}` } : { at: "after", key: bundleRowKey(it.id) };
    }
  }
  return { at: "end" };
}

// ---------------------------------------------------------------- trouble

export interface Trouble {
  /** Failing features this one builds on, nearest cause first: it fails because they do. */
  blockedBy: string[];
  /** Features that fail because this one does, in rebuild order. Empty for a consequence. */
  blocks: string[];
}

/**
 * For every failing feature: is it a cause or a consequence? A feature that
 * builds (directly or through others) on a failing one is held up by it; the
 * failing features with nothing failing beneath them are the ones to fix.
 */
export function troubleOf(features: readonly Feature[], failing: (id: string) => boolean, rel: Relations): Map<string, Trouble> {
  const out = new Map<string, Trouble>();
  const roots = new Map<string, string[]>();
  // Rebuild order: everything a feature builds on has been settled before it.
  for (const f of features) {
    if (!failing(f.id)) continue;
    const causes = new Set<string>();
    for (const u of rel.uses.get(f.id) ?? []) {
      if (!failing(u)) continue;
      const deeper = roots.get(u) ?? [];
      for (const r of deeper.length ? deeper : [u]) causes.add(r);
    }
    roots.set(f.id, [...causes]);
    out.set(f.id, { blockedBy: [...causes], blocks: [] });
  }
  for (const [id, t] of out) for (const cause of t.blockedBy) out.get(cause)?.blocks.push(id);
  return out;
}

/** "Bracket", "Bracket and Gusset", "Bracket, Gusset and 2 more". */
export function nameList(names: readonly string[], max = 2): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

/**
 * The size that would work, when the kernel named one: "Nearest legal: 4.9 mm"
 * in a fillet's or shell's diagnosis (gc-features regen/diagnostics.rs).
 */
export function fixOf(message: string | undefined): string | null {
  const m = /Nearest legal:\s*([0-9.]+\s*[a-zµ°]+)/i.exec(message ?? "");
  if (m) return `Try ${m[1]} or less`;
  if (/no longer exists|reselect|not found|missing ref|dangling/i.test(message ?? "")) return "Pick its references again";
  return null;
}
