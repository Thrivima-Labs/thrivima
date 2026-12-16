/**
 * Face and edge highlights of one body (plan §3.6, REN-7, PS-7, RS-5, UX-F).
 *
 * - A highlighted face gets an overlay mesh that shares the body's vertex
 *   buffers and draws only the face's triangles, through an index that is
 *   allocated once and rewritten in place. Its material is a lit physical
 *   clone of the body's preset in the style's colour, so the face keeps its
 *   shading (the M1 tint was unlit and read flat). It is outlined by the
 *   face's boundary over a wider halo line.
 * - A highlighted edge is drawn wider over a halo, and selected-like styles
 *   draw the part that faces hide as a faint dashed line.
 * - Lines come from SegmentBuffers, which are rewritten in place too: hover
 *   may change the highlight every frame without allocating.
 *
 * Objects for a style are made the first time the body shows that style and
 * kept (hidden) until the body goes.
 */
import * as THREE from "three";
import type { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import type { EdgeMaterials, EdgeObject } from "./edges";
import { HALO_EXTRA_PX, HIDDEN_HIGHLIGHT_OPACITY, HIGHLIGHT_LOOKS, OVERLAY_ALBEDO } from "./highlight";
import { PRESETS, type BodyLook } from "./materials";
import { markOverlay, SegmentBuffer } from "./segments";
import type { ViewportPalette } from "./theme";
import { triangleBoundary } from "./topology";
import type { HighlightStyle, Ref, ViewBody } from "./types";
import { VERTEX_MARKER_PX, VertexMarkers, vertexMarkerMaterial } from "./vertexMarkers";
import type { BodyVertex } from "./vertices";

/**
 * Draw order (plan §3.1: highlights at 3 to 5, after the model's edges at
 * 2). A halo always goes before its line; the halo of a highlighted body's
 * own edges (drawn at 2) goes just before them.
 */
const ORDER = { bodyHalo: 1.9, face: 3, halo: 4, hidden: 4, line: 5, vertex: 6 } as const;

/**
 * Materials of the highlights of one viewport: lit face overlays per preset
 * and style, and lines through the view's highlight EdgeMaterials. Cleared
 * on theme change (the colours are tokens).
 */
export class HighlightMaterials {
  private faces = new Map<string, THREE.MeshPhysicalMaterial>();
  private vertices = new Map<string, THREE.ShaderMaterial>();

  constructor(
    private palette: () => ViewportPalette,
    readonly lines: EdgeMaterials,
    /** Cut every highlight by a section view's planes (the cache for bodies the section cuts). */
    private clip: THREE.Plane[] | null = null,
  ) {}

  /** The lit overlay for a face of a body that looks like `look`. */
  face(look: BodyLook, style: HighlightStyle): THREE.MeshPhysicalMaterial {
    const key = `${look.preset ?? "role"}|${style}|${look.doubleSide}`;
    let m = this.faces.get(key);
    if (!m) {
      const hl = HIGHLIGHT_LOOKS[style];
      const def = look.preset ? PRESETS[look.preset] : { metalness: 0, roughness: 0.4 };
      const tone = this.palette().tone(hl.token).color;
      m = new THREE.MeshPhysicalMaterial({
        metalness: def.metalness,
        roughness: def.roughness,
        // No clearcoat and a soft specular: a white sheen over the tint made
        // the selected top face read pale. The part's own coat shows through.
        specularIntensity: 0.4,
        transparent: true,
        opacity: hl.face,
        depthWrite: false,
        // In front of the face it covers (faces sit at +1/+1 so edges win).
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: look.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      });
      m.color.copy(tone).multiplyScalar(OVERLAY_ALBEDO);
      m.emissive.copy(tone);
      m.emissiveIntensity = hl.emissive;
      if (this.clip) m.clippingPlanes = this.clip;
      this.faces.set(key, m);
    }
    return m;
  }

  /** A highlight line: `kind` is the visible line, its halo, or the hidden dashed pass. */
  line(style: HighlightStyle, width: number, kind: "line" | "halo" | "hidden" | "dashed"): LineMaterial {
    const p = this.palette();
    if (kind === "halo") {
      const halo = p.tone("--select-halo");
      return this.lines.get({ color: halo.color, opacity: halo.alpha, width: width + HALO_EXTRA_PX, chrome: true });
    }
    const color = p.tone(HIGHLIGHT_LOOKS[style].token).color;
    if (kind === "hidden") return this.lines.get({ color, opacity: HIDDEN_HIGHLIGHT_OPACITY, width: Math.max(1.5, width - 0.5), hidden: true, dashed: true, chrome: true });
    return this.lines.get({ color, opacity: 1, width, dashed: kind === "dashed", chrome: true });
  }

  /** A vertex marker in `style`; `hidden` is the faint pass behind faces. */
  vertex(style: HighlightStyle, hidden: boolean): THREE.ShaderMaterial {
    const key = `${style}|${hidden}`;
    let m = this.vertices.get(key);
    if (!m) {
      const p = this.palette();
      const halo = p.tone("--select-halo");
      m = vertexMarkerMaterial({
        color: p.tone(HIGHLIGHT_LOOKS[style].token).color,
        halo: halo.color,
        haloAlpha: halo.alpha,
        size: style === "preselect" ? VERTEX_MARKER_PX.preselect : VERTEX_MARKER_PX.select,
        hidden,
      });
      this.vertices.set(key, m);
    }
    return m;
  }

  clear() {
    for (const m of this.faces.values()) m.dispose();
    this.faces.clear();
    for (const m of this.vertices.values()) m.dispose();
    this.vertices.clear();
  }
}

/** What a body's highlights draw over. */
export interface HighlightTarget {
  body: ViewBody;
  /** The body's face mesh: overlays share its position and normal buffers. */
  mesh: THREE.Mesh;
  /** The body's group (body space; placed by ViewBody.matrix). */
  group: THREE.Group;
  look: BodyLook;
  /** The body's own edges, outlined by a halo when the whole body is highlighted. */
  edges: EdgeObject;
  /** The body's vertices (./vertices), computed on first use: most bodies never show a vertex highlight. */
  vertices(): readonly BodyVertex[];
}

interface Lines {
  buf: SegmentBuffer;
  line: LineSegments2;
  halo: LineSegments2 | null;
  hidden: LineSegments2 | null;
}

interface StyleObjects {
  face: THREE.Mesh | null;
  index: THREE.BufferAttribute | null;
  outline: Lines | null;
  edges: Lines | null;
  /** Vertex markers, and their faint pass behind faces (selected-like styles). */
  vertices: { shown: VertexMarkers; hidden: VertexMarkers | null } | null;
}

export class BodyHighlights {
  private sets = new Map<HighlightStyle, StyleObjects>();
  private boundaries = new Map<Ref, { points: Float32Array; closed: boolean }[]>();
  private bodyHalo: LineSegments2 | null = null;
  /** Triangle t's corner k, whether the mesh is indexed (kernel) or not (creased normals). */
  private vertexOf: (t: number, k: number) => number;

  constructor(private t: HighlightTarget) {
    const idx = t.mesh.geometry.getIndex();
    // A creased mesh (no kernel normals) is not indexed: triangle t is vertices 3t..3t+2.
    this.vertexOf = idx ? (tri, k) => idx.getX(tri * 3 + k) : (tri, k) => tri * 3 + k;
  }

  /** The body's look changed (role, appearance) without its geometry changing. */
  retarget(t: HighlightTarget) {
    this.t = t;
  }

  /**
   * Shows the highlights `styles` gives this body's faces and edges, and a
   * halo under the body's own edges when `bodyStyle` highlights the whole
   * body (its edges are then drawn in the style's colour by the caller).
   */
  update(styles: ReadonlyMap<Ref, HighlightStyle>, bodyStyle: HighlightStyle | null, mats: HighlightMaterials) {
    const b = this.t.body;
    const faces = new Map<HighlightStyle, { start: number; count: number; ref: Ref }[]>();
    const edges = new Map<HighlightStyle, NonNullable<ViewBody["edges"]>>();
    const vertices = new Map<HighlightStyle, [number, number, number][]>();
    if (styles.size) {
      for (const f of b.faces ?? []) {
        const st = styles.get(f.ref);
        if (st) (faces.get(st) ?? (faces.set(st, []), faces.get(st)!)).push(f);
      }
      for (const e of b.edges ?? []) {
        const st = styles.get(e.ref);
        if (st) (edges.get(st) ?? (edges.set(st, []), edges.get(st)!)).push(e);
      }
      // Only a body asked about a vertex works out its vertices.
      let anyVertex = false;
      for (const r of styles.keys()) if (r.startsWith("vertex:") || r.includes("/vertex:")) anyVertex = true;
      if (anyVertex) {
        for (const v of this.t.vertices()) {
          const st = styles.get(v.ref);
          if (st) (vertices.get(st) ?? (vertices.set(st, []), vertices.get(st)!)).push(v.point);
        }
      }
    }
    for (const st of new Set<HighlightStyle>([...faces.keys(), ...edges.keys(), ...vertices.keys(), ...this.sets.keys()])) {
      const set = this.sets.get(st) ?? this.make(st);
      this.showFaces(st, set, faces.get(st) ?? [], mats);
      this.showEdges(st, set, edges.get(st) ?? [], mats);
      this.showVertices(st, set, vertices.get(st) ?? [], mats);
    }
    // The body's own edges carry the body highlight; a halo keeps them readable on any material.
    if (bodyStyle) {
      if (!this.bodyHalo) {
        this.bodyHalo = markOverlay(new LineSegments2(this.t.edges.geometry, mats.line(bodyStyle, 2.5, "halo")));
        this.bodyHalo.renderOrder = ORDER.bodyHalo;
        this.t.group.add(this.bodyHalo);
      }
      this.bodyHalo.geometry = this.t.edges.geometry;
      this.bodyHalo.material = mats.line(bodyStyle, (this.t.edges.material as LineMaterial).linewidth, "halo");
      this.bodyHalo.visible = this.t.edges.visible;
    } else if (this.bodyHalo) this.bodyHalo.visible = false;
  }

  /** Materials the highlights use now (the rest of the view's cache may be swept). */
  materials(into: Set<THREE.Material>) {
    for (const s of this.sets.values()) {
      if (s.face?.visible) into.add(s.face.material as THREE.Material);
      for (const l of [s.outline, s.edges]) {
        if (!l) continue;
        for (const o of [l.line, l.halo, l.hidden]) if (o?.visible) into.add(o.material);
      }
      if (s.vertices?.shown.points.visible) into.add(s.vertices.shown.points.material);
      if (s.vertices?.hidden?.points.visible) into.add(s.vertices.hidden.points.material);
    }
    if (this.bodyHalo?.visible) into.add(this.bodyHalo.material);
  }

  dispose() {
    for (const s of this.sets.values()) {
      // The overlay shares the body's vertex buffers: drop only its own index.
      if (s.face) {
        s.face.geometry.deleteAttribute("position");
        s.face.geometry.deleteAttribute("normal");
        s.face.geometry.dispose();
      }
      s.outline?.buf.dispose();
      s.edges?.buf.dispose();
      s.vertices?.shown.dispose();
      s.vertices?.hidden?.dispose();
    }
    this.sets.clear();
    this.boundaries.clear();
  }

  private make(st: HighlightStyle): StyleObjects {
    const set: StyleObjects = { face: null, index: null, outline: null, edges: null, vertices: null };
    this.sets.set(st, set);
    return set;
  }

  private showFaces(st: HighlightStyle, set: StyleObjects, faces: { start: number; count: number; ref: Ref }[], mats: HighlightMaterials) {
    const hl = HIGHLIGHT_LOOKS[st];
    if (!faces.length) {
      if (set.face) set.face.visible = false;
      if (set.outline) this.hideLines(set.outline);
      return;
    }
    // The overlay: the faces' triangles through an index written in place.
    if (!set.face) {
      const src = this.t.mesh.geometry;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", src.getAttribute("position"));
      const n = src.getAttribute("normal");
      if (n) g.setAttribute("normal", n);
      const tris = src.getIndex() ? src.getIndex()!.count : src.getAttribute("position").count;
      set.index = new THREE.BufferAttribute(new Uint32Array(tris), 1);
      g.setIndex(set.index);
      set.face = markOverlay(new THREE.Mesh(g, mats.face(this.t.look, st)));
      set.face.renderOrder = ORDER.face;
      this.t.group.add(set.face);
    }
    const arr = set.index!.array as Uint32Array;
    let n = 0;
    for (const f of faces) {
      // Face ranges index the kernel's triangle list (3 entries per triangle).
      const t0 = f.start / 3, tn = f.count / 3;
      for (let t = t0; t < t0 + tn; t++) for (let k = 0; k < 3; k++) arr[n++] = this.vertexOf(t, k);
    }
    set.index!.clearUpdateRanges();
    set.index!.addUpdateRange(0, n);
    set.index!.needsUpdate = true;
    set.face.geometry.setDrawRange(0, n);
    set.face.material = mats.face(this.t.look, st);
    set.face.visible = true;

    // The outline: each face's boundary, computed once per face.
    set.outline ??= this.makeLines(st, false);
    const buf = set.outline.buf;
    buf.begin();
    for (const f of faces) {
      let loops = this.boundaries.get(f.ref);
      if (!loops) this.boundaries.set(f.ref, (loops = triangleBoundary(this.t.body.positions, this.vertexOf, f.start / 3, f.count / 3)));
      for (const l of loops) buf.polyline(l.points, l.closed);
    }
    buf.commit();
    const kind = hl.outlineDashed ? "dashed" : "line";
    this.showLines(set.outline, mats.line(st, hl.outline, kind), hl.outlineDashed ? null : mats.line(st, hl.outline, "halo"), null);
  }

  private showEdges(st: HighlightStyle, set: StyleObjects, edges: NonNullable<ViewBody["edges"]>, mats: HighlightMaterials) {
    const hl = HIGHLIGHT_LOOKS[st];
    if (!edges.length) {
      if (set.edges) this.hideLines(set.edges);
      return;
    }
    set.edges ??= this.makeLines(st, hl.hiddenPass);
    const buf = set.edges.buf;
    buf.begin();
    for (const e of edges) buf.polyline(e.points);
    buf.commit();
    this.showLines(set.edges, mats.line(st, hl.edge, "line"), mats.line(st, hl.edge, "halo"), hl.hiddenPass ? mats.line(st, hl.edge, "hidden") : null);
  }

  private showVertices(st: HighlightStyle, set: StyleObjects, points: [number, number, number][], mats: HighlightMaterials) {
    if (!points.length) {
      set.vertices?.shown.hide();
      set.vertices?.hidden?.hide();
      return;
    }
    const hiddenPass = HIGHLIGHT_LOOKS[st].hiddenPass;
    if (!set.vertices) {
      const shown = new VertexMarkers(mats.vertex(st, false), ORDER.vertex);
      const hidden = hiddenPass ? new VertexMarkers(mats.vertex(st, true), ORDER.hidden) : null;
      this.t.group.add(shown.points);
      if (hidden) this.t.group.add(hidden.points);
      set.vertices = { shown, hidden };
    }
    set.vertices.shown.show(points, mats.vertex(st, false));
    set.vertices.hidden?.show(points, mats.vertex(st, true));
  }

  private makeLines(st: HighlightStyle, hidden: boolean): Lines {
    const buf = new SegmentBuffer();
    const mk = (order: number) => {
      const o = markOverlay(new LineSegments2(buf.geometry));
      o.renderOrder = order;
      this.t.group.add(o);
      return o;
    };
    void st;
    return { buf, line: mk(ORDER.line), halo: mk(ORDER.halo), hidden: hidden ? mk(ORDER.hidden) : null };
  }

  private showLines(l: Lines, line: LineMaterial, halo: LineMaterial | null, hidden: LineMaterial | null) {
    const any = l.buf.count > 0;
    l.line.material = line;
    l.line.visible = any;
    if (l.halo) {
      if (halo) l.halo.material = halo;
      l.halo.visible = any && !!halo;
    }
    if (l.hidden) {
      if (hidden) l.hidden.material = hidden;
      l.hidden.visible = any && !!hidden;
    }
  }

  private hideLines(l: Lines) {
    l.line.visible = false;
    if (l.halo) l.halo.visible = false;
    if (l.hidden) l.hidden.visible = false;
  }
}
