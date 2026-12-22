/**
 * 3D Three.js physics overlay layer mounted on the native Thrivima Viewport:
 *  - Ground floor grid at z = 0 (when `config.floor` is on)
 *  - Contact normal force arrows (amber -> crimson by force N)
 *  - Center-of-Mass (COM) glowing sphere + vertical dashed drop line + floor ring
 *  - Interactive spring-damper perturbation tether line + target handle
 *  - Python Bridge streamed `extra_geoms` (spheres, boxes, arrows, lines, capsules)
 *
 * Chrome only: never raycast, excluded from AO, uses theme tokens (no raw hexes).
 */
import * as THREE from "three";
import type { SimCableMapEntry } from "@graphicad/ai-core/src/sim";
import { buildTerrainThreeData, type SimTerrainConfig } from "@graphicad/ai-core/src/simTerrain";
import type { SimWsExtraGeom } from "../../doc/session";
import { viewportPalette } from "../../viewport/theme";
import type { OverlayContext } from "../../viewport/types";
import type { SimLiveContact } from "./simWorker";

const noRaycast = () => undefined;
const UP = new THREE.Vector3(0, 0, 1);

interface ContactArrowObj {
  group: THREE.Group;
  shaft: THREE.Mesh;
  head: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

export class SimOverlayLayer {
  private readonly root = new THREE.Group();
  private readonly floorGroup = new THREE.Group();
  private readonly terrainGroup = new THREE.Group();
  private readonly cablesGroup = new THREE.Group();
  private readonly contactsGroup = new THREE.Group();
  private readonly comGroup = new THREE.Group();
  private readonly perturbGroup = new THREE.Group();
  private readonly extraGroup = new THREE.Group();

  private theme: "dark" | "light";
  private floorGrid: THREE.LineSegments | null = null;
  private floorPlane: THREE.Mesh | null = null;
  private terrainMesh: THREE.Mesh | null = null;
  private hasTerrain = false;
  private floorRequested = true;

  private readonly shaftGeo = new THREE.CylinderGeometry(1.1, 1.1, 1, 8);
  private readonly coneGeo = new THREE.ConeGeometry(3.2, 8.5, 10);
  private readonly unitSphereGeo = new THREE.SphereGeometry(1, 16, 12);
  private readonly unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  private arrowPool: ContactArrowObj[] = [];

  private comSphere: THREE.Mesh;
  private comMat: THREE.MeshBasicMaterial;
  private comDropLine: THREE.Line;
  private comDropMat: THREE.LineDashedMaterial;
  private comRing: THREE.Mesh;
  private comRingMat: THREE.MeshBasicMaterial;

  private perturbLine: THREE.Line;
  private perturbLineMat: THREE.LineBasicMaterial;
  private perturbHandle: THREE.Mesh;
  private perturbHandleMat: THREE.MeshBasicMaterial;

  private tmpColorA = new THREE.Color();
  private tmpColorB = new THREE.Color();
  private tmpDir = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();

  constructor(private readonly ctx: OverlayContext, theme: "dark" | "light") {
    this.theme = theme;
    // Align Cylinder & Cone geometries along +Z starting at origin so scaling/orienting arrows is effortless.
    this.shaftGeo.rotateX(Math.PI / 2);
    this.shaftGeo.translate(0, 0, 0.5);
    this.coneGeo.rotateX(Math.PI / 2);

    this.root.userData.noAO = true;
    this.root.frustumCulled = false;

    const pal = viewportPalette(theme);
    const comTone = pal.tone("--sk-reference").color;
    const accentTone = pal.tone("--accent-solid").color;

    // COM sphere + vertical drop line + floor target ring.
    this.comMat = new THREE.MeshBasicMaterial({
      color: comTone.clone(),
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      toneMapped: false,
    });
    this.comSphere = this.prep(new THREE.Mesh(this.unitSphereGeo, this.comMat));
    this.comSphere.scale.setScalar(7);
    this.comSphere.renderOrder = 14;

    const dropGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 100),
    ]);
    this.comDropMat = new THREE.LineDashedMaterial({
      color: comTone.clone(),
      dashSize: 8,
      gapSize: 5,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      toneMapped: false,
    });
    this.comDropLine = this.prep(new THREE.Line(dropGeo, this.comDropMat));
    this.comDropLine.computeLineDistances();
    this.comDropLine.renderOrder = 13;

    const ringGeo = new THREE.RingGeometry(8, 12, 28);
    this.comRingMat = new THREE.MeshBasicMaterial({
      color: comTone.clone(),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      toneMapped: false,
    });
    this.comRing = this.prep(new THREE.Mesh(ringGeo, this.comRingMat));
    this.comRing.renderOrder = 12;

    this.comGroup.add(this.comSphere, this.comDropLine, this.comRing);
    this.comGroup.visible = false;

    // Spring-damper perturb tether + handle.
    const pGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0),
    ]);
    this.perturbLineMat = new THREE.LineBasicMaterial({
      color: accentTone.clone(),
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      toneMapped: false,
    });
    this.perturbLine = this.prep(new THREE.Line(pGeo, this.perturbLineMat));
    this.perturbLine.renderOrder = 16;

    this.perturbHandleMat = new THREE.MeshBasicMaterial({
      color: accentTone.clone(),
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      toneMapped: false,
    });
    this.perturbHandle = this.prep(new THREE.Mesh(this.unitSphereGeo, this.perturbHandleMat));
    this.perturbHandle.scale.setScalar(6);
    this.perturbHandle.renderOrder = 17;

    this.perturbGroup.add(this.perturbLine, this.perturbHandle);
    this.perturbGroup.visible = false;

    this.buildFloor(theme);
    this.root.add(this.floorGroup, this.terrainGroup, this.cablesGroup, this.contactsGroup, this.comGroup, this.perturbGroup, this.extraGroup);
    ctx.scene.add(this.root);
  }

  private prep<T extends THREE.Object3D>(obj: T): T {
    obj.raycast = noRaycast;
    obj.frustumCulled = false;
    obj.userData.noBounds = true;
    obj.userData.noAO = true;
    obj.userData.mateMarker = true;
    return obj;
  }

  private buildFloor(theme: "dark" | "light"): void {
    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      (this.terrainMesh.material as THREE.Material).dispose();
      this.terrainMesh = null;
    }
    if (this.floorGrid) {
      this.floorGroup.remove(this.floorGrid);
      this.floorGrid.geometry.dispose();
      (this.floorGrid.material as THREE.Material).dispose();
      this.floorGrid = null;
    }
    if (this.floorPlane) {
      this.floorGroup.remove(this.floorPlane);
      this.floorPlane.geometry.dispose();
      (this.floorPlane.material as THREE.Material).dispose();
      this.floorPlane = null;
    }

    const pal = viewportPalette(theme);
    const minor = pal.tone("--grid-minor").color;
    const major = pal.tone("--grid-major").color;

    // 2000 mm x 2000 mm floor grid with 100 mm steps (z = -0.15 mm to avoid z-fighting with z = 0 contact faces).
    const half = 1000;
    const step = 100;
    const pts: number[] = [];
    const cols: number[] = [];
    for (let v = -half; v <= half; v += step) {
      const isMajor = v % 500 === 0;
      const c = isMajor ? major : minor;
      pts.push(-half, v, -0.15, half, v, -0.15);
      cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
      pts.push(v, -half, -0.15, v, half, -0.15);
      cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: theme === "dark" ? 0.55 : 0.65,
      depthWrite: false,
      toneMapped: false,
    });
    this.floorGrid = this.prep(new THREE.LineSegments(geo, mat));
    this.floorGrid.renderOrder = 1;

    const planeGeo = new THREE.PlaneGeometry(half * 2, half * 2);
    const planeMat = new THREE.MeshBasicMaterial({
      color: minor.clone(),
      transparent: true,
      opacity: theme === "dark" ? 0.08 : 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    this.floorPlane = this.prep(new THREE.Mesh(planeGeo, planeMat));
    this.floorPlane.position.set(0, 0, -0.25);
    this.floorPlane.renderOrder = 0;

    this.floorGroup.add(this.floorPlane, this.floorGrid);
  }

  setTheme(theme: "dark" | "light"): void {
    if (this.theme === theme) return;
    this.theme = theme;
    const pal = viewportPalette(theme);
    const comTone = pal.tone("--sk-reference").color;
    const accentTone = pal.tone("--accent-solid").color;
    this.comMat.color.copy(comTone);
    this.comDropMat.color.copy(comTone);
    this.comRingMat.color.copy(comTone);
    this.perturbLineMat.color.copy(accentTone);
    this.perturbHandleMat.color.copy(accentTone);
    this.buildFloor(theme);
    this.ctx.render();
  }

  setFloorVisible(visible: boolean): void {
    this.floorRequested = visible;
    const showFlat = visible && !this.hasTerrain;
    if (this.floorGroup.visible !== showFlat) {
      this.floorGroup.visible = showFlat;
      this.ctx.render();
    }
  }

  /** Render an interactive MuJoCo heightfield terrain 1:1 with the physics collider (mm, Z-up). */
  setTerrain(cfg: SimTerrainConfig | null | undefined): void {
    if (this.terrainMesh) {
      this.terrainGroup.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      (this.terrainMesh.material as THREE.Material).dispose();
      this.terrainMesh = null;
    }
    this.hasTerrain = Boolean(cfg);
    this.floorGroup.visible = this.floorRequested && !this.hasTerrain;
    if (!cfg) {
      this.ctx.render();
      return;
    }
    const td = buildTerrainThreeData(cfg);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(td.positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(td.colors, 3));
    geo.setIndex(new THREE.BufferAttribute(td.indices, 1));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    this.terrainMesh = this.prep(new THREE.Mesh(geo, mat));
    this.terrainMesh.receiveShadow = true;
    this.terrainGroup.add(this.terrainMesh);
    this.ctx.render();
  }

  /** Render live 3D curved tubes for MuJoCo spatial tendons & articulated cable chains (mm, Z-up). */
  updateCables(
    cableMap: readonly SimCableMapEntry[] | undefined,
    bodyPoses: Float32Array | null,
    bodyNames: readonly string[],
  ): void {
    while (this.cablesGroup.children.length > 0) {
      const child = this.cablesGroup.children[0];
      this.cablesGroup.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        const m = child.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      }
    }
    if (!cableMap?.length || !bodyPoses?.length) return;

    const worldPt = (bodyName: string, localMm: readonly [number, number, number]): THREE.Vector3 => {
      const v = new THREE.Vector3(localMm[0], localMm[1], localMm[2]);
      if (bodyName === "world") return v;
      const idx = bodyNames.indexOf(bodyName);
      if (idx < 0 || idx * 7 + 6 >= bodyPoses.length) return v;
      const o = idx * 7;
      const q = new THREE.Quaternion(bodyPoses[o + 4], bodyPoses[o + 5], bodyPoses[o + 6], bodyPoses[o + 3]);
      v.applyQuaternion(q);
      v.x += bodyPoses[o] * 1000;
      v.y += bodyPoses[o + 1] * 1000;
      v.z += bodyPoses[o + 2] * 1000;
      return v;
    };

    for (const cab of cableMap) {
      const pts: THREE.Vector3[] = [];
      if (cab.mode === "chain" && cab.chainBodyNames?.length) {
        pts.push(worldPt(cab.anchors[0].bodyName, cab.anchors[0].posMm));
        for (const bn of cab.chainBodyNames) {
          const idx = bodyNames.indexOf(bn);
          if (idx >= 0 && idx * 7 + 2 < bodyPoses.length) {
            pts.push(new THREE.Vector3(bodyPoses[idx * 7] * 1000, bodyPoses[idx * 7 + 1] * 1000, bodyPoses[idx * 7 + 2] * 1000));
          }
        }
        const last = cab.anchors[cab.anchors.length - 1];
        pts.push(worldPt(last.bodyName, last.posMm));
      } else {
        for (const a of cab.anchors) pts.push(worldPt(a.bodyName, a.posMm));
      }
      if (pts.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(pts);
      const radius = Math.max(1.5, cab.diameterMm * 0.5);
      const geo = new THREE.TubeGeometry(curve, Math.max(12, pts.length * 6), radius, 8, false);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(cab.color || "#1f2937"),
        roughness: 0.65,
        metalness: 0.1,
      });
      const mesh = this.prep(new THREE.Mesh(geo, mat));
      this.cablesGroup.add(mesh);
    }
    this.ctx.render();
  }

  /** Update contact normal force arrows (coordinates in metres, force in N). */
  updateContacts(contacts: readonly SimLiveContact[], visible: boolean): void {
    this.contactsGroup.visible = visible && contacts.length > 0;
    if (!visible) {
      this.ctx.render();
      return;
    }
    const pal = viewportPalette(this.theme);
    this.tmpColorA.copy(pal.tone("--warning").color);
    this.tmpColorB.copy(pal.tone("--danger").color);

    const n = Math.min(contacts.length, 48);
    while (this.arrowPool.length < n) {
      const mat = new THREE.MeshBasicMaterial({
        color: this.tmpColorA.clone(),
        transparent: true,
        opacity: 0.9,
        depthTest: false,
        toneMapped: false,
      });
      const shaft = this.prep(new THREE.Mesh(this.shaftGeo, mat));
      const head = this.prep(new THREE.Mesh(this.coneGeo, mat));
      shaft.renderOrder = 15;
      head.renderOrder = 15;
      const group = this.prep(new THREE.Group());
      group.add(shaft, head);
      this.contactsGroup.add(group);
      this.arrowPool.push({ group, shaft, head, mat });
    }

    for (let i = 0; i < this.arrowPool.length; i++) {
      const a = this.arrowPool[i];
      if (i >= n) {
        a.group.visible = false;
        continue;
      }
      const c = contacts[i];
      const force = Math.max(0, c.force || 0);
      // Logarithmic arrow length (14 mm .. 120 mm) so light and heavy contacts are both clear.
      const shaftLen = Math.min(115, 14 + Math.log1p(force) * 20);
      const t = Math.min(1, force / 40);
      a.mat.color.copy(this.tmpColorA).lerp(this.tmpColorB, t);

      a.group.visible = true;
      a.group.position.set(c.pos[0] * 1000, c.pos[1] * 1000, c.pos[2] * 1000);
      this.tmpDir.set(c.normal[0], c.normal[1], c.normal[2]);
      if (this.tmpDir.lengthSq() < 1e-8) this.tmpDir.set(0, 0, 1);
      else this.tmpDir.normalize();
      this.tmpQuat.setFromUnitVectors(UP, this.tmpDir);
      a.group.quaternion.copy(this.tmpQuat);

      a.shaft.scale.set(1, 1, shaftLen);
      a.head.position.set(0, 0, shaftLen);
    }
    this.ctx.render();
  }

  /** Update Center-of-Mass marker (metres -> mm) with vertical drop line to z = 0. */
  updateCom(comM: readonly [number, number, number] | null, visible: boolean): void {
    if (!visible || !comM || !Number.isFinite(comM[0])) {
      if (this.comGroup.visible) {
        this.comGroup.visible = false;
        this.ctx.render();
      }
      return;
    }
    const x = comM[0] * 1000;
    const y = comM[1] * 1000;
    const z = comM[2] * 1000;

    this.comGroup.visible = true;
    this.comSphere.position.set(x, y, z);
    this.comRing.position.set(x, y, 0.4);

    const posAttr = this.comDropLine.geometry.getAttribute("position") as THREE.BufferAttribute;
    posAttr.setXYZ(0, x, y, 0.4);
    posAttr.setXYZ(1, x, y, z);
    posAttr.needsUpdate = true;
    this.comDropLine.computeLineDistances();
    this.ctx.render();
  }

  /** Update interactive spring-damper drag tether (mm). Pass null to hide. */
  updatePerturb(fromMm: readonly [number, number, number] | null, toMm: readonly [number, number, number] | null): void {
    if (!fromMm || !toMm) {
      if (this.perturbGroup.visible) {
        this.perturbGroup.visible = false;
        this.ctx.render();
      }
      return;
    }
    this.perturbGroup.visible = true;
    const posAttr = this.perturbLine.geometry.getAttribute("position") as THREE.BufferAttribute;
    posAttr.setXYZ(0, fromMm[0], fromMm[1], fromMm[2]);
    posAttr.setXYZ(1, toMm[0], toMm[1], toMm[2]);
    posAttr.needsUpdate = true;
    this.perturbHandle.position.set(toMm[0], toMm[1], toMm[2]);
    this.ctx.render();
  }

  /** Render debug geoms streamed by a connected Python bridge (`extra_geoms`, coordinates in metres). */
  updateExtraGeoms(geoms: readonly SimWsExtraGeom[] | null | undefined): void {
    while (this.extraGroup.children.length > 0) {
      const child = this.extraGroup.children[0];
      this.extraGroup.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        if (child.geometry !== this.unitSphereGeo && child.geometry !== this.unitBoxGeo && child.geometry !== this.shaftGeo && child.geometry !== this.coneGeo) {
          child.geometry.dispose();
        }
        const m = child.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      } else if (child instanceof THREE.Group) {
        child.traverse((sub) => {
          if (sub instanceof THREE.Mesh) {
            const m = sub.material;
            if (Array.isArray(m)) m.forEach((x) => x.dispose());
            else m.dispose();
          }
        });
      }
    }

    if (!geoms?.length) {
      this.ctx.render();
      return;
    }

    const defaultColor = viewportPalette(this.theme).tone("--select-2").color;
    for (const g of geoms.slice(0, 64)) {
      const col = g.rgba && g.rgba.length >= 3
        ? new THREE.Color(g.rgba[0], g.rgba[1], g.rgba[2])
        : defaultColor.clone();
      const alpha = g.rgba && g.rgba.length >= 4 ? Math.max(0.1, Math.min(1, g.rgba[3])) : 0.85;
      const pos = g.pos ?? [0, 0, 0];
      const kind = g.type ?? "sphere";

      if (kind === "line" && g.to) {
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(pos[0] * 1000, pos[1] * 1000, pos[2] * 1000),
          new THREE.Vector3(g.to[0] * 1000, g.to[1] * 1000, g.to[2] * 1000),
        ]);
        const mat = new THREE.LineBasicMaterial({ color: col, transparent: alpha < 1, opacity: alpha, depthTest: false, toneMapped: false });
        const line = this.prep(new THREE.Line(lineGeo, mat));
        line.renderOrder = 14;
        this.extraGroup.add(line);
      } else if (kind === "arrow" && g.to) {
        const from = new THREE.Vector3(pos[0] * 1000, pos[1] * 1000, pos[2] * 1000);
        const to = new THREE.Vector3(g.to[0] * 1000, g.to[1] * 1000, g.to[2] * 1000);
        const delta = to.clone().sub(from);
        const len = Math.max(4, delta.length());
        const mat = new THREE.MeshBasicMaterial({ color: col, transparent: alpha < 1, opacity: alpha, depthTest: false, toneMapped: false });
        const grp = this.prep(new THREE.Group());
        const sh = this.prep(new THREE.Mesh(this.shaftGeo, mat));
        const hd = this.prep(new THREE.Mesh(this.coneGeo, mat));
        sh.scale.set(1, 1, Math.max(2, len - 8));
        hd.position.set(0, 0, Math.max(2, len - 8));
        grp.add(sh, hd);
        grp.position.copy(from);
        grp.quaternion.setFromUnitVectors(UP, delta.normalize());
        grp.renderOrder = 15;
        this.extraGroup.add(grp);
      } else if (kind === "box") {
        const s = Array.isArray(g.size) ? g.size : [g.size ?? 0.02, g.size ?? 0.02, g.size ?? 0.02];
        const mat = new THREE.MeshBasicMaterial({ color: col, transparent: alpha < 1, opacity: alpha, toneMapped: false });
        const mesh = this.prep(new THREE.Mesh(this.unitBoxGeo, mat));
        mesh.position.set(pos[0] * 1000, pos[1] * 1000, pos[2] * 1000);
        mesh.scale.set(s[0] * 2000, s[1] * 2000, s[2] * 2000);
        if (g.quat && g.quat.length === 4) {
          mesh.quaternion.set(g.quat[1], g.quat[2], g.quat[3], g.quat[0]);
        }
        mesh.renderOrder = 14;
        this.extraGroup.add(mesh);
      } else {
        const r = Array.isArray(g.size) ? (g.size[0] ?? 0.015) : (g.size ?? 0.015);
        const mat = new THREE.MeshBasicMaterial({ color: col, transparent: alpha < 1, opacity: alpha, toneMapped: false });
        const mesh = this.prep(new THREE.Mesh(this.unitSphereGeo, mat));
        mesh.position.set(pos[0] * 1000, pos[1] * 1000, pos[2] * 1000);
        mesh.scale.setScalar(Math.max(2, r * 1000));
        mesh.renderOrder = 14;
        this.extraGroup.add(mesh);
      }
    }
    this.ctx.render();
  }

  dispose(): void {
    this.updateExtraGeoms(null);
    this.updateCables(undefined, null, []);
    for (const a of this.arrowPool) a.mat.dispose();
    this.arrowPool = [];
    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      (this.terrainMesh.material as THREE.Material).dispose();
      this.terrainMesh = null;
    }
    if (this.floorGrid) {
      this.floorGrid.geometry.dispose();
      (this.floorGrid.material as THREE.Material).dispose();
    }
    if (this.floorPlane) {
      this.floorPlane.geometry.dispose();
      (this.floorPlane.material as THREE.Material).dispose();
    }
    this.shaftGeo.dispose();
    this.coneGeo.dispose();
    this.unitSphereGeo.dispose();
    this.unitBoxGeo.dispose();
    this.comMat.dispose();
    this.comDropLine.geometry.dispose();
    this.comDropMat.dispose();
    this.comRing.geometry.dispose();
    this.comRingMat.dispose();
    this.perturbLine.geometry.dispose();
    this.perturbLineMat.dispose();
    this.perturbHandleMat.dispose();
    this.ctx.scene.remove(this.root);
    this.ctx.render();
  }
}
