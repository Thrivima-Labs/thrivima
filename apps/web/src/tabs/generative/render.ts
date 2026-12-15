/**
 * three.js for the candidate browser: one shared off-screen renderer draws
 * every thumbnail (a dialog with twelve WebGL contexts would hit the
 * browser's limit), and a small viewer plays the morph frames.
 */
import * as THREE from "three";
import { f32, u32 } from "../../api/http";
import { viewportPalette } from "../../viewport/theme";

export interface WireMesh {
  positions: string;
  indices: string;
  triangles: number;
  bytes?: { positions: number; indices: number };
  /** Decoded arrays (shape-study morph frames are made in the browser). */
  raw?: { positions: Float32Array; indices: Uint32Array };
}

const palette = () => viewportPalette(document.documentElement.dataset.theme === "light" ? "light" : "dark");

export function geometry(m: WireMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(m.raw?.positions ?? f32(m.positions), 3));
  g.setIndex(new THREE.BufferAttribute(m.raw?.indices ?? u32(m.indices), 1));
  g.computeVertexNormals();
  return g;
}

function stage(pal: ReturnType<typeof palette>) {
  const scene = new THREE.Scene();
  const white = new THREE.Color(1, 1, 1);
  scene.add(new THREE.HemisphereLight(white, pal.tone("--viewport-bottom").color, 2.2), new THREE.AmbientLight(white, 0.35));
  const key = new THREE.DirectionalLight(white, 1.2);
  key.position.set(1, -1.5, 2);
  scene.add(key);
  return scene;
}

/** Aim `camera` so a box of the given centre and radius fills the view (Z up, iso-ish). */
function frameBox(camera: THREE.PerspectiveCamera, centre: THREE.Vector3, r: number) {
  camera.up.set(0, 0, 1);
  camera.position.copy(centre).add(new THREE.Vector3(1.4, -2.0, 1.2).setLength((r / Math.sin(THREE.MathUtils.degToRad(35 / 2))) * 1.05));
  camera.lookAt(centre);
  camera.near = r / 100;
  camera.far = r * 100;
  camera.updateProjectionMatrix();
}

let shared: { renderer: THREE.WebGLRenderer; size: number } | null = null;

/** A PNG data URL of `m`, `size` px square. */
export function thumbnail(m: WireMesh, size = 220): string {
  if (!shared || shared.size !== size) {
    shared?.renderer.dispose();
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(size, size, false);
    shared = { renderer, size };
  }
  const pal = palette();
  const scene = stage(pal);
  const g = geometry(m);
  const mat = new THREE.MeshStandardMaterial({ color: pal.tone("--part-default").color.clone(), metalness: 0.1, roughness: 0.6 });
  scene.add(new THREE.Mesh(g, mat));
  g.computeBoundingSphere();
  const s = g.boundingSphere!;
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  frameBox(camera, s.center, s.radius);
  shared.renderer.render(scene, camera);
  const url = shared.renderer.domElement.toDataURL("image/png");
  g.dispose();
  mat.dispose();
  return url;
}

/** A live viewer for morph frames: show(i) swaps the frame, png() grabs it. */
export class MorphViewer {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  private meshes: THREE.Mesh[] = [];
  private material: THREE.MeshStandardMaterial;

  constructor(host: HTMLElement, frames: WireMesh[], label: string) {
    const w = host.clientWidth || 640;
    const h = Math.round(Math.min(420, w * 0.62));
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.setAttribute("role", "img");
    this.renderer.domElement.setAttribute("aria-label", label);
    host.appendChild(this.renderer.domElement);
    this.camera.aspect = w / h;
    const pal = palette();
    this.scene = stage(pal);
    this.material = new THREE.MeshStandardMaterial({ color: pal.tone("--part-default").color.clone(), metalness: 0.1, roughness: 0.6 });
    const box = new THREE.Box3();
    for (const f of frames) {
      const g = geometry(f);
      g.computeBoundingBox();
      box.union(g.boundingBox!);
      const mesh = new THREE.Mesh(g, this.material);
      mesh.visible = false;
      this.meshes.push(mesh);
      this.scene.add(mesh);
    }
    frameBox(this.camera, box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3()).length() / 2);
  }

  show(i: number) {
    this.meshes.forEach((m, k) => (m.visible = k === i));
    this.renderer.render(this.scene, this.camera);
  }

  png(): Promise<Blob | null> {
    return new Promise((res) => this.renderer.domElement.toBlob(res, "image/png"));
  }

  dispose() {
    for (const m of this.meshes) m.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
