/**
 * R7-F: the analysis overlay in the viewport. Server results arrive as their
 * own tessellation (the display mesh's, with values per vertex), drawn over
 * the parts with vertex colours; zebra stripes are a shader on copies of the
 * parts' own meshes. A probe ray-casts the overlay and interpolates the
 * value under the pointer. Lazily loaded with the Analysis panel.
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { OverlayContext } from "../../viewport/types";
import type { RegenBody } from "../regen";
import type { FeaBoundaryPlan, Vec3 } from "./feaDiagnostics";
import { zebraAxis, zebraMaterial, type ZebraOptions } from "./zebra";

export interface OverlayBody {
  id: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** [face ref, first index, index count] */
  faces: [string, number, number][];
  /** One value per vertex (NaN: none), and its colour. */
  values: Float32Array;
  colors: Float32Array;
}

/** One curvature comb from the server's `comb` analysis: flat xyz base points and unit tooth directions, curvature per point. */
export interface CombLine {
  points: number[];
  dirs: number[];
  k: number[];
}

/**
 * Teeth (base to tip) and the outline through the tips, as line segments:
 * a tooth is `point + scale * k * dir`. The outline must run without a step
 * across a curvature-continuous seam.
 */
export function combSegments(combs: readonly CombLine[], scale: number): { teeth: Float32Array; outline: Float32Array } {
  const teeth: number[] = [], outline: number[] = [];
  for (const c of combs) {
    const n = c.k.length;
    let prev: number[] | null = null;
    for (let i = 0; i < n; i++) {
      const b = [c.points[i * 3], c.points[i * 3 + 1], c.points[i * 3 + 2]];
      const s = scale * c.k[i];
      const t = [b[0] + s * c.dirs[i * 3], b[1] + s * c.dirs[i * 3 + 1], b[2] + s * c.dirs[i * 3 + 2]];
      teeth.push(...b, ...t);
      if (prev) outline.push(...prev, ...t);
      prev = t;
    }
  }
  return { teeth: new Float32Array(teeth), outline: new Float32Array(outline) };
}

export interface ProbeHit {
  body: string;
  face: string | null;
  value: number;
  point: [number, number, number];
}

export function tokenColor(token: string): THREE.Color {
  const v = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return new THREE.Color(v || "gray");
}

export class AnalysisLayer {
  private readonly group = new THREE.Group();
  private meshes: { mesh: THREE.Mesh; body: OverlayBody }[] = [];
  private zebra: THREE.Mesh[] = [];
  private zebraMat: THREE.ShaderMaterial | null = null;
  private comb: THREE.LineSegments[] = [];
  private readonly ray = new THREE.Raycaster();
  private marker: CSS2DObject | null = null;
  private readonly bcGroup = new THREE.Group();
  private bcLabels: CSS2DObject[] = [];
  /** The load arrows drawn, by set-up item, so one can be picked and pulled. */
  private arrows: { id: string; tip: Vec3; tail: Vec3 }[] = [];

  constructor(private readonly ctx: OverlayContext) {
    this.group.name = "r7-analysis";
    this.group.userData.noBounds = true;
    this.group.userData.excludeBounds = true;
    this.bcGroup.name = "r7-fea-bc";
    this.bcGroup.userData.noBounds = true;
    this.bcGroup.userData.excludeBounds = true;
    this.group.add(this.bcGroup);
    ctx.scene.add(this.group);
  }

  clear(): void {
    // Whatever the FEA view did to the scene is undone with it.
    if (this.hiddenParts.length) this.hideParts(false);
    if (this.ghost) this.showGhost(null);
    this.showMarker(null);
    for (const l of this.comb) {
      this.group.remove(l);
      l.geometry.dispose();
      (l.material as THREE.Material).dispose();
    }
    this.comb = [];
    for (const m of [...this.meshes.map((x) => x.mesh), ...this.zebra]) {
      this.group.remove(m);
      if (!this.zebra.includes(m)) m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.meshes = [];
    this.zebra = [];
    this.zebraMat?.dispose();
    this.zebraMat = null;
    this.ctx.render();
  }

  /** Coloured copies of the parts. */
  show(bodies: OverlayBody[]): void {
    this.clear();
    for (const b of bodies) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(b.normals, 3));
      g.setAttribute("color", new THREE.BufferAttribute(b.colors, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      g.computeBoundingSphere();
      g.computeBoundingBox();
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, mat);
      mesh.userData.noBounds = true;
      mesh.userData.excludeBounds = true;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.meshes.push({ mesh, body: b });
    }
    this.ctx.render();
  }

  /** Recolour without rebuilding (legend range, mode or theme changed). */
  recolor(colorsOf: (b: OverlayBody) => Float32Array): void {
    for (const m of this.meshes) {
      const c = colorsOf(m.body);
      m.body.colors = c;
      const attr = m.mesh.geometry.getAttribute("color") as THREE.BufferAttribute;
      (attr.array as Float32Array).set(c);
      attr.needsUpdate = true;
    }
    this.ctx.render();
  }

  /**
   * Move an overlay's vertices (FEA deformed shape): the positions are copied
   * into the existing buffer, so a frame allocates nothing. Normals stay the
   * undeformed ones, which is right for small exaggerations.
   */
  setPositions(id: string, positions: Float32Array): void {
    const m = this.meshes.find((x) => x.body.id === id);
    if (!m) return;
    const attr = m.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    (attr.array as Float32Array).set(positions);
    attr.needsUpdate = true;
    m.mesh.geometry.computeBoundingSphere();
    this.ctx.render();
  }

  private hiddenParts: THREE.Object3D[] = [];
  private ghost: THREE.Mesh | null = null;

  /** Hide the viewport's own part meshes under the overlay (a deformed overlay would show them through), or show them again. */
  hideParts(hide: boolean): void {
    if (!hide) {
      for (const o of this.hiddenParts) o.visible = true;
      this.hiddenParts = [];
      this.ctx.render();
      return;
    }
    if (this.hiddenParts.length) return;
    this.ctx.scene.traverse((o) => {
      if (!o.userData?.bodyId || o === this.group || !o.visible) return;
      o.visible = false;
      this.hiddenParts.push(o);
    });
    this.ctx.render();
  }

  /** A faint copy of the undeformed shape, for reference while the overlay is deformed; null removes it. */
  showGhost(body: { positions: Float32Array; indices: Uint32Array } | null, color?: THREE.Color): void {
    if (this.ghost) {
      this.group.remove(this.ghost);
      this.ghost.geometry.dispose();
      (this.ghost.material as THREE.Material).dispose();
      this.ghost = null;
    }
    if (body) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(body.positions, 3));
      g.setIndex(new THREE.BufferAttribute(body.indices, 1));
      const mat = new THREE.MeshBasicMaterial({ color: color ?? new THREE.Color("gray"), transparent: true, opacity: 0.18, depthWrite: false, wireframe: false });
      this.ghost = new THREE.Mesh(g, mat);
      this.ghost.userData.noBounds = true;
      this.ghost.userData.excludeBounds = true;
      this.ghost.renderOrder = 1;
      this.group.add(this.ghost);
    }
    this.ctx.render();
  }

  /** A labelled pin at a point of the model (the FEA weak point), in the view's label layer; null removes it. */
  showMarker(at: [number, number, number] | null, text = ""): void {
    if (this.marker) {
      this.group.remove(this.marker);
      this.marker.element.remove();
      this.marker = null;
    }
    if (at) {
      const el = document.createElement("div");
      el.className = "ps-fea-marker";
      el.textContent = text;
      el.setAttribute("role", "note");
      el.setAttribute("aria-label", text);
      this.marker = new CSS2DObject(el);
      this.marker.position.set(...at);
      this.group.add(this.marker);
    }
    this.ctx.render();
  }

  /** Zebra stripes on the parts the viewport draws (their own geometry, so they line up exactly). */
  showZebra(opts: ZebraOptions): void {
    this.clear();
    this.zebraMat = zebraMaterial(opts, tokenColor("--zebra-dark"), tokenColor("--zebra-light"));
    this.ctx.scene.updateMatrixWorld();
    this.ctx.scene.traverse((o) => {
      if (!o.userData?.bodyId || o === this.group) return;
      const src = (o as THREE.Group).children.find((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh === true);
      if (!src || !src.visible) return;
      const z = new THREE.Mesh(src.geometry, this.zebraMat!);
      z.matrixAutoUpdate = false;
      z.matrix.copy(src.matrixWorld);
      z.userData.noBounds = true;
      z.userData.excludeBounds = true;
      z.renderOrder = 2;
      this.zebra.push(z);
    });
    for (const z of this.zebra) this.group.add(z);
    this.ctx.render();
  }

  updateZebra(opts: ZebraOptions): void {
    if (!this.zebraMat) return this.showZebra(opts);
    this.zebraMat.uniforms.count.value = opts.count;
    this.zebraMat.uniforms.width.value = opts.width;
    this.zebraMat.uniforms.axis.value.set(...zebraAxis(opts.direction));
    this.ctx.render();
  }

  /** Curvature combs over the parts (drawn on top, so teeth inside a concave face still show). */
  showComb(combs: readonly CombLine[], scale: number): void {
    this.clear();
    const { teeth, outline } = combSegments(combs, scale);
    const add = (pos: Float32Array, color: THREE.Color, opacity: number) => {
      if (!pos.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }));
      l.userData.noBounds = true;
      l.userData.excludeBounds = true;
      l.renderOrder = 3;
      this.group.add(l);
      this.comb.push(l);
    };
    add(teeth, tokenColor("--analysis-ramp-2"), 0.55);
    add(outline, tokenColor("--analysis-ramp-5"), 1);
    this.ctx.render();
  }

  /** The value under a CSS-pixel point of the canvas. */
  probe(x: number, y: number): ProbeHit | null {
    if (!this.meshes.length) return null;
    const r = this.ctx.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.ctx.camera());
    const hits = this.ray.intersectObjects(this.meshes.map((m) => m.mesh), false);
    const h = hits[0];
    if (!h || !h.face) return null;
    const m = this.meshes.find((x) => x.mesh === h.object)!;
    const { a, b, c } = h.face;
    const tri = [a, b, c].map((i) => new THREE.Vector3().fromArray(m.body.positions, i * 3));
    const bary = new THREE.Vector3();
    THREE.Triangle.getBarycoord(h.point, tri[0], tri[1], tri[2], bary);
    const v = m.body.values;
    const value = (v[a] * bary.x) + (v[b] * bary.y) + (v[c] * bary.z);
    const idx = (h.faceIndex ?? 0) * 3;
    const face = m.body.faces.find(([, s, n]) => idx >= s && idx < s + n)?.[0] ?? null;
    return { body: m.body.id, face, value, point: [h.point.x, h.point.y, h.point.z] };
  }

  /** A drawn arrow of load `id`, in CSS px of the canvas. */
  arrowOnScreen(id: string): { id: string; tip: { x: number; y: number }; tail: { x: number; y: number } } | null {
    const a = this.arrows.find((x) => x.id === id);
    return a ? { id, tip: this.ctx.project(a.tip), tail: this.ctx.project(a.tail) } : null;
  }

  /** The load whose arrow is under a CSS-pixel point. Measured on screen, because a shaft is a few pixels wide and a finger is not. */
  pickLoad(x: number, y: number, reach = 9): ReturnType<AnalysisLayer["arrowOnScreen"]> {
    let best: ReturnType<AnalysisLayer["arrowOnScreen"]> = null, bestD = reach;
    for (const a of this.arrows) {
      const tip = this.ctx.project(a.tip), tail = this.ctx.project(a.tail);
      if (!tip.visible && !tail.visible) continue;
      const dx = tail.x - tip.x, dy = tail.y - tip.y;
      const k = Math.min(1, Math.max(0, ((x - tip.x) * dx + (y - tip.y) * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
      const d = Math.hypot(x - tip.x - k * dx, y - tip.y - k * dy);
      // Behind the part it cannot be seen, so a press there is meant for the part.
      if (d < bestD && this.ctx.project(a.tail, { occlusion: true }).visible) (bestD = d), (best = { id: a.id, tip, tail });
    }
    return best;
  }

  /** Remove all 3D FEA boundary-condition overlays (load arrows, fixture tints/pins, critical layer plane). */
  clearFeaBoundary(): void {
    for (const lbl of this.bcLabels) {
      lbl.element.remove();
    }
    this.bcLabels = [];
    this.arrows = [];
    while (this.bcGroup.children.length) {
      const child = this.bcGroup.children[0];
      this.bcGroup.remove(child);
      child.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.LineSegments) {
          o.geometry.dispose();
          const mat = o.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      });
    }
    this.ctx.render();
  }

  /**
   * Draw 3D FEA boundary conditions directly on the model:
   * - Emerald face tints + 3D anchor cones on fixed faces
   * - Orange/crimson face tints + 3D force/pressure arrows pointing in the exact load direction
   * - Gravity / acceleration vector & print-up build direction indicator
   * - Optional critical weakest-layer slicing plane perpendicular to `printUp`
   */
  showFeaBoundary(
    plan: FeaBoundaryPlan,
    bodies: readonly RegenBody[],
    opts: {
      showLoads?: boolean;
      highlightId?: string | null;
      showLayerPlane?: boolean;
      criticalSpotMm?: Vec3 | null;
      criticalLabel?: string;
      /** A load being pulled: its arrow this many times longer, with the new value on it. */
      drag?: { id: string; factor: number; badge: string } | null;
    } = {},
  ): void {
    this.clearFeaBoundary();
    const showLoads = opts.showLoads ?? true;
    const bbox = plan.bbox;
    if (!bbox) return;

    const diag = bbox.diagonal;
    const arrowLen = Math.max(6, Math.min(46, diag * 0.14));
    const bodyMap = new Map(bodies.map((b) => [b.id, b]));
    const upY = new THREE.Vector3(0, 1, 0);

    const addLabel = (pos: THREE.Vector3, text: string, cls: string) => {
      const el = document.createElement("div");
      el.className = `ps-fea-bc-label ${cls}`;
      el.textContent = text;
      el.setAttribute("role", "note");
      const obj = new CSS2DObject(el);
      obj.position.copy(pos);
      obj.userData.noBounds = true;
      obj.userData.excludeBounds = true;
      this.bcGroup.add(obj);
      this.bcLabels.push(obj);
    };

    const addArrow = (tip: THREE.Vector3, dirVec: THREE.Vector3, len: number, colorHex: number, radiusScale = 1) => {
      const d = dirVec.clone().normalize();
      const headLen = Math.min(len * 0.34, Math.max(2.6, len * 0.32));
      const shaftLen = Math.max(1, len - headLen);
      const shaftR = Math.max(0.35, len * 0.042 * radiusScale);
      const headR = shaftR * 2.55;
      const tail = tip.clone().addScaledVector(d, -len);
      const quat = new THREE.Quaternion().setFromUnitVectors(upY, d);
      const mat = new THREE.MeshBasicMaterial({ color: colorHex });

      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 10), mat);
      shaft.position.copy(tail).addScaledVector(d, shaftLen / 2);
      shaft.quaternion.copy(quat);
      shaft.renderOrder = 6;
      shaft.userData.noBounds = true;
      shaft.userData.excludeBounds = true;

      const head = new THREE.Mesh(new THREE.ConeGeometry(headR, headLen, 12), mat.clone());
      head.position.copy(tip).addScaledVector(d, -headLen / 2);
      head.quaternion.copy(quat);
      head.renderOrder = 6;
      head.userData.noBounds = true;
      head.userData.excludeBounds = true;

      this.bcGroup.add(shaft, head);
      return tail;
    };

    const addFaceTint = (body: RegenBody, start: number, count: number, colorHex: number, opacity: number) => {
      if (count < 3) return;
      const end = Math.min(body.indices.length, start + count);
      const triLen = end - start;
      if (triLen < 3) return;
      const pos = new Float32Array(triLen * 3);
      for (let i = 0; i < triLen; i++) {
        const vi = body.indices[start + i] * 3;
        pos[i * 3] = body.positions[vi];
        pos[i * 3 + 1] = body.positions[vi + 1];
        pos[i * 3 + 2] = body.positions[vi + 2];
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const m = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
          side: THREE.DoubleSide,
        }),
      );
      m.renderOrder = 4;
      m.userData.noBounds = true;
      m.userData.excludeBounds = true;
      this.bcGroup.add(m);
    };

    if (showLoads) {
      let sideOffset = 0;
      for (const item of plan.items) {
        const hi = opts.highlightId === item.id;
        const dim = opts.highlightId != null && !hi;

        if (item.kind === "fixture") {
          // check-ui-allow raw-hex: 3D WebGL fixture material colour
          const col = hi ? 0x34d399 : 0x10b981;
          const opacity = hi ? 0.52 : dim ? 0.14 : 0.30;
          let labelPos: THREE.Vector3 | null = null;
          for (const rf of item.faces) {
            const body = bodyMap.get(rf.bodyId);
            if (body) addFaceTint(body, rf.indexStart, rf.indexCount, col, opacity);
            // 3D anchor pyramid pointing into the fixed surface.
            const pinH = Math.max(2.5, arrowLen * (hi ? 0.42 : 0.32));
            const pinR = pinH * 0.55;
            const n = new THREE.Vector3(...rf.normal).normalize();
            const pt = new THREE.Vector3(...rf.centroid);
            const cone = new THREE.Mesh(
              new THREE.ConeGeometry(pinR, pinH, 4),
              new THREE.MeshBasicMaterial({ color: col, transparent: dim, opacity: dim ? 0.4 : 0.95 }),
            );
            // Tip touches the surface, base stands off along +normal.
            cone.position.copy(pt).addScaledVector(n, pinH / 2);
            cone.quaternion.setFromUnitVectors(upY, n.clone().negate());
            cone.renderOrder = 6;
            cone.userData.noBounds = true;
            cone.userData.excludeBounds = true;
            this.bcGroup.add(cone);
            if (!labelPos) labelPos = pt.clone().addScaledVector(n, pinH * 1.45);
          }
          if (labelPos && (!dim || hi)) {
            addLabel(labelPos, item.badge, hi ? "ps-fea-bc-label--fixture is-hi" : "ps-fea-bc-label--fixture");
          }
          continue;
        }

        if (item.loadType === "gravity" || item.loadType === "acceleration") {
          // check-ui-allow raw-hex: 3D WebGL body-load arrow material colour
          const col = hi ? 0xc084fc : 0xa855f7;
          const d = new THREE.Vector3(...(item.direction ?? [0, 0, -1])).normalize();
          const anchor = new THREE.Vector3(
            bbox.max[0] + diag * 0.08 + sideOffset,
            bbox.center[1],
            bbox.max[2],
          );
          sideOffset += arrowLen * 0.5;
          const tip = anchor.clone().addScaledVector(d, arrowLen * 0.9);
          const tail = addArrow(tip, d, arrowLen * 0.9, col, hi ? 1.3 : 0.95);
          if (!dim || hi) {
            addLabel(tail.clone().addScaledVector(d, -2), item.badge, hi ? "ps-fea-bc-label--body is-hi" : "ps-fea-bc-label--body");
          }
          continue;
        }

        // Force or Pressure load on faces
        // check-ui-allow raw-hex: 3D WebGL force/pressure arrow material colour
        const col = hi ? 0xef4444 : 0xf97316;
        const opacity = hi ? 0.55 : dim ? 0.14 : 0.32;
        let labelPos: THREE.Vector3 | null = null;
        const pulled = opts.drag?.id === item.id ? opts.drag : null;
        const len = arrowLen * (hi ? 1.28 : 1.0) * (pulled ? Math.min(4, Math.max(0.35, pulled.factor)) : 1);
        for (const rf of item.faces) {
          const body = bodyMap.get(rf.bodyId);
          if (body) addFaceTint(body, rf.indexStart, rf.indexCount, col, opacity);
          for (const s of rf.samples) {
            // Explicit direction vector, or straight into the face (-normal).
            const d = item.direction
              ? new THREE.Vector3(...item.direction).normalize()
              : new THREE.Vector3(-s.normal[0], -s.normal[1], -s.normal[2]).normalize();
            const tip = new THREE.Vector3(...s.point);
            const tail = addArrow(tip, d, len, col, hi ? 1.25 : 0.95);
            this.arrows.push({ id: item.id, tip: [tip.x, tip.y, tip.z], tail: [tail.x, tail.y, tail.z] });
            if (!labelPos) labelPos = tail.clone().addScaledVector(d, -Math.max(2, len * 0.12));
          }
        }
        if (labelPos && (!dim || hi)) {
          addLabel(labelPos, pulled?.badge ?? item.badge, hi ? "ps-fea-bc-label--load is-hi" : "ps-fea-bc-label--load");
        }
      }
    }

    // Critical weakest print layer plane + print-up indicator.
    if (opts.showLayerPlane && opts.criticalSpotMm) {
      const n = new THREE.Vector3(...plan.printUp).normalize();
      const spot = new THREE.Vector3(...opts.criticalSpotMm);
      const radius = Math.max(8, diag * 0.34);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);

      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(radius, 48),
        new THREE.MeshBasicMaterial({
          // check-ui-allow raw-hex: 3D WebGL critical layer-plane highlight
          color: 0xef4444,
          transparent: true,
          opacity: 0.12,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      disc.position.copy(spot);
      disc.quaternion.copy(quat);
      disc.renderOrder = 5;
      disc.userData.noBounds = true;
      disc.userData.excludeBounds = true;

      const ringPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        ringPts.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0));
      }
      const ring = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(ringPts),
        // check-ui-allow raw-hex: 3D WebGL critical layer-plane ring colour
        new THREE.LineBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.85 }),
      );
      ring.position.copy(spot);
      ring.quaternion.copy(quat);
      ring.renderOrder = 6;
      ring.userData.noBounds = true;
      ring.userData.excludeBounds = true;

      this.bcGroup.add(disc, ring);

      // Build-up arrow right on the ring edge showing layer normal.
      const edgePt = spot.clone().add(new THREE.Vector3(radius, 0, 0).applyQuaternion(quat));
      const upTip = edgePt.clone().addScaledVector(n, arrowLen * 0.75);
      // check-ui-allow raw-hex: 3D WebGL print-up layer normal arrow
      addArrow(upTip, n, arrowLen * 0.75, 0x38bdf8, 0.8);
      addLabel(upTip.clone().addScaledVector(n, 2), opts.criticalLabel ?? "Weakest print layer", "ps-fea-bc-label--layer");
    }

    this.ctx.render();
  }

  dispose(): void {
    this.clearFeaBoundary();
    this.hideParts(false);
    this.showGhost(null);
    this.clear();
    this.ctx.scene.remove(this.group);
    this.ctx.render();
  }
}
