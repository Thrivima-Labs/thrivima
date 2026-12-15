/**
 * Thrivima Orientation Gyro: a patent-clean 3D gimballed axis-sphere rendered
 * in the top-right corner of the viewport canvas.
 *
 * Instead of a 6-sided cube, the instrument combines:
 * - a translucent studio-shaded core orb so front and rear axes read with depth,
 * - three orthogonal colour-coded great-circle gimbal rings (XY, XZ, YZ planes)
 *   plus internal X/Y/Z axis spokes,
 * - six always-upright billboarded cardinal pole pucks (TOP, FRONT, RIGHT,
 *   LEFT, BACK, BOT) that never foreshorten or flip upside-down,
 * - twelve meridian ring nodes at 45° midpoints, and
 * - eight octahedral isometric octant gems.
 *
 * Clicking any of the 26 orientation nodes smoothly aligns the camera; dragging
 * anywhere on the gyro orbits freely. Z-up, matching the model (+X right,
 * -Y front, +Z top).
 */
import * as THREE from "three";
import type { ViewportPalette } from "./theme";

/** Hit area and bezel square, CSS px. The gyro renders inside the bezel ring. */
export const GYRO_PX = 144;
/** Gap between the hit area and the canvas corner, after insets. */
export const GYRO_MARGIN = 12;
/** Pole epsilon shared with standard views so +X stays to the right on Top/Bottom. */
const POLE = 1e-4;
/** Half the orthographic frame in gyro units; keeps pole pucks cleanly inside the bezel ring. */
const FRAME = 1.05;
/** Backing disc radius reaching the inside of the bezel ring (57 of 72 px). */
const PLATE = (FRAME * 57) / 72;

const ORB_RADIUS = 0.45;
const RING_RADIUS = 0.48;
const POLE_RADIUS = 0.60;
const POLE_DISC_SIZE = 0.35;
const MERIDIAN_RADIUS = 0.51;
const OCTANT_RADIUS = 0.54;

export type AxisSign = -1 | 0 | 1;
export type AxisTriple = [AxisSign, AxisSign, AxisSign];

export interface GyroAim {
  theta: number;
  phi: number;
  /** Which side of each axis the pick landed on. A zero means neutral along that axis. */
  axes: AxisTriple;
}

type Insets = { top: number; right: number; bottom: number; left: number };

/** Where the gyro's hit square sits, in CSS px from the host's top-left. */
export function gyroRect(cssW: number, cssH: number, insets?: Insets | null): { x: number; y: number; w: number; h: number } {
  const right = insets?.right ?? 0;
  const top = insets?.top ?? 0;
  const x = cssW - GYRO_MARGIN - GYRO_PX - right;
  const glY = cssH - GYRO_MARGIN - GYRO_PX - top;
  return { x, y: cssH - glY - GYRO_PX, w: GYRO_PX, h: GYRO_PX };
}

/**
 * Whether a pointer press at `(clientX, clientY)` on `canvas` lands inside the
 * orientation gyro's corner box (so studio tools yield the gesture to it).
 */
export function inGyro(canvas: Element, clientX: number, clientY: number, insets?: Insets | null): boolean {
  if (!canvas.closest(".viewport-frame")?.querySelector("[data-orientation-gyro], [data-orientation-block]")) return false;
  const r = canvas.getBoundingClientRect();
  const box = gyroRect(r.width, r.height, insets);
  const x = clientX - r.left;
  const y = clientY - r.top;
  return x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h;
}

export interface CardinalPoleDef {
  axes: AxisTriple;
  label: string;
  axisToken: "--axis-x" | "--axis-y" | "--axis-z";
  /** Positive / primary viewing side gets a solid puck; opposite gets a recessed ringed puck. */
  primary: boolean;
}

export const CARDINAL_POLES: readonly CardinalPoleDef[] = [
  { axes: [1, 0, 0], label: "RIGHT", axisToken: "--axis-x", primary: true },
  { axes: [-1, 0, 0], label: "LEFT", axisToken: "--axis-x", primary: false },
  { axes: [0, 1, 0], label: "BACK", axisToken: "--axis-y", primary: false },
  { axes: [0, -1, 0], label: "FRONT", axisToken: "--axis-y", primary: true },
  { axes: [0, 0, 1], label: "TOP", axisToken: "--axis-z", primary: true },
  { axes: [0, 0, -1], label: "BOT", axisToken: "--axis-z", primary: false },
];

/** All 26 snap directions: 6 cardinal poles, 12 meridian midpoints, and 8 isometric octants. */
export const ORIENTATION_NODES: readonly AxisTriple[] = (() => {
  const out: AxisTriple[] = [];
  for (const x of [-1, 0, 1] as const) for (const y of [-1, 0, 1] as const) for (const z of [-1, 0, 1] as const) if (x || y || z) out.push([x, y, z]);
  return out;
})();

const UNIT_NODES = ORIENTATION_NODES.map((axes) => {
  const len = Math.hypot(axes[0], axes[1], axes[2]);
  return { axes, unit: [axes[0] / len, axes[1] / len, axes[2] / len] as const, degree: axes.filter((v) => v !== 0).length };
});

const sameAxes = (a: AxisTriple | null, b: AxisTriple | null) =>
  !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Convert a discrete `AxisTriple` to exact camera `(theta, phi)` angles. */
export function aimOfAxes(axes: AxisTriple): GyroAim | null {
  if (axes[0] === 0 && axes[1] === 0 && axes[2] === 0) return null;
  const len = Math.hypot(axes[0], axes[1], axes[2]);
  const d = [axes[0] / len, axes[1] / len, axes[2] / len];
  let theta = Math.atan2(d[1], d[0]);
  let phi = Math.acos(THREE.MathUtils.clamp(d[2], -1, 1));
  // Straight down or up: pin azimuth so +X stays to the right of the screen.
  if (axes[0] === 0 && axes[1] === 0) {
    theta = -Math.PI / 2;
    phi = axes[2] > 0 ? POLE : Math.PI - POLE;
  } else {
    phi = THREE.MathUtils.clamp(phi, POLE, Math.PI - POLE);
  }
  return { theta, phi, axes };
}

/**
 * Snap a 3D point on the gyro sphere to the closest of the 26 orientation
 * directions (6 cardinal poles, 12 meridian nodes, 8 octant gems). Returns
 * null when the point is too close to the origin to indicate a direction.
 */
export function gyroAim(local: readonly [number, number, number]): GyroAim | null {
  const len = Math.hypot(local[0], local[1], local[2]);
  if (len < 0.2) return null;
  const ux = local[0] / len;
  const uy = local[1] / len;
  const uz = local[2] / len;
  let best = UNIT_NODES[0];
  let bestDot = -2;
  for (const n of UNIT_NODES) {
    const dot = ux * n.unit[0] + uy * n.unit[1] + uz * n.unit[2];
    if (dot > bestDot) {
      bestDot = dot;
      best = n;
    }
  }
  return aimOfAxes(best.axes);
}

/** The orientation node the camera at `(theta, phi)` looks most squarely at, and its angular offset in radians. */
export function nearestOrientation(theta: number, phi: number): { axes: AxisTriple; off: number } {
  const dx = Math.sin(phi) * Math.cos(theta);
  const dy = Math.sin(phi) * Math.sin(theta);
  const dz = Math.cos(phi);
  let best = UNIT_NODES[0];
  let bestDot = -2;
  for (const n of UNIT_NODES) {
    const dot = dx * n.unit[0] + dy * n.unit[1] + dz * n.unit[2];
    if (dot > bestDot) {
      bestDot = dot;
      best = n;
    }
  }
  return { axes: best.axes, off: Math.acos(Math.min(1, bestDot)) };
}

/** Fixed studio key direction from above the front so the sphere's top reads brighter than its underside. */
const LIGHT = (() => {
  const v = [0.2, -0.5, 0.84];
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n] as const;
})();

const LABEL_FONT = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';

interface NodeEntry {
  axes: AxisTriple;
  pos: THREE.Vector3;
  hitRadius: number;
  kind: "pole" | "meridian" | "octant";
  mesh: THREE.Mesh;
  poleIndex?: number;
}

/**
 * The 3D Orientation Gyro scene. Does not own the WebGLRenderer: the viewport
 * renders it into a scissored square in the top-right corner of the main canvas.
 */
export class OrientationGyro {
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-FRAME, FRAME, FRAME, -FRAME, 0.1, 10);

  /** Backing disc keeping the gyro legible over bright or dark model faces. */
  private plate: THREE.Mesh;
  private plateMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });

  /** Translucent shaded core sphere. */
  private orb: THREE.Mesh;
  private orbMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthWrite: true, toneMapped: false });

  /** Three orthogonal great-circle gimbal rings (XY, XZ, YZ). */
  private rings: { line: THREE.LineLoop; token: "--axis-x" | "--axis-y" | "--axis-z" }[] = [];
  /** Internal axis spokes (positive axis highlighted, negative muted). */
  private spokes: { line: THREE.LineSegments; token: "--axis-x" | "--axis-y" | "--axis-z" | null }[] = [];

  /** All 26 interactive nodes (6 billboarded cardinal pucks, 12 meridian beads, 8 octant gems). */
  private nodes: NodeEntry[] = [];
  private poleNormals: THREE.MeshBasicMaterial[] = [];
  private poleHovers: THREE.MeshBasicMaterial[] = [];
  private meridianMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  private octantMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  private nodeHoverMat = new THREE.MeshBasicMaterial({ toneMapped: false });

  /** Billboarded Volt target reticle ring framing a hovered meridian/octant node. */
  private reticle: THREE.Mesh;
  private reticleMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, depthTest: false, toneMapped: false });

  private hovered: AxisTriple | null = null;
  private palette: ViewportPalette | null = null;
  private texGen = 0;

  constructor() {
    this.plate = new THREE.Mesh(new THREE.CircleGeometry(PLATE, 64), this.plateMat);
    this.plate.renderOrder = -2;
    this.scene.add(this.plate);

    // Core translucent sphere
    const orbGeo = new THREE.SphereGeometry(ORB_RADIUS, 32, 24);
    this.orb = new THREE.Mesh(orbGeo, this.orbMat);
    this.orb.renderOrder = 0;
    this.scene.add(this.orb);

    // Three orthogonal great-circle gimbal rings
    const ringSpecs: { axis: "x" | "y" | "z"; token: "--axis-x" | "--axis-y" | "--axis-z" }[] = [
      { axis: "z", token: "--axis-z" }, // XY horizon ring
      { axis: "y", token: "--axis-y" }, // XZ meridian ring
      { axis: "x", token: "--axis-x" }, // YZ sagittal ring
    ];
    for (const spec of ringSpecs) {
      const mat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.72, toneMapped: false });
      const line = new THREE.LineLoop(circleGeometry(RING_RADIUS, 64, spec.axis), mat);
      line.renderOrder = 1;
      this.rings.push({ line, token: spec.token });
      this.scene.add(line);
    }

    // Internal axis spokes radiating from the origin to the 6 poles
    for (const pole of CARDINAL_POLES) {
      const end = new THREE.Vector3(...pole.axes).multiplyScalar(POLE_RADIUS * 0.82);
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), end]);
      const mat = new THREE.LineBasicMaterial({
        transparent: true,
        opacity: pole.primary ? 0.9 : 0.4,
        toneMapped: false,
      });
      const line = new THREE.LineSegments(geo, mat);
      line.renderOrder = 1;
      this.spokes.push({ line, token: pole.primary ? pole.axisToken : null });
      this.scene.add(line);
    }

    // 6 billboarded cardinal pole pucks
    const puckGeo = new THREE.PlaneGeometry(POLE_DISC_SIZE, POLE_DISC_SIZE);
    CARDINAL_POLES.forEach((pole, idx) => {
      const normalMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
      const hoverMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
      this.poleNormals.push(normalMat);
      this.poleHovers.push(hoverMat);
      const mesh = new THREE.Mesh(puckGeo, normalMat);
      const pos = new THREE.Vector3(...pole.axes).multiplyScalar(POLE_RADIUS);
      mesh.position.copy(pos);
      mesh.renderOrder = 4;
      this.scene.add(mesh);
      this.nodes.push({ axes: pole.axes, pos, hitRadius: 0.21, kind: "pole", mesh, poleIndex: idx });
    });

    // 12 meridian ring beads + 8 octahedral isometric octant gems
    const beadGeo = new THREE.SphereGeometry(0.04, 12, 8);
    const gemGeo = new THREE.OctahedronGeometry(0.064, 0);
    for (const n of UNIT_NODES) {
      if (n.degree === 1) continue;
      const isOctant = n.degree === 3;
      const r = isOctant ? OCTANT_RADIUS : MERIDIAN_RADIUS;
      const pos = new THREE.Vector3(n.unit[0] * r, n.unit[1] * r, n.unit[2] * r);
      const mesh = new THREE.Mesh(isOctant ? gemGeo : beadGeo, isOctant ? this.octantMat : this.meridianMat);
      mesh.position.copy(pos);
      mesh.renderOrder = 2;
      this.scene.add(mesh);
      this.nodes.push({
        axes: n.axes,
        pos,
        hitRadius: isOctant ? 0.115 : 0.088,
        kind: isOctant ? "octant" : "meridian",
        mesh,
      });
    }

    // Hover reticle ring for meridian & octant nodes
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.082, 0.115, 28), this.reticleMat);
    this.reticle.visible = false;
    this.reticle.renderOrder = 6;
    this.scene.add(this.reticle);
  }

  /** Apply theme colours from viewport-tokens.css. */
  setPalette(p: ViewportPalette) {
    this.palette = p;
    this.paintOrb(p);
    this.paintPoles();

    const plate = p.tone("--cube-plate");
    this.plateMat.color.copy(plate.color);
    this.plateMat.opacity = plate.alpha;

    const chamfer = p.tone("--cube-chamfer").color;
    const chamferShade = p.tone("--cube-chamfer-shade").color;
    const hover = p.tone("--cube-hover").color;

    for (const r of this.rings) {
      const axisCol = p.tone(r.token).color;
      const blended = chamfer.clone().lerp(axisCol, 0.52);
      (r.line.material as THREE.LineBasicMaterial).color.copy(blended);
    }
    for (const s of this.spokes) {
      (s.line.material as THREE.LineBasicMaterial).color.copy(s.token ? p.tone(s.token).color : chamferShade);
    }
    this.meridianMat.color.copy(chamferShade);
    this.octantMat.color.copy(chamfer);
    this.nodeHoverMat.color.copy(hover);
    this.reticleMat.color.copy(hover);
  }

  /** The currently hovered orientation node, or null. */
  get hoveredRegion(): AxisTriple | null {
    return this.hovered;
  }

  /** Highlight the hovered orientation node. Returns whether the state changed. */
  setHover(axes: AxisTriple | null): boolean {
    if (sameAxes(this.hovered, axes) || (!this.hovered && !axes)) return false;
    this.hovered = axes;
    this.reticle.visible = false;
    for (const n of this.nodes) {
      const hit = sameAxes(n.axes, axes);
      if (n.kind === "pole" && n.poleIndex != null) {
        n.mesh.material = hit ? this.poleHovers[n.poleIndex] : this.poleNormals[n.poleIndex];
        n.mesh.scale.setScalar(hit ? 1.18 : 1);
      } else {
        n.mesh.material = hit ? this.nodeHoverMat : n.kind === "octant" ? this.octantMat : this.meridianMat;
        n.mesh.scale.setScalar(hit ? 1.38 : 1);
        if (hit) {
          this.reticle.position.copy(n.pos);
          this.reticle.visible = true;
        }
      }
    }
    return true;
  }

  /**
   * Resolve which orientation node sits under `(clientX, clientY)` in window
   * CSS px, or null when outside the gyro sphere.
   */
  hit(clientX: number, clientY: number, host: DOMRect, insets: Insets | undefined, main: THREE.Camera, target: THREE.Vector3): GyroAim | null {
    const box = gyroRect(host.width, host.height, insets);
    const lx = clientX - host.left;
    const ly = clientY - host.top;
    if (lx < box.x || ly < box.y || lx > box.x + box.w || ly > box.y + box.h) return null;

    this.syncCamera(main, target);
    const ndc = new THREE.Vector2(((lx - box.x) / box.w) * 2 - 1, -((ly - box.y) / box.h) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);

    // 1. Check all 26 node hit spheres, prioritizing the node closest to the camera.
    const camDir = this.camera.position.clone().normalize();
    let bestNode: NodeEntry | null = null;
    let bestDist = Infinity;
    const sphere = new THREE.Sphere();
    const hitPt = new THREE.Vector3();
    for (const n of this.nodes) {
      // Ignore back-hemisphere small nodes so front nodes never lose to hidden rear pips.
      if (n.kind !== "pole" && n.pos.dot(camDir) < -0.1) continue;
      sphere.set(n.pos, n.hitRadius);
      if (ray.ray.intersectSphere(sphere, hitPt)) {
        const d = this.camera.position.distanceToSquared(hitPt);
        if (d < bestDist) {
          bestDist = d;
          bestNode = n;
        }
      }
    }
    if (bestNode) return aimOfAxes(bestNode.axes);

    // 2. Fall back to the core orb surface so dragging or clicking anywhere on the sphere feels responsive.
    const [orbHit] = ray.intersectObject(this.orb, false);
    if (!orbHit) return null;
    return gyroAim([orbHit.point.x, orbHit.point.y, orbHit.point.z]);
  }

  /** Draw the orientation gyro over the main viewport pass. */
  render(renderer: THREE.WebGLRenderer, main: THREE.Camera, target: THREE.Vector3, insets: Insets | undefined, cssW: number, cssH: number) {
    if (!this.palette) return;
    const box = gyroRect(cssW, cssH, insets);
    const glX = box.x;
    const glY = cssH - box.y - box.h;
    this.syncCamera(main, target);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(glX, glY, GYRO_PX, GYRO_PX);
    renderer.setViewport(glX, glY, GYRO_PX, GYRO_PX);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, cssW, cssH);
    renderer.autoClear = autoClear;
  }

  dispose() {
    const seenGeo = new Set<THREE.BufferGeometry>();
    this.scene.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (g && !seenGeo.has(g)) {
        seenGeo.add(g);
        g.dispose();
      }
    });
    this.plateMat.dispose();
    this.orbMat.dispose();
    for (const r of this.rings) (r.line.material as THREE.Material).dispose();
    for (const s of this.spokes) (s.line.material as THREE.Material).dispose();
    for (const m of this.poleNormals) {
      m.map?.dispose();
      m.dispose();
    }
    for (const m of this.poleHovers) {
      m.map?.dispose();
      m.dispose();
    }
    this.meridianMat.dispose();
    this.octantMat.dispose();
    this.nodeHoverMat.dispose();
    this.reticleMat.dispose();
  }

  private syncCamera(main: THREE.Camera, target: THREE.Vector3) {
    const cam = this.camera;
    cam.position.copy(main.position).sub(target);
    if (cam.position.lengthSq() < 1e-8) cam.position.set(1, -1, 1);
    cam.position.normalize().multiplyScalar(3);
    cam.quaternion.copy(main.quaternion);
    cam.updateMatrixWorld();

    // Backing disc stays behind the entire sphere relative to the camera.
    this.plate.quaternion.copy(cam.quaternion);
    this.plate.position.copy(cam.position).multiplyScalar(-0.45);

    // Billboard all 6 cardinal pole pucks & reticle so labels always read upright;
    // dim rear-hemisphere pucks smoothly for unmistakable 3D depth cueing.
    const camDir = cam.position.clone().normalize();
    for (const n of this.nodes) {
      if (n.kind === "pole" && n.poleIndex != null) {
        n.mesh.quaternion.copy(cam.quaternion);
        const facing = n.pos.clone().normalize().dot(camDir);
        const hovered = sameAxes(n.axes, this.hovered);
        const mat = n.mesh.material as THREE.MeshBasicMaterial;
        mat.opacity = hovered ? 1 : facing >= -0.05 ? 0.98 : 0.44;
        n.mesh.renderOrder = hovered ? 7 : facing >= 0 ? 5 : 2;
      }
    }
    if (this.reticle.visible) this.reticle.quaternion.copy(cam.quaternion);
  }

  private paintOrb(p: ViewportPalette) {
    const lit = p.tone("--cube-face-lit").color;
    const base = p.tone("--cube-face").color;
    const shade = p.tone("--cube-face-shade").color;
    const pos = this.orb.geometry.getAttribute("position");
    const nrm = this.orb.geometry.getAttribute("normal");
    const col = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const t = (nrm.getX(i) * LIGHT[0] + nrm.getY(i) * LIGHT[1] + nrm.getZ(i) * LIGHT[2] + 1) / 2;
      if (t >= 0.5) c.lerpColors(base, lit, (t - 0.5) * 2);
      else c.lerpColors(shade, base, t * 2);
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    this.orb.geometry.setAttribute("color", new THREE.BufferAttribute(col, 3));
  }

  private paintPoles() {
    const p = this.palette;
    if (!p) return;
    const gen = ++this.texGen;
    this.applyPoleTextures(p);
    const fonts = (globalThis as { document?: { fonts?: { load: (s: string) => Promise<unknown> } } }).document?.fonts;
    if (!fonts) return;
    void fonts
      .load(`700 44px ${LABEL_FONT}`)
      .then(() => {
        if (this.texGen !== gen || this.palette !== p) return;
        this.applyPoleTextures(p);
      })
      .catch(() => undefined);
  }

  private applyPoleTextures(p: ViewportPalette) {
    const fillPrimary = p.tone("--cube-face-lit").css;
    const fillBack = p.tone("--cube-face-shade").css;
    const ink = p.tone("--cube-text").css;
    const hoverFill = p.tone("--cube-hover").css;
    const hoverInk = p.tone("--cube-hover-ink").css;
    const border = p.tone("--cube-edge").css;

    CARDINAL_POLES.forEach((pole, idx) => {
      const axisCss = p.tone(pole.axisToken).css;
      this.poleNormals[idx].map?.dispose();
      this.poleNormals[idx].map = poleBadgeTexture(pole.label, pole.primary ? fillPrimary : fillBack, axisCss, ink, border, pole.primary);
      this.poleNormals[idx].needsUpdate = true;

      this.poleHovers[idx].map?.dispose();
      this.poleHovers[idx].map = poleBadgeTexture(pole.label, hoverFill, hoverInk, hoverInk, border, true);
      this.poleHovers[idx].needsUpdate = true;
    });
  }
}

function circleGeometry(radius: number, segments: number, normalAxis: "x" | "y" | "z"): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const ca = Math.cos(a) * radius;
    const sa = Math.sin(a) * radius;
    if (normalAxis === "z") pts.push(new THREE.Vector3(ca, sa, 0));
    else if (normalAxis === "y") pts.push(new THREE.Vector3(ca, 0, sa));
    else pts.push(new THREE.Vector3(0, ca, sa));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

/** Paint one circular cardinal pole badge onto a 256×256 canvas texture. */
function poleBadgeTexture(label: string, fill: string, ring: string, text: string, outline: string, solid: boolean): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const g = c.getContext("2d");
  if (g) {
    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.43;

    // Outer hairline separation ring
    g.beginPath();
    g.arc(cx, cy, r + 5, 0, Math.PI * 2);
    g.fillStyle = outline;
    g.fill();

    // Main circular puck body
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fillStyle = fill;
    g.fill();

    // Axis colour rim (solid on primary poles, subtle dashed ring on opposite poles)
    g.beginPath();
    g.arc(cx, cy, r - 6, 0, Math.PI * 2);
    g.strokeStyle = ring;
    g.lineWidth = solid ? 14 : 9;
    if (!solid) g.setLineDash([18, 12]);
    g.stroke();
    g.setLineDash([]);

    // Crisp uppercase mono label centered inside the puck
    const basePx = label.length >= 5 ? 54 : label.length === 4 ? 62 : 70;
    g.font = `700 ${basePx}px ${LABEL_FONT}`;
    g.fillStyle = text;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, cx, cy + 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
