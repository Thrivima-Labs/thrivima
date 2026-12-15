/**
 * Screen-space polylines with true joins (plan §3.11; the S1 M1 critic's
 * "beads").
 *
 * LineSegments2 draws every segment as its own quad with round caps, so
 * where two segments of one curve meet, the caps overlap the neighbouring
 * segment. An opaque line hides that; a translucent one (passive sketches at
 * 60 %, previews at 85 %) blends twice there, and a sampled circle reads as a
 * string of beads, worst at DPR 2. Dropping the caps (S1 M1's flat joins)
 * still overlaps on the inside of each turn and leaves a notch outside.
 *
 * Here a segment end shared by exactly two segments is mitred: both quads
 * end on the bisector of the turn, so they meet edge to edge with no
 * overlap and no gap. Turns sharper than MITER_MAX_TURN_DEG, free ends and
 * junctions of three or more keep LineMaterial's round caps.
 *
 * Reusable for model edges (S1): `neighbourAttributes(pos)` gives any
 * segment soup its neighbours, `attachNeighbours` puts them on a
 * LineSegmentsGeometry, and `withMiterJoins` teaches a LineMaterial to use
 * them; the geometry keeps LineSegments2's Line2 picking.
 */
import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

/** Turns up to this are mitred; the miter is then at most 2 half widths long. Sharper ones get round caps. */
export const MITER_MAX_TURN_DEG = 120;
const MITER_MIN_COS = Math.cos(THREE.MathUtils.degToRad(MITER_MAX_TURN_DEG / 2));

/** Screen-constant dashes of plan §3.11, CSS px. */
export const DASH_PX = 6;
export const GAP_PX = 4;

/**
 * LineMaterial's vertex shader with mitred joins. Per segment it reads
 * `instancePrev` and `instanceNext` (the far ends of the neighbouring
 * segments) and `instanceJoin` (1 where that neighbour exists). A geometry
 * without those attributes reads `instanceJoin` (0, 0) and draws exactly as
 * before. Null when the shader no longer has the code this rewrites (a three
 * upgrade); a unit test holds the current one to it.
 */
export function miterVertexShader(vs: string): string | null {
  const glsl = MITER_MIN_COS.toFixed(6);
  const out = vs
    .replace(
      "attribute vec3 instanceEnd;",
      "attribute vec3 instanceEnd;\nattribute vec3 instancePrev;\nattribute vec3 instanceNext;\nattribute vec2 instanceJoin;",
    )
    .replace(
      "vec2 offset = vec2( dir.y, - dir.x );",
      /* glsl */ `vec2 offset = vec2( dir.y, - dir.x );
				// Mitre this end against its neighbour: both segments end on the
				// bisector of the turn (aspect-corrected NDC, like dir and offset).
				bool joined = false;
				bool atStart = position.y < 0.5;
				if ( ( atStart ? instanceJoin.x : instanceJoin.y ) > 0.5 ) {
					vec4 nbClip = projectionMatrix * ( modelViewMatrix * vec4( atStart ? instancePrev : instanceNext, 1.0 ) );
					if ( nbClip.w > 0.0 ) {
						vec2 nb = nbClip.xy / nbClip.w;
						vec2 nd = atStart ? ndcStart.xy - nb : nb - ndcEnd.xy;
						nd.x *= aspect;
						float nl = length( nd );
						vec2 bis = offset + ( nl > 0.0 ? vec2( nd.y, - nd.x ) / nl : offset );
						float bl = length( bis );
						float m = bl > 0.0 ? dot( bis / bl, offset ) : 0.0;
						if ( nl > 0.0 && m > ${glsl} ) {
							offset = ( bis / bl ) / m;
							joined = true;
						}
					}
				}`,
    )
    .replace("if ( position.y < 0.0 ) {\n\n\t\t\t\t\toffset += - dir;", "if ( ! joined && position.y < 0.0 ) {\n\n\t\t\t\t\toffset += - dir;")
    .replace("} else if ( position.y > 1.0 ) {\n\n\t\t\t\t\toffset += dir;", "} else if ( ! joined && position.y > 1.0 ) {\n\n\t\t\t\t\toffset += dir;");
  const ok =
    out.includes("attribute vec2 instanceJoin;") &&
    out.includes("bool joined = false;") &&
    out.includes("if ( ! joined && position.y < 0.0 )") &&
    out.includes("} else if ( ! joined && position.y > 1.0 )");
  return ok ? out : null;
}

let miterWarned = false;

/** Teaches `m` the mitred joins of `miterVertexShader`; returns it. */
export function withMiterJoins<M extends LineMaterial>(m: M): M {
  // What a geometry without the join attributes reads: no joins, round caps as before.
  Object.assign(m.defaultAttributeValues, { instanceJoin: [0, 0], instancePrev: [0, 0, 0], instanceNext: [0, 0, 0] });
  m.onBeforeCompile = (shader) => {
    const vs = miterVertexShader(shader.vertexShader);
    if (vs) shader.vertexShader = vs;
    else if (!miterWarned) {
      miterWarned = true;
      console.warn("polylines: LineMaterial could not be taught mitred joins; translucent curves will look beaded");
    }
  };
  m.customProgramCacheKey = () => "graphicad-miter-joins";
  return m;
}

/** Floats per segment in a `PolylineBatch` buffer: start, end, prev, next (xyz), join flags, dash distances. */
const STRIDE = 16;

/** Interleaved join attributes on `buffer` at `offset` (prev xyz, next xyz, join xy), as `withMiterJoins` reads them. */
function setJoinAttributes(g: THREE.InstancedBufferGeometry, buffer: THREE.InstancedInterleavedBuffer, offset: number) {
  g.setAttribute("instancePrev", new THREE.InterleavedBufferAttribute(buffer, 3, offset));
  g.setAttribute("instanceNext", new THREE.InterleavedBufferAttribute(buffer, 3, offset + 3));
  g.setAttribute("instanceJoin", new THREE.InterleavedBufferAttribute(buffer, 2, offset + 6));
}

let scratchCap = 0;
let scratchKx = new Float64Array(0);
let scratchKy = new Float64Array(0);
let scratchKz = new Float64Array(0);
let scratchEndA = new Int32Array(0);
let scratchEndB = new Int32Array(0);

function ensureNeighbourScratch(cap: number) {
  if (cap <= scratchCap) return;
  scratchKx = new Float64Array(cap);
  scratchKy = new Float64Array(cap);
  scratchKz = new Float64Array(cap);
  scratchEndA = new Int32Array(cap);
  scratchEndB = new Int32Array(cap);
  scratchCap = cap;
}

/**
 * Join attributes for segment soup (`pos`: x0 y0 z0 x1 y1 z1 per segment),
 * as an instanced buffer of 8 floats per segment to attach with
 * `attachNeighbours`. Ends are matched by position (1e-4 units, like
 * EdgesGeometry); an end shared by exactly two segments joins them.
 */
export function neighbourAttributes(pos: ArrayLike<number>): Float32Array {
  const n = Math.floor(pos.length / 6);
  const out = new Float32Array(n * 8);
  if (n <= 0) return out;

  // Open-addressed table over quantized coordinates avoids allocating a string
  // key and array per endpoint when building B-rep edges for large assemblies.
  let cap = 8;
  const minCap = n * 4;
  while (cap < minCap && cap < (1 << 28)) cap <<= 1;
  const mask = cap - 1;
  ensureNeighbourScratch(cap);
  const kx = scratchKx;
  const ky = scratchKy;
  const kz = scratchKz;
  const endA = scratchEndA;
  const endB = scratchEndB;
  endA.fill(-1, 0, cap);

  const totalEnds = n * 2;
  for (let e = 0; e < totalEnds; e++) {
    const o = e * 3;
    const qx = Math.round(pos[o] * 1e4) || 0;
    const qy = Math.round(pos[o + 1] * 1e4) || 0;
    const qz = Math.round(pos[o + 2] * 1e4) || 0;
    let slot = (Math.imul(qx | 0, 73856093) ^ Math.imul(qy | 0, 19349663) ^ Math.imul(qz | 0, 83492791)) & mask;
    while (true) {
      const a = endA[slot];
      if (a === -1) {
        kx[slot] = qx;
        ky[slot] = qy;
        kz[slot] = qz;
        endA[slot] = e;
        endB[slot] = -1;
        break;
      }
      if (kx[slot] === qx && ky[slot] === qy && kz[slot] === qz) {
        const b = endB[slot];
        if (b === -1) endB[slot] = e;
        else if (b >= 0) endB[slot] = -2;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }

  for (let slot = 0; slot < cap; slot++) {
    const e1 = endA[slot];
    if (e1 < 0) continue;
    const e2 = endB[slot];
    if (e2 < 0 || (e1 >> 1) === (e2 >> 1)) continue;
    // End e of segment s is 2s (start) or 2s + 1 (end); `e ^ 1` is the far end of e's segment.
    const s1 = e1 >> 1;
    const f1 = (e2 ^ 1) * 3;
    const slot1 = s1 * 8 + ((e1 & 1) === 0 ? 0 : 3);
    out[slot1] = pos[f1];
    out[slot1 + 1] = pos[f1 + 1];
    out[slot1 + 2] = pos[f1 + 2];
    out[s1 * 8 + 6 + (e1 & 1)] = 1;

    const s2 = e2 >> 1;
    const f2 = (e1 ^ 1) * 3;
    const slot2 = s2 * 8 + ((e2 & 1) === 0 ? 0 : 3);
    out[slot2] = pos[f2];
    out[slot2 + 1] = pos[f2 + 1];
    out[slot2 + 2] = pos[f2 + 2];
    out[s2 * 8 + 6 + (e2 & 1)] = 1;
  }
  return out;
}

/** Puts `neighbourAttributes(pos)` on a LineSegmentsGeometry made from the same `pos`. */
export function attachNeighbours(g: LineSegmentsGeometry, neighbours: Float32Array) {
  setJoinAttributes(g, new THREE.InstancedInterleavedBuffer(neighbours, 8, 1), 0);
}

const HALF = 2 ** 25;

/**
 * A polyline end as a map key, matched at 1e-4 units: a number while the
 * point is within ±3.3 m of the origin (so redrawing builds no strings), a
 * string beyond.
 */
function endKey(x: number, y: number): number | string {
  const qx = Math.round(x * 1e4), qy = Math.round(y * 1e4);
  if (qx > -HALF && qx < HALF && qy > -HALF && qy < HALF) return (qx + HALF) * 2 * HALF + (qy + HALF);
  return `${qx},${qy}`;
}

/** How a batch of polylines looks. Widths are CSS px. */
export interface PolylineStyle {
  color: THREE.Color;
  opacity: number;
  width: number;
  dashed: boolean;
  /** Active sketches draw over everything; passive ones are hidden by solids in front of them. */
  depthTest: boolean;
  /** A line 2 px wider drawn under this one (plan §3.6 halo), or null. */
  halo: { color: THREE.Color; alpha: number; extra?: number } | null;
  /** Depth-tested batches: where a solid hides a curve, it is drawn dashed at this opacity; 0 draws nothing there. */
  hiddenOpacity: number;
}

const noRaycast = () => undefined;

/** A LineSegments2 that never answers a raycaster (sketch picking goes through hit tests and pickable sources). */
function lineObject(geometry: LineSegmentsGeometry, material: LineMaterial): LineSegments2 {
  const o = new LineSegments2(geometry, material);
  o.raycast = noRaycast;
  o.userData.noAO = true;
  o.visible = false;
  return o;
}

function lineMaterial(): LineMaterial {
  return withMiterJoins(new LineMaterial({ worldUnits: false, transparent: true, depthWrite: false, toneMapped: false }));
}

/**
 * One draw call's worth of 2D polylines (plane coordinates, at z = 0 of the
 * parent's frame), kept in a persistent buffer: redrawing a scene with the
 * same number of segments allocates nothing on the CPU or the GPU, which is
 * what keeps a sketch drag inside its 8 ms budget (CLAUDE.md). Optional
 * passes share the buffer: a halo under the line, and the dashed hidden part
 * of a depth-tested line.
 *
 * Usage per scene: `begin()`, `add()` each polyline, `end()`.
 */
export class PolylineBatch {
  readonly line: LineSegments2;
  readonly halo: LineSegments2;
  readonly hidden: LineSegments2;
  private geometry: LineSegmentsGeometry;
  private buffer!: THREE.InstancedInterleavedBuffer;
  private data = new Float32Array(0);
  private count = 0;
  /** Each polyline's first and last segment, to join polylines that meet end to end. */
  private chains: number[] = [];
  private chainCount = 0;
  private readonly ends = new Map<number | string, number>();
  private minX = 0;
  private minY = 0;
  private maxX = 0;
  private maxY = 0;
  private style: PolylineStyle;

  /**
   * `worldPerPixel` is read just before each draw, so dashes stay
   * `DASH_PX`/`GAP_PX` long on screen at any zoom without a rebuild.
   */
  constructor(style: PolylineStyle, private worldPerPixel: () => number) {
    this.geometry = this.allocate(64);
    this.line = lineObject(this.geometry, lineMaterial());
    this.halo = lineObject(this.geometry, lineMaterial());
    this.hidden = lineObject(this.geometry, lineMaterial());
    this.hidden.material.depthFunc = THREE.GreaterDepth;
    this.hidden.material.dashed = true;
    for (const o of [this.line, this.halo, this.hidden]) {
      o.onBeforeRender = (renderer) => {
        // LineSegments2's own hook: the resolution its screen-space widths need.
        LineSegments2.prototype.onBeforeRender.call(o, renderer);
        const m = o.material;
        if (m.dashed) {
          const wpp = this.worldPerPixel();
          m.dashSize = DASH_PX * wpp;
          m.gapSize = GAP_PX * wpp;
        }
      };
    }
    this.style = style;
    this.setStyle(style);
  }

  get objects(): readonly LineSegments2[] {
    return [this.halo, this.hidden, this.line];
  }

  /** Draw order: the halo under every line of the layer, the line with its look. */
  setOrder(line: number, halo: number) {
    this.line.renderOrder = line;
    this.hidden.renderOrder = line;
    this.halo.renderOrder = halo;
  }

  /** Restyle without touching the geometry (theme changes, state changes). */
  setStyle(s: PolylineStyle) {
    this.style = s;
    const apply = (m: LineMaterial, color: THREE.Color, opacity: number, width: number, dashed: boolean) => {
      if (!m.color.equals(color)) m.color.copy(color);
      m.opacity = opacity;
      m.linewidth = width;
      if (m.dashed !== dashed) m.dashed = dashed;
      if (m.depthTest !== s.depthTest) m.depthTest = s.depthTest;
      // A passive sketch lies on faces: pull it in front of the coplanar face
      // (faces push themselves back by 1/1), so the face never covers it.
      m.polygonOffset = s.depthTest;
      m.polygonOffsetFactor = s.depthTest ? -1 : 0;
      m.polygonOffsetUnits = s.depthTest ? -4 : 0;
    };
    apply(this.line.material, s.color, s.opacity, s.width, s.dashed);
    if (s.halo) apply(this.halo.material, s.halo.color, s.halo.alpha * s.opacity, s.width + (s.halo.extra ?? 2), s.dashed);
    apply(this.hidden.material, s.color, s.opacity * s.hiddenOpacity, Math.min(s.width, 1), true);
    this.showPasses();
  }

  private showPasses() {
    const any = this.count > 0;
    this.line.visible = any;
    this.halo.visible = any && !!this.style.halo;
    this.hidden.visible = any && this.style.depthTest && this.style.hiddenOpacity > 0;
  }

  private allocate(capacity: number): LineSegmentsGeometry {
    this.data = new Float32Array(capacity * STRIDE);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE, 1).setUsage(THREE.DynamicDrawUsage);
    const g = new LineSegmentsGeometry();
    g.setAttribute("instanceStart", new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    g.setAttribute("instanceEnd", new THREE.InterleavedBufferAttribute(this.buffer, 3, 3));
    setJoinAttributes(g, this.buffer, 6);
    g.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(this.buffer, 1, 14));
    g.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(this.buffer, 1, 15));
    g.instanceCount = 0;
    // Set by `end()`; never computed from the buffer, whose tail holds stale segments.
    g.boundingBox = new THREE.Box3();
    g.boundingSphere = new THREE.Sphere();
    return g;
  }

  /** Room for `segments`, keeping what is written so far. Grows by doubling, so growth is rare. */
  private reserve(segments: number) {
    const capacity = this.data.length / STRIDE;
    if (segments <= capacity) return;
    const old = this.data;
    const oldGeometry = this.geometry;
    this.geometry = this.allocate(Math.max(segments, capacity * 2));
    this.data.set(old.subarray(0, this.count * STRIDE));
    for (const o of this.objects) o.geometry = this.geometry;
    oldGeometry.dispose();
  }

  get segments() {
    return this.count;
  }

  /** Floats the batch can hold before it grows (tests check that redraws do not). */
  get capacity() {
    return this.data.length / STRIDE;
  }

  begin() {
    this.count = 0;
    this.chainCount = 0;
    this.minX = this.minY = Infinity;
    this.maxX = this.maxY = -Infinity;
  }

  /** A polyline in plane coordinates. Repeated points are skipped; a polyline whose ends meet is closed. */
  add(pts: ReadonlyArray<readonly [number, number]>) {
    if (pts.length < 2) return;
    this.reserve(this.count + pts.length - 1);
    const d = this.data;
    const first = this.count;
    let dist = 0;
    let ax = pts[0][0], ay = pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const bx = pts[i][0], by = pts[i][1];
      const len = Math.hypot(bx - ax, by - ay);
      if (!(len > 1e-9)) continue;
      const o = this.count * STRIDE;
      d[o] = ax; d[o + 1] = ay; d[o + 2] = 0;
      d[o + 3] = bx; d[o + 4] = by; d[o + 5] = 0;
      // No neighbours yet: prev = start, next = end, join flags 0.
      d[o + 6] = ax; d[o + 7] = ay; d[o + 8] = 0;
      d[o + 9] = bx; d[o + 10] = by; d[o + 11] = 0;
      d[o + 12] = 0; d[o + 13] = 0;
      d[o + 14] = dist;
      dist += len;
      d[o + 15] = dist;
      if (this.count > first) {
        // Joined to the previous segment of this polyline.
        const p = o - STRIDE;
        d[o + 6] = d[p]; d[o + 7] = d[p + 1];
        d[o + 12] = 1;
        d[p + 9] = bx; d[p + 10] = by;
        d[p + 13] = 1;
      }
      if (ax < this.minX) this.minX = ax;
      if (ax > this.maxX) this.maxX = ax;
      if (ay < this.minY) this.minY = ay;
      if (ay > this.maxY) this.maxY = ay;
      ax = bx;
      ay = by;
      this.count++;
    }
    if (this.count === first) return;
    if (ax < this.minX) this.minX = ax;
    if (ax > this.maxX) this.maxX = ax;
    if (ay < this.minY) this.minY = ay;
    if (ay > this.maxY) this.maxY = ay;
    this.chains[this.chainCount * 2] = first;
    this.chains[this.chainCount * 2 + 1] = this.count - 1;
    this.chainCount++;
  }

  /** Joins polylines that meet end to end (exactly two ends at a point), uploads, and shows the batch if it has anything. */
  end() {
    this.joinChains();
    const g = this.geometry;
    g.instanceCount = this.count;
    if (this.count > 0) {
      this.buffer.clearUpdateRanges();
      this.buffer.addUpdateRange(0, this.count * STRIDE);
      this.buffer.needsUpdate = true;
      g.boundingBox!.min.set(this.minX, this.minY, 0);
      g.boundingBox!.max.set(this.maxX, this.maxY, 0);
      g.boundingBox!.getBoundingSphere(g.boundingSphere!);
    } else {
      g.boundingBox!.makeEmpty();
      g.boundingSphere!.makeEmpty();
    }
    this.showPasses();
  }

  /** Mitres the ends of different polylines (or both ends of one closed polyline) that meet. */
  private joinChains() {
    const ends = this.ends;
    ends.clear();
    const d = this.data;
    // Value: the first end's code (segment * 2, + 1 for a segment's end), -1 once two ends
    // are joined there, -2 once a third arrives.
    let junctions = false;
    const visit = (code: number) => {
      const o = (code >> 1) * STRIDE + ((code & 1) === 0 ? 0 : 3);
      const k = endKey(d[o], d[o + 1]);
      const seen = ends.get(k);
      if (seen === undefined) ends.set(k, code);
      else if (seen >= 0) {
        this.joinEnds(seen, code);
        ends.set(k, -1);
      } else {
        ends.set(k, -2);
        junctions = true;
      }
    };
    for (let c = 0; c < this.chainCount; c++) {
      visit(this.chains[c * 2] * 2);
      visit(this.chains[c * 2 + 1] * 2 + 1);
    }
    // A third end at a joined point undoes that join: junctions keep their caps.
    if (junctions) {
      for (let c = 0; c < this.chainCount; c++) {
        for (let side = 0; side < 2; side++) {
          const code = side === 0 ? this.chains[c * 2] * 2 : this.chains[c * 2 + 1] * 2 + 1;
          const o = (code >> 1) * STRIDE + ((code & 1) === 0 ? 0 : 3);
          if (ends.get(endKey(d[o], d[o + 1])) === -2) d[(code >> 1) * STRIDE + 12 + (code & 1)] = 0;
        }
      }
    }
  }

  /** Sets each end's neighbour to the far end of the other's segment. */
  private joinEnds(a: number, b: number) {
    const d = this.data;
    for (const [mine, theirs] of [[a, b], [b, a]]) {
      const s = (mine >> 1) * STRIDE;
      const far = (theirs >> 1) * STRIDE + ((theirs & 1) === 0 ? 3 : 0);
      const slot = s + ((mine & 1) === 0 ? 6 : 9);
      d[slot] = d[far];
      d[slot + 1] = d[far + 1];
      d[slot + 2] = d[far + 2];
      d[s + 12 + (mine & 1)] = 1;
    }
  }

  /** The segment pairs and join flags as written (tests). */
  segmentData(): Float32Array {
    return this.data.subarray(0, this.count * STRIDE);
  }

  dispose() {
    this.geometry.dispose();
    for (const o of this.objects) o.material.dispose();
  }
}
