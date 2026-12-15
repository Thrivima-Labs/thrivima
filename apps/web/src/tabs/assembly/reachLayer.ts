/**
 * The robot overlays in the assembly view: the reach envelope as a cloud of
 * points where the tool can go, the trajectory's tool path as a line, and
 * the IK target while the tool is dragged. Chrome, not geometry: never
 * picked, never in the view's bounds, drawn in the theme's tokens.
 */
import * as THREE from "three";
import type { OverlayContext } from "../../viewport/types";
import { viewportPalette } from "../../viewport/theme";

const noRaycast = () => undefined;

export class RobotLayer {
  private readonly root = new THREE.Group();
  private cloud: THREE.Points | null = null;
  private path: THREE.Line | null = null;
  private target: THREE.Mesh | null = null;

  constructor(private ctx: OverlayContext) {
    this.root.userData.noAO = true;
    this.root.frustumCulled = false;
    ctx.scene.add(this.root);
  }

  /** The reach envelope's points (world mm, xyz); null hides it. */
  setCloud(points: Float32Array | null, theme: "dark" | "light") {
    this.drop("cloud");
    if (points?.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(points, 3));
      const tone = viewportPalette(theme).tone("--accent-solid");
      const m = new THREE.PointsMaterial({ color: tone.color.clone(), size: 3, sizeAttenuation: false, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
      // The cloud counts in the view's clip bounds: the tool's reach goes past the parts, and must not be cut off.
      this.cloud = this.prepare(new THREE.Points(g, m), true);
    }
    this.ctx.render();
  }

  /** The tool's path along a trajectory (world mm); null hides it. */
  setPath(points: Float32Array | null, theme: "dark" | "light") {
    this.drop("path");
    if (points && points.length >= 6) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(points, 3));
      const tone = viewportPalette(theme).tone("--preview-add");
      const m = new THREE.LineBasicMaterial({ color: tone.color.clone(), transparent: true, opacity: 0.9, depthTest: false, toneMapped: false });
      this.path = this.prepare(new THREE.Line(g, m));
      this.path.renderOrder = 10;
    }
    this.ctx.render();
  }

  /** The IK target (world mm) and its size in mm; null hides it. */
  setTarget(at: [number, number, number] | null, radius: number, reached: boolean, theme: "dark" | "light") {
    if (!at) {
      this.drop("target");
      this.ctx.render();
      return;
    }
    const tone = viewportPalette(theme).tone(reached ? "--select-2" : "--preview-remove");
    if (!this.target) {
      const m = new THREE.MeshBasicMaterial({ color: tone.color.clone(), transparent: true, opacity: 0.85, depthTest: false, toneMapped: false });
      this.target = this.prepare(new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), m));
      this.target.renderOrder = 11;
    }
    (this.target.material as THREE.MeshBasicMaterial).color.copy(tone.color);
    this.target.position.set(...at);
    this.target.scale.setScalar(radius);
    this.ctx.render();
  }

  private prepare<T extends THREE.Object3D>(o: T, inBounds = false): T {
    o.raycast = noRaycast;
    o.frustumCulled = false;
    o.userData.noBounds = !inBounds;
    o.userData.noAO = true;
    o.userData.mateMarker = true;
    this.root.add(o);
    return o;
  }

  private drop(which: "cloud" | "path" | "target") {
    const o = this[which];
    if (!o) return;
    this.root.remove(o);
    (o as THREE.Mesh).geometry.dispose();
    ((o as THREE.Mesh).material as THREE.Material).dispose();
    this[which] = null;
  }

  dispose() {
    this.drop("cloud");
    this.drop("path");
    this.drop("target");
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }
}
