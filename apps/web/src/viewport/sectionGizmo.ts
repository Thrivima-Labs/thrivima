/**
 * Interactive 3D section plane frame and draggable bidirectional arrow gizmo.
 *
 * Drawn in the 3D canvas while a section view is active:
 * - A crisp, low-opacity tinted plane frame sized to the visible bodies shows
 *   where the cutting plane sits in space.
 * - A screen-scaled bidirectional 3D arrow anchored on the plane protrudes
 *   into the open removed half (`+plane.normal`) so it is never buried inside
 *   the solid, and draws on top (`depthTest: false`) so it stays grabbable at
 *   any orbit angle.
 * - A floating CSS2D readout pill beside the arrow tip shows the live mm
 *   offset while hovering or dragging.
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { cutDistance, type CutPlane, type SectionView } from "./section";
import { markOverlay } from "./segments";
import type { ViewportPalette } from "./theme";
import type { Vec3 } from "./types";

const UP_Y = new THREE.Vector3(0, 1, 0);
const UP_Z = new THREE.Vector3(0, 0, 1);

/** Projects world point `p` orthogonally onto `plane`. */
export function projectPointOnPlane(p: readonly number[], plane: CutPlane): Vec3 {
  const d = cutDistance(plane, p);
  return [p[0] - plane.normal[0] * d, p[1] - plane.normal[1] * d, p[2] - plane.normal[2] * d];
}

/** An orthonormal `(u, v)` basis spanning the plane perpendicular to unit `normal`. */
export function planeBasis(normal: readonly number[]): { u: Vec3; v: Vec3 } {
  const ref: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  // u = normalize(ref × normal)
  const ux = ref[1] * normal[2] - ref[2] * normal[1];
  const uy = ref[2] * normal[0] - ref[0] * normal[2];
  const uz = ref[0] * normal[1] - ref[1] * normal[0];
  const ul = Math.hypot(ux, uy, uz) || 1;
  const u: Vec3 = [ux / ul, uy / ul, uz / ul];
  // v = normal × u
  const v: Vec3 = [
    normal[1] * u[2] - normal[2] * u[1],
    normal[2] * u[0] - normal[0] * u[2],
    normal[0] * u[1] - normal[1] * u[0],
  ];
  return { u, v };
}

/**
 * Signed mm travel along the section arrow for a pointer drag of `(dx, dy)` CSS px.
 * Projects pointer travel onto the arrow's on-screen vector (`pxPerMm`); when the
 * arrow points nearly straight toward or away from the camera, falls back cleanly
 * to horizontal pointer drag scaled by `mmPerPx`.
 */
export function sectionSlideDelta(
  dx: number,
  dy: number,
  pxPerMm: { x: number; y: number } | null,
  mmPerPx: number,
): number {
  if (pxPerMm) {
    const l2 = pxPerMm.x * pxPerMm.x + pxPerMm.y * pxPerMm.y;
    // Screen-projected length per world mm must be large enough to resolve direction reliably.
    const minPxPerMm = 0.2 / Math.max(mmPerPx, 1e-6);
    if (l2 >= minPxPerMm * minPxPerMm) {
      return (dx * pxPerMm.x + dy * pxPerMm.y) / l2;
    }
  }
  return dx * mmPerPx;
}

/** Snaps a dragged section offset to a comfortable zoom-aware increment (0.1 mm with Shift). */
export function snapSectionOffset(offset: number, mmPerPx: number, fine: boolean): number {
  const step = fine ? 0.1 : mmPerPx > 2 ? 1 : mmPerPx > 0.4 ? 0.5 : 0.1;
  const snapped = Math.round(offset / step) * step;
  return Number((snapped + 0).toFixed(3));
}

/**
 * Computes the world center and `(halfU, halfV)` half-extents of the visual section
 * plane frame so it frames the visible bodies cleanly and stays anchored on the cut plane.
 */
export function planeFrameExtents(
  plane: CutPlane,
  anchor: Vec3 | null,
  bounds: { min: Vec3; max: Vec3 } | null,
  fallbackHalf = 35,
): { center: Vec3; arrowAnchor: Vec3; halfU: number; halfV: number; u: Vec3; v: Vec3 } {
  const { u, v } = planeBasis(plane.normal);
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (!bounds) {
    const base = anchor ? projectPointOnPlane(anchor, plane) : ([plane.normal[0] * plane.constant, plane.normal[1] * plane.constant, plane.normal[2] * plane.constant] as Vec3);
    return { center: base, arrowAnchor: base, halfU: fallbackHalf, halfV: fallbackHalf, u, v };
  }
  const mid: Vec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const planeMid = projectPointOnPlane(mid, plane);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let k = 0; k < 8; k++) {
    const c: Vec3 = [
      k & 1 ? bounds.max[0] : bounds.min[0],
      k & 2 ? bounds.max[1] : bounds.min[1],
      k & 4 ? bounds.max[2] : bounds.min[2],
    ];
    const rel: Vec3 = [c[0] - planeMid[0], c[1] - planeMid[1], c[2] - planeMid[2]];
    const ru = dot(rel, u);
    const rv = dot(rel, v);
    if (ru < minU) minU = ru;
    if (ru > maxU) maxU = ru;
    if (rv < minV) minV = rv;
    if (rv > maxV) maxV = rv;
  }
  const arrowAnchor = anchor ? projectPointOnPlane(anchor, plane) : planeMid;
  // Ensure the frame covers both the bodies and the picked face anchor (if outside).
  const relA: Vec3 = [arrowAnchor[0] - planeMid[0], arrowAnchor[1] - planeMid[1], arrowAnchor[2] - planeMid[2]];
  const au = dot(relA, u);
  const av = dot(relA, v);
  minU = Math.min(minU, au);
  maxU = Math.max(maxU, au);
  minV = Math.min(minV, av);
  maxV = Math.max(maxV, av);

  const spanU = Math.max(maxU - minU, 10);
  const spanV = Math.max(maxV - minV, 10);
  const pad = Math.max(4, Math.max(spanU, spanV) * 0.12);
  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  const center: Vec3 = [
    planeMid[0] + u[0] * cu + v[0] * cv,
    planeMid[1] + u[1] * cu + v[1] * cv,
    planeMid[2] + u[2] * cu + v[2] * cv,
  ];
  return { center, arrowAnchor, halfU: spanU / 2 + pad, halfV: spanV / 2 + pad, u, v };
}

/**
 * Three.js gizmo for the active section plane: translucent border frame +
 * screen-scaled bidirectional 3D drag arrow + floating CSS2D live offset pill.
 */
export class SectionGizmo {
  readonly group = new THREE.Group();

  private readonly planeGroup = new THREE.Group();
  private readonly planeFill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly planeBorder: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly arrowGroup = new THREE.Group();
  private readonly hitMesh: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly arrowMat: THREE.MeshBasicMaterial;
  private readonly collarMat: THREE.MeshBasicMaterial;
  private readonly baseDiscMat: THREE.MeshBasicMaterial;
  private readonly tipEl: HTMLDivElement;
  private readonly tipLabel: CSS2DObject;

  private palette: ViewportPalette | null = null;
  private hovered = false;
  private dragging = false;
  private furnitureOn = true;
  private active = false;
  private offsetLabel: string | null = null;
  private curAnchor: Vec3 | null = null;
  private curNormal: Vec3 | null = null;

  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpU = new THREE.Vector3();
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly disposables: (THREE.BufferGeometry | THREE.Material)[] = [];

  constructor() {
    this.group.name = "section-gizmo";
    this.group.visible = false;
    markOverlay(this.group);

    // ---- Translucent plane quad & crisp perimeter border
    const fillGeo = new THREE.PlaneGeometry(2, 2);
    const fillMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.045,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.planeFill = new THREE.Mesh(fillGeo, fillMat);
    this.planeFill.renderOrder = 30;
    this.planeFill.raycast = () => undefined;
    markOverlay(this.planeFill);
    this.planeGroup.add(this.planeFill);

    const borderGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-1, -1, 0),
      new THREE.Vector3(1, -1, 0),
      new THREE.Vector3(1, 1, 0),
      new THREE.Vector3(-1, 1, 0),
    ]);
    const borderMat = new THREE.LineBasicMaterial({
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      toneMapped: false,
    });
    this.planeBorder = new THREE.LineLoop(borderGeo, borderMat);
    this.planeBorder.renderOrder = 31;
    this.planeBorder.raycast = () => undefined;
    markOverlay(this.planeBorder);
    this.planeGroup.add(this.planeBorder);
    markOverlay(this.planeGroup);
    this.group.add(this.planeGroup);
    this.disposables.push(fillGeo, fillMat, borderGeo, borderMat);

    // ---- Bidirectional 3D drag arrow (local units = CSS px; scaled by worldPerPixel)
    this.arrowMat = new THREE.MeshBasicMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.94,
      toneMapped: false,
    });
    this.collarMat = new THREE.MeshBasicMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.96,
      toneMapped: false,
    });
    this.baseDiscMat = new THREE.MeshBasicMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.disposables.push(this.arrowMat, this.collarMat, this.baseDiscMat);

    const addPart = (geo: THREE.BufferGeometry, mat: THREE.Material, y: number, order = 9500, flipZ = false) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.y = y;
      if (flipZ) m.rotation.z = Math.PI;
      m.renderOrder = order;
      m.raycast = () => undefined;
      markOverlay(m);
      this.arrowGroup.add(m);
      this.disposables.push(geo);
      return m;
    };

    // Plane anchor ring flush at y = 0 (rotated to lie in XZ plane of arrowGroup)
    const ringGeo = new THREE.RingGeometry(3.2, 5.6, 24);
    ringGeo.rotateX(-Math.PI / 2);
    addPart(ringGeo, this.baseDiscMat, 0.2, 9499);

    // Short connector stem from plane anchor to inward cone tip
    addPart(new THREE.CylinderGeometry(1.5, 1.5, 8, 12), this.arrowMat, 4, 9500);
    // Inward-pointing cone (communicates pushing into the model)
    addPart(new THREE.ConeGeometry(5.6, 12, 20), this.arrowMat, 13, 9501, true);
    // Main grip shaft
    addPart(new THREE.CylinderGeometry(2.5, 2.5, 29, 16), this.arrowMat, 33.5, 9500);
    // Tactile grip collar at the midpoint
    addPart(new THREE.CylinderGeometry(4.4, 4.4, 5, 20), this.collarMat, 33.5, 9502);
    // Outward-pointing primary arrowhead (pulling away from the model)
    addPart(new THREE.ConeGeometry(6.8, 18, 22), this.arrowMat, 57, 9501);

    // Generous invisible hit-cylinder for effortless pointer grabbing at any orbit angle
    const hitGeo = new THREE.CylinderGeometry(16, 16, 78, 12);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.hitMesh = new THREE.Mesh(hitGeo, hitMat);
    this.hitMesh.position.y = 33;
    markOverlay(this.hitMesh);
    this.arrowGroup.add(this.hitMesh);
    this.disposables.push(hitGeo, hitMat);

    // Floating live distance readout pill beside the arrow tip
    this.tipEl = document.createElement("div");
    this.tipEl.className = "vp-section-arrow-tip num";
    this.tipLabel = new CSS2DObject(this.tipEl);
    this.tipLabel.position.set(0, 74, 0);
    this.tipLabel.visible = false;
    this.arrowGroup.add(this.tipLabel);

    markOverlay(this.arrowGroup);
    this.group.add(this.arrowGroup);
  }

  setPalette(palette: ViewportPalette) {
    this.palette = palette;
    this.applyColors();
  }

  setState(hovered: boolean, dragging: boolean, offsetLabel?: string | null): boolean {
    const nextLabel = offsetLabel !== undefined ? offsetLabel : this.offsetLabel;
    const changed = this.hovered !== hovered || this.dragging !== dragging || this.offsetLabel !== nextLabel;
    this.hovered = hovered;
    this.dragging = dragging;
    this.offsetLabel = nextLabel;
    this.applyColors();
    this.syncTip();
    return changed;
  }

  setFurnitureVisible(on: boolean) {
    this.furnitureOn = on;
    this.group.visible = this.active && this.furnitureOn;
    this.syncTip();
  }

  /** Positions the plane frame and screen-scaled drag arrow for the current frame. */
  place(view: SectionView | null, bounds: THREE.Box3 | null, worldPerPixel: number, interactive: boolean) {
    const plane = view?.planes[0];
    if (!plane || !interactive) {
      this.active = false;
      this.curAnchor = null;
      this.curNormal = null;
      this.group.visible = false;
      this.tipLabel.visible = false;
      return;
    }
    this.active = true;
    this.group.visible = this.furnitureOn;
    if (view.offsetLabel !== undefined && view.offsetLabel !== this.offsetLabel) {
      this.offsetLabel = view.offsetLabel;
    }

    const b = bounds && !bounds.isEmpty()
      ? { min: [bounds.min.x, bounds.min.y, bounds.min.z] as Vec3, max: [bounds.max.x, bounds.max.y, bounds.max.z] as Vec3 }
      : null;
    const fallbackHalf = Math.max(20, worldPerPixel * 120);
    const frame = planeFrameExtents(plane, view.anchor ?? null, b, fallbackHalf);
    this.curAnchor = frame.arrowAnchor;
    this.curNormal = plane.normal;

    // Orient and scale plane frame
    this.tmpU.set(frame.u[0], frame.u[1], frame.u[2]);
    this.tmpV.set(frame.v[0], frame.v[1], frame.v[2]);
    this.tmpNormal.set(plane.normal[0], plane.normal[1], plane.normal[2]);
    this.tmpMat.makeBasis(this.tmpU, this.tmpV, this.tmpNormal);
    this.planeGroup.position.set(frame.center[0], frame.center[1], frame.center[2]);
    this.planeGroup.quaternion.setFromRotationMatrix(this.tmpMat);
    this.planeGroup.scale.set(frame.halfU, frame.halfV, 1);
    this.planeGroup.updateMatrixWorld(true);

    // Orient and screen-scale the bidirectional 3D arrow protruding into the removed half (+plane.normal)
    const scale = Math.max(1e-4, worldPerPixel);
    this.arrowGroup.position.set(frame.arrowAnchor[0], frame.arrowAnchor[1], frame.arrowAnchor[2]);
    if (this.tmpNormal.y < -0.999999) {
      this.tmpQuat.setFromAxisAngle(UP_Z, Math.PI);
    } else {
      this.tmpQuat.setFromUnitVectors(UP_Y, this.tmpNormal);
    }
    this.arrowGroup.quaternion.copy(this.tmpQuat);
    this.arrowGroup.scale.setScalar(scale);
    this.arrowGroup.updateMatrixWorld(true);

    this.syncTip();
  }

  /** Tests whether a ray hits the 3D section arrow handle. */
  hit(ray: THREE.Raycaster): boolean {
    if (!this.active || !this.furnitureOn) return false;
    this.hitMesh.updateWorldMatrix(true, false);
    return ray.intersectObject(this.hitMesh, false).length > 0;
  }

  anchorWorld(): Vec3 | null {
    return this.curAnchor;
  }

  normalWorld(): Vec3 | null {
    return this.curNormal;
  }

  dispose() {
    this.tipEl.remove();
    for (const d of this.disposables) d.dispose();
    this.group.removeFromParent();
  }

  private applyColors() {
    if (!this.palette) return;
    const accent = this.palette.tone("--accent-solid").color;
    const hot = this.palette.tone("--select").color;
    const ink = this.palette.tone("--cube-hover-ink").color;
    const active = this.hovered || this.dragging;

    this.planeFill.material.color.copy(active ? hot : accent);
    this.planeFill.material.opacity = this.dragging ? 0.1 : this.hovered ? 0.075 : 0.04;
    this.planeBorder.material.color.copy(active ? hot : accent);
    this.planeBorder.material.opacity = active ? 0.92 : 0.6;
    this.arrowMat.color.copy(active ? hot : accent);
    this.arrowMat.opacity = active ? 1 : 0.92;
    this.collarMat.color.copy(active ? ink : hot);
    this.baseDiscMat.color.copy(active ? hot : accent);
  }

  private syncTip() {
    const show = this.active && this.furnitureOn && (this.hovered || this.dragging);
    this.tipLabel.visible = show;
    if (!show) return;
    const dist = this.offsetLabel ?? "0 mm";
    this.tipEl.textContent = this.dragging ? dist : `${dist} · Drag to slide`;
    this.tipEl.classList.toggle("is-dragging", this.dragging);
  }
}
