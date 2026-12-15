/**
 * Suggestions, tier 1 (addendum UX-C): deterministic, instant and local. They
 * come from the selection and the state of the design and name commands from
 * the registry (commands.ts), so context menus, the selection mini-toolbar
 * and the "Next step" chip all offer the same thing. Never modal: callers
 * show them in places the user can ignore.
 *
 * The rules stay here, in one place; `withSuggestions` hands them to the C4
 * registry as each command's `suggest(ctx)` (S0's UX-C mechanism), so the
 * palette, `getSuggestions` and agents see the same suggestions as the menus.
 */
import type { Feature } from "../doc/types";
import type { Command, CommandContext, Suggestion as KitSuggestion } from "../ui";
import { needsKernel, type StudioApi } from "./commands";
import { locate } from "./measure";

export interface Suggestion {
  /** A command id (commands.ts). */
  id: string;
  args?: unknown;
  /** Overrides the command's label ("Extrude Sketch 1"). */
  label?: string;
  /** 0 to 1; higher first. */
  score: number;
}

export interface SuggestContext {
  api: StudioApi;
  /** What the suggestion is about: the selection, or a context menu's object. */
  refs: readonly string[];
  /** Region refs of a sketch the user just finished, with its name. */
  finished?: { id: string; name: string; regions: string[] } | null;
}

const isFace = (r: string) => r.startsWith("face:");
const isEdge = (r: string) => r.startsWith("edge:");
const isBody = (r: string) => r.startsWith("body:");

/** The best few commands for the context, highest score first; at most `limit`. */
export function suggest(ctx: SuggestContext, limit = 3): Suggestion[] {
  const { api, refs } = ctx;
  const out: Suggestion[] = [];
  const can = (kind: string) => !api.local || !needsKernel(kind);
  const feature = (kind: string, params: Record<string, string[]>, score: number, label?: string) => {
    if (can(kind)) out.push({ id: `feature.${kind}`, args: { params }, score, label });
  };

  if (!api.features.length && !refs.length) {
    out.push({ id: "sketch.on.top", label: "Start your part: Sketch on Top", score: 1 });
    out.push({ id: "sketch.on.front", score: 0.6 }, { id: "sketch.on.right", score: 0.5 });
  }

  if (ctx.finished?.regions.length && !refs.length) {
    feature("extrude", { profiles: ctx.finished.regions }, 0.95, `Extrude ${ctx.finished.name}`);
    feature("revolve", { profiles: ctx.finished.regions }, 0.6, `Revolve ${ctx.finished.name}`);
  }

  const faces = refs.filter(isFace);
  const edges = refs.filter(isEdge);
  const bodies = refs.filter(isBody);
  const features = refs.filter((r) => r.startsWith("feature:")).map((r) => api.features.find((f) => f.id === r.slice(8))).filter((f): f is Feature => !!f);
  const plane = refs.length === 1 && refs[0].startsWith("plane:") ? refs[0] : null;

  if (plane) out.push({ id: "sketch.onSelection", args: { ref: plane }, label: `Sketch on ${api.describe(plane)}`, score: 0.95 });

  if (faces.length === 1 && refs.length === 1) {
    const info = locate(faces[0], api.bodies)?.face;
    const type = info?.type ?? "";
    if (type.startsWith("plan")) {
      out.push({ id: "sketch.onSelection", args: { ref: faces[0] }, score: 0.9 });
      feature("extrude", { profiles: faces }, 0.7);
      feature("shell", { faces }, 0.5);
    } else if (type.startsWith("cyl")) {
      if (can("plane")) out.push({ id: "feature.tangent_plane", args: { params: { face: faces } }, score: 0.78, label: "Tangent plane" });
      feature("thread", { face: faces }, 0.7, "Cosmetic thread");
      feature("fillet", { edges: faces }, 0.4, "Fillet its edges");
    } else if (type && !type.startsWith("plan")) {
      if (can("plane")) out.push({ id: "feature.tangent_plane", args: { params: { face: faces } }, score: 0.78, label: "Tangent plane" });
      feature("fillet", { edges: faces }, 0.4, "Fillet its edges");
    }
  }
  if (edges.length && edges.length + faces.length === refs.length) {
    feature("fillet", { edges: refs.slice() }, 0.9);
    feature("chamfer", { edges: refs.slice() }, 0.7);
  } else if (faces.length > 1 && faces.length === refs.length) {
    feature("fillet", { edges: faces }, 0.6, "Fillet their edges");
    feature("shell", { faces }, 0.5, "Shell, removing these faces");
  }

  if (bodies.length && bodies.length === refs.length) {
    feature("mirror", { targets: bodies }, 0.7);
    feature("linear_pattern", { targets: bodies }, 0.6);
    feature("transform", { bodies }, 0.5, "Move or copy");
    if (bodies.length === 1) out.push({ id: "part.rename", args: { part: bodies[0] }, score: 0.4 });
  }

  if (features.length && features.length === refs.length) {
    for (const f of features) {
      const st = api.status[f.id];
      if (st?.status === "error") out.push({ id: "feature.edit", args: { feature: f.id }, label: `Edit ${f.name}: ${shortReason(st.message)}`, score: 1 });
    }
    if (features.length === 1 && features[0].kind === "sketch") {
      out.push({ id: "feature.edit", args: { feature: features[0].id }, label: "Edit sketch", score: 0.75 });
    } else if (features.every((f) => f.kind !== "sketch")) {
      feature("mirror", { targets: features.map((f) => `feature:${f.id}`) }, 0.5, "Mirror features");
      feature("linear_pattern", { targets: features.map((f) => `feature:${f.id}`) }, 0.45, "Pattern features");
    }
  }

  // The first failing feature, when nothing more specific applies (the "Next step" chip).
  if (!refs.length) {
    const failing = api.features.find((f) => api.status[f.id]?.status === "error");
    if (failing) out.push({ id: "feature.edit", args: { feature: failing.id }, label: `Fix ${failing.name}: ${shortReason(api.status[failing.id]?.message)}`, score: 0.98 });
  }

  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((s) => {
      const key = s.id + JSON.stringify(s.args ?? null);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/**
 * What a rebuild failure means, in words people use (plan §2.6 copy rules;
 * usability critic: "error copy is raw"): `short` for a row or a chip, `full`
 * for a tooltip or the dialog. Kernel phrasings we know get a plain sentence
 * and a next step; anything else is tidied, never shown raw.
 */
export function plainError(msg: string | undefined, describe?: (ref: string) => string): { short: string; full: string } {
  const raw = (msg ?? "").replace(/^\s*OCCT\s+\w+:\s*/i, "").replace(/^\s*operation failed:\s*/i, "").trim();
  // Shell and fillet failures already name the faces or edges, the cause and the size that works
  // (gc-features regen/diagnostics.rs): the dialog shows them whole, in names people read; the row keeps the short words.
  const diagnosed = /^(Shell|Fillet) failed at \d/.exec(raw);
  if (diagnosed) return { short: diagnosed[1] === "Shell" ? "can't keep this wall" : "too big for these edges", full: readableDiagnosis(raw, describe) };
  const known: [RegExp, string, string][] = [
    [/chamfer failed/i, "too big for these edges", "The chamfer is bigger than these edges allow. Try a smaller distance or fewer edges."],
    [/fillet failed|blend failed/i, "too big for these edges", "The fillet is bigger than these edges allow. Try a smaller radius or fewer edges."],
    [/shell failed|thick(en)?ing failed|offset failed/i, "can't keep this wall", "The wall thickness doesn't fit this shape. Try a thinner wall or other faces."],
    [/draft failed/i, "can't taper these faces", "These faces can't be tapered by this angle. Try a smaller angle."],
    [/no longer exists|not found|missing ref|unknown ref|dangling/i, "a reference is gone", "Something it was built on is gone. Edit it and pick its references again."],
    [/nothing to|empty (profile|selection)|no (profiles|regions|faces|edges)/i, "nothing picked", "It has nothing to work on. Edit it and pick what it should use."],
    [/self.?intersect/i, "the shape crosses itself", "The result would cross itself. Change the sizes so it doesn't."],
  ];
  for (const [re, short, full] of known) if (re.test(raw)) return { short, full };
  const tidy = raw.replace(/\s*\(.*$/, "").trim() || "it doesn't rebuild";
  const short = tidy.length > 40 ? `${tidy.slice(0, 39)}…` : tidy;
  const full = tidy.charAt(0).toUpperCase() + tidy.slice(1);
  return { short: short.charAt(0).toLowerCase() + short.slice(1), full: /[.!?]$/.test(full) ? full : `${full}.` };
}

/** A ref a shell or fillet diagnosis names in backticks (gc-features regen/diagnostics.rs). */
const NAMED_REF = /`((face|edge|vertex):[^`]+)`/g;
const NOUN: Record<string, string> = { face: "a face", edge: "an edge", vertex: "a vertex" };

/**
 * A diagnosis as the dialog shows it (QA THR-005). The kernel names faces and
 * edges by persistent ref (`face:fmw…end|fm…`), which people cannot read and
 * which, as one unbreakable word, pushed the message out of the dialog; here
 * they become the names the selection chips use. gc-occt's list of the repairs
 * it also tried ("Also tried complete intersection mode (the same) and
 * ShapeFix + SameParameter on the input (the same)") is left out. Agents still
 * read the whole message from the feature's status.
 */
export function readableDiagnosis(text: string, describe?: (ref: string) => string): string {
  const out = withoutRepairs(text);
  if (!describe) return out;
  return out.replace(NAMED_REF, (_, ref: string, kind: string) => {
    const name = describe(ref).split(" · ")[0].trim();
    return name && name !== ref ? name : NOUN[kind];
  });
}

/** Drops the sentence from ". Also tried " to its end, skipping full stops inside its parentheses and in numbers. */
function withoutRepairs(t: string): string {
  const at = t.indexOf(". Also tried ");
  if (at < 0) return t;
  let depth = 0;
  for (let i = at + 2; i < t.length; i++) {
    const c = t[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === "." && depth === 0 && (i + 1 === t.length || t[i + 1] === " ")) return t.slice(0, at + 1) + t.slice(i + 1);
  }
  return t.slice(0, at + 1);
}

/** A rebuild message short enough for a menu row or a chip. */
export function shortReason(msg: string | undefined): string {
  return plainError(msg).short;
}

/** The refs a C4 context names (its selection items' `ref`s). */
export function refsOfContext(ctx: CommandContext): string[] {
  return (ctx.selection ?? []).map((i) => i.ref).filter((r): r is string => typeof r === "string");
}

/**
 * Gives each command a `suggest(ctx)` answered by `rules` (UX-C): the
 * registry ranks the Component's commands with the rules the menus use.
 * The rules run once per context object, however many commands ask.
 */
export function withSuggestions<C extends Command>(cmds: C[], rules: (ctx: CommandContext) => Suggestion[]): C[] {
  const memo = new WeakMap<CommandContext, Suggestion[]>();
  const all = (ctx: CommandContext) => {
    let v = memo.get(ctx);
    if (!v) memo.set(ctx, (v = rules(ctx)));
    return v;
  };
  return cmds.map((c) => ({
    ...c,
    suggest: (ctx: CommandContext): KitSuggestion | null => {
      const s = all(ctx).find((x) => x.id === c.id);
      return s ? { score: s.score, label: s.label, args: s.args, primary: s.score >= 0.9 } : null;
    },
  }));
}
