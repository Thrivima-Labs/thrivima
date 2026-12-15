/**
 * Sub-assemblies: an assembly instance whose source is another assembly tab
 * (`kind: "assembly"`, `source.part` empty), in this document or linked from
 * another one at a pinned version (crossDoc.ts in the web app).
 *
 * A sub-assembly is solved as one rigid body (gc-assembly `InstanceKind::Assembly`):
 * its children keep the poses their own assembly solved and stored, and the
 * parent's solver only moves the whole. This module walks that tree, pure
 * except for the injected reader, so the app, the agents' tools and the tests
 * share one set of rules:
 *
 * - `expandSubassembly` lists the parts at every depth with their transform in
 *   the sub-assembly's own frame (what the app merges into one body, what
 *   interference, explode, URDF/MJCF and mass read), and the connectors of
 *   its children in that frame (mates can target them).
 * - Cycles are refused: an assembly that contains itself at any depth
 *   ("Assembly 1 → Arm → Assembly 1") is reported with the chain of names.
 * - `subassemblyBom` gives gc-bom its nested assembly definitions, so the BOM
 *   keeps quantities per sub-assembly and can be flattened.
 */

export type M16 = number[];
export type V3 = [number, number, number];

const IDENT: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Where an assembly (or part) comes from, as an instance's `source` stores it. */
export interface SourceRef {
  document: string;
  tab: string;
  part?: string;
  configuration?: string | null;
  /** Present only on another document's source: a version id (pinned), or null (its workspace). */
  version?: string | null;
  document_name?: string;
}

export interface InstanceLike {
  id: string;
  name: string;
  kind?: "part" | "assembly";
  source: SourceRef;
  transform: M16;
  suppressed?: boolean;
  hidden?: boolean;
  /** Sub-assemblies only: children (paths "a/b") hidden in this use of it. */
  hidden_children?: string[];
}

export interface ConnectorLike {
  id: string;
  instance: string;
  origin: V3;
  x_axis: V3;
  z_axis: V3;
}

/** An assembly tab as the reader returns it: its name, its document's name, its instances and connectors. */
export interface AsmData {
  name: string;
  documentName?: string;
  instances: InstanceLike[];
  connectors: ConnectorLike[];
}

/** Reads an assembly tab (this document, or another at a version); null when it is not there (or not an assembly). */
export type AsmReader = (ref: SourceRef) => Promise<AsmData | null> | AsmData | null;

/** Whether `s` names another document (crossDoc.ts `isLinked`). */
export const isLinkedRef = (s: SourceRef): boolean => s.version !== undefined && !!s.document;

/** Identity of an assembly in the tree: its document, the version it is read at, and its tab. */
export function asmKey(s: SourceRef): string {
  return `${s.document}@${isLinkedRef(s) ? s.version ?? "workspace" : "workspace"}/${s.tab}`;
}

/**
 * A child's source as seen from the assembly that holds it. A child made in
 * that assembly's own document carries no version; when that document is
 * linked, the child is read from the same document at the same version.
 */
export function childSource(parent: SourceRef, child: SourceRef): SourceRef {
  if (isLinkedRef(child) || !isLinkedRef(parent)) return child;
  return { ...child, document: parent.document, version: parent.version ?? null, ...(parent.document_name ? { document_name: parent.document_name } : {}) };
}

export const mulM = (a: M16, b: M16): M16 => {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};
const applyP = (m: M16, p: readonly number[]): V3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as V3;
const applyV = (m: M16, v: readonly number[]): V3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as V3;

/** One part at any depth of a sub-assembly. */
export interface SubLeaf {
  /** Instance ids from the sub-assembly's children down to this part ("a/b"). */
  path: string;
  /** Their names, for labels ("Arm › Elbow › Servo"). */
  names: string[];
  /** The part's own source, readable as is (linked parts carry their document and version). */
  source: SourceRef;
  /** Part coordinates → the sub-assembly's own coordinates. */
  transform: M16;
  /** Hidden in this use of the sub-assembly (still counted, not drawn). */
  hidden: boolean;
}

/** A child's connector, in the sub-assembly's own coordinates: what a parent mate can target. */
export interface SubConnector {
  /** The connector's ref on the sub-assembly instance: `subconn:<path>:<connector id>`. */
  ref: string;
  path: string;
  connector: string;
  /** "Base › Connector 2" style label. */
  label: string;
  origin: V3;
  x_axis: V3;
  z_axis: V3;
}

/** A child (at any depth) of a sub-assembly, for its tree node: one row per instance. */
export interface SubChild {
  path: string;
  name: string;
  depth: number;
  kind: "part" | "assembly";
  hidden: boolean;
}

export type Expanded =
  | { ok: true; name: string; leaves: SubLeaf[]; connectors: SubConnector[]; children: SubChild[] }
  | { ok: false; error: string; cycle?: string[]; missing?: SourceRef };

/** Deepest nesting followed; deeper trees are refused with a message, never walked for ever. */
export const MAX_DEPTH = 12;

export const SUBCONN_PREFIX = "subconn:";

/** `subconn:<path>:<connector>` → its parts, or null. */
export function parseSubconn(ref: string): { path: string; connector: string } | null {
  if (!ref.startsWith(SUBCONN_PREFIX)) return null;
  const rest = ref.slice(SUBCONN_PREFIX.length);
  const i = rest.lastIndexOf(":");
  return i > 0 ? { path: rest.slice(0, i), connector: rest.slice(i + 1) } : null;
}

/** The cycle message: "Assembly 1 → Arm → Assembly 1 contains itself". */
export const cycleMessage = (chain: readonly string[]) => `${chain.join(" → ")}: an assembly can't contain itself.`;

/**
 * Every part and child connector of the assembly `ref`, at any depth, in its
 * own coordinates. `stack` holds the assemblies above it (keys and names), so
 * a cycle through them is found; `hidden` are child paths hidden in this use.
 */
export async function expandSubassembly(
  ref: SourceRef,
  read: AsmReader,
  opts: { stack?: { key: string; name: string }[]; hidden?: readonly string[] } = {},
): Promise<Expanded> {
  const leaves: SubLeaf[] = [];
  const connectors: SubConnector[] = [];
  const children: SubChild[] = [];
  // Paths hidden in this use, from the top; a sub-assembly inside adds the children its own use hides.
  const walk = async (src: SourceRef, frame: M16, path: string[], names: string[], stack: { key: string; name: string }[], hiddenAbove: boolean, hidden: ReadonlySet<string>): Promise<Expanded | null> => {
    const key = asmKey(src);
    const data = await read(src);
    if (!data) return { ok: false, error: `${src.document_name ? `“${src.document_name}” no longer has` : "This document no longer has"} the assembly this sub-assembly uses.`, missing: src };
    const at = stack.findIndex((s) => s.key === key);
    if (at >= 0) {
      const chain = [...stack.slice(at).map((s) => s.name), data.name];
      return { ok: false, error: cycleMessage(chain), cycle: chain };
    }
    if (stack.length > MAX_DEPTH) return { ok: false, error: `Sub-assemblies are nested more than ${MAX_DEPTH} deep here; flatten some of them.` };
    const here = [...stack, { key, name: data.name }];
    const byInstance = new Map<string, ConnectorLike[]>();
    for (const c of data.connectors) (byInstance.get(c.instance) ?? byInstance.set(c.instance, []).get(c.instance)!).push(c);
    for (const inst of data.instances) {
      if (inst.suppressed) continue;
      const p = [...path, inst.id];
      const pathKey = p.join("/");
      const nm = [...names, inst.name];
      const t = mulM(frame, inst.transform);
      const isHidden = hiddenAbove || !!inst.hidden || hidden.has(pathKey);
      const isAsm = inst.kind === "assembly";
      children.push({ path: pathKey, name: inst.name, depth: p.length - 1, kind: isAsm ? "assembly" : "part", hidden: isHidden });
      (byInstance.get(inst.id) ?? []).forEach((c, k) => {
        connectors.push({
          ref: `${SUBCONN_PREFIX}${pathKey}:${c.id}`, path: pathKey, connector: c.id, label: `${nm.join(" › ")} · connector ${k + 1}`,
          origin: applyP(t, c.origin), x_axis: applyV(t, c.x_axis), z_axis: applyV(t, c.z_axis),
        });
      });
      const s = childSource(src, inst.source);
      if (isAsm) {
        const inner = inst.hidden_children?.length ? new Set([...hidden, ...inst.hidden_children.map((h) => `${pathKey}/${h}`)]) : hidden;
        const r = await walk(s, t, p, nm, here, isHidden, inner);
        if (r) return r;
      } else {
        leaves.push({ path: pathKey, names: nm, source: s, transform: t, hidden: isHidden });
      }
    }
    return null;
  };
  const top = await read(ref);
  if (!top) return { ok: false, error: "The assembly this sub-assembly uses is not there any more.", missing: ref };
  const fail = await walk(ref, IDENT, [], [], opts.stack ?? [], false, new Set(opts.hidden ?? []));
  if (fail) return fail;
  return { ok: true, name: top.name, leaves, connectors, children };
}

/**
 * Whether inserting `candidate` into the assembly `host` would make an
 * assembly contain itself: the chain of names when it would, else null.
 */
export async function subassemblyCycle(host: SourceRef & { name: string }, candidate: SourceRef, read: AsmReader): Promise<string[] | null> {
  if (asmKey(host) === asmKey(candidate)) return [host.name, host.name];
  const r = await expandSubassembly(candidate, read, { stack: [{ key: asmKey(host), name: host.name }] });
  return !r.ok && r.cycle ? r.cycle : null;
}

/** A child connector's frame in the sub-assembly's coordinates, by its `subconn:` ref. */
export function subConnectorFrame(exp: Expanded | null | undefined, ref: string): { origin: V3; x_axis: V3; z_axis: V3 } | null {
  if (!exp?.ok) return null;
  const c = exp.connectors.find((x) => x.ref === ref);
  return c ? { origin: c.origin, x_axis: c.x_axis, z_axis: c.z_axis } : null;
}

// ------------------------------------------------------------------ one body (the agents' view)

/** The suffix a child's face and edge refs carry in a sub-assembly's body: its path, dots for slashes. */
export const childSuffix = (path: string) => `~${path.replace(/\//g, ".")}`;

interface FaceLike { ref: string; origin?: V3; normal?: V3; axis?: { origin: V3; dir: V3 } | null }
interface BodyLike { id: string; name?: string; kind?: string; faces: FaceLike[]; edges: { ref: string; points?: ArrayLike<number> }[]; bbox?: { min: V3; max: V3 }; volume?: number; area?: number; com?: V3; mesh?: { positions: ArrayLike<number>; indices: ArrayLike<number>; normals?: ArrayLike<number> } }

/**
 * The children's bodies as one body in the sub-assembly's frame (what the
 * agents' tools measure and attach connectors to): faces and edges keep their
 * child as a ref suffix, boxes, volumes and meshes are combined.
 */
export function mergeBodyViews<B extends BodyLike>(name: string, leaves: readonly { leaf: SubLeaf; body: B | null }[]): B {
  const faces: FaceLike[] = [];
  const edges: { ref: string; points?: ArrayLike<number> }[] = [];
  let box: { min: V3; max: V3 } | undefined;
  let volume = 0, area = 0;
  const com: V3 = [0, 0, 0];
  const pos: number[] = [], idx: number[] = [];
  let meshOk = true;
  const grow = (p: V3) => {
    if (!box) box = { min: [...p] as V3, max: [...p] as V3 };
    for (let k = 0; k < 3; k++) {
      box.min[k] = Math.min(box.min[k], p[k]);
      box.max[k] = Math.max(box.max[k], p[k]);
    }
  };
  for (const { leaf, body } of leaves) {
    if (!body) continue;
    const m = leaf.transform, sfx = childSuffix(leaf.path);
    for (const f of body.faces) {
      faces.push({ ...f, ref: f.ref + sfx, ...(f.origin ? { origin: applyP(m, f.origin) } : {}), ...(f.normal ? { normal: applyV(m, f.normal) } : {}), ...(f.axis ? { axis: { origin: applyP(m, f.axis.origin), dir: applyV(m, f.axis.dir) } } : {}) });
    }
    for (const e of body.edges) {
      if (!e.points) {
        edges.push({ ...e, ref: e.ref + sfx });
        continue;
      }
      const pts: number[] = [];
      for (let k = 0; k + 2 < e.points.length; k += 3) pts.push(...applyP(m, [e.points[k], e.points[k + 1], e.points[k + 2]]));
      edges.push({ ...e, ref: e.ref + sfx, points: pts });
    }
    if (body.bbox) {
      const { min, max } = body.bbox;
      for (let c = 0; c < 8; c++) grow(applyP(m, [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]]));
    }
    if (body.volume) {
      volume += body.volume;
      const c = applyP(m, body.com ?? (body.bbox ? [0, 1, 2].map((k) => (body.bbox!.min[k] + body.bbox!.max[k]) / 2) : [0, 0, 0]));
      for (let k = 0; k < 3; k++) com[k] += c[k] * body.volume;
    }
    area += body.area ?? 0;
    if (body.mesh && meshOk) {
      const base = pos.length / 3;
      const p = body.mesh.positions;
      for (let k = 0; k + 2 < p.length; k += 3) pos.push(...applyP(m, [p[k], p[k + 1], p[k + 2]]));
      for (let k = 0; k < body.mesh.indices.length; k++) idx.push(body.mesh.indices[k] + base);
    } else meshOk = false;
  }
  if (volume > 0) for (let k = 0; k < 3; k++) com[k] /= volume;
  return {
    id: "", name, kind: "solid", faces, edges,
    ...(box ? { bbox: box } : {}),
    ...(volume > 0 ? { volume, com } : {}),
    ...(area > 0 ? { area } : {}),
    ...(meshOk && pos.length ? { mesh: { positions: pos, indices: idx } } : {}),
  } as unknown as B;
}

// ------------------------------------------------------------------ documents

/** The least of a document these walks read: its id and its tabs' kinds and collections. */
export interface DocLike {
  id: string;
  tabs: Record<string, { name: string; kind: { type: string; collections?: Record<string, Record<string, unknown>> } }>;
}

const docInstances = (doc: DocLike, tab: string): InstanceLike[] => {
  const t = doc.tabs[tab];
  if (t?.kind.type !== "assembly") return [];
  return Object.values((t.kind.collections?.instances ?? {}) as Record<string, InstanceLike>);
};

/** An assembly tab of `doc` as the walk reads it, or null. */
export function asmDataIn(doc: DocLike & { name?: string }, tab: string): AsmData | null {
  const t = doc.tabs[tab];
  if (!t || t.kind.type !== "assembly") return null;
  const c = t.kind.collections ?? {};
  return {
    name: t.name,
    ...(doc.name ? { documentName: doc.name } : {}),
    instances: Object.values((c.instances ?? {}) as Record<string, InstanceLike>),
    connectors: Object.values((c.connectors ?? {}) as Record<string, ConnectorLike>),
  };
}

/** This document's Components whose parts the assembly uses, at any depth of its own sub-assemblies. */
export function partTabsUsed(doc: DocLike, assembly: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (tab: string) => {
    if (seen.has(tab)) return;
    seen.add(tab);
    for (const i of docInstances(doc, tab)) {
      if (isLinkedRef(i.source)) continue;
      if (i.kind === "assembly") walk(i.source.tab);
      else if (doc.tabs[i.source.tab]?.kind.type === "part_studio") out.add(i.source.tab);
    }
  };
  walk(assembly);
  return [...out];
}

/** This document's `(Component tab, configuration)` pairs used by the assembly at any depth. */
export function partConfigsUsed(doc: DocLike, assembly: string): { tab: string; configuration: string | null }[] {
  const out: { tab: string; configuration: string | null }[] = [];
  const seenTabs = new Set<string>();
  const seenPairs = new Set<string>();
  const walk = (tab: string) => {
    if (seenTabs.has(tab)) return;
    seenTabs.add(tab);
    for (const i of docInstances(doc, tab)) {
      if (isLinkedRef(i.source)) continue;
      if (i.kind === "assembly") walk(i.source.tab);
      else if (doc.tabs[i.source.tab]?.kind.type === "part_studio") {
        const cfg = i.source.configuration || null;
        const key = `${i.source.tab}\u0001${cfg ?? ""}`;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          out.push({ tab: i.source.tab, configuration: cfg });
        }
      }
    }
  };
  walk(assembly);
  return out;
}

/** A linked document's key: its id and the version read (bomRows.ts `linkedDocKey`). */
const docKey = (document: string, version: string | null | undefined) => `${document}@${version ?? "workspace"}`;

/**
 * Other documents (at versions) the assembly's sub-assemblies are read from
 * that `linked` does not hold yet: load these, then ask again (a linked
 * sub-assembly can hold sub-assemblies of its own).
 */
export function linkedNeeded<D extends DocLike>(doc: D, assembly: string, linked: Readonly<Record<string, D>>): { document: string; version: string | null }[] {
  const out = new Map<string, { document: string; version: string | null }>();
  const seen = new Set<string>();
  const walk = (d: D, tab: string, parent: SourceRef | null) => {
    const k = `${docKey(parent ? parent.document : d.id, parent ? parent.version : undefined)}/${tab}`;
    if (seen.has(k)) return;
    seen.add(k);
    for (const i of docInstances(d, tab)) {
      const s = parent ? childSource(parent, i.source) : i.source;
      if (!isLinkedRef(s)) {
        if (i.kind === "assembly") walk(d, s.tab, parent);
        continue;
      }
      const key = docKey(s.document, s.version);
      const other = linked[key];
      if (other) {
        if (i.kind === "assembly") walk(other, s.tab, s);
      } else {
        out.set(key, { document: s.document, version: s.version ?? null });
      }
    }
  };
  walk(doc, assembly, null);
  return [...out.values()];
}

// ------------------------------------------------------------------ BOM

/** gc-bom's instance and assembly shapes (bomRows.ts BomInput, with the item kind). */
export interface BomInstanceIn { source: string; kind?: "part" | "assembly"; configuration?: string; suppressed: boolean }
export interface BomAssemblyIn { properties: Record<string, unknown>; instances: BomInstanceIn[] }

/** The BOM key of a sub-assembly: its tab, and its document and version when linked. */
export const subassemblyBomKey = (s: SourceRef): string => (isLinkedRef(s) ? `asm:${s.document}@${s.version ?? "workspace"}/${s.tab}` : `asm:${s.tab}`);

/**
 * gc-bom's nested assembly definitions under one root, read synchronously:
 * `readSync` returns an assembly tab's data (or null), `partKey` names a part
 * line from its resolved source. Cycles and missing tabs stop that branch
 * (gc-bom reports cycles too); `warnings` says which.
 */
export function subassemblyBom(
  root: { key: string; name: string; instances: InstanceLike[]; source?: SourceRef },
  readSync: (ref: SourceRef) => AsmData | null,
  partKey: (src: SourceRef, inst: InstanceLike) => string,
): {
  assemblies: Record<string, BomAssemblyIn>;
  warnings: string[];
  parts: { key: string; source: SourceRef; instance: InstanceLike }[];
  visited: { key: string; source?: SourceRef; instances: InstanceLike[] }[];
} {
  const assemblies: Record<string, BomAssemblyIn> = {};
  const warnings: string[] = [];
  const parts: { key: string; source: SourceRef; instance: InstanceLike }[] = [];
  const visited: { key: string; source?: SourceRef; instances: InstanceLike[] }[] = [];
  const visit = (key: string, name: string, instances: InstanceLike[], parent: SourceRef | undefined, stack: string[]) => {
    if (assemblies[key]) return;
    visited.push({ key, source: parent, instances });
    const def: BomAssemblyIn = { properties: { name }, instances: [] };
    assemblies[key] = def;
    for (const i of instances) {
      const s = parent ? childSource(parent, i.source) : i.source;
      if (i.kind === "assembly") {
        const k = subassemblyBomKey(s);
        def.instances.push({ source: k, kind: "assembly", suppressed: !!i.suppressed });
        if (stack.includes(asmKey(s))) {
          warnings.push(`${name} contains itself through ${i.name}; that branch is left out.`);
          continue;
        }
        const data = readSync(s);
        if (!data) {
          warnings.push(`The assembly ${i.name} uses is not there; its parts are left out.`);
          assemblies[k] ??= { properties: { name: i.name }, instances: [] };
          continue;
        }
        visit(k, data.name, data.instances, s, [...stack, asmKey(s)]);
      } else {
        // `partKey` is the line's base key; a configuration makes its own line (`key@configuration`) in gc-bom.
        const k = partKey(s, i);
        parts.push({ key: k, source: s, instance: i });
        def.instances.push({ source: k, ...(s.configuration ? { configuration: s.configuration } : {}), suppressed: !!i.suppressed });
      }
    }
  };
  visit(root.key, root.name, root.instances, root.source, root.source ? [asmKey(root.source)] : []);
  return { assemblies, warnings, parts, visited };
}
