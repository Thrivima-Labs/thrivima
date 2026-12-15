/**
 * Region fills of one sketch layer (plan §3.11): every region in one draw
 * call, each triangle carrying its region's state; the state colours and
 * opacities are uniforms, so hover, selection and theme changes never
 * rebuild the triangles. The buffers persist and grow by doubling, and
 * fills follow the profile live while a point is dragged (SK-19).
 */
import * as THREE from "three";
import { REGION_LOOK, REGION_STATES, type RegionState } from "./looks";

const vertexShader = /* glsl */ `
attribute float regionState;
uniform vec3 stateColor[4];
uniform float stateAlpha[4];
varying vec4 vColor;
void main() {
  int s = int(regionState + 0.5);
  vColor = vec4(stateColor[s], stateAlpha[s]);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const fragmentShader = /* glsl */ `
uniform float opacity;
varying vec4 vColor;
void main() {
  if (vColor.a * opacity < 0.002) discard;
  gl_FragColor = vec4(vColor.rgb, vColor.a * opacity);
  #include <colorspace_fragment>
}`;

const noRaycast = () => undefined;

type Loop = ReadonlyArray<readonly [number, number]>;

export class RegionBatch {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private geometry = new THREE.BufferGeometry();
  private capacity = 0;
  private count = 0;
  private pos!: THREE.BufferAttribute;
  private state!: THREE.BufferAttribute;
  private readonly box = new THREE.Box3();
  private readonly contour: THREE.Vector2[] = [];
  private readonly pool: THREE.Vector2[] = [];
  private used = 0;

  constructor(depthTest: boolean) {
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        stateColor: { value: REGION_STATES.map(() => new THREE.Color()) },
        stateAlpha: { value: REGION_STATES.map((s) => REGION_LOOK[s].opacity) },
        opacity: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.reserve(256);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.raycast = noRaycast;
    this.mesh.userData.noAO = true;
    this.mesh.visible = false;
    this.setDepthTest(depthTest);
  }

  get material() {
    return this.mesh.material;
  }

  /** State colours from the tokens of `REGION_LOOK`, and an opacity for the whole batch. */
  setPalette(tone: (token: string) => THREE.Color, opacity = 1) {
    const u = this.material.uniforms;
    REGION_STATES.forEach((s, i) => (u.stateColor.value as THREE.Color[])[i].copy(tone(REGION_LOOK[s].token)));
    u.opacity.value = opacity;
  }

  setDepthTest(on: boolean) {
    const m = this.material;
    m.depthTest = on;
    // Lying on a face, a fill must win against it (faces push themselves back by 1/1).
    m.polygonOffset = on;
    m.polygonOffsetFactor = on ? -1 : 0;
    m.polygonOffsetUnits = on ? -2 : 0;
  }

  private reserve(vertices: number) {
    if (vertices <= this.capacity) return;
    const capacity = Math.max(vertices, this.capacity * 2);
    const grow = (old: THREE.BufferAttribute | undefined, size: number) => {
      const a = new THREE.BufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
      if (old) (a.array as Float32Array).set((old.array as Float32Array).subarray(0, this.count * size));
      return a;
    };
    this.pos = grow(this.pos, 3);
    this.state = grow(this.state, 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", this.pos);
    g.setAttribute("regionState", this.state);
    g.boundingBox = new THREE.Box3();
    g.boundingSphere = new THREE.Sphere();
    this.geometry.dispose();
    this.geometry = g;
    if (this.mesh) this.mesh.geometry = g;
    this.capacity = capacity;
  }

  /** Triangles drawn by the last `end()`. */
  get triangles(): number {
    return this.count / 3;
  }

  begin() {
    this.count = 0;
    this.box.makeEmpty();
  }

  /** A region: its outer loop and holes in plane coordinates (closed or not). */
  add(outer: Loop, holes: readonly Loop[], state: RegionState) {
    if (outer.length < 3) return;
    this.used = 0;
    const contour = this.vectors(outer, this.contour);
    const holeVecs = holes.filter((h) => h.length >= 3).map((h) => this.vectors(h, []));
    let tris: number[][];
    try {
      tris = THREE.ShapeUtils.triangulateShape(contour, holeVecs);
    } catch {
      return;
    }
    if (!tris.length) return;
    // After triangulating: it drops a repeated end point from each loop, and its indices count without them.
    const all = holeVecs.length ? contour.concat(...holeVecs) : contour;
    this.reserve(this.count + tris.length * 3);
    const p = this.pos.array as Float32Array;
    const st = this.state.array as Float32Array;
    const s = REGION_STATES.indexOf(state);
    const b = this.box;
    for (const t of tris) {
      const a = all[t[0]], c = all[t[1]], d = all[t[2]];
      if (!a || !c || !d) continue;
      for (const v of [a, c, d]) {
        const i = this.count++;
        p[i * 3] = v.x;
        p[i * 3 + 1] = v.y;
        p[i * 3 + 2] = 0;
        st[i] = s;
        if (v.x < b.min.x) b.min.x = v.x;
        if (v.y < b.min.y) b.min.y = v.y;
        if (v.x > b.max.x) b.max.x = v.x;
        if (v.y > b.max.y) b.max.y = v.y;
      }
    }
    b.min.z = b.max.z = 0;
  }

  /** Loop points as Vector2s from a pool reused by every region (triangulation keeps none of them). */
  private vectors(loop: Loop, out: THREE.Vector2[]): THREE.Vector2[] {
    out.length = 0;
    for (const [x, y] of loop) {
      const v = this.pool[this.used] ?? (this.pool[this.used] = new THREE.Vector2());
      this.used++;
      out.push(v.set(x, y));
    }
    return out;
  }

  end() {
    this.mesh.visible = this.count > 0;
    this.geometry.setDrawRange(0, this.count);
    this.pos.clearUpdateRanges();
    this.pos.addUpdateRange(0, this.count * 3);
    this.pos.needsUpdate = true;
    this.state.clearUpdateRanges();
    this.state.addUpdateRange(0, this.count);
    this.state.needsUpdate = true;
    this.geometry.boundingBox!.copy(this.box);
    if (this.box.isEmpty()) this.geometry.boundingSphere!.makeEmpty();
    else this.box.getBoundingSphere(this.geometry.boundingSphere!);
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
