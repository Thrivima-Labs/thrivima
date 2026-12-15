/**
 * Round sketch point markers (plan §3.11, REN-10): one draw call for every
 * point of a layer, each with its own colour, size and shape, drawn by a
 * small `gl_PointCoord` shader with analytic anti-aliasing. A 1 px halo in
 * --select-halo rings every marker, so a white point still reads on a light
 * face and a dark one on a dark face; a hollow ring is filled with the halo
 * colour, which hides the line ends running into it.
 *
 * Markers store an index into `POINT_TOKENS`; the colours are uniforms, so a
 * theme change recolours every marker without touching a buffer.
 */
import * as THREE from "three";
import { POINT_RING, POINT_TOKENS, pointTokenIndex, type PointLook } from "./looks";

/** The halo around every marker, CSS px. */
export const POINT_HALO_PX = 1;
/** Stroke of a hollow marker, CSS px. */
export const POINT_RING_PX = 1.75;

const TOKENS = POINT_TOKENS.length;

const vertexShader = /* glsl */ `
attribute float markerToken;
attribute float markerSize;
attribute float markerShape;
attribute float markerAlpha;
uniform vec3 palette[${TOKENS}];
uniform float pixelRatio;
uniform float depthBias;
varying vec3 vColor;
varying float vSize;
varying float vShape;
varying float vAlpha;
void main() {
  vColor = palette[int(markerToken + 0.5)];
  vAlpha = markerAlpha;
  vSize = markerSize;
  vShape = markerShape;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  // Points ignore polygon offset: a depth-tested marker on a face is pulled
  // forward in clip space instead, so the face never covers it.
  gl_Position.z -= depthBias * gl_Position.w;
  // The marker, its halo, and a pixel of room for the anti-aliased rim.
  gl_PointSize = ( markerSize + ${(2 * POINT_HALO_PX).toFixed(1)} + 2.0 ) * pixelRatio;
}`;

const fragmentShader = /* glsl */ `
uniform vec3 haloColor;
uniform float haloAlpha;
uniform float pixelRatio;
uniform float opacity;
varying vec3 vColor;
varying float vSize;
varying float vShape;
varying float vAlpha;
// Coverage of the disc of radius r (CSS px) at distance d from the centre: one device pixel of ramp.
float cover( float r, float d ) { return clamp( ( r - d ) * pixelRatio + 0.5, 0.0, 1.0 ); }
void main() {
  float box = vSize + ${(2 * POINT_HALO_PX).toFixed(1)} + 2.0;
  float d = length( gl_PointCoord - vec2( 0.5 ) ) * box;
  float r = 0.5 * vSize;
  float outer = cover( r + ${POINT_HALO_PX.toFixed(1)}, d );
  float disc = cover( r, d );
  float hole = vShape > 0.5 ? cover( r - ${POINT_RING_PX.toFixed(2)}, d ) : 0.0;
  float ink = disc - hole;
  float halo = ( outer - disc + hole ) * haloAlpha;
  float a = ink + halo;
  if ( a < 0.004 ) discard;
  gl_FragColor = vec4( ( vColor * ink + haloColor * halo ) / a, a * opacity * vAlpha );
  #include <colorspace_fragment>
}`;

const noRaycast = () => undefined;

/** Uploads the first `n` floats of `a` (bufferSubData), not the whole buffer. */
function upload(a: THREE.BufferAttribute, n: number) {
  a.clearUpdateRanges();
  a.addUpdateRange(0, n);
  a.needsUpdate = true;
}

/** The markers of one layer, in a persistent buffer (no allocation while the count stays the same). */
export class PointBatch {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private geometry = new THREE.BufferGeometry();
  private capacity = 0;
  private count = 0;
  private pos!: THREE.BufferAttribute;
  private token!: THREE.BufferAttribute;
  private size!: THREE.BufferAttribute;
  private shape!: THREE.BufferAttribute;
  private alpha!: THREE.BufferAttribute;
  private readonly box = new THREE.Box3();

  constructor(depthTest: boolean) {
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        palette: { value: Array.from({ length: TOKENS }, () => new THREE.Color()) },
        pixelRatio: { value: 1 },
        depthBias: { value: 0 },
        haloColor: { value: new THREE.Color() },
        haloAlpha: { value: 0.6 },
        opacity: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.reserve(32);
    this.points = new THREE.Points(this.geometry, material);
    this.points.raycast = noRaycast;
    this.points.userData.noAO = true;
    this.points.visible = false;
    this.setDepthTest(depthTest);
    // Marker sizes are CSS px; the shader needs device px.
    this.points.onBeforeRender = (renderer) => {
      material.uniforms.pixelRatio.value = renderer.getPixelRatio();
    };
  }

  get material() {
    return this.points.material;
  }

  /** Colours of `POINT_TOKENS`, the halo, and the opacity of the whole batch. */
  setPalette(tone: (token: string) => THREE.Color, halo: THREE.Color, haloAlpha: number, opacity = 1) {
    const u = this.material.uniforms;
    POINT_TOKENS.forEach((t, i) => (u.palette.value as THREE.Color[])[i].copy(tone(t)));
    u.haloColor.value.copy(halo);
    u.haloAlpha.value = haloAlpha;
    u.opacity.value = opacity;
  }

  setDepthTest(on: boolean) {
    this.material.depthTest = on;
    this.material.uniforms.depthBias.value = on ? 2e-4 : 0;
  }

  private reserve(n: number) {
    if (n <= this.capacity) return;
    const capacity = Math.max(n, this.capacity * 2);
    const grow = (old: THREE.BufferAttribute | undefined, size: number) => {
      const a = new THREE.BufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
      if (old) (a.array as Float32Array).set((old.array as Float32Array).subarray(0, this.count * size));
      return a;
    };
    const g = new THREE.BufferGeometry();
    this.pos = grow(this.pos, 3);
    this.token = grow(this.token, 1);
    this.size = grow(this.size, 1);
    this.shape = grow(this.shape, 1);
    this.alpha = grow(this.alpha, 1);
    g.setAttribute("position", this.pos);
    g.setAttribute("markerToken", this.token);
    g.setAttribute("markerSize", this.size);
    g.setAttribute("markerShape", this.shape);
    g.setAttribute("markerAlpha", this.alpha);
    g.boundingBox = new THREE.Box3();
    g.boundingSphere = new THREE.Sphere();
    // A new geometry rather than new attributes on the old one: replaced attributes keep their GPU buffers until dispose.
    this.geometry.dispose();
    this.geometry = g;
    if (this.points) this.points.geometry = g;
    this.capacity = capacity;
  }

  /** Markers drawn by the last `end()`. */
  get markers(): number {
    return this.count;
  }

  begin() {
    this.count = 0;
    this.box.makeEmpty();
  }

  /** A marker at plane point (x, y); `alpha` scales it (passive sketches are dimmed). */
  add(x: number, y: number, look: PointLook, alpha = 1) {
    this.reserve(this.count + 1);
    const i = this.count++;
    const p = this.pos.array as Float32Array;
    p[i * 3] = x;
    p[i * 3 + 1] = y;
    p[i * 3 + 2] = 0;
    (this.token.array as Float32Array)[i] = pointTokenIndex(look.token);
    (this.size.array as Float32Array)[i] = look.size;
    (this.shape.array as Float32Array)[i] = look.shape === POINT_RING ? 1 : 0;
    (this.alpha.array as Float32Array)[i] = alpha;
    const b = this.box;
    if (x < b.min.x) b.min.x = x;
    if (y < b.min.y) b.min.y = y;
    if (x > b.max.x) b.max.x = x;
    if (y > b.max.y) b.max.y = y;
    b.min.z = b.max.z = 0;
  }

  end() {
    this.points.visible = this.count > 0;
    this.geometry.setDrawRange(0, this.count);
    upload(this.pos, this.count * 3);
    upload(this.token, this.count);
    upload(this.size, this.count);
    upload(this.shape, this.count);
    upload(this.alpha, this.count);
    this.geometry.boundingBox!.copy(this.box);
    if (this.box.isEmpty()) this.geometry.boundingSphere!.makeEmpty();
    else this.box.getBoundingSphere(this.geometry.boundingSphere!);
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
