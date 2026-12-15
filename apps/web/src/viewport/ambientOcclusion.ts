/**
 * Ambient occlusion on idle frames only (plan §3.7 B, §3.12): soft shading
 * in corners, creases and where parts meet, added once the view has been
 * still for a moment and faded in over three frames. Nothing of it runs
 * while the user moves the view, so it costs no frame time there.
 *
 * GTAO (three's GTAOPass) computes the occlusion from a normal and depth
 * pass of the bodies; a full-screen multiply lays it over the frame already
 * on the canvas. No EffectComposer and no extra colour target for the scene.
 */
import * as THREE from "three";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/** Still for this long, ms, the view adds ambient occlusion (plan §3.12). */
export const AO_IDLE_MS = 200;
/** The fade-in over the first idle frames, as fractions of the full strength. */
export const AO_FADE = [0.3, 0.6, 1] as const;
/** Above this many triangles AO starts off (plan §3.12): one G-buffer pass of a huge mesh costs too much. */
export const AO_MAX_TRIANGLES = 3e6;

/** AO resolution against the drawing buffer: full up to DPR 1.25, half above (plan §3.7). */
export const aoScale = (dpr: number) => (dpr > 1.25 ? 0.5 : 1);

type Hidden = { _visibilityCache: THREE.Object3D[] };

/**
 * GTAOPass that also leaves out what must not occlude: screen-space lines
 * (LineSegments2 would rasterise as garbage quads in the normal pass) and
 * anything marked `userData.noAO` (grid, contact shadow, origin planes,
 * sketches, overlays).
 */
class CadGTAOPass extends GTAOPass {
  _overrideVisibility() {
    (GTAOPass.prototype as unknown as { _overrideVisibility(this: GTAOPass): void })._overrideVisibility.call(this);
    const cache = (this as unknown as Hidden)._visibilityCache;
    this.scene.traverse((o) => {
      if (!o.visible) return;
      const line = (o as { isLineSegments2?: boolean }).isLineSegments2 === true;
      const mesh = (o as THREE.Mesh).isMesh === true;
      // Only opaque, lit solids occlude: translucent previews and ghosts do not.
      const material = mesh ? ((o as THREE.Mesh).material as THREE.Material) : null;
      // Overlays drawn over everything (mate triads, handles) are chrome, not geometry.
      const faint = !!material && !Array.isArray(material) && (material.transparent || material.opacity < 1 || !material.depthTest);
      if (line || o.userData.noAO || faint || (o as THREE.Sprite).isSprite) {
        o.visible = false;
        cache.push(o);
      }
    });
  }

  /** Perspective and orthographic need different depth maths; programs are cached, so switching back is free. */
  setCamera(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
    if (this.camera === camera) return;
    this.camera = camera;
    const persp = camera instanceof THREE.PerspectiveCamera ? 1 : 0;
    for (const m of [this.gtaoMaterial, this.depthRenderMaterial]) {
      if (m.defines.PERSPECTIVE_CAMERA !== persp) {
        m.defines.PERSPECTIVE_CAMERA = persp;
        m.needsUpdate = true;
      }
    }
  }

  disposeAll() {
    this.dispose();
    // GTAOPass.dispose leaves these.
    this.gtaoMaterial.dispose();
    this.blendMaterial.dispose();
    this.depthTexture?.dispose();
  }
}

/** The multiply that lays the AO over the canvas. The canvas holds sRGB values, so the factor is encoded to match. */
function compositeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { tAO: { value: null }, intensity: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tAO;
      uniform float intensity;
      varying vec2 vUv;
      void main() {
        float ao = clamp(texture2D(tAO, vUv).r, 0.0, 1.0);
        gl_FragColor = vec4(vec3(mix(1.0, pow(ao, 1.0 / 2.2), intensity)), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
}

/**
 * Silhouettes from the AO's depth (plan §3.5, stretch): where a surface turns
 * away from the camera (the sides of a cylinder, a SCAD sphere) there is no
 * kernel edge, and the outline went soft against the background. On idle
 * frames the AO pass has the depth of every body already: a pixel whose depth
 * has a sharp second difference, on the near side of the step, is drawn in
 * the edge colour. A slanted face has a smooth depth and draws nothing;
 * kernel edges on the outline get a slightly darker line, which is where an
 * outline belongs.
 */
function silhouetteMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDepth: { value: null },
      texel: { value: new THREE.Vector2(1, 1) },
      cameraNear: { value: 0.1 },
      cameraFar: { value: 1000 },
      orthographic: { value: 0 },
      color: { value: new THREE.Color() },
      opacity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDepth;
      uniform vec2 texel;
      uniform float cameraNear, cameraFar, orthographic, opacity;
      uniform vec3 color;
      varying vec2 vUv;
      // Distance along the view (mm); empty background counts as very far.
      float viewZ(vec2 uv) {
        float d = texture2D(tDepth, uv).x;
        if (d >= 1.0) return cameraFar * 4.0;
        return orthographic > 0.5 ? cameraNear + d * (cameraFar - cameraNear) : (cameraNear * cameraFar) / (cameraFar - d * (cameraFar - cameraNear));
      }
      // How much the depth texel centred at uv is an outline: 0 or up to 1.
      float edgeAt(vec2 uv) {
        float c = viewZ(uv);
        if (c >= cameraFar * 4.0) return 0.0;
        float l = viewZ(uv - vec2(texel.x, 0.0)), r = viewZ(uv + vec2(texel.x, 0.0));
        float d = viewZ(uv - vec2(0.0, texel.y)), u = viewZ(uv + vec2(0.0, texel.y));
        // Second differences: zero across any flat or gently curved face, large across a step.
        float bend = max(abs(l + r - 2.0 * c), abs(u + d - 2.0 * c)) / c;
        // Only the nearer side of the step is drawn: the outline belongs to the part in front.
        float behind = max(max(l, r), max(u, d)) - c;
        return smoothstep(0.015, 0.045, bend) * step(0.01 * c, behind);
      }
      void main() {
        // The depth is at AO resolution (half the canvas at DPR 2): the outline of the four texels
        // around this pixel, blended by where it falls between them, so it is not drawn in steps.
        vec2 st = vUv / texel - 0.5;
        vec2 i = floor(st);
        vec2 f = st - i;
        vec2 uv = (i + 0.5) * texel;
        float e = mix(
          mix(edgeAt(uv), edgeAt(uv + vec2(texel.x, 0.0)), f.x),
          mix(edgeAt(uv + vec2(0.0, texel.y)), edgeAt(uv + texel), f.x),
          f.y);
        if (e <= 0.004) discard;
        gl_FragColor = vec4(color, e * opacity);
      }`,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
  });
}

/**
 * One view's ambient occlusion. `render` computes it for the frame just
 * drawn and multiplies it in; `overlay` reuses the last result (the fade
 * frames, and redraws while nothing moved).
 */
export class AmbientOcclusion {
  private pass: CadGTAOPass | null = null;
  private quad = new FullScreenQuad(compositeMaterial());
  private outline = new FullScreenQuad(silhouetteMaterial());
  /** Draw silhouettes with the AO, in this colour at this opacity (null: none). */
  silhouette: { color: THREE.Color; opacity: number } | null = null;
  private w = 0;
  private h = 0;
  private radius = -1;
  /** The result in the AO target matches the scene and camera as drawn. */
  fresh = false;

  constructor(private scene: THREE.Scene) {}

  /** Sets the AO target size from the drawing buffer; returns whether it changed. */
  setSize(bufferW: number, bufferH: number, dpr: number) {
    const s = aoScale(dpr);
    const w = Math.max(1, Math.round(bufferW * s)), h = Math.max(1, Math.round(bufferH * s));
    if (w === this.w && h === this.h) return false;
    this.w = w;
    this.h = h;
    this.pass?.setSize(w, h);
    this.fresh = false;
    return true;
  }

  /**
   * Computes AO for the scene seen by `camera` (the bodies inside `bounds`)
   * into its target, then multiplies it over the canvas at `intensity`.
   * Call right after the scene was drawn to the canvas, before overlays.
   */
  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, bounds: THREE.Box3, intensity: number, fade = 1) {
    const pass = (this.pass ??= this.makePass(camera));
    pass.setCamera(camera);
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const R = Math.max(sphere.radius, 1e-3);
    if (Math.abs(R - this.radius) > 1e-6 * R) {
      this.radius = R;
      const radius = 0.08 * R;
      pass.updateGtaoMaterial({ radius, thickness: 3 * radius, distanceExponent: 2, distanceFallOff: 1, scale: 1, samples: 16, screenSpaceRadius: false });
    }
    pass.setSceneClipBox(bounds.clone().expandByScalar(0.05 * R));
    const background = this.scene.background;
    this.scene.background = null;
    const target = renderer.getRenderTarget();
    try {
      // Output "Off": the pass fills its own targets and draws nothing to the canvas.
      pass.render(renderer, null as unknown as THREE.WebGLRenderTarget, null as unknown as THREE.WebGLRenderTarget, 0, false);
    } finally {
      this.scene.background = background;
      renderer.setRenderTarget(target);
    }
    this.fresh = true;
    this.overlay(renderer, intensity, fade);
  }

  /** Multiplies the last AO result over the canvas, then draws the silhouettes faded in with it. */
  overlay(renderer: THREE.WebGLRenderer, intensity: number, fade = 1) {
    if (!this.pass) return;
    const m = this.quad.material as THREE.ShaderMaterial;
    m.uniforms.tAO.value = this.pass.pdRenderTarget.texture;
    m.uniforms.intensity.value = intensity;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.quad.render(renderer);
    const s = this.silhouette;
    if (s && this.pass.depthTexture) {
      const u = (this.outline.material as THREE.ShaderMaterial).uniforms;
      const cam = this.pass.camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
      u.tDepth.value = this.pass.depthTexture;
      u.texel.value.set(1 / this.w, 1 / this.h);
      u.cameraNear.value = cam.near;
      u.cameraFar.value = cam.far;
      u.orthographic.value = cam instanceof THREE.OrthographicCamera ? 1 : 0;
      u.color.value.copy(s.color);
      u.opacity.value = s.opacity * fade;
      this.outline.render(renderer);
    }
    renderer.autoClear = autoClear;
  }

  /** The scene or the camera changed: the next idle frame computes AO again. */
  invalidate() {
    this.fresh = false;
  }

  /** Frees the targets and materials (also after a lost context, so they are made again). */
  dispose() {
    this.pass?.disposeAll();
    this.pass = null;
    this.radius = -1;
    this.fresh = false;
  }

  /** Disposes everything, the composite included: the view is going. */
  destroy() {
    this.dispose();
    this.quad.material.dispose();
    this.quad.dispose();
    this.outline.material.dispose();
    this.outline.dispose();
  }

  private makePass(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): CadGTAOPass {
    const p = new CadGTAOPass(this.scene, camera, this.w || 1, this.h || 1);
    p.output = GTAOPass.OUTPUT.Off;
    p.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
    return p;
  }
}
