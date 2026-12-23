/**
 * A small picture of the current view (S1 M4, `captureThumbnail`).
 *
 * It is drawn into the corner of the view's own canvas and read straight
 * back into a buffer on the graphics side, then the caller redraws the whole
 * frame in the same task, so the corner never reaches the screen. The page
 * fetches that buffer once it is filled: waiting for it on the spot held a
 * cheap phone still for over a second. Drawing to the canvas uses exactly the
 * shader programs the view already has (tone mapping and output colour
 * space are part of a program's key, and an offscreen target turns both
 * off), so a capture compiles nothing, allocates no GPU memory, and the
 * picture's colours match the screen. Only a canvas smaller than the
 * picture falls back to an offscreen target.
 *
 * The picture has no backdrop (see `matte`): cards show it on their own
 * surface, so a document captured in Graphite still reads right in Paper.
 */
import * as THREE from "three";
import { gpuDone } from "./renderer";

let captures = 0;
/** How many thumbnails have been taken in this page (dev probes: a capture during a "nothing is drawn" check). */
export const thumbnailCaptures = () => captures;

export function captureThumbnail(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  w: number,
  h: number,
  redraw?: () => void,
): Promise<Blob> {
  if (w < 1 || h < 1) return Promise.reject(new Error("Thumbnail size must be at least 1 px."));
  captures++;
  const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
  if (redraw && buffer.x >= w && buffer.y >= h && renderer.getRenderTarget() === null) {
    const pr = renderer.getPixelRatio();
    const css = renderer.getSize(new THREE.Vector2());
    const prev = saveProjection(camera);
    const restoreBackdrop = clearBackdrop(renderer, scene);
    const gl = renderer.getContext();
    try {
      fitProjection(camera, w / h);
      renderer.setScissorTest(true);
      renderer.setViewport(0, 0, w / pr, h / pr);
      renderer.setScissor(0, 0, w / pr, h / pr);
      const [black, white] = [BLACK, WHITE].map((c) => {
        renderer.setClearColor(c, 1);
        renderer.clear();
        renderer.render(scene, camera);
        return readLater(gl, w, h);
      });
      return Promise.all([black, white]).then(([b, wh]) => pixelsToBlob(matte(b, wh), w, h));
    } finally {
      restoreBackdrop();
      restoreProjection(camera, prev);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, css.x, css.y);
      renderer.setScissor(0, 0, css.x, css.y);
      // Before the browser composites: the corner drawn above must never be seen.
      redraw();
    }
  }
  return captureOffscreen(renderer, scene, camera, w, h);
}

/** What is drawn now, handed over when the graphics side has finished it. */
async function readLater(gl: WebGLRenderingContext | WebGL2RenderingContext, w: number, h: number): Promise<Uint8Array> {
  const pixels = new Uint8Array(w * h * 4);
  const gl2 = gl as WebGL2RenderingContext;
  const buffer = gl2.createBuffer();
  gl2.bindBuffer(gl2.PIXEL_PACK_BUFFER, buffer);
  gl2.bufferData(gl2.PIXEL_PACK_BUFFER, pixels.length, gl2.STREAM_READ);
  gl2.readPixels(0, 0, w, h, gl2.RGBA, gl2.UNSIGNED_BYTE, 0);
  gl2.bindBuffer(gl2.PIXEL_PACK_BUFFER, null);
  try {
    await gpuDone(gl2);
    gl2.bindBuffer(gl2.PIXEL_PACK_BUFFER, buffer);
    gl2.getBufferSubData(gl2.PIXEL_PACK_BUFFER, 0, pixels);
    gl2.bindBuffer(gl2.PIXEL_PACK_BUFFER, null);
    return pixels;
  } finally {
    gl2.deleteBuffer(buffer);
  }
}

const BLACK = new THREE.Color(0, 0, 0);
const WHITE = new THREE.Color(1, 1, 1);

/**
 * Takes the theme's backdrop out of the picture for the length of a capture:
 * a thumbnail is shown on cards in either theme, so it carries the model
 * alone, and the card's own surface shows through. Returns the undo.
 */
function clearBackdrop(renderer: THREE.WebGLRenderer, scene: THREE.Scene): () => void {
  const background = scene.background;
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  scene.background = null;
  return () => {
    scene.background = background;
    renderer.setClearColor(clear, alpha);
  };
}

/**
 * Difference matting: the same frame drawn over black and over white gives
 * each pixel's coverage (how much of the backdrop still shows) and its own
 * colour, exactly, for antialiased edges, the contact shadow and see-through
 * previews alike. Pure, so vitest covers it.
 */
export function matte(black: Uint8Array, white: Uint8Array): Uint8Array {
  const out = new Uint8Array(black.length);
  for (let i = 0; i < black.length; i += 4) {
    const shows = (white[i] - black[i] + white[i + 1] - black[i + 1] + white[i + 2] - black[i + 2]) / 3;
    const a = Math.max(0, Math.min(255, 255 - shows));
    out[i + 3] = Math.round(a);
    if (a <= 0) continue;
    const k = 255 / a;
    out[i] = Math.min(255, Math.round(black[i] * k));
    out[i + 1] = Math.min(255, Math.round(black[i + 1] * k));
    out[i + 2] = Math.min(255, Math.round(black[i + 2] * k));
  }
  return out;
}

/** The fallback: an offscreen target (no tone mapping there, so colours are a little off). */
function captureOffscreen(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  w: number,
  h: number,
): Promise<Blob> {
  if (w < 1 || h < 1) return Promise.reject(new Error("Thumbnail size must be at least 1 px."));
  const prevTarget = renderer.getRenderTarget();
  const prevScissorTest = renderer.getScissorTest();
  const size = new THREE.Vector2();
  renderer.getSize(size);
  const prev = saveProjection(camera);
  // A stencil buffer too: without one every stencil test passes, and a section view's caps would cover their whole plane.
  const rt = new THREE.WebGLRenderTarget(w, h, { colorSpace: THREE.SRGBColorSpace, depthBuffer: true, stencilBuffer: true });
  const restoreBackdrop = clearBackdrop(renderer, scene);
  try {
    fitProjection(camera, w / h);
    renderer.setRenderTarget(rt);
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, w, h);
    renderer.setScissor(0, 0, w, h);
    const [black, white] = [BLACK, WHITE].map((c) => {
      renderer.setClearColor(c, 1);
      renderer.clear();
      renderer.render(scene, camera);
      const pixels = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, pixels);
      return pixels;
    });
    return pixelsToBlob(matte(black, white), w, h);
  } finally {
    restoreBackdrop();
    restoreProjection(camera, prev);
    rt.dispose();
    renderer.setRenderTarget(prevTarget);
    renderer.setScissorTest(prevScissorTest);
    renderer.setViewport(0, 0, size.x, size.y);
    renderer.setScissor(0, 0, size.x, size.y);
  }
}

interface SavedProjection {
  kind: "persp" | "ortho";
  aspect?: number;
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}

function saveProjection(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): SavedProjection {
  if (camera instanceof THREE.PerspectiveCamera) return { kind: "persp", aspect: camera.aspect };
  return { kind: "ortho", left: camera.left, right: camera.right, top: camera.top, bottom: camera.bottom };
}

/** Keep the view’s height and change only the width, so the picture matches the frame. */
function fitProjection(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, aspect: number) {
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.aspect = aspect;
  } else {
    const halfH = camera.top;
    camera.left = -halfH * aspect;
    camera.right = halfH * aspect;
  }
  camera.updateProjectionMatrix();
}

function restoreProjection(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, saved: SavedProjection) {
  if (camera instanceof THREE.PerspectiveCamera && saved.aspect != null) camera.aspect = saved.aspect;
  if (camera instanceof THREE.OrthographicCamera && saved.left != null) {
    camera.left = saved.left;
    camera.right = saved.right!;
    camera.top = saved.top!;
    camera.bottom = saved.bottom!;
  }
  camera.updateProjectionMatrix();
}

/** Returns true when at least a small fraction of pixels are visible (guards against saving blank empty-canvas captures). */
export function hasVisiblePixels(rgba: Uint8Array, minCoverage = 0.0015): boolean {
  const total = rgba.length >>> 2;
  if (total === 0) return false;
  const threshold = Math.max(4, Math.floor(total * minCoverage));
  let visible = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] > 16) {
      visible++;
      if (visible >= threshold) return true;
    }
  }
  return false;
}

/** readRenderTargetPixels is bottom-up; the image is top-down. */
function pixelsToBlob(pixels: Uint8Array, w: number, h: number): Promise<Blob> {
  if (!hasVisiblePixels(pixels)) {
    return Promise.reject(new Error("Viewport has no visible geometry to capture yet."));
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) return Promise.reject(new Error("Could not draw the thumbnail."));
  const image = g.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4;
    image.data.set(pixels.subarray(src, src + w * 4), y * w * 4);
  }
  g.putImageData(image, 0, 0);
  return new Promise((resolve, reject) => {
    // WebP keeps the matte's transparency at a JPEG's size; a browser without a WebP encoder writes PNG.
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the thumbnail."))), "image/webp", 0.82);
  });
}
