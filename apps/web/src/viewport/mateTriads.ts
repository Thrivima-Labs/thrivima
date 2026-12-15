/**
 * Connector markers in the assembly view. Each one is a small triad
 * (red X, green Y, blue Z) with a ring: Z is the mate axis, the ring colour
 * says which side of the mate it is. The size stays constant on screen, and
 * the geometry is marked so it is neither picked nor counted in the view's
 * clip bounds — a zoomed-out marker would otherwise swell those bounds.
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { OverlayContext } from "./types";
import { viewportPalette } from "./theme";

/** What the assembly asks the view to draw. Structural so the viewport does not import the tab. */
export interface MateTriadView {
  frame: { origin: [number, number, number]; x: [number, number, number]; z: [number, number, number] };
  role: "joint" | "a" | "b";
  pending: boolean;
  selected: boolean;
  error: boolean;
  label: string;
  nudge: number;
}

/** Length of the mate axis, in CSS pixels. */
const SHAFT_PX = 36;

const shaftGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 10);
shaftGeo.translate(0, 0.5, 0);
const coneGeo = new THREE.ConeGeometry(0.09, 0.22, 10);
coneGeo.translate(0, 0.11, 0);
const ringGeo = new THREE.RingGeometry(0.26, 0.4, 40);
const discGeo = new THREE.CircleGeometry(0.09, 16);

const AXIS = [
  { dir: new THREE.Vector3(1, 0, 0), token: "--axis-x", length: 0.82 },
  { dir: new THREE.Vector3(0, 1, 0), token: "--axis-y", length: 0.62 },
  { dir: new THREE.Vector3(0, 0, 1), token: "--axis-z", length: 1 },
] as const;

function alongY(dir: THREE.Vector3): THREE.Quaternion {
  return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
}

function chrome(color: THREE.Color, opacity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  return m;
}

function screenScale(camera: THREE.Camera, origin: THREE.Vector3, cssHeight: number): number {
  const dist = Math.max(camera.position.distanceTo(origin), 1e-3);
  const h = Math.max(cssHeight, 1);
  let worldPerPx: number;
  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const p = camera as THREE.PerspectiveCamera;
    worldPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(p.fov) / 2) * dist) / h;
  } else if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const o = camera as THREE.OrthographicCamera;
    worldPerPx = (o.top - o.bottom) / (h * (o.zoom || 1));
  } else worldPerPx = dist / h;
  return worldPerPx * SHAFT_PX;
}

export class MateTriadLayer {
  private readonly root = new THREE.Group();
  private readonly groups: THREE.Group[] = [];
  private readonly trash = new Set<THREE.Material>();
  private readonly labels: CSS2DObject[] = [];

  constructor(private ctx: OverlayContext) {
    // Screen-sized, so a zoomed-out marker must not grow the clip sphere.
    this.root.userData.excludeBounds = true;
    this.root.frustumCulled = false;
    ctx.scene.add(this.root);
  }

  set(draws: readonly MateTriadView[], theme: "dark" | "light") {
    this.clear();
    const pal = viewportPalette(theme);
    const tone = (token: string) => pal.tone(token).color;
    for (const d of draws) {
      const g = new THREE.Group();
      g.frustumCulled = false;
      const x = new THREE.Vector3(...d.frame.x);
      const z = new THREE.Vector3(...d.frame.z);
      if (x.lengthSq() < 1e-12 || z.lengthSq() < 1e-12) continue;
      x.normalize();
      z.normalize();
      const y = new THREE.Vector3().crossVectors(z, x);
      if (y.lengthSq() < 1e-12) continue;
      y.normalize();
      x.crossVectors(y, z).normalize();
      g.position.set(...d.frame.origin);
      g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
      // Groups are not drawn, so onBeforeRender never runs on them. Each mesh
      // fits the group before its own model matrix is taken, which keeps the
      // marker a constant size on screen without asking for another frame.
      const fit = (camera: THREE.Camera) => {
        const h = this.ctx.dom.clientHeight;
        if (h < 2) return;
        const s = screenScale(camera, g.position, h);
        if (Math.abs(g.scale.x - s) > s * 1e-3) {
          g.scale.setScalar(s);
          g.updateMatrixWorld(true);
        }
      };
      const h0 = this.ctx.dom.clientHeight;
      if (h0 >= 2) g.scale.setScalar(screenScale(this.ctx.camera(), g.position, h0));

      const ringToken = d.error ? "--danger" : d.role === "a" ? "--select" : d.role === "b" ? "--select-2" : d.selected ? "--select" : "--sk-full";
      const ringOpacity = d.pending ? 0.85 : 1;
      this.addMesh(g, ringGeo, chrome(tone(ringToken), ringOpacity), fit);
      this.addMesh(g, discGeo, chrome(tone("--sk-full"), d.pending ? 0.9 : 1), fit);
      for (const axis of AXIS) {
        const q = alongY(axis.dir);
        const mat = chrome(tone(axis.token), 1);
        const shaft = this.addMesh(g, shaftGeo, mat, fit);
        shaft.quaternion.copy(q);
        shaft.scale.set(1, axis.length, 1);
        const head = this.addMesh(g, coneGeo, mat, fit);
        head.quaternion.copy(q);
        head.position.copy(axis.dir).multiplyScalar(axis.length);
      }

      const el = document.createElement("span");
      el.className = `mate-marker${d.role === "a" ? " is-a" : d.role === "b" ? " is-b" : ""}${d.error ? " is-error" : ""}${d.pending ? " is-pending" : ""}`;
      el.textContent = d.label;
      const label = new CSS2DObject(el);
      // Past the mate-axis tip; a shared joint steps each name along X.
      label.position.set(d.nudge * 0.7, 0, 1.35);
      g.add(label);
      this.labels.push(label);

      this.root.add(g);
      this.groups.push(g);
    }
    this.ctx.render();
  }

  dispose() {
    this.clear();
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }

  private addMesh(parent: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.MeshBasicMaterial, fit: (camera: THREE.Camera) => void): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    mesh.userData.mateMarker = true;
    // The drag raycast walks every mesh. A marker is chrome, not a part.
    mesh.raycast = () => {};
    mesh.onBeforeRender = (_r, _s, camera) => fit(camera);
    parent.add(mesh);
    this.trash.add(mat);
    return mesh;
  }

  private clear() {
    for (const l of this.labels) {
      l.element.remove();
      l.removeFromParent();
    }
    this.labels.length = 0;
    for (const g of this.groups) g.removeFromParent();
    this.groups.length = 0;
    for (const t of this.trash) t.dispose();
    this.trash.clear();
    this.root.clear();
  }
}
