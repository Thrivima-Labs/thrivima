/**
 * WebGL renderers for the viewports (plan §3.1, §3.2, REN-12).
 *
 * One main renderer lives for the whole session: its canvas moves into
 * whichever Viewport is mounted, so switching element tabs no longer
 * creates a WebGL context each time (84 contexts after 20 round trips
 * before). A Viewport mounted while the main renderer is in use (the 3D-diff
 * modal over a Component) gets a transient renderer that is destroyed with
 * it. At most two contexts are live.
 */
import * as THREE from "three";
import { isPhoneScreen } from "./quality";
import type { ViewportPalette } from "./theme";
import { StudioEnvironment } from "./studioEnvironment";

const make = () => {
  // The stencil buffer fills the cut faces of a section view (sectionLayer.ts), so it stays on for phones too.
  // Phones draw at DPR 2, which smooths edges by itself; MSAA on top costs more than it shows.
  const r = new THREE.WebGLRenderer({ antialias: !isPhoneScreen(), alpha: false, powerPreference: "high-performance", stencil: true });
  // Sections clip per material, so a section can leave some bodies, and all of the view's furniture, whole.
  r.localClippingEnabled = true;
  r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  r.outputColorSpace = THREE.SRGBColorSpace;
  // D-1: neutral keeps base colours below about 0.76 linear untouched; ACES and AgX shift them.
  r.toneMapping = THREE.NeutralToneMapping;
  r.toneMappingExposure = 1;
  // Checking every new shader for errors reads its log, which waits for the compile to finish: with many parts and
  // new materials after an edit that stalled the first frame for seconds. Development builds still check.
  r.debug.checkShaderErrors = import.meta.env.DEV;
  byCanvas.set(r.domElement, r);
  return r;
};

const byCanvas = new WeakMap<HTMLCanvasElement, THREE.WebGLRenderer>();
let main: THREE.WebGLRenderer | null = null;
let mainLease: RendererLease | null = null;

export interface RendererLease {
  renderer: THREE.WebGLRenderer;
  /** True for a renderer that is destroyed on release. */
  transient: boolean;
  /** Detaches the canvas; destroys a transient renderer. Idempotent. */
  release(): void;
}

/**
 * The shared main renderer, or null while another Viewport holds it. The
 * caller appends the canvas; release removes it but keeps the renderer and
 * its context for the next Viewport.
 */
export function acquireMainRenderer(): RendererLease | null {
  if (mainLease) return null;
  const r = (main ??= make());
  const lease: RendererLease = {
    renderer: r,
    transient: false,
    release: () => {
      if (mainLease !== lease) return;
      mainLease = null;
      r.domElement.remove();
    },
  };
  return (mainLease = lease);
}

/** Makes the main renderer before a view needs it: a fifth of a second on a cheap phone. Without WebGL the view says so itself. */
export function warmMainRenderer(): void {
  try {
    main ??= make();
  } catch {
    main = null;
  }
}

/** A renderer of its own, for a view shown while the main one is in use (3D diff, thumbnails). */
export function acquireTransientRenderer(): RendererLease {
  const r = make();
  let released = false;
  return {
    renderer: r,
    transient: true,
    release: () => {
      if (released) return;
      released = true;
      r.domElement.remove();
      environments.get(r)?.dispose();
      environments.delete(r);
      r.dispose();
      r.forceContextLoss();
    },
  };
}

/** The main renderer when free, otherwise a transient one. */
export function acquireRenderer(): RendererLease {
  return acquireMainRenderer() ?? acquireTransientRenderer();
}

/** The renderer that draws into `canvas` (dev probes and thumbnails). */
export function rendererOf(canvas: HTMLCanvasElement): THREE.WebGLRenderer | undefined {
  return byCanvas.get(canvas);
}

const environments = new WeakMap<THREE.WebGLRenderer, THREE.WebGLRenderTarget>();

/**
 * Image-based lighting: a procedural Component, prefiltered once per renderer
 * and shared by every scene it draws. The Component is Y-up; scenes set
 * `environmentRotation` to put its ceiling at +Z.
 */
export function environmentFor(renderer: THREE.WebGLRenderer): THREE.Texture {
  let rt = environments.get(renderer);
  if (!rt) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const studio = ahead.get(renderer) ?? new StudioEnvironment();
    ahead.delete(renderer);
    rt = pmrem.fromScene(studio, 0.04);
    studio.dispose();
    pmrem.dispose();
    environments.set(renderer, rt);
  }
  return rt.texture;
}

const ahead = new WeakMap<THREE.WebGLRenderer, StudioEnvironment>();

/**
 * Has the graphics side prepare the studio light's shaders while the page goes on: asked for by `environmentFor` itself,
 * the page stands still until they are ready.
 */
export async function prepareEnvironment(renderer: THREE.WebGLRenderer): Promise<void> {
  if (environments.has(renderer) || ahead.has(renderer)) return;
  const studio = new StudioEnvironment();
  ahead.set(renderer, studio);
  // Shaders that draw into a texture differ from those that draw on the canvas.
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  const ready = renderer.compileAsync(studio, new THREE.PerspectiveCamera());
  renderer.setRenderTarget(before);
  target.dispose();
  await ready;
}

const LOOK_MS = 16;
/** Ten seconds. */
const MAX_LOOKS = 600;

/** Resolves when the graphics side has finished all it was given so far; the page goes on meanwhile. */
export async function gpuDone(gl: WebGL2RenderingContext): Promise<void> {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  try {
    for (let i = 0; sync && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED; i++) {
      if (i > MAX_LOOKS) throw new Error("The view did not finish drawing.");
      await new Promise((f) => setTimeout(f, LOOK_MS));
    }
    if (!sync || gl.isContextLost()) throw new Error("The view was lost while it was drawn.");
  } finally {
    gl.deleteSync(sync);
  }
}

/**
 * After a lost WebGL context comes back, three re-uploads geometry and
 * textures from their CPU copies, but a render target's pixels are gone:
 * the prefiltered Component would light every part black. Drops it so the
 * next `environmentFor` bakes it again (plan §3.12, "Context loss").
 */
export function resetEnvironment(renderer: THREE.WebGLRenderer): void {
  environments.get(renderer)?.dispose();
  environments.delete(renderer);
}

/**
 * The in-scene background (plan §3.3): a vertical gradient between
 * `--viewport-top` and `--viewport-bottom`. sRGB background textures are not
 * tone mapped, so the tokens come out exactly.
 */
export function backgroundTexture(p: ViewportPalette): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, p.tone("--viewport-top").css);
  grad.addColorStop(1, p.tone("--viewport-bottom").css);
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * The render target three drew a transmissive material's background into,
 * once that material has been drawn: three keeps one per scene and camera,
 * a full-size multisampled HalfFloat target, and never frees it (r187).
 * The main renderer outlives every view, so each view frees its own
 * (plan §3.13); otherwise every unmounted view would leave one behind.
 */
export function transmissionTargetOf(renderer: THREE.WebGLRenderer, material: THREE.Material): THREE.RenderTarget | null {
  const props = renderer.properties.get(material) as { uniforms?: { transmissionSamplerMap?: { value: THREE.Texture | null } } } | undefined;
  return props?.uniforms?.transmissionSamplerMap?.value?.renderTarget ?? null;
}

/**
 * Resolution of the transmission target against the drawing buffer: half
 * above DPR 1.25, the same rule as ambient occlusion (plan §3.7), so it is
 * about one texel per CSS px at any pixel ratio.
 */
export const transmissionScale = (dpr: number) => (dpr > 1.25 ? 0.5 : 1);

const lowTier = new WeakMap<THREE.WebGLRenderer, boolean>();
let tierOverride: "low" | "high" | null = null;

/**
 * Software rasterisers (SwiftShader, llvmpipe and the like): transmission's
 * extra opaque pass is too slow there, so polycarbonate falls back to plain
 * translucency (plan §3.4).
 */
export function isLowTierGpu(renderer: THREE.WebGLRenderer): boolean {
  if (tierOverride) return tierOverride === "low";
  let v = lowTier.get(renderer);
  if (v === undefined) {
    const gl = renderer.getContext();
    let name = String(gl.getParameter(gl.RENDERER));
    // Chrome masks RENDERER; the debug extension unmasks it (Firefox unmasks RENDERER itself).
    if (/^webkit webgl$/i.test(name)) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    }
    v = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
    lowTier.set(renderer, v);
  }
  return v;
}

/** Dev harnesses: pretend the GPU is low or high tier (null: detect). */
export function setGpuTierOverride(t: "low" | "high" | null): void {
  tierOverride = t;
}
