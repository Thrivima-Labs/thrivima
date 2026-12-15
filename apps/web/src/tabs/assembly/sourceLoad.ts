/**
 * Which part sources an Assembly tab has to (re)load.
 *
 * An assembly used to reload every source whenever any one of them changed. With 1,600 Components and someone
 * editing one of them every few seconds, the load restarted from the first part each time and the last parts
 * never arrived. Each source now carries a signature of what its geometry depends on; only sources whose
 * signature differs from the one they were asked for at are asked again, and a result is kept only while its
 * source still has the signature it was asked for.
 */
import { geometryKind } from "./crossDoc";

/** FNV-1a over UTF-16 code units, two lanes for 64 bits: short, stable tokens for long JSON. */
export function hashText(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15);
  }
  return (a >>> 0).toString(36) + "." + (b >>> 0).toString(36);
}

/**
 * The geometry signature of a tab kind, cached per kind object: a session replaces only the tabs an edit touches,
 * so an edit costs one stringify instead of one per Component (an imported assembly has thousands).
 */
export function kindSignature(kind: unknown, cache: WeakMap<object, string>): string {
  if (!kind || typeof kind !== "object") return hashText(JSON.stringify(kind ?? null));
  let s = cache.get(kind);
  if (s === undefined) {
    s = hashText(JSON.stringify(geometryKind(kind)));
    cache.set(kind, s);
  }
  return s;
}

/** Sources whose wanted signature differs from the one they were last asked for at, in `keys` order. */
export function staleSources(keys: readonly string[], want: ReadonlyMap<string, string>, asked: ReadonlyMap<string, string>): string[] {
  return keys.filter((k) => want.has(k) && asked.get(k) !== want.get(k));
}

/** One string for the whole set (an effect dependency): changes when any source's signature does. */
export function wantKey(want: ReadonlyMap<string, string>): string {
  let out = "";
  for (const [k, s] of want) out += k + "\u0001" + s + "\u0002";
  return out;
}
