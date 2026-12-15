/**
 * R7-F: 3D annotations on the model: each PMI item's text (dimension value
 * and tolerance, feature control frame, datum letter, finish, note) at its
 * 3D position, with a leader to the feature it is on. Drawn in the view's
 * CSS2D label layer, so the labels face the reader at any angle.
 */
import { useEffect } from "react";
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { PmiRow } from "@graphicad/ai-core/src/pmi";
import { tokenColor } from "./analysisLayer";
import { usePmiRows } from "./pmiRows";
import type { AnalysisContext } from "./useAnalysisPanels";
import "./analysis.css";

function labelOf(r: PmiRow): HTMLElement {
  const el = document.createElement("div");
  el.className = `pmi-label pmi-label--${r.type}${r.status === "error" ? " pmi-label--error" : ""}`;
  el.dataset.pmi = r.id;
  const text = r.status === "error" ? `${r.type}: ${r.message ?? "broken"}` : String(r.text ?? "");
  if (r.type === "gdt" && r.status !== "error") {
    for (const line of text.split("\n")) {
      const row = document.createElement("div");
      for (const cell of line.split("|")) {
        const s = document.createElement("span");
        s.textContent = cell;
        row.appendChild(s);
      }
      el.appendChild(row);
    }
  } else {
    el.textContent = text;
  }
  el.setAttribute("role", "note");
  el.setAttribute("aria-label", `${r.type.replace("_", " ")} ${text.replace(/\|/g, " ")}`);
  return el;
}

export function drawPmi(scene: THREE.Object3D, rows: PmiRow[], visible?: ReadonlySet<string> | null): THREE.Group {
  const g = new THREE.Group();
  g.name = "r7-pmi";
  g.userData.noBounds = true;
  g.userData.excludeBounds = true;
  let leader: THREE.LineBasicMaterial | null = null;
  for (const r of rows) {
    if (!r.position || (visible && !visible.has(r.id))) continue;
    const label = new CSS2DObject(labelOf(r));
    label.position.fromArray(r.position);
    g.add(label);
    const ends = [r.anchor, r.anchor2].filter((a): a is [number, number, number] => !!a);
    for (const a of ends) {
      leader ??= new THREE.LineBasicMaterial({ color: tokenColor("--pmi-leader"), depthTest: false, transparent: true, opacity: 0.9 });
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...r.position)]);
      const line = new THREE.Line(geo, leader);
      line.renderOrder = 5;
      g.add(line);
    }
  }
  scene.add(g);
  return g;
}

export function clearPmi(scene: THREE.Object3D, g: THREE.Group): void {
  scene.remove(g);
  const mats = new Set<THREE.Material>();
  g.traverse((o) => {
    if (o instanceof CSS2DObject) o.element.remove();
    if (o instanceof THREE.Line) {
      o.geometry.dispose();
      if (Array.isArray(o.material)) o.material.forEach((m) => mats.add(m));
      else if (o.material) mats.add(o.material);
    }
  });
  for (const m of mats) m.dispose();
}

export default function PmiLayer(c: AnalysisContext) {
  const { rows } = usePmiRows(c);
  useEffect(() => {
    const ov = c.overlay;
    if (!ov || !rows) return;
    const g = drawPmi(ov.scene, rows);
    ov.render();
    return () => {
      clearPmi(ov.scene, g);
      ov.render();
    };
  }, [rows, c.overlay, c.theme]);
  return null;
}
