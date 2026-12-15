/**
 * Slide 3: a three-stage axial turbine on its bearing pedestals, the casing
 * cut away to show the rotor. Blades are lofted from a cambered aerofoil that
 * twists from root to tip; each row is one merged geometry, so a row is one
 * draw call. Rotor rows turn together on the shaft; the stator rows between
 * them stay put, with their own blade counts, as real rows do.
 */
import { phrase } from "../../../../i18n";
import { useFrame } from "@react-three/fiber";
import { useRef, useState } from "react";
import * as THREE from "three";
import { Annotations, type Cue, Dim, edges, extrude, fade, Label, makeMaterials, moment, type P2, Part, resetFrame, useBuilt, v2, type V3, merge } from "./kit";
import { sceneColor } from "../palette";

/** The shaft axis sits this far above the stage floor's plane (y = −96). */
const AXIS_Y = -20;
const FLOOR = -96 - AXIS_Y;
const ROTOR_SPEED = 1.8; // rad/s on screen: slow enough that the blades never strobe

interface Row {
  x: number;
  count: number;
  tip: number;
  rotor: boolean;
}
const ROWS: Row[] = [
  { x: -56, count: 31, tip: 50, rotor: true },
  { x: -28, count: 28, tip: 53, rotor: false },
  { x: 0, count: 37, tip: 56, rotor: true },
  { x: 28, count: 32, tip: 59, rotor: false },
  { x: 56, count: 41, tip: 62, rotor: true },
];
const HUB = 26;

/**
 * One blade: a cambered aerofoil section (NACA-style thickness) lofted from
 * root to tip and twisted along the span. Chord runs along the shaft (x), span
 * along +y, thickness around the shaft (z).
 */
function blade(root: number, tip: number, chord: number, twist: [number, number], camber: number): THREE.BufferGeometry {
  const P = 8;
  const yc = (s: number) => camber * 4 * s * (1 - s);
  const yt = (s: number) => 5 * 0.07 * (0.2969 * Math.sqrt(s) - 0.126 * s - 0.3516 * s * s + 0.2843 * s ** 3 - 0.1015 * s ** 4);
  const contour: P2[] = [];
  // Cosine spacing: more points at the rounded leading edge, where the shape changes fastest.
  for (let i = 0; i <= P; i++) {
    const s = (1 - Math.cos((Math.PI * i) / P)) / 2;
    contour.push([s, yc(s) + yt(s)]);
  }
  for (let i = P - 1; i >= 1; i--) {
    const s = (1 - Math.cos((Math.PI * i) / P)) / 2;
    contour.push([s, yc(s) - yt(s)]);
  }
  const N = contour.length;
  const M = 6;
  const pos: number[] = [];
  for (let j = 0; j < M; j++) {
    const f = j / (M - 1);
    const r = root + (tip - root) * f;
    const b = twist[0] + (twist[1] - twist[0]) * f;
    const c = Math.cos(b);
    const sn = Math.sin(b);
    for (const [s, t] of contour) {
      const u = (s - 0.5) * chord;
      const w = t * chord;
      pos.push(u * c - w * sn, r, u * sn + w * c);
    }
  }
  pos.push(0, tip, 0);
  const idx: number[] = [];
  for (let j = 0; j < M - 1; j++)
    for (let i = 0; i < N; i++) {
      const a = j * N + i;
      const b = j * N + ((i + 1) % N);
      const c = (j + 1) * N + i;
      const d = (j + 1) * N + ((i + 1) % N);
      idx.push(a, b, c, b, d, c);
    }
  const top = (M - 1) * N;
  for (let i = 0; i < N; i++) idx.push(top + i, M * N, top + ((i + 1) % N));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A row of blades around the shaft, merged into one geometry. */
function row(r: Row): THREE.BufferGeometry {
  const one = r.rotor ? blade(HUB - 1, r.tip, 17, [0.5, 0.98], 0.09) : blade(HUB - 2, r.tip + 3, 15, [-0.45, -0.7], -0.07);
  const copies = Array.from({ length: r.count }, (_, k) => one.clone().rotateX((2 * Math.PI * k) / r.count).translate(r.x, 0, 0));
  const merged = merge(copies);
  one.dispose();
  for (const c of copies) c.dispose();
  return merged;
}

/** Turned parts about the shaft (x): (radius, x) points revolved. */
function latheX(profile: readonly P2[], segments = 48, phiStart = 0, phiLength = Math.PI * 2) {
  const g = new THREE.LatheGeometry(v2(profile), segments, phiStart, phiLength);
  // Lathe turns about +y; this lays its axis along x.
  g.rotateZ(-Math.PI / 2);
  return g;
}
const cylX = (r: number, x0: number, x1: number, segments = 40) => new THREE.CylinderGeometry(r, r, x1 - x0, segments).rotateZ(Math.PI / 2).translate((x0 + x1) / 2, 0, 0);

/** The casing's inner radius along the shaft: it opens downstream as the gas expands. */
const casingR = (x: number) => 50 + (18 * (x + 86)) / 172;

function build() {
  const rotorRows = ROWS.filter((r) => r.rotor).map(row);
  const statorRows = ROWS.filter((r) => !r.rotor).map(row);
  const discs = merge(ROWS.filter((r) => r.rotor).map((r) => cylX(HUB, r.x - 8, r.x + 8)));
  const shrouds = ROWS.filter((r) => !r.rotor).map((r) => cylX(HUB - 2, r.x - 7, r.x + 7));
  const shaft = cylX(7, -150, 150, 24);
  const nose = latheX([[0, -128], [8, -125], [15, -119], [20, -110], [24, -98], [26, -86], [0, -86]]);
  const tail = latheX([[0, 86], [25, 86], [23, 97], [16, 110], [8, 119], [0, 122]]);
  // The casing's far half, as a solid shell with flanges; its near half is only drawn as wire.
  const shell: P2[] = [[50, -86], [68, 86], [82, 86], [82, 80], [casingR(80) + 6, 80], [casingR(-80) + 6, -80], [64, -80], [64, -86], [50, -86]];
  const casing = latheX(shell, 36, Math.PI / 2, Math.PI);
  const ghost: number[] = [];
  for (const x of [-86, -56, 0, 56, 86]) {
    const r = casingR(x) + 6;
    for (let i = 0; i < 24; i++) {
      const a0 = (i / 24) * Math.PI - Math.PI / 2;
      const a1 = ((i + 1) / 24) * Math.PI - Math.PI / 2;
      ghost.push(x, r * Math.sin(a0), r * Math.cos(a0), x, r * Math.sin(a1), r * Math.cos(a1));
    }
  }
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * Math.PI - Math.PI / 2;
    const r0 = casingR(-86) + 6;
    const r1 = casingR(86) + 6;
    ghost.push(-86, r0 * Math.sin(a), r0 * Math.cos(a), 86, r1 * Math.sin(a), r1 * Math.cos(a));
  }
  const ghostLines = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(ghost, 3));

  // Bearing pedestals: plates across the shaft, standing on a skid.
  const pedestalShape = new THREE.Shape();
  pedestalShape.moveTo(-20, FLOOR + 6);
  pedestalShape.lineTo(20, FLOOR + 6);
  pedestalShape.lineTo(20, 0);
  pedestalShape.absarc(0, 0, 20, 0, Math.PI, false);
  pedestalShape.closePath();
  const pedestal = extrude(pedestalShape, [new THREE.Path().absarc(0, 0, 8, 0, Math.PI * 2, true)], 22, 0.8).rotateY(Math.PI / 2);
  const pedestals = merge([pedestal.clone().translate(-116, 0, 0), pedestal.clone().translate(116, 0, 0)]);
  pedestal.dispose();
  const bearings = merge([cylX(13, -130, -102), cylX(13, 102, 130)]);
  const skid = new THREE.BoxGeometry(300, 6, 68).translate(0, FLOOR + 3, 0);

  const mat = makeMaterials();
  // Thin blades are seen edge-on and from behind as the rotor turns: draw both faces.
  const blades = mat.steel.clone();
  blades.side = THREE.DoubleSide;
  const vanes = mat.housing.clone();
  vanes.side = THREE.DoubleSide;
  const casingMat = mat.housing.clone();
  casingMat.side = THREE.DoubleSide;
  return {
    mat,
    blades,
    vanes,
    casingMat,
    rotorRows,
    rotorEdges: rotorRows.map((g) => edges(g, 40)),
    statorRows,
    statorEdges: statorRows.map((g) => edges(g, 40)),
    discs,
    discEdges: edges(discs, 30),
    shrouds,
    shaft,
    nose,
    noseEdges: edges(nose, 30),
    tail,
    tailEdges: edges(tail, 30),
    casing,
    casingEdges: edges(casing, 30),
    ghostLines,
    pedestals,
    pedestalEdges: edges(pedestals),
    bearings,
    skid,
    skidEdges: edges(skid),
  };
}

export default function Turbine({ cue }: { cue: Cue }) {
  const geo = useBuilt(build);
  const { mat } = geo;
  const rotor = useRef<THREE.Group>(null);
  const rotorRows = useRef<(THREE.Group | null)[]>([]);
  const statorRows = useRef<(THREE.Group | null)[]>([]);
  const support = useRef<THREE.Group>(null);
  const casing = useRef<THREE.Group>(null);
  const ghost = useRef<THREE.Group>(null);
  const nose = useRef<THREE.Group>(null);
  const tail = useRef<THREE.Group>(null);
  const ink = useRef(0);
  const [annotated, setAnnotated] = useState(false);
  const angle = useRef(0);

  useFrame((_, frameDt) => {
    const dt = Math.min(frameDt, 0.1);
    const at = moment(cue);
    if (at.current) {
      const f = resetFrame(cue.frame);
      f.size = 200;
      f.width = 360;
      f.dir.set(0.62, 0.36, 1);
      f.target.set(0, AXIS_Y - 8, 0);
      // A warm glow from the hot end, inside the casing.
      f.accent.set(sceneColor("--auth-3d-accent-turbine"));
      f.accentAt.set(70, AXIS_Y, 0);
      f.accentPower = 9000;
    }
    // Exploded along the shaft: rotor rows from downstream, stators from upstream, the casing from below.
    const s = (d: number) => 1 - at.stage(d);
    if (support.current) support.current.position.y = -40 * s(0);
    rotorRows.current.forEach((g, k) => {
      if (g) g.position.x = (44 + 22 * k) * s(0.18 + 0.08 * k);
    });
    statorRows.current.forEach((g, k) => {
      if (g) g.position.x = -(52 + 18 * k) * s(0.3 + 0.08 * k);
    });
    if (nose.current) nose.current.position.x = -46 * s(0.42);
    if (tail.current) tail.current.position.x = 46 * s(0.46);
    if (casing.current) casing.current.position.y = -60 * s(0.55);
    if (ghost.current) ghost.current.position.z = 50 * s(0.62);
    fade(mat, at, [geo.blades, geo.vanes, geo.casingMat]);
    ink.current = at.ink;
    if (at.ink > 0 && !annotated) setAnnotated(true);

    if (!cue.still) angle.current += dt * ROTOR_SPEED * at.solid;
    if (rotor.current) rotor.current.rotation.x = angle.current;
  });

  const outlet = casingR(86);
  return (
    <group position={[0, AXIS_Y, 0]}>
      <group ref={support}>
        <Part geometry={geo.skid} edges={geo.skidEdges} material={mat.dark} wire={mat.wire} />
        <Part geometry={geo.pedestals} edges={geo.pedestalEdges} material={mat.housing} wire={mat.wire} />
        <Part geometry={geo.bearings} material={mat.anodised} wire={mat.wire} />
      </group>
      <group ref={rotor}>
        <Part geometry={geo.shaft} material={mat.steel} wire={mat.wire} />
        <Part geometry={geo.discs} edges={geo.discEdges} material={mat.steel} wire={mat.wire} />
        {geo.rotorRows.map((g, k) => (
          <group key={k} ref={(r) => void (rotorRows.current[k] = r)}>
            <Part geometry={g} edges={geo.rotorEdges[k]} material={geo.blades} wire={mat.wire} />
          </group>
        ))}
      </group>
      {geo.statorRows.map((g, k) => (
        <group key={k} ref={(r) => void (statorRows.current[k] = r)}>
          <Part geometry={g} edges={geo.statorEdges[k]} material={geo.vanes} wire={mat.wire} />
          <Part geometry={geo.shrouds[k]} material={mat.dark} wire={mat.wire} />
        </group>
      ))}
      <group ref={nose}>
        <Part geometry={geo.nose} edges={geo.noseEdges} material={mat.anodised} wire={mat.wire} />
      </group>
      <group ref={tail}>
        <Part geometry={geo.tail} edges={geo.tailEdges} material={mat.housing} wire={mat.wire} />
      </group>
      <group ref={casing}>
        <Part geometry={geo.casing} edges={geo.casingEdges} material={geo.casingMat} wire={mat.wire} />
      </group>
      <group ref={ghost}>
        <lineSegments geometry={geo.ghostLines} material={mat.wire} />
      </group>
      {annotated && (
        <Annotations ink={ink}>
          {/* The shaft's centre line, and the flow coming in. */}
          <Dim points={[[-175, 0, 0], [170, 0, 0]]} opacity={0.4} dashed />
          <Dim points={[[-222, 0, 0], [-150, 0, 0]]} />
          <Dim points={[[-160, 5, 0], [-150, 0, 0], [-160, -5, 0]]} />
          <Label position={[-196, 11, 0]}>{phrase("Flow")}</Label>
          {/* The outlet bore, dimensioned beside the flange. */}
          <Dim points={[[88, outlet, 0], [104, outlet, 0]]} opacity={0.5} />
          <Dim points={[[88, -outlet, 0], [104, -outlet, 0]]} opacity={0.5} />
          <Dim points={[[100, -outlet + 0.5, 0], [100, outlet - 0.5, 0]]} />
          <Dim points={[[98, outlet - 5, 0], [100, outlet - 0.5, 0], [102, outlet - 5, 0]] as V3[]} />
          <Dim points={[[98, -outlet + 5, 0], [100, -outlet + 0.5, 0], [102, -outlet + 5, 0]] as V3[]} />
          <Label position={[124, 0, 0]}>{`Ø${Math.round(2 * outlet)}`}</Label>
          {!cue.lite && (
            <>
              <Dim points={[[-56, 50, 4], [-70, 92, 4], [-84, 92, 4]]} />
              <Label position={[-104, 92, 4]}>{phrase("Rotor 1, z31")}</Label>
              <Dim points={[[28, 59, 4], [40, 96, 4], [54, 96, 4]]} />
              <Label position={[76, 96, 4]}>{phrase("Stator 2, z32")}</Label>
            </>
          )}
        </Annotations>
      )}
    </group>
  );
}
