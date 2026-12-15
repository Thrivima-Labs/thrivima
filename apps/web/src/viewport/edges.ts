/**
 * Model edges (plan §3.5, REN-4, D-20): screen-space LineSegments2, so a
 * 1.25 px edge is 1.25 CSS px at any device pixel ratio. LineSegments2 sets
 * its material's resolution from the renderer viewport before each draw;
 * `EdgeMaterials.setResolution` also keeps it right between a resize and the
 * next frame, because ray casts read it too.
 */
import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { DASH_PX, GAP_PX } from "./highlight";
import { attachNeighbours, neighbourAttributes, withMiterJoins } from "./sketch/polylines";

/** B-rep edges (D-20). */
export const EDGE_WIDTH_PX = 1.25;
/** Feature edges of SCAD and other plain meshes: thinner and lighter, they are tessellation guesses. */
export const MESH_EDGE_WIDTH_PX = 1.0;
export const MESH_EDGE_OPACITY = 0.55;
/** Crease angle above which a mesh edge is drawn. */
export const MESH_CREASE_DEG = 25;
/**
 * Edge pick tolerance, CSS px on each side of the line's own width. A 1.25 px
 * line is hard to land on: 10 px is about the width of a fingertip's error
 * with a mouse, and smaller things still win within it (picking.ts KIND_RANK).
 */
export const EDGE_PICK_PX = 10;
/** Wireframe mode draws hidden edges at this fraction of the visible ones (plan §3.10). */
export const HIDDEN_EDGE_OPACITY = 0.25;

export type EdgeObject = LineSegments2;

export const isEdgeObject = (o: THREE.Object3D): o is EdgeObject => (o as Partial<LineSegments2>).isLineSegments2 === true;

/** Kernel edges: one segment per polyline step, and the edge ref of each segment (the pick result). */
export function brepEdgeGeometry(edges: readonly { ref: string; points: Float32Array }[]): {
  geometry: LineSegmentsGeometry;
  refOfSegment: string[];
} {
  let n = 0;
  for (const e of edges) n += Math.max(0, e.points.length / 3 - 1);
  const pos = new Float32Array(n * 6);
  const refOfSegment: string[] = new Array(n);
  let s = 0;
  for (const e of edges) {
    const p = e.points;
    for (let i = 0; i + 5 < p.length; i += 3, s++) {
      const d = s * 6;
      pos[d] = p[i];
      pos[d + 1] = p[i + 1];
      pos[d + 2] = p[i + 2];
      pos[d + 3] = p[i + 3];
      pos[d + 4] = p[i + 4];
      pos[d + 5] = p[i + 5];
      refOfSegment[s] = e.ref;
    }
  }
  return { geometry: segmentsGeometry(pos), refOfSegment };
}

/** The edge ref of each segment brepEdgeGeometry makes, without building the geometry (bodies that share it). */
export function brepSegmentRefs(edges: readonly { ref: string; points: Float32Array }[]): string[] {
  const out: string[] = [];
  for (const e of edges) for (let i = 0; i + 5 < e.points.length; i += 3) out.push(e.ref);
  return out;
}

/** Crease edges of a mesh without kernel edges (OpenSCAD, imports). */
export function meshEdgeGeometry(mesh: THREE.BufferGeometry): LineSegmentsGeometry {
  const edges = new THREE.EdgesGeometry(mesh, MESH_CREASE_DEG);
  const g = segmentsGeometry(edges.getAttribute("position").array as Float32Array);
  edges.dispose();
  return g;
}

/**
 * Segment pairs as LineSegments2 geometry, with each segment's neighbours.
 *
 * LineMaterial gives every segment a round cap at both ends. Where two
 * segments of a curve meet, each cap overlaps the other segment, and a
 * translucent edge is blended twice there: a $fn=48 ring reads as a string
 * of beads, worst at DPR 2. Flat joins (Round 2) left a notch outside each
 * turn instead. With the neighbours, translucent edge materials mitre every
 * end two segments share (sketch/polylines.ts), so a curve is one clean
 * band; free ends, sharp corners and junctions of three keep round caps.
 */
function segmentsGeometry(pos: Float32Array): LineSegmentsGeometry {
  const g = new LineSegmentsGeometry().setPositions(pos);
  attachNeighbours(g, neighbourAttributes(pos));
  return g;
}

export interface EdgeLook {
  color: THREE.Color;
  opacity: number;
  width: number;
  /** Only the parts behind faces: wireframe's dimmed hidden edges. */
  hidden?: boolean;
  /** Highlight lines are chrome: drawn in their token colour exactly, not tone mapped. */
  chrome?: boolean;
  /** Dashed at a constant screen size (geometry with distances: SegmentBuffer). */
  dashed?: boolean;
  /** Drawn over everything (markers such as connectors). */
  onTop?: boolean;
  /** Colours per vertex (LineSegmentsGeometry.setColors), multiplied by `color`. */
  vertexColors?: boolean;
}

/** Edge materials of one viewport, shared by every edge that looks the same. */
export class EdgeMaterials {
  private mats = new Map<string, LineMaterial>();
  private resolution = new THREE.Vector2(1, 1);

  /** `clip`: every material of this cache is cut by a section view's planes (shared, live objects). */
  constructor(private clip: THREE.Plane[] | null = null) {}

  get(look: EdgeLook): LineMaterial {
    const key = `${look.color.getHexString()}|${look.opacity.toFixed(4)}|${look.width}|${!!look.hidden}|${!!look.chrome}|${!!look.dashed}|${!!look.onTop}|${!!look.vertexColors}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new LineMaterial({
        linewidth: look.width,
        worldUnits: false,
        transparent: true,
        opacity: look.opacity,
        depthWrite: false,
        // Hidden edges pass only where a face is in front of them.
        depthFunc: look.hidden ? THREE.GreaterDepth : THREE.LessEqualDepth,
        depthTest: !look.onTop,
        toneMapped: !look.chrome,
        dashed: !!look.dashed,
        vertexColors: !!look.vertexColors,
      });
      if (look.dashed) this.dash(m);
      // Only translucent lines need the mitres: where an opaque line overlaps
      // itself nothing shows, and round caps fill the joins of thick highlight lines.
      if (look.opacity < 1) withMiterJoins(m);
      m.color.copy(look.color);
      m.resolution.copy(this.resolution);
      if (this.clip) m.clippingPlanes = this.clip;
      this.mats.set(key, m);
    }
    return m;
  }

  /**
   * Dashes keep their size on screen: `worldPerPixel` is the world size of a
   * CSS pixel at the orbit target, updated whenever the camera moves.
   */
  setDashScale(worldPerPixel: number) {
    if (worldPerPixel === this.wpp) return;
    this.wpp = worldPerPixel;
    for (const m of this.mats.values()) if (m.dashed) this.dash(m);
  }

  private wpp = 1;

  private dash(m: LineMaterial) {
    m.dashScale = 1;
    m.dashSize = DASH_PX * this.wpp;
    m.gapSize = GAP_PX * this.wpp;
  }

  /** The canvas size in CSS px. */
  setResolution(w: number, h: number) {
    this.resolution.set(Math.max(1, w), Math.max(1, h));
    for (const m of this.mats.values()) m.resolution.copy(this.resolution);
  }

  /** Disposes the materials no edge uses any more. */
  sweep(used: ReadonlySet<THREE.Material>) {
    for (const [k, m] of this.mats) {
      if (used.has(m)) continue;
      m.dispose();
      this.mats.delete(k);
    }
  }

  clear() {
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
  }
}

/** A LineSegments2 drawn after the faces it outlines (and highlight lines after the model's edges). */
export function edgeObject(geometry: LineSegmentsGeometry, material: LineMaterial, renderOrder = 2): EdgeObject {
  const o = new LineSegments2(geometry, material);
  o.renderOrder = renderOrder;
  return o;
}
