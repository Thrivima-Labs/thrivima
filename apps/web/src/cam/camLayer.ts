/**
 * What the Manufacture tab draws over the part: the stock outline, the
 * toolpaths coloured by move type (rapids dashed), the simulated stock as a
 * height field coloured by the operation that cut it, the tool, and red
 * markers where the simulation or the checks found a collision or gouge.
 * Everything sits in one group placed by the setup's WCS matrix, so the
 * kernel's WCS coordinates are drawn as they are.
 */
import * as THREE from "three";
import type { OverlayContext } from "../viewport/types";
import { toolpathSegments, type SegKind } from "./toolpathGeometry";
import type { CamMove } from "@graphicad/ai-core";

const KIND_TOKEN: Record<SegKind, string> = { rapid: "--cam-rapid", lead: "--cam-lead", cut: "--cam-cut", plunge: "--cam-plunge", link: "--cam-link" };

export function camColor(token: string): THREE.Color {
  const v = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return new THREE.Color(v || "gray");
}

export interface ToolpathView {
  op: string;
  moves: CamMove[];
  /** Drawn faint (another operation is selected). */
  dim: boolean;
  /** Shown only up to this move (simulation playback). */
  upTo?: number;
}

export class CamLayer {
  private group = new THREE.Group();
  private paths = new THREE.Group();
  private stockLines: THREE.LineSegments | null = null;
  private simMesh: THREE.Mesh | null = null;
  private markers: THREE.Points | null = null;
  private tool: THREE.Group | null = null;
  private stockKey: string | null = null;
  private cache = new Map<string, { moves: CamMove[]; segs: ReturnType<typeof toolpathSegments> }>();

  constructor(private ctx: OverlayContext) {
    this.group.matrixAutoUpdate = false;
    this.group.add(this.paths);
    this.group.renderOrder = 5;
    ctx.scene.add(this.group);
  }

  dispose() {
    this.clearPaths();
    for (const o of [this.stockLines, this.simMesh, this.markers, this.tool]) if (o) this.disposeObj(o);
    this.stockLines = null;
    this.simMesh = null;
    this.markers = null;
    this.tool = null;
    this.stockKey = null;
    this.cache.clear();
    this.ctx.scene.remove(this.group);
    this.ctx.render();
  }

  private disposeObj(o: THREE.Object3D) {
    o.traverse((c) => {
      const m = c as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    o.parent?.remove(o);
  }

  setFrame(matrix: number[] | null) {
    this.group.visible = !!matrix;
    if (matrix) {
      this.group.matrix.fromArray(matrix);
      this.group.matrixWorldNeedsUpdate = true;
    }
    this.ctx.render();
  }

  private clearPaths() {
    for (const c of [...this.paths.children]) this.disposeObj(c);
  }

  setToolpaths(views: ToolpathView[]) {
    this.clearPaths();
    const colors = Object.fromEntries(Object.entries(KIND_TOKEN).map(([k, t]) => [k, camColor(t)])) as Record<SegKind, THREE.Color>;
    for (const v of views) {
      let c = this.cache.get(v.op);
      if (!c || c.moves !== v.moves) {
        c = { moves: v.moves, segs: toolpathSegments(v.moves, 0.02) };
        this.cache.set(v.op, c);
      }
      const { positions, kinds, moves } = c.segs;
      const solid: number[] = [];
      const solidCol: number[] = [];
      const dashed: number[] = [];
      for (let i = 0; i < kinds.length; i++) {
        if (v.upTo != null && moves[i] >= v.upTo) break;
        const p = positions.subarray(6 * i, 6 * i + 6);
        if (kinds[i] === "rapid") dashed.push(...p);
        else {
          solid.push(...p);
          const col = colors[kinds[i]];
          solidCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
        }
      }
      const opacity = v.dim ? 0.25 : 1;
      if (solid.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(solid, 3));
        g.setAttribute("color", new THREE.Float32BufferAttribute(solidCol, 3));
        const m = new THREE.LineBasicMaterial({ vertexColors: true, transparent: v.dim, opacity, toneMapped: false });
        const l = new THREE.LineSegments(g, m);
        l.renderOrder = 5;
        this.paths.add(l);
      }
      if (dashed.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(dashed, 3));
        const l = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ color: colors.rapid, dashSize: 1.2, gapSize: 0.8, transparent: true, opacity: v.dim ? 0.15 : 0.8, toneMapped: false }));
        l.computeLineDistances();
        l.renderOrder = 5;
        this.paths.add(l);
      }
    }
    this.ctx.render();
  }

  setStock(stock: { min: number[]; max: number[] } | null, visible: boolean) {
    const color = stock && visible ? camColor("--cam-stock") : null;
    const nextKey = stock && visible && color
      ? `${stock.min.join(",")}|${stock.max.join(",")}|${color.getHexString()}`
      : null;
    if (nextKey === this.stockKey) return;
    this.stockKey = nextKey;
    if (this.stockLines) this.disposeObj(this.stockLines);
    this.stockLines = null;
    if (stock && visible && color) {
      const box = new THREE.Box3(new THREE.Vector3(...stock.min), new THREE.Vector3(...stock.max));
      const boxGeo = new THREE.BoxGeometry(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
      const g = new THREE.EdgesGeometry(boxGeo);
      boxGeo.dispose();
      g.translate((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2);
      this.stockLines = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ color, dashSize: 2, gapSize: 1.2, toneMapped: false }));
      this.stockLines.computeLineDistances();
      this.group.add(this.stockLines);
    }
    this.ctx.render();
  }

  /** The simulated stock: a height-field mesh coloured by operation (0: untouched). */
  setSim(info: { nx: number; ny: number; x0: number; y0: number; cell: number; bottom: number } | null, heights?: Float32Array, ops?: Uint16Array, opColors?: THREE.Color[]) {
    if (!info || !heights || !ops) {
      if (this.simMesh) this.disposeObj(this.simMesh);
      this.simMesh = null;
      this.ctx.render();
      return;
    }
    const { nx, ny, x0, y0, cell, bottom } = info;
    const n = nx * ny;
    let mesh = this.simMesh;
    if (!mesh || (mesh.userData.n as number) !== n) {
      if (mesh) this.disposeObj(mesh);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.1, side: THREE.DoubleSide }));
      mesh.userData.n = n;
      this.simMesh = mesh;
      this.group.add(mesh);
    }
    const g = mesh.geometry;
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const col = g.getAttribute("color") as THREE.BufferAttribute;
    const stock = camColor("--cam-stock");
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const z = heights[k];
        pos.setXYZ(k, x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell, Number.isFinite(z) ? Math.max(z, bottom) : bottom);
        const c = ops[k] && opColors?.length ? opColors[(ops[k] - 1) % opColors.length] : stock;
        col.setXYZ(k, c.r, c.g, c.b);
      }
    }
    const idx: number[] = [];
    for (let j = 0; j + 1 < ny; j++) {
      for (let i = 0; i + 1 < nx; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        if (!(Number.isFinite(heights[a]) && Number.isFinite(heights[b]) && Number.isFinite(heights[c]) && Number.isFinite(heights[d]))) continue;
        // Cells cut through to the bottom show as holes.
        if (heights[a] <= bottom + 1e-3 && heights[b] <= bottom + 1e-3 && heights[c] <= bottom + 1e-3 && heights[d] <= bottom + 1e-3) continue;
        idx.push(a, b, d, a, d, c);
      }
    }
    g.setIndex(idx);
    pos.needsUpdate = true;
    col.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingSphere();
    this.ctx.render();
  }

  setMarkers(points: [number, number, number][]) {
    if (this.markers) this.disposeObj(this.markers);
    this.markers = null;
    if (points.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
      this.markers = new THREE.Points(g, new THREE.PointsMaterial({ color: camColor("--cam-alert"), size: 10, sizeAttenuation: false, depthTest: false, toneMapped: false }));
      this.markers.renderOrder = 10;
      this.group.add(this.markers);
    }
    this.ctx.render();
  }

  /** A ghost of the tool (and its holder) with its tip at `at`. */
  setTool(at: [number, number, number] | null, tool?: { diameter: number; flute_length?: number; stickout?: number; holder_diameter?: number }) {
    if (this.tool) this.disposeObj(this.tool);
    this.tool = null;
    if (at && tool) {
      const r = tool.diameter / 2;
      const flute = tool.flute_length || tool.diameter * 3;
      const reach = tool.stickout || flute + tool.diameter;
      const grp = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: camColor("--cam-cut"), transparent: true, opacity: 0.55, roughness: 0.4 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, reach, 24), mat);
      body.rotation.x = Math.PI / 2;
      body.position.z = reach / 2;
      grp.add(body);
      const hr = (tool.holder_diameter || tool.diameter + 16) / 2;
      const holder = new THREE.Mesh(new THREE.CylinderGeometry(hr, hr, 20, 32), new THREE.MeshStandardMaterial({ color: camColor("--cam-stock"), transparent: true, opacity: 0.35 }));
      holder.rotation.x = Math.PI / 2;
      holder.position.z = reach + 10;
      grp.add(holder);
      grp.position.set(...at);
      this.tool = grp;
      this.group.add(grp);
    }
    this.ctx.render();
  }
}

/** The operation colour tokens, in order. */
export function opColors(): THREE.Color[] {
  return Array.from({ length: 8 }, (_, i) => camColor(`--cam-op-${i + 1}`));
}
