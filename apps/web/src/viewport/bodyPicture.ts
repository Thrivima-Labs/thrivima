/**
 * A design's card picture (shell/thumbnails.ts) when no view of it is open: a request that carried on after the design
 * was left, or a design whose picture was lost. It is drawn from the finished bodies with the view's own light,
 * materials and edges, from the angle a design opens at, by a renderer that is gone again afterwards.
 */
import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { brepEdgeGeometry, EDGE_WIDTH_PX, EdgeMaterials, edgeObject, MESH_EDGE_OPACITY, meshEdgeGeometry } from "./edges";
import { bodyLook, MaterialCache } from "./materials";
import { clipPlanes, fitDistance, FOV_DEG, orbitDirection, VIEWS } from "./navigation";
import { acquireTransientRenderer, environmentFor } from "./renderer";
import { captureThumbnail } from "./thumbnail";
import { type ThemeName, viewportPalette } from "./theme";
import type { ViewBody } from "./types";

/** The view's own (Viewport.tsx), which this must not load. */
// check-ui-allow raw-hex: light colours, not UI colours
const LIGHT = { key: 0xfff4e8, fill: 0xdce6f5, rim: 0xffffff } as const;

/** Null when there is nothing solid to picture. Rejects when this browser cannot draw it. */
export async function pictureOfBodies(all: readonly ViewBody[], size: { w: number; h: number }, theme: ThemeName): Promise<Blob | null> {
  const bodies = all.filter((b) => !b.ghost && b.indices.length > 0);
  if (!bodies.length) return null;
  const palette = viewportPalette(theme);
  const materials = new MaterialCache(() => palette);
  const lines = new EdgeMaterials();
  const geometries: THREE.BufferGeometry[] = [];
  const lease = acquireTransientRenderer();
  try {
    const renderer = lease.renderer;
    renderer.setPixelRatio(1);
    renderer.setSize(size.w, size.h, false);
    lines.setResolution(size.w, size.h);

    const model = new THREE.Group();
    for (const b of bodies) {
      let g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
      if (b.normals) g.setAttribute("normal", new THREE.BufferAttribute(b.normals, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      geometries.push(g);
      const edges = b.edges?.length ? brepEdgeGeometry(b.edges).geometry : meshEdgeGeometry(g);
      if (!b.normals) geometries.push((g = toCreasedNormals(g, THREE.MathUtils.degToRad(30))));
      geometries.push(edges);
      // A face's own colours are left out: they need vertex data only the view builds, and a card is small.
      const look = { ...bodyLook(b, { transmission: false }), faceColors: false, faceTints: false };
      const edge = palette.tone("--edge");
      const part = new THREE.Group();
      part.add(
        new THREE.Mesh(g, materials.face(look, "shaded", null)),
        edgeObject(edges, lines.get({ color: edge.color, opacity: look.edgeAlpha * (b.edges?.length ? edge.alpha : MESH_EDGE_OPACITY), width: EDGE_WIDTH_PX * 2 })),
      );
      if (b.matrix?.length === 16) part.applyMatrix4(new THREE.Matrix4().fromArray(b.matrix));
      model.add(part);
    }

    const scene = new THREE.Scene();
    scene.environment = environmentFor(renderer);
    scene.environmentRotation.set(Math.PI / 2, 0, 0);
    scene.environmentIntensity = palette.params.envIntensity;
    const camera = new THREE.PerspectiveCamera(FOV_DEG, size.w / size.h);
    // The view's lights (Viewport.tsx), which travel with its camera.
    const p = palette.params;
    for (const [colour, intensity, at, to] of [
      [LIGHT.key, p.keyIntensity, [-1.15, 1.75, 1.15], -1],
      [LIGHT.fill, p.fillIntensity, [1.55, 0.25, 1.05], -1],
      [LIGHT.rim, p.rimIntensity, [-0.3, 1.85, -2.3], -0.5],
    ] as const) {
      const light = new THREE.DirectionalLight(colour, intensity);
      light.position.set(at[0], at[1], at[2]);
      light.target.position.set(0, 0, to);
      camera.add(light, light.target);
    }
    scene.add(camera, model);

    const ball = new THREE.Box3().setFromObject(model).getBoundingSphere(new THREE.Sphere());
    if (!(ball.radius > 0)) return null;
    const dist = fitDistance(ball.radius);
    camera.up.set(0, 0, 1);
    camera.position.copy(ball.center).addScaledVector(orbitDirection(...VIEWS.iso), dist);
    camera.lookAt(ball.center);
    Object.assign(camera, clipPlanes(dist, ball.radius));
    camera.updateProjectionMatrix();
    scene.updateMatrixWorld(true);
    // Its canvas is on no page: there is no frame to put back after the capture.
    return await captureThumbnail(renderer, scene, camera, size.w, size.h, () => {});
  } finally {
    for (const g of geometries) g.dispose();
    materials.clear();
    lines.clear();
    lease.release();
  }
}
