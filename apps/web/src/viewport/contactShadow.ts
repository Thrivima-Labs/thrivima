/**
 * Contact shadow (plan §3.7 A, REN-5): a soft darkening of the ground right
 * under the part, which is what makes it sit on something instead of
 * floating. It does not depend on the view, so it is drawn into a texture
 * only when the bodies or their visibility change and costs nothing per
 * frame: an orthographic camera under the part looks up, the parts' depths
 * become alpha (closest to the ground darkest), two blur rounds soften it,
 * and a plane at the part's lowest point shows the texture.
 */
import * as THREE from "three";
import { HorizontalBlurShader } from "three/addons/shaders/HorizontalBlurShader.js";
import { VerticalBlurShader } from "three/addons/shaders/VerticalBlurShader.js";

const NO_SHADOW = new THREE.Color(0, 0, 0);

/** Layer of the meshes that cast the contact shadow (the shadow camera sees only it). */
export const SHADOW_CASTER_LAYER = 1;
const RES = 512;

export class ContactShadow {
  /** What the scene shows: the blurred shadow on a plane at the parts' lowest point. */
  readonly plane: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  // Depth to alpha, the nearest surface (the lowest) winning: the shadow is
  // darkest where the part touches the ground and fades over 0.6 of its height.
  // Clipping chunks: a section view that cuts every body cuts its shadow too (setClip).
  private depth = new THREE.ShaderMaterial({
    vertexShader: "#include <common>\n#include <clipping_planes_pars_vertex>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n#include <clipping_planes_vertex>\n}",
    fragmentShader: "#include <clipping_planes_pars_fragment>\nvoid main() {\n#include <clipping_planes_fragment>\ngl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - gl_FragCoord.z);\n}",
    clipping: true,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
  });
  // The blur quad faces away from the upward-looking camera: both sides.
  // Uniforms are cloned: the shader objects are shared module constants.
  private blurH = new THREE.ShaderMaterial({
    vertexShader: HorizontalBlurShader.vertexShader, fragmentShader: HorizontalBlurShader.fragmentShader,
    uniforms: THREE.UniformsUtils.clone(HorizontalBlurShader.uniforms), depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });
  private blurV = new THREE.ShaderMaterial({
    vertexShader: VerticalBlurShader.vertexShader, fragmentShader: VerticalBlurShader.fragmentShader,
    uniforms: THREE.UniformsUtils.clone(VerticalBlurShader.uniforms), depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blurH);
  /** The bodies changed since the shadow was drawn. */
  private stale = true;
  private has = false;

  constructor() {
    this.camera.layers.set(SHADOW_CASTER_LAYER);
    // Backdrop, like the grid: blended but drawn with the opaque objects,
    // before them (renderOrder -1, after the grid), so bodies always cover it.
    // The drawing buffer keeps alpha 1 (see grid.ts).
    const m = new THREE.MeshBasicMaterial({
      transparent: false, blending: THREE.CustomBlending, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
    });
    this.plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
    this.plane.name = "contact-shadow";
    this.plane.renderOrder = -1;
    this.plane.userData.noAO = true;
    this.plane.userData.vpShadow = true;
    this.plane.visible = false;
    this.quad.frustumCulled = false;
    // The blur passes draw the quad with the shadow camera, which sees only the casters' layer.
    this.quad.layers.set(SHADOW_CASTER_LAYER);
  }

  /**
   * Cut the casters by a section view's planes (live objects), or null. Only
   * a section that cuts every body can be followed: the shadow pass draws all
   * casters with one material.
   */
  setClip(planes: THREE.Plane[] | null) {
    const next = planes && planes.length ? planes : null;
    if (next === this.depth.clippingPlanes || (!next && !this.depth.clippingPlanes?.length)) return;
    this.depth.clippingPlanes = next;
    this.depth.needsUpdate = true;
  }

  /** The casters changed (bodies, visibility): draw the shadow again before the next frame. */
  invalidate() {
    this.stale = true;
  }

  setOpacity(opacity: number) {
    this.plane.material.opacity = opacity;
  }

  /**
   * Draws the shadow texture if the casters changed, then shows the plane
   * unless the camera is below it or `enabled` is false. `bounds` gives the
   * casters' world bounds, or null when there are none (no solids: no shadow).
   */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, bounds: () => THREE.Box3 | null, eye: THREE.Vector3, enabled: boolean) {
    if (this.stale && enabled) {
      this.stale = false;
      const b = bounds();
      this.has = !!b && !b.isEmpty();
      if (this.has) this.draw(renderer, scene, b!);
    }
    this.plane.visible = enabled && this.has && eye.z > this.plane.position.z;
  }

  private draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, bounds: THREE.Box3) {
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    // Plan §3.7: the footprint plus a pad that scales with the part.
    const pad = 0.35 * Math.max(size.x, size.y) + 4;
    const pw = size.x + 2 * pad, ph = size.y + 2 * pad;
    const cam = this.camera;
    cam.left = -pw / 2;
    cam.right = pw / 2;
    cam.top = ph / 2;
    cam.bottom = -ph / 2;
    cam.near = 0;
    cam.far = 0.6 * Math.max(size.z, 1);
    cam.position.set(center.x, center.y, bounds.min.z - 0.01);
    cam.up.set(0, 1, 0);
    cam.lookAt(center.x, center.y, bounds.min.z + 1);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    const [a, b] = (this.targets ??= [target(), target()]);
    this.plane.material.map = a.texture;
    this.plane.material.needsUpdate = true;

    const prev = { target: renderer.getRenderTarget(), alpha: renderer.getClearAlpha(), color: renderer.getClearColor(new THREE.Color()), bg: scene.background, override: scene.overrideMaterial };
    scene.background = null;
    scene.overrideMaterial = this.depth;
    // Nothing drawn yet: no shadow (alpha 0).
    renderer.setClearColor(NO_SHADOW, 0);
    renderer.setRenderTarget(a);
    renderer.clear();
    renderer.render(scene, cam);
    scene.overrideMaterial = prev.override;
    scene.background = prev.bg;
    // Two separable rounds, the second finer, for a soft falloff (the prototype's).
    const blur = (amount: number) => {
      this.quad.material = this.blurH;
      this.blurH.uniforms.tDiffuse.value = a.texture;
      this.blurH.uniforms.h.value = amount / 256;
      renderer.setRenderTarget(b);
      renderer.render(this.quad, cam);
      this.quad.material = this.blurV;
      this.blurV.uniforms.tDiffuse.value = b.texture;
      this.blurV.uniforms.v.value = amount / 256;
      renderer.setRenderTarget(a);
      renderer.render(this.quad, cam);
    };
    this.quad.position.copy(cam.position).add(new THREE.Vector3(0, 0, 0.1));
    this.quad.scale.set(pw / 2, ph / 2, 1);
    this.quad.updateMatrixWorld();
    blur(3.0);
    blur(1.2);
    renderer.setRenderTarget(prev.target);
    renderer.setClearColor(prev.color, prev.alpha);

    // The camera looks up, which mirrors X.
    this.plane.position.set(center.x, center.y, bounds.min.z + 0.02);
    this.plane.scale.set(-pw, ph, 1);
    this.plane.updateMatrixWorld();
  }

  dispose() {
    this.targets?.forEach((t) => t.dispose());
    this.targets = null;
    this.depth.dispose();
    this.blurH.dispose();
    this.blurV.dispose();
    this.quad.geometry.dispose();
    this.plane.geometry.dispose();
    this.plane.material.dispose();
  }
}

function target() {
  const t = new THREE.WebGLRenderTarget(RES, RES, { depthBuffer: false, generateMipmaps: false });
  t.texture.generateMipmaps = false;
  return t;
}
