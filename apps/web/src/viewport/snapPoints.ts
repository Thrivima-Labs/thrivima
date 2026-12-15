/**
 * Snap points in the view (the Component's Mate picks, partstudio/mateSnap.ts):
 * a small dot at each place on the face under the cursor that a click could
 * take, and the one it will take larger and named ("Hole centre"). HTML
 * anchored in 3D, like the connector labels, so the dots keep their size at
 * any zoom and never take a click (pointer-events stay off in the CSS).
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { OverlayContext } from "./types";

export interface SnapPointView {
  at: [number, number, number];
  /** Set on the point a click takes: drawn larger, with this name. */
  label?: string;
}

export class SnapPointLayer {
  private readonly root = new THREE.Group();
  private readonly marks: CSS2DObject[] = [];

  constructor(private ctx: OverlayContext) {
    this.root.userData.excludeBounds = true;
    ctx.scene.add(this.root);
  }

  set(points: readonly SnapPointView[]) {
    this.clear();
    for (const p of points) {
      const el = document.createElement("span");
      el.className = p.label ? "snap-point is-on" : "snap-point";
      if (p.label) {
        const name = document.createElement("span");
        name.className = "snap-point-label";
        name.textContent = p.label;
        el.append(name);
      }
      const mark = new CSS2DObject(el);
      mark.position.set(...p.at);
      this.root.add(mark);
      this.marks.push(mark);
    }
    this.ctx.render();
  }

  dispose() {
    this.clear();
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }

  private clear() {
    for (const m of this.marks) {
      m.element.remove();
      m.removeFromParent();
    }
    this.marks.length = 0;
  }
}
