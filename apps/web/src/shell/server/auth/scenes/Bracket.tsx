/**
 * The story's part: a pillow block (bracket.ts) that the reader's scroll
 * builds, measures and branches. Nothing here runs on a timer except the
 * entrance and exit: every change is a function of how far the page has
 * scrolled (StageBus.chapters, smoothed), so scrolling back undoes it.
 *
 * 01 The part builds feature by feature, each new one in the preview blue
 *    until it is done: sketch, extrude, housing, bore, hole pattern, ribs.
 * 02 Dimensions, the bore's fit, the hole pattern, a section through the bore
 *    and the centre of mass appear in turn.
 * 03 Two collaborators: a slot cut on a branch (shown as removed material), a
 *    grease nipple added on main (added material), then the merge.
 * The closing section turns the merged part slowly on its own.
 */
import { phrase } from "../../../../i18n";
import { Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { type ReactNode, useRef, useState } from "react";
import * as THREE from "three";
import {
  arc,
  BASE,
  baseOutline,
  boreOutline,
  BORE,
  holeCentres,
  HOLES,
  housingOutline,
  HOUSING_RADIUS,
  HOUSING_WIDTH,
  massProperties,
  NIPPLE,
  type Point,
  pocketOutline,
  POCKET,
  ribOutline,
  RIB,
  SHAFT_HEIGHT,
} from "../bracket";
import { at, SLOT_KG } from "../storyData";
import { Annotations, clamp01, type Cue, Dim, edges, Label, lerp, makeMaterials, moment, resetFrame, setOpacity, smooth, span, inkNow, useBuilt, useLabelPortal, v2, type V3, merge } from "./kit";
import { sceneColor } from "../palette";

const FLOOR = -96;
const T = BASE.thickness;
const L = BASE.length;
const W = BASE.width;
const H = SHAFT_HEIGHT + HOUSING_RADIUS;
const FRONT = HOUSING_WIDTH / 2;
const COM = massProperties("v1").com;

/** An outline in plan (x, z), extruded up from y = 0. */
function plan(pts: Point[], holes: Point[][], height: number): THREE.BufferGeometry {
  const s = new THREE.Shape(v2(pts));
  for (const h of holes) s.holes.push(new THREE.Path(v2(h)));
  const g = new THREE.ExtrudeGeometry(s, { depth: height, bevelEnabled: false, curveSegments: 24 });
  // Extrusion runs along z; laid down, it rises along y from 0, and the plan's y becomes −z (the outlines are symmetric).
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

/** An outline in the front plane (x, y), extruded along z, centred. */
function front(pts: Point[], holes: Point[][], depth: number, bevel = 0.9): THREE.BufferGeometry {
  const s = new THREE.Shape(v2(pts));
  for (const h of holes) s.holes.push(new THREE.Path(v2(h)));
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.7, bevelSegments: 2, curveSegments: 24 });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

/** A closed outline as a line, for a sketch that draws itself. */
function loop(pts: Point[], map: (p: Point) => V3): THREE.BufferGeometry {
  const xyz = [...pts, pts[0]].flatMap((p) => map(p));
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(xyz, 3));
}

/** A dimension: extension lines, the line itself with arrowheads, as point lists. */
function dimension(a: V3, b: V3, offset: V3): V3[][] {
  const add = (p: V3, q: V3, k = 1): V3 => [p[0] + q[0] * k, p[1] + q[1] * k, p[2] + q[2] * k];
  const a1 = add(a, offset);
  const b1 = add(b, offset);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const u: V3 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len, (b[2] - a[2]) / len];
  const olen = Math.hypot(...offset);
  const n: V3 = [offset[0] / olen, offset[1] / olen, offset[2] / olen];
  const head = (p: V3, dir: number): V3[] => [add(add(p, u, 5 * dir), n, 2), p, add(add(p, u, 5 * dir), n, -2)];
  return [[add(a, n, 1), add(a1, n, 4)], [add(b, n, 1), add(b1, n, 4)], [a1, b1], head(a1, 1), head(b1, -1)];
}

function build() {
  const holes = holeCentres().map(([x, z]) => arc(x, z, HOLES.d / 2, 0, Math.PI * 2, 24).slice(0, -1));
  const basePlain = plan(baseOutline(), [], T);
  const baseHoled = plan(baseOutline(), holes, T);
  const housing = front(housingOutline(0), [], HOUSING_WIDTH);
  const housingBored = front(housingOutline(0), [boreOutline()], HOUSING_WIDTH);
  const housingSlotted = front(housingOutline(0), [boreOutline(), pocketOutline()], HOUSING_WIDTH);
  const ribs = merge([front(ribOutline(1), [], RIB.thickness, 0.6), front(ribOutline(-1), [], RIB.thickness, 0.6)]);
  const nipple = merge([
    new THREE.CylinderGeometry(5.5, 5.5, 4, 6).translate(0, H + 2, 0),
    new THREE.CylinderGeometry(2.2, 2.2, NIPPLE.height - 3, 16).translate(0, H + 4 + (NIPPLE.height - 3) / 2, 0),
    new THREE.SphereGeometry(NIPPLE.radius, 16, 12).translate(0, H + NIPPLE.height + 1, 0),
  ]);
  // The removed material on the branch: the slot, as a solid ghost.
  const slotGhost = front(pocketOutline(), [], HOUSING_WIDTH + 0.8, 0);

  // The section at z = 0: the housing with its bore (and slot), the plate, the ribs.
  const capShape = (withSlot: boolean) => {
    const s = new THREE.Shape(v2(housingOutline(0)));
    s.holes.push(new THREE.Path(v2(boreOutline())));
    if (withSlot) s.holes.push(new THREE.Path(v2(pocketOutline())));
    return s;
  };
  const plateCap = new THREE.ShapeGeometry(new THREE.Shape(v2([[-L / 2, 0], [L / 2, 0], [L / 2, T], [-L / 2, T]])));
  const ribCaps = [1, -1].map((s) => new THREE.ShapeGeometry(new THREE.Shape(v2(ribOutline(s as 1 | -1)))));
  const cap = merge([new THREE.ShapeGeometry(capShape(false), 24), plateCap, ...ribCaps]);
  const capSlotted = merge([new THREE.ShapeGeometry(capShape(true), 24), plateCap, ...ribCaps]);

  const sketchBase = loop(baseOutline(), ([x, z]) => [x, 0.4, -z]);
  const sketchHousing = loop(housingOutline(0), ([x, y]) => [x, y, FRONT + 0.6]);
  const envelope = new THREE.EdgesGeometry(new THREE.BoxGeometry(L, H, W)).translate(0, H / 2, 0);

  const hatch = sectionHatch();
  const mat = makeMaterials();
  // Machined steel, less mirror-like than the showcase's: a broad face in shadow still reads as metal, not a hole.
  mat.steel.metalness = 0.72;
  mat.steel.roughness = 0.34;
  const sketchMat = new THREE.LineBasicMaterial({ color: sceneColor("--auth-3d-sketch"), transparent: true, opacity: 0, depthWrite: false });
  const section = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e4);
  const preview = new THREE.MeshStandardMaterial({ color: sceneColor("--auth-3d-preview"), metalness: 0.3, roughness: 0.4, emissive: sceneColor("--auth-3d-preview-glow"), emissiveIntensity: 0.7, transparent: true, opacity: 0.6, depthWrite: false });
  const removed = new THREE.MeshStandardMaterial({ color: sceneColor("--auth-3d-removed"), emissive: sceneColor("--auth-3d-removed-glow"), roughness: 0.5, transparent: true, opacity: 0, depthWrite: false });
  const added = new THREE.MeshStandardMaterial({ color: sceneColor("--auth-3d-green"), emissive: sceneColor("--auth-3d-added-glow"), roughness: 0.4, metalness: 0.3 });
  for (const m of [mat.steel, mat.dark, mat.wire, preview, removed, added]) m.clippingPlanes = [section];
  // Each solid's edges, by which version of it is showing.
  const edgesOf = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  for (const g of [basePlain, baseHoled, housing, housingBored, housingSlotted]) edgesOf.set(g, edges(g, 30));
  return {
    mat,
    section,
    preview,
    removed,
    added,
    hatch,
    capMat: new THREE.MeshBasicMaterial({ map: hatch, side: THREE.DoubleSide, transparent: true, opacity: 0 }),
    ghostMat: new THREE.MeshBasicMaterial({ color: sceneColor("--auth-3d-cyan"), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
    sketchMat,
    envelopeMat: new THREE.LineDashedMaterial({ color: sceneColor("--auth-3d-sketch"), dashSize: 5, gapSize: 4, transparent: true, opacity: 0, depthWrite: false }),
    basePlain,
    baseHoled,
    edgesOf,
    edgeList: [...edgesOf.values()],
    housing,
    housingBored,
    housingSlotted,
    ribs,
    ribEdges: edges(ribs, 30),
    nipple,
    slotGhost,
    cap,
    capSlotted,
    sketchBase: new THREE.Line(sketchBase, sketchMat),
    sketchHousing: new THREE.Line(sketchHousing, sketchMat),
    sketchGeos: [sketchBase, sketchHousing],
    envelope,
    boreDrill: new THREE.CylinderGeometry(BORE / 2, BORE / 2, 64, 40).rotateX(Math.PI / 2),
    holeDrill: merge(holeCentres().map(([x, z]) => new THREE.CylinderGeometry(HOLES.d / 2, HOLES.d / 2, 26, 20).translate(x, 13, -z))),
    com: new THREE.SphereGeometry(2.6, 16, 12),
  };
}

/**
 * The section's hatching, drawn on a small canvas (nothing to fetch): 45°
 * lines every 3.5 mm, as a drawing hatches a cut face. The cap's UVs are in
 * millimetres, so one tile covers 7 mm.
 */
function sectionHatch(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d");
  if (g) {
    g.fillStyle = sceneColor("--auth-3d-plate");
    g.fillRect(0, 0, 32, 32);
    g.strokeStyle = sceneColor("--auth-3d-plate-line");
    g.lineWidth = 2.2;
    g.beginPath();
    for (let k = -32; k <= 32; k += 16) {
      g.moveTo(k, 32);
      g.lineTo(k + 32, 0);
    }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / 7, 1 / 7);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A collaborator's pointer in the model, with their name. */
function Cursor({ name, tone, ink }: { name: string; tone: "a" | "b"; ink: { current: number } }) {
  const el = useRef<HTMLDivElement>(null);
  const portal = useLabelPortal();
  const last = useRef(-1);
  useFrame(() => {
    const o = Math.round(ink.current * 100) / 100;
    if (el.current && o !== last.current) {
      el.current.style.opacity = String(o);
      last.current = o;
    }
  });
  return (
    <Html {...portal} zIndexRange={[3, 0]} className="sh-auth-cursor-anchor">
      <div ref={(node) => inkNow(node, ink, el)} className={`sh-auth-cursor is-${tone}`} style={{ opacity: 0 }}>
        <svg viewBox="0 0 12 16" width="12" height="16" aria-hidden="true">
          <path d="M1 1 L11 9.5 L6.4 10.2 L4 15 Z" />
        </svg>
        <span>{name}</span>
      </div>
    </Html>
  );
}

/** One group of labels with its own ink, so each can come and go on its own step. */
function Ink({ ink, children }: { ink: { current: number }; children: ReactNode }) {
  return <Annotations ink={ink}>{children}</Annotations>;
}

const F = {
  build: { size: 150, dir: new THREE.Vector3(0.95, 0.62, 1.15), y: 40 },
  measure: { size: 182, dir: new THREE.Vector3(1.05, 0.5, 1.25), y: 40 },
  section: { size: 165, dir: new THREE.Vector3(0.34, 0.26, 1.2), y: 40 },
  branch: { size: 158, dir: new THREE.Vector3(-0.95, 0.55, 1.15), y: 44 },
  close: { size: 196, dir: new THREE.Vector3(0.8, 0.38, 1.2), y: 44 },
};

export default function Bracket({ cue }: { cue: Cue }) {
  const geo = useBuilt(build);
  const { mat } = geo;
  const spin = useRef<THREE.Group>(null);
  const base = useRef<THREE.Mesh>(null);
  const housing = useRef<THREE.Mesh>(null);
  const ribs = useRef<THREE.Mesh>(null);
  const nipple = useRef<THREE.Mesh>(null);
  const slot = useRef<THREE.Mesh>(null);
  const cap = useRef<THREE.Mesh>(null);
  const boreDrill = useRef<THREE.Mesh>(null);
  const holeDrill = useRef<THREE.Mesh>(null);
  const com = useRef<THREE.Group>(null);
  const envelope = useRef<THREE.LineSegments>(null);
  const inks = useRef({ dims: { current: 0 }, bore: { current: 0 }, holes: { current: 0 }, section: { current: 0 }, mass: { current: 0 }, people: { current: 0 }, diff: { current: 0 } }).current;
  const anika = useRef<THREE.Group>(null);
  const leo = useRef<THREE.Group>(null);
  const [annotated, setAnnotated] = useState(false);
  const p = useRef(cue.bus.chapters);
  const c = useRef(cue.bus.cta);
  const turn = useRef(0);

  useFrame((_, frameDt) => {
    const dt = Math.min(frameDt, 0.1);
    const life = moment(cue);
    // Enter and leave on the stage clock; everything else follows the scroll, eased.
    const presence = clamp01(life.t / 0.6) * (1 - smooth(life.exit));
    const k = cue.still ? 1 : 1 - Math.exp(-dt * 6);
    p.current += (cue.bus.chapters - p.current) * k;
    c.current += (cue.bus.cta - c.current) * k;
    const P = p.current;
    const a0 = clamp01(P);
    const a1 = clamp01(P - 1);
    const a2 = clamp01(P - 2);
    const C = c.current;

    // 01: the build, feature by feature; a feature is preview blue while it is being made.
    const sketch1 = span(a0, at(0, 0), at(0, 0) + 0.11);
    const extrude1 = span(a0, at(0, 1), at(0, 1) + 0.11);
    const sketch2 = span(a0, at(0, 2), at(0, 2) + 0.06);
    const extrude2 = span(a0, at(0, 2) + 0.06, at(0, 2) + 0.14);
    const drill = clamp01((a0 - at(0, 3)) / 0.12);
    const pattern = clamp01((a0 - at(0, 4)) / 0.12);
    const rib = span(a0, at(0, 5), at(0, 5) + 0.1);
    const slotted = a2 >= at(2, 1);
    if (base.current) {
      base.current.visible = extrude1 > 0.001;
      base.current.scale.y = Math.max(extrude1, 0.001);
      base.current.geometry = pattern >= 0.5 ? geo.baseHoled : geo.basePlain;
      base.current.material = extrude1 < 1 || (pattern > 0 && pattern < 1) ? geo.preview : mat.steel;
    }
    if (housing.current) {
      housing.current.visible = extrude2 > 0.001;
      housing.current.scale.z = Math.max(extrude2, 0.001);
      housing.current.geometry = slotted ? geo.housingSlotted : drill >= 0.5 ? geo.housingBored : geo.housing;
      housing.current.material = extrude2 < 1 || (drill > 0 && drill < 1) ? geo.preview : mat.steel;
    }
    if (ribs.current) {
      ribs.current.visible = rib > 0.001;
      ribs.current.scale.y = Math.max(rib, 0.001);
      ribs.current.material = rib < 1 ? geo.preview : mat.steel;
    }
    // The drills: a cyan tool body passing through, then gone.
    if (boreDrill.current) {
      boreDrill.current.visible = drill > 0 && drill < 1;
      boreDrill.current.position.set(0, SHAFT_HEIGHT, lerp(60, -60, drill));
    }
    if (holeDrill.current) {
      holeDrill.current.visible = pattern > 0 && pattern < 1;
      holeDrill.current.position.y = lerp(30, -30, pattern);
    }
    geo.ghostMat.opacity = 0.35 * presence;
    // Sketches draw themselves, then fade once their feature is extruded.
    const drawn = (line: THREE.Line | null, f: number) => {
      if (!line) return;
      const n = line.geometry.getAttribute("position").count;
      line.geometry.setDrawRange(0, Math.ceil(n * f));
    };
    drawn(geo.sketchBase, sketch1);
    drawn(geo.sketchHousing, sketch2);
    for (const m of [base.current, housing.current]) {
      const line = m?.children[0] as THREE.LineSegments | undefined;
      const e = m && geo.edgesOf.get(m.geometry as THREE.BufferGeometry);
      if (line && e) line.geometry = e;
    }
    geo.sketchMat.opacity = presence * 0.95 * Math.max(sketch1 * (1 - span(a0, at(0, 1) + 0.08, at(0, 1) + 0.14)), sketch2 * (1 - span(a0, at(0, 2) + 0.12, at(0, 2) + 0.16)));
    // The request's envelope: the size the prompt implies, before any feature exists.
    geo.envelopeMat.opacity = presence * 0.7 * span(a0, 0.0, 0.06) * (1 - span(a0, at(0, 1), at(0, 1) + 0.08));
    if (envelope.current && geo.envelopeMat.opacity > 0 && !envelope.current.userData.dashed) {
      envelope.current.computeLineDistances();
      envelope.current.userData.dashed = true;
    }

    // 02: measured, in order; all of it clears as 03 begins.
    const clear = 1 - span(P, 1.94, 2.04);
    inks.dims.current = span(a1, at(1, 0), at(1, 0) + 0.08) * clear;
    inks.bore.current = span(a1, at(1, 1), at(1, 1) + 0.08) * clear;
    inks.holes.current = span(a1, at(1, 2), at(1, 2) + 0.08) * clear;
    const cut = span(a1, at(1, 3), at(1, 3) + 0.1) * clear;
    geo.section.constant = cut > 0.001 ? lerp(40, 0, cut) : 1e4;
    if (cap.current) {
      cap.current.visible = cut > 0.98;
      cap.current.geometry = slotted ? geo.capSlotted : geo.cap;
    }
    setOpacity(geo.capMat, cut > 0.98 ? 0.92 * presence : 0);
    inks.section.current = span(a1, at(1, 3) + 0.08, at(1, 3) + 0.14) * clear;
    inks.mass.current = span(a1, at(1, 4), at(1, 4) + 0.08) * clear;
    if (com.current) com.current.visible = inks.mass.current > 0.02;

    // 03: a slot cut on the branch (removed material), a nipple added on main, then the merge.
    const slotIn = span(a2, at(2, 1), at(2, 1) + 0.06);
    const nippleIn = span(a2, at(2, 2), at(2, 2) + 0.06);
    const merged = span(a2, at(2, 4), at(2, 4) + 0.1);
    const review = a2 > at(2, 3) && a2 < at(2, 4) && !cue.still ? 0.75 + 0.25 * Math.sin(life.t * 4) : 1;
    setOpacity(geo.removed, 0.55 * slotIn * (1 - merged) * review * presence);
    if (slot.current) slot.current.visible = slotIn > 0.001 && merged < 1;
    if (nipple.current) {
      nipple.current.visible = nippleIn > 0.001;
      nipple.current.scale.setScalar(Math.max(0.001, nippleIn));
      nipple.current.material = merged >= 0.5 ? mat.steel : geo.added;
    }
    setOpacity(geo.added, presence);
    inks.people.current = span(a2, 0, at(2, 0) + 0.04) * (1 - span(C, 0.3, 0.6));
    inks.diff.current = span(a2, at(2, 1), at(2, 1) + 0.06) * (1 - merged);
    // The two pointers wander near the change each person is making (and rest there when still).
    const t = cue.still ? 0 : life.t;
    anika.current?.position.set(-18 + 10 * Math.sin(t * 0.9), POCKET.centreY + 6 + 4 * Math.sin(t * 1.3), FRONT + 6);
    leo.current?.position.set(14 + 8 * Math.sin(t * 0.7 + 1), H + 10 + 4 * Math.cos(t * 1.1), 8);

    // Metal and wire with the stage's entrance and exit.
    setOpacity(mat.steel, presence);
    mat.wire.opacity = presence * 0.22;
    setOpacity(geo.preview, 0.6 * presence);

    // The closing section turns the finished part; scrolling back brings it home the short way.
    if (C > 0.5 && !cue.still) turn.current += dt * 0.32;
    else turn.current = lerp(turn.current, Math.round(turn.current / (2 * Math.PI)) * 2 * Math.PI, 1 - Math.exp(-dt * 3));
    if (spin.current) spin.current.rotation.y = turn.current;

    if (life.current) {
      // The camera's path through the story: each view blends into the next as its chapter takes over.
      const f = resetFrame(cue.frame);
      const toward = (v: typeof F.build, w: number) => {
        f.size = lerp(f.size, v.size, w);
        f.dir.lerp(v.dir, w);
        f.target.y = lerp(f.target.y, FLOOR + v.y, w);
      };
      f.size = F.build.size;
      f.dir.copy(F.build.dir);
      f.target.set(0, FLOOR + F.build.y, 0);
      toward(F.measure, span(P, 0.9, 1.08));
      // The measured part's labels reach past it on both sides: on a narrow slot the camera backs off to keep them in.
      f.width = 300 * span(P, 0.9, 1.08) * (1 - span(P, 1.94, 2.12));
      toward(F.section, cut);
      toward(F.branch, span(P, 1.94, 2.12));
      toward(F.close, span(C, 0.15, 0.85));
      // A soft key from the front: the part's broad faces turn toward the reader in every chapter.
      f.accent.set(sceneColor("--auth-3d-accent-bracket"));
      f.accentAt.set(150, 30 + FLOOR + 80, 230);
      f.accentPower = 70000;
    }
    if (!annotated && life.t > 0.2) setAnnotated(true);
  });

  const dims = [
    ...dimension([-L / 2, 0, W / 2], [L / 2, 0, W / 2], [0, 0, 18]),
    ...dimension([L / 2, 0, W / 2], [L / 2, 0, -W / 2], [18, 0, 0]),
    ...dimension([-L / 2, 0, -FRONT], [-L / 2, H, -FRONT], [-14, 0, 0]),
  ];
  const centreMarks = holeCentres().flatMap(([x, z]): V3[][] => [
    [[x - 8, T + 0.3, -z], [x + 8, T + 0.3, -z]],
    [[x, T + 0.3, -z - 8], [x, T + 0.3, -z + 8]],
  ]);
  return (
    <group position={[0, FLOOR, 0]}>
      <group ref={spin}>
        <mesh ref={base} geometry={geo.basePlain} material={mat.steel} visible={false}>
          <lineSegments geometry={geo.edgesOf.get(geo.basePlain)} material={mat.wire} />
        </mesh>
        <mesh ref={housing} geometry={geo.housing} material={mat.steel} visible={false}>
          <lineSegments geometry={geo.edgesOf.get(geo.housing)} material={mat.wire} />
        </mesh>
        <mesh ref={ribs} geometry={geo.ribs} material={mat.steel} visible={false}>
          <lineSegments geometry={geo.ribEdges} material={mat.wire} />
        </mesh>
        <mesh ref={nipple} geometry={geo.nipple} material={geo.added} visible={false} />
        <mesh ref={slot} geometry={geo.slotGhost} material={geo.removed} visible={false} renderOrder={2} />
        <mesh ref={cap} geometry={geo.cap} material={geo.capMat} visible={false} position={[0, 0, 0.05]} />
        <mesh ref={boreDrill} geometry={geo.boreDrill} material={geo.ghostMat} visible={false} />
        <mesh ref={holeDrill} geometry={geo.holeDrill} material={geo.ghostMat} visible={false} />
        <primitive object={geo.sketchBase} />
        <primitive object={geo.sketchHousing} />
        <lineSegments ref={envelope} geometry={geo.envelope} material={geo.envelopeMat} />
        <group ref={com} position={[0, COM[1], 0.3]} visible={false}>
          <mesh geometry={geo.com} material={geo.ghostMat} />
        </group>
        {annotated && (
          <>
            <Ink ink={inks.dims}>
              {dims.map((pts, i) => (
                <Dim key={i} points={pts} opacity={i % 5 < 2 ? 0.5 : 0.9} />
              ))}
              <Label position={[0, -7, W / 2 + 18]}>{String(L)}</Label>
              <Label position={[L / 2 + 26, -7, 0]}>{String(W)}</Label>
              <Label position={[-L / 2 - 26, H / 2, -FRONT]}>{String(H)}</Label>
            </Ink>
            <Ink ink={inks.bore}>
              <Dim points={[[BORE / 2 - 4, SHAFT_HEIGHT + 13, FRONT], [36, H + 22, FRONT], [52, H + 22, FRONT]]} />
              <Label position={[72, H + 22, FRONT]}>{`Ø${BORE} H7`}</Label>
            </Ink>
            <Ink ink={inks.holes}>
              {centreMarks.map((pts, i) => (
                <Dim key={i} points={pts} opacity={0.7} />
              ))}
              <Dim points={[[HOLES.pitchX / 2, T, HOLES.pitchZ / 2], [76, 34, 44], [90, 34, 44]]} />
              <Label position={[110, 34, 44]}>{`4 × Ø${HOLES.d}`}</Label>
            </Ink>
            <Ink ink={inks.section}>
              <Label position={[-56, H + 8, 0]}>A–A</Label>
            </Ink>
            <Ink ink={inks.mass}>
              <Dim points={[[-8, COM[1], 0.5], [8, COM[1], 0.5]]} />
              <Dim points={[[0, COM[1] - 8, 0.5], [0, COM[1] + 8, 0.5]]} />
              {/* Beside its marker, on the cut face: a long leader would run into the chapter's list on narrow screens. */}
              <Label position={[30, COM[1] - 2, 1]} tone="mark">{`CoM ${COM[1].toFixed(1)}`}</Label>
            </Ink>
            <Ink ink={inks.diff}>
              <Label position={[54, POCKET.centreY - 4, FRONT]} tone="remove">
                {`−${SLOT_KG.toFixed(2)} kg`}
              </Label>
              <Label position={[28, H + 14, 0]} tone="add">
                {phrase("Grease nipple")}
              </Label>
            </Ink>
            <group ref={anika}>
              <Cursor name="Anika" tone="a" ink={inks.people} />
            </group>
            <group ref={leo}>
              <Cursor name="Leo" tone="b" ink={inks.people} />
            </group>
          </>
        )}
      </group>
    </group>
  );
}
