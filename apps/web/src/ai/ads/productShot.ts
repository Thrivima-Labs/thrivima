/**
 * The reference picture Nano Banana works from: the part alone, on white,
 * lit like a studio shot, from the angle the user is looking at it, drawn by
 * its own off-screen renderer so the 3D view never flickers or changes.
 * Feature edges are drawn faintly so holes and steps read clearly.
 */
import * as THREE from "three";
import { PRESETS, presetFor } from "../../viewport/materials";
import { viewportPalette } from "../../viewport/theme";

export interface ShotBody {
  positions: Float32Array;
  indices?: Uint32Array | null;
  /** A placed body's transform (column-major), when it has one. */
  matrix?: Float32Array | null;
}

export interface ShotLook {
  material?: string | null;
  /** sRGB 0..1: the part's own colour, over its material's. */
  tint?: readonly [number, number, number] | null;
}

/** Where the camera is (CameraPose): the picture is taken from the same side. */
export interface ShotView {
  position: readonly number[];
  target: readonly number[];
  up: readonly number[];
}

const DEFAULT_DIR = new THREE.Vector3(1.6, -2.2, 1.4).normalize();

export async function renderProductShot(body: ShotBody, look: ShotLook, view?: ShotView | null, size = 1024): Promise<Blob> {
  return renderShot([{ body, look }], view, size);
}

/** Several placed parts in one picture (an assembly as it stands), each with its own look. */
export async function renderShot(items: readonly { body: ShotBody; look: ShotLook }[], view?: ShotView | null, size = 1024): Promise<Blob> {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  const disposables: { dispose(): void }[] = [];
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(1, 1, 1);

    const model = new THREE.Group();
    for (const { body, look } of items) {
      const geometry = new THREE.BufferGeometry();
      disposables.push(geometry);
      geometry.setAttribute("position", new THREE.BufferAttribute(body.positions, 3));
      if (body.indices?.length) geometry.setIndex(new THREE.BufferAttribute(body.indices, 1));
      geometry.computeVertexNormals();
      const def = PRESETS[presetFor(look.material) ?? "cad-satin"];
      const colour = look.tint
        ? new THREE.Color().setRGB(look.tint[0], look.tint[1], look.tint[2], THREE.SRGBColorSpace)
        : viewportPalette("light").tone(def.token).color.clone();
      // A reference for the shape, not the finish (the prompt names the material): without an environment to
      // reflect, metals render flat and dark, so every part is drawn mostly matte, and its faces read apart.
      const material = new THREE.MeshStandardMaterial({ color: colour, metalness: Math.min(def.metalness, 0.2), roughness: Math.max(def.roughness, 0.5) });
      const edgeGeometry = new THREE.EdgesGeometry(geometry, 25);
      const edgeMaterial = new THREE.LineBasicMaterial({ color: new THREE.Color(0.2, 0.21, 0.22), transparent: true, opacity: 0.5 });
      disposables.push(material, edgeGeometry, edgeMaterial);
      const part = new THREE.Group();
      part.add(new THREE.Mesh(geometry, material), new THREE.LineSegments(edgeGeometry, edgeMaterial));
      if (body.matrix?.length === 16) part.applyMatrix4(new THREE.Matrix4().fromArray(body.matrix));
      model.add(part);
    }
    scene.add(model);

    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) throw new Error("The part has no shape to picture.");
    const centre = box.getCenter(new THREE.Vector3());
    const radius = Math.max(1e-6, box.getSize(new THREE.Vector3()).length() / 2);
    const fov = 30;
    let dir = view ? new THREE.Vector3(view.position[0] - view.target[0], view.position[1] - view.target[1], view.position[2] - view.target[2]) : DEFAULT_DIR.clone();
    if (!(dir.lengthSq() > 1e-12) || !Number.isFinite(dir.lengthSq())) dir = DEFAULT_DIR.clone();
    dir.normalize();
    let up = view ? new THREE.Vector3(view.up[0], view.up[1], view.up[2]) : new THREE.Vector3(0, 0, 1);
    if (!(up.lengthSq() > 1e-12) || Math.abs(up.clone().normalize().dot(dir)) > 0.999) up = Math.abs(dir.z) > 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    up.normalize();
    const camera = new THREE.PerspectiveCamera(fov, 1, radius / 100, radius * 100);
    camera.up.copy(up);
    // Far enough that the bounding sphere fits the view, with a margin for the shadow and the edges.
    camera.position.copy(centre).addScaledVector(dir, (radius / Math.sin(THREE.MathUtils.degToRad(fov / 2))) * 1.12);
    camera.lookAt(centre);
    camera.updateProjectionMatrix();

    // Studio lighting: a strong key above and to one side of the camera, a weaker fill from the other side,
    // and a little sky, so the top, the sides and the front each come out a different shade.
    const side = new THREE.Vector3().crossVectors(up, dir).normalize();
    const white = new THREE.Color(1, 1, 1);
    const key = new THREE.DirectionalLight(white, 2.8);
    key.position.copy(centre).addScaledVector(dir, radius * 2).addScaledVector(side, -radius * 2.5).addScaledVector(up, radius * 4);
    key.target.position.copy(centre);
    const fill = new THREE.DirectionalLight(white, 0.9);
    fill.position.copy(centre).addScaledVector(dir, radius * 2).addScaledVector(side, radius * 3).addScaledVector(up, radius);
    fill.target.position.copy(centre);
    scene.add(key, key.target, fill, fill.target, new THREE.HemisphereLight(white, new THREE.Color(0.8, 0.81, 0.83), 0.6), new THREE.AmbientLight(white, 0.2));

    renderer.render(scene, camera);
    const blob = await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The picture of the part could not be made.");
    return blob;
  } finally {
    for (const d of disposables) d.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
