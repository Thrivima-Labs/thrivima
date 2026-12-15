/**
 * Slide 4: an inline-four engine shown exploded, its parts floating apart, that
 * assembles from the crank up and then runs. The block and cam cover are
 * x-ray glass, so the moving parts stay visible. Pistons and rods follow the
 * slider-crank exactly (mechanisms.ts); the camshaft turns at half crank
 * speed, its lobes phased to the 1-3-4-2 firing order.
 */
import { useFrame } from "@react-three/fiber";
import { useRef, useState } from "react";
import * as THREE from "three";
import { gearOutline } from "../gearbox";
import { BORE, CRANK_RADIUS, crankPin, CYLINDERS, cylinderX, DISPLACEMENT, FIRING_ORDER, pistonPin, ROD_LENGTH, rodLean, STROKE, THROWS } from "../mechanisms";
import { Annotations, circlePath, type Cue, Dim, edges, extrude, fade, Label, lerp, makeMaterials, moment, type P2, Part, resetFrame, roundedRect, useBuilt, v2, merge } from "./kit";
import { sceneColor } from "../palette";

/** Millimetres to stage units: the block's 410 mm becomes about 165. */
const SCALE = 0.4;
const CRANK_SPEED = 2.6; // rad/s on screen
const DECK = 220;
const HEAD_Y = 251;
const CAM_Y = 300;
/** Seconds the parts float apart before they start to assemble. */
const HOLD = 0.8;

const cylX = (r: number, x0: number, x1: number, segments = 40) => new THREE.CylinderGeometry(r, r, x1 - x0, segments).rotateZ(Math.PI / 2).translate((x0 + x1) / 2, 0, 0);
/** An outline drawn across the crank (a, b) = (−z, y), extruded along x. */
const across = (shape: THREE.Shape, holes: THREE.Path[], thickness: number, bevel = 0.8) => extrude(shape, holes, thickness, bevel).rotateY(Math.PI / 2);
/** An outline drawn in plan (x, −z), extruded upward from its centre. */
const plan = (shape: THREE.Shape, holes: THREE.Path[], height: number) => extrude(shape, holes, height, 1.2).rotateX(-Math.PI / 2);

function crankWeb(): THREE.Shape {
  // A web from the main journal to the pin, with a counterweight swung opposite the pin.
  const s = new THREE.Shape();
  s.moveTo(30, CRANK_RADIUS);
  s.absarc(0, CRANK_RADIUS, 30, 0, Math.PI, false);
  s.lineTo(-62 * Math.cos(0.5), -62 * Math.sin(0.5));
  s.absarc(0, 0, 62, Math.PI + 0.5, Math.PI * 2 - 0.5, false);
  s.closePath();
  return s;
}

/** A cam lobe: a base circle with a lift flank. */
function lobe(): THREE.Shape {
  const pts: P2[] = Array.from({ length: 36 }, (_, i) => {
    const a = (i / 36) * Math.PI * 2;
    const r = 13 + 8 * Math.max(0, Math.cos(a)) ** 3;
    return [r * Math.sin(a), r * Math.cos(a)];
  });
  return new THREE.Shape(v2(pts));
}

function build() {
  // Crankshaft: five mains, four throws (1 and 4 together, 2 and 3 opposite), a pulley and a flywheel.
  const crankParts: THREE.BufferGeometry[] = [];
  for (let m = 0; m <= CYLINDERS; m++) crankParts.push(cylX(28, cylinderX(m) - 48 - 11, cylinderX(m) - 48 + 11));
  const web = across(crankWeb(), [], 12, 0.6);
  for (let i = 0; i < CYLINDERS; i++) {
    const x = cylinderX(i);
    const phi = THROWS[i];
    for (const side of [-1, 1]) crankParts.push(web.clone().rotateX(phi).translate(x + side * 17, 0, 0));
    const [y, z] = crankPin(phi);
    crankParts.push(cylX(24, x - 11, x + 11).translate(0, y, z));
  }
  web.dispose();
  crankParts.push(cylX(18, -236, -203));
  const crank = merge(crankParts);
  for (const p of crankParts) p.dispose();
  const pulley = merge([cylX(40, -236, -222), cylX(37, -222, -218), cylX(40, -218, -212)]);
  const flywheel = across(
    new THREE.Shape(v2(gearOutline(96))),
    [circlePath(18), ...Array.from({ length: 6 }, (_, i) => circlePath(11, 58 * Math.cos((i * Math.PI) / 3), 58 * Math.sin((i * Math.PI) / 3)))],
    14,
  ).translate(212, 0, 0);

  // A piston: crown, three ring grooves and the skirt, turned about its bore axis (y).
  const piston = new THREE.LatheGeometry(
    v2([[0, -34], [41.5, -34], [41.5, 10], [40.5, 12], [42.5, 13], [42.5, 17], [40.5, 18], [42.5, 19], [42.5, 23], [40.5, 24], [42.5, 25], [42.5, 29], [41, 31], [0, 31]]),
    40,
  );
  // A rod: big end round the crankpin, small end round the gudgeon pin, a tapered shank between.
  const shank = new THREE.Shape(v2([[-13, 24], [13, 24], [8, ROD_LENGTH - 12], [-8, ROD_LENGTH - 12]]));
  const rodParts = [
    across(new THREE.Shape().absarc(0, 0, 34, 0, Math.PI * 2, false), [circlePath(24)], 20),
    across(new THREE.Shape().absarc(0, ROD_LENGTH, 17, 0, Math.PI * 2, false), [circlePath(11, 0, ROD_LENGTH)], 18),
    across(shank, [], 14),
  ];
  const rod = merge(rodParts);
  for (const p of rodParts) p.dispose();

  // Block: the bank of four bores over an open crankcase skirt; head with plug holes; cam cover; sump.
  const bores = Array.from({ length: CYLINDERS }, (_, i) => circlePath(BORE / 2 + 0.5, cylinderX(i), 0));
  const bank = plan(roundedRect(410, 150, 10) as THREE.Shape, bores, 150).translate(0, 145, 0);
  const skirt = plan(roundedRect(410, 150, 10) as THREE.Shape, [roundedRect(384, 124, 6, 0, 0, THREE.Path)], 100).translate(0, 20, 0);
  const plugs = Array.from({ length: CYLINDERS }, (_, i) => circlePath(8, cylinderX(i), 0));
  const head = plan(roundedRect(410, 150, 14) as THREE.Shape, plugs, 58).translate(0, HEAD_Y, 0);
  const cover = across(roundedRect(110, 44, 18) as THREE.Shape, [], 384, 2).translate(0, CAM_Y + 2, 0);
  const sump = across(new THREE.Shape(v2([[-75, -30], [75, -30], [55, -110], [-55, -110]])), [], 384, 1.5);

  // Camshaft at half crank speed: two lobes per cylinder, each pair a quarter turn after the cylinder that fires before it.
  const lobeG = across(lobe(), [], 10, 0.4);
  const camParts: THREE.BufferGeometry[] = [cylX(10, -200, 200, 24), cylX(30, -230, -210)];
  for (let i = 0; i < CYLINDERS; i++) {
    const slot = FIRING_ORDER.indexOf((i + 1) as 1 | 2 | 3 | 4);
    const base = (-slot * Math.PI) / 2;
    camParts.push(lobeG.clone().rotateX(base).translate(cylinderX(i) - 14, 0, 0), lobeG.clone().rotateX(base + 1.85).translate(cylinderX(i) + 14, 0, 0));
  }
  lobeG.dispose();
  const cam = merge(camParts);
  for (const p of camParts) p.dispose();

  const mat = makeMaterials();
  // The x-ray housings: see-through metal, so the crank, rods and pistons stay in view.
  const xray = mat.housing.clone();
  xray.userData.ceiling = 0.2;
  xray.side = THREE.DoubleSide;
  return {
    mat,
    xray,
    crank,
    crankEdges: edges(crank, 30),
    pulley,
    flywheel,
    flywheelEdges: edges(flywheel, 30),
    piston,
    pistonEdges: edges(piston, 30),
    rod,
    rodEdges: edges(rod, 30),
    block: [bank, skirt],
    blockEdges: [edges(bank, 30), edges(skirt, 30)],
    head,
    headEdges: edges(head, 30),
    cover,
    coverEdges: edges(cover, 30),
    sump,
    sumpEdges: edges(sump, 30),
    cam,
    camEdges: edges(cam, 30),
  };
}

export default function Engine({ cue }: { cue: Cue }) {
  const geo = useBuilt(build);
  const { mat } = geo;
  const crankAssy = useRef<THREE.Group>(null);
  const crank = useRef<THREE.Group>(null);
  const flywheel = useRef<THREE.Group>(null);
  const pulley = useRef<THREE.Group>(null);
  const pistons = useRef<(THREE.Group | null)[]>([]);
  const rods = useRef<(THREE.Group | null)[]>([]);
  const head = useRef<THREE.Group>(null);
  const cover = useRef<THREE.Group>(null);
  const cam = useRef<THREE.Group>(null);
  const camSpin = useRef<THREE.Group>(null);
  const sump = useRef<THREE.Group>(null);
  const ink = useRef(0);
  const [annotated, setAnnotated] = useState(false);
  const theta = useRef(0);

  useFrame((_, frameDt) => {
    const dt = Math.min(frameDt, 0.1);
    const at = moment(cue, HOLD);
    const s = (d: number) => 1 - at.stage(d);
    // While exploded the parts drift a little, so the view reads as floating, not frozen.
    const drift = (k: number) => (cue.still ? 0 : Math.sin(at.t * 0.9 + k) * 6 * s(0));
    if (at.current) {
      const f = resetFrame(cue.frame);
      // Pulled back while the parts are apart, closing in as they come together.
      f.size = lerp(330, 205, at.stage(0.4));
      f.dir.set(0.8, 0.42, 1);
      f.target.set(0, lerp(40, 4, at.stage(0.4)), 0);
      f.accent.set(sceneColor("--auth-3d-accent-engine"));
      f.accentAt.set(-170, 90, 150);
      f.accentPower = 50000;
    }

    if (!cue.still) theta.current += dt * CRANK_SPEED * at.solid;
    const th = theta.current;
    if (crankAssy.current) crankAssy.current.position.y = -130 * s(0) + drift(0);
    if (crank.current) crank.current.rotation.x = th;
    if (flywheel.current) flywheel.current.position.x = 120 * s(0.35);
    if (pulley.current) pulley.current.position.x = -90 * s(0.35);
    const crankY = crankAssy.current?.position.y ?? 0;
    for (let i = 0; i < CYLINDERS; i++) {
      const a = th + THROWS[i];
      const [y, z] = crankPin(a);
      const rod = rods.current[i];
      if (rod) {
        rod.position.set(cylinderX(i), y + crankY + 40 * s(0.15), z);
        rod.rotation.x = rodLean(a);
      }
      const piston = pistons.current[i];
      if (piston) piston.position.set(cylinderX(i), pistonPin(a) + 150 * s(0.3) + drift(i + 1), 0);
    }
    if (head.current) head.current.position.y = 170 * s(0.45) + drift(5);
    if (cam.current) cam.current.position.y = CAM_Y + 215 * s(0.55) + drift(6);
    if (camSpin.current) camSpin.current.rotation.x = th / 2;
    if (cover.current) cover.current.position.y = 270 * s(0.65) + drift(7);
    if (sump.current) sump.current.position.y = -190 * s(0.25) + drift(8);
    fade(mat, at, [geo.xray]);
    ink.current = at.ink;
    if (at.ink > 0 && !annotated) setAnnotated(true);
  });

  return (
    <group position={[0, -40, 0]} scale={SCALE}>
      <group ref={crankAssy}>
        <group ref={crank}>
          <Part geometry={geo.crank} edges={geo.crankEdges} material={mat.steel} wire={mat.wire} />
          <group ref={pulley}>
            <Part geometry={geo.pulley} material={mat.anodised} wire={mat.wire} />
          </group>
          <group ref={flywheel}>
            <Part geometry={geo.flywheel} edges={geo.flywheelEdges} material={mat.housing} wire={mat.wire} />
          </group>
        </group>
      </group>
      {Array.from({ length: CYLINDERS }, (_, i) => (
        <group key={`r${i}`} ref={(g) => void (rods.current[i] = g)}>
          <Part geometry={geo.rod} edges={geo.rodEdges} material={mat.steel} wire={mat.wire} />
        </group>
      ))}
      {Array.from({ length: CYLINDERS }, (_, i) => (
        <group key={`p${i}`} ref={(g) => void (pistons.current[i] = g)}>
          <Part geometry={geo.piston} edges={geo.pistonEdges} material={mat.anodised} wire={mat.wire} />
        </group>
      ))}
      <Part geometry={geo.block} edges={geo.blockEdges} material={geo.xray} wire={mat.wire} />
      <group ref={head}>
        <Part geometry={geo.head} edges={geo.headEdges} material={mat.housing} wire={mat.wire} />
      </group>
      <group ref={cam} position={[0, CAM_Y, 0]}>
        <group ref={camSpin}>
          <Part geometry={geo.cam} edges={geo.camEdges} material={mat.steel} wire={mat.wire} />
        </group>
      </group>
      <group ref={cover}>
        <Part geometry={geo.cover} edges={geo.coverEdges} material={geo.xray} wire={mat.wire} />
      </group>
      <group ref={sump}>
        <Part geometry={geo.sump} edges={geo.sumpEdges} material={mat.dark} wire={mat.wire} />
      </group>
      {annotated && (
        <Annotations ink={ink}>
          {/* Bore and stroke on cylinder 1, and what they make. */}
          <Dim points={[[cylinderX(0) - BORE / 2, DECK, 70], [-214, 330, 70], [-238, 330, 70]]} />
          <Label position={[-330, 330, 70]}>{`Bore × stroke ${BORE} × ${STROKE}, ${Math.round(DISPLACEMENT)} cm³`}</Label>
          <Label position={[0, 395, 0]}>{`Firing order ${FIRING_ORDER.join("-")}`}</Label>
          {!cue.lite &&
            Array.from({ length: CYLINDERS }, (_, i) => (
              <Label key={i} position={[cylinderX(i), 352, 0]} tone="quiet">
                {String(i + 1)}
              </Label>
            ))}
          {/* The model's origin: the crank axis at the front main, in the app's axis colours. */}
          <group position={[-262, 0, 0]}>
            <Dim points={[[0, 0, 0], [-60, 0, 0]]} color={sceneColor("--auth-3d-red")} opacity={0.85} />
            <Dim points={[[0, 0, 0], [0, 60, 0]]} color={sceneColor("--auth-3d-green")} opacity={0.85} />
            <Dim points={[[0, 0, 0], [0, 0, 60]]} color={sceneColor("--auth-3d-blue")} opacity={0.85} />
            <Label position={[-24, -22, 0]} tone="quiet">
              0, 0, 0
            </Label>
          </group>
        </Annotations>
      )}
    </group>
  );
}
