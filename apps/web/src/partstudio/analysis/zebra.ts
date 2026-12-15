/**
 * R7-F: zebra stripes, an environment-mapped stripe shader (as in
 * SolidWorks): stripes are bands of the reflected view direction around
 * a world axis, so a G1 joint shows as a kink and a G2 joint as a smooth
 * flow. Client-only; loaded with the Analysis panel.
 */
import * as THREE from "three";

export interface ZebraOptions {
  /** Stripes across the half sphere of reflections. */
  count: number;
  /** Dark share of each stripe, 0..1. */
  width: number;
  direction: "horizontal" | "vertical";
}

const VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vPosW = w.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAG = /* glsl */ `
uniform vec3 dark;
uniform vec3 light;
uniform vec3 axis;
uniform float count;
uniform float width;
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vec3 n = normalize(vNormalW);
  if (!gl_FrontFacing) n = -n;
  vec3 view = normalize(vPosW - cameraPosition);
  vec3 r = reflect(view, n);
  float a = acos(clamp(dot(r, axis), -1.0, 1.0)) / 3.14159265 * count;
  float f = fract(a);
  // Anti-aliased band edges.
  float e = fwidth(a);
  float s = smoothstep(width - e, width + e, f) * (1.0 - smoothstep(1.0 - e, 1.0, f));
  gl_FragColor = vec4(mix(dark, light, s), 1.0);
}`;

/** Stripe axes, tilted off the world axes so prismatic parts (extruded along X, Y or Z) still reflect across them. */
export function zebraAxis(direction: ZebraOptions["direction"]): [number, number, number] {
  const a = direction === "vertical" ? [1, 0.35, 0.35] : [0.35, 0.35, 1];
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function zebraMaterial(o: ZebraOptions, dark: THREE.Color, light: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      dark: { value: dark },
      light: { value: light },
      axis: { value: new THREE.Vector3(...zebraAxis(o.direction)) },
      count: { value: o.count },
      width: { value: o.width },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
}
