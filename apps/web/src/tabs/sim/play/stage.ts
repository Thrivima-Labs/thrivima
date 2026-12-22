/**
 * The room of the "Try it" scene: its own small three.js renderer with real shadows, a floor, warm light and a camera
 * that follows the model. The CAD viewport is left alone: it is made for reading geometry, draws only on change and
 * has no shadow maps, and a scene wants the opposite of all three.
 *
 * World units are millimetres, Z up, the same as the assembly.
 */
import * as THREE from "three";
import { writeScenePropsThreeData, type SimBodyMapEntry, type SimProp, type SimSceneTheme } from "@graphicad/ai-core/src/sim";
import type { ViewBody } from "../../../viewport/types";

interface Look {
  backdrop: number;
  floor: number;
  /** Second floor colour: plank joints, grid lines, tufts. */
  mark: number;
  pattern: "planks" | "grid" | "speckle" | "none";
  mat?: { colour: number; border: number };
  sun: number;
  sky: number;
}

// check-ui-allow raw-hex: the colours of a pictured room, the same in both UI themes
const LOOKS: Record<SimSceneTheme, Look> = {
  // check-ui-allow raw-hex: as above
  playroom: { backdrop: 0xf3e3cf, floor: 0xd9a973, mark: 0xb98650, pattern: "planks", mat: { colour: 0x8fbfdc, border: 0xf7efe0 }, sun: 0xfff0da, sky: 0xfdf6ec },
  // check-ui-allow raw-hex: as above
  workbench: { backdrop: 0xcfd6dc, floor: 0x3f7f73, mark: 0x6fa79b, pattern: "grid", sun: 0xffffff, sky: 0xe8eef3 },
  // check-ui-allow raw-hex: as above
  outdoor: { backdrop: 0xbfdff2, floor: 0x86a860, mark: 0x6f9150, pattern: "speckle", sun: 0xfff4d6, sky: 0xd8ecfa },
  // check-ui-allow raw-hex: as above
  space: { backdrop: 0x1b1a24, floor: 0xa4694a, mark: 0x8a553b, pattern: "speckle", sun: 0xffe3c4, sky: 0x8a7f92 },
  // check-ui-allow raw-hex: as above
  plain: { backdrop: 0xeceff1, floor: 0xdde2e6, mark: 0xdde2e6, pattern: "none", sun: 0xffffff, sky: 0xffffff },
};
// check-ui-allow raw-hex: a part without a colour of its own, the stand's wood, and the helping hand
const UNPAINTED = 0xd8d4cc, WOOD = 0xc49a6c, SKIN = 0xf1c7a4, SLEEVE = 0x4f7fb5;

const WHEEL_STEP = 0.0012;
const FOLLOW = 5;

export interface StageModel {
  bodies: readonly ViewBody[];
  bodyMap: readonly SimBodyMapEntry[];
  props: readonly SimProp[];
  theme: SimSceneTheme;
  forward: readonly [number, number];
  /** Shown on a stand, off the floor, with `seeThrough` faded. */
  stand: boolean;
  seeThrough: readonly string[];
}

export interface StageHit {
  bodyName: string;
  point: THREE.Vector3;
}

interface Piece {
  mesh: THREE.Mesh;
  body: string;
  /** Placement in its body's frame, mm. */
  local: THREE.Matrix4;
}

const rowMajor = (m: readonly number[]) => new THREE.Matrix4().fromArray(m as number[]).transpose();

/** A tile of floor, drawn once; `size` is its side in world units. */
function floorTexture(look: Look): THREE.Texture | null {
  if (look.pattern === "none" || typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d");
  if (!g) return null;
  const css = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
  g.fillStyle = css(look.floor);
  g.fillRect(0, 0, 512, 512);
  g.strokeStyle = g.fillStyle = css(look.mark);
  // A fixed sequence, so the same room looks the same every time.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  if (look.pattern === "planks") {
    for (let row = 0; row < 4; row++) {
      g.globalAlpha = 0.05 + random() * 0.14;
      g.fillRect(0, row * 128, 512, 128);
      g.globalAlpha = 0.16;
      for (let i = 0; i < 9; i++) g.fillRect(random() * 512, row * 128 + random() * 126, 60 + random() * 220, 1);
      g.globalAlpha = 0.55;
      g.fillRect(0, row * 128, 512, 2);
      g.fillRect(((row * 197) % 512) + 20, row * 128, 2, 128);
    }
  } else if (look.pattern === "grid") {
    g.globalAlpha = 0.8;
    for (let i = 0; i < 8; i++) {
      g.fillRect(i * 64, 0, i % 4 ? 1 : 3, 512);
      g.fillRect(0, i * 64, 512, i % 4 ? 1 : 3);
    }
  } else {
    for (let i = 0; i < 700; i++) {
      g.globalAlpha = 0.15 + random() * 0.35;
      g.beginPath();
      g.arc(random() * 512, random() * 512, 1 + random() * 3.5, 0, Math.PI * 2);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class PlayStage {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 1, 1e5);
  private readonly sun = new THREE.DirectionalLight();
  private readonly sky = new THREE.HemisphereLight();
  private room = new THREE.Group();
  private readonly hand: THREE.Group;
  private readonly tether: THREE.Line;
  private pieces: Piece[] = [];
  private readonly geometries = new Map<string, THREE.BufferGeometry>();
  private rootBody = "";
  private readonly rootAt = new THREE.Matrix4();
  /** Middle of the model in its root body's frame, and its size. */
  private readonly centre = new THREE.Vector3();
  private size = 200;
  private readonly look = new THREE.Vector3();
  private orbit = { yaw: -0.9, pitch: 0.38, zoom: 1 };
  private heading = 0;
  private pushing = 0;
  private wantPush = false;
  private forward: readonly [number, number] = [1, 0];
  private back = 100;
  private frame = 0;
  private last = 0;
  private dirty = true;
  private readonly watch: ResizeObserver;
  private readonly tmp = new THREE.Matrix4();

  constructor(private readonly host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    host.appendChild(this.renderer.domElement);
    this.camera.up.set(0, 0, 1);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 5;
    this.sun.shadow.normalBias = 0.5;
    this.sky.position.set(0, 0, 1);
    this.hand = makeHand();
    this.tether = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: SLEEVE, depthTest: false }));
    this.tether.visible = false;
    this.tether.frustumCulled = false;
    this.scene.add(this.sun, this.sun.target, this.sky, this.room, this.hand, this.tether);
    this.watch = new ResizeObserver(() => this.resize());
    this.watch.observe(host);
    this.resize();
    this.frame = requestAnimationFrame(this.tick);
  }

  get dom(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Builds the scene for a compiled model. The camera keeps the angle the person chose. */
  load(m: StageModel): void {
    this.clear();
    const bodyOf = new Map<string, { name: string; local: THREE.Matrix4 }>();
    for (const b of m.bodyMap) {
      if (b.isProp) continue;
      this.rootBody ||= b.bodyName;
      for (const id of b.instanceIds) bodyOf.set(id, { name: b.bodyName, local: b.localTransforms[id] ? rowMajor(b.localTransforms[id]) : new THREE.Matrix4() });
    }
    const initial = new Map(m.bodyMap.map((b) => [b.bodyName, rowMajor(b.initialFrame)]));
    const faded = new Set(m.stand ? m.seeThrough : []);
    const box = new THREE.Box3();
    for (const b of m.bodies) {
      const at = bodyOf.get(b.id);
      if (!at || !b.positions.length) continue;
      const tint = b.appearance?.tint ?? b.color ?? null;
      const colour = new THREE.Color(UNPAINTED);
      if (tint) colour.setRGB(tint[0], tint[1], tint[2], THREE.SRGBColorSpace);
      const mesh = this.addPiece(b.geometryKey ?? b.id, b.positions, b.indices, b.normals, colour, at.name, at.local, faded.has(b.id) ? 0.22 : 1);
      this.tmp.multiplyMatrices(initial.get(at.name) ?? new THREE.Matrix4(), at.local);
      mesh.matrix.copy(this.tmp);
      mesh.geometry.computeBoundingBox();
      box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(this.tmp));
    }
    if (!m.stand) {
      for (const p of writeScenePropsThreeData(m.props)) {
        const colour = new THREE.Color().setRGB(p.rgba[0], p.rgba[1], p.rgba[2], THREE.SRGBColorSpace);
        for (const g of p.geoms) this.addPiece(g.name, g.positions, g.indices, g.normals, colour, p.bodyName, new THREE.Matrix4(), 1).matrix.copy(rowMajor(p.transformMm));
      }
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 100));
    const extent = box.getSize(new THREE.Vector3());
    this.size = Math.max(20, extent.length());
    this.rootAt.copy(initial.get(this.rootBody) ?? this.rootAt.identity());
    box.getCenter(this.centre).applyMatrix4(this.tmp.copy(this.rootAt).invert());
    this.forward = m.forward;
    this.back = (Math.abs(m.forward[0]) * extent.x + Math.abs(m.forward[1]) * extent.y) / 2;
    this.heading = Math.atan2(m.forward[1], m.forward[0]);
    this.furnish(m, box);
    this.look.copy(this.target());
    this.dirty = true;
  }

  private addPiece(key: string, positions: ArrayLike<number>, indices: ArrayLike<number>, normals: ArrayLike<number> | undefined, colour: THREE.Color, body: string, local: THREE.Matrix4, opacity: number): THREE.Mesh {
    let geometry = this.geometries.get(key);
    if (!geometry) {
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(positions), 3));
      if (normals?.length) geometry.setAttribute("normal", new THREE.BufferAttribute(Float32Array.from(normals), 3));
      if (indices.length) geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(indices), 1));
      if (!normals?.length) geometry.computeVertexNormals();
      this.geometries.set(key, geometry);
    }
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: colour, roughness: 0.55, metalness: 0, transparent: opacity < 1, opacity, depthWrite: opacity === 1 }));
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = opacity === 1;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.pieces.push({ mesh, body, local });
    return mesh;
  }

  /** The floor, the mat and the stand, sized to the model. */
  private furnish(m: StageModel, box: THREE.Box3): void {
    const look = LOOKS[m.theme];
    const s = this.size;
    this.scene.background = new THREE.Color(look.backdrop);
    this.scene.fog = new THREE.Fog(look.backdrop, s * 9, s * 26);
    this.sun.color.set(look.sun);
    this.sun.intensity = 2.6;
    this.sky.color.set(look.sky);
    this.sky.groundColor.set(look.floor);
    this.sky.intensity = 1.5;
    const reach = s * 3;
    Object.assign(this.sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: s * 0.1, far: s * 14 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.camera.near = s * 0.02;
    this.camera.far = s * 40;
    this.camera.updateProjectionMatrix();

    // On the stand the model stays where it was modelled, so the floor goes down to make room.
    const lift = m.stand ? s * 0.3 : 0;
    const ground = m.stand ? box.min.z - lift : 0;
    const wide = s * 60;
    const texture = floorTexture(look);
    texture?.repeat.set(wide / (s * 2.2), wide / (s * 2.2));
    const lay = (w: number, d: number, z: number, material: THREE.MeshStandardMaterialParameters) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ roughness: 0.9, ...material }));
      mesh.position.set((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, z);
      mesh.receiveShadow = true;
      this.room.add(mesh);
      return mesh;
    };
    lay(wide, wide, ground, texture ? { map: texture } : { color: look.floor });
    if (look.mat) {
      // Lifted by a hair and biased in depth: a mat with a thickness would sit above the floor the wheels roll on.
      lay(s * 4.6, s * 3.4, ground, { color: look.mat.border, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }).renderOrder = 1;
      lay(s * 4.4, s * 3.2, ground, { color: look.mat.colour, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }).renderOrder = 2;
    }
    if (m.stand) {
      const root = m.bodyMap.find((b) => b.bodyName === this.rootBody);
      const under = new THREE.Box3();
      for (const p of this.pieces) if (root && p.body === root.bodyName) under.union(p.mesh.geometry.boundingBox!.clone().applyMatrix4(p.mesh.matrix));
      const foot = under.isEmpty() ? box : under;
      const top = foot.min.z;
      const size = foot.getSize(new THREE.Vector3());
      // Under the frame only, narrower than it, so wheels and cranks at the sides turn clear of it.
      const block = new THREE.Mesh(new THREE.BoxGeometry(size.x * 0.4, size.y * 0.4, top - ground), new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.8 }));
      block.position.set((foot.min.x + foot.max.x) / 2, (foot.min.y + foot.max.y) / 2, (top + ground) / 2);
      block.castShadow = block.receiveShadow = true;
      this.room.add(block);
    }
  }

  private clear(): void {
    for (const p of this.pieces) {
      this.scene.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
    }
    this.pieces = [];
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    this.room.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const material = o.material as THREE.MeshStandardMaterial;
      material.map?.dispose();
      material.dispose();
    });
    this.scene.remove(this.room);
    this.room = new THREE.Group();
    this.scene.add(this.room);
    this.rootBody = "";
    this.setPushing(false);
    this.pushing = 0;
    this.setTether(null, null);
  }

  /** Puts every part where the physics has it: `[x y z qw qx qy qz]` per body, metres. */
  setPoses(poses: ArrayLike<number>, bodyNames: readonly string[]): void {
    const at = new Map<string, THREE.Matrix4>();
    for (let i = 1; i < bodyNames.length && i * 7 + 6 < poses.length; i++) {
      const o = i * 7;
      if (!Number.isFinite(poses[o]) || !Number.isFinite(poses[o + 3])) continue;
      at.set(bodyNames[i], new THREE.Matrix4().compose(
        new THREE.Vector3(poses[o] * 1000, poses[o + 1] * 1000, poses[o + 2] * 1000),
        new THREE.Quaternion(poses[o + 4], poses[o + 5], poses[o + 6], poses[o + 3]),
        new THREE.Vector3(1, 1, 1),
      ));
    }
    for (const p of this.pieces) {
      const m = at.get(p.body);
      if (m) p.mesh.matrix.multiplyMatrices(m, p.local);
    }
    const root = at.get(this.rootBody);
    if (root) {
      this.rootAt.copy(root);
      const f = new THREE.Vector3(this.forward[0], this.forward[1], 0).transformDirection(root);
      if (Math.hypot(f.x, f.y) > 0.2) this.heading = Math.atan2(f.y, f.x);
    }
    this.dirty = true;
  }

  private target(): THREE.Vector3 {
    return this.centre.clone().applyMatrix4(this.rootAt);
  }

  setPushing(on: boolean): void {
    this.wantPush = on;
    this.dirty = true;
  }

  setTether(from: THREE.Vector3 | null, to: THREE.Vector3 | null): void {
    this.tether.visible = !!from && !!to;
    if (from && to) this.tether.geometry.setFromPoints([from, to]);
    this.dirty = true;
  }

  turn(dx: number, dy: number): void {
    this.orbit.yaw -= dx * 0.006;
    this.orbit.pitch = Math.min(1.45, Math.max(0.05, this.orbit.pitch + dy * 0.005));
    this.dirty = true;
  }

  zoom(delta: number): void {
    this.orbit.zoom = Math.min(4, Math.max(0.35, this.orbit.zoom * Math.exp(delta * WHEEL_STEP)));
    this.dirty = true;
  }

  resetView(): void {
    this.orbit = { yaw: -0.9, pitch: 0.38, zoom: 1 };
    this.look.copy(this.target());
    this.dirty = true;
  }

  private ray(e: { clientX: number; clientY: number }): THREE.Raycaster {
    const r = this.dom.getBoundingClientRect();
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1, 1 - ((e.clientY - r.top) / Math.max(1, r.height)) * 2), this.camera);
    return caster;
  }

  /** The part under the pointer. A faded part is looked through, as it is drawn. */
  hit(e: { clientX: number; clientY: number }): StageHit | null {
    const solid = this.pieces.filter((p) => (p.mesh.material as THREE.Material).opacity === 1);
    for (const p of solid) p.mesh.updateMatrixWorld(true);
    const first = this.ray(e).intersectObjects(solid.map((p) => p.mesh), false)[0];
    const piece = first && solid.find((p) => p.mesh === first.object);
    return piece ? { bodyName: piece.body, point: first.point.clone() } : null;
  }

  /** A pixel, from the canvas' corner, where a press takes hold of `body`, well off its middle. For the e2e script. */
  screenOf(body: string): { x: number; y: number } | null {
    const r = this.dom.getBoundingClientRect();
    let best: { x: number; y: number } | null = null;
    for (let y = r.height * 0.75; y > r.height * 0.1; y -= 6) {
      for (let x = 0; x < r.width; x += 6) {
        if ((!best || x > best.x) && this.hit({ clientX: r.left + x, clientY: r.top + y })?.bodyName === body) best = { x, y };
      }
    }
    return best && { x: best.x - 4, y: best.y };
  }

  /** Where the pointer is on the plane through `p` that faces the camera. */
  onPlane(e: { clientX: number; clientY: number }, p: THREE.Vector3): THREE.Vector3 | null {
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()).negate(), p);
    return this.ray(e).ray.intersectPlane(plane, new THREE.Vector3());
  }

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private readonly tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const target = this.target();
    const drift = target.distanceTo(this.look);
    const reach = this.wantPush ? 1 : 0;
    // Nothing moved and nothing is easing: leave the last picture up and the GPU idle.
    if (!this.dirty && drift < this.size * 1e-4 && Math.abs(reach - this.pushing) < 1e-3) return;
    this.dirty = false;
    this.look.lerp(target, 1 - Math.exp(-FOLLOW * dt));
    this.pushing += (reach - this.pushing) * (1 - Math.exp(-14 * dt));
    this.placeHand(target);

    // A narrow window needs the camera further back to keep the model whole.
    const distance = this.size * 2.5 * this.orbit.zoom * Math.max(1, 1.15 / this.camera.aspect);
    const { yaw, pitch } = this.orbit;
    this.camera.position.set(
      this.look.x + distance * Math.cos(pitch) * Math.cos(yaw),
      this.look.y + distance * Math.cos(pitch) * Math.sin(yaw),
      this.look.z + distance * Math.sin(pitch),
    );
    this.camera.lookAt(this.look);
    this.sun.target.position.copy(this.look);
    this.sun.position.copy(this.look).add(new THREE.Vector3(-0.45, -0.75, 1.25).multiplyScalar(this.size * 4));
    this.renderer.render(this.scene, this.camera);
  };

  private placeHand(target: THREE.Vector3): void {
    this.hand.visible = this.pushing > 0.02;
    const away = this.back + this.size * (0.08 + 0.6 * (1 - this.pushing));
    this.hand.position.set(target.x - Math.cos(this.heading) * away, target.y - Math.sin(this.heading) * away, target.z);
    this.hand.rotation.set(0, 0, this.heading);
    this.hand.scale.setScalar(this.size * 0.3);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.watch.disconnect();
    this.clear();
    for (const o of [...this.hand.children, this.tether]) {
      const drawn = o as THREE.Mesh;
      drawn.geometry.dispose();
      (drawn.material as THREE.Material).dispose();
    }
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.dom.remove();
  }
}

/** A flat open hand with its palm on the model (+X), about one unit tall. */
function makeHand(): THREE.Group {
  const g = new THREE.Group();
  const limb = (r: number, length: number, x: number, y: number, z: number, tilt: number, colour: number, along: "z" | "x" = "z") => {
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(r, length, 6, 14), new THREE.MeshStandardMaterial({ color: colour, roughness: 0.7 }));
    // Capsules stand along Y.
    if (along === "z") mesh.rotation.set(Math.PI / 2 + tilt, 0, 0);
    else mesh.rotation.set(0, 0, Math.PI / 2 + tilt);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    g.add(mesh);
    return mesh;
  };
  const palm = limb(0.2, 0.18, -0.08, 0, 0, 0, SKIN);
  palm.scale.set(1.25, 1, 0.5);
  palm.rotation.set(Math.PI / 2, Math.PI / 2, 0);
  for (let i = 0; i < 4; i++) limb(0.052, 0.26 + (i === 1 || i === 2 ? 0.06 : 0), -0.05, -0.165 + i * 0.11, 0.42, 0, SKIN);
  limb(0.06, 0.16, -0.05, 0.27, 0.08, -0.7, SKIN);
  limb(0.13, 0.5, -0.45, 0, -0.18, 0.0, SKIN, "x");
  limb(0.18, 0.7, -1.0, 0, -0.2, 0.0, SLEEVE, "x");
  g.visible = false;
  return g;
}
