/**
 * R7-G: canvases and decals in the Component view. A canvas is a textured
 * quad on its plane, drawn under sketches; a decal is the picked faces'
 * triangles again, textured by projection along its frame's normal. Neither
 * is ever picked (Fusion's canvas is "selectable" only when you edit it).
 *
 * While its dialog is open a canvas has handles, as Fusion's canvas does:
 * drag the middle to move it, the corner to scale it, the knob to turn it.
 * Calibrate's points are picked on the image here. Loaded lazily.
 */
import { phrase } from "../i18n";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import * as THREE from "three";
import { imageToPlane, placementOf, planeToImage, traceGray, traceShapes, type ImagePlacement } from "@graphicad/ai-core";
import { Button, toast } from "../ui";
import { runCommand } from "../ui/commands/registry";
import type { Feature, ParamValue } from "../doc/types";
import type { OverlayContext, ViewBody } from "../viewport/types";
import type { Frame } from "../partstudio/sketch/sketchModel";
import { PRINCIPAL_PLANES } from "../partstudio/sketch/sketchModel";
import { fileBlob, renderImage } from "./images";
import { viewportPalette } from "../viewport/theme";
import { mediaMode, onMediaMode, setMediaMode, type MediaMode } from "./mode";
import "./media.css";

type XY = [number, number];

export interface MediaItem {
  feature: Feature;
  /** From the rebuild (`data.frame`); principal planes need none. */
  frame?: Frame | null;
  /** Decal: the faces it is on. */
  faces?: string[];
}

interface Props {
  overlay: OverlayContext;
  docId: string;
  items: MediaItem[];
  bodies: readonly ViewBody[];
  /** The canvas whose dialog is open: it gets handles. */
  editing: string | null;
  readOnly: boolean;
  onParams(values: Record<string, ParamValue>): void;
}

const v3 = (a: readonly number[]) => new THREE.Vector3(a[0], a[1], a[2]);

function frameOf(it: MediaItem): Frame | null {
  if (it.frame) return it.frame;
  const plane = it.feature.params.plane;
  const ref = plane?.t === "refs" ? plane.v[0] ?? "plane:top" : "plane:top";
  return PRINCIPAL_PLANES[ref] ?? null;
}

const textures = new Map<string, Promise<THREE.Texture>>();
/** Textures already loaded, read synchronously when the meshes are rebuilt. */
const resolved = new Map<string, THREE.Texture>();

/** The display copy as a texture with a one-pixel transparent border, so a decal's projection ends cleanly. */
function texture(docId: string, hash: string): Promise<THREE.Texture> {
  const key = `${docId}/${hash}`;
  let t = textures.get(key);
  if (!t) {
    t = fileBlob(docId, hash).then(async (b) => {
      const bm = await createImageBitmap(b);
      const c = document.createElement("canvas");
      c.width = bm.width + 2;
      c.height = bm.height + 2;
      c.getContext("2d")!.drawImage(bm, 1, 1);
      bm.close();
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    });
    t.catch(() => textures.delete(key));
    textures.set(key, t);
  }
  return t;
}

/** Plane matrix: plane x, y → world. */
function planeMatrix(f: Frame): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeBasis(v3(f.x), v3(f.y), v3(f.n));
  m.setPosition(v3(f.origin));
  return m;
}

/** UV of a plane point on the padded texture. */
function uvAt(p: ImagePlacement, x: number, y: number): XY {
  const [u, v] = planeToImage(p, x, y);
  return [(u + 1) / (p.px.width + 2), 1 - (v + 1) / (p.px.height + 2)];
}

function canvasMesh(p: ImagePlacement, f: Frame, tex: THREE.Texture | null): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  const corners = [imageToPlane(p, 0, 0), imageToPlane(p, p.px.width, 0), imageToPlane(p, p.px.width, p.px.height), imageToPlane(p, 0, p.px.height)];
  g.setAttribute("position", new THREE.Float32BufferAttribute(corners.flatMap(([x, y]) => [x, y, 0]), 3));
  const s = (u: number, v: number): XY => [(u + 1) / (p.px.width + 2), 1 - (v + 1) / (p.px.height + 2)];
  g.setAttribute("uv", new THREE.Float32BufferAttribute([...s(0, 0), ...s(p.px.width, 0), ...s(p.px.width, p.px.height), ...s(0, p.px.height)], 2));
  g.setIndex([0, 3, 2, 0, 2, 1]);
  const mat = new THREE.MeshBasicMaterial({ map: tex, color: tex ? new THREE.Color(1, 1, 1) : palette().tone("--part-default").color, transparent: true, opacity: tex ? p.opacity : p.opacity * 0.4, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const mesh = new THREE.Mesh(g, mat);
  mesh.applyMatrix4(planeMatrix(f));
  // Under sketches and over nothing else: a reference, not geometry.
  mesh.renderOrder = -1;
  return mesh;
}

function decalMesh(p: ImagePlacement, f: Frame, faces: string[], bodies: readonly ViewBody[], tex: THREE.Texture): THREE.Mesh | null {
  const want = new Set(faces.flatMap((r) => [r, r.replace(/^face:/, "")]));
  const pos: number[] = [];
  const uv: number[] = [];
  const o = v3(f.origin);
  const fx = v3(f.x);
  const fy = v3(f.y);
  const fn = v3(f.n);
  const q = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  for (const b of bodies) {
    const m = b.matrix ? new THREE.Matrix4().fromArray(b.matrix) : null;
    for (const face of b.faces ?? []) {
      if (!want.has(face.ref) && !want.has(face.ref.replace(/^face:/, ""))) continue;
      for (let i = face.start; i + 2 < face.start + face.count && i + 2 < b.indices.length; i += 3) {
        const tri = [b.indices[i], b.indices[i + 1], b.indices[i + 2]].map((k) => {
          const w = new THREE.Vector3(b.positions[k * 3], b.positions[k * 3 + 1], b.positions[k * 3 + 2]);
          return m ? w.applyMatrix4(m) : w;
        });
        // Projection: faces turned away from the decal's direction are left bare.
        nrm.subVectors(tri[1], tri[0]).cross(q.subVectors(tri[2], tri[0]));
        if (nrm.dot(fn) <= 0) continue;
        for (const w of tri) {
          q.subVectors(w, o);
          pos.push(w.x, w.y, w.z);
          uv.push(...uvAt(p, q.dot(fx), q.dot(fy)));
        }
      }
    }
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: p.opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return new THREE.Mesh(g, mat);
}

const noRaycast = () => undefined;
const palette = () => viewportPalette(document.documentElement.dataset.theme === "light" ? "light" : "dark");

export default function MediaLayer(p: Props) {
  const group = useRef<THREE.Group | null>(null);
  const [tick, setTick] = useState(0);
  const [mode, setMode] = useState<MediaMode>(mediaMode);
  const [drag, setDrag] = useState<{ kind: "move" | "scale" | "rotate"; feature: string; start: XY; base: ImagePlacement; now: ImagePlacement } | null>(null);
  useEffect(() => onMediaMode(setMode), []);
  useEffect(() => p.overlay.onCameraChange(() => setTick((t) => t + 1)), [p.overlay]);

  useEffect(() => {
    const g = new THREE.Group();
    g.name = "r7-media";
    p.overlay.scene.add(g);
    group.current = g;
    return () => {
      p.overlay.scene.remove(g);
      g.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      p.overlay.render();
    };
  }, [p.overlay]);

  const placementFor = (f: Feature): ImagePlacement | null => (drag && drag.feature === f.id ? drag.now : placementOf(f.params));

  // Rebuild the meshes when anything they show changes.
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    const g = group.current;
    if (!g) return;
    for (const c of [...g.children]) {
      g.remove(c);
      if (c instanceof THREE.Mesh || c instanceof THREE.Line) {
        c.geometry.dispose();
        (c.material as THREE.Material).dispose();
      }
    }
    for (const it of p.items) {
      const pl = placementFor(it.feature);
      const f = frameOf(it);
      const hash = it.feature.params.display?.t === "text" && it.feature.params.display.v ? it.feature.params.display.v : it.feature.params.image?.t === "text" ? it.feature.params.image.v : "";
      if (!pl || !f || !hash) continue;
      const key = `${p.docId}/${hash}`;
      const tex = resolved.get(key) ?? null;
      if (!tex) void texture(p.docId, hash).then((t) => { resolved.set(key, t); setLoaded((n) => n + 1); }, () => undefined);
      const mesh = it.feature.kind === "decal" ? (tex ? decalMesh(pl, f, it.faces ?? [], p.bodies, tex) : null) : canvasMesh(pl, f, tex);
      if (!mesh) continue;
      mesh.raycast = noRaycast;
      mesh.userData.feature = it.feature.id;
      g.add(mesh);
      if (mode.trace?.feature === it.feature.id) {
        for (const loop of mode.trace.loops) {
          const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(loop.map(([x, y]) => new THREE.Vector3(x, y, 0.02))), new THREE.LineBasicMaterial({ color: palette().tone("--sk-guide").color, depthTest: false }));
          line.applyMatrix4(planeMatrix(f));
          line.renderOrder = 10;
          line.raycast = noRaycast;
          g.add(line);
        }
      }
    }
    p.overlay.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.items, p.bodies, p.docId, drag, mode, loaded, p.overlay]);

  // ------------------------------------------------------------- trace
  const req = mode.traceRequest;
  useEffect(() => {
    if (!req) return;
    const it = p.items.find((x) => x.feature.id === req.feature && x.feature.kind === "canvas");
    const pl0 = it ? placementOf(it.feature.params) : null;
    const hash = it?.feature.params.image?.t === "text" ? it.feature.params.image.v : "";
    if (!it || !pl0 || !hash) {
      setMediaMode((m) => ({ ...m, traceRequest: undefined }));
      return;
    }
    let live = true;
    void renderImage(p.docId, hash, { edge: 800, format: "gray" }).then((img) => {
      if (!live) return;
      const sx = pl0.px.width / img.width;
      const sy = pl0.px.height / img.height;
      const { loops } = traceGray({ width: img.width, height: img.height, data: img.data as Uint8Array }, { invert: !!req.invert, maxLoops: 20 });
      const toPlane = (u: number, v: number) => imageToPlane(pl0, u * sx, v * sy);
      const entities = traceShapes(loops, toPlane, (pl0.width / pl0.px.width) * sx);
      setMediaMode((m) => ({
        ...m,
        traceRequest: undefined,
        trace: { feature: it.feature.id, invert: !!req.invert, circles: loops.filter((l) => l.circle).length, entities, loops: loops.map((l) => (l.circle ? circlePoints(toPlane(...l.circle.center), l.circle.radius * (pl0.width / pl0.px.width) * sx) : l.points.map(([u, v]) => toPlane(u, v)))) },
      }));
    }, (e: unknown) => {
      setMediaMode((m) => ({ ...m, traceRequest: undefined }));
      toast({ tone: "danger", title: "Trace failed", description: e instanceof Error ? e.message : String(e) });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  const traced = mode.trace && p.items.find((x) => x.feature.id === mode.trace!.feature);
  const insertTrace = () => {
    const t = mode.trace;
    if (!t || !traced) return;
    const plane = traced.feature.params.plane?.t === "refs" ? traced.feature.params.plane.v[0] ?? "plane:top" : "plane:top";
    setMediaMode((m) => ({ ...m, trace: undefined }));
    runCommand("feature.sketch", { params: { plane: [plane], geometry: sketchGeometry(t.entities) }, name: "Traced outline" });
  };
  const traceCard = mode.trace && traced && (
    <div className="r7-trace-card" role="dialog" aria-label={phrase("Traced outlines")}>
      <p className="r7-media-note">
        {mode.trace.loops.length} outline{mode.trace.loops.length === 1 ? "" : "s"} found{mode.trace.circles ? `, ${mode.trace.circles} of them circles` : ""}. Insert them as a sketch to edit and constrain.
      </p>
      <div className="r7-media-actions">
        <Button size="sm" variant="primary" onClick={insertTrace} disabled={p.readOnly} disabledReason="You can view this document but not change it">{phrase("Insert as sketch")}</Button>
        <Button size="sm" variant="secondary" onClick={() => setMediaMode((m) => ({ ...m, trace: undefined, traceRequest: { feature: m.trace!.feature, invert: !m.trace!.invert } }))}>
          {mode.trace.invert ? "Trace dark shapes" : "Trace light shapes"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setMediaMode((m) => ({ ...m, trace: undefined }))}>{phrase("Dismiss")}</Button>
      </div>
    </div>
  );

  // ------------------------------------------------------------- handles
  const editing = p.items.find((it) => it.feature.id === p.editing && it.feature.kind === "canvas");
  const pl = editing ? placementFor(editing.feature) : null;
  const frame = editing ? frameOf(editing) : null;

  /** The pointer's point on the canvas plane, in plane coordinates. */
  const planePoint = (e: { clientX: number; clientY: number }): XY | null => {
    if (!frame) return null;
    const r = p.overlay.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, p.overlay.camera() as THREE.PerspectiveCamera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(v3(frame.n), v3(frame.origin));
    const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return null;
    hit.sub(v3(frame.origin));
    return [hit.dot(v3(frame.x)), hit.dot(v3(frame.y))];
  };
  const toScreen = (xy: XY) => {
    if (!frame) return null;
    const w = v3(frame.origin).addScaledVector(v3(frame.x), xy[0]).addScaledVector(v3(frame.y), xy[1]);
    const s = p.overlay.project([w.x, w.y, w.z]);
    return s.visible ? s : null;
  };

  const calibrating = editing && mode.calibrate?.feature === editing.feature.id && mode.calibrate.points.length < 2;
  useEffect(() => {
    if (!calibrating || !pl) return;
    const dom = p.overlay.dom;
    const onClick = (e: MouseEvent) => {
      const xy = planePoint(e);
      if (!xy) return;
      const [u, v] = planeToImage(pl, xy[0], xy[1]);
      if (u < 0 || v < 0 || u > pl.px.width || v > pl.px.height) return;
      e.stopPropagation();
      e.preventDefault();
      setMediaMode((m) => (m.calibrate ? { ...m, calibrate: { ...m.calibrate, points: [...m.calibrate.points, [u, v]] } } : m));
    };
    dom.addEventListener("click", onClick, true);
    dom.classList.add("r7-picking");
    return () => {
      dom.removeEventListener("click", onClick, true);
      dom.classList.remove("r7-picking");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calibrating, pl, p.overlay]);

  void tick;
  if (!editing || !pl || !frame || p.readOnly) return traceCard || null;

  const start = (kind: "move" | "scale" | "rotate") => (e: ReactPointerEvent<HTMLButtonElement>) => {
    const at = planePoint(e);
    if (!at) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ kind, feature: editing.feature.id, start: at, base: pl, now: pl });
  };
  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const at = planePoint(e);
    if (!at) return;
    const b = drag.base;
    let now = b;
    if (drag.kind === "move") now = { ...b, x: b.x + at[0] - drag.start[0], y: b.y + at[1] - drag.start[1] };
    else if (drag.kind === "scale") {
      const k = Math.hypot(at[0] - b.x, at[1] - b.y) / Math.max(1e-9, Math.hypot(drag.start[0] - b.x, drag.start[1] - b.y));
      now = { ...b, width: b.width * k, height: b.height * k };
    } else {
      const a0 = Math.atan2(drag.start[1] - b.y, drag.start[0] - b.x);
      const a1 = Math.atan2(at[1] - b.y, at[0] - b.x);
      let deg = b.rotation + ((a1 - a0) * 180) / Math.PI;
      // Shift-free snapping to whole degrees keeps typed values tidy.
      deg = Math.round(((deg % 360) + 540) % 360 - 180);
      now = { ...b, rotation: deg };
    }
    setDrag({ ...drag, now });
  };
  const end = () => {
    if (!drag) return;
    const n = drag.now;
    const r = (x: number) => Math.round(x * 1000) / 1000;
    const out: Record<string, ParamValue> = drag.kind === "move" ? { x: { t: "expr", v: `${r(n.x)} mm` }, y: { t: "expr", v: `${r(n.y)} mm` } } : drag.kind === "scale" ? { width: { t: "expr", v: `${r(n.width)} mm` } } : { rotation: { t: "expr", v: `${n.rotation} deg` } };
    setDrag(null);
    p.onParams(out);
  };

  const centre = toScreen([pl.x, pl.y]);
  const corner = toScreen(imageToPlane(pl, pl.px.width, 0));
  const top = imageToPlane(pl, pl.px.width / 2, 0);
  const a = (pl.rotation * Math.PI) / 180;
  const knob = toScreen([top[0] - Math.sin(a) * pl.height * 0.15, top[1] + Math.cos(a) * pl.height * 0.15]);
  const handle = (kind: "move" | "scale" | "rotate", at: { x: number; y: number } | null, label: string) =>
    at && (
      <button
        key={kind}
        type="button"
        className={`r7-handle r7-handle--${kind}`}
        style={{ left: at.x, top: at.y }}
        aria-label={label}
        title={label}
        onPointerDown={start(kind)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={() => setDrag(null)}
      />
    );
  return (
    <div className="r7-handles" aria-label={phrase("Canvas handles")}>
      {handle("move", centre, "Move the canvas (drag)")}
      {handle("scale", corner, "Scale the canvas (drag)")}
      {handle("rotate", knob, "Rotate the canvas (drag)")}
      {calibrating && <p className="r7-pick-hint" role="status">{phrase("Click point")} {(mode.calibrate?.points.length ?? 0) + 1} of 2 on the image</p>}
      {traceCard}
    </div>
  );
}


function circlePoints(c: XY, r: number): XY[] {
  return Array.from({ length: 48 }, (_, i) => [c[0] + r * Math.cos((i / 48) * 2 * Math.PI), c[1] + r * Math.sin((i / 48) * 2 * Math.PI)] as XY);
}

/** create_sketch shapes (circles, closed polylines) as the sketcher's own geometry. */
export function sketchGeometry(entities: readonly Record<string, unknown>[]) {
  const points: { id: string; x: number; y: number }[] = [];
  const out: Record<string, unknown>[] = [];
  let n = 0;
  const pt = (xy: XY) => {
    const id = `p${++n}`;
    points.push({ id, x: xy[0], y: xy[1] });
    return id;
  };
  for (const e of entities) {
    if (e.type === "circle") {
      out.push({ type: "circle", id: `${e.id}`, center: pt(e.center as XY), r: Number(e.diameter) / 2 });
      continue;
    }
    const ids = (e.points as XY[]).map(pt);
    ids.forEach((a, i) => out.push({ type: "line", id: `${e.id}_${i + 1}`, p1: a, p2: ids[(i + 1) % ids.length] }));
  }
  return { points, entities: out, constraints: [] };
}
