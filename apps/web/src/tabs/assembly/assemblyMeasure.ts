/**
 * Assembly measurement (Measure tool & quick pair distance):
 * resolves any assembly pick (face, edge, vertex, whole instance, or
 * sub-assembly child) into its live world-space geometry using the instance's
 * current pose (solved, animated, dragged, or exploded), then delegates to
 * Part Studio's exact distance & quick-measure engines (`distance.ts`,
 * `measure.ts`). Each pick is resolved against its own placed body so two
 * instances of the exact same part never collide on identical local refs.
 */
import { leafPose } from "@graphicad/ai-core/src/drawList";
import { measurePicks, pickOf, type PairMeasure } from "../../partstudio/distance";
import { faceKind, measureSelection, type MeasureReadout } from "../../partstudio/measure";
import type { RegenBody } from "../../partstudio/regen";
import type { LengthUnit } from "../../ui/format";
import type { PickHit } from "../../viewport/types";
import { displayName, toViewMatrix, type Instance, type M16 } from "./model";
import { splitChildRef, type LeafDraw } from "./subassembly";

export interface AssemblyMeasureContext {
  instById: ReadonlyMap<string, Instance>;
  poseOf: (inst: Instance) => M16;
  bodyOf: (inst: Instance) => RegenBody | undefined;
  subLeavesOf?: (instId: string) => readonly LeafDraw[] | undefined;
}

export interface ParsedAssemblyRef {
  kind: "body" | "face" | "edge" | "vertex";
  instanceId: string;
  /** Local ref on the resolved body ("body:<id>", "face:<…>", "edge:<…>", "vertex:<…>"). */
  localRef: string;
  /** Child leaf path inside a sub-assembly ("arm/servo"), or null for a direct part. */
  subPath: string | null;
}

/** Parse any assembly pick ref into its instance id, sub-assembly leaf path, and local ref. */
export function parseAssemblyMeasureRef(ref: string): ParsedAssemblyRef | null {
  if (!ref) return null;
  if (ref.startsWith("body:")) {
    const instanceId = ref.slice(5);
    return instanceId ? { kind: "body", instanceId, localRef: ref, subPath: null } : null;
  }
  const slash = ref.indexOf("/");
  if (slash < 0) {
    if (ref.includes(":")) return null;
    return { kind: "body", instanceId: ref, localRef: `body:${ref}`, subPath: null };
  }
  const instanceId = ref.slice(0, slash);
  const tail = ref.slice(slash + 1);
  if (!instanceId || !tail) return null;
  const child = splitChildRef(tail);
  const raw = child ? child.ref : tail;
  const subPath = child ? child.path : null;
  if (raw === "body") {
    return { kind: "body", instanceId, localRef: `body:${instanceId}`, subPath };
  }
  const kind = raw.startsWith("face:") ? "face" : raw.startsWith("edge:") ? "edge" : raw.startsWith("vertex:") ? "vertex" : null;
  if (!kind) return null;
  return { kind, instanceId, localRef: raw, subPath };
}

/** Convert a viewport `PickHit` in Assembly Measure mode into a canonical assembly measure ref. */
export function normalizeAssemblyPick(hit: PickHit | null): string | null {
  if (!hit) return null;
  if ((hit.kind === "face" || hit.kind === "edge" || hit.kind === "vertex") && hit.ref && parseAssemblyMeasureRef(hit.ref)) {
    return hit.ref;
  }
  if (hit.body && !hit.body.endsWith("#ghost") && !hit.body.endsWith("#was")) {
    return `body:${hit.body}`;
  }
  return null;
}

/** Ref format expected by Viewport `highlights` (bare instance id → `body:<id>`, geometry refs stay as-is). */
export function highlightRefOf(ref: string): string {
  if (ref.includes("/") || ref.includes(":")) return ref;
  return `body:${ref}`;
}

interface ResolvedTarget {
  placedBody: RegenBody;
  localRef: string;
  parsed: ParsedAssemblyRef;
  inst: Instance;
  leafName: string | null;
}

function resolveTarget(ref: string, ctx: AssemblyMeasureContext): ResolvedTarget | null {
  const parsed = parseAssemblyMeasureRef(ref);
  if (!parsed) return null;
  const inst = ctx.instById.get(parsed.instanceId);
  if (!inst || inst.suppressed) return null;
  const pose = ctx.poseOf(inst);

  if (parsed.subPath) {
    const leaf = ctx.subLeavesOf?.(inst.id)?.find((d) => d.leaf.path === parsed.subPath);
    if (leaf) {
      const id = `${inst.id}~${leaf.leaf.path}`;
      const localRef = parsed.kind === "body" ? `body:${id}` : parsed.localRef;
      const placedBody: RegenBody = { ...leaf.body, id, matrix: toViewMatrix(leafPose(pose, leaf.leaf)) };
      const leafLabel = leaf.leaf.names?.at(-1) ?? leaf.leaf.path.split("/").at(-1) ?? null;
      return { placedBody, localRef, parsed, inst, leafName: leafLabel };
    }
    // Fallback when sub-assembly is represented by its merged body (whose faces/edges carry `~path`).
    const merged = ctx.bodyOf(inst);
    if (!merged) return null;
    const tail = ref.slice(ref.indexOf("/") + 1);
    const placedBody: RegenBody = { ...merged, id: inst.id, matrix: toViewMatrix(pose) };
    return { placedBody, localRef: parsed.kind === "body" ? `body:${inst.id}` : tail, parsed, inst, leafName: parsed.subPath.split("/").at(-1) ?? null };
  }

  const body = ctx.bodyOf(inst);
  if (!body) return null;
  const placedBody: RegenBody = { ...body, id: inst.id, matrix: toViewMatrix(pose) };
  const localRef = parsed.kind === "body" ? `body:${inst.id}` : parsed.localRef;
  return { placedBody, localRef, parsed, inst, leafName: null };
}

/** Human-readable name for a pick in Assembly ("Planar face · Plate 1", "Edge · Bolt 2", "Frame"). */
export function describeAssemblyMeasureRef(ref: string, ctx: AssemblyMeasureContext): string {
  const target = resolveTarget(ref, ctx);
  if (!target) {
    const parsed = parseAssemblyMeasureRef(ref);
    const inst = parsed ? ctx.instById.get(parsed.instanceId) : undefined;
    return inst ? displayName(inst.name) : ref;
  }
  const baseName = displayName(target.inst.name);
  const owner = target.leafName ? `${baseName} / ${target.leafName}` : baseName;
  if (target.parsed.kind === "body") return owner;
  if (target.parsed.kind === "vertex") return `Vertex · ${owner}`;
  if (target.parsed.kind === "edge") return `Edge · ${owner}`;
  const info = target.placedBody.faceInfo.find((f) => f.ref === target.localRef);
  return `${faceKind(info)} · ${owner}`;
}

/** Single-entity quick measurement in world coordinates (area, diameter, length, vertex X/Y/Z, or part size & volume). */
export function measureAssemblySingle(ref: string, ctx: AssemblyMeasureContext, units: LengthUnit = "mm"): MeasureReadout | null {
  const target = resolveTarget(ref, ctx);
  if (!target) return null;
  return measureSelection([target.placedBody], [target.localRef], units);
}

/** Exact world-space minimum, maximum, centre-to-centre distance and angle between any two assembly picks. */
export function measureAssemblyPair(refA: string, refB: string, ctx: AssemblyMeasureContext): PairMeasure | null {
  if (refA === refB) return null;
  const a = resolveTarget(refA, ctx);
  const b = resolveTarget(refB, ctx);
  if (!a || !b) return null;
  const pickA = pickOf([a.placedBody], null, a.localRef);
  const pickB = pickOf([b.placedBody], null, b.localRef);
  if (!pickA || !pickB) return null;
  return measurePicks(pickA, pickB);
}
