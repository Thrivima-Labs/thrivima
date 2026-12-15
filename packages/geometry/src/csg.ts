/**
 * Evaluates a packed CSG tree with Manifold (fast mesh booleans in WASM).
 *
 * Every intermediate Manifold/CrossSection is WASM memory; `Arena` tracks
 * them and frees everything except the returned results.
 */
import type { CrossSection, Manifold, Mat3, Mat4, Vec2 } from "manifold-3d";
import type { Manifold3D } from "./kernels";
import type { CsgNode, Frag, Part, ScadEvaluation } from "./types";

type Geo = { kind: "3d"; m: Manifold } | { kind: "2d"; cs: CrossSection } | { kind: "empty" };

export interface CsgWarning {
  message: string;
}

/** OpenSCAD fragment rule (mirrors gc-scad `prims::fragments`). */
export function fragments(r: number, f: Frag): number {
  if (!(r >= 0.00000095367431640625) || !Number.isFinite(r)) return 3;
  if (f.fn > 0) return f.fn >= 3 ? Math.floor(f.fn) : 3;
  return Math.ceil(Math.max(Math.min(360 / f.fa, (r * 2 * Math.PI) / f.fs), 5));
}

class Arena {
  private items: { delete(): void }[] = [];
  track<T extends { delete(): void }>(x: T): T {
    this.items.push(x);
    return x;
  }
  /** Free everything except `keep`. */
  release(...keep: unknown[]) {
    for (const it of this.items) if (!keep.includes(it)) it.delete();
    this.items = [];
  }
}

const toMat4 = (rm: number[]): Mat4 =>
  [rm[0], rm[4], rm[8], rm[12], rm[1], rm[5], rm[9], rm[13], rm[2], rm[6], rm[10], rm[14], rm[3], rm[7], rm[11], rm[15]] as Mat4;

const toMat3 = (rm: number[]): Mat3 => [rm[0], rm[4], 0, rm[1], rm[5], 0, rm[3], rm[7], 1] as Mat3;

export class CsgEvaluator {
  readonly warnings: CsgWarning[] = [];
  private arena = new Arena();

  constructor(
    private M: Manifold3D,
    private ev: Pick<ScadEvaluation, "floats" | "indices">,
  ) {}

  private warn(message: string) {
    if (this.warnings.length < 100) this.warnings.push({ message });
  }

  private mesh(v: [number, number], t: [number, number]): Geo {
    const { Manifold, Mesh } = this.M;
    const vertProperties = new Float32Array(this.ev.floats.subarray(v[0], v[0] + v[1]));
    const triVerts = new Uint32Array(this.ev.indices.subarray(t[0], t[0] + t[1]));
    const mesh = new Mesh({ numProp: 3, vertProperties, triVerts });
    mesh.merge();
    try {
      return { kind: "3d", m: this.arena.track(new Manifold(mesh)) };
    } catch (e) {
      this.warn(`invalid mesh (not a closed manifold): ${String(e)}`);
      return { kind: "empty" };
    }
  }

  private polygon(contours: [number, number][]): Geo {
    const polys: Vec2[][] = contours.map(([o, n]) => {
      const pts: Vec2[] = [];
      for (let i = 0; i < n; i += 2) pts.push([this.ev.floats[o + i], this.ev.floats[o + i + 1]]);
      return pts;
    });
    return { kind: "2d", cs: this.arena.track(new this.M.CrossSection(polys, "EvenOdd")) };
  }

  private children(nodes: CsgNode[]): Geo[] {
    return nodes.map((n) => this.eval(n)).filter((g) => g.kind !== "empty");
  }

  /** Implicit union of children. */
  private group(nodes: CsgNode[]): Geo {
    return this.boolean("union", this.children(nodes));
  }

  private boolean(op: "union" | "difference" | "intersection", geos: Geo[]): Geo {
    if (geos.length === 0) return { kind: "empty" };
    const kind = geos[0].kind;
    const same = geos.filter((g) => g.kind === kind);
    if (same.length !== geos.length) this.warn(`mixing 2D and 3D objects in ${op}; ignoring the mismatched ones`);
    if (same.length === 1) return same[0];
    const { Manifold, CrossSection } = this.M;
    if (kind === "3d") {
      const ms = same.map((g) => (g as { m: Manifold }).m);
      const r =
        op === "union" ? Manifold.union(ms)
        : op === "intersection" ? Manifold.intersection(ms)
        : Manifold.difference(ms);
      return { kind: "3d", m: this.arena.track(r) };
    }
    const cs = same.map((g) => (g as { cs: CrossSection }).cs);
    const r =
      op === "union" ? CrossSection.union(cs)
      : op === "intersection" ? CrossSection.intersection(cs)
      : CrossSection.difference(cs);
    return { kind: "2d", cs: this.arena.track(r) };
  }

  private maxRadius(cs: CrossSection, xOnly = false): number {
    let r = 0;
    for (const poly of cs.toPolygons())
      for (const [x, y] of poly) r = Math.max(r, xOnly ? Math.abs(x) : Math.hypot(x, y));
    return r;
  }

  /**
   * Twisted linear extrusion built explicitly so the side quads (which are not
   * planar) are split on the same diagonal OpenSCAD uses; the choice changes
   * the volume by a few percent at coarse slice counts.
   * Positive twist turns clockwise seen from +Z (OpenSCAD's left-hand rule).
   */
  private twistedExtrude(
    cs: CrossSection,
    height: number,
    slices: number,
    twist: number,
    scale: [number, number],
    center: boolean,
  ): Manifold {
    const polys = cs.toPolygons();
    const z0 = center ? -height / 2 : 0;
    const at = (p: Vec2, k: number): [number, number, number] => {
      const t = k / slices;
      const a = (-twist * t * Math.PI) / 180;
      const sx = 1 + (scale[0] - 1) * t, sy = 1 + (scale[1] - 1) * t;
      const x = p[0] * Math.cos(a) - p[1] * Math.sin(a);
      const y = p[0] * Math.sin(a) + p[1] * Math.cos(a);
      return [x * sx, y * sy, z0 + height * t];
    };
    const verts: number[] = [];
    const tris: number[] = [];
    const ringStart: number[][] = []; // [contour][slice] → first vertex index
    const flat = polys.map((c) => c.length);
    polys.forEach((contour, ci) => {
      ringStart[ci] = [];
      for (let k = 0; k <= slices; k++) {
        ringStart[ci][k] = verts.length / 3;
        for (const p of contour) verts.push(...at(p, k));
      }
    });
    // Side walls. Contours from Manifold are CCW for outlines, CW for holes,
    // so (a → b) along the contour has the solid on its left.
    // Diagonal choice verified against the OpenSCAD oracle (testdata/scad/04a_twist.scad).
    const splitBD = twist < 0;
    polys.forEach((_contour, ci) => {
      const n = flat[ci];
      for (let k = 0; k < slices; k++) {
        const lo = ringStart[ci][k], hi = ringStart[ci][k + 1];
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const a = lo + i, b = lo + j, c = hi + j, d = hi + i;
          if (splitBD) {
            tris.push(a, b, d, b, c, d);
          } else {
            tris.push(a, b, c, a, c, d);
          }
        }
      }
    });
    // Caps: triangulate the cross-section once, reuse for bottom and top.
    const capIdx = this.M.triangulate(polys);
    const flatIndex: [number, number][] = [];
    polys.forEach((c, ci) => c.forEach((_, i) => flatIndex.push([ci, i])));
    for (const [a, b, c] of capIdx) {
      const v = (q: number, k: number) => ringStart[flatIndex[q][0]][k] + flatIndex[q][1];
      tris.push(v(a, 0), v(c, 0), v(b, 0)); // bottom faces down
      tris.push(v(a, slices), v(b, slices), v(c, slices));
    }
    const mesh = new this.M.Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) });
    mesh.merge();
    return new this.M.Manifold(mesh);
  }

  eval(n: CsgNode): Geo {
    const { Manifold, CrossSection } = this.M;
    const track = <T extends { delete(): void }>(x: T) => this.arena.track(x);
    switch (n.type) {
      case "empty":
        return { kind: "empty" };
      case "mesh":
        return this.mesh(n.v, n.t);
      case "polygon":
        return this.polygon(n.contours);
      case "transform": {
        const g = this.group(n.children);
        if (g.kind === "3d") return { kind: "3d", m: track(g.m.transform(toMat4(n.matrix))) };
        if (g.kind === "2d") return { kind: "2d", cs: track(g.cs.transform(toMat3(n.matrix))) };
        return g;
      }
      case "color":
        return this.group(n.children);
      case "union":
        return this.boolean("union", this.children(n.children));
      case "difference":
        return this.boolean("difference", this.children(n.children));
      case "intersection":
        return this.boolean("intersection", this.children(n.children));
      case "hull": {
        const geos = this.children(n.children);
        if (geos.length === 0) return { kind: "empty" };
        if (geos[0].kind === "3d")
          return { kind: "3d", m: track(Manifold.hull(geos.filter((g) => g.kind === "3d").map((g) => g.m))) };
        return { kind: "2d", cs: track(CrossSection.hull(geos.filter((g) => g.kind === "2d").map((g) => g.cs))) };
      }
      case "minkowski": {
        const geos = this.children(n.children);
        if (geos.length === 0) return { kind: "empty" };
        if (geos[0].kind === "3d") {
          let acc = geos[0].m;
          for (const g of geos.slice(1)) if (g.kind === "3d") acc = track(acc.minkowskiSum(g.m));
          return { kind: "3d", m: acc };
        }
        // 2D: extrude to slabs, sum in 3D, slice through the middle (exact).
        let acc = (geos[0] as { cs: CrossSection }).cs;
        for (const g of geos.slice(1)) {
          if (g.kind !== "2d") continue;
          const a = track(acc.extrude(1));
          const b = track(g.cs.extrude(1));
          acc = track(track(a.minkowskiSum(b)).slice(1));
        }
        return { kind: "2d", cs: acc };
      }
      case "linear_extrude": {
        const g = this.group(n.children);
        if (g.kind !== "2d") {
          if (g.kind === "3d") this.warn("linear_extrude() needs 2D children");
          return { kind: "empty" };
        }
        let slices = n.slices;
        if (slices == null) {
          slices = n.twist === 0 ? 1 : Math.max(1, Math.floor((fragments(this.maxRadius(g.cs), n.frag) * Math.abs(n.twist)) / 360));
        }
        if (n.twist === 0) {
          return { kind: "3d", m: track(g.cs.extrude(n.height, slices - 1, 0, n.scale, n.center)) };
        }
        return { kind: "3d", m: track(this.twistedExtrude(g.cs, n.height, slices, n.twist, n.scale, n.center)) };
      }
      case "rotate_extrude": {
        const g = this.group(n.children);
        if (g.kind !== "2d") {
          if (g.kind === "3d") this.warn("rotate_extrude() needs 2D children");
          return { kind: "empty" };
        }
        const full = fragments(this.maxRadius(g.cs, true), n.frag);
        const segs = Math.max(Math.ceil((full * Math.abs(n.angle)) / 360), 1);
        // Manifold's segment count is per full turn.
        const perTurn = Math.max(3, Math.round((segs * 360) / Math.abs(n.angle)));
        let m = track(g.cs.revolve(perTurn, Math.abs(n.angle)));
        if (n.angle < 0) m = track(m.mirror([0, 0, 1]).rotate([180, 0, 0]));
        return { kind: "3d", m };
      }
      case "offset": {
        const g = this.group(n.children);
        if (g.kind !== "2d") return { kind: "empty" };
        if (n.r != null) {
          const segs = fragments(Math.abs(n.r), n.frag);
          return { kind: "2d", cs: track(g.cs.offset(n.r, "Round", 2, segs)) };
        }
        const d = n.delta ?? 0;
        return { kind: "2d", cs: track(g.cs.offset(d, n.chamfer ? "Square" : "Miter", 1e6)) };
      }
      case "projection": {
        const g = this.group(n.children);
        if (g.kind !== "3d") return { kind: "empty" };
        return { kind: "2d", cs: track(n.cut ? g.m.slice(0) : g.m.project()) };
      }
      case "resize": {
        const g = this.group(n.children);
        if (g.kind === "empty") return g;
        const box =
          g.kind === "3d" ? g.m.boundingBox()
          : (() => {
              const b = g.cs.bounds();
              return { min: [b.min[0], b.min[1], 0], max: [b.max[0], b.max[1], 0] };
            })();
        const ext = [0, 1, 2].map((i) => box.max[i] - box.min[i]);
        const given = [0, 1, 2].map((i) => (n.size[i] > 0 && ext[i] > 0 ? n.size[i] / ext[i] : null));
        const auto = given.find((x) => x != null) ?? 1;
        const s = [0, 1, 2].map((i) => given[i] ?? (n.auto[i] ? auto : 1)) as [number, number, number];
        if (g.kind === "3d") return { kind: "3d", m: track(g.m.scale(s)) };
        return { kind: "2d", cs: track(g.cs.scale([s[0], s[1]])) };
      }
    }
  }

  /** Evaluate a whole tree to one solid (for export). Caller must `delete()` it. */
  evaluate(root: CsgNode): Geo {
    const g = this.eval(root);
    const keep = g.kind === "3d" ? g.m : g.kind === "2d" ? g.cs : undefined;
    this.arena.release(keep);
    return g;
  }

  /**
   * Evaluate the top-level objects separately (like OpenSCAD's preview) so
   * each keeps its colour, and convert them to renderable meshes.
   */
  parts(root: CsgNode): Part[] {
    const tops = root.type === "union" ? root.children : [root];
    const out: Part[] = [];
    for (const top of tops) {
      const color = findColor(top);
      const g = this.eval(top);
      if (g.kind === "3d") out.push(toPart(g.m, color, false));
      else if (g.kind === "2d") {
        // Show 2D results as a thin slab.
        const slab = this.arena.track(g.cs.extrude(0.2));
        out.push(toPart(slab, color, true));
      }
      this.arena.release();
    }
    return out;
  }
}

function findColor(n: CsgNode): Part["color"] {
  let cur: CsgNode | undefined = n;
  while (cur) {
    if (cur.type === "color") return cur.rgba;
    if ((cur.type === "transform" || cur.type === "union") && cur.children.length === 1) cur = cur.children[0];
    else if (cur.type === "transform") cur = cur.children.find((c) => c.type === "color");
    else return null;
  }
  return null;
}

export function toPart(m: Manifold, color: Part["color"], is2d: boolean): Part {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const nv = mesh.vertProperties.length / np;
  const positions = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    positions[i * 3] = mesh.vertProperties[i * np];
    positions[i * 3 + 1] = mesh.vertProperties[i * np + 1];
    positions[i * 3 + 2] = mesh.vertProperties[i * np + 2];
  }
  const box = m.boundingBox();
  return {
    positions,
    indices: new Uint32Array(mesh.triVerts),
    color,
    is2d,
    volume: is2d ? 0 : m.volume(),
    bbox: { min: [...box.min] as [number, number, number], max: [...box.max] as [number, number, number] },
  };
}
