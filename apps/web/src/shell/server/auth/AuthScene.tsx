/**
 * The sign-in page's 3D stage: one canvas behind the whole page, never one per
 * section. A director mounts only what is on screen: the showcase's current
 * slide (two for the second it takes one to dissolve into the next), or the
 * story's part. Each scene module loads when it is first needed; the next
 * slide's is fetched while the current one plays.
 *
 * Where the object sits comes from the page's slots (StageBus), read every
 * frame: as a section scrolls in, the object glides into its slot and the
 * camera into the scene's own view. Scrolling never re-renders React.
 *
 * Nothing here fetches anything from outside: the environment is made of drei
 * Lightformers (no HDR files), the labels are DOM text in the app's own font
 * (drei's <Text> would fetch one), so the page still works air-gapped.
 */
import { AdaptiveDpr, Environment, Grid, Lightformer, Line, PerformanceMonitor, Sparkles } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { type ComponentType, lazy, type RefObject, Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { type ShowBus, SLIDES as SHOWCASE, type StageBus } from "./stage";
import Gearbox from "./scenes/Gearbox";
import { clamp01, type Cue, EXIT_SECONDS, type Frame, LabelLayer, type Life, resetFrame, SETTLE_FRAMES } from "./scenes/kit";
import { sceneColor } from "./palette";

export interface AuthSceneProps {
  /** The element whose pointer moves drive the parallax (the whole page, not just the canvas). */
  eventSource: RefObject<HTMLElement | null>;
  bus: StageBus;
  show: ShowBus;
  /** Which showcase slide the hero shows. */
  slide: number;
  /** Fewer particles and labels on tablets. */
  lite: boolean;
  /** prefers-reduced-motion: assembled parts, still, drawn on demand. */
  still: boolean;
  /** WebGL could not start or was lost: the page swaps in the drawings. */
  onFail: () => void;
  /** The fixed element the scene's DOM labels go in. */
  labels: RefObject<HTMLElement | null>;
}

type SceneModule = { default: ComponentType<{ cue: Cue }> };
/** In the order of stage.ts's SLIDES. */
const loaders: (() => Promise<SceneModule>)[] = [
  () => Promise.resolve({ default: Gearbox }),
  () => import("./scenes/Turbine"),
  () => import("./scenes/Engine"),
  () => import("./scenes/Cnc"),
];
const loadPart = () => import("./scenes/Bracket");
const SLIDES = loaders.map((load, i) => (i === 0 ? Gearbox : lazy(load)));
const Part = lazy(loadPart);

/** The first slide also carries the page's entrance, so it stays a little longer. */
const INTRO_EXTRA = 2.2;

interface Entry {
  id: number;
  key: string;
  life: Life & { gone?: boolean };
}

function blankFrame(): Frame {
  return resetFrame({ size: 0, width: 0, dir: new THREE.Vector3(), target: new THREE.Vector3(), accent: new THREE.Color(), accentAt: new THREE.Vector3(), accentPower: 0 });
}

/** Decides what is on stage, runs the shared clock, and times the slideshow. */
function Director({ bus, show, slide, lite, still, frame }: Pick<AuthSceneProps, "bus" | "show" | "slide" | "lite" | "still"> & { frame: Frame }) {
  const clock = useRef({ now: 0 }).current;
  const [cast, setCast] = useState<Entry[]>([]);
  const castRef = useRef(cast);
  castRef.current = cast;
  const want = useRef("");
  const serial = useRef(0);
  const dwell = useRef(0);
  const slideRef = useRef(slide);
  slideRef.current = slide;
  const invalidate = useThree((s) => s.invalidate);

  // Drawn on demand when still: a scroll or a slide change asks for a few frames, enough for the
  // director to swap scenes, the scene to set its view and the camera to take it.
  useEffect(() => {
    if (!still) return;
    const ask = () => invalidate(SETTLE_FRAMES);
    bus.listeners.add(ask);
    return () => void bus.listeners.delete(ask);
  }, [bus, still, invalidate]);
  useEffect(() => invalidate(SETTLE_FRAMES), [slide, invalidate]);

  useFrame((_, frameDt) => {
    // A stall (shader compiles, a busy machine) pauses the clock instead of skipping a build; ordinary slow
    // frames, down to 4 fps, count in full, so a slide's time stays close to its seconds on a loaded laptop.
    const dt = Math.min(frameDt, 0.25);
    clock.now += dt;
    const key = bus.view === "hero" ? `slide:${slideRef.current}` : "part";
    if (key !== want.current) {
      want.current = key;
      dwell.current = 0;
      for (const e of castRef.current) if (e.life.leaving == null) e.life.leaving = clock.now;
      const entry: Entry = { id: ++serial.current, key, life: { born: clock.now, leaving: null, intro: serial.current === 1 } };
      setCast((c) => [...c, entry]);
      // Fetch the next slide's code while this one plays, so the change never waits on the network.
      if (key !== "part") void loaders[(slideRef.current + 1) % loaders.length]();
      else void loadPart();
    }
    const exitFor = still ? 0 : EXIT_SECONDS;
    if (castRef.current.some((e) => e.life.leaving != null && !e.life.gone && clock.now - e.life.leaving >= exitFor)) {
      for (const e of castRef.current) if (e.life.leaving != null && clock.now - e.life.leaving >= exitFor) e.life.gone = true;
      setCast((c) => c.filter((e) => !e.life.gone));
    }

    // The slideshow's clock runs only while the hero is on screen and playing (and not when still).
    const current = castRef.current.find((e) => e.life.leaving == null);
    const hold = SHOWCASE[slideRef.current].seconds + (current?.life.intro ? INTRO_EXTRA : 0);
    if (bus.view === "hero" && show.playing && !still) {
      dwell.current += dt;
      if (dwell.current >= hold) {
        dwell.current = 0;
        show.advance();
      }
    }
  });

  // A leaving scene keeps rendering while it dissolves; it drifts back a little as it goes.
  return (
    <>
      {cast.map((e) => {
        const cue: Cue = { life: e.life, clock, frame, still, lite, bus };
        const Scene = e.key === "part" ? Part : SLIDES[Number(e.key.slice(6))];
        return (
          <Exit key={e.id} cue={cue}>
            <Suspense fallback={null}>
              <Scene cue={cue} />
            </Suspense>
          </Exit>
        );
      })}
    </>
  );
}

function Exit({ cue, children }: { cue: Cue; children: React.ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (!g.current) return;
    const x = cue.life.leaving == null ? 0 : clamp01((cue.clock.now - cue.life.leaving) / EXIT_SECONDS);
    const k = x * x;
    g.current.position.set(0, 10 * k, -60 * k);
  });
  return <group ref={g}>{children}</group>;
}

/**
 * Frames the object into whichever slot is on screen, follows the scene's
 * camera and light, leans toward the pointer, and slides the floor as the page
 * scrolls (the background's parallax).
 */
function Rig({ bus, frame, still }: { bus: StageBus; frame: Frame; still: boolean }) {
  const { camera, size, scene } = useThree();
  const fog = useMemo(() => new THREE.Fog(sceneColor("--auth-3d-stage"), 100, 1000), []);
  const cur = useMemo(() => ({ ...blankFrame(), focus: { x: 0.5, y: 0.5, w: 0.4 }, lean: new THREE.Vector3(), ready: false }), []);
  const accent = useRef<THREE.PointLight>(null);
  const grid = useRef<THREE.Group>(null);
  const goal = useMemo(() => ({ focus: { x: 0.5, y: 0.5, w: 0.4 }, dir: new THREE.Vector3(), pos: new THREE.Vector3(), lean: new THREE.Vector3() }), []);
  const last = useMemo(() => new THREE.Vector3(Infinity, 0, 0), []);

  useEffect(() => {
    scene.fog = fog;
    return () => {
      scene.fog = null;
    };
  }, [scene, fog]);

  useFrame((state, frameDt) => {
    const dt = Math.min(frameDt, 0.1);
    const vw = size.width || 1;
    const vh = size.height || 1;
    // What is on screen: each slot weighs by how much of it is visible.
    let sum = 0;
    let fx = 0;
    let fy = 0;
    let fw = 0;
    let hero = 0;
    let part = 0;
    for (const name of ["hero", "part", "cta"] as const) {
      const el = bus.slots[name];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const seen = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0)) / Math.max(1, Math.min(r.height, vh));
      const w = seen * seen;
      // The hero's object falls behind the page as it scrolls away: the object answers the scroll, a little.
      const cy = r.top + r.height / 2 + (name === "hero" ? Math.min(bus.scroll, vh) * 0.32 : 0);
      fx += (w * (r.left + r.width / 2)) / vw;
      fy += (w * cy) / vh;
      fw += (w * r.width) / vw;
      sum += w;
      if (name === "hero") hero = w;
      else part = Math.max(part, w);
    }
    if (sum > 0) {
      goal.focus.x = fx / sum;
      goal.focus.y = fy / sum;
      goal.focus.w = fw / sum;
    }
    // A little hysteresis, so a page parked half-way doesn't flip back and forth.
    if (bus.view === "hero" && part > hero + 0.12) bus.view = "part";
    else if (bus.view === "part" && hero > part + 0.12) bus.view = "hero";

    // Ease toward the scene's camera and the slot; snap on the first frame and when still.
    const snap = still || !cur.ready;
    cur.ready = true;
    const k = snap ? 1 : 1 - Math.exp(-dt * 3);
    const kf = snap ? 1 : 1 - Math.exp(-dt * 8);
    cur.size += (frame.size - cur.size) * k;
    cur.width += (frame.width - cur.width) * k;
    goal.dir.copy(frame.dir).normalize();
    if (bus.view === "hero") goal.dir.y += Math.min(1, bus.scroll / vh) * 0.45;
    cur.dir.lerp(goal.dir.normalize(), k).normalize();
    cur.target.lerp(frame.target, k);
    cur.accent.lerp(frame.accent, k);
    cur.accentAt.lerp(frame.accentAt, k);
    cur.accentPower += (frame.accentPower - cur.accentPower) * k;
    cur.focus.x += (goal.focus.x - cur.focus.x) * kf;
    cur.focus.y += (goal.focus.y - cur.focus.y) * kf;
    cur.focus.w += (goal.focus.w - cur.focus.w) * kf;

    const cam = camera as THREE.PerspectiveCamera;
    // Shift the frustum so the target lands on the slot's centre, not the canvas centre.
    cam.setViewOffset(vw, vh, (0.5 - cur.focus.x) * vw, (0.5 - cur.focus.y) * vh, vw, vh);
    // Size the object to the slot: a share of the height, and for long objects the width too.
    const share = Math.min(0.62, Math.max(0.42, (cur.focus.w * vw * 1.5) / vh));
    const tanH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    let d = cur.size / (share * 2 * tanH);
    if (cur.width > 1) d = Math.max(d, cur.width / (Math.max(0.2, cur.focus.w * 0.92) * 2 * tanH * (vw / vh)));
    // Lean toward the pointer.
    goal.lean.set(still ? 0 : state.pointer.x * d * 0.05, still ? 0 : state.pointer.y * d * 0.035, 0);
    cur.lean.lerp(goal.lean, snap ? 1 : 1 - Math.exp(-dt * 2.5));
    goal.pos.copy(cur.dir).multiplyScalar(d).add(cur.target).add(cur.lean);
    cam.position.copy(goal.pos);
    cam.near = d / 20;
    cam.far = d * 6;
    fog.near = d * 0.85;
    fog.far = d * 2.2;
    cam.updateProjectionMatrix();
    cam.lookAt(cur.target);
    // Drawn on demand, the camera follows the view the scene set on the frame before: if that moved it, draw once more.
    if (still && last.distanceToSquared(cam.position) > 1e-6) state.invalidate();
    last.copy(cam.position);

    if (accent.current) {
      accent.current.color.copy(cur.accent);
      accent.current.position.copy(cur.accentAt);
      accent.current.intensity = cur.accentPower;
    }
    // The floor slides under the object as the page scrolls, wrapping at its section size.
    if (grid.current) grid.current.position.z = (bus.scroll * 0.12) % 50;
  });

  return (
    <>
      <pointLight ref={accent} distance={600} decay={2} />
      <group ref={grid}>
        <Grid
          position={[0, -96, 0]}
          args={[600, 600]}
          cellSize={10}
          cellThickness={0.6}
          cellColor={sceneColor("--auth-3d-grid-cell")}
          sectionSize={50}
          sectionThickness={1}
          sectionColor={sceneColor("--auth-3d-grid-section")}
          fadeDistance={330}
          fadeStrength={1.6}
          fadeFrom={0}
          infiniteGrid
        />
      </group>
    </>
  );
}

export default function AuthScene({ eventSource, bus, show, slide, lite, still, onFail, labels }: AuthSceneProps) {
  // 1.5× is sharp on a laptop panel at a third fewer pixels than 2×; PerformanceMonitor drops to 1× when frames run slow.
  const [dpr, setDpr] = useState(1.5);
  const [sparkles, setSparkles] = useState(!lite);
  const frame = useMemo(blankFrame, []);
  return (
    <Canvas
      className="sh-auth-canvas"
      eventSource={eventSource as RefObject<HTMLElement>}
      eventPrefix="client"
      dpr={[1, dpr]}
      frameloop={still ? "demand" : "always"}
      camera={{ fov: 28, position: [0, 0, 600] }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
        // The story's section view cuts the part with a clipping plane.
        gl.localClippingEnabled = true;
        gl.domElement.addEventListener("webglcontextlost", (e) => {
          e.preventDefault();
          onFail();
        });
        if (import.meta.env.DEV) (window as unknown as { __gcAuthGl?: THREE.WebGLRenderer }).__gcAuthGl = gl;
      }}
    >
      <PerformanceMonitor
        onDecline={() => {
          setDpr(1);
          setSparkles(false);
        }}
      />
      <AdaptiveDpr />
      <hemisphereLight args={[sceneColor("--auth-3d-sky"), sceneColor("--auth-3d-stage"), 0.55]} />
      <directionalLight position={[-160, 200, -220]} intensity={2.6} color={sceneColor("--auth-3d-key-light")} />
      <directionalLight position={[220, 60, 120]} intensity={0.9} color={sceneColor("--auth-3d-fill-light")} />
      {/* A studio made of light panels: reflections for the metal without loading an HDR file. */}
      <Environment resolution={128} frames={1}>
        <Lightformer form="rect" intensity={4} color={sceneColor("--auth-3d-white")} position={[0, 6, -3]} scale={[12, 3, 1]} />
        <Lightformer form="rect" intensity={2.4} color={sceneColor("--auth-3d-white")} position={[0, 2, -6]} scale={[10, 2, 1]} />
        <Lightformer form="rect" intensity={1.4} color={sceneColor("--auth-3d-fill-light")} position={[-6, 0, 2]} rotation-y={Math.PI / 2} scale={[8, 2, 1]} />
        <Lightformer form="ring" intensity={1.8} color={sceneColor("--auth-3d-cyan")} position={[5, -2, -4]} scale={3} />
        <Lightformer form="rect" intensity={0.6} color={sceneColor("--auth-3d-floor")} position={[0, -6, 0]} rotation-x={-Math.PI / 2} scale={[12, 12, 1]} />
      </Environment>
      <Rig bus={bus} frame={frame} still={still} />
      <LabelLayer.Provider value={labels}>
        <Director bus={bus} show={show} slide={slide} lite={lite} still={still} frame={frame} />
      </LabelLayer.Provider>
      {/* World axes at the grid's origin, in the app's axis colours. */}
      <group position={[30, -95.5, 50]}>
        <Line points={[[0, 0, 0], [26, 0, 0]]} color={sceneColor("--auth-3d-red")} lineWidth={1.2} transparent opacity={0.7} />
        <Line points={[[0, 0, 0], [0, 26, 0]]} color={sceneColor("--auth-3d-green")} lineWidth={1.2} transparent opacity={0.7} />
        <Line points={[[0, 0, 0], [0, 0, -26]]} color={sceneColor("--auth-3d-blue")} lineWidth={1.2} transparent opacity={0.7} />
      </group>
      {sparkles && !still && <Sparkles count={lite ? 40 : 90} scale={[420, 240, 300]} size={2.4} speed={0.18} opacity={0.55} color={sceneColor("--auth-3d-sparkle")} noise={0.6} />}
    </Canvas>
  );
}
