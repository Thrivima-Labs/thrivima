/**
 * Path drives in the assembly view: a belt as a band swept along its path
 * (outer and inner faces and both edges) with its cleats and tread ribs, a
 * chain as instanced links (two side plates and a roller each), every pattern
 * shifted by the belt's phase so it runs as the driving pulley turns.
 *
 * Chrome, not part geometry: never picked, and drawn in the theme's tokens.
 * Buffers and instance matrices are reused from one frame to the next (the
 * 8 ms interaction budget): a drive is rebuilt only when its station or link
 * count changes.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { framesAlong, stationAt, dir3, to3, type PathDrive, type Resolved } from "@graphicad/ai-core/src/pathDrive";
import type { OverlayContext } from "../../viewport/types";
import { viewportPalette } from "../../viewport/theme";

export interface PathDriveView {
  drive: PathDrive;
  resolved: Resolved;
  /** Where the pattern is along the path (mm). */
  phase: number;
  selected: boolean;
}

const noRaycast = () => undefined;
/** Station spacing along a belt (mm): fine enough that a Ø20 pulley's arc looks round. */
const STEP = 2.5;
const MAX_STATIONS = 2048;
/** Rib pitch of a ribbed tread (mm), evened out round the driving pulley so the ribs never jump. */
const RIB = 6;

interface Entry {
  group: THREE.Group;
  band?: THREE.Mesh;
  stations?: number;
  cleats?: THREE.InstancedMesh;
  ribs?: THREE.InstancedMesh;
  plates?: THREE.InstancedMesh;
  rollers?: THREE.InstancedMesh;
  key: string;
}

export class PathDriveLayer {
  private readonly root = new THREE.Group();
  private readonly entries = new Map<string, Entry>();
  private readonly frames = { buf: new Float64Array(16 * 64) };
  private readonly m4 = new THREE.Matrix4();
  private mats: { belt: THREE.MeshStandardMaterial; cleat: THREE.MeshStandardMaterial; chain: THREE.MeshStandardMaterial; roller: THREE.MeshStandardMaterial; theme: string } | null = null;

  constructor(private ctx: OverlayContext) {
    this.root.userData.noAO = true;
    ctx.scene.add(this.root);
  }

  private materials(theme: "dark" | "light") {
    if (this.mats?.theme === theme) return this.mats;
    this.mats?.belt.dispose();
    this.mats?.cleat.dispose();
    this.mats?.chain.dispose();
    this.mats?.roller.dispose();
    const pal = viewportPalette(theme);
    const mk = (token: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color: pal.tone(token).color.clone(), metalness, roughness, side: THREE.DoubleSide });
    this.mats = { belt: mk("--path-belt", 0, 0.85), cleat: mk("--path-cleat", 0, 0.8), chain: mk("--path-chain", 0.6, 0.4), roller: mk("--path-roller", 0.5, 0.5), theme };
    // The meshes hold the old theme's materials: rebuild them.
    for (const id of [...this.entries.keys()]) this.drop(id);
    return this.mats;
  }

  /** Draws `views` (one per drive); drives not listed are removed. */
  update(views: readonly PathDriveView[], theme: "dark" | "light") {
    const mats = this.materials(theme);
    const keep = new Set(views.map((v) => v.drive.id));
    for (const id of [...this.entries.keys()]) if (!keep.has(id)) this.drop(id);
    for (const v of views) {
      // Shape parameters that change the geometry itself, not just where it is.
      const key = `${v.drive.kind}|${v.drive.closed ? 1 : 0}|${v.resolved.path.closed ? 1 : 0}|${v.drive.width}|${v.drive.thickness}|${v.drive.pitch}|${v.drive.cleats?.height ?? ""}|${v.drive.tread ?? ""}`;
      let e = this.entries.get(v.drive.id);
      if (e && e.key !== key) {
        this.drop(v.drive.id);
        e = undefined;
      }
      if (!e) {
        e = { group: new THREE.Group(), key };
        e.group.userData.noAO = true;
        this.root.add(e.group);
        this.entries.set(v.drive.id, e);
      }
      if (v.drive.kind === "chain") this.chain(e, v, mats);
      else this.belt(e, v, mats);
      e.group.userData.selected = v.selected;
    }
    this.ctx.render();
  }

  private belt(e: Entry, v: PathDriveView, mats: NonNullable<PathDriveLayer["mats"]>) {
    const r = v.resolved, d = v.drive;
    const L = r.path.length;
    const closed = r.path.closed;
    const n = Math.max(8, Math.min(MAX_STATIONS, Math.ceil(L / STEP)));
    const count = closed ? n : n + 1;
    const hw = Math.max(0.5, d.width / 2), ht = Math.max(0.2, d.thickness / 2);
    if (!e.band || e.stations !== count) {
      if (e.band) {
        e.group.remove(e.band);
        e.band.geometry.dispose();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 8 * 3), 3));
      g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(count * 8 * 3), 3));
      const idx: number[] = [];
      const segs = closed ? count : count - 1;
      // Per station: outer ±z, inner ±z, side +z (outer, inner), side −z (outer, inner).
      const quads: [number, number][] = [[0, 1], [3, 2], [4, 5], [7, 6]];
      for (let k = 0; k < segs; k++) {
        const a = k * 8, b = ((k + 1) % count) * 8;
        for (const [p, q] of quads) idx.push(a + p, b + p, a + q, a + q, b + p, b + q);
      }
      g.setIndex(idx);
      e.band = this.prepare(new THREE.Mesh(g, mats.belt));
      e.group.add(e.band);
      e.stations = count;
    }
    const pos = e.band.geometry.getAttribute("position") as THREE.BufferAttribute;
    const nor = e.band.geometry.getAttribute("normal") as THREE.BufferAttribute;
    const P = pos.array as Float32Array, N = nor.array as Float32Array;
    for (let k = 0; k < count; k++) {
      const st = stationAt(r.path, (k / n) * L);
      const o = to3(r.plane, st.p), y = dir3(r.plane, st.n), x = dir3(r.plane, st.t);
      const z: [number, number, number] = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
      const put = (slot: number, sy: number, sz: number, n3: readonly number[]) => {
        const i = (k * 8 + slot) * 3;
        for (let c = 0; c < 3; c++) {
          P[i + c] = o[c] + y[c] * sy * ht + z[c] * sz * hw;
          N[i + c] = n3[c];
        }
      };
      const ny = [-y[0], -y[1], -y[2]], nz = [-z[0], -z[1], -z[2]];
      put(0, 1, 1, y); put(1, 1, -1, y);
      put(2, -1, 1, ny); put(3, -1, -1, ny);
      put(4, 1, 1, z); put(5, -1, 1, z);
      put(6, 1, -1, nz); put(7, -1, -1, nz);
    }
    pos.needsUpdate = true;
    nor.needsUpdate = true;
    e.band.geometry.computeBoundingSphere();
    // Cleats: whole numbers round a closed belt, so the last meets the first.
    if (d.cleats && d.cleats.spacing > 0 && d.cleats.height > 0) {
      const cnt = closed ? Math.max(1, Math.round(L / d.cleats.spacing)) : Math.floor(L / d.cleats.spacing) + 1;
      const sp = closed ? L / cnt : d.cleats.spacing;
      e.cleats = this.instanced(e, e.cleats, cnt, () => new THREE.BoxGeometry(3, d.cleats!.height, d.width).translate(0, ht + d.cleats!.height / 2, 0), mats.cleat);
      this.place(e.cleats, r, v.phase, sp, cnt, false);
    } else if (e.cleats) e.cleats = this.dropMesh(e, e.cleats);
    if (d.tread === "ribbed" || d.tread === "chevron") {
      const driver = r.radius.find((x) => x > 0) ?? 10;
      const turn = 2 * Math.PI * driver;
      const pitch = turn / Math.max(1, Math.round(turn / RIB));
      const cnt = Math.max(1, Math.floor(L / pitch));
      e.ribs = this.instanced(e, e.ribs, cnt, () => new THREE.BoxGeometry(1.5, 0.8, d.width * 0.9).translate(0, ht + 0.4, 0), mats.cleat);
      this.place(e.ribs, r, v.phase, pitch, cnt, false);
    } else if (e.ribs) e.ribs = this.dropMesh(e, e.ribs);
  }

  private chain(e: Entry, v: PathDriveView, mats: NonNullable<PathDriveLayer["mats"]>) {
    const r = v.resolved, d = v.drive;
    const p = d.pitch > 0 ? d.pitch : 12.7;
    const cnt = Math.max(1, r.links ?? Math.round(r.path.length / p));
    const w = Math.max(2, d.width);
    e.plates = this.instanced(e, e.plates, cnt, () => {
      // A side plate each side: a stadium a pitch between its pin centres, a little narrower than the roller is tall.
      const s = new THREE.Shape();
      const h = 0.36 * p, half = p / 2;
      s.moveTo(-half, -h);
      s.lineTo(half, -h);
      s.absarc(half, 0, h, -Math.PI / 2, Math.PI / 2, false);
      s.lineTo(-half, h);
      s.absarc(-half, 0, h, Math.PI / 2, (3 * Math.PI) / 2, false);
      const plate = (z: number) => new THREE.ExtrudeGeometry(s, { depth: 0.8, bevelEnabled: false, curveSegments: 6 }).translate(0, 0, z);
      const g = mergeGeometries([plate(w / 2), plate(-w / 2 - 0.8)]);
      return g ?? plate(w / 2);
    }, mats.chain);
    e.rollers = this.instanced(e, e.rollers, cnt, () => new THREE.CylinderGeometry(0.305 * p, 0.305 * p, w, 12).rotateX(Math.PI / 2).translate(-p / 2, 0, 0), mats.roller);
    this.place(e.plates, r, v.phase, p, cnt, true);
    this.place(e.rollers, r, v.phase, p, cnt, true);
  }

  private instanced(e: Entry, mesh: THREE.InstancedMesh | undefined, count: number, geometry: () => THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh {
    if (mesh && mesh.count === count && mesh.instanceMatrix.count >= count) return mesh;
    if (mesh) this.dropMesh(e, mesh);
    const m = this.prepare(new THREE.InstancedMesh(geometry(), mat, count));
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    e.group.add(m);
    return m;
  }

  private place(mesh: THREE.InstancedMesh, r: Resolved, s0: number, spacing: number, count: number, chord: boolean) {
    if (this.frames.buf.length < count * 16) this.frames.buf = new Float64Array(count * 16);
    const f = framesAlong(r, s0, spacing, count, this.frames.buf, chord);
    for (let k = 0; k < count; k++) {
      const o = k * 16;
      this.m4.set(f[o], f[o + 1], f[o + 2], f[o + 3], f[o + 4], f[o + 5], f[o + 6], f[o + 7], f[o + 8], f[o + 9], f[o + 10], f[o + 11], 0, 0, 0, 1);
      mesh.setMatrixAt(k, this.m4);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }

  private prepare<T extends THREE.Object3D>(o: T): T {
    o.raycast = noRaycast;
    o.frustumCulled = false;
    o.userData.noAO = true;
    o.userData.pathDrive = true;
    return o;
  }

  private dropMesh(e: Entry, m: THREE.Mesh): undefined {
    e.group.remove(m);
    m.geometry.dispose();
    return undefined;
  }

  private drop(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    for (const m of [e.band, e.cleats, e.ribs, e.plates, e.rollers]) if (m) this.dropMesh(e, m);
    this.root.remove(e.group);
    this.entries.delete(id);
  }

  dispose() {
    for (const id of [...this.entries.keys()]) this.drop(id);
    this.mats?.belt.dispose();
    this.mats?.cleat.dispose();
    this.mats?.chain.dispose();
    this.mats?.roller.dispose();
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }
}
