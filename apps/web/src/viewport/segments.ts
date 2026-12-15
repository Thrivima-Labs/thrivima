/**
 * Screen-space line segments that are rewritten in place (plan §3.6:
 * "highlight objects are allocated once and updated in place"). Hover
 * changes the highlighted face or edge up to once per frame; rebuilding a
 * LineSegmentsGeometry each time allocated and uploaded new buffers on every
 * pointer move. A SegmentBuffer keeps one instanced buffer per line set,
 * grows it by doubling, and draws only the segments in use.
 *
 * Each segment also carries its distance along its polyline, so dashed
 * materials (the hidden pass of a selected edge, preview outlines) dash
 * evenly across the many short segments of a tessellated curve.
 */
import * as THREE from "three";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

/** Floats per segment: start xyz, end xyz. */
const STRIDE = 6;

export class SegmentBuffer {
  readonly geometry = new LineSegmentsGeometry();
  private positions = new Float32Array(0);
  private distances = new Float32Array(0);
  private posBuffer: THREE.InstancedInterleavedBuffer | null = null;
  private distBuffer: THREE.InstancedInterleavedBuffer | null = null;
  private n = 0;
  /** Segments written since `begin`. */
  get count() {
    return this.n;
  }

  /** Starts a new set of segments (nothing is drawn until `commit`). */
  begin() {
    this.n = 0;
  }

  /**
   * Appends a polyline (xyz triples) as segments; `closed` joins its last
   * point to its first. Distances run on from 0 along the polyline.
   */
  polyline(points: ArrayLike<number>, closed = false) {
    const m = Math.floor(points.length / 3);
    const segs = closed ? m : m - 1;
    if (segs <= 0) return;
    this.reserve(this.n + segs);
    let d = 0;
    for (let i = 0; i < segs; i++) {
      const a = i * 3, b = ((i + 1) % m) * 3;
      const o = (this.n + i) * STRIDE;
      const p = this.positions;
      p[o] = points[a]; p[o + 1] = points[a + 1]; p[o + 2] = points[a + 2];
      p[o + 3] = points[b]; p[o + 4] = points[b + 1]; p[o + 5] = points[b + 2];
      const len = Math.hypot(points[b] - points[a], points[b + 1] - points[a + 1], points[b + 2] - points[a + 2]);
      this.distances[(this.n + i) * 2] = d;
      this.distances[(this.n + i) * 2 + 1] = d += len;
    }
    this.n += segs;
  }

  /** Uploads what was written since `begin` and draws exactly that. */
  commit() {
    if (this.posBuffer && this.distBuffer) {
      // Only the part in use goes to the GPU.
      this.posBuffer.clearUpdateRanges();
      this.posBuffer.addUpdateRange(0, this.n * STRIDE);
      this.posBuffer.needsUpdate = true;
      this.distBuffer.clearUpdateRanges();
      this.distBuffer.addUpdateRange(0, this.n * 2);
      this.distBuffer.needsUpdate = true;
    }
    this.geometry.instanceCount = this.n;
  }

  dispose() {
    this.geometry.dispose();
  }

  private reserve(segments: number) {
    if (segments * STRIDE <= this.positions.length) return;
    const cap = Math.max(16, 2 ** Math.ceil(Math.log2(segments)));
    const pos = new Float32Array(cap * STRIDE);
    pos.set(this.positions.subarray(0, this.n * STRIDE));
    const dist = new Float32Array(cap * 2);
    dist.set(this.distances.subarray(0, this.n * 2));
    this.positions = pos;
    this.distances = dist;
    // Frees the old buffers on the GPU (three deletes a geometry's buffers
    // only on dispose); the geometry uploads again on its next draw.
    if (this.posBuffer) this.geometry.dispose();
    this.posBuffer = new THREE.InstancedInterleavedBuffer(pos, STRIDE, 1);
    this.distBuffer = new THREE.InstancedInterleavedBuffer(dist, 2, 1);
    const g = this.geometry;
    g.setAttribute("instanceStart", new THREE.InterleavedBufferAttribute(this.posBuffer, 3, 0));
    g.setAttribute("instanceEnd", new THREE.InterleavedBufferAttribute(this.posBuffer, 3, 3));
    g.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(this.distBuffer, 1, 0));
    g.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(this.distBuffer, 1, 1));
  }
}

/**
 * A LineSegments2-compatible object for a SegmentBuffer: never frustum
 * culled (its bounds would be those of the whole capacity) and left out of
 * the content bounds that set the clip planes (it lies on its body).
 */
export function markOverlay<T extends THREE.Object3D>(o: T): T {
  o.frustumCulled = false;
  o.userData.noBounds = true;
  o.userData.noAO = true;
  return o;
}
