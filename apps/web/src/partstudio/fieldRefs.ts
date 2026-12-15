/**
 * What a canvas pick puts into a dialog's selection field, and what a field's
 * references light up on the model.
 *
 * A "Features or parts" field (patterns, mirror) takes a face as the feature
 * that made it: clicking a hole's wall picks "Hole 1", the way one points at
 * a feature on the model. A face of a feature that made a part picks that
 * part, because repeating the feature and copying the part are the same then.
 */
import { acceptsRef, facesOfFeature, featureOfFace } from "./references";
import type { Select } from "./catalog";

interface BodyFaces {
  id: string;
  kind?: string;
  faces?: { ref: string }[];
}

export function refForField(select: Select, ref: string, bodies: readonly BodyFaces[]): string | null {
  // R7-A: a click on a surface takes the whole surface (SolidWorks); a face of a solid stays one face.
  if (select === "surfaces" && ref.startsWith("face:")) {
    const body = bodies.find((b) => b.faces?.some((f) => f.ref === ref));
    return body?.kind === "surface" ? `body:${body.id}` : ref;
  }
  if (acceptsRef(select, ref)) return ref;
  if (select !== "features" || !ref.startsWith("face:")) return null;
  const fid = featureOfFace(ref);
  if (!fid) return null;
  const body = bodies.find((b) => b.faces?.some((f) => f.ref === ref));
  if (body && (body.id === fid || body.id.startsWith(`${fid}.`))) return `body:${body.id}`;
  return `feature:${fid}`;
}

/** Refs the viewport can light: a feature becomes the faces it made; anything else stays as it is. */
export function expandRefs(refs: readonly string[], bodies: readonly BodyFaces[]): string[] {
  return refs.flatMap((r) => (r.startsWith("feature:") ? facesOfFeature(bodies, r.slice(8)) : [r]));
}
