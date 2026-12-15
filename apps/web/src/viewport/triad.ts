/**
 * Corner axis triad (plan §3.8, REN-6): X, Y and Z in a 72 CSS px square at
 * the bottom-left of the view, turning with the camera. It is drawn into the
 * main canvas after the main pass with a scissor, so the view keeps exactly
 * one canvas; the letters are DOM, crisp at any pixel ratio.
 */
import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { ViewportPalette } from "./theme";

/** Side of the triad's square, CSS px. */
export const TRIAD_PX = 72;
/** Gap between the square and the canvas corner (after insets). */
export const TRIAD_MARGIN_PX = 4;

const AXES = [
  { label: "X", dir: new THREE.Vector3(1, 0, 0), token: "--axis-x", cls: "vp-triad-x" },
  { label: "Y", dir: new THREE.Vector3(0, 1, 0), token: "--axis-y", cls: "vp-triad-y" },
  { label: "Z", dir: new THREE.Vector3(0, 0, 1), token: "--axis-z", cls: "vp-triad-z" },
] as const;

// In the triad camera's units (its frustum is -1..1): shafts stop short of
// the letters, which sit just past their tips.
const SHAFT = 0.68;
const LABEL_AT = 0.9;

export class CornerTriad {
  readonly dom: HTMLDivElement;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  private geometry = new LineSegmentsGeometry();
  private material = new LineMaterial({ linewidth: 2, vertexColors: true, worldUnits: false, depthTest: false, toneMapped: false });
  private labels: HTMLSpanElement[];
  private tip = new THREE.Vector3();
  private view = new THREE.Vector3();

  constructor(host: HTMLElement) {
    const pos: number[] = [];
    for (const a of AXES) pos.push(0, 0, 0, a.dir.x * SHAFT, a.dir.y * SHAFT, a.dir.z * SHAFT);
    this.geometry.setPositions(new Float32Array(pos));
    this.scene.add(new LineSegments2(this.geometry, this.material));
    this.dom = document.createElement("div");
    this.dom.className = "vp-triad";
    this.dom.setAttribute("aria-hidden", "true");
    this.dom.style.width = this.dom.style.height = `${TRIAD_PX}px`;
    this.labels = AXES.map((a) => {
      const s = document.createElement("span");
      s.className = `vp-triad-label ${a.cls}`;
      s.textContent = a.label;
      this.dom.appendChild(s);
      return s;
    });
    host.appendChild(this.dom);
  }

  /** Axis colours from the theme tokens. */
  setPalette(p: ViewportPalette) {
    const col: number[] = [];
    for (const a of AXES) {
      const c = p.tone(a.token).color;
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    this.geometry.setColors(new Float32Array(col));
  }

  /**
   * Draws the triad over the frame just rendered and places its letters.
   * `main` is the view's camera; the triad turns with it about its own origin.
   * `at` is its square's offset from the canvas's bottom-left corner, CSS px.
   */
  render(renderer: THREE.WebGLRenderer, main: THREE.Camera, target: THREE.Vector3, at: { left: number; bottom: number }, cssW: number, cssH: number) {
    const { left, bottom } = at;
    this.dom.style.left = `${left}px`;
    this.dom.style.bottom = `${bottom}px`;

    const cam = this.camera;
    cam.position.copy(main.position).sub(target).normalize().multiplyScalar(3);
    // The main camera's rotation as it is, roll included.
    cam.quaternion.copy(main.quaternion);
    cam.updateMatrixWorld();

    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(left, bottom, TRIAD_PX, TRIAD_PX);
    renderer.setViewport(left, bottom, TRIAD_PX, TRIAD_PX);
    renderer.render(this.scene, cam);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, cssW, cssH);
    renderer.autoClear = autoClear;

    // Letters at the projected tips; an axis pointing away from the viewer is dimmed.
    this.view.copy(cam.position).normalize();
    AXES.forEach((a, i) => {
      this.tip.copy(a.dir).multiplyScalar(LABEL_AT).project(cam);
      const x = ((this.tip.x + 1) / 2) * TRIAD_PX;
      const y = ((1 - this.tip.y) / 2) * TRIAD_PX;
      const s = this.labels[i];
      s.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
      s.style.opacity = a.dir.dot(this.view) < -0.2 ? "0.75" : "1";
    });
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.dom.remove();
  }
}
