/**
 * Refs by the names a model gave. A feature's id is only known once its call has run, so a model could not write
 * "sketch it, extrude it, hollow it" in one answer: each step waited for the last one's ids, and a reasoning model
 * thinks again on every round trip. With a name in the id's place the steps go in one answer:
 *
 * - "region:Stand outline": the sketch's outline, holes left open (every region that is not inside another's hole);
 * - "region:Stand outline:<region id>", "sline:Path:<curve>", "spoint:Holes:h1": that piece of the named sketch;
 * - "spoint:Holes": every point drawn on its own in the sketch;
 * - "face:Box.end", "body:Lid", "feature:Peg": the named feature's face, the part it made, and the feature itself.
 *
 * An id always wins, and a name two features share is left as it is, so nothing that worked before means something else.
 */
import { entityPointIds, internalId, pointRefs } from "./sketch";
import { orderedFeatures, type Feature, type PartStudio, type Region, type Sketch } from "./types";
import { regionLoops, type ProfileLoop } from "./weld";

export interface NamedRefContext {
  ps: PartStudio;
  sketchOf(f: Feature): { sketch: Sketch; construction: string[] };
  regions(s: Sketch, construction: string[]): Region[];
  hasBody(id: string): boolean;
}

const KIND = /^(region|spoint|sline|face|body|feature):(.+)$/;
const SKETCH_KINDS = new Set(["region", "spoint", "sline"]);

function inLoop(l: ProfileLoop, [x, y]: readonly [number, number]): boolean {
  if ("circle" in l) return Math.hypot(x - l.circle[0], y - l.circle[1]) < l.circle[2];
  let inside = false;
  const p = l.points;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
  }
  return inside;
}

/** The regions a person means by "the sketch": a plate with its holes open, not the discs inside them. */
export function outlineRegions(regions: readonly Region[]): Region[] {
  const holes = regions.map((r) => regionLoops(r).slice(1));
  return regions.filter((r, i) => !holes.some((hs, j) => j !== i && hs.some((h) => inLoop(h, r.inside))));
}

/** The one feature called `name`, or null: a shared name is not guessed at. */
function named(list: readonly Feature[], name: string): Feature | null {
  const hits = list.filter((f) => f.name.trim().toLowerCase() === name.trim().toLowerCase());
  return hits.length === 1 ? hits[0] : null;
}

/** `text` split where a feature's name ends: the longest name that fits, since a name may hold the separator. */
function splitName(list: readonly Feature[], text: string, sep: string): { feature: Feature; rest: string } | null {
  for (let at = text.length; at > 0; at = text.lastIndexOf(sep, at - 1)) {
    const f = named(list, text.slice(0, at));
    if (f) return { feature: f, rest: text.slice(at + sep.length) };
  }
  return null;
}

/** The refs `ref` stands for: itself when it already names an id or names nothing here. */
export function resolveNamedRef(ref: string, ctx: NamedRefContext): string[] {
  const m = KIND.exec(ref.trim());
  if (!m) return [ref];
  const [, kind, text] = m;
  const { features } = ctx.ps;
  if (kind === "body") {
    if (ctx.hasBody(text)) return [ref];
    const f = named(orderedFeatures(ctx.ps), text);
    return f && ctx.hasBody(f.id) ? [`body:${f.id}`] : [ref];
  }
  if (kind === "feature") {
    const f = features[text] ? null : named(orderedFeatures(ctx.ps), text);
    return [f ? `feature:${f.id}` : ref];
  }
  const sep = kind === "face" ? "." : ":";
  if (features[text.split(sep)[0]]) return [ref];
  const list = orderedFeatures(ctx.ps).filter((f) => !SKETCH_KINDS.has(kind) || f.kind === "sketch");
  const hit = splitName(list, text, sep);
  if (!hit) return [ref];
  const { feature: f, rest } = hit;
  if (kind === "face") return rest ? [`face:${f.id}.${rest}`] : [ref];
  if (rest) return [`${kind}:${f.id}:${kind === "region" ? rest : internalId(rest)}`];
  const { sketch, construction } = ctx.sketchOf(f);
  if (kind === "region") {
    const found = outlineRegions(ctx.regions(sketch, construction));
    return found.length ? found.map((r) => `region:${f.id}:${r.id}`) : [ref];
  }
  if (kind === "spoint") {
    const drawn = new Set(sketch.entities.flatMap(entityPointIds));
    const alone = pointRefs(f.id, sketch, (id) => id, construction).filter((p) => !drawn.has(p.handle));
    return alone.length ? alone.map((p) => p.ref) : [ref];
  }
  return [ref];
}

/**
 * A call's arguments with every named ref made exact. In a list one name may stand for several refs; in a single
 * field it must stand for one, or it is left for the tool to refuse with the choices.
 */
export function resolveNamedRefs(args: unknown, ctx: NamedRefContext): unknown {
  if (typeof args === "string") {
    const r = resolveNamedRef(args, ctx);
    return r.length === 1 ? r[0] : args;
  }
  if (Array.isArray(args)) return args.flatMap((v) => (typeof v === "string" ? resolveNamedRef(v, ctx) : [resolveNamedRefs(v, ctx)]));
  if (args && typeof args === "object") return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, resolveNamedRefs(v, ctx)]));
  return args;
}
