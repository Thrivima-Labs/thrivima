/**
 * A photo-studio room for image-based lighting. Procedural, so nothing is
 * fetched. Y-up, like three's RoomEnvironment: the view rotates it so the
 * ceiling sits at +Z.
 *
 * The cove is a mid grey and the light is a few large softboxes, so a fillet
 * or a metal face picks up a shaped highlight instead of a flat wash.
 */
import {
  BackSide,
  BoxGeometry,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PointLight,
  Scene,
} from "three";

/** Surface and light colours of the studio: physical light for the IBL, the same in every theme. */
// check-ui-allow raw-hex: light colours of the IBL Component, not UI colours
const C = { cove: 0x8b939c, unlit: 0x000000, key: 0xfff3e6, fill: 0xe4edf8, strip: 0xffffff, floor: 0xd9d3c8, bulb: 0xfff6ee } as const;

export class StudioEnvironment extends Scene {
  constructor() {
    super();
    this.name = "StudioEnvironment";
    // The prefilter looks out from the origin. The room is built up around y = 7,
    // so shift it down until the origin sits in the middle, clear of the floor.
    this.position.y = -7;

    const geometry = new BoxGeometry();
    geometry.deleteAttribute("uv");

    // Mid grey, not black: a metal face reflects this cove, so a dark one reads as unlit.
    const room = new Mesh(
      geometry,
      new MeshStandardMaterial({ color: C.cove, roughness: 1, metalness: 0, side: BackSide }),
    );
    room.position.set(0, 7, 0);
    room.scale.set(26, 16, 26);
    this.add(room);

    const panel = (intensity: number, color: number) =>
      new Mesh(geometry, new MeshLambertMaterial({ color: C.unlit, emissive: color, emissiveIntensity: intensity }));

    // Key softbox: large, warm, upper front-left.
    const key = panel(12, C.key);
    key.position.set(-5.5, 11, 7.5);
    key.scale.set(7.5, 4.2, 0.12);
    this.add(key);

    // Fill softbox: wider, cooler, the other side and lower.
    const fill = panel(5, C.fill);
    fill.position.set(7, 6.5, 5);
    fill.scale.set(8, 4.5, 0.12);
    this.add(fill);

    // Overhead strip. After the Z-up rotation this is the light from above the part.
    const ceiling = panel(8, C.strip);
    ceiling.position.set(0, 14.2, 1);
    ceiling.scale.set(9, 0.12, 3.5);
    this.add(ceiling);

    // Dim warm floor, the bounce off a table.
    const floor = panel(2, C.floor);
    floor.position.set(0, 0.15, 1);
    floor.scale.set(12, 0.1, 8);
    this.add(floor);

    // A small source inside the key softbox, so polished faces get a core highlight.
    const bulb = new PointLight(C.bulb, 120, 36, 2);
    bulb.position.set(-4, 11, 6);
    this.add(bulb);
  }

  dispose(): void {
    const resources = new Set<BoxGeometry | MeshStandardMaterial | MeshLambertMaterial>();
    this.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      resources.add(mesh.geometry as BoxGeometry);
      resources.add(mesh.material as MeshLambertMaterial);
    });
    for (const resource of resources) resource.dispose();
  }
}
