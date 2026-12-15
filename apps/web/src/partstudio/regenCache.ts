/**
 * The bodies a server regeneration can say are unchanged (rebuild-performance
 * contract, 2026-11-17).
 *
 * serverRegen keeps the last result of every (tab, configuration, lane): the
 * committed model, a dialog's preview and the model a selection field picks
 * from each keep their own, so none evicts the others. A request names the
 * hashes of all the lanes of its tab and configuration in `known_bodies`
 * (the preview a dialog last drew is usually what its Done commits), and the
 * server sends a body it would repeat as `{id, name, hash, unchanged}` only.
 * Merging puts the body already held back in its place, the same object, so
 * its typed arrays are the same and the viewport keeps its GPU objects.
 */
import type { MeshQuality, RegenBody, RegenLane, RegenResult } from "./regen";
import type { Frame } from "./sketch/sketchModel";
import { isUnchanged, type WireBody } from "./regenDecode";

/** The contract's cap on `known_bodies`; the server ignores the rest. */
export const MAX_KNOWN_BODIES = 4096;
/**
 * Tabs × configurations × lanes × qualities kept; the least recently used goes first. An open assembly holds one
 * entry per Component it uses (an imported one, 1,600): with fewer, reloading it after a variable change named no
 * bodies and the server sent every mesh again. The bodies are the ones the assembly shows, so holding them costs
 * little while it is open.
 */
const MAX_ENTRIES = 4096;
const LANES: RegenLane[] = ["model", "preview", "pick"];
/**
 * Finest first: a draft request names the standard bodies this page holds, and
 * the server answers with those rather than meshing again (a standard request
 * never takes a draft one: their hashes differ, so naming them costs nothing).
 */
const QUALITIES: MeshQuality[] = ["fine", "standard", "draft"];

export class BodyCache {
  private entries = new Map<string, RegenBody[]>();
  constructor(private readonly maxEntries = MAX_ENTRIES) {}

  private static key(tab: string, configuration: string | null, lane: RegenLane, quality: MeshQuality) {
    // Standard keeps the key it always had.
    return JSON.stringify(quality === "standard" ? [tab, configuration, lane] : [tab, configuration, lane, quality]);
  }

  /**
   * The bodies a request for this lane may call unchanged, by hash: its own
   * last result first, then the other lanes' and qualities' of the same tab
   * and configuration. At most MAX_KNOWN_BODIES.
   */
  known(tab: string, configuration: string | null, lane: RegenLane, quality: MeshQuality = "standard"): Map<string, RegenBody> {
    const pool = new Map<string, RegenBody>();
    const slots: [RegenLane, MeshQuality][] = [[lane, quality]];
    for (const q of QUALITIES) for (const l of LANES) if (l !== lane || q !== quality) slots.push([l, q]);
    for (const [l, q] of slots) {
      for (const b of this.entries.get(BodyCache.key(tab, configuration, l, q)) ?? []) {
        if (pool.size >= MAX_KNOWN_BODIES) return pool;
        if (b.hash && !pool.has(b.hash)) pool.set(b.hash, b);
      }
    }
    return pool;
  }

  /** The bodies of a result that was not superseded (never a stale one: it would name bodies nobody shows). */
  store(tab: string, configuration: string | null, lane: RegenLane, bodies: RegenBody[], quality: MeshQuality = "standard"): void {
    const k = BodyCache.key(tab, configuration, lane, quality);
    this.entries.delete(k);
    if (!bodies.some((b) => b.hash)) return; // a server without hashes: nothing to name
    this.entries.set(k, bodies);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
  }

  /** The last stored result of one lane (tests, diagnostics). */
  last(tab: string, configuration: string | null, lane: RegenLane, quality: MeshQuality = "standard"): RegenBody[] | undefined {
    return this.entries.get(BodyCache.key(tab, configuration, lane, quality));
  }
}

export interface Merged {
  bodies: RegenBody[];
  /** The response's planes with the face frames of every body reused from `pool` put back. */
  planes: Record<string, Frame>;
  /** Hashes the server called unchanged that `pool` does not hold (for that id): refetch without `known_bodies`. */
  missing: string[];
  reused: number;
}

/**
 * The response's bodies with every `unchanged` marker replaced by the body
 * held under its hash. Only the name may come from the message; the same
 * object is kept when the name did not change. A hash held for another id is
 * treated as missing: a hash names one body's whole JSON, id included.
 */
export function mergeBodies(wire: readonly WireBody[], pool: ReadonlyMap<string, RegenBody>, wirePlanes: Readonly<Record<string, Frame>> = {}): Merged {
  const missing: string[] = [];
  let reused = 0;
  const bodies: RegenBody[] = [];
  const planes: Record<string, Frame> = { ...wirePlanes };
  for (const w of wire) {
    if (!isUnchanged(w)) {
      // Its face frames ride with it, for the next response that calls it unchanged.
      w.facePlanes = facePlanesOf(w, wirePlanes);
      bodies.push(w);
      continue;
    }
    const prev = pool.get(w.hash);
    if (!prev || prev.id !== w.id) {
      missing.push(w.hash);
      continue;
    }
    reused++;
    for (const [k, f] of Object.entries(prev.facePlanes ?? {})) if (!(k in planes)) planes[k] = f;
    bodies.push(prev.name === w.name ? prev : { ...prev, name: w.name });
  }
  return { bodies, planes, missing, reused };
}

/** The frames in `planes` of a body's faces (its `face:` refs). */
function facePlanesOf(b: RegenBody, planes: Readonly<Record<string, Frame>>): Record<string, Frame> {
  const out: Record<string, Frame> = {};
  for (const f of b.faceInfo ?? []) {
    const fr = planes[f.ref];
    if (fr) out[f.ref] = fr;
  }
  for (const f of b.faces ?? []) {
    const fr = planes[f.ref];
    if (fr) out[f.ref] = fr;
  }
  return out;
}

/**
 * Whether `next` shows exactly what `prev` shows: every body the same object
 * or the same id, name and hash, and the same feature states, planes and the
 * rest. Rebuild times are left out: they differ on every run. The Component
 * keeps `prev` then, so a rebuild that changed nothing (the server's echo of
 * the user's own edit) re-renders nothing and keeps the time the user waited.
 */
export function sameOutcome(prev: RegenResult | null, next: RegenResult): boolean {
  if (!prev || prev.offline || next.offline || prev.bodies.length !== next.bodies.length) return false;
  for (let i = 0; i < next.bodies.length; i++) {
    const a = prev.bodies[i];
    const b = next.bodies[i];
    if (a !== b && !(a.id === b.id && a.name === b.name && !!a.hash && a.hash === b.hash && a.kernelName === b.kernelName)) return false;
  }
  return samePlanes(prev.planes, next.planes) && outcomeKey(prev) === outcomeKey(next);
}

const V3 = (a: readonly number[], b: readonly number[]) => a === b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

/**
 * Plane frames compared in place: an imported assembly has tens of thousands
 * of face frames, and stringifying them took hundreds of ms per rebuild.
 */
export function samePlanes(a: Readonly<Record<string, Frame>>, b: Readonly<Record<string, Frame>>): boolean {
  if (a === b) return true;
  let n = 0;
  for (const k in a) {
    n++;
    const x = a[k];
    const y = b[k];
    if (!y) return false;
    if (x !== y && !(V3(x.origin, y.origin) && V3(x.x, y.x) && V3(x.y, y.y) && V3(x.n, y.n))) return false;
  }
  for (const _ in b) n--;
  return n === 0;
}

const outcomeKey = (r: RegenResult) =>
  JSON.stringify(
    [r.features, r.sketchFrames, r.projections, r.sketchBounds, r.holes, r.threads, r.thread_models, r.members, r.points3, r.aliases, r.curves?.map((c) => [c.ref, c.feature, Array.from(c.points)])],
    (k, v) => (k === "ms" ? undefined : v),
  );
