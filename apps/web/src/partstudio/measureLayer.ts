/**
 * The measured distance drawn on the model: a line between its two points,
 * a dot at each end, and dashed legs along X, Y and Z (red, green, blue, the
 * axis colours) that add up to it, so ΔX, ΔY and ΔZ read on the model.
 *
 * Chrome, not geometry: drawn over the parts, never picked, never in the
 * bounds that fit the view or set the clip planes (as cgLayer.ts).
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { viewportPalette, type ThemeName } from "../viewport/theme";
import type { OverlayContext } from "../viewport/types";
import type { Span, V } from "./distance";

/** Dash and gap of the legs, CSS px. */
const DASH_PX = 6;
const GAP_PX = 4;

export class MeasureLayer {
  private readonly root = new THREE.Group();
  private dashed: THREE.LineDashedMaterial[] = [];
  private unsubscribe: (() => void) | null = null;

  constructor(private ctx: OverlayContext) {
    this.root.name = "measure-span";
    this.root.userData.excludeBounds = true;
    this.root.userData.noBounds = true;
    this.root.frustumCulled = false;
    this.root.renderOrder = 1000;
    ctx.scene.add(this.root);
  }

  /** Draws `span` (or nothing). Legs shorter than a hair are left out. */
  set(span: Span | null, theme: ThemeName) {
    this.clear();
    if (!span) {
      this.ctx.render();
      return;
    }
    const pal = viewportPalette(theme);
    const tone = (t: string) => pal.tone(t).color;
    const line = (pts: V[], mat: THREE.Material) => {
      const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
      const l = new THREE.Line(geo, mat);
      l.computeLineDistances();
      l.renderOrder = 1000;
      l.frustumCulled = false;
      l.userData.noBounds = true;
      this.root.add(l);
    };
    const solid = new THREE.LineBasicMaterial({ color: tone("--accent-solid"), depthTest: false, transparent: true, opacity: 1 });
    line([span.a, span.b], solid);
    // Legs: X from a, then Y, then Z, ending at b.
    const tol = Math.max(1e-6, Math.hypot(span.b[0] - span.a[0], span.b[1] - span.a[1], span.b[2] - span.a[2]) * 1e-4);
    let at: V = [...span.a];
    const legs = ["--axis-x", "--axis-y", "--axis-z"];
    const axes = legs.filter((_, k) => Math.abs(span.b[k] - span.a[k]) > tol).length;
    // A distance along one axis is its own leg: nothing to split.
    if (axes > 1) {
      for (let k = 0; k < 3; k++) {
        if (Math.abs(span.b[k] - span.a[k]) <= tol) continue;
        const next: V = [...at];
        next[k] = span.b[k];
        const m = new THREE.LineDashedMaterial({ color: tone(legs[k]), depthTest: false, transparent: true, opacity: 0.95, dashSize: 1, gapSize: 1 });
        this.dashed.push(m);
        line([at, next], m);
        at = next;
      }
    }
    for (const p of [span.a, span.b]) {
      const el = document.createElement("div");
      el.className = "ps-measure-dot";
      const dot = new CSS2DObject(el);
      dot.position.set(...p);
      this.root.add(dot);
    }
    const fit = () => {
      const w = this.ctx.worldPerPixel();
      for (const m of this.dashed) {
        m.dashSize = DASH_PX * w;
        m.gapSize = GAP_PX * w;
      }
    };
    fit();
    this.unsubscribe = this.ctx.onCameraChange(fit);
    this.ctx.render();
  }

  private clear() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.dashed = [];
    for (const o of [...this.root.children]) {
      this.root.remove(o);
      if (o instanceof CSS2DObject) o.element.remove();
      if (o instanceof THREE.Line) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    }
  }

  dispose() {
    this.clear();
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }
}
