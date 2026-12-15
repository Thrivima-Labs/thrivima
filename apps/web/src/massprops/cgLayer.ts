/**
 * The centre-of-gravity marker in the view: a ball with a crosshair at the
 * centre of mass and a triad along the principal axes (1 red, 2 green, 3
 * blue: smallest to largest moment), a constant size on screen. With a
 * stability result it also draws the drop line from the centre of mass to
 * its ground point, the support polygon and its weakest edge.
 *
 * Chrome, not geometry: not picked, not in the clip bounds (as mateTriads.ts).
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { OverlayContext } from "../viewport/types";
import { viewportPalette, type ThemeName } from "../viewport/theme";
import type { StabilityJson } from "./report";
import type { V3 } from "./rigid";

export interface CgView {
  com: V3;
  /** Principal axes, smallest moment first; none draws a world-aligned crosshair only. */
  axes: [V3, V3, V3] | null;
  label: string;
  stability?: StabilityJson | null;
}

/** Length of the longest triad arm, CSS px. */
const ARM_PX = 44;

const ballGeo = new THREE.SphereGeometry(0.13, 20, 14);
const shaftGeo = new THREE.CylinderGeometry(0.025, 0.025, 1, 8);
shaftGeo.translate(0, 0.5, 0);
const coneGeo = new THREE.ConeGeometry(0.075, 0.2, 10);
coneGeo.translate(0, 0.1, 0);

function worldPerPx(camera: THREE.Camera, at: THREE.Vector3, cssHeight: number): number {
  const h = Math.max(cssHeight, 1);
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const o = camera as THREE.OrthographicCamera;
    return (o.top - o.bottom) / (h * (o.zoom || 1));
  }
  const dist = Math.max(camera.position.distanceTo(at), 1e-3);
  const p = camera as THREE.PerspectiveCamera;
  return p.isPerspectiveCamera ? (2 * Math.tan(THREE.MathUtils.degToRad(p.fov) / 2) * dist) / h : dist / h;
}

export class CgMarkerLayer {
  private readonly root = new THREE.Group();
  private readonly trash: { dispose(): void }[] = [];
  private label: CSS2DObject | null = null;

  constructor(private ctx: OverlayContext) {
    this.root.userData.excludeBounds = true;
    this.root.frustumCulled = false;
    this.root.name = "cg-marker";
    ctx.scene.add(this.root);
  }

  set(view: CgView | null, theme: ThemeName) {
    this.clear();
    if (!view) {
      this.ctx.render();
      return;
    }
    const pal = viewportPalette(theme);
    const tone = (token: string) => pal.tone(token).color;
    const g = new THREE.Group();
    g.frustumCulled = false;
    g.position.set(...view.com);
    const fit = (camera: THREE.Camera) => {
      const s = worldPerPx(camera, g.position, this.ctx.dom.clientHeight) * ARM_PX;
      if (Math.abs(g.scale.x - s) > s * 1e-3) {
        g.scale.setScalar(s);
        g.updateMatrixWorld(true);
      }
    };
    g.scale.setScalar(worldPerPx(this.ctx.camera(), g.position, this.ctx.dom.clientHeight) * ARM_PX);

    // A two-tone ball reads as "centre of gravity" at any zoom.
    this.mesh(g, ballGeo, this.chrome(tone("--text"), 1), fit);
    const axes: V3[] = view.axes ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const tokens = ["--axis-x", "--axis-y", "--axis-z"];
    axes.forEach((a, k) => {
      const dir = new THREE.Vector3(...a).normalize();
      const mat = this.chrome(tone(tokens[k]), 1);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      // Both ways through the centre: a crosshair; the arrowhead marks the axis' direction.
      const back = this.mesh(g, shaftGeo, mat, fit);
      back.quaternion.copy(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().negate()));
      back.scale.set(1, 0.45, 1);
      const shaft = this.mesh(g, shaftGeo, mat, fit);
      shaft.quaternion.copy(q);
      const head = this.mesh(g, coneGeo, mat, fit);
      head.quaternion.copy(q);
      head.position.copy(dir);
    });

    const el = document.createElement("span");
    el.className = "cg-marker";
    el.dataset.com = view.com.map((v) => v.toFixed(3)).join(",");
    el.textContent = view.label;
    const label = new CSS2DObject(el);
    label.position.set(0.25, 0.25, 0.35);
    g.add(label);
    this.label = label;
    this.root.add(g);

    const s = view.stability;
    if (s) {
      const good = s.ok && s.inside;
      const lineMat = new THREE.LineDashedMaterial({ color: tone(good ? "--success" : "--danger"), dashSize: 1, gapSize: 1, depthTest: false, toneMapped: false });
      this.trash.push(lineMat);
      const drop = this.line([view.com, s.ground_point_mm], lineMat);
      // Dashes a few px long at any zoom: the dash size follows the scale like the triad.
      drop.onBeforeRender = (_r, _s, camera) => {
        const px = worldPerPx(camera, g.position, this.ctx.dom.clientHeight);
        lineMat.dashSize = 6 * px;
        lineMat.gapSize = 4 * px;
      };
      drop.userData.cgDrop = true;
      if (s.polygon_mm.length >= 2) {
        const polyMat = new THREE.LineBasicMaterial({ color: tone("--text-secondary"), depthTest: false, toneMapped: false, transparent: true, opacity: 0.85 });
        this.trash.push(polyMat);
        this.line([...s.polygon_mm, s.polygon_mm[0]], polyMat);
      }
      if (s.weakest_edge_mm) {
        const weakMat = new THREE.LineBasicMaterial({ color: tone(good ? "--warning" : "--danger"), depthTest: false, toneMapped: false });
        this.trash.push(weakMat);
        this.line(s.weakest_edge_mm, weakMat);
      }
      const dot = new THREE.Group();
      dot.position.set(...s.ground_point_mm);
      dot.scale.copy(g.scale);
      this.mesh(dot, ballGeo, this.chrome(tone(good ? "--success" : "--danger"), 1), (camera) => {
        const k = worldPerPx(camera, dot.position, this.ctx.dom.clientHeight) * ARM_PX * 0.6;
        if (Math.abs(dot.scale.x - k) > k * 1e-3) {
          dot.scale.setScalar(k);
          dot.updateMatrixWorld(true);
        }
      });
      this.root.add(dot);
    }
    this.ctx.render();
  }

  dispose() {
    this.clear();
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }

  private chrome(color: THREE.Color, opacity: number): THREE.MeshBasicMaterial {
    const m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: false, depthWrite: false, toneMapped: false });
    this.trash.push(m);
    return m;
  }

  private mesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, fit: (camera: THREE.Camera) => void): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 21;
    mesh.userData.cgMarker = true;
    mesh.raycast = () => {};
    mesh.onBeforeRender = (_r, _s, camera) => fit(camera);
    parent.add(mesh);
    return mesh;
  }

  private line(points: readonly V3[], mat: THREE.LineBasicMaterial | THREE.LineDashedMaterial): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)));
    this.trash.push(geo);
    const line = new THREE.Line(geo, mat);
    line.computeLineDistances();
    line.frustumCulled = false;
    line.renderOrder = 20;
    line.raycast = () => {};
    this.root.add(line);
    return line;
  }

  private clear() {
    if (this.label) {
      this.label.element.remove();
      this.label.removeFromParent();
      this.label = null;
    }
    this.root.clear();
    for (const t of this.trash) t.dispose();
    this.trash.length = 0;
  }
}
