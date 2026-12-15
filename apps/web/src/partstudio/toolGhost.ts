/**
 * A ghost of an extrude's tool while its dialog is open (AirPods-style build
 * report): where the cutting prism sits, drawn from the draft's own values, so
 * it moves the moment the start offset, Opposite direction or the end type
 * change, before the rebuild answers. A cut that misses the part, or a start
 * offset on the wrong side, is then plain to see.
 *
 * The span follows gc-features regen.rs: `flip_rule` for the direction (a
 * Remove saved before it went against the normal by default) and `offset_rule`
 * for the start offset (2: along the sketch normal, from the sketch plane;
 * before it: along the extrude, so Opposite direction flipped it). Through all
 * uses the kernel's length. A Remove from a plane may still be moved to the
 * other side by the rebuild when its own side has no material (F17); the
 * ghost shows the side the values ask for.
 */
import * as THREE from "three";
import type { ParamValue } from "../doc/types";
import type { ViewBody } from "../viewport/types";
import type { RegenBody } from "./regen";
import { loopPolyline, type Frame, type Region } from "./sketch/sketchModel";

type P = Record<string, ParamValue | undefined>;

const choice = (v: ParamValue | undefined, d: string) => (v?.t === "choice" ? v.v : d);
const text = (v: ParamValue | undefined): string => (v?.t === "expr" || v?.t === "text" ? v.v : "");
const stamp = (v: ParamValue | undefined) => (v?.t === "json" && typeof v.v === "number" ? v.v : 1);

/** The kernel's Through all length (regen.rs `through_length`) from the parts' vertices. */
export function throughLength(bodies: readonly Pick<ViewBody, "positions">[]): number {
  let d = 100;
  for (const b of bodies) {
    const p = b.positions;
    if (!p.length) continue;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[i + k]);
        hi[k] = Math.max(hi[k], p[i + k]);
      }
    }
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const far = Math.max(...lo.map(Math.abs), ...hi.map(Math.abs));
    d = Math.max(d, diag * 2 + far * 2);
  }
  return d;
}

/**
 * Where the tool lies along the sketch normal, as [from, to] mm from the sketch plane
 * (from < to); null when it cannot be told yet (a value that does not evaluate, Up to face).
 */
export function toolSpan(p: P, length: (t: string) => number | null, through: number): [number, number] | null {
  const end = choice(p.end, "blind");
  const flip = p.flip?.t === "bool" && p.flip.v;
  const against = stamp(p.flip_rule) < 2 && choice(p.operation, "new") === "remove" ? !flip : flip;
  const sign = against ? -1 : 1;
  const raw = text(p.start_offset).trim();
  const offset = raw ? length(raw) : 0;
  if (offset == null) return null;
  const s0 = stamp(p.offset_rule) >= 2 ? offset : sign * offset;
  const span = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);
  switch (end) {
    case "through_all":
      return span(s0, s0 + sign * through);
    case "through_all_both":
      return [s0 - through, s0 + through];
    case "blind":
    case "symmetric": {
      const d = length(text(p.depth));
      if (d == null || !(d > 0)) return null;
      return end === "symmetric" ? [s0 - d / 2, s0 + d / 2] : span(s0, s0 + sign * d);
    }
    default:
      return null;
  }
}

/** The prism over one region between `span` along the frame's normal, as a translucent preview body. */
export function ghostBody(id: string, frame: Frame, region: Region, span: [number, number]): RegenBody | null {
  const outer = loopPolyline(region.outer.segs);
  if (outer.length < 3 || !(span[1] - span[0] > 1e-9)) return null;
  const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of region.holes) {
    const pts = loopPolyline(h.segs);
    if (pts.length >= 3) shape.holes.push(new THREE.Path(pts.map(([x, y]) => new THREE.Vector2(x, y))));
  }
  const geo = new THREE.ExtrudeGeometry(shape, { depth: span[1] - span[0], bevelEnabled: false, curveSegments: 1 });
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...frame.x), new THREE.Vector3(...frame.y), new THREE.Vector3(...frame.n));
  m.setPosition(new THREE.Vector3(...frame.origin).addScaledVector(new THREE.Vector3(...frame.n), span[0]));
  geo.applyMatrix4(m);
  const positions = new Float32Array(geo.getAttribute("position").array);
  const normals = new Float32Array(geo.getAttribute("normal").array);
  geo.dispose();
  const indices = new Uint32Array(positions.length / 3).map((_, i) => i);
  return { id, name: "Tool preview", positions, normals, indices, ghost: true, role: "preview-remove", kind: "solid", faceInfo: [] };
}

export interface GhostSources {
  frameOf(sketchId: string): Frame | null;
  regionsOf(sketchId: string): Region[] | undefined;
  length(text: string): number | null;
  bodies: readonly Pick<ViewBody, "positions">[];
}

/** The tool ghosts of an extrude draft that removes or intersects; none for other features. */
export function toolGhosts(kind: string, p: P, s: GhostSources): RegenBody[] {
  if (kind !== "extrude" || !["remove", "intersect"].includes(choice(p.operation, "new"))) return [];
  const span = toolSpan(p, s.length, throughLength(s.bodies));
  if (!span) return [];
  const out: RegenBody[] = [];
  for (const ref of p.profiles?.t === "refs" ? p.profiles.v : []) {
    const m = /^region:([^:]+):(.+)$/.exec(ref);
    const frame = m && s.frameOf(m[1]);
    const region = m && s.regionsOf(m[1])?.find((r) => r.id === m[2]);
    const g = frame && region ? ghostBody(`toolghost:${ref}`, frame, region, span) : null;
    if (g) out.push(g);
  }
  return out;
}
