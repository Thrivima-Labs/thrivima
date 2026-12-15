/**
 * GPU ID picking for hover over big models (plan §3.12). A CPU ray cast
 * tests every triangle of every body: above a few hundred thousand
 * triangles that is tens of milliseconds, on every pointer move. Instead the
 * pickable meshes are drawn into a single pixel, the one under the pointer
 * (`setViewOffset`), writing which body, which B-rep face and how far along
 * the pick ray; one `readRenderTargetPixels` reads it back. The vertex
 * shader still runs for every vertex, but on the GPU, and nothing is shaded
 * beyond that pixel.
 *
 * Clicks keep the exact CPU ray cast. Edges, vertices, planes and sketches
 * are cheap to test on the CPU and stay there, so hover still ranks them.
 */
import * as THREE from "three";

/** Cleared to zero: no body, no face, no distance, alpha 0 ("nothing here"). */
const BLACK = new THREE.Color(0, 0, 0);

/** Above this many pickable triangles, hover picks on the GPU (plan §3.12). */
export const GPU_PICK_TRIANGLES = 200_000;

const vertexShader = /* glsl */ `
attribute float pickFace;
uniform float orthographic;
varying float vFace;
varying float vDist;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // The same distance a THREE.Raycaster reports: from the camera (perspective), from its plane (orthographic).
  vDist = orthographic > 0.5 ? -mv.z : length(mv.xyz);
  vFace = pickFace;
  gl_Position = projectionMatrix * mv;
}`;

const fragmentShader = /* glsl */ `
uniform float body;
varying float vFace;
varying float vDist;
void main() {
  // A face's three corners carry the same index; interpolation only adds rounding.
  gl_FragColor = vec4(body, floor(vFace + 0.5), vDist, 1.0);
}`;

/** What lies under the pointer: the index of the mesh in the list given, its B-rep face index (-1: none), and the ray distance. */
export interface GpuHit {
  index: number;
  face: number;
  depth: number;
}

/**
 * Per vertex, the index of the B-rep face its triangles belong to (-1 for a
 * mesh without faces). Kernel meshes keep each face's vertices apart (that
 * is what keeps edges sharp), so a vertex belongs to one face.
 */
export function faceAttribute(vertexCount: number, index: ArrayLike<number> | null, faces: readonly { start: number; count: number }[] | undefined): Float32Array {
  const out = new Float32Array(vertexCount).fill(-1);
  if (!index || !faces) return out;
  faces.forEach((f, i) => {
    for (let k = f.start; k < f.start + f.count; k++) out[index[k]] = i;
  });
  return out;
}

/** Triangles a mesh draws. */
export const trianglesOf = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

interface Proxy {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  source: THREE.Mesh;
}

export class GpuPicker {
  private target: THREE.WebGLRenderTarget | null = null;
  private scene = new THREE.Scene();
  private proxies = new Map<THREE.Mesh, Proxy>();
  private pixel = new Float32Array(4);
  private clear = new THREE.Color();

  constructor(private renderer: THREE.WebGLRenderer) {
    this.scene.matrixWorldAutoUpdate = false;
  }

  /** Float colour targets can be drawn into and read back (WebGL 2 with EXT_color_buffer_float). */
  get supported(): boolean {
    return this.renderer.capabilities.isWebGL2 && this.renderer.extensions.has("EXT_color_buffer_float");
  }

  /**
   * The surface under CSS px (x, y) of a w × h view, among `meshes` (each
   * with the B-rep faces of its body, by index range), or null over empty
   * space. Back faces of single-sided materials are not hit, as in a ray cast.
   */
  pick(
    meshes: readonly { mesh: THREE.Mesh; faces?: readonly { start: number; count: number }[] }[],
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    x: number,
    y: number,
    w: number,
    h: number,
  ): GpuHit | null {
    if (!this.supported || w < 1 || h < 1) return null;
    this.target ??= new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true, generateMipmaps: false });
    this.sync(meshes, camera instanceof THREE.OrthographicCamera);

    const r = this.renderer;
    const before = r.getRenderTarget();
    const alpha = r.getClearAlpha();
    r.getClearColor(this.clear);
    const autoClear = r.autoClear;
    camera.setViewOffset(w, h, Math.floor(x), Math.floor(y), 1, 1);
    try {
      r.setRenderTarget(this.target);
      r.setClearColor(BLACK, 0);
      r.autoClear = true;
      r.render(this.scene, camera);
      r.readRenderTargetPixels(this.target, 0, 0, 1, 1, this.pixel);
    } finally {
      camera.clearViewOffset();
      r.setRenderTarget(before);
      r.setClearColor(this.clear, alpha);
      r.autoClear = autoClear;
    }
    const [body, face, depth, covered] = this.pixel;
    if (covered < 0.5 || body < 1) return null;
    return { index: Math.round(body) - 1, face: Math.round(face), depth };
  }

  /** One proxy per mesh, drawing the mesh's own geometry in place with the ID material. */
  private sync(meshes: readonly { mesh: THREE.Mesh; faces?: readonly { start: number; count: number }[] }[], ortho: boolean) {
    const keep = new Set<THREE.Mesh>();
    meshes.forEach(({ mesh, faces }, i) => {
      keep.add(mesh);
      const g = mesh.geometry;
      if (!g.getAttribute("pickFace")) {
        const index = g.index ? (g.index.array as ArrayLike<number>) : null;
        g.setAttribute("pickFace", new THREE.BufferAttribute(faceAttribute(g.getAttribute("position").count, index, faces), 1));
      }
      let p = this.proxies.get(mesh);
      if (!p) {
        const m = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { body: { value: 0 }, orthographic: { value: 0 } } });
        const proxy = new THREE.Mesh(g, m);
        proxy.matrixAutoUpdate = false;
        proxy.frustumCulled = false;
        this.scene.add(proxy);
        p = { mesh: proxy, source: mesh };
        this.proxies.set(mesh, p);
      }
      const src = mesh.material as THREE.Material;
      p.mesh.geometry = g;
      p.mesh.material.side = src.side;
      p.mesh.material.uniforms.body.value = i + 1;
      p.mesh.material.uniforms.orthographic.value = ortho ? 1 : 0;
      mesh.updateWorldMatrix(true, false);
      p.mesh.matrixWorld.copy(mesh.matrixWorld);
    });
    this.prune(keep);
  }

  /** Drops the proxy and ShaderMaterial for one removed/disposed source mesh. */
  drop(mesh: THREE.Mesh) {
    const p = this.proxies.get(mesh);
    if (!p) return;
    this.scene.remove(p.mesh);
    p.mesh.material.dispose();
    this.proxies.delete(mesh);
  }

  /** Drops proxy meshes & ShaderMaterials for any source mesh not in `keep` (or all when omitted). */
  prune(keep?: ReadonlySet<THREE.Mesh>) {
    for (const [mesh, p] of this.proxies) {
      if (keep?.has(mesh)) continue;
      this.scene.remove(p.mesh);
      p.mesh.material.dispose();
      this.proxies.delete(mesh);
    }
  }

  /** Frees the target and the materials (the view is going, or its context was lost). */
  dispose() {
    this.target?.dispose();
    this.target = null;
    for (const p of this.proxies.values()) p.mesh.material.dispose();
    this.proxies.clear();
    this.scene.clear();
  }
}
