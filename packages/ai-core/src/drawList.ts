/**
 * The draw list of an assembly: every part it shows, at any depth of its
 * sub-assemblies, as one flat list. MCP's `capture_view` (headless,
 * viewRender.ts) and the app's Assembly viewport both build their pictures
 * from it, so the two cannot disagree about what a nested assembly shows.
 *
 * The walk itself is subassembly.ts `expandSubassembly`: depth-limited
 * (MAX_DEPTH), cycle-safe (an assembly tab met again on its own path is
 * refused with the chain of names), suppressed children skipped, hidden ones
 * marked, transforms composed down the tree. This module adds the top level
 * (the instances of the assembly being drawn: suppressed and hidden ones are
 * not drawn, `hidden_children` hide paths of a sub-assembly) and keeps, for
 * every part, its own `source`: the Component that makes it, and so its own
 * material and colour. A part's look must never come from the sub-assembly
 * that holds it; that is how a nested assembly used to lose its materials.
 *
 * Poses are not applied here: a leaf carries its transform in its top-level
 * instance's frame (`local`), and the caller composes the instance's pose
 * (solved, animated, exploded) on top, so moving an instance re-expands nothing.
 */
import { opacityOf } from "./appearance";
import { asmKey, expandSubassembly, mulM, type AsmReader, type Expanded, type InstanceLike, type M16, type SourceRef } from "./subassembly";

const IDENT: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** One part to draw. */
export interface DrawLeaf {
  /** Unique in the list: the instance id, then for a part inside a sub-assembly its child path ("<instance>/<a>/<b>"). */
  id: string;
  /** The top-level instance it is drawn for: what picks, selection, highlights and poses name. */
  owner: string;
  /** Child path inside the owner's sub-assembly ("" for a part instance). */
  path: string;
  /** Names from the owner down to the part ("chassis", "body", "Board"). */
  names: string[];
  /** The part's own source, readable as is: where its geometry and its look live. */
  source: SourceRef;
  /** Part coordinates → the owner instance's coordinates (identity for a part instance). */
  local: M16;
  /** Sub-assembly levels above the part inside the owner (0 for a part instance). */
  depth: number;
  /** Display opacity of the owner instance (0 hidden .. 1 opaque); omitted when opaque. */
  opacity?: number;
}

/** A top-level sub-assembly that could not be expanded (a cycle, too deep, its assembly gone). */
export interface DrawSkip {
  owner: string;
  name: string;
  reason: string;
}

export interface DrawList {
  leaves: DrawLeaf[];
  skipped: DrawSkip[];
  /** Sub-assembly instances whose expansion is not there yet (still loading): nothing of them is drawn. */
  pending: string[];
}

/** Whether `path` is hidden by `hidden` (itself or a sub-assembly above it). */
export const hiddenBy = (hidden: readonly string[] | undefined, path: string) => !!hidden?.some((h) => path === h || path.startsWith(`${h}/`));

/**
 * The draw list of `instances` (an assembly's own instances), given each
 * sub-assembly's expansion: `expansionOf` returns it, or undefined while it is
 * not made yet (that instance is `pending`). Synchronous, so a viewport can
 * rebuild it on every pose change without waiting.
 */
export function drawList(instances: readonly InstanceLike[], expansionOf: (inst: InstanceLike) => Expanded | null | undefined): DrawList {
  const leaves: DrawLeaf[] = [];
  const skipped: DrawSkip[] = [];
  const pending: string[] = [];
  for (const inst of instances) {
    if (inst.suppressed || inst.hidden) continue;
    const op = opacityOf(inst as { appearance?: unknown });
    const opField = op < 1 ? { opacity: op } : {};
    if (inst.kind !== "assembly") {
      leaves.push({ id: inst.id, owner: inst.id, path: "", names: [inst.name], source: inst.source, local: IDENT, depth: 0, ...opField });
      continue;
    }
    const exp = expansionOf(inst);
    if (!exp) {
      pending.push(inst.id);
      continue;
    }
    if (!exp.ok) {
      skipped.push({ owner: inst.id, name: inst.name, reason: exp.error });
      continue;
    }
    for (const leaf of exp.leaves) {
      if (leaf.hidden || hiddenBy(inst.hidden_children, leaf.path)) continue;
      leaves.push({
        id: `${inst.id}/${leaf.path}`, owner: inst.id, path: leaf.path, names: [inst.name, ...leaf.names], source: leaf.source,
        local: leaf.transform, depth: leaf.path.split("/").length, ...opField,
      });
    }
  }
  return { leaves, skipped, pending };
}

/**
 * Expands every sub-assembly among `instances` (each distinct source once)
 * and returns the draw list. `host` is the assembly being drawn, so a
 * sub-assembly that contains it is refused as a cycle.
 */
export async function expandDrawList(instances: readonly InstanceLike[], read: AsmReader, opts: { host?: { key: string; name: string } } = {}): Promise<DrawList & { expansions: Map<string, Expanded> }> {
  const expansions = new Map<string, Expanded>();
  for (const inst of instances) {
    if (inst.kind !== "assembly" || inst.suppressed || inst.hidden) continue;
    const k = asmKey(inst.source);
    if (!expansions.has(k)) expansions.set(k, await expandSubassembly(inst.source, read, { stack: opts.host ? [opts.host] : [] }));
  }
  return { ...drawList(instances, (i) => expansions.get(asmKey(i.source))), expansions };
}

/** A leaf's world transform: its owner's pose, then its place in the owner. */
export const leafPose = (ownerPose: M16, leaf: Pick<DrawLeaf, "local" | "path">): M16 => (leaf.path ? mulM(ownerPose, leaf.local) : ownerPose);

/** Positions (xyz…) moved by a row-major rigid 4×4 (translation in 3, 7, 11). */
export function placePositions(positions: ArrayLike<number>, m: M16): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
    out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
  }
  return out;
}

/** Normals turned by a rigid pose's rotation (no inverse transpose needed); null without normals. */
export function placeNormals(normals: ArrayLike<number> | null | undefined, m: M16): Float32Array | null {
  if (!normals) return null;
  const out = new Float32Array(normals.length);
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z;
    out[i + 1] = m[4] * x + m[5] * y + m[6] * z;
    out[i + 2] = m[8] * x + m[9] * y + m[10] * z;
  }
  return out;
}

/**
 * Which leaves a `focus` list names, for framing a picture on part of an
 * assembly. An entry matches a leaf when it equals (case-insensitive) one of
 * the names on the leaf's path or a run of them from the top joined by "/"
 * ("rover/chassis"); a trailing "*" matches by prefix ("servo_*"). Entries
 * starting with "!" take their matches out ("!mast"); with only those, the
 * rest of the assembly is kept. `unmatched` lists entries that named nothing.
 */
export function focusLeaves<L extends { names: readonly string[] }>(leaves: readonly L[], focus: readonly string[]): { picked: Set<L>; unmatched: string[] } {
  const norm = (s: string) => s.trim().toLowerCase();
  const matcher = (entry: string) => {
    const e = norm(entry);
    const star = e.endsWith("*");
    const want = star ? e.slice(0, -1) : e;
    const hit = (s: string) => (star ? s.startsWith(want) : s === want);
    return (l: L) => {
      const names = l.names.map(norm);
      if (names.some(hit)) return true;
      if (!want.includes("/")) return false;
      for (let k = 2; k <= names.length; k++) if (hit(names.slice(0, k).join("/"))) return true;
      return false;
    };
  };
  const pos = focus.filter((f) => !f.trim().startsWith("!") && f.trim());
  const neg = focus.filter((f) => f.trim().startsWith("!")).map((f) => f.trim().slice(1));
  const unmatched: string[] = [];
  let picked = new Set<L>(pos.length ? [] : leaves);
  for (const f of pos) {
    const m = matcher(f);
    const got = leaves.filter(m);
    if (!got.length) unmatched.push(f);
    for (const l of got) picked.add(l);
  }
  for (const f of neg) {
    const m = matcher(f);
    const before = picked.size;
    picked = new Set([...picked].filter((l) => !m(l)));
    if (before === picked.size && !leaves.some(m)) unmatched.push(`!${f}`);
  }
  return { picked, unmatched };
}
