/**
 * Slide 1: a planetary gearbox (gearbox.ts) that assembles, takes on metal,
 * gets dimensioned and runs at its true 5 : 1, with a section plane sweeping
 * through it now and then.
 */
import { phrase } from "../../../../i18n";
import { useFrame } from "@react-three/fiber";
import { useRef, useState } from "react";
import * as THREE from "three";
import {
  CENTRE_DISTANCE,
  gearOutline,
  PLANET_COUNT,
  PLANET_TEETH,
  planetAngle,
  planetPhase,
  poseAt,
  RING_OUTER_RADIUS,
  RING_TEETH,
  ringToothSpaces,
  SUN_TEETH,
} from "../gearbox";
import { Annotations, circlePath, circleShape, type Cue, cylinderZ, Dim, easeInOut, edges, extrude, fade, Label, makeMaterials, moment, Part, resetFrame, useBuilt, v2 } from "./kit";
import { sceneColor } from "../palette";

const CARRIER_SPEED = 0.16; // rad/s: the sun turns five times as fast
const SCAN_EVERY = 9;
const SCAN_FOR = 2.6;
/** Seen from the input side, three-quarters on: the sun, the planets and every tooth face the camera. */
const TILT: [number, number, number] = [0.38, Math.PI + 0.7, -0.06];

function build() {
  const boltHoles = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4 + Math.PI / 8;
    return circlePath(1.7, 54.6 * Math.cos(a), 54.6 * Math.sin(a));
  });
  const ring = extrude(circleShape(RING_OUTER_RADIUS), [new THREE.Path(v2(ringToothSpaces()).reverse()), ...boltHoles], 14);
  const sun = extrude(new THREE.Shape(v2(gearOutline(SUN_TEETH))), [], 14);
  const planet = extrude(new THREE.Shape(v2(gearOutline(PLANET_TEETH))), [circlePath(4.2)], 12);
  // Carrier: a plate joining the three planet pins, lightened between them, with the output shaft.
  const lightening = Array.from({ length: PLANET_COUNT }, (_, i) => {
    const a = planetAngle(i) + Math.PI / PLANET_COUNT;
    return circlePath(7, 21 * Math.cos(a), 21 * Math.sin(a));
  });
  const carrierPlate = extrude(circleShape(37), lightening, 4);
  carrierPlate.translate(0, 0, 10);
  const pins = Array.from({ length: PLANET_COUNT }, (_, i) => {
    const g = cylinderZ(4, 16, -6);
    g.translate(CENTRE_DISTANCE * Math.cos(planetAngle(i)), CENTRE_DISTANCE * Math.sin(planetAngle(i)), 0);
    return g;
  });
  const outputShaft = cylinderZ(7, 34, 12);
  const inputShaft = cylinderZ(4.5, 36, -43);
  const scanDisc = new THREE.CircleGeometry(66, 96);
  return {
    ring,
    ringEdges: edges(ring),
    sun,
    sunEdges: edges(sun),
    inputShaft,
    inputShaftEdges: edges(inputShaft),
    planet,
    planetEdges: edges(planet),
    carrierParts: [carrierPlate, ...pins, outputShaft],
    carrierEdges: [carrierPlate, outputShaft].map((g) => edges(g)),
    scanDisc,
    scanEdges: new THREE.EdgesGeometry(scanDisc),
    mat: makeMaterials(),
    scanFill: new THREE.MeshBasicMaterial({ color: sceneColor("--auth-3d-cyan"), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    scanLine: new THREE.LineBasicMaterial({ color: sceneColor("--auth-3d-cyan"), transparent: true, opacity: 0, depthWrite: false }),
  };
}

export default function Gearbox({ cue }: { cue: Cue }) {
  const geo = useBuilt(build);
  const { mat } = geo;
  const tilt = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Group>(null);
  const sun = useRef<THREE.Group>(null);
  const carrier = useRef<THREE.Group>(null);
  const carrierBody = useRef<THREE.Group>(null);
  const planets = useRef<(THREE.Group | null)[]>([]);
  const planetSpins = useRef<(THREE.Group | null)[]>([]);
  const scan = useRef<THREE.Group>(null);
  const ink = useRef(0);
  // Labels mount from a frame, never in the first render: each drei <Html> is a React root of its
  // own, and mounting one inside this renderer's first commit makes React unmount it mid-render.
  const [annotated, setAnnotated] = useState(false);
  const carrierAngle = useRef(0);

  useFrame((_, frameDt) => {
    const dt = Math.min(frameDt, 0.1);
    const at = moment(cue);
    // The stage's default look is this scene's.
    if (at.current) resetFrame(cue.frame);
    // Each part flies in from its exploded position; the planets also spread outward.
    if (ring.current) ring.current.position.z = -18 * (1 - at.stage(0));
    if (sun.current) sun.current.position.z = -78 * (1 - at.stage(0.15));
    const pPlanets = at.stage(0.35);
    planets.current.forEach((p, i) => {
      if (!p) return;
      const spread = 1 + 0.55 * (1 - pPlanets);
      p.position.set(CENTRE_DISTANCE * spread * Math.cos(planetAngle(i)), CENTRE_DISTANCE * spread * Math.sin(planetAngle(i)), 46 * (1 - pPlanets));
    });
    if (carrierBody.current) carrierBody.current.position.z = 92 * (1 - at.stage(0.6));
    fade(mat, at);
    ink.current = at.ink;
    if (at.ink > 0 && !annotated) setAnnotated(true);

    // The gears run once the part has its metal: ramp up, never jump.
    if (!cue.still) carrierAngle.current += dt * CARRIER_SPEED * at.solid;
    const pose = poseAt(carrierAngle.current);
    if (sun.current) sun.current.rotation.z = pose.sun;
    if (carrier.current) carrier.current.rotation.z = pose.carrier;
    planetSpins.current.forEach((p, i) => {
      if (p) p.rotation.z = planetPhase(i) + pose.planetSpin;
    });

    // A section plane sweeps along the axis now and then, as a scan.
    if (scan.current) {
      const since = at.t - at.beats.annotate;
      const cycle = since % SCAN_EVERY;
      const on = !cue.still && at.current && since > 1 && cycle < SCAN_FOR;
      const k = on ? cycle / SCAN_FOR : 0;
      scan.current.visible = on;
      scan.current.position.z = -48 + 96 * easeInOut(k);
      const f = Math.sin(Math.PI * k);
      geo.scanFill.opacity = 0.07 * f;
      geo.scanLine.opacity = 0.75 * f;
    }

    // A slow, bounded turn of the whole assembly: it shows depth without spinning the labels away.
    if (tilt.current && !cue.still) tilt.current.rotation.y = TILT[1] + 0.2 * Math.sin(at.t * 0.11);
  });

  const R = RING_OUTER_RADIUS;
  return (
    <group ref={tilt} rotation={TILT}>
      <group ref={ring}>
        <Part geometry={geo.ring} edges={geo.ringEdges} material={mat.housing} wire={mat.wire} />
      </group>
      <group ref={sun}>
        <Part geometry={[geo.sun, geo.inputShaft]} edges={[geo.sunEdges, geo.inputShaftEdges]} material={mat.steel} wire={mat.wire} />
      </group>
      <group ref={carrier}>
        {Array.from({ length: PLANET_COUNT }, (_, i) => (
          <group key={i} ref={(g) => void (planets.current[i] = g)}>
            <group ref={(g) => void (planetSpins.current[i] = g)}>
              <Part geometry={geo.planet} edges={geo.planetEdges} material={mat.steel} wire={mat.wire} />
            </group>
          </group>
        ))}
        <group ref={carrierBody}>
          <Part geometry={geo.carrierParts} edges={geo.carrierEdges} material={mat.anodised} wire={mat.wire} />
        </group>
      </group>
      <group ref={scan} visible={false}>
        <mesh geometry={geo.scanDisc} material={geo.scanFill} />
        <lineSegments geometry={geo.scanEdges} material={geo.scanLine} />
      </group>
      {annotated && (
        <Annotations ink={ink}>
          {/* Ø116 across the housing's input face, with extension lines. */}
          <Dim points={[[-R, -2, -7.4], [-R, -R - 16, -7.4]]} opacity={0.5} />
          <Dim points={[[R, -2, -7.4], [R, -R - 16, -7.4]]} opacity={0.5} />
          <Dim points={[[-R + 0.5, -R - 12, -7.4], [R - 0.5, -R - 12, -7.4]]} />
          <Dim points={[[-R + 5, -R - 10, -7.4], [-R + 0.5, -R - 12, -7.4], [-R + 5, -R - 14, -7.4]]} />
          <Dim points={[[R - 5, -R - 10, -7.4], [R - 0.5, -R - 12, -7.4], [R - 5, -R - 14, -7.4]]} />
          <Label position={[0, -R - 19, -7.4]}>Ø116</Label>
          {/* The input shaft: the ratio is the number that matters. */}
          <Dim points={[[0, 4.5, -43], [0, 26, -58], [-18, 26, -58]]} />
          <Label position={[-34, 26, -58]}>{phrase("i = 5 : 1")}</Label>
          {!cue.lite && (
            <>
              {/* Seen from the input side the assembly's +x is screen-left: labels sit left, top and below, clear of the card. */}
              <Dim points={[[14, 52, -7.4], [24, 84, -7.4], [40, 84, -7.4]]} />
              <Label position={[62, 84, -7.4]}>{`Ring z${RING_TEETH}, m 2`}</Label>
              <Dim points={[[-6, -6, -7.4], [-30, -52, -7.4], [-50, -52, -7.4]]} />
              <Label position={[-66, -52, -7.4]}>{`Sun z${SUN_TEETH}`}</Label>
              <Dim points={[[26, -14, -6.4], [56, -36, -6.4], [72, -36, -6.4]]} />
              <Label position={[96, -36, -6.4]}>{`Planet z${PLANET_TEETH} ×3`}</Label>
            </>
          )}
        </Annotations>
      )}
    </group>
  );
}
