/**
 * R7-I: the manufacturability overlay. The faces of the selected issue row
 * are tinted red (errors) or amber (warnings) on the model and also drawn
 * faintly through what hides them, so a pocket corner or an inside wall is
 * found without turning the model (isolate); its edges are traced. The row
 * under the pointer gets a ghost tint. Faces come from the displayed mesh's
 * per-face index ranges, the same refs the viewport picks. Lazily loaded
 * with the panel.
 */
import * as THREE from "three";
import type { OverlayContext } from "../../viewport/types";

export interface LayerBody {
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
  faces?: { ref: string; start: number; count: number }[];
  edges?: { ref: string; points: Float32Array }[];
}

export interface Mark {
  faces: readonly string[];
  edges: readonly string[];
  /** Whole parts ("body:<id>"): build volume and other part-level issues. */
  bodies?: readonly string[];
  /** Mesh issues without B-rep faces: triangle numbers of `body`. */
  triangles?: readonly number[];
  body?: string;
  /** Mesh issues spanning one or more bodies: per-body triangle numbers. */
  bodyTriangles?: Readonly<Record<string, readonly number[]>>;
  at?: readonly [number, number, number] | null;
}

type Tone = "error" | "warning" | "ghost";

function tokenColor(token: string): THREE.Color {
  const v = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return new THREE.Color(v || "gray");
}

/** Triangle corner positions (9 floats each) and edge segments of a mark. */
export function markGeometry(bodies: readonly LayerBody[], m: Mark): { tris: Float32Array; lines: Float32Array } {
  const tris: number[] = [];
  const lines: number[] = [];
  const faceSet = new Set(m.faces);
  const bodySet = new Set((m.bodies ?? []).map((r) => r.replace(/^body:/, "")));
  const edgeSet = new Set(m.edges);
  const tri = (b: LayerBody, t: number) => {
    for (let k = 0; k < 3; k++) {
      const v = b.indices[t * 3 + k] * 3;
      tris.push(b.positions[v], b.positions[v + 1], b.positions[v + 2]);
    }
  };
  for (const b of bodies) {
    if (bodySet.has(b.id)) {
      for (let t = 0; t < b.indices.length / 3; t++) tri(b, t);
      continue;
    }
    for (const f of b.faces ?? []) {
      if (!faceSet.has(f.ref)) continue;
      for (let t = f.start / 3; t < (f.start + f.count) / 3; t++) tri(b, t);
    }
    const extraTris = m.bodyTriangles?.[b.id];
    if (extraTris) for (const t of extraTris) tri(b, t);
    else if (m.triangles && m.body === b.id) for (const t of m.triangles) tri(b, t);
    for (const e of b.edges ?? []) {
      if (!edgeSet.has(e.ref)) continue;
      for (let i = 0; i + 5 < e.points.length; i += 3) lines.push(e.points[i], e.points[i + 1], e.points[i + 2], e.points[i + 3], e.points[i + 4], e.points[i + 5]);
    }
  }
  return { tris: new Float32Array(tris), lines: new Float32Array(lines) };
}

/** The sphere that frames a mark (its triangles, edges, else its point). */
export function markSphere(bodies: readonly LayerBody[], m: Mark): THREE.Sphere | null {
  const { tris, lines } = markGeometry(bodies, m);
  const pts = tris.length ? tris : lines;
  if (!pts.length) return m.at ? new THREE.Sphere(new THREE.Vector3(...m.at), 1) : null;
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < pts.length; i += 3) box.expandByPoint(v.set(pts[i], pts[i + 1], pts[i + 2]));
  return box.getBoundingSphere(new THREE.Sphere());
}

export class DfmLayer {
  private readonly group = new THREE.Group();

  constructor(private readonly ctx: OverlayContext) {
    this.group.name = "r7-dfm";
    this.group.userData.noBounds = true;
    this.group.userData.excludeBounds = true;
    ctx.scene.add(this.group);
  }

  private clear(): void {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
  }

  private add(bodies: readonly LayerBody[], m: Mark, tone: Tone): void {
    const { tris, lines } = markGeometry(bodies, m);
    const color = tokenColor(tone === "error" ? "--dfm-error" : tone === "warning" ? "--dfm-warning" : "--dfm-ghost");
    const tag = <T extends THREE.Object3D>(o: T, order: number): T => {
      o.userData.noBounds = true;
      o.userData.excludeBounds = true;
      o.renderOrder = order;
      o.raycast = () => undefined;
      this.group.add(o);
      return o;
    };
    if (tris.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(tris, 3));
      g.computeBoundingSphere();
      const on = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: tone === "ghost" ? 0.35 : 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, side: THREE.DoubleSide });
      tag(new THREE.Mesh(g, on), 3);
      if (tone !== "ghost") {
        // Seen through the model too (isolate), faintly: hidden faces are found without orbiting.
        const through = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        tag(new THREE.Mesh(g.clone(), through), 4);
      }
    }
    if (lines.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(lines, 3));
      tag(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: tone === "ghost" ? 0.6 : 1 })), 5);
    }
  }

  /** The selected row (tinted by severity) and the hovered one (ghost). */
  show(bodies: readonly LayerBody[], selected: { mark: Mark; severity: "error" | "warning" } | null, hover: Mark | null): void {
    this.clear();
    if (hover) this.add(bodies, hover, "ghost");
    if (selected) this.add(bodies, selected.mark, selected.severity);
    this.ctx.render();
  }

  dispose(): void {
    this.clear();
    this.ctx.scene.remove(this.group);
    this.ctx.render();
  }
}
