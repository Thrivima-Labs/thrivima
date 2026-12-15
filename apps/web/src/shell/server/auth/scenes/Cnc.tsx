/**
 * Slide 4: five-axis CNC machining, from CAD model to part. A trunnion
 * machine: the table tilts (A) and turns (C), the column, ram and head carry
 * the spindle in X, Y and Z. The part's CAD model shows inside the stock
 * while the machine draws in as wire; then the program (machining.ts) runs as
 * a time-lapse: z-level roughing takes the aluminium down layer by layer, the
 * walls are finished while the table tilts and turns, and the holes are
 * drilled. The toolpath glows on the part: faint ahead, bright where cut.
 *
 * The stock is never boolean-cut: what remains is drawn as the part plus a
 * block as tall as the current level, plus the strip of the current layer the
 * tool has not reached yet. The part inside hides behind both, so the shapes
 * emerge as the levels come down.
 */
import { useFrame } from "@react-three/fiber";
import { useRef, useState } from "react";
import * as THREE from "three";
import { LAYERS, PART, type P3, program, STOCK, tableAt, toolAt } from "../machining";
import { Annotations, circlePath, clamp01, type Cue, Dim, edges, extrude, fade, Label, makeMaterials, merge, moment, Part, resetFrame, roundedRect, span, useBuilt, v2, type V3 } from "./kit";
import { sceneColor } from "../palette";

const FLOOR = -96;
/** Machine units are millimetres at this scale on the stage. */
const SCALE = 0.85;
/** The trunnion's tilt axis (A) height, the turntable's drop below it, the turntable's thickness. */
const A_Y = 70;
const DROP = 24;
const TABLE = 8;
/** Where the head sits on the ram's front. */
const HEAD_Z = 22;
const SPINDLE = 30; // rad/s on screen
const PROGRAM = program();
/** When each hole's drill reaches its bottom: the hole shows from then on. */
const DRILLED = PART.holes.map((_, i) => i).concat(PART.holes.length).map((i) => PROGRAM.points.find((q) => q.hole === i)?.t ?? Infinity);
const CHIPS = 48;
/** The program's cutting moves, by the index of the waypoint each ends at; and how many end at or before each waypoint. */
const SEGMENTS = PROGRAM.points.flatMap((w, i) => (i && w.cut ? [i] : []));
const CUT_BY = PROGRAM.points.map((_, i) => SEGMENTS.filter((j) => j <= i).length);

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
const cylX = (r: number, x0: number, x1: number, segments = 32) => new THREE.CylinderGeometry(r, r, x1 - x0, segments).rotateZ(Math.PI / 2).translate((x0 + x1) / 2, 0, 0);
const cylY = (r: number, y0: number, y1: number, segments = 40) => new THREE.CylinderGeometry(r, r, y1 - y0, segments).translate(0, (y0 + y1) / 2, 0);
/** An outline in plan (x, −z), extruded up from y0. */
const plan = (shape: THREE.Shape, holes: THREE.Path[], y0: number, height: number) => extrude(shape, holes, height, 0.3).rotateX(-Math.PI / 2).translate(0, y0 + height / 2, 0);

/** A four-flute end mill: a lobed section lofted up the tool and twisted into helices, so it reads as turning. */
function endMill(r: number, length: number, flutes = 4, pitch = 22): THREE.BufferGeometry {
  const N = 32;
  const M = 14;
  const pos: number[] = [];
  for (let j = 0; j < M; j++) {
    const y = (length * j) / (M - 1);
    const twist = (y / pitch) * Math.PI * 2;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const rr = r * (0.74 + 0.26 * Math.abs(Math.cos((a * flutes) / 2)) ** 0.6);
      pos.push(rr * Math.cos(a + twist), y, rr * Math.sin(a + twist));
    }
  }
  pos.push(0, 0, 0, 0, length, 0);
  const idx: number[] = [];
  for (let j = 0; j < M - 1; j++)
    for (let i = 0; i < N; i++) {
      const a = j * N + i;
      const b = j * N + ((i + 1) % N);
      idx.push(a, a + N, b, b, a + N, b + N);
    }
  for (let i = 0; i < N; i++) {
    idx.push(M * N, i, (i + 1) % N);
    idx.push(M * N + 1, (M - 1) * N + ((i + 1) % N), (M - 1) * N + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** The tool tip in machine coordinates, for a part-local point with the table at tilt `a` and turn `c`. */
function toMachine(p: P3, a: number, c: number, out: THREE.Vector3): THREE.Vector3 {
  const x0 = p[0];
  const y0 = p[1] + TABLE;
  const z0 = p[2];
  const x1 = x0 * Math.cos(c) + z0 * Math.sin(c);
  const z1 = -x0 * Math.sin(c) + z0 * Math.cos(c);
  const y1 = y0 - DROP;
  return out.set(x1, y1 * Math.cos(a) - z1 * Math.sin(a) + A_Y, y1 * Math.sin(a) + z1 * Math.cos(a));
}

function build() {
  // Bed with the Y rails, the trunnion's two uprights with their bearing caps.
  const bed = box(-80, 80, 0, 16, -98, 58);
  const rails = merge([box(-46, -40, 16, 20, -98, 58), box(40, 46, 16, 20, -98, 58)]);
  const upright = new THREE.Shape();
  upright.moveTo(-26, 16);
  upright.lineTo(26, 16);
  upright.lineTo(26, A_Y);
  upright.absarc(0, A_Y, 26, 0, Math.PI, false);
  upright.closePath();
  const one = extrude(upright, [], 14, 0.8).rotateY(Math.PI / 2);
  const uprights = merge([one.clone().translate(-67, 0, 0), one.clone().translate(67, 0, 0)]);
  one.dispose();
  const hubs = merge([cylX(15, 74, 82).translate(0, A_Y, 0), cylX(15, -82, -74).translate(0, A_Y, 0)]);

  // The cradle that tilts about A, and the turntable that turns about C, with T-slots.
  const cradle = merge([box(-58, 58, -34, -24, -42, 42), box(50, 60, -34, 6, -20, 20), box(-60, -50, -34, 6, -20, 20), cylX(9, 60, 74), cylX(9, -74, -60)]);
  const turntable = cylY(46, 0, TABLE, 64);
  const slots = merge([-26, 0, 26].map((z) => box(-46, 46, TABLE, TABLE + 0.6, z - 2, z + 2)));

  // The workpiece: the part (CAD model) and the stock it is cut from, with plugs where holes will be drilled.
  const holes = PART.holes.map(([x, z]) => circlePath(PART.hole, x, -z));
  const part = merge([
    plan(roundedRect(PART.base.x, PART.base.z, PART.base.r) as THREE.Shape, holes, 0, PART.base.top),
    plan(roundedRect(PART.body.x, PART.body.z, PART.body.r) as THREE.Shape, [], PART.base.top, PART.body.top - PART.base.top),
    plan(new THREE.Shape().absarc(0, 0, PART.boss.r, 0, Math.PI * 2, false), [circlePath(PART.boss.bore)], PART.body.top, PART.boss.top - PART.body.top),
  ]);
  const plugs = [...PART.holes.map(([x, z]) => cylY(PART.hole, 0.05, PART.base.top - 0.05, 20).translate(x, 0, z)), cylY(PART.boss.bore, PART.body.top, PART.boss.top - 0.05, 24)];
  // Unit blocks, scaled each frame: the stock below the current level, and the current layer's uncut strip.
  const block = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const strip = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0.5);
  const clamps = merge([-1, 1].flatMap((sz) => [-1, 1].flatMap((sx) => [box(sx * 20 - 6, sx * 20 + 6, 0, 9, sz * 36, sz * 44), cylY(2.4, 9, 14, 12).translate(sx * 20, 0, sz * 40)])));

  // Column, ram and the head: housing, spindle nose, tool holder and the cutter, tip at the head's origin.
  const column = merge([box(-24, 24, 16, 226, -98, -70), box(-30, 30, 16, 26, -102, -66)]);
  const ram = box(-12, 12, 186, 212, -88, 34);
  const housing = plan(roundedRect(32, 32, 6) as THREE.Shape, [], 72, 90);
  const motor = cylY(11, 162, 174, 32);
  const nose = cylY(15, 60, 72, 40);
  const holder = new THREE.LatheGeometry(v2([[0, 30], [6, 30], [6, 36], [9, 40], [13, 50], [13, 56], [16, 56], [16, 60], [0, 60]]), 32);
  const mill = endMill(4, 30);

  // The toolpath, part-local, cutting moves only (rapids would cage the part in lines): all of it faint, what is cut bright.
  const xyz = SEGMENTS.flatMap((i) => [...PROGRAM.points[i - 1].p, ...PROGRAM.points[i].p]);
  const planned = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(xyz, 3));
  const cut = new THREE.BufferGeometry().setAttribute("position", planned.getAttribute("position"));
  cut.setDrawRange(0, 0);

  const chips = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(CHIPS * 3), 3));
  chips.setDrawRange(0, 0);

  const mat = makeMaterials();
  const aluminium = new THREE.MeshStandardMaterial({ color: sceneColor("--auth-3d-aluminium"), metalness: 0.88, roughness: 0.26, transparent: true, opacity: 0, envMapIntensity: 1.6 });
  const plannedMat = new THREE.LineBasicMaterial({ color: sceneColor("--auth-3d-cyan"), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  const cutMat = new THREE.LineBasicMaterial({ color: sceneColor("--auth-3d-cut"), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  const chipMat = new THREE.PointsMaterial({ color: sceneColor("--auth-3d-chips"), size: 1.8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  return {
    mat,
    aluminium,
    plannedMat,
    cutMat,
    chipMat,
    bed,
    bedEdges: edges(bed),
    rails,
    uprights,
    uprightEdges: edges(uprights, 30),
    hubs,
    cradle,
    cradleEdges: edges(cradle),
    turntable,
    turntableEdges: edges(turntable, 30),
    slots,
    part,
    partEdges: edges(part, 30),
    plugs,
    block,
    blockEdges: edges(block),
    strip,
    stripEdges: edges(strip),
    clamps,
    column,
    columnEdges: edges(column),
    ram,
    ramEdges: edges(ram),
    housing,
    housingEdges: edges(housing, 30),
    motor,
    nose,
    holder,
    mill,
    planned,
    cut,
    plannedLine: new THREE.LineSegments(planned, plannedMat),
    cutLine: new THREE.LineSegments(cut, cutMat),
    chips,
    chipPoints: new THREE.Points(chips, chipMat),
    chipState: { v: new Float32Array(CHIPS * 3), age: new Float32Array(CHIPS).fill(9), next: 0 },
  };
}

export default function Cnc({ cue }: { cue: Cue }) {
  const geo = useBuilt(build);
  const { mat } = geo;
  const bed = useRef<THREE.Group>(null);
  const trunnion = useRef<THREE.Group>(null);
  const aAxis = useRef<THREE.Group>(null);
  const cAxis = useRef<THREE.Group>(null);
  const column = useRef<THREE.Group>(null);
  const ram = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const spin = useRef<THREE.Group>(null);
  const lower = useRef<THREE.Mesh>(null);
  const layer = useRef<THREE.Mesh>(null);
  const plugs = useRef<(THREE.Mesh | null)[]>([]);
  const ink = useRef(0);
  const inkDim = useRef(0);
  const phase = useRef("");
  const [annotated, setAnnotated] = useState(false);
  const tip = useRef<P3>([0, 0, 0]);
  const v = useRef(new THREE.Vector3());

  useFrame((_, frameDt) => {
    const dt = Math.min(frameDt, 0.1);
    // Everything arrives a little sooner than on the other slides: the program needs the time.
    const at = moment(cue, -0.4);
    const s = (d: number) => 1 - at.stage(d);
    const start = at.beats.assemble - 0.4 + at.beats.assembleFor + 0.3;
    const t = cue.still ? PROGRAM.duration : Math.max(0, at.t - start);
    const running = !cue.still && at.t > start && t < PROGRAM.duration;

    // The program: where the tip is, and how the table stands.
    const { index } = toolAt(PROGRAM, t, tip.current);
    const { a, c } = tableAt(PROGRAM, t);
    if (aAxis.current) {
      aAxis.current.rotation.x = a;
      aAxis.current.position.y = A_Y + 50 * s(0.16);
    }
    if (cAxis.current) cAxis.current.rotation.y = c;
    const m = toMachine(tip.current, a, c, v.current);
    if (column.current) column.current.position.set(m.x, 0, -60 * s(0.1));
    if (ram.current) ram.current.position.z = m.z - HEAD_Z - 40 * s(0.22);
    if (head.current) head.current.position.y = m.y + 70 * s(0.3);
    if (spin.current && !cue.still) spin.current.rotation.y += dt * SPINDLE * clamp01((at.t - start + 0.4) / 0.6) * (1 - span(t, PROGRAM.duration - 0.3, PROGRAM.duration + 0.4));
    if (bed.current) bed.current.position.y = -30 * s(0);
    if (trunnion.current) trunnion.current.position.y = 40 * s(0.08);

    // What is left of the stock: a block down to the current level, and the strip of the layer still ahead of the tool.
    const w = PROGRAM.points[index];
    const roughing = t < PROGRAM.start.finish;
    const level = t <= 0 ? STOCK.y : roughing ? LAYERS[Math.max(0, w.layer)] : LAYERS[LAYERS.length - 1];
    const skin = span(t, PROGRAM.start.finish, PROGRAM.start.drill);
    if (lower.current) {
      lower.current.visible = skin < 1;
      lower.current.scale.set(STOCK.x - (STOCK.x - PART.base.x) * skin, level, STOCK.z - (STOCK.z - PART.base.z) * skin);
    }
    if (layer.current) {
      const above = w.layer > 0 ? LAYERS[w.layer - 1] : STOCK.y;
      const from = Math.max(-STOCK.z / 2, tip.current[2] + 4);
      const show = roughing && t > 0 && w.layer >= 0 && from < STOCK.z / 2;
      layer.current.visible = show;
      if (show) {
        layer.current.position.set(0, level, from);
        layer.current.scale.set(STOCK.x, above - level, STOCK.z / 2 - from);
      }
    }
    // Holes appear as the drill reaches the bottom of each.
    plugs.current.forEach((p, i) => {
      if (p) p.visible = t < DRILLED[i];
    });

    // The toolpath: faint ahead, bright behind; it fades once the part is done.
    const pathIn = at.solid * (1 - span(t, PROGRAM.duration - 0.2, PROGRAM.duration + 0.8));
    geo.plannedMat.opacity = 0.22 * pathIn;
    geo.cutMat.opacity = 0.85 * pathIn;
    geo.cut.setDrawRange(0, t > 0 ? 2 * CUT_BY[index] : 0);

    // Chips fly from the cutter while it is in the material.
    const cs = geo.chipState;
    const pos = geo.chips.getAttribute("position") as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const cutting = running && PROGRAM.points[index + 1]?.cut === true;
    if (cutting)
      for (let k = 0; k < 2; k++) {
        const i = cs.next++ % CHIPS;
        const ang = Math.random() * Math.PI * 2;
        arr.set([m.x, m.y + 2, m.z], i * 3);
        cs.v.set([Math.cos(ang) * (40 + Math.random() * 50), 30 + Math.random() * 60, Math.sin(ang) * (40 + Math.random() * 50)], i * 3);
        cs.age[i] = 0;
      }
    for (let i = 0; i < CHIPS; i++) {
      if (cs.age[i] > 0.7) {
        arr[i * 3 + 1] = -1e4;
        continue;
      }
      cs.age[i] += dt;
      cs.v[i * 3 + 1] -= 260 * dt;
      for (let k = 0; k < 3; k++) arr[i * 3 + k] += cs.v[i * 3 + k] * dt;
    }
    pos.needsUpdate = true;
    geo.chips.setDrawRange(0, CHIPS);
    geo.chipMat.opacity = cutting ? 0.9 : Math.max(0, geo.chipMat.opacity - dt * 2);

    fade(mat, at, [geo.aluminium]);
    ink.current = at.ink;
    inkDim.current = at.ink * span(t, PROGRAM.duration - 0.3, PROGRAM.duration + 0.3);
    if (at.ink > 0 && !annotated) setAnnotated(true);
    phase.current =
      t <= 0
        ? "CAD model in 84 × 64 × 50 stock"
        : roughing
          ? `Roughing, layer ${Math.max(0, w.layer) + 1} of ${LAYERS.length}`
          : t < PROGRAM.start.drill
            ? `Five-axis finish, A ${Math.round((a * 180) / Math.PI)}°`
            : t < PROGRAM.duration - 0.4
              ? "Drilling"
              : "Machined";

    if (at.current) {
      const f = resetFrame(cue.frame);
      // Nearly front-on and a little above: the column stands behind the spindle, the trunnion spans the frame.
      f.size = 200;
      f.dir.set(0.3, 0.42, 1);
      f.target.set(0, FLOOR + 100 * SCALE, 0);
      // The cutting zone glows a little, from the tool.
      f.accent.set(sceneColor("--auth-3d-accent-cnc"));
      f.accentAt.set(m.x * SCALE, FLOOR + (m.y + 6) * SCALE, m.z * SCALE + 6);
      f.accentPower = cutting ? 16000 : 5000;
    }
  });

  const dimZ = PART.base.z / 2 + 22;
  return (
    <group position={[0, FLOOR, 0]} scale={SCALE}>
      <group ref={bed}>
        <Part geometry={geo.bed} edges={geo.bedEdges} material={mat.dark} wire={mat.wire} />
        <Part geometry={geo.rails} material={mat.steel} wire={mat.wire} />
      </group>
      <group ref={trunnion}>
        <Part geometry={geo.uprights} edges={geo.uprightEdges} material={mat.housing} wire={mat.wire} />
        <Part geometry={geo.hubs} material={mat.anodised} wire={mat.wire} />
      </group>
      <group ref={aAxis} position={[0, A_Y, 0]}>
        <Part geometry={geo.cradle} edges={geo.cradleEdges} material={mat.housing} wire={mat.wire} />
        <group ref={cAxis} position={[0, -DROP, 0]}>
          <Part geometry={geo.turntable} edges={geo.turntableEdges} material={mat.steel} wire={mat.wire} />
          <Part geometry={geo.slots} material={mat.dark} wire={mat.wire} />
          <group position={[0, TABLE, 0]}>
            <Part geometry={geo.clamps} material={mat.dark} wire={mat.wire} />
            <Part geometry={geo.part} edges={geo.partEdges} material={geo.aluminium} wire={mat.wire} />
            {geo.plugs.map((g, i) => (
              <mesh key={i} ref={(p) => void (plugs.current[i] = p)} geometry={g} material={geo.aluminium} />
            ))}
            <mesh ref={lower} geometry={geo.block} material={geo.aluminium}>
              <lineSegments geometry={geo.blockEdges} material={mat.wire} />
            </mesh>
            <mesh ref={layer} geometry={geo.strip} material={geo.aluminium} visible={false}>
              <lineSegments geometry={geo.stripEdges} material={mat.wire} />
            </mesh>
            <primitive object={geo.plannedLine} />
            <primitive object={geo.cutLine} />
            {annotated && (
              <Annotations ink={inkDim}>
                {/* The finished width, across the front, clear of the clamps. */}
                <Dim points={[[-PART.base.x / 2, PART.base.top, PART.base.z / 2 + 2], [-PART.base.x / 2, PART.base.top, dimZ + 4]]} opacity={0.5} />
                <Dim points={[[PART.base.x / 2, PART.base.top, PART.base.z / 2 + 2], [PART.base.x / 2, PART.base.top, dimZ + 4]]} opacity={0.5} />
                <Dim points={[[-PART.base.x / 2 + 0.5, PART.base.top, dimZ], [PART.base.x / 2 - 0.5, PART.base.top, dimZ]]} />
                <Dim points={[[-PART.base.x / 2 + 5, PART.base.top, dimZ - 2], [-PART.base.x / 2 + 0.5, PART.base.top, dimZ], [-PART.base.x / 2 + 5, PART.base.top, dimZ + 2]] as V3[]} />
                <Dim points={[[PART.base.x / 2 - 5, PART.base.top, dimZ - 2], [PART.base.x / 2 - 0.5, PART.base.top, dimZ], [PART.base.x / 2 - 5, PART.base.top, dimZ + 2]] as V3[]} />
                <Label position={[0, PART.base.top + 6, dimZ]}>{String(PART.base.x)}</Label>
              </Annotations>
            )}
          </group>
          {annotated && !cue.lite && (
            <Annotations ink={ink}>
              <Label position={[52, 2, 30]} tone="quiet">
                C
              </Label>
            </Annotations>
          )}
        </group>
      </group>
      <group ref={column}>
        <Part geometry={geo.column} edges={geo.columnEdges} material={mat.dark} wire={mat.wire} />
        <group ref={ram}>
          <Part geometry={geo.ram} edges={geo.ramEdges} material={mat.housing} wire={mat.wire} />
          <group ref={head} position={[0, 0, HEAD_Z]}>
            <Part geometry={geo.housing} edges={geo.housingEdges} material={mat.housing} wire={mat.wire} />
            <Part geometry={geo.motor} material={mat.anodised} wire={mat.wire} />
            <Part geometry={geo.nose} material={mat.dark} wire={mat.wire} />
            <group ref={spin}>
              <Part geometry={geo.holder} material={mat.steel} wire={mat.wire} />
              <Part geometry={geo.mill} material={mat.steel} wire={mat.wire} />
            </group>
            {annotated && (
              <Annotations ink={ink}>
                <Dim points={[[4, 16, 0], [24, 30, 0], [36, 30, 0]]} />
                <Label position={[60, 30, 0]}>Ø8 end mill</Label>
                <Label position={[-74, 14, 0]} text={phase} />
              </Annotations>
            )}
          </group>
        </group>
      </group>
      <primitive object={geo.chipPoints} />
      {annotated && (
        <Annotations ink={ink}>
          <Dim points={[[-36, 58, 34], [-58, 30, 60], [-70, 30, 60]]} />
          <Label position={[-104, 30, 60]}>6061-T6 aluminium</Label>
          {!cue.lite && (
            <Label position={[90, A_Y, 0]} tone="quiet">
              A
            </Label>
          )}
        </Annotations>
      )}
    </group>
  );
}
