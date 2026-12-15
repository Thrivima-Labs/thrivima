/**
 * Pre-C1 shapes the Viewport keeps accepting while consumers migrate to the
 * contract in ./types (plan §4.0 rule 2). Everything here is deleted in
 * integration week, together with the re-exports in ./Viewport.
 */
import type { PickHit, Vec3 } from "./types";

/**
 * @deprecated The hit shape that `PickHit` from "./Viewport" still names, so
 * callers that build one by hand keep compiling. New code imports `PickHit`
 * from "./types".
 */
export interface LegacyPickHit {
  body: string;
  face?: string;
  edge?: string;
  point: Vec3;
  normal?: Vec3;
}

/**
 * What the Viewport hands to its callbacks during the migration: a C1 hit
 * that also carries the pre-C1 fields. Every hit belongs to a body until
 * plane and sketch picking land (S1 M2).
 */
export type ViewportHit = PickHit & LegacyPickHit;
