/**
 * Shared pieces of the sign-in stage's scenes: the build-and-dissolve
 * timeline every object follows, its materials, geometry helpers, and labels
 * that fade with the scene.
 *
 * Every scene arrives the same way, so the slideshow reads as one system: the
 * parts appear exploded as construction wireframe, assemble, take on metal,
 * get their labels, then run. Leaving reverses it: the metal goes, the wire
 * flares, then fades.
 */
import { Html, Line } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { type ComponentRef, createContext, type MutableRefObject, type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { StageBus } from "../stage";
import { sceneColor } from "../palette";

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
export const smooth = (x: number) => x * x * (3 - 2 * x);
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** 0 before `from`, 1 after `to`, smooth between. */
export const span = (x: number, from: number, to: number) => smooth(clamp01((x - from) / (to - from)));

/** Where the camera wants to be while a scene is the current one. Scenes write it every frame. */
export interface Frame {
  /** World height to fit into the slot. */
  size: number;
  /** World width to fit as well, for long objects (0: height only). */
  width: number;
  /** Direction from the target toward the camera (any length). */
  dir: THREE.Vector3;
  /** What the camera looks at. */
  target: THREE.Vector3;
  /** The scene's accent light: one light the stage moves and recolours, never adds (a new light recompiles every shader). */
  accent: THREE.Color;
  accentAt: THREE.Vector3;
  accentPower: number;
}

/** The look every scene starts from; a scene sets only what it changes. */
export function resetFrame(f: Frame): Frame {
  f.size = 170;
  f.width = 0;
  f.dir.set(0.18, 0.26, 1);
  f.target.set(0, 0, 0);
  f.accent.set(sceneColor("--auth-3d-cyan"));
  f.accentAt.set(140, -60, -120);
  f.accentPower = 60000;
  return f;
}

/** A scene's life on stage, kept by the director and read every frame. */
export interface Life {
  /** Stage clock (s) when the scene came on. */
  born: number;
  /** Stage clock when it started to leave, or null while it stays. */
  leaving: number | null;
  /** The page's first scene takes its time; later ones build faster. */
  intro: boolean;
}

/** Everything the director hands a scene. */
export interface Cue {
  life: Life;
  /** The stage clock: seconds of rendered frames, capped per frame, so a stall pauses it. */
  clock: { now: number };
  frame: Frame;
  still: boolean;
  lite: boolean;
  bus: StageBus;
}

/** Seconds a leaving scene takes to dissolve. */
export const EXIT_SECONDS = 1.1;

interface Beats {
  appear: number;
  assemble: number;
  assembleFor: number;
  solid: number;
  solidFor: number;
  annotate: number;
}
const INTRO: Beats = { appear: 0.5, assemble: 1.5, assembleFor: 2.1, solid: 3.1, solidFor: 1.1, annotate: 3.9 };
// A slide that follows another waits a moment, so the camera is on its way to the new view before anything draws.
const QUICK: Beats = { appear: 0.3, assemble: 0.75, assembleFor: 1.7, solid: 2.05, solidFor: 0.8, annotate: 2.65 };

/** Where a scene is in its timeline, read once per frame. */
export interface Moment {
  /** Seconds since the scene came on (large when still). */
  t: number;
  beats: Beats;
  /** 0–1 assembly progress for a part that starts `delay` s after the others. */
  stage: (delay: number) => number;
  /** 0–1: the wire has drawn in. */
  wire: number;
  /** 0–1: the metal has come in, and gone again as the scene leaves. */
  solid: number;
  /** 0–1: the labels' ink. */
  ink: number;
  /** 0 while staying, rising to 1 as the scene dissolves. */
  exit: number;
  /** The scene is the current one (not leaving). */
  current: boolean;
}

export function moment(cue: Cue, extraHold = 0): Moment {
  const { life, clock, still } = cue;
  const beats = life.intro ? INTRO : QUICK;
  const t = still ? 60 : clock.now - life.born;
  const exit = life.leaving == null ? 0 : clamp01((clock.now - life.leaving) / EXIT_SECONDS);
  const stage = (delay: number) => easeInOut(clamp01((t - beats.assemble - extraHold - delay) / beats.assembleFor));
  const wire = clamp01((t - beats.appear) / 0.8);
  const solidIn = clamp01((t - beats.solid - extraHold) / beats.solidFor);
  const solid = solidIn * (1 - clamp01(exit / 0.5));
  const ink = clamp01((t - beats.annotate - extraHold) / 0.7) * (1 - clamp01(exit / 0.3));
  return { t, beats, stage, wire, solid, ink, exit, current: life.leaving == null };
}

/** The palette: grey housings, bright steel, the brand's blue anodising, dark polymer, cyan construction wire. */
export interface Materials {
  housing: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  anodised: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  wire: THREE.LineBasicMaterial;
}

export function makeMaterials(): Materials {
  const metal = (color: string, metalness: number, roughness: number) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness, transparent: true, opacity: 0, envMapIntensity: 1.7 });
  return {
    housing: metal(sceneColor("--auth-3d-housing"), 0.85, 0.36),
    steel: metal(sceneColor("--auth-3d-steel"), 0.95, 0.2),
    anodised: metal(sceneColor("--auth-3d-anodised"), 0.65, 0.28),
    dark: metal(sceneColor("--auth-3d-dark"), 0.5, 0.55),
    wire: new THREE.LineBasicMaterial({ color: sceneColor("--auth-3d-sketch"), transparent: true, opacity: 0, depthWrite: false }),
  };
}

/**
 * Wire bright while the part is construction geometry, settling behind the
 * metal; as the scene leaves the metal goes first and the wire flares, then fades.
 * `ceiling` caps the metal's opacity (an x-ray housing stays see-through).
 */
export function fade(m: Materials, at: Moment, extra: THREE.Material[] = []): void {
  const out = 1 - smooth(clamp01((at.exit - 0.1) / 0.6));
  const flare = Math.sin(Math.PI * clamp01(at.exit / 0.45)) * 0.3;
  m.wire.opacity = at.wire * (0.95 - 0.7 * at.solid + flare) * out;
  for (const mat of [m.housing, m.steel, m.anodised, m.dark, ...extra]) setOpacity(mat, at.solid * ((mat.userData.ceiling as number | undefined) ?? 1));
}

/** Opacity with the depth-write switch that keeps an opaque part from sorting against itself. */
export function setOpacity(mat: THREE.Material, opacity: number): void {
  mat.opacity = opacity;
  const opaque = opacity >= 1;
  if (mat.depthWrite !== opaque || mat.transparent === opaque) {
    mat.depthWrite = opaque;
    mat.transparent = !opaque;
    mat.needsUpdate = true;
  }
}

/** Frees everything GPU-side a built object holds when the scene unmounts. */
function dispose(v: unknown, seen = new Set<unknown>()): void {
  if (!v || typeof v !== "object" || seen.has(v)) return;
  seen.add(v);
  if (v instanceof THREE.BufferGeometry || v instanceof THREE.Material || v instanceof THREE.Texture) return v.dispose();
  if (Array.isArray(v)) for (const x of v) dispose(x, seen);
  else if (Object.getPrototypeOf(v) === Object.prototype) for (const x of Object.values(v)) dispose(x, seen);
}

/**
 * Builds a scene's geometry and materials once, and disposes them on unmount.
 * Under StrictMode the cleanup runs once early; three re-uploads a disposed
 * geometry or material the next time it draws, so that costs nothing visible.
 */
export function useBuilt<T>(build: () => T): T {
  const value = useMemo(build, []);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    // A scene's code arrives lazily; drawn on demand, nothing else would ask for its first frames.
    invalidate(SETTLE_FRAMES);
    return () => dispose(value);
  }, [value, invalidate]);
  return value;
}

/** Frames to draw after a change when the stage is drawn on demand (reduced motion). */
export const SETTLE_FRAMES = 4;

// ----------------------------------------------------------------- geometry

export type P2 = readonly [number, number];
export const v2 = (pts: readonly P2[]) => pts.map(([x, y]) => new THREE.Vector2(x, y));
export const circlePath = (r: number, x = 0, y = 0) => new THREE.Path().absarc(x, y, r, 0, Math.PI * 2, true);
export const circleShape = (r: number, x = 0, y = 0) => new THREE.Shape().absarc(x, y, r, 0, Math.PI * 2, false);

export function roundedRect(w: number, h: number, r: number, cx = 0, cy = 0, PathType: typeof THREE.Shape | typeof THREE.Path = THREE.Shape): THREE.Path {
  const p = new PathType();
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  p.moveTo(x0 + r, y0);
  p.lineTo(x0 + w - r, y0);
  p.absarc(x0 + w - r, y0 + r, r, -Math.PI / 2, 0, false);
  p.lineTo(x0 + w, y0 + h - r);
  p.absarc(x0 + w - r, y0 + h - r, r, 0, Math.PI / 2, false);
  p.lineTo(x0 + r, y0 + h);
  p.absarc(x0 + r, y0 + h - r, r, Math.PI / 2, Math.PI, false);
  p.lineTo(x0, y0 + r);
  p.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, false);
  return p;
}

/** Extrudes an outline (with holes) to `depth` along z, centred on z = 0, with a small bevel that catches the light. */
export function extrude(outer: THREE.Shape, holes: THREE.Path[], depth: number, bevel = 0.35): THREE.BufferGeometry {
  outer.holes.push(...holes);
  const g = new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.6, bevelSegments: 1, curveSegments: 32 });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

/** A cylinder along z from z0 to z0 + length. */
export function cylinderZ(r: number, length: number, z0: number, segments = 40): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, length, segments, 1);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, z0 + length / 2);
  return g;
}

/** A turned part: (radius, z) points revolved about the z axis. */
export function latheZ(profile: readonly P2[], segments = 48, phiStart = 0, phiLength = Math.PI * 2): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(v2(profile), segments, phiStart, phiLength);
  // Lathe turns about +y; this maps its y to z.
  g.rotateX(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

export const edges = (g: THREE.BufferGeometry, angle = 24) => new THREE.EdgesGeometry(g, angle);

/**
 * One geometry from several, disposing the pieces. Extrusions come without an
 * index and primitives with one, and three refuses to merge the two (it
 * returns null), so a mixed list is de-indexed first.
 */
export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const mixed = parts.some((g) => g.index) && parts.some((g) => !g.index);
  const ready = mixed ? parts.map((g) => (g.index ? g.toNonIndexed() : g)) : parts;
  // Every piece the same attributes: an extrusion's uv and a primitive's agree, but drop anything else.
  const names = Object.keys(ready[0].attributes);
  for (const g of ready) for (const n of Object.keys(g.attributes)) if (!names.includes(n)) g.deleteAttribute(n);
  const merged = mergeGeometries(ready);
  for (const g of new Set([...parts, ...ready])) g.dispose();
  if (!merged) throw new Error("merge: the parts' attributes differ");
  return merged;
}

/** A part's metal and its construction wire, which the timeline cross-fades. */
export function Part({ geometry, edges: es, material, wire }: { geometry: THREE.BufferGeometry | THREE.BufferGeometry[]; edges?: THREE.BufferGeometry | THREE.BufferGeometry[]; material: THREE.Material; wire: THREE.Material }) {
  const gs = Array.isArray(geometry) ? geometry : [geometry];
  const ls = es == null ? [] : Array.isArray(es) ? es : [es];
  return (
    <>
      {gs.map((g, i) => (
        <mesh key={`m${i}`} geometry={g} material={material} />
      ))}
      {ls.map((e, i) => (
        <lineSegments key={`e${i}`} geometry={e} material={wire} />
      ))}
    </>
  );
}

// ----------------------------------------------------------------- labels

/**
 * Where labels go: the fixed stage. drei's <Html> would otherwise attach them
 * to the canvas's event source, the page's scroll container, and they would
 * scroll away from the object they label.
 */
export const LabelLayer = createContext<RefObject<HTMLElement | null> | null>(null);

/** Props that put an <Html> on the label layer. */
export function useLabelPortal(): { portal?: MutableRefObject<HTMLElement> } {
  const layer = useContext(LabelLayer);
  return layer ? { portal: layer as MutableRefObject<HTMLElement> } : {};
}

/** The labels' ink: a number the scene sets each frame, so they fade with it. */
const Ink = createContext<{ current: number }>({ current: 1 });

export function Annotations({ ink, children }: { ink: { current: number }; children: ReactNode }) {
  return <Ink.Provider value={ink}>{children}</Ink.Provider>;
}

export type V3 = [number, number, number];

/** A dimension, leader or construction line, in cyan. */
export function Dim({ points, opacity = 0.9, color = sceneColor("--auth-3d-sketch"), dashed = false }: { points: V3[]; opacity?: number; color?: string; dashed?: boolean }) {
  const ink = useContext(Ink);
  const line = useRef<ComponentRef<typeof Line>>(null);
  const last = useRef(-1);
  useFrame(() => {
    const o = opacity * ink.current;
    if (line.current && o !== last.current) {
      line.current.material.opacity = o;
      last.current = o;
    }
  });
  return <Line ref={line} points={points} color={color} lineWidth={1} transparent opacity={0} depthWrite={false} dashed={dashed} dashSize={6} gapSize={3} />;
}

/** Dimension text, set like a drawing's: DOM text in the app's font, so nothing is fetched. */
export function Label({ position, children, tone, text }: { position: V3; children?: ReactNode; tone?: "add" | "remove" | "quiet" | "mark"; /** Live text the scene rewrites each frame. */ text?: { current: string } }) {
  const ink = useContext(Ink);
  const portal = useLabelPortal();
  const el = useRef<HTMLSpanElement>(null);
  const last = useRef(-1);
  useFrame(() => {
    const o = Math.round(ink.current * 100) / 100;
    if (el.current && o !== last.current) {
      el.current.style.opacity = String(o);
      last.current = o;
    }
    if (el.current && text && el.current.textContent !== text.current) el.current.textContent = text.current;
  });
  return (
    <Html {...portal} position={position} center zIndexRange={[2, 0]} className={tone ? `sh-auth-anno is-${tone}` : "sh-auth-anno"}>
      <span ref={(node) => inkNow(node, ink, el)} style={{ opacity: 0 }}>
        {children ?? text?.current}
      </span>
    </Html>
  );
}

/**
 * Gives a label element its ink the moment it mounts. drei mounts <Html>
 * content in a React root of its own, after the frame that added it; a scene
 * drawn on demand (reduced motion) may draw no further frame to fade it in.
 */
export function inkNow(node: HTMLElement | null, ink: { current: number }, into: { current: HTMLElement | null }): void {
  into.current = node;
  if (node) node.style.opacity = String(Math.round(ink.current * 100) / 100);
}
