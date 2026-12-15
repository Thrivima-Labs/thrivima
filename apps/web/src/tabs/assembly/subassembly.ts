/**
 * Sub-assemblies in the Assembly tab (ai-core subassembly.ts holds the rules):
 *
 * - `mergeSubassembly` turns the parts a sub-assembly places, each at its
 *   transform in the sub-assembly's own frame, into one body. The assembly
 *   then treats the sub-assembly as one rigid body everywhere a part goes:
 *   drawing and picking, face mates, interference, explode, mass, and the
 *   URDF/MJCF and STEP exports (one link, its own joints fixed).
 * - Face, edge and connector refs keep the child they came from as a suffix
 *   (`face:…~arm.servo`), so a mate made on a child's face follows that face.
 * - `docReader` reads assembly tabs in this document and, linked, in another
 *   document at the version its instance pins (crossDoc.ts).
 * - The view draws a sub-assembly part by part (`leafDraws`, from ai-core's
 *   draw list, the one MCP's capture_view draws from too): each child keeps
 *   its own material however deep it sits (`sourceLook`), and answers to the
 *   sub-assembly instance (ViewBody `owner`) for picks and selection, with
 *   the merged body's refs. The merged body stays what mates, mass,
 *   interference and exports read.
 */
import type { Document } from "../../doc/types";
import { appearanceOf as partAppearance, PARTS_COLLECTION, parsePartProps } from "../../partstudio/partProps";
import type { FaceInfo, RegenBody } from "../../partstudio/regen";
import { appearanceFor } from "../../viewport/materials";
import type { Appearance, ViewBody } from "../../viewport/types";
import type { DrawLeaf } from "@graphicad/ai-core/src/drawList";
import {
  asmDataIn, asmKey, childSuffix, cycleMessage, expandSubassembly, isLinkedRef, subassemblyCycle, type AsmData, type AsmReader, type Expanded, type SourceRef, type SubLeaf,
} from "@graphicad/ai-core/src/subassembly";
import { linkedDocument } from "./crossDoc";
import type { Instance, M16, Vec3 } from "./model";

export { asmKey, childSuffix, cycleMessage, expandSubassembly, isLinkedRef, subassemblyCycle };
export type { AsmData, AsmReader, Expanded, SourceRef, SubLeaf };

/** `face:abc~arm.servo` → its own ref and the child's path ("arm/servo"), or null for a ref of no child. */
export function splitChildRef(ref: string): { ref: string; path: string } | null {
  const i = ref.lastIndexOf("~");
  return i > 0 ? { ref: ref.slice(0, i), path: ref.slice(i + 1).replace(/\./g, "/") } : null;
}

const mulP = (m: M16, x: number, y: number, z: number, out: Float32Array, o: number) => {
  out[o] = m[0] * x + m[1] * y + m[2] * z + m[3];
  out[o + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
  out[o + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
};
const mulV = (m: M16, x: number, y: number, z: number, out: Float32Array, o: number) => {
  out[o] = m[0] * x + m[1] * y + m[2] * z;
  out[o + 1] = m[4] * x + m[5] * y + m[6] * z;
  out[o + 2] = m[8] * x + m[9] * y + m[10] * z;
};
const p3 = (m: M16, v: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2] + m[i * 4 + 3]) as Vec3;
const v3 = (m: M16, v: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as Vec3;

/** One child part of a sub-assembly with its rebuilt body (null while loading or when it failed). */
export interface LoadedLeaf {
  leaf: SubLeaf;
  body: RegenBody | null;
}

/**
 * One body of every child part, in the sub-assembly's frame. `drawn` leaves
 * out children hidden in this use (the view); without it every child counts
 * (mates, mass, interference and exports read the whole sub-assembly).
 */
export function mergeSubassembly(name: string, leaves: readonly LoadedLeaf[], opts: { drawn?: boolean } = {}): RegenBody {
  const use = leaves.filter((l) => l.body && !(opts.drawn && l.leaf.hidden)) as { leaf: SubLeaf; body: RegenBody }[];
  let nv = 0, ni = 0;
  for (const { body } of use) {
    nv += body.positions.length;
    ni += body.indices.length;
  }
  const positions = new Float32Array(nv);
  const normals = new Float32Array(nv);
  const indices = new Uint32Array(ni);
  const faces: NonNullable<RegenBody["faces"]> = [];
  const faceInfo: FaceInfo[] = [];
  const edges: NonNullable<RegenBody["edges"]> = [];
  let vo = 0, io = 0;
  let volume = 0, area = 0;
  const com: Vec3 = [0, 0, 0];
  for (const { leaf, body } of use) {
    const m = leaf.transform;
    const sfx = childSuffix(leaf.path);
    const pos = body.positions;
    for (let k = 0; k < pos.length; k += 3) mulP(m, pos[k], pos[k + 1], pos[k + 2], positions, vo + k);
    if (body.normals) for (let k = 0; k < body.normals.length; k += 3) mulV(m, body.normals[k], body.normals[k + 1], body.normals[k + 2], normals, vo + k);
    const base = vo / 3;
    for (let k = 0; k < body.indices.length; k++) indices[io + k] = body.indices[k] + base;
    // Every child keeps its own look: its file colour, else none (the sub-assembly's appearance).
    const own = body.color ? ([body.color[0], body.color[1], body.color[2]] as [number, number, number]) : null;
    for (const f of body.faces ?? []) faces.push({ ref: f.ref + sfx, start: f.start + io, count: f.count, color: f.color ?? own });
    if (!body.faces?.length && body.indices.length) faces.push({ ref: `body${sfx}`, start: io, count: body.indices.length, color: own });
    for (const f of body.faceInfo ?? []) {
      faceInfo.push({
        ...f, ref: f.ref + sfx, start: f.start + io,
        ...(f.origin ? { origin: p3(m, f.origin) } : {}),
        ...(f.normal ? { normal: v3(m, f.normal) } : {}),
        ...(f.axis ? { axis: { origin: p3(m, f.axis.origin), dir: v3(m, f.axis.dir) } } : {}),
      });
    }
    for (const e of body.edges ?? []) {
      const pts = new Float32Array(e.points.length);
      for (let k = 0; k < pts.length; k += 3) mulP(m, e.points[k], e.points[k + 1], e.points[k + 2], pts, k);
      edges.push({ ...e, ref: e.ref + sfx, points: pts });
    }
    if (body.mass) {
      const c = p3(m, body.mass.com);
      volume += body.mass.volume;
      area += body.mass.area;
      for (let k = 0; k < 3; k++) com[k] += c[k] * body.mass.volume;
    }
    vo += pos.length;
    io += body.indices.length;
  }
  if (volume > 0) for (let k = 0; k < 3; k++) com[k] /= volume;
  return {
    id: "", name, kind: "solid", positions, normals, indices, faces, faceInfo, edges,
    ...(volume > 0 ? { mass: { volume, area, com } } : {}),
  } as RegenBody;
}

/** An assembly tab of `doc` as the walk reads it, or null. */
export const asmDataOf = (doc: Document, tab: string): AsmData | null => asmDataIn(doc as never, tab);

/** Reads assembly tabs here, and in other documents at their pinned versions (cached by crossDoc). */
export function docReader(here: () => Document): AsmReader {
  return async (ref: SourceRef) => {
    if (!isLinkedRef(ref)) return asmDataOf(here(), ref.tab);
    try {
      return asmDataOf(await linkedDocument(ref.document, ref.version), ref.tab);
    } catch {
      return null;
    }
  };
}

/** The instance a sub-assembly insert writes: one entity under `instances`, as a part's is. */
export function subassemblyInstance(id: string, name: string, source: SourceRef, transform: M16, fixed: boolean): Instance {
  return {
    id, name, kind: "assembly",
    source: { document: source.document, tab: source.tab, part: "", configuration: null, ...(isLinkedRef(source) ? { version: source.version ?? null, ...(source.document_name ? { document_name: source.document_name } : {}) } : {}) },
    transform, fixed, suppressed: false, hidden: false,
  };
}

/**
 * Why `candidate` can't go into the assembly `host` (it would contain
 * itself, or it is not there), or null when it can.
 */
export async function insertProblem(host: { document: string; tab: string; name: string }, candidate: SourceRef, read: AsmReader): Promise<string | null> {
  const chain = await subassemblyCycle(host, candidate, read);
  if (chain) return cycleMessage(chain);
  const r = await expandSubassembly(candidate, read);
  return r.ok ? null : r.error;
}

/** Whether `path` (a child of a sub-assembly) is hidden by `hidden` (itself or a sub-assembly above it). */
export const hiddenBy = (hidden: readonly string[] | undefined, path: string) => !!hidden?.some((h) => path === h || path.startsWith(`${h}/`));

/** The leaves as one use of the sub-assembly draws them: its own hidden children too. */
export const leavesFor = (leaves: readonly LoadedLeaf[], hidden: readonly string[] | undefined): LoadedLeaf[] =>
  hidden?.length ? leaves.map((l) => (hiddenBy(hidden, l.leaf.path) ? { ...l, leaf: { ...l.leaf, hidden: true } } : l)) : [...leaves];

// ------------------------------------------------------------------ interference (flattened)

const mul = (a: M16, b: M16): M16 => {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};

/** A mesh for the clash check: an instance, or one child part of a sub-assembly (`<instance>/<path>`). */
export interface FlatMesh { id: string; owner: string; geometry: string; positions: Float32Array; indices: Uint32Array | null; transform: M16 }

/**
 * The clash check's meshes with sub-assemblies flattened: each child part is
 * its own mesh at the instance's pose times its place in the sub-assembly, so
 * overlapping children never make one mesh ill-formed and a clash is found on
 * the child that causes it.
 */
export function flattenMeshes(
  list: readonly Instance[],
  pose: (i: Instance) => M16,
  bodyOf: (i: Instance) => RegenBody | undefined,
  leavesOf: (i: Instance) => readonly LoadedLeaf[] | undefined,
  geometryKey: (b: RegenBody) => string,
): FlatMesh[] {
  const out: FlatMesh[] = [];
  for (const i of list) {
    const leaves = i.kind === "assembly" ? leavesOf(i) : undefined;
    if (leaves) {
      for (const l of leaves) {
        if (!l.body || l.body.kind === "surface") continue;
        out.push({ id: `${i.id}/${l.leaf.path}`, owner: i.id, geometry: geometryKey(l.body), positions: l.body.positions, indices: l.body.indices ? new Uint32Array(l.body.indices) : null, transform: mul(pose(i), l.leaf.transform) });
      }
      continue;
    }
    const b = bodyOf(i);
    if (!b || b.kind === "surface") continue;
    out.push({ id: i.id, owner: i.id, geometry: geometryKey(b), positions: b.positions, indices: b.indices ? new Uint32Array(b.indices) : null, transform: pose(i) });
  }
  return out;
}

/**
 * Instance pairs as mesh pairs: a sub-assembly stands for every child mesh it
 * has. Two children of one sub-assembly are never paired (they are solved as
 * one body; their overlaps are that assembly's own business).
 */
export function flattenPairs(pairs: readonly [string, string][], meshes: readonly FlatMesh[]): [string, string][] {
  const byOwner = new Map<string, string[]>();
  for (const m of meshes) (byOwner.get(m.owner) ?? byOwner.set(m.owner, []).get(m.owner)!).push(m.id);
  const out: [string, string][] = [];
  for (const [a, b] of pairs) {
    if (a === b) continue;
    for (const x of byOwner.get(a) ?? []) for (const y of byOwner.get(b) ?? []) out.push([x, y]);
  }
  return out;
}

/** Clashes of child meshes folded back onto their instances (the biggest per pair), with the children named in `detail`. */
export function foldClashes<C extends { a: string; b: string; volume_estimate: number }>(clashes: readonly C[]): (C & { detail?: { a?: string; b?: string } })[] {
  const best = new Map<string, C & { detail?: { a?: string; b?: string } }>();
  for (const c of clashes) {
    const [ia, ...pa] = c.a.split("/");
    const [ib, ...pb] = c.b.split("/");
    const k = ia < ib ? `${ia}|${ib}` : `${ib}|${ia}`;
    const prev = best.get(k);
    if (prev && prev.volume_estimate >= c.volume_estimate) continue;
    const detail = pa.length || pb.length ? { ...(pa.length ? { a: pa.join("/") } : {}), ...(pb.length ? { b: pb.join("/") } : {}) } : undefined;
    best.set(k, { ...c, a: ia, b: ib, ...(detail ? { detail } : {}) });
  }
  return [...best.values()];
}

// ------------------------------------------------------------------ drawing (part by part)

/** A part's look by its own source, AssemblyStudio's order: its BOM material, else the material and colour set on it in its Component, else the colour its file gave it (`color`), else CAD satin. */
export function sourceLook(doc: Document, props: Readonly<Record<string, Readonly<Record<string, unknown>>>>, src: { document?: string; tab: string; part?: string; version?: string | null }, color?: readonly number[] | null): Appearance {
  const linked = src.version !== undefined;
  const key = linked
    ? (src.document ? `x:${src.document}~${src.version ?? "workspace"}/${src.tab}:${src.part ?? ""}` : null)
    : `${src.tab}:${src.part ?? ""}`;
  const material = key ? props[key]?.material : undefined;
  const bom = typeof material === "string" && material ? material : null;
  if (!bom && !linked) {
    const tab = doc.tabs[src.tab];
    const parts = tab?.kind.type === "part_studio" ? tab.kind.collections?.[PARTS_COLLECTION] : undefined;
    const studio = partAppearance(parsePartProps(parts?.[src.part ?? ""]));
    if (studio) return studio;
  }
  return appearanceFor(bom, bom ? null : (color ?? null));
}

/** One part the view draws for a sub-assembly instance: its leaf, its own body, and its faces and edges named as the merged body names them. */
export interface LeafDraw {
  leaf: DrawLeaf;
  body: RegenBody;
  faces: NonNullable<ViewBody["faces"]>;
  edges: NonNullable<ViewBody["edges"]>;
}

/**
 * The parts drawn for the sub-assembly instance `owner`: its draw-list leaves
 * (ai-core drawList: hidden ones already left out) with the bodies loaded at
 * their paths. Face and edge refs are `<owner>/<ref>~<path>`, exactly the
 * merged body's as the view prefixes them, so a pick, a hover or a mate on a
 * child face is the same ref whichever body drew it. A part whose body did
 * not load is left out.
 */
export function leafDraws(owner: string, leaves: readonly DrawLeaf[], loaded: readonly LoadedLeaf[]): LeafDraw[] {
  const at = new Map(loaded.map((l) => [l.leaf.path, l.body]));
  const out: LeafDraw[] = [];
  for (const leaf of leaves) {
    const body = at.get(leaf.path);
    if (!body || !body.indices.length) continue;
    const sfx = childSuffix(leaf.path);
    const own = body.color ? ([body.color[0], body.color[1], body.color[2]] as [number, number, number]) : null;
    const faces: LeafDraw["faces"] = (body.faces ?? []).map((f) => ({ ref: `${owner}/${f.ref}${sfx}`, start: f.start, count: f.count, color: f.color ?? own }));
    if (!faces.length) faces.push({ ref: `${owner}/body${sfx}`, start: 0, count: body.indices.length, color: own });
    const edges: LeafDraw["edges"] = (body.edges ?? []).map((e) => ({ ref: `${owner}/${e.ref}${sfx}`, points: e.points }));
    out.push({ leaf, body, faces, edges });
  }
  return out;
}
